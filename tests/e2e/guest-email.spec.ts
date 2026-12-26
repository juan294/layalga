import { clickAndWaitForPost } from "./helpers/async-actions";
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
  householdOptions: {
    rooms: [],
    parties: [{ familyName: "Email Guest Family" }],
  },
});

test.describe("invited guest", () => {
  test.use({
    householdOptions: { parties: [{ familyName: "Email Guest Family" }] },
  });
  test("repeat session searches carry no old rooms or invitation token", async ({
    household,
    page,
    context,
  }) => {
    const { db, homeId } = household;
    const guest = household.parties[0]!;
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
    await page.goto(
      `/en/guest/return?capability=${encodeURIComponent(capability)}`,
    );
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
    await context.clearCookies();
    await clickAndWaitForPost(page, "find-options");
    await expect(
      page.getByRole("alert").filter({ hasText: en.Guest.invalidLinkBody }),
    ).toBeVisible();
    await expect(page.getByTestId("guest-option")).toHaveCount(0);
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
