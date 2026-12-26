import { randomUUID } from "node:crypto";
import { renderToStaticMarkup } from "react-dom/server";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import en from "../../../messages/en.json";
import es from "../../../messages/es.json";
import { closeDatabase, getDatabaseConnection } from "@/core/db/client";
import { localWebDatabase } from "@/test-support/local-supabase";
import { loadHubStatuses } from "@/app/[locale]/(host)/hub-status";
import { HostOutcomes } from "./host-outcomes";

vi.mock("next-intl/server", () => ({
  getTranslations: async ({ locale }: { locale: "en" | "es" }) => {
    const messages = (locale === "es" ? es : en).HostOutcomes as Record<
      string,
      string | Record<string, string>
    >;
    return (key: string) => {
      const [group, name] = key.split(".");
      return name
        ? (messages[group!] as Record<string, string>)[name]
        : messages[group!];
    };
  },
}));

const sql = getDatabaseConnection().sql;
afterAll(() => closeDatabase());
const web = localWebDatabase();
afterAll(() => web.sql.end({ timeout: 5 }));

async function fixture(
  status: "reconfirm_pending" | "escalated" | "confirmed" | "reconfirmed",
) {
  const homeId = randomUUID();
  const hostId = randomUUID();
  const partyId = randomUUID();
  const invitationId = randomUUID();
  await sql`insert into public.homes(id,name,timezone)
    values(${homeId},${`Outcome review ${homeId}`},'Europe/Madrid')`;
  await sql`insert into public.hosts(id,home_id,display_name,locale)
    values(${hostId},${homeId},'Synthetic host','en')`;
  await sql`insert into public.parties(id,home_id,family_name,locale)
    values(${partyId},${homeId},'Synthetic unanswered visit','en')`;
  await sql`insert into public.invitations(id,home_id,host_id,party_id,raw_message)
    values(${invitationId},${homeId},${hostId},${partyId},'Synthetic invitation')`;
  await sql`insert into public.visits(home_id,party_id,invitation_id,stay,adults,status,confirmed_at,reconfirm_requested_at)
    values(${homeId},${partyId},${invitationId},daterange('2027-09-19','2027-09-22','[)'),2,${status},'2027-09-01T09:00:00Z','2027-09-16T07:00:00Z')`;
  return { homeId, hostId };
}

async function hub(homeId: string, hostId: string) {
  return loadHubStatuses(web.db, homeId, hostId, ["2027-09-01", "2027-10-01"]);
}

async function escalation(homeId: string) {
  await sql`update public.visits set reconfirm_requested_at=now()-interval '2 days' where home_id=${homeId}`;
  const [notice] = await sql<{ id: string; host_id: string }[]>`
    insert into public.notifications(home_id,recipient_kind,recipient_id,visit_id,kind,body_en,body_es)
    select v.home_id, 'host', h.id, v.id, 'reconfirm_escalation', 'Review', 'Revisa'
    from public.visits v join public.hosts h on h.home_id=v.home_id where v.home_id=${homeId}
    returning id,recipient_id as host_id`;
  return notice!;
}

describe("Today host email warning", () => {
  it.each(["sending", "failed", "unknown", "exhausted"])(
    "reports delivery status %s until the visit is resolved",
    async (status) => {
      const { homeId } = await fixture("escalated");
      try {
        await sql`update public.visits set stay=daterange(current_date+3,current_date+6,'[)') where home_id=${homeId}`;
        const { id, host_id: hostId } = await escalation(homeId);
        expect((await hub(homeId, hostId)).emailPingsEnabled).toBe(true);
        await sql`insert into public.host_email_pings(home_id,host_id,source_id,kind,to_address,subject,status)
        values(${homeId},${hostId},${id},'reconfirm_escalation','private@example.test','Private alert',${status})`;
        expect((await hub(homeId, hostId)).emailDeliveryUnconfirmed).toBe(true);
        await sql`update public.host_email_pings set error_name='ObsoleteNotification' where home_id=${homeId}`;
        expect((await hub(homeId, hostId)).emailDeliveryUnconfirmed).toBe(
          false,
        );
        await sql`update public.host_email_pings set error_name=null where home_id=${homeId}`;
        await sql`update public.visits set status='reconfirmed' where home_id=${homeId}`;
        expect((await hub(homeId, hostId)).emailDeliveryUnconfirmed).toBe(
          false,
        );
      } finally {
        await sql`delete from public.homes where id=${homeId}`;
      }
    },
  );

  it("ignores the prior escalation after a stay moves and the guest receives a new request", async () => {
    const { homeId, hostId } = await fixture("escalated");
    try {
      const notice = await escalation(homeId);
      await sql`update visits set stay=daterange(current_date+3,current_date+6,'[)') where home_id=${homeId}`;
      await sql`insert into host_email_pings(home_id,host_id,source_id,kind,to_address,subject,status)
        values(${homeId},${hostId},${notice.id},'reconfirm_escalation','old@example.test','Alert','unknown')`;
      expect((await hub(homeId, hostId)).emailDeliveryUnconfirmed).toBe(true);
      await sql`update notifications set created_at=now()-interval '1 day' where id=${notice.id}`;
      await sql`update visits set stay=daterange(current_date+6,current_date+9,'[)'), reconfirm_requested_at=now() where home_id=${homeId}`;
      expect((await hub(homeId, hostId)).emailDeliveryUnconfirmed).toBe(false);
    } finally {
      await sql`delete from homes where id=${homeId}`;
    }
  });

  it("ignores an escalation addressed to another host or outside current visits", async () => {
    const { homeId, hostId } = await fixture("escalated");
    try {
      const notice = await escalation(homeId);
      const peer = randomUUID();
      await sql`insert into public.hosts(id,home_id,display_name,locale) values(${peer},${homeId},'Other host','es')`;
      await sql`update public.visits set stay=daterange(current_date+3,current_date+6,'[)') where home_id=${homeId}`;
      await sql`insert into public.host_email_pings(home_id,host_id,source_id,kind,to_address,subject,status)
        values(${homeId},${peer},${notice.id},'reconfirm_escalation','peer@example.test','Alert','unknown')`;
      expect((await hub(homeId, peer)).emailDeliveryUnconfirmed).toBe(false);
      await sql`update public.host_email_pings set host_id=${hostId} where home_id=${homeId}`;
      expect((await hub(homeId, hostId)).emailDeliveryUnconfirmed).toBe(true);
      await sql`update public.visits set stay=daterange(current_date-4,current_date-1,'[)') where home_id=${homeId}`;
      expect((await hub(homeId, hostId)).emailDeliveryUnconfirmed).toBe(false);
    } finally {
      await sql`delete from public.homes where id=${homeId}`;
    }
  });

  it("only warns the host and home whose open decision had a delivery problem", async () => {
    const { homeId, hostId: first } = await fixture("confirmed");
    const { homeId: otherHome, hostId: other } = await fixture("confirmed");
    try {
      const peer = randomUUID(),
        decision = randomUUID();
      await sql`insert into public.hosts(id,home_id,display_name,locale) values(${peer},${homeId},'Other host','es')`;
      await sql`with run as (
        insert into public.runs(home_id,session_id,task,status) values(${homeId},'approval','host_capture','interrupted') returning id
      ) insert into public.pending_decisions(id,home_id,run_id,agent_session_id,interrupt_id,interrupt_name,reason,status)
        select ${decision},${homeId},run.id,'approval','notice','host_decision','{}','pending' from run`;
      // The source is polymorphic. A receipt can contain an ID from another home.
      await sql`insert into public.host_email_pings(home_id,host_id,source_id,kind,to_address,subject,status) values
        (${homeId},${first},${decision},'pending_decision','private@example.test','Secret subject','unknown'),
        (${otherHome},${other},${decision},'pending_decision','private@example.test','Secret subject','unknown')`;
      const status = await hub(homeId, first);
      expect(status.emailDeliveryUnconfirmed).toBe(true);
      expect(JSON.stringify(status)).not.toMatch(
        /private@example.test|Secret subject/,
      );
      expect((await hub(homeId, peer)).emailDeliveryUnconfirmed).toBe(false);
      expect((await hub(otherHome, other)).emailDeliveryUnconfirmed).toBe(
        false,
      );
      for (const settled of ["sent", "reserved", "dispatching", "retryable"]) {
        await sql`update public.host_email_pings set status=${settled} where home_id=${homeId}`;
        expect((await hub(homeId, first)).emailDeliveryUnconfirmed).toBe(false);
      }
      await sql`update public.host_email_pings set status='exhausted' where home_id=${homeId}`;
      expect((await hub(homeId, first)).emailDeliveryUnconfirmed).toBe(true);
      await sql`update public.pending_decisions set status='declined' where id=${decision}`;
      expect((await hub(homeId, first)).emailDeliveryUnconfirmed).toBe(false);
    } finally {
      await sql`delete from public.homes where id in (${homeId},${otherHome})`;
    }
  });

  it("honours local arrival and withdrawal without waiting for the stay list's expiry update", async () => {
    const { homeId, hostId } = await fixture("confirmed"),
      userId = randomUUID();
    try {
      await sql`insert into auth.users(id) values(${userId})`;
      // Pick a household whose date differs from UTC, independent of test time.
      const [home] = await sql<{ today: string }[]>`
        update public.homes h set timezone=case
          when (now() at time zone 'Pacific/Kiritimati')::date>(now() at time zone 'UTC')::date
          then 'Pacific/Kiritimati' else 'Pacific/Honolulu' end
        where h.id=${homeId} returning (now() at time zone h.timezone)::date::text as today`;
      const [listing] =
        await sql`insert into public.household_public_listings(home_id,display_name,search_name,published)
        values(${homeId},'Host test','host test',true) returning handle`;
      const [room] =
        await sql`insert into public.rooms(home_id,name,beds) values(${homeId},'Guest room',2) returning id`;
      const [request] =
        await sql`insert into public.stay_requests(home_id,listing_handle,display_name,requester_id,requester_email,
        idempotency_key,payload_hash,stay,adults,children,pets,room_ids,room_terms,overflow_consent,notes,requests,locale)
        values(${homeId},${listing!.handle},'Host test',${userId},'guest@example.test',${randomUUID()},${"a".repeat(64)},
        daterange(${home!.today}::date,${home!.today}::date+3,'[)'),2,0,0,array[${room!.id}::uuid],
        '[{"guestLabel":"Guest room"}]'::jsonb,false,'','','en') returning id`;
      await sql`insert into public.host_email_pings(home_id,host_id,source_id,kind,to_address,subject,status)
        values(${homeId},${hostId},${request!.id},'pending_stay_request','host@example.test','Alert','exhausted')`;
      const warned = async () =>
        (await hub(homeId, hostId)).emailDeliveryUnconfirmed;
      expect(await warned()).toBe(true);
      await sql`update public.stay_requests set stay=daterange(lower(stay)-1,upper(stay),'[)') where id=${request!.id}`;
      expect(await warned()).toBe(false);
      await sql`update public.stay_requests set stay=daterange(lower(stay)+1,upper(stay),'[)'),status='withdrawn',terminal_at=now(),version=version+1 where id=${request!.id}`;
      expect(await warned()).toBe(false);
    } finally {
      await sql`delete from public.homes where id=${homeId}`;
      await sql`delete from auth.users where id=${userId}`;
    }
  });
});

describe("current host outcomes on the scheduled arrival day", () => {
  // Madrid has reached the scheduled arrival day; UTC is still the previous day.
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2027-09-18T22:15:00Z"));
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each([
    ["reconfirm_pending", "en"],
    ["reconfirm_pending", "es"],
    ["escalated", "en"],
    ["escalated", "es"],
  ] as const)(
    "preserves %s and its next action in %s",
    async (status, locale) => {
      const { homeId } = await fixture(status);
      try {
        const html = renderToStaticMarkup(
          await HostOutcomes({ homeId, locale }),
        );
        const messages = (locale === "es" ? es : en).HostOutcomes;
        expect(html).toContain(`data-visit-outcome="${status}"`);
        expect(html).toContain(messages.status[status]);
        expect(html).toContain(messages.next[status]);
        expect(html).not.toContain('data-visit-outcome="arrived"');
      } finally {
        await sql`delete from public.homes where id=${homeId}`;
      }
    },
  );

  it.each(["confirmed", "reconfirmed"] as const)(
    "allows the scheduled date outcome for a %s visit without claiming physical arrival",
    async (status) => {
      const { homeId } = await fixture(status);
      try {
        const html = renderToStaticMarkup(
          await HostOutcomes({ homeId, locale: "en" }),
        );
        expect(html).toContain('data-visit-outcome="arrived"');
        expect(html).toContain(en.HostOutcomes.status.arrived);
        expect(html).not.toMatch(/guest(?:s)? (?:has|have) arrived/i);
      } finally {
        await sql`delete from public.homes where id=${homeId}`;
      }
    },
  );
});
