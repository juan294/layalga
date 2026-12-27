import { clickAndWaitForPost } from "./helpers/async-actions";
import { checkGuestPost } from "./helpers/guest-recovery";
import { randomUUID } from "node:crypto";
import { expect } from "@playwright/test";
import en from "../../messages/en.json" with { type: "json" };
import { SystemClock } from "../../src/core/clock";
import { householdSeason } from "../../src/lib/season";
import {
  loadLiveGuestContact,
  mintGuestCapability,
  registerGuestContact,
  verifyGuestContact,
} from "../../src/core/notifications/guest-contact";
import { test, type OpenHousehold } from "./helpers/household";

test.setTimeout(90_000);
test.use({
  trace: "off",
  householdOptions: {
    rooms: [],
    parties: [{ familyName: "Email Guest Family" }],
  },
});

async function returnLink(
  household: OpenHousehold,
  guest: OpenHousehold["parties"][number],
) {
  const { db, homeId } = household;
  await registerGuestContact(
    db,
    {
      ...guest,
      homeId,
      locale: "en",
      email: "guest@example.test",
      consent: true,
      verifiedGoogle: true,
    },
    new SystemClock(),
  );
  const [contact] = await db<
    { id: string }[]
  >`select id from guest_contacts where invitation_id=${guest.invitationId}`;
  const row = await loadLiveGuestContact(db, contact!.id, new Date());
  const capability = mintGuestCapability(row!, "return", new Date());
  return `/en/guest/return?capability=${encodeURIComponent(capability)}`;
}

test.describe("invited guest", () => {
  test.use({
    householdOptions: {
      parties: [
        { familyName: "Email Guest Family" },
        { familyName: "New Guest Family" },
      ],
    },
  });
  test("repeat session searches carry no old rooms or invitation token", async ({
    household,
    page,
    context,
  }) => {
    const guest = household.parties[0]!;
    await page.goto(await returnLink(household, guest));
    await expect(page.locator("[data-webmcp-guest-search]")).toHaveAttribute(
      "data-hydrated",
      "true",
    );
    const posted: boolean[] = [];
    page.on("request", (r) => {
      if (r.method() === "POST") {
        const body = r.postDataBuffer()!;
        posted.push(
          body.includes("recommendedRoomIds") || body.includes(guest.token),
        );
      }
    });
    for (let i = 0; i < 2; i++) {
      await clickAndWaitForPost(page, "find-options");
      await expect(page.getByTestId("guest-option").first()).toBeVisible();
    }
    expect(posted).toEqual([false, false]);
    await page.locator("[name=notes]").fill("Private arrival notes");
    await page.locator("[name=arrivalTime]").fill("19:30");
    await context.clearCookies();
    await clickAndWaitForPost(page, "find-options");
    await expect(
      page.getByRole("alert").filter({ hasText: en.Guest.invalidLinkBody }),
    ).toBeVisible();
    await expect(page.getByTestId("guest-option")).toHaveCount(0);
    await expect(
      page.locator(
        "[name=notes], [name=arrivalTime], [data-webmcp-guest-search]",
      ),
    ).toHaveCount(0);
  });
  test("a return link opened in another tab cannot receive the earlier guest's draft", async ({
    household,
    page,
    context,
  }) => {
    await page.goto(await returnLink(household, household.parties[0]!));
    const search = page.locator("[data-webmcp-guest-search]");
    await expect(search).toHaveAttribute("data-hydrated", "true");
    await clickAndWaitForPost(page, "find-options");
    const notes = page.locator("[name=notes]");
    await notes.fill("Old private notes");
    const other = await context.newPage();
    try {
      await other.goto(await returnLink(household, household.parties[1]!));
      await expect(other.getByTestId("guest-status")).toContainText(
        "New Guest Family",
      );
      await clickAndWaitForPost(page, "guest-submit");
      await expect(
        page.getByRole("alert").filter({ hasText: en.Guest.invalidLinkBody }),
      ).toBeVisible();
      await expect(notes).toHaveCount(0);
      expect(
        await household.db`select id from public.runs where home_id=${household.homeId}`,
      ).toHaveLength(0);
      await page.reload();
      await expect(search).toHaveAttribute("data-hydrated", "true");
      await clickAndWaitForPost(page, "find-options");
      await expect(notes).toHaveValue("");
    } finally {
      await other.close();
    }
  });
});

/** A reconfirmation-pending visit whose guest enrolled an email contact. */
async function enrolledGuest(household: OpenHousehold) {
  const { db } = household;
  const { homeId } = household;
  const { partyId, invitationId, token: originalToken } = household.parties[0]!;
  const visitId = randomUUID();
  await db`insert into public.visits(id,home_id,party_id,invitation_id,stay,adults,status,reconfirm_requested_at) values(${visitId},${homeId},${partyId},${invitationId},daterange(current_date+3,current_date+6,'[)'),2,'reconfirm_pending',now())`;
  // Local-only enrollment and token construction. No email dispatcher or sender is called.
  await registerGuestContact(
    db,
    {
      homeId,
      partyId,
      invitationId,
      email: "guest@example.test",
      locale: "en",
      consent: true,
    },
    new SystemClock(),
  );
  const [contact] = await db<
    { id: string }[]
  >`select id from public.guest_contacts where invitation_id=${invitationId}`;
  const row = await loadLiveGuestContact(db, contact!.id, new Date());
  const verification = mintGuestCapability(row!, "verify", new Date());
  return { db, visitId, invitationId, originalToken, verification };
}

for (const [locale, device] of [
  ["en", "desktop"],
  ["es", "@mobile"],
] as const) {
  test(`${device} ${locale} uses one household photo on Today, invitation links and email sessions`, async ({
    page,
    context,
    household,
  }) => {
    const guest = await enrolledGuest(household);
    const verified = await verifyGuestContact(guest.db, guest.verification);
    const season = householdSeason(new Date(), "Europe/Madrid");
    const palette = season === "verano" ? "invierno" : "verano";
    await page.goto(`/${locale}/sign-in?season=${palette}`);
    const postcard = page.locator(".postcard__art picture");
    await expect(postcard).toHaveCount(1);
    await expect(postcard.locator("source")).toHaveAttribute(
      "srcset",
      `/landing/house-${palette}.webp`,
    );

    await page.goto(
      `/${locale}/guest/return?capability=${encodeURIComponent(verified!.capability)}`,
    );
    const hero = page.getByTestId("today-hero");
    const img = hero.locator("img");
    for (const route of ["/guest", `/g/${guest.originalToken}`, ""]) {
      if (!route) await household.signIn(context);
      await page.goto(`/${locale}${route}?season=${palette}`);
      await expect(page.locator("html")).toHaveAttribute(
        "data-season",
        palette,
      );
      await expect(hero.locator("picture")).toHaveCount(1);
      await expect(hero.locator("source")).toHaveAttribute(
        "srcset",
        `/landing/house-${season}.webp`,
      );
      await expect(img).toHaveAttribute("src", `/landing/house-${season}.jpg`);
      await expect(img).toHaveAttribute("alt", "");
      await expect(img).toHaveCSS("object-fit", "cover");
      await expect(img).toHaveCSS("opacity", "1");
      await expect(img).toHaveJSProperty(
        "currentSrc",
        new URL(`/landing/house-${season}.webp`, page.url()).href,
      );
      await img.evaluate((node: HTMLImageElement) => node.decode());
      await expect(page.getByTestId("today-hero-stamp")).toHaveCount(
        route ? 1 : 0,
      );
    }

    // Let the browser select the JPEG when the source's advertised format is unsupported.
    await hero.locator("source").evaluate((node: HTMLSourceElement) => {
      node.type = "image/x-unsupported";
    });
    await expect(img).toHaveJSProperty(
      "currentSrc",
      new URL(`/landing/house-${season}.jpg`, page.url()).href,
    );
    await img.evaluate((node: HTMLImageElement) => node.decode());
  });
}

for (const committed of [false, true]) {
  test(`verification recovery checks a ${committed ? "committed" : "disconnected"} request without submitting again`, async ({
    household,
    page,
    context,
    playwright,
  }) => {
    const g = await enrolledGuest(household);
    const path = `/en/guest/verify?capability=${encodeURIComponent(g.verification)}`;
    const verified = async () =>
      (
        await g.db`select verified_at is not null as done from guest_contacts where invitation_id=${g.invitationId}`
      )[0]?.done;
    await page.goto(path);
    const button = page.getByTestId("guest-email-verify");
    await expect(button).toHaveAttribute("data-hydrated", "true");
    let posts = 0;
    let committedBeforeDrop = false;
    page.on("request", (r) => {
      if (r.method() === "POST") posts++;
    });
    if (committed) {
      await page.route(
        "**/guest/verify?*",
        async (route) => {
          // Do not let the isolated response's Set-Cookie reach this browser.
          const isolated = await playwright.request.newContext();
          try {
            const result = await isolated.fetch(route.request(), {
              maxRedirects: 0,
            });
            expect(result.headers()["x-action-redirect"]).toContain(
              "/guest?email=enabled",
            );
            committedBeforeDrop = await verified();
          } finally {
            await isolated.dispose();
            await route.abort("connectionreset");
          }
        },
        { times: 1 },
      );
    } else await context.setOffline(true);
    await button.click();
    const check = page.getByTestId("check-result");
    await expect(check).toBeVisible({ timeout: 10000 });
    expect(committedBeforeDrop).toBe(committed);
    await expect(button).toBeDisabled();
    await context.setOffline(false);
    await expect(page.getByTestId("connection-notice")).toBeEmpty();
    expect(await verified()).toBe(committed);
    expect(posts).toBe(1);
    const other = await context.newPage();
    await other.goto("/en/guest");
    await expect(other).toHaveURL(/\/en\/sign-in/);
    await other.goto(path);
    await expect(other.getByTestId("guest-email-verification")).toHaveAttribute(
      "data-valid",
      String(!committed),
    );
    await expect(other.getByTestId("check-result")).toHaveCount(0);
    await other.close();
    await check.click();
    if (committed) {
      await expect(page).toHaveURL(/\/en\/guest\?email=enabled/);
      await expect(page.getByTestId("guest-status")).toHaveAttribute(
        "data-status",
        "reconfirm_pending",
      );
    } else {
      await expect(
        page.getByTestId("guest-email-verification").getByRole("alert"),
      ).toContainText("could not confirm");
      await page.reload();
      await expect(
        page.getByTestId("guest-email-verification"),
      ).toHaveAttribute("data-valid", "true");
      await expect(check).toHaveCount(0);
    }
    expect(posts).toBe(2);
    expect(await verified()).toBe(committed);
    expect(
      await g.db`select id from guest_email_outbox where home_id=${household.homeId}`,
    ).toHaveLength(1);
  });
}

test("a delayed verification keeps its original submit until the reply arrives", async ({
  household,
  page,
}) => {
  const g = await enrolledGuest(household);
  await page.goto(
    `/en/guest/verify?capability=${encodeURIComponent(g.verification)}`,
  );
  const button = page.getByTestId("guest-email-verify");
  await expect(button).toHaveAttribute("data-hydrated", "true");
  let posts = 0;
  const held = Promise.withResolvers<void>();
  await page.route("**/guest/verify?*", async (route) => {
    posts++;
    await held.promise;
    await route.continue();
  });
  try {
    await button.click();
    await expect(button).toBeDisabled();
    await expect(
      page.getByText("Still waiting.", { exact: false }),
    ).toBeVisible({ timeout: 15000 });
    await page
      .getByTestId("guest-email-verification")
      .locator("form")
      .evaluate((f) => (f as HTMLFormElement).requestSubmit());
    expect(posts).toBe(1);
  } finally {
    held.resolve();
  }
  await expect(page).toHaveURL(/\/en\/guest\?email=enabled/);
  expect(posts).toBe(1);
});

test("email verification GET is read-only; explicit POST returns to the real visit for reconfirmation and cancellation", async ({
  household,
  page,
}) => {
  const f = await enrolledGuest(household);
  await page.goto(
    `/en/guest/verify?capability=${encodeURIComponent(f.verification)}`,
  );
  await expect(page.getByTestId("guest-email-verification")).toHaveAttribute(
    "data-valid",
    "true",
  );
  const [before] = await f.db<
    { verified_at: Date | null; status: string }[]
  >`select contact.verified_at, visit.status from public.guest_contacts contact join public.visits visit on visit.invitation_id=contact.invitation_id where contact.invitation_id=${f.invitationId}`;
  expect(before).toEqual({ verified_at: null, status: "reconfirm_pending" });
  await page.getByTestId("guest-email-verify").click();
  await expect(page).toHaveURL(/\/en\/guest\?email=enabled/);
  await expect(page.getByTestId("guest-status")).toHaveAttribute(
    "data-status",
    "reconfirm_pending",
  );
  await expect(page.getByTestId("guest-status")).toContainText(
    "Email Guest Family",
  );
  await expect(page.getByTestId("guest-status")).not.toContainText(
    "synthetic demo",
  );
  await clickAndWaitForPost(page, "reconfirm-yes");
  await expect(page.getByTestId("guest-status")).toHaveAttribute(
    "data-status",
    "reconfirmed",
  );
  await page.locator("#cancel-request summary").click();
  await page.locator('#cancel-request [name="confirmed"]').check();
  await page.getByTestId("confirm-cancellation").click();
  await expect(page).toHaveURL(/\/en\/cancellation-complete$/);
  const [visit] = await f.db<
    { status: string }[]
  >`select status from public.visits where id=${f.visitId}`;
  expect(visit?.status).toBe("cancelled");
  await page.goto(
    `/en/guest/verify?capability=${encodeURIComponent(f.verification)}`,
  );
  await expect(page.getByTestId("guest-email-verification")).toHaveAttribute(
    "data-valid",
    "false",
  );
});

test("checks email preferences after an interrupted save without repeating a registration", async ({
  household,
  page,
}) => {
  const guest = await enrolledGuest(household);
  await verifyGuestContact(guest.db, guest.verification);
  const contact = () =>
    guest.db`select consent,rate_count,email from public.guest_contacts where invitation_id=${guest.invitationId}`;
  const path = `/en/g/${guest.originalToken}`;
  await page.goto(path);
  await page.getByTestId("guest-email-preferences").locator("summary").click();
  await expect(page.getByTestId("guest-email-disable")).toHaveAttribute(
    "data-hydrated",
    "true",
  );
  await checkGuestPost(page, "guest-email-disable", {
    async afterCommit() {
      expect(await contact()).toMatchObject([
        { consent: false, rate_count: 1 },
      ]);
    },
    async verify(fresh, committed) {
      const panel = fresh.getByTestId("guest-email-preferences");
      await panel.locator("summary").click();
      await expect(panel.getByTestId("guest-email-disable")).toHaveCount(
        committed ? 0 : 1,
      );
      if (committed)
        await expect(panel.getByText(en.GuestEmail.disabled)).toBeVisible();
      expect(await contact()).toMatchObject([
        { consent: !committed, rate_count: 1 },
      ]);
    },
  });
  // The registration form is only offered on email-enabled builds. No dispatcher is needed.
  if (process.env.EMAIL !== "ses") return;
  await page.goto(path);
  const preferences = page.getByTestId("guest-email-preferences");
  await preferences.locator("summary").click();
  await expect(page.getByTestId("guest-email-enable")).toHaveAttribute(
    "data-hydrated",
    "true",
  );
  const address = preferences.locator("input[name=email]");
  const consent = preferences.locator("input[name=consent]");
  const email = "changed@example.test";
  await address.fill(email);
  await consent.check();
  await checkGuestPost(page, "guest-email-enable", {
    async beforeRetry() {
      await page.goto(path);
      await preferences.locator("summary").click();
      await address.fill(email);
      await consent.check();
    },
    async afterCommit() {
      expect(await contact()).toEqual([
        { consent: true, rate_count: 2, email },
      ]);
    },
    async verify(fresh, committed) {
      const panel = fresh.getByTestId("guest-email-preferences");
      if (!committed) await panel.locator("summary").click();
      await expect(
        panel.getByText(
          committed ? en.GuestEmail.unverified : en.GuestEmail.disabled,
        ),
      ).toBeVisible();
      expect(await contact()).toMatchObject([
        { consent: committed, rate_count: committed ? 2 : 1 },
      ]);
      await expect(address).toHaveValue(email);
      await expect(consent).toBeChecked();
      await expect(page.getByTestId("guest-email-enable")).toBeDisabled();
    },
  });
});

test("a lost session opt-out reply explains how to check after the session is revoked", async ({
  household,
  page,
}) => {
  const guest = await enrolledGuest(household);
  const verified = await verifyGuestContact(guest.db, guest.verification);
  await page.goto(
    `/en/guest/return?capability=${encodeURIComponent(verified!.capability)}`,
  );
  await page.getByTestId("guest-email-preferences").locator("summary").click();
  await expect(page.getByTestId("guest-email-disable")).toHaveAttribute(
    "data-hydrated",
    "true",
  );
  await checkGuestPost(page, "guest-email-disable", {
    async afterCommit() {
      expect(
        await guest.db`select consent from guest_contacts where invitation_id=${guest.invitationId}`,
      ).toEqual([{ consent: false }]);
    },
    async verify(fresh, committed) {
      if (!committed) {
        await expect(fresh.getByTestId("guest-email-disable")).toHaveCount(1);
        return;
      }
      await expect(fresh).toHaveURL(/\/en\/sign-in/);
      const guidance = page
        .getByRole("alert")
        .filter({ hasText: en.Connection.unknown });
      await expect(guidance).toContainText("original invitation");
      await expect(guidance).toContainText("My visits");
      await fresh.goto(`/en/g/${guest.originalToken}`);
      const panel = fresh.getByTestId("guest-email-preferences");
      await panel.locator("summary").click();
      await expect(panel.getByText(en.GuestEmail.disabled)).toBeVisible();
    },
  });
});

test("reminder return keeps original bearer access and explicit opt-out revokes the email session", async ({
  household,
  page,
}) => {
  const f = await enrolledGuest(household);
  const verified = await verifyGuestContact(
    f.db,
    f.verification,
    new SystemClock(),
  );
  const link = `/en/guest/return?capability=${encodeURIComponent(verified!.capability)}`;
  await page.goto(link);
  await expect(page).toHaveURL(/\/en\/guest$/);
  expect(new URL(page.url()).origin).toBe(
    new URL(process.env.E2E_BASE_URL ?? "http://127.0.0.1:3008").origin,
  );
  await expect(page.getByTestId("guest-status")).toHaveAttribute(
    "data-status",
    "reconfirm_pending",
  );
  await page.getByTestId("guest-email-preferences").locator("summary").click();
  await page.getByTestId("guest-email-disable").click();
  await expect(page).toHaveURL(/\/en\/guest\/email-status$/);
  await page.goto(link);
  await expect(page.getByTestId("guest-email-verification")).toHaveAttribute(
    "data-valid",
    "false",
  );
  await page.goto(`/en/g/${f.originalToken}`);
  await expect(page.getByTestId("guest-status")).toHaveAttribute(
    "data-status",
    "reconfirm_pending",
  );
});

test("a signed-in guest can sign out from the email verification page", async ({
  page,
  context,
  requester,
}) => {
  await requester.signIn(context);
  await page.goto("/en/guest/verify?invalid=1");
  await page.getByRole("button", { name: en.Brand.signOut }).click();
  await expect(page).toHaveURL(/\/en\/sign-in$/);
});
