import { expect, type Page } from "@playwright/test";
import { openHousehold, test, type OpenHousehold } from "./helpers/household";

test.setTimeout(60_000);
// Do not record private POST bodies or subscription URLs on retry.
test.use({ trace: "off" });

async function counts({ db, homeId }: OpenHousehold) {
  const [row] = await db`
    select
      (select count(*)::int from public.calendar_feeds where home_id=${homeId} and revoked_at is null) as active,
      count(*) filter (where kind='calendar_feed_issued')::int as issued,
      count(*) filter (where kind='calendar_feed_revoked')::int as revoked
    from public.audit_events where home_id=${homeId}
  `;
  return row;
}

const empty = { active: 0, issued: 0, revoked: 0 };
const one = { active: 1, issued: 1, revoked: 0 };
const revoked = { active: 0, issued: 1, revoked: 1 };

async function rooms(page: Page, household: OpenHousehold) {
  await household.signIn(page.context());
  await page.goto("/en/rooms");
  const section = page.getByTestId("calendar-feeds");
  const label = section.getByLabel("Feed label");
  await label.fill("Family");
  return {
    section,
    label,
    create: section.getByRole("button", { name: "Create feed" }),
    check: section.getByTestId("check-result"),
    url: section.locator("code"),
    revoke: section.getByRole("button", { name: "Revoke" }),
  };
}

test("a missed Issue stays unconfirmed after reconnection and an explicit lookup", async ({
  page,
  context,
  household,
}) => {
  const { label, create, check, url } = await rooms(page, household);
  let posts = 0;
  page.on("request", (r) => {
    if (r.method() === "POST" && r.headers()["next-action"]) posts++;
  });
  try {
    await context.setOffline(true);
    await expect(page.getByTestId("connection-notice")).not.toBeEmpty();
    await create.click();
    await expect(check).toBeVisible();
    await expect(label).toHaveValue("Family");
    await expect(create).toBeDisabled();
  } finally {
    await context.setOffline(false);
  }
  await expect(page.getByTestId("connection-notice")).toBeEmpty();
  expect(await counts(household)).toEqual(empty);
  expect(posts).toBe(1);
  const response = page.waitForResponse(
    (r) =>
      r.request().method() === "POST" && !!r.request().headers()["next-action"],
  );
  await check.click();
  expect((await response).status()).toBe(200);
  await expect(check).toBeEnabled();
  await expect(create).toBeDisabled();
  await expect(url).toHaveCount(0);
  expect(await counts(household)).toEqual(empty);
  expect(posts).toBe(2);
  await page.reload();
  await expect(check).toHaveCount(0);
  await expect(create).toBeEnabled();
});

test("a dropped Issue reply recovers the same private URL and a lost revoke clears it", async ({
  page,
  household,
}) => {
  const { section, create, check, url, revoke } = await rooms(page, household);
  let original = "";
  let hasEcho = false;
  let posts = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && request.headers()["next-action"]) {
      posts++;
      if (original && request.postData()?.includes(original)) hasEcho = true;
    }
  });
  await page.route(
    page.url(),
    async (route) => {
      try {
        const response = await route.fetch({ maxRedirects: 0 });
        expect(response.status()).toBe(200);
        expect(await counts(household)).toEqual(one);
        original =
          (await response.text()).match(
            /https?:\/\/[^"\s]+\/calendar\/[\w-]{43}/,
          )?.[0] ?? "";
        expect(Boolean(original)).toBe(true);
      } finally {
        await route.abort("connectionreset");
      }
    },
    { times: 1 },
  );
  await create.click();
  await expect(check).toBeVisible();
  expect(posts).toBe(1);
  await expect(create).toBeDisabled();
  await expect(url).toHaveCount(0);
  await check.click();
  await expect(url).toBeVisible();
  expect((await url.textContent()) === original).toBe(true);
  expect(await counts(household)).toEqual(one);
  const [row] = await household.db<
    { id: string }[]
  >`select id from public.calendar_feeds where home_id=${household.homeId}`;
  await expect(section.getByRole("listitem")).toContainText(
    `Ref. ${row!.id.slice(0, 8)}`,
  );
  await expect(revoke).toHaveAttribute("value", row!.id);
  await page.route(
    page.url(),
    async (route) => {
      try {
        const response = await route.fetch({ maxRedirects: 0 });
        expect(response.status()).toBe(200);
        expect(await counts(household)).toEqual(revoked);
      } finally {
        await route.abort("connectionreset");
      }
    },
    { times: 1 },
  );
  await revoke.click();
  await expect(section.getByRole("alert")).toContainText(
    "could not confirm the revocation",
  );
  await expect(url).toHaveCount(0);
  await expect(create).toBeDisabled();
  const opened = page.context().waitForEvent("page");
  await section.getByRole("link", { name: "Check in a new tab" }).click();
  const fresh = await opened;
  try {
    await expect(fresh.getByTestId("calendar-feeds")).toContainText(
      "No active calendar feeds",
    );
  } finally {
    await fresh.close();
  }
  expect(posts).toBe(3);
  expect(hasEcho).toBe(false);
  await page.reload();
  await expect(url).toHaveCount(0);
  await expect(revoke).toHaveCount(0);
});

test("a late original reply cannot duplicate an issue or send the previous secret on a new issue", async ({
  page,
  household,
}) => {
  const { section, label, create, url } = await rooms(page, household);
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let received!: () => void;
  const committed = new Promise<void>((resolve) => {
    received = resolve;
  });
  await page.route(
    page.url(),
    async (route) => {
      const response = await route.fetch();
      expect(response.status()).toBe(200);
      expect(await counts(household)).toEqual(one);
      received();
      await gate;
      await route.fulfill({ response });
    },
    { times: 1 },
  );
  try {
    await create.click();
    await committed;
    await expect(section.locator('button[type="submit"]')).toBeDisabled();
    await expect(label).toHaveAttribute("readonly", "");
    await label.evaluate((input) => input.closest("form")!.requestSubmit());
  } finally {
    release();
  }
  await expect(url).toBeVisible();
  expect(await counts(household)).toEqual(one);
  const first = (await url.textContent())!;
  const [original] = await household.db<
    { id: string }[]
  >`select id from public.calendar_feeds where home_id=${household.homeId}`;
  const post = page.waitForRequest(
    (r) => r.method() === "POST" && !!r.headers()["next-action"],
  );
  await label.fill("Family");
  await create.click();
  expect((await post).postData()?.includes(first)).toBe(false);
  await expect(section.getByRole("listitem")).toHaveCount(2);
  await expect(url).toBeVisible();
  expect((await url.textContent()) === first).toBe(false);
  await page.reload();
  await expect(url).toHaveCount(0);
  const prior = section
    .getByRole("listitem")
    .filter({ hasText: original!.id.slice(0, 8) });
  await prior.getByRole("button").click();
  await expect(section.getByRole("status")).toContainText("Feed revoked");
  await expect(prior).toHaveCount(0);
  expect(await counts(household)).toEqual({ active: 1, issued: 2, revoked: 1 });
  await label.fill("Family");
  await create.click();
  await expect(url).toBeVisible();
  expect((await url.textContent()) === first).toBe(false);
  await section.getByRole("listitem").last().getByRole("button").click();
  await expect(url).toHaveCount(0);
  await expect(section.getByRole("listitem")).toHaveCount(1);
  expect(await counts(household)).toEqual({ active: 1, issued: 3, revoked: 2 });
});

test("a changed account cannot issue from the first host's open page", async ({
  page,
  context,
  household,
}) => {
  const { section, create, url } = await rooms(page, household);
  const other = await openHousehold();
  try {
    await context.clearCookies({ name: /^sb-/ });
    await other.signIn(context);
    await create.click();
    await expect(section.getByRole("alert")).toContainText("account changed");
    await expect(url).toHaveCount(0);
    expect(await counts(household)).toEqual(empty);
    expect(await counts(other)).toEqual(empty);
  } finally {
    await other.close();
  }
});

test("a check after switching hosts discards the proof and requires a fresh Rooms read", async ({
  page,
  context,
  household,
}) => {
  const { section, create, check, url } = await rooms(page, household);
  const other = await openHousehold();
  const original = await context.cookies();
  try {
    await page.route(
      page.url(),
      async (route) => {
        try {
          expect((await route.fetch({ maxRedirects: 0 })).status()).toBe(200);
          expect(await counts(household)).toEqual(one);
        } finally {
          await route.abort("connectionreset");
        }
      },
      { times: 1 },
    );
    await create.click();
    await expect(check).toBeVisible();
    await context.clearCookies({ name: /^sb-/ });
    await other.signIn(context);
    await check.click();
    await expect(check).toHaveCount(0);
    await expect(create).toBeDisabled();
    await expect(url).toHaveCount(0);
    await context.clearCookies({ name: /^sb-/ });
    await context.addCookies(original);
    await section.getByRole("link", { name: "Reload Rooms" }).click();
    await expect(section.getByRole("listitem")).toContainText("Family");
    await expect(create).toBeEnabled();
    await expect(url).toHaveCount(0);
    expect(await counts(household)).toEqual(one);
    expect(await counts(other)).toEqual(empty);
  } finally {
    await other.close();
  }
});

test("submitting before hydration issues one private link and removes it on explicit revocation", async ({
  page,
  household,
}) => {
  await household.signIn(page.context());
  const ready = Promise.withResolvers<void>();
  await page.route(/\/_next\/static\/.*\.js(\?.*)?$/, async (route) => {
    await ready.promise;
    await route.continue();
  });
  const section = page.getByTestId("calendar-feeds");
  const url = section.locator("code");
  try {
    await page.goto("/en/rooms", { waitUntil: "commit" });
    await section.getByLabel("Feed label").fill("Family", { timeout: 15000 });
    await section
      .getByRole("button", { name: "Create feed" })
      .click({ noWaitAfter: true });
  } finally {
    ready.resolve();
  }
  await expect.poll(() => counts(household), { timeout: 15000 }).toEqual(one);
  await expect(url).toBeVisible({ timeout: 30000 });
  const reload = section.getByRole("link", { name: "Reload Rooms" });
  await expect(reload).toBeVisible();
  const firstUrl = await url.innerText();
  let echoed = false;
  page.on("request", (r) => {
    if (r.method() === "POST" && r.postData()?.includes(firstUrl))
      echoed = true;
  });
  await section.getByRole("button", { name: "Revoke" }).click();
  await expect(section).toContainText("No active calendar feeds");
  await expect(url).toHaveCount(0);
  expect(await counts(household)).toEqual(revoked);
  // An immediate native revocation returns a fresh form. A hydrated one can preserve the original issue state.
  if (await reload.isVisible()) await reload.click();
  await section.getByLabel("Feed label").fill("Family");
  await section.getByRole("button", { name: "Create feed" }).click();
  await expect(url).toBeVisible();
  expect(await url.innerText()).not.toBe(firstUrl);
  expect(echoed).toBe(false);
  expect(await counts(household)).toEqual({ active: 1, issued: 2, revoked: 1 });
});
