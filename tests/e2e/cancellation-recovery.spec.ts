import { randomUUID } from "node:crypto";
import { expect, type Page } from "@playwright/test";

import en from "../../messages/en.json" with { type: "json" };
import {
  loadLiveGuestContact,
  mintGuestCapability,
  registerGuestContact,
} from "../../src/core/notifications/guest-contact";
import { GUEST_EMAIL_COOKIE } from "../../src/lib/auth/guest-email-cookie";
import { clickAndWaitForPost } from "./helpers/async-actions";
import { test, type OpenHousehold } from "./helpers/household";

test.setTimeout(60_000);
test.use({
  trace: "off",
  householdOptions: {
    rooms: [],
    parties: [{ familyName: "Family A" }, { familyName: "Family B" }],
  },
});

async function returnLink(
  { db, homeId, parties }: OpenHousehold,
  index: number,
) {
  const guest = parties[index]!;
  await registerGuestContact(db, {
    ...guest,
    homeId,
    consent: true,
    verifiedGoogle: true,
    locale: "en",
    email: `guest-${index}@example.test`,
  });
  const [contact] = await db<
    { id: string }[]
  >`select id from public.guest_contacts where invitation_id=${guest.invitationId}`;
  const row = await loadLiveGuestContact(db, contact!.id, new Date());
  const capability = mintGuestCapability(row!, "return", new Date());
  return `/en/guest/return?capability=${encodeURIComponent(capability)}`;
}

async function counts({ db, homeId }: OpenHousehold) {
  const [row] = await db`
    select count(*) filter(where status='cancelled')::int as cancelled,
      count(*) filter(where link_token_revoked_at is not null)::int as revoked,
      (select count(*)::int from public.visits where home_id=${homeId}) as visits,
      (select count(*)::int from public.guest_email_outbox where home_id=${homeId}) as emails,
      (select count(*)::int from public.audit_events where home_id=${homeId} and kind='invitation_cancelled') as audits
    from public.invitations where home_id=${homeId}
  `;
  return row;
}

const untouched = { cancelled: 0, revoked: 0, visits: 0, emails: 0, audits: 0 };
const cancelled = { ...untouched, cancelled: 1, revoked: 1, audits: 1 };

async function openReview(page: Page, path: string) {
  await page.goto(path);
  const review = page.locator("#cancel-request");
  const button = review.getByTestId("confirm-cancellation");
  await expect(button).toHaveAttribute("data-hydrated", "true");
  await review.locator("summary").click();
  await review.locator("[name=confirmed]").check();
  let posts = 0;
  page.on("request", (r) => {
    if (r.method() === "POST" && r.headers()["next-action"]) posts++;
  });
  return {
    review,
    button,
    check: review.getByTestId("check-result"),
    posts: () => posts,
  };
}

async function session(page: Page) {
  return (await page.context().cookies()).find(
    (cookie) => cookie.name === GUEST_EMAIL_COOKIE,
  )?.value;
}

for (const kind of ["token", "session"] as const) {
  test(`a lost ${kind} cancellation reply can acknowledge only that cancellation`, async ({
    page,
    context,
    household,
  }) => {
    const guest = household.parties[0]!;
    const path = `/en/g/${guest.token}`;
    if (kind === "token")
      await household.db`insert into public.visits(id,home_id,party_id,invitation_id,stay,adults,children,pets,status)
        values(${randomUUID()},${household.homeId},${guest.partyId},${guest.invitationId},daterange(current_date+3,current_date+6,'[)'),2,0,0,'confirmed')`;
    const { button, check, posts } = await openReview(
      page,
      kind === "token" ? path : await returnLink(household, 0),
    );
    const before = await session(page);
    const expected = { ...cancelled, visits: kind === "token" ? 1 : 0 };
    let dropped = false;
    await page.route(
      page.url(),
      async (route) => {
        try {
          const response = await route.fetch({ maxRedirects: 0 });
          expect(response.status()).toBeLessThan(400);
          expect(
            response
              .headers()
              ["x-action-redirect"]?.includes("/cancellation-complete"),
          ).toBe(true);
          expect(await counts(household)).toEqual(expected);
          dropped = true;
        } finally {
          await route.abort("connectionreset");
        }
      },
      { times: 1 },
    );
    await button.click();
    await expect(check).toBeVisible({ timeout: 30_000 });
    expect(dropped).toBe(true);
    await expect(button).toBeDisabled();
    await context.setOffline(true);
    await expect(page.getByTestId("connection-notice")).not.toBeEmpty();
    await context.setOffline(false);
    await expect(page.getByTestId("connection-notice")).toBeEmpty();
    expect(posts()).toBe(1);
    await check.click();
    await expect(page).toHaveURL(/\/en\/cancellation-complete$/);
    await expect(
      page.getByRole("heading", { name: en.Cancellation.doneTitle }),
    ).toBeVisible();
    expect(posts()).toBe(2);
    expect((await session(page)) === before).toBe(true);
    expect(await counts(household)).toEqual(expected);
    await page.goto(path);
    await expect(page.getByTestId("guest-status")).toHaveAttribute(
      "data-status",
      "invalid",
    );
    await expect(check).toHaveCount(0);
    await expect(page.getByText(en.Cancellation.doneTitle)).toHaveCount(0);
    const [audit] = await household.db<
      { proof: string }[]
    >`select payload->>'attemptHash' as proof from public.audit_events
      where home_id=${household.homeId} and kind='invitation_cancelled'`;
    expect(Boolean(audit?.proof)).toBe(true);
    await household.signIn(context);
    await page.goto("/en/activity");
    await expect(page).toHaveURL(/\/en\/activity$/);
    expect((await page.content()).includes(audit!.proof)).toBe(false);
  });
}

test("a missed cancellation stays unconfirmed after explicit checks and reload", async ({
  page,
  context,
  household,
}) => {
  const { button, check, posts, review } = await openReview(
    page,
    `/en/g/${household.parties[0]!.token}`,
  );
  try {
    await context.setOffline(true);
    await expect(page.getByTestId("connection-notice")).not.toBeEmpty();
    await button.click();
    await expect(check).toBeVisible();
  } finally {
    await context.setOffline(false);
  }
  await expect(page.getByTestId("connection-notice")).toBeEmpty();
  expect(posts()).toBe(1);
  await clickAndWaitForPost(page, "check-result");
  await expect(check).toBeEnabled();
  await expect(button).toBeDisabled();
  await expect(review).toContainText(en.Recovery.cancel);
  await expect(review.getByText(en.Cancellation.keep)).toBeHidden();
  expect(await counts(household)).toEqual(untouched);
  await page.reload();
  await expect(button).toHaveAttribute("data-hydrated", "true");
  await expect(check).toHaveCount(0);
  expect(posts()).toBe(2);
  expect(await counts(household)).toEqual(untouched);
});

test("a delayed original cancellation can finish without a second submit", async ({
  page,
  household,
}) => {
  const { button, check, review, posts } = await openReview(
    page,
    `/en/g/${household.parties[0]!.token}`,
  );
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let saved = false;
  await page.route(
    page.url(),
    async (route) => {
      const response = await route.fetch({ maxRedirects: 0 });
      expect(await counts(household)).toEqual(cancelled);
      saved = true;
      await gate;
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  try {
    await button.click();
    await expect.poll(() => saved, { timeout: 30_000 }).toBe(true);
    await expect(button).toBeDisabled();
    await button.evaluate((el) => el.closest("form")!.requestSubmit());
    await expect(review.getByRole("status")).toContainText(
      en.Connection.waiting,
      { timeout: 15_000 },
    );
    await expect(check).toHaveCount(0);
  } finally {
    release();
  }
  await expect(page).toHaveURL(/\/en\/cancellation-complete$/);
  expect(posts()).toBe(1);
  expect(await counts(household)).toEqual(cancelled);
});

for (const legacy of [false, true]) {
  test(`a switched guest session cannot redirect a ${legacy ? "legacy" : "current"} no-visit review to another invitation`, async ({
    page,
    context,
    household,
  }) => {
    const { review } = await openReview(page, await returnLink(household, 0));
    await expect(page.getByTestId("guest-status")).toContainText("Family A");
    if (legacy)
      await review
        .locator(
          "[name=expectedHomeId],[name=expectedInvitationId],[name=expectedPartyId]",
        )
        .evaluateAll((inputs) => inputs.forEach((input) => input.remove()));
    const peer = await context.newPage();
    await peer.goto(await returnLink(household, 1));
    await expect(peer.getByTestId("guest-status")).toContainText("Family B");
    const before = await session(peer);
    await clickAndWaitForPost(page, "confirm-cancellation");
    await expect(review).toContainText(en.Cancellation.changed);
    await expect(page.getByTestId("guest-status")).toContainText("Family B");
    await expect(review.locator("[name=confirmed]")).not.toBeChecked();
    expect((await session(page)) === before).toBe(true);
    expect(await counts(household)).toEqual(untouched);
  });
}
