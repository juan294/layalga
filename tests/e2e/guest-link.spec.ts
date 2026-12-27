import { clickAndWaitForPost, expectRunStatus } from "./helpers/async-actions";
import { checkGuestPost } from "./helpers/guest-recovery";
import en from "../../messages/en.json" with { type: "json" };
import { expect } from "@playwright/test";

import { findFixtureGuest } from "../../src/test-support/fixture-household";
import { test as householdTest } from "./helpers/household";

const test = householdTest.extend<{ vegaToken: string }>({
  vegaToken: async ({ household }, provide) => {
    await provide(findFixtureGuest(household, "Familia Vega").token);
  },
});

test.setTimeout(90_000);
test.use({ trace: "off" });

test("search sends only current criteria and keeps them when disconnected", async ({
  page,
  context,
  vegaToken,
}) => {
  await page.goto(`/en/g/${vegaToken}`);
  const form = page.locator(
    'form[data-webmcp-guest-search][data-hydrated="true"]',
  );
  await expect(form).toBeVisible();
  const posts: boolean[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST")
      posts.push(Boolean(r.postDataBuffer()?.includes("recommendedRoomIds")));
  });
  const button = page.getByTestId("find-options");
  for (let i = 0; i < 2; i++) {
    await clickAndWaitForPost(page, "find-options");
    await expect(page.getByTestId("guest-option")).toHaveCount(1);
  }
  expect(posts).toEqual([false, false]);
  const arrival = page.locator("[name=arrivalTime]");
  const notes = page.locator("[name=notes]");
  const requests = page.locator("[name=requests]");
  await arrival.fill("16:30");
  await notes.fill("We will bring towels.");
  await requests.fill("Is there a crib?");
  await page.getByRole("checkbox", { name: /Guest Room/ }).uncheck();
  await page.locator("[name=overflowConsent]").check();
  const adults = form.locator("[name=adults]");
  await adults.fill("1");
  await form.locator("[name=children]").fill("0");
  await context.setOffline(true);
  await button.click();
  await expect(form.locator("..").getByRole("alert")).toBeFocused();
  await expect(adults).toHaveValue("1");
  await expect(page.getByTestId("guest-option")).toHaveCount(0);
  const count = posts.length;
  await context.setOffline(false);
  await page.waitForFunction(() => navigator.onLine);
  expect(posts).toHaveLength(count);
  await clickAndWaitForPost(page, "find-options");
  await expect(page.getByTestId("guest-option")).toHaveCount(1);
  expect(posts).toHaveLength(count + 1);
  await expect(arrival).toHaveValue("16:30");
  await expect(notes).toHaveValue("We will bring towels.");
  await expect(requests).toHaveValue("Is there a crib?");
  await expect(page.locator("[name=overflowConsent]")).toHaveCount(0);
  await expect(page.locator("[name=roomIds]:checked")).toHaveCount(1);
});

test("keeps the reviewed rooms and draft when the final request or its reply is lost", async ({
  page,
  household,
  vegaToken,
}) => {
  await page.goto(`/en/g/${vegaToken}`);
  await expect(page.locator("[data-webmcp-guest-search]")).toHaveAttribute(
    "data-hydrated",
    "true",
  );
  await page.locator("[data-webmcp-guest-search] [name=children]").fill("0");
  await clickAndWaitForPost(page, "find-options");
  // Use a non-default room so resetting the review cannot satisfy this check.
  const checked = page.locator("[name=roomIds]:checked");
  const recommended = await checked.inputValue();
  await page.locator("[name=roomIds]:not(:checked)").check();
  await page.locator(`[name=roomIds][value="${recommended}"]`).uncheck();
  const selected = await checked.inputValue();
  expect(selected).not.toBe(recommended);
  const arrival = page.locator("[name=arrivalTime]");
  const notes = page.locator("[name=notes]");
  await arrival.fill("18:15");
  const message = "We will take the evening train.";
  await notes.fill(message);
  const { db, homeId } = household;
  const submissions = () =>
    db`select status,payload->>'notes' as notes,payload->'roomIds' as rooms, payload->>'arrivalTime' as arrival, request_attempt_count from public.runs where home_id=${homeId} and task='guest_submit'`;
  await checkGuestPost(page, "guest-submit", {
    async afterCommit() {
      await expect.poll(submissions, { timeout: 30_000 }).toMatchObject([
        {
          status: "completed",
          notes: message,
          rooms: [selected],
          arrival: "18:15",
          request_attempt_count: 1,
        },
      ]);
    },
    async verify(fresh, committed) {
      await expect(fresh.getByTestId("guest-status")).toHaveAttribute(
        "data-status",
        committed ? "confirmed" : "invited",
      );
      if (committed)
        await expect(fresh.getByText(message, { exact: true })).toBeVisible();
      expect(await submissions()).toHaveLength(committed ? 1 : 0);
      await expect(checked).toHaveValue(selected);
      await expect(notes).toHaveValue(message);
      await expect(arrival).toHaveValue("18:15");
    },
  });
});

test("submitting before hydration runs once and the next search stays small", async ({
  page,
  vegaToken,
}) => {
  const ready = Promise.withResolvers<void>();
  await page.route(/\/_next\/static\/.*\.js(\?.*)?$/, async (route) => {
    await ready.promise;
    await route.continue();
  });
  const posts: boolean[] = [];
  page.on("request", (r) => {
    if (r.method() === "POST")
      posts.push(Boolean(r.postDataBuffer()?.includes("recommendedRoomIds")));
  });
  await page.goto(`/en/g/${vegaToken}`, { waitUntil: "commit" });
  const form = page.locator("form[data-webmcp-guest-search]");
  try {
    await expect(form).toHaveAttribute("data-hydrated", "false", {
      timeout: 30000,
    });
    await form.locator("[name=adults]").fill("1");
    await page.getByTestId("find-options").click({ noWaitAfter: true });
  } finally {
    ready.resolve();
  }
  await expect(form).toHaveAttribute("data-hydrated", "true", {
    timeout: 30000,
  });
  await expect(page.getByTestId("guest-option")).toHaveCount(1, {
    timeout: 15000,
  });
  await expect(form.locator("[name=adults]")).toHaveValue("1");
  await expect(
    page.getByRole("heading", { name: en.Guest.chooseRoomsTitle }),
  ).toBeFocused();
  await clickAndWaitForPost(page, "find-options");
  await expect(page.getByTestId("guest-option")).toHaveCount(1);
  expect(posts).toEqual([false, false]);
});

test("a late empty search does not interrupt new edits", async ({
  page,
  vegaToken,
}) => {
  await page.goto(`/en/g/${vegaToken}`);
  const form = page.locator(
    'form[data-webmcp-guest-search][data-hydrated="true"]',
  );
  const adults = form.locator("[name=adults]");
  await adults.fill("12");
  await clickAndWaitForPost(page, "find-options");
  await expect(page.getByText(en.Guest.noOptions)).toBeFocused();
  await page.route(
    page.url(),
    async (route) => {
      const response = await route.fetch();
      try {
        await adults.fill("1");
      } finally {
        await route.fulfill({ response });
      }
    },
    { times: 1 },
  );
  await clickAndWaitForPost(page, "find-options");
  await expect(page.getByTestId("find-options")).toBeEnabled();
  await expect(adults).toBeFocused();
  await expect(page.getByText(en.Guest.noOptions)).toHaveCount(0);
  await expect(page.getByText(en.Guest.optionsStale)).toBeVisible();
});

test("a guest chooses an offered stay and places a hold", async ({
  page,
  vegaToken,
}) => {
  await page.goto(`/en/g/${vegaToken}`);

  await expect(page.getByTestId("guest-status")).toHaveAttribute(
    "data-status",
    "invited",
  );
  await expect(
    page.locator('form[data-webmcp-guest-search][data-hydrated="true"]'),
  ).toBeVisible();
  await clickAndWaitForPost(page, "find-options");
  await expect(page.getByTestId("guest-option")).toHaveCount(1);
  await page.getByTestId("guest-option").first().check();
  await expect(
    page.locator('[data-testid="guest-room-option"]:checked'),
  ).toHaveCount(2);
  await page
    .locator('textarea[name="notes"]')
    .fill("Thanks! We will arrive after lunch.");
  await page.getByTestId("guest-submit").click();

  await expect(page).toHaveURL(/\/en\/runs\/[0-9a-f-]+\/status/);
  await expectRunStatus(page, "completed");
  await page.getByTestId("run-return").click();
  await expect(page.getByTestId("guest-status")).toHaveAttribute(
    "data-status",
    "confirmed",
  );
  await expect(page.getByTestId("guest-room-count")).toBeVisible();
  await expect(page.getByTestId("guest-room-labels")).not.toHaveText(
    "Assignment pending",
  );
  await expect(
    page.getByText("Thanks! We will arrive after lunch.", { exact: true }),
  ).toBeVisible();
  await page.locator("#cancel-request summary").click();
  const review = page.locator("#cancel-request");
  await expect(review.locator('[name="expectedVisitId"]')).not.toHaveValue("");
  await review.locator('[name="confirmed"]').check();
  await review.getByTestId("confirm-cancellation").click();
  await expect(page).toHaveURL(/\/en\/cancellation-complete$/);
  // The original bearer access is revoked by the completed cancellation.
  await page.goto(`/en/g/${vegaToken}`);
  await expect(
    page.getByRole("heading", {
      name: "This invitation link is not available",
    }),
  ).toBeVisible();
});

test("supports Spanish keyboard room selection and focuses fresh results", async ({
  page,
  vegaToken,
}) => {
  await page.goto(`/es/g/${vegaToken}`);
  await expect(
    page.locator('form[data-webmcp-guest-search][data-hydrated="true"]'),
  ).toBeVisible();
  await clickAndWaitForPost(page, "find-options");
  await expect(
    page.getByRole("heading", { name: "Elige tus habitaciones exactas" }),
  ).toBeFocused();
  const firstRoom = page.getByTestId("guest-room-option").first();
  await firstRoom.focus();
  const initiallyChecked = await firstRoom.isChecked();
  await page.keyboard.press("Space");
  await expect(firstRoom).toBeChecked({ checked: !initiallyChecked });
  await page.keyboard.press("Space");
  await expect(firstRoom).toBeChecked({ checked: initiallyChecked });
  await expect(page.getByText(/Capacidad elegida/)).toBeVisible();
});

test("an invited guest can withdraw before choosing a stay", async ({
  page,
  vegaToken,
}) => {
  await page.goto(`/en/g/${vegaToken}`);
  await page.locator("#cancel-request summary").click();
  const review = page.locator("#cancel-request");
  await expect(review.locator('[name="expectedVisitId"]')).toHaveValue("");
  await review.locator('[name="confirmed"]').check();
  await review.getByTestId("confirm-cancellation").click();
  await expect(page).toHaveURL(/\/en\/cancellation-complete$/);
});
