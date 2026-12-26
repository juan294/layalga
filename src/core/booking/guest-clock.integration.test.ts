import { randomUUID } from "node:crypto";
import { renderToStaticMarkup } from "react-dom/server";
import postgres from "postgres";
import { afterAll, afterEach, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const session = vi.hoisted(() => ({ userId: "", capability: "" }));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () =>
    (await import("@/test-support/web-session")).webSession(async () => ({
      data: { user: { id: session.userId } },
    })),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (key: string) =>
      key === GUEST_EMAIL_COOKIE ? { value: session.capability } : undefined,
  }),
}));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("next-intl/server", async () => ({
  ...(await import("@/test-support/next-intl-server")),
  getMessages: async () => (await import("../../../messages/en.json")).default,
}));
import HostTodayPage from "@/app/[locale]/(host)/page";
import GuestPage from "@/app/[locale]/g/[token]/page";
import GuestSessionPage from "@/app/[locale]/guest/page";
import { GuestShell } from "@/components/guest/guest-shell";
import { GUEST_EMAIL_COOKIE } from "@/lib/auth/guest-email-cookie";
import { createFixtureHousehold } from "@/test-support/fixture-household";
import {
  registerGuestContact,
  loadLiveGuestContact,
  mintGuestCapability,
} from "@/core/notifications/guest-contact";
import { findGuestOptionsForAuthority } from "./guest-actions";
import { closeDatabase } from "@/core/db/client";

const db = postgres(
  process.env.DATABASE_URL ??
    "postgresql://postgres:postgres@127.0.0.1:54622/postgres",
  { prepare: false, max: 2 },
);
afterAll(async () => {
  await db.end({ timeout: 5 });
  await closeDatabase();
});
afterEach(() => vi.unstubAllEnvs());

it("Today and both guest routes use the new household season before UTC midnight", async () => {
  const home = await createFixtureHousehold(db, {
    label: `Season ${randomUUID()}`,
    tokenSecret: process.env.LINK_TOKEN_SECRET!,
  });
  const guest = home.parties[0]!;
  session.userId = randomUUID();
  try {
    await db`insert into auth.users(id) values (${session.userId})`;
    await db`update public.hosts set auth_user_id=${session.userId} where id=${home.hostIds[0]!}`;
    await registerGuestContact(db, {
      ...guest,
      homeId: home.homeId,
      email: "season@example.test",
      locale: "en",
      consent: true,
      verifiedGoogle: true,
    });
    const [row] = await db<
      { id: string }[]
    >`select id from public.guest_contacts where invitation_id=${guest.invitationId}`;
    const contact = await loadLiveGuestContact(db, row!.id, new Date());
    vi.useFakeTimers({ toFake: ["Date"] });
    for (const [month, season] of [
      ["03", "primavera"],
      ["06", "verano"],
      ["09", "otono"],
      ["12", "invierno"],
    ]) {
      vi.setSystemTime(new Date(`2026-${month}-20T23:30:00Z`));
      session.capability = mintGuestCapability(contact!, "return", new Date());
      const request = {
        params: Promise.resolve({ locale: "en" as const }),
        searchParams: Promise.resolve({}),
      };
      const host = await HostTodayPage(request);
      const heroes = [renderToStaticMarkup(host.props.children[0])];
      const link = await GuestPage({
        ...request,
        params: Promise.resolve({ locale: "en", token: guest.token }),
      });
      for (const page of [link, await GuestSessionPage(request)]) {
        expect(page.type).toBe(GuestShell);
        // Exercise the real shell without rendering unrelated interactive controls.
        heroes.push(
          renderToStaticMarkup(
            await GuestShell({
              ...page.props,
              primaryPanel: null,
              managePanel: null,
            }),
          ),
        );
      }
      for (const hero of heroes) {
        expect(hero.match(/house-[^.]+\.webp/g)).toEqual([
          `house-${season}.webp`,
        ]);
      }
    }
  } finally {
    vi.useRealTimers();
    await home.cleanup();
    await db`delete from auth.users where id=${session.userId}`;
  }
});

it.each(["expired", "live", "private"] as const)(
  "guest search respects %s occupancy at the current time",
  async (scenario) => {
    vi.stubEnv("MEMORY", "none");
    const homeId = randomUUID(),
      hostId = randomUUID(),
      partyId = randomUUID(),
      invitationId = randomUUID(),
      otherInvitationId = randomUUID(),
      otherPartyId = randomUUID(),
      visitId = randomUUID(),
      roomId = randomUUID();
    const now = new Date();
    const from = new Date(now.getTime() + 7 * 86_400_000)
      .toISOString()
      .slice(0, 10);
    const to = new Date(now.getTime() + 9 * 86_400_000)
      .toISOString()
      .slice(0, 10);
    try {
      await db`insert into public.homes(id,name,timezone) values(${homeId},${`Guest clock regression ${homeId}`},'Europe/Madrid')`;
      await db`insert into public.hosts(id,home_id,display_name,locale) values(${hostId},${homeId},'Host','en')`;
      await db`insert into public.parties(id,home_id,family_name,locale) values(${partyId},${homeId},'Guest','en'),(${otherPartyId},${homeId},'Other guest','en')`;
      await db`insert into public.invitations(id,home_id,host_id,party_id,raw_message) values(${invitationId},${homeId},${hostId},${partyId},'Visit'),(${otherInvitationId},${homeId},${hostId},${otherPartyId},'Other visit')`;
      await db`insert into public.rooms(id,home_id,name,beds,guest_label,floor_label,sleeping_arrangement,maximum_capacity,inventory_state) values(${roomId},${homeId},'Room',2,'Room','Ground floor','Double bed',2,'available')`;
      await db`insert into public.visits(id,home_id,party_id,invitation_id,stay,adults,pets,status,hold_expires_at) values(${visitId},${homeId},${otherPartyId},${otherInvitationId},daterange(${from}::date,${to}::date,'[)'),2,1,'hold',${new Date(now.getTime() + (scenario === "expired" ? -30 : 30) * 60_000).toISOString()})`;
      await db`insert into public.visit_rooms(home_id,room_id,visit_id,stay) values(${homeId},${roomId},${visitId},daterange(${from}::date,${to}::date,'[)'))`;
      if (scenario === "private") {
        const blockId = randomUUID();
        await db`delete from public.visit_rooms where visit_id=${visitId}`;
        await db`insert into public.private_room_blocks(id,home_id,stay,public_label,created_by_host_id,idempotency_key,request_hash) values(${blockId},${homeId},daterange(${from}::date,${to}::date,'[)'),'Private use',${hostId},${randomUUID()},${randomUUID()})`;
        await db`insert into public.visit_rooms(home_id,room_id,private_block_id,stay) values(${homeId},${roomId},${blockId},daterange(${from}::date,${to}::date,'[)'))`;
      }
      const result = await findGuestOptionsForAuthority(
        { id: invitationId, homeId, partyId },
        {
          from,
          to,
          nights: 2,
          adults: 2,
          children: 0,
          pets: scenario === "expired" ? 1 : 0,
        },
      );
      expect(result.status).toBe(scenario === "expired" ? "success" : "error");
      if (scenario === "expired")
        expect(result.options[0]?.recommendedRoomIds).toEqual([roomId]);
      else expect(result.options).toEqual([]);
    } finally {
      await db`delete from public.homes where id=${homeId}`;
    }
  },
);
