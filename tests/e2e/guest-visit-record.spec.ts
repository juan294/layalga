import { randomUUID } from "node:crypto";

import { expect, type Locator, type Page } from "@playwright/test";

import en from "../../messages/en.json" with { type: "json" };
import { clickAndWaitForPost } from "./helpers/async-actions";
import { checkGuestPost } from "./helpers/guest-recovery";
import { test, type OpenHousehold } from "./helpers/household";

type VisitStatus = "cancelled" | "confirmed" | "reconfirm_pending";

test.use({
  householdOptions: {
    rooms: [],
    parties: [{ familyName: "Guest Visit Record Family", pets: 1 }],
  },
});

/** Records one visit in the given status and returns the guest's link token. */
async function visitToken(
  household: OpenHousehold,
  status: VisitStatus,
): Promise<string> {
  const guest = household.parties[0]!;
  await household.db`insert into public.visits(id,home_id,party_id,invitation_id,stay,adults,children,pets,status) values(${randomUUID()},${household.homeId},${guest.partyId},${guest.invitationId},daterange(current_date+3,current_date+6,'[)'),2,0,1,${status})`;
  return guest.token;
}

async function expectRenderedVisit(page: Page, status: VisitStatus) {
  const guestStatus = page.getByTestId("guest-status");
  await expect(guestStatus).toHaveAttribute("data-status", status);
  await expect(
    page.getByTestId("today-hero").getByRole("heading", { level: 1 }),
  ).toBeVisible();
  await expect(page.getByTestId("today-hero-stamp")).toHaveText(/\S/);
  await expect(page.getByTestId("guest-room-count")).toBeVisible();
  await expect(page.getByTestId("guest-room-labels")).toBeVisible();

  const factList = page
    .getByTestId("guest-room-count")
    .locator("xpath=ancestor::dl");
  const borderWidths = await factList
    .locator("dt, dd")
    .evaluateAll((items) =>
      items.map((item) => getComputedStyle(item).borderBottomWidth),
    );
  expect(borderWidths.length).toBeGreaterThan(0);
  for (const width of borderWidths) expect(width).not.toBe("0px");

  const panel = page.getByTestId("guest-primary-panel");
  await expectNonTransparentPanel(panel);
}

async function expectNonTransparentPanel(panel: Locator) {
  const styles = await panel.evaluate((element) => {
    const computed = getComputedStyle(element);
    return {
      backgroundColor: computed.backgroundColor,
      borderTopWidth: computed.borderTopWidth,
    };
  });
  expect(styles.backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
  expect(styles.borderTopWidth).not.toBe("0px");
}

test("renders a confirmed visit with facts and guest actions", async ({
  household,
  page,
}) => {
  const token = await visitToken(household, "confirmed");
  await page.goto(`/en/g/${token}`);

  await expectRenderedVisit(page, "confirmed");
  await expect(page.getByTestId("request-change")).toBeVisible();
  await expect(page.getByTestId("reconfirm-yes")).toHaveCount(0);
});

test("renders a cancelled visit with facts and no guest actions", async ({
  household,
  page,
}) => {
  const token = await visitToken(household, "cancelled");
  await page.goto(`/en/g/${token}`);

  await expectRenderedVisit(page, "cancelled");
  await expect(page.getByTestId("request-change")).toHaveCount(0);
  await expect(page.getByTestId("reconfirm-yes")).toHaveCount(0);
});

test("keeps a change request through refusal and a lost reply without another write", async ({
  household,
  page,
}) => {
  test.setTimeout(60_000);
  const token = await visitToken(household, "confirmed");
  await page.goto(`/en/g/${token}`);
  const button = page.getByTestId("request-change");
  await expect(button).toHaveAttribute("data-hydrated", "true");
  const message = "We will arrive an hour later.";
  const field = page.locator("[name=message]");
  await field.fill(message);
  const changes = () =>
    household.db`select payload->>'message' as message, request_attempt_count from public.runs where home_id=${household.homeId} and task='guest_change'`;
  await checkGuestPost(page, "request-change", {
    async afterCommit() {
      expect(await changes()).toMatchObject([
        { message, request_attempt_count: 1 },
      ]);
      await expect(
        page.getByRole("status").filter({ hasText: en.Connection.waiting }),
      ).toBeVisible({ timeout: 15_000 });
      await expect(button).toBeDisabled();
      await expect(field).toHaveValue(message);
    },
    async verify(fresh, committed) {
      await expect(fresh.getByTestId("guest-status")).toHaveAttribute(
        "data-status",
        "confirmed",
      );
      expect(await changes()).toHaveLength(committed ? 1 : 0);
      await expect(field).toHaveValue(message);
    },
  });
});

test("checks direct reconfirmation after refusal and a lost reply", async ({
  household,
  page,
}) => {
  const token = await visitToken(household, "reconfirm_pending");
  await page.goto(`/en/g/${token}`);
  await expect(page.getByTestId("reconfirm-yes")).toHaveAttribute(
    "data-hydrated",
    "true",
  );
  const statuses = () =>
    household.db`select status,reconfirmed_at is not null as answered from public.visits where home_id=${household.homeId}`;
  await checkGuestPost(page, "reconfirm-yes", {
    async afterCommit() {
      expect(await statuses()).toEqual([
        { status: "reconfirmed", answered: true },
      ]);
    },
    async verify(fresh, committed) {
      const status = committed ? "reconfirmed" : "reconfirm_pending";
      await expect(fresh.getByTestId("guest-status")).toHaveAttribute(
        "data-status",
        status,
      );
      expect(await statuses()).toEqual([{ status, answered: committed }]);
      await expect(fresh.getByTestId("reconfirm-yes")).toHaveCount(
        committed ? 0 : 1,
      );
    },
  });
});

test("waits for a delayed direct yes without sending twice or declaring an error", async ({
  household,
  page,
}) => {
  test.setTimeout(60_000);
  const token = await visitToken(household, "reconfirm_pending");
  await page.goto(`/en/g/${token}`);
  const button = page.getByTestId("reconfirm-yes");
  await expect(button).toHaveAttribute("data-hydrated", "true");
  const release = Promise.withResolvers<void>();
  let posts = 0;
  await page.route(page.url(), async (route) => {
    if (route.request().method() === "POST") {
      posts++;
      await release.promise;
    }
    await route.continue();
  });
  try {
    await button.click();
    await expect(button).toBeDisabled();
    await expect(page.getByText(en.Guest.reconfirming)).toBeVisible();
    const waiting = page
      .getByRole("status")
      .filter({ hasText: en.Connection.waiting });
    await expect(waiting).toBeVisible({ timeout: 15_000 });
    await expect(
      waiting.getByRole("link", { name: en.Connection.check }),
    ).toBeVisible();
    await expect(page.getByTestId("connection-notice")).toBeEmpty();
    await expect(button).toBeDisabled();
    await button.evaluate((node) => node.closest("form")!.requestSubmit());
    expect(posts).toBe(1);
  } finally {
    release.resolve();
  }
  await expect(page.getByTestId("guest-status")).toHaveAttribute(
    "data-status",
    "reconfirmed",
  );
  expect(posts).toBe(1);
});

test("a stale yes cannot undo escalation, even when the offline hint was inaccurate", async ({
  household,
  page,
}) => {
  const token = await visitToken(household, "reconfirm_pending");
  await page.goto(`/en/g/${token}`);
  await expect(page.getByTestId("reconfirm-yes")).toHaveAttribute(
    "data-hydrated",
    "true",
  );
  await household.db`update public.visits set status='escalated', escalated_at=now() where home_id=${household.homeId}`;
  await page.evaluate(() => {
    Object.defineProperty(navigator, "onLine", {
      value: false,
      configurable: true,
    });
    window.dispatchEvent(new Event("offline"));
  });
  await expect(page.getByTestId("connection-notice")).toHaveText(
    en.Connection.offline,
  );
  await clickAndWaitForPost(page, "reconfirm-yes");
  await expect(page.getByTestId("guest-status")).toHaveAttribute(
    "data-status",
    "escalated",
  );
  expect(
    await household.db`select status,reconfirmed_at from public.visits where home_id=${household.homeId}`,
  ).toEqual([{ status: "escalated", reconfirmed_at: null }]);
});

test("renders the reconfirmation primary button with fill and contrasting text", async ({
  household,
  page,
}) => {
  const token = await visitToken(household, "reconfirm_pending");
  await page.goto(`/en/g/${token}`);

  const primaryButton = page.getByTestId("reconfirm-yes");
  await expect(primaryButton).toBeVisible();
  const styles = await primaryButton.evaluate((element) => {
    const computed = getComputedStyle(element);
    return {
      backgroundColor: computed.backgroundColor,
      color: computed.color,
    };
  });
  expect(styles.backgroundColor).not.toBe("rgba(0, 0, 0, 0)");
  expect(styles.color).not.toBe(styles.backgroundColor);
});
