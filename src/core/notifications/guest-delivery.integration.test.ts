import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { localAdmin, localWebDatabase } from "@/test-support/local-supabase";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { FakeClock } from "../clock";
import { EmailNotSentError } from "./ses-client";
import {
  registerGuestContact,
  loadGuestContact,
  mintGuestCapability,
  loadLiveGuestContact,
  listAccountEmailState,
  inspectGuestVerification,
  verifyGuestContact,
  resolveGuestReturnCapability,
  disableGuestContact,
} from "./guest-contact";
import {
  dispatchGuestEmailPings,
  loadGuestDeliveryFacts,
} from "./guest-outbox";

const connection =
  process.env.DATABASE_URL ??
  "postgresql://postgres:postgres@127.0.0.1:54622/postgres";
const db = postgres(connection, { prepare: false, max: 5 });
const secret = "guest-delivery-test-secret-at-least-32-bytes";
const clock = () => new FakeClock(new Date("2026-09-10T09:00:00Z"));
afterAll(() => db.end({ timeout: 5 }));
afterEach(() => vi.unstubAllEnvs());
async function fixture() {
  const homeId = randomUUID(),
    hostId = randomUUID(),
    partyId = randomUUID(),
    invitationId = randomUUID();
  await db`insert into public.homes(id,name,timezone) values(${homeId},${homeId},'Europe/Madrid')`;
  await db`insert into public.hosts(id,home_id,display_name,locale) values(${hostId},${homeId},'Host','en')`;
  await db`insert into public.parties(id,home_id,family_name,locale) values(${partyId},${homeId},'Private Family','en')`;
  await db`insert into public.invitations(id,home_id,host_id,party_id,raw_message,link_token,link_token_expires_at) values(${invitationId},${homeId},${hostId},${partyId},'Private invitation',${randomUUID()},'2027-01-01')`;
  return { homeId, hostId, partyId, invitationId };
}
function emailEnv() {
  vi.stubEnv("SES_REGION", "us-east-1");
  vi.stubEnv("EMAIL", "ses");
  vi.stubEnv("SES_FROM_ADDRESS", "noreply@example.test");
  vi.stubEnv("APP_URL", "https://example.test");
  vi.stubEnv("LINK_TOKEN_SECRET", secret);
}

async function chase(f: Awaited<ReturnType<typeof fixture>>, now: Date) {
  const visitId = randomUUID(),
    jobId = randomUUID(),
    notificationId = randomUUID();
  await db`insert into public.visits(id,home_id,party_id,invitation_id,stay,adults,status,reconfirm_requested_at) values(${visitId},${f.homeId},${f.partyId},${f.invitationId},daterange('2026-09-13','2026-09-16','[)'),2,'reconfirm_pending',${now.toISOString()})`;
  await db`insert into public.scheduled_jobs(id,home_id,visit_id,kind,due_at,status) values(${jobId},${f.homeId},${visitId},'reconfirm_chase',${now.toISOString()},'done')`;
  await db`insert into public.notifications(id,home_id,recipient_kind,recipient_id,visit_id,scheduled_job_id,kind,body_en,body_es,created_at) values(${notificationId},${f.homeId},'party',${f.partyId},${visitId},${jobId},'reconfirm_chase','Confirm','Confirma',${now.toISOString()})`;
  return { visitId, jobId, notificationId };
}

describe("recovering a verified email", () => {
  const attempt = "ab".repeat(32);
  async function setup() {
    const f = await fixture(),
      time = clock();
    const input = {
      ...f,
      email: "recovery@example.test",
      locale: "en",
      consent: true,
    } as const;
    await registerGuestContact(db, input, time, secret);
    const [row] =
      await db`select id from guest_contacts where invitation_id=${f.invitationId}`;
    const live = await loadLiveGuestContact(db, row!.id, time.now());
    const cap = mintGuestCapability(live!, "verify", time.now(), secret);
    const verify = (value = attempt) =>
      verifyGuestContact(db, cap, time, secret, {
        mode: "submit",
        attempt: value,
      });
    const recover = (value = attempt, raw = cap) =>
      verifyGuestContact(db, raw, time, secret, {
        mode: "check",
        attempt: value,
      });
    const proof = async () =>
      (
        await db`select verification_attempt_hash,verified_return_expires_at from guest_contacts where id=${row!.id}`
      )[0]!;
    return { f, input, time, cap, id: row!.id, verify, recover, proof };
  }
  it("recovers only the original browser's verified generation with its original expiry", async () => {
    const { f, cap, time, id, verify, recover, proof } = await setup();
    try {
      expect(await recover()).toBeNull();
      expect(await verify("short")).toBeNull();
      await db`update invitations set link_token_expires_at=${new Date(time.now().getTime() + 3600000).toISOString()} where id=${f.invitationId}`;
      const [a, b] = await Promise.all([verify(), verify()]);
      const session = a ?? b;
      expect([a, b].filter(Boolean)).toHaveLength(1);
      expect(await inspectGuestVerification(db, cap, time, secret)).toBeNull();
      expect(await verify()).toBeNull();
      expect(await recover("cd".repeat(32))).toBeNull();
      expect(await recover(attempt, cap + "x")).toBeNull();
      const p = await proof();
      expect(p.verification_attempt_hash).toMatch(/^[a-f0-9]{64}$/);
      expect(p.verification_attempt_hash).not.toBe(attempt);
      expect(p.verified_return_expires_at.getTime()).toBe(
        time.now().getTime() + 3600000,
      );
      expect(await loadLiveGuestContact(db, id, time.now())).not.toHaveProperty(
        "verification_attempt_hash",
      );
      time.advance(1000);
      await db`update invitations set link_token_expires_at=link_token_expires_at+interval '2 months' where id=${f.invitationId}`;
      expect(await Promise.all([recover(), recover()])).toEqual([
        session,
        session,
      ]);
      const earlier = new Date(time.now().getTime() + 20000).toISOString();
      await db`update invitations set link_token_expires_at=${earlier} where id=${f.invitationId}`;
      const shorter = await recover();
      expect(
        (
          await resolveGuestReturnCapability(
            db,
            shorter!.capability,
            time,
            secret,
          )
        )?.expiresAt,
      ).toBe(earlier);
      expect(await proof()).toEqual(p);
      expect(
        await db`select status from guest_email_outbox where contact_id=${id}`,
      ).toEqual([{ status: "cancelled" }]);
      await db`update guest_contacts set verified_at=clock_timestamp()-interval '15 minutes' where id=${id}`;
      expect(await recover()).toBeNull();
    } finally {
      await db`delete from homes where id=${f.homeId}`;
    }
  });
  it("rejects replaced, unproven, disabled and prior generations without more mail", async () => {
    const { f, time, input, id, cap, verify, recover, proof } = await setup();
    try {
      expect(await verify()).toBeTruthy();
      await db`update guest_contacts set generation=generation+1 where id=${id}`;
      expect(await recover()).toBeNull();
      const updated = await loadLiveGuestContact(db, id, time.now());
      expect(
        await recover(
          attempt,
          mintGuestCapability(updated!, "verify", time.now(), secret),
        ),
      ).toBeNull();
      await registerGuestContact(db, input, time, secret);
      const cleared = {
        verification_attempt_hash: null,
        verified_return_expires_at: null,
      };
      expect(await proof()).toEqual(cleared);
      const row = await loadLiveGuestContact(db, id, time.now());
      const raw = mintGuestCapability(row!, "verify", time.now(), secret);
      expect(
        await verifyGuestContact(db, raw, time, secret, {
          mode: "submit",
          attempt,
        }),
      ).toBeTruthy();
      await db`update invitations set link_token=gen_random_uuid()::text where id=${f.invitationId}`;
      expect(await recover(attempt, raw)).toBeNull();
      await disableGuestContact(db, f, time);
      expect(await proof()).toEqual(cleared);
      expect(await recover(attempt, raw)).toBeNull();
      expect(await inspectGuestVerification(db, cap, time, secret)).toBeNull();
      expect(
        await db`select id from guest_email_outbox where contact_id=${id}`,
      ).toHaveLength(2);
    } finally {
      await db`delete from homes where id=${f.homeId}`;
    }
  });
  it.each(["link", "consent", "expiry", "recovery"])(
    "rechecks %s after waiting behind a real lock",
    async (change) => {
      const { f, time, id, verify, recover } = await setup();
      try {
        if (change === "recovery") expect(await verify()).toBeTruthy();
        let work: ReturnType<typeof verify> | undefined;
        await db.begin(async (tx) => {
          const [owner] = await tx`select pg_backend_pid() as pid`;
          if (change === "consent")
            await tx`select id from guest_contacts where id=${id} for update`;
          else
            await tx`select id from invitations where id=${f.invitationId} for update`;
          work = change === "recovery" ? recover() : verify();
          await expect
            .poll(
              async () => {
                const [row] =
                  await tx`select exists(select 1 from pg_stat_activity where ${owner!.pid}=any(pg_blocking_pids(pid))) as blocked`;
                return row!.blocked;
              },
              { interval: 20, timeout: 3000 },
            )
            .toBe(true);
          if (change === "expiry") time.advance(86_400_000);
          else if (change === "consent")
            await tx`update guest_contacts set consent=false where id=${id}`;
          else
            await tx`update invitations set link_token=gen_random_uuid()::text where id=${f.invitationId}`;
        });
        expect(await work).toBeNull();
        const [row] =
          await db`select verified_at is not null as done from guest_contacts where id=${id}`;
        expect(row!.done).toBe(change === "recovery");
        expect(
          await db`select status from guest_email_outbox where contact_id=${id}`,
        ).toEqual([{ status: change === "recovery" ? "cancelled" : "queued" }]);
      } finally {
        await db`delete from homes where id=${f.homeId}`;
      }
    },
  );
  it("uses the application driver's timestamp format to cap a recovered return", async () => {
    const { f, time, cap, id } = await setup();
    const app = localWebDatabase();
    try {
      const original = new Date(time.now().getTime() + 5 * 60000);
      await db`update invitations set link_token_expires_at=${original.toISOString()} where id=${f.invitationId}`;
      const verified = await verifyGuestContact(app.db, cap, time, secret, {
        mode: "submit",
        attempt,
      });
      expect(verified).toBeTruthy();
      await db`update invitations set link_token_expires_at=link_token_expires_at+interval '2 months' where id=${f.invitationId}`;
      const recover = () =>
        verifyGuestContact(app.db, cap, time, secret, {
          mode: "check",
          attempt,
        });
      time.advance(1000);
      expect(await recover()).toEqual(verified);
      time.set(original);
      expect(await recover()).toBeNull();
      expect(
        await db`select id from guest_email_outbox where contact_id=${id}`,
      ).toHaveLength(1);
    } finally {
      await app.sql.end();
      await db`delete from homes where id=${f.homeId}`;
    }
  });
  it("does not recover a legacy success or grant agent access to the proof", async () => {
    const { f, cap, time, recover, proof } = await setup();
    try {
      expect(await verifyGuestContact(db, cap, time, secret)).toBeTruthy();
      expect(await recover()).toBeNull();
      expect(await proof()).toEqual({
        verification_attempt_hash: null,
        verified_return_expires_at: null,
      });
      // Test each grant directly. SET ROLE can itself be denied to the test login.
      const granted = await db`select role_name,column_name
        from unnest(array['anon','authenticated','service_role','layalga_agent_runtime']) role_name,
        unnest(array['verification_attempt_hash','verified_return_expires_at']) column_name
        where has_column_privilege(role_name,'public.guest_contacts',column_name,'SELECT,INSERT,UPDATE')`;
      expect(granted).toHaveLength(0);
      const agent = localAdmin("layalga_agent_runtime");
      try {
        expect(await agent`select current_user`).toEqual([
          { current_user: "layalga_agent_runtime" },
        ]);
        await expect(
          agent`select verification_attempt_hash,verified_return_expires_at from public.guest_contacts limit 1`,
        ).rejects.toMatchObject({ code: "42501" });
      } finally {
        await agent.end();
      }
    } finally {
      await db`delete from homes where id=${f.homeId}`;
    }
  });
});

describe("My visits contact reads", () => {
  it("uses only the latest delivery in this generation and agrees with a single live invitation", async () => {
    const f = await fixture(),
      time = clock(),
      userId = randomUUID();
    const email = "guest@example.test";
    const list = () => listAccountEmailState(db, userId, time);
    async function check(
      expected: Awaited<ReturnType<typeof loadGuestContact>>,
    ) {
      expect(await list()).toEqual([
        {
          invitationId: f.invitationId,
          familyName: "Private Family",
          state: expected,
        },
      ]);
      expect(await loadGuestContact(db, f, time)).toEqual(expected);
    }
    try {
      await db`insert into auth.users(id) values (${userId})`;
      await db`update public.parties set auth_user_id=${userId} where id=${f.partyId}`;
      await check({ status: "no_contact", email: null, deliveryFailed: false });
      const input = { ...f, email, consent: true, locale: "en" } as const;
      await registerGuestContact(db, input, time, secret);
      await registerGuestContact(db, input, time, secret);
      // Older generation arrives later. Within generation 2 the larger ID wins a tie.
      const [oldest, latest] = [randomUUID(), randomUUID()].sort();
      await db`update public.guest_email_outbox set status='failed', error_name='UnknownDelivery',
        created_at=created_at+interval '1 hour' where home_id=${f.homeId} and generation=1`;
      await db`update public.guest_email_outbox set id=${oldest!}, status='sent'
        where home_id=${f.homeId} and generation=2`;
      await db`insert into public.guest_email_outbox(id,home_id,contact_id,generation,kind,source_id,status,error_name,available_at,created_at)
        select ${latest!},home_id,contact_id,generation,kind,gen_random_uuid(),'failed','NotSent',available_at,created_at
        from public.guest_email_outbox where id=${oldest!}`;
      await check({ status: "unverified", email, deliveryFailed: true });
      await db`update public.guest_email_outbox set error_name='UnknownDelivery' where id=${latest!}`;
      await check({
        status: "unverified",
        email,
        deliveryFailed: false,
        deliveryUnknown: true,
      });
      await db`update public.guest_email_outbox set created_at=created_at+interval '1 minute' where id=${oldest!}`;
      await check({ status: "unverified", email, deliveryFailed: false });
      await disableGuestContact(db, f, time);
      await check({ status: "disabled", email, deliveryFailed: false });
      await registerGuestContact(
        db,
        { ...input, verifiedGoogle: true },
        time,
        secret,
      );
      await check({ status: "enabled", email, deliveryFailed: false });
      await expect(
        db`update public.invitations set link_token=null where id=${f.invitationId}`,
      ).rejects.toMatchObject({
        code: "23514",
        constraint_name: "invitations_link_lifecycle_check",
      });
      await db`update public.invitations set link_token=null, link_token_expires_at=null where id=${f.invitationId}`;
      expect(await list()).toEqual([]);
      await expect(loadGuestContact(db, f, time)).rejects.toMatchObject({
        code: "unavailable",
      });
    } finally {
      await db`delete from public.homes where id=${f.homeId}`;
      await db`delete from auth.users where id=${userId}`;
    }
  });

  it("limits the current owner's eligible invitations after filtering", async () => {
    const f = await fixture(),
      userId = randomUUID();
    try {
      await db`insert into auth.users(id) values (${userId})`;
      await db`update public.parties set auth_user_id=${userId} where id=${f.partyId}`;
      await db`update public.invitations set link_token_revoked_at=now() where id=${f.invitationId}`;
      const invitations = await db<
        { id: string; ordinal: number }[]
      >`insert into public.invitations(home_id, host_id, party_id, raw_message, created_at, status, link_token, link_token_expires_at)
        select ${f.homeId},${f.hostId},${f.partyId},n::text,'2026-09-10'::timestamptz+n*interval '1 second',
          case when n=103 then 'cancelled' else 'tentative' end, gen_random_uuid()::text,
          case when n=102 then '2026-09-10'::timestamptz else '2027-01-01'::timestamptz end
        from generate_series(1,103) n returning id,raw_message::int as ordinal`;
      const expected = invitations
        .filter(({ ordinal }) => ordinal >= 2 && ordinal <= 101)
        .sort((a, b) => b.ordinal - a.ordinal);
      const list = () => listAccountEmailState(db, userId, clock());
      expect((await list()).map((item) => item.invitationId)).toEqual(
        expected.map((row) => row.id),
      );
      await db`update public.parties set auth_user_id=null where id=${f.partyId}`;
      expect(await list()).toEqual([]);
    } finally {
      await db`delete from public.homes where id=${f.homeId}`;
      await db`delete from auth.users where id=${userId}`;
    }
  });
});

describe("consented guest delivery", () => {
  it("only reports visible visits that still belong to this home and remain active", async () => {
    const a = await fixture(),
      b = await fixture(),
      time = clock();
    try {
      const first = await chase(a, time.now()),
        other = await chase(b, time.now());
      expect(await loadGuestDeliveryFacts(db, a.homeId, time, [])).toEqual([]);
      expect(
        await loadGuestDeliveryFacts(db, a.homeId, time, [other.visitId]),
      ).toEqual([]);
      const selected = [first.visitId, other.visitId];
      expect(
        await loadGuestDeliveryFacts(db, a.homeId, time, selected),
      ).toEqual([
        { visitId: first.visitId, status: "no_contact", sentAt: null },
      ]);
      emailEnv();
      const enroll = (email: string) =>
        registerGuestContact(
          db,
          { ...a, email, locale: "en", consent: true, verifiedGoogle: true },
          time,
          secret,
        );
      await enroll("initial@example.test");
      const record =
        () => db`insert into public.guest_email_outbox(home_id,contact_id,generation,kind,source_id,status,available_at,created_at)
      select home_id,id,generation,'reconfirm_chase',${first.notificationId},'queued',now(),now() from public.guest_contacts where invitation_id=${a.invitationId}`;
      await record();
      expect(
        await loadGuestDeliveryFacts(db, a.homeId, time, selected),
      ).toMatchObject([{ status: "queued" }]);
      await enroll("current@example.test");
      expect(
        await loadGuestDeliveryFacts(db, a.homeId, time, selected),
      ).toMatchObject([{ status: "ready" }]);
      await record();
      await db`update public.guest_email_outbox set status='failed',error_name='UnknownDelivery' where home_id=${a.homeId} and generation=2`;
      expect(
        await loadGuestDeliveryFacts(db, a.homeId, time, selected),
      ).toMatchObject([{ status: "unknown" }]);
      await db`update public.visits set status='cancelled' where id=${first.visitId}`;
      expect(
        await loadGuestDeliveryFacts(db, a.homeId, time, selected),
      ).toEqual([]);
    } finally {
      await db`delete from public.homes where id in (${a.homeId},${b.homeId})`;
    }
  });

  it.each(["verification", "reconfirm_chase"] as const)(
    "quarantines a provider-accepted %s whose response was lost without resending",
    async (kind) => {
      const f = await fixture(),
        time = clock();
      emailEnv();
      try {
        await registerGuestContact(
          db,
          {
            ...f,
            email: "unknown@example.test",
            locale: "en",
            consent: true,
            verifiedGoogle: kind === "reconfirm_chase",
          },
          time,
          secret,
        );
        const source =
          kind === "reconfirm_chase" ? await chase(f, time.now()) : null;
        let accepted = 0;
        const send = vi.fn(async () => {
          accepted++;
          throw Object.assign(new Error("response lost after acceptance"), {
            code: "ECONNRESET",
          });
        });
        await dispatchGuestEmailPings(db, time, send);
        const [row] =
          await db`select status,attempts,error_name from public.guest_email_outbox where home_id=${f.homeId}`;
        expect(row).toEqual({
          status: "failed",
          attempts: 1,
          error_name: "UnknownDelivery",
        });
        const [receipt] =
          await db`select status,message_id from public.guest_email_attempts where home_id=${f.homeId}`;
        expect(receipt).toEqual({ status: "unknown", message_id: null });
        if (source)
          expect(await loadGuestDeliveryFacts(db, f.homeId, time)).toEqual([
            { visitId: source.visitId, status: "unknown", sentAt: null },
          ]);
        time.advance(60 * 60_000);
        await dispatchGuestEmailPings(db, time, send);
        expect(accepted).toBe(1);
        expect(send).toHaveBeenCalledTimes(1);
        // A later confirmed acceptance receipt reconciles state without resend.
        await db`update public.guest_email_attempts set status='accepted',message_id='confirmed-later',accepted_at=${time.now().toISOString()} where home_id=${f.homeId}`;
        await dispatchGuestEmailPings(db, time, send);
        expect(send).toHaveBeenCalledTimes(1);
        const [recovered] =
          await db`select status,message_id from public.guest_email_outbox where home_id=${f.homeId}`;
        expect(recovered).toEqual({
          status: "sent",
          message_id: "confirmed-later",
        });
      } finally {
        await db`delete from public.homes where id=${f.homeId}`;
      }
    },
  );

  it.each(["verify", "request"])(
    "shows unknown verification until the guest chooses to %s",
    async (choice) => {
      const f = await fixture(),
        time = clock();
      emailEnv();
      try {
        const enrollment = {
          ...f,
          email: "retry@example.test",
          locale: "en" as const,
          consent: true as const,
        };
        await registerGuestContact(db, enrollment, time, secret);
        let originalCapability = "";
        const lost = vi.fn(async (message: { text: string }) => {
          originalCapability = new URL(
            message.text.match(/https:\/\/\S+/)![0],
          ).searchParams.get("capability")!;
          throw new Error("accepted response lost");
        });
        await dispatchGuestEmailPings(db, time, lost);
        expect(await loadGuestContact(db, f, time)).toMatchObject({
          status: "unverified",
          deliveryUnknown: true,
          deliveryFailed: false,
        });
        await dispatchGuestEmailPings(db, time, lost);
        expect(lost).toHaveBeenCalledTimes(1);
        if (choice === "verify") {
          expect(
            await verifyGuestContact(db, originalCapability, time, secret),
          ).not.toBeNull();
          const verified = await loadGuestContact(db, f, time);
          expect(verified.status).toBe("enabled");
          expect(verified.deliveryUnknown).not.toBe(true);
          return;
        }
        // Only a new consented form request grants a fresh generation/send.
        await registerGuestContact(db, enrollment, time, secret);
        expect((await loadGuestContact(db, f, time)).deliveryUnknown).not.toBe(
          true,
        );
        expect(
          await inspectGuestVerification(db, originalCapability, time, secret),
        ).toBeNull();
        const send = vi
          .fn()
          .mockResolvedValue({ messageId: "explicit-new-verification" });
        await dispatchGuestEmailPings(db, time, send);
        await dispatchGuestEmailPings(db, time, send);
        expect(send).toHaveBeenCalledTimes(1);
        const rows =
          await db`select generation,status,error_name from public.guest_email_outbox where home_id=${f.homeId} order by generation`;
        expect(rows).toEqual([
          { generation: 1, status: "cancelled", error_name: "ContactChanged" },
          { generation: 2, status: "sent", error_name: null },
        ]);
        await disableGuestContact(db, f, time);
        expect(await loadGuestContact(db, f, time)).toMatchObject({
          status: "disabled",
        });
        expect((await loadGuestContact(db, f, time)).deliveryUnknown).not.toBe(
          true,
        );
      } finally {
        await db`delete from public.homes where id=${f.homeId}`;
      }
    },
  );

  it("retries a preparation failure that never called the provider", async () => {
    const f = await fixture(),
      time = clock();
    emailEnv();
    try {
      await registerGuestContact(
        db,
        { ...f, email: "presend@example.test", locale: "en", consent: true },
        time,
        secret,
      );
      vi.stubEnv("LINK_TOKEN_SECRET", "");
      const send = vi.fn().mockResolvedValue({ messageId: "prepared-later" });
      await dispatchGuestEmailPings(db, time, send);
      expect(send).not.toHaveBeenCalled();
      const [receipt] =
        await db`select status from public.guest_email_attempts where home_id=${f.homeId}`;
      expect(receipt.status).toBe("failed");
      vi.stubEnv("LINK_TOKEN_SECRET", secret);
      time.advance(5 * 60_000);
      expect((await dispatchGuestEmailPings(db, time, send)).sent).toBe(1);
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      await db`delete from public.homes where id=${f.homeId}`;
    }
  });

  it.each(["authorized", "accepted_after_sweep"] as const)(
    "never reclaims an indeterminate send when a lease expires after the startup sweep (%s)",
    async (mode) => {
      const first = await fixture(),
        second = await fixture(),
        time = clock();
      emailEnv();
      try {
        await registerGuestContact(
          db,
          {
            ...first,
            email: "first@example.test",
            locale: "en",
            consent: true,
          },
          time,
          secret,
        );
        await registerGuestContact(
          db,
          {
            ...second,
            email: "second@example.test",
            locale: "en",
            consent: true,
            verifiedGoogle: true,
          },
          time,
          secret,
        );
        const source = await chase(second, time.now());
        const [contact] = await db<
          { id: string; generation: number }[]
        >`select id,generation from public.guest_contacts where invitation_id=${second.invitationId}`;
        const token = randomUUID(),
          outboxId = randomUUID();
        await db`insert into public.guest_email_outbox(id,home_id,contact_id,generation,kind,source_id,status,attempts,available_at,created_at,claim_token,lease_until) values(${outboxId},${second.homeId},${contact!.id},${contact!.generation},'reconfirm_chase',${source.notificationId},'sending',1,${time.now().toISOString()},${time.now().toISOString()},${token},${new Date(time.now().getTime() + 60_000).toISOString()})`;
        await db`insert into public.guest_email_attempts(claim_token,outbox_id,home_id,status,authorized_at) values(${token},${outboxId},${second.homeId},${mode === "authorized" ? "authorized" : "failed"},${time.now().toISOString()})`;
        const send = vi.fn(async () => {
          time.advance(2 * 60_000);
          if (mode === "accepted_after_sweep")
            await db`update public.guest_email_attempts set status='accepted',message_id='accepted-while-busy',accepted_at=${time.now().toISOString()} where claim_token=${token}`;
          return { messageId: "first-verification" };
        });
        await dispatchGuestEmailPings(db, time, send);
        expect(send).toHaveBeenCalledTimes(1);
        expect(send.mock.calls[0]).toBeDefined();
        const [row] = await db<
          { attempts: number }[]
        >`select attempts from public.guest_email_outbox where id=${outboxId}`;
        expect(row?.attempts).toBe(1);
      } finally {
        await db`delete from public.homes where id in (${first.homeId},${second.homeId})`;
      }
    },
  );

  it("cancellation committed before send authorization suppresses the external send", async () => {
    const f = await fixture(),
      time = clock();
    emailEnv();
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let acquired!: () => void;
    const locked = new Promise<void>((r) => {
      acquired = r;
    });
    try {
      await registerGuestContact(
        db,
        {
          ...f,
          email: "boundary@example.test",
          locale: "en",
          consent: true,
          verifiedGoogle: true,
        },
        time,
        secret,
      );
      const source = await chase(f, time.now());
      const cancellation = db.begin(async (tx) => {
        await tx`select pg_advisory_xact_lock(hashtextextended(${f.homeId}::text,0))`;
        acquired();
        await gate;
        await tx`update public.visits set status='cancelled' where id=${source.visitId}`;
      });
      await locked;
      const send = vi.fn().mockResolvedValue({ messageId: "must-not-send" });
      const dispatch = dispatchGuestEmailPings(db, time, send);
      try {
        let claimed = false;
        const deadline = Date.now() + 2000;
        while (!claimed && Date.now() < deadline) {
          const [row] = await db<
            { status: string }[]
          >`select status from public.guest_email_outbox where home_id=${f.homeId}`;
          claimed = row?.status === "sending";
        }
        expect(claimed).toBe(true);
      } finally {
        release();
        await cancellation;
        await dispatch;
      }
      expect(send).not.toHaveBeenCalled();
      const attempts =
        await db`select claim_token from public.guest_email_attempts where home_id=${f.homeId}`;
      expect(attempts).toHaveLength(0);
    } finally {
      release?.();
      await db`delete from public.homes where id=${f.homeId}`;
    }
  });
  it("does not send pre-arrival requests once arrival day begins in household time", async () => {
    const f = await fixture(),
      time = clock();
    emailEnv();
    try {
      await registerGuestContact(
        db,
        {
          ...f,
          email: "arrival@example.test",
          locale: "en",
          consent: true,
          verifiedGoogle: true,
        },
        time,
        secret,
      );
      await chase(f, time.now());
      time.set(new Date("2026-09-12T22:00:00Z"));
      const send = vi.fn().mockRejectedValue(new EmailNotSentError("retry"));
      await dispatchGuestEmailPings(db, time, send);
      expect(send).not.toHaveBeenCalled();
      time.set(new Date("2026-09-10T09:00:00Z"));
      await dispatchGuestEmailPings(db, time, send);
      expect(send).toHaveBeenCalledTimes(1);
      time.set(new Date("2026-09-12T22:00:00Z"));
      await dispatchGuestEmailPings(db, time, send);
      expect(send).toHaveBeenCalledTimes(1);
    } finally {
      await db`delete from public.homes where id=${f.homeId}`;
    }
  });
  it.each([1, 3])(
    "records unknown acceptance when authorized worker attempt %s loses its lease",
    async (attempts) => {
      const f = await fixture(),
        time = clock();
      emailEnv();
      try {
        await registerGuestContact(
          db,
          {
            ...f,
            email: "unknown@example.test",
            locale: "en",
            consent: true,
            verifiedGoogle: true,
          },
          time,
          secret,
        );
        const source = await chase(f, time.now());
        await dispatchGuestEmailPings(db, time, async () => {
          throw new EmailNotSentError("failed first");
        });
        const token = randomUUID();
        const [row] = await db<
          { id: string }[]
        >`update public.guest_email_outbox set status='sending',attempts=${attempts},claim_token=${token},lease_until=${new Date(time.now().getTime() - 1).toISOString()} where home_id=${f.homeId} returning id`;
        await db`insert into public.guest_email_attempts(claim_token,outbox_id,home_id,status,authorized_at) values(${token},${row!.id},${f.homeId},'authorized',${new Date(time.now().getTime() - 5 * 60_000).toISOString()})`;
        const send = vi.fn().mockResolvedValue({ messageId: "must-not-retry" });
        await dispatchGuestEmailPings(db, time, send);
        expect(send).not.toHaveBeenCalled();
        expect(await loadGuestDeliveryFacts(db, f.homeId, time)).toEqual([
          { visitId: source.visitId, status: "unknown", sentAt: null },
        ]);
        const [attempt] =
          await db`select status from public.guest_email_attempts where claim_token=${token}`;
        expect(attempt?.status).toBe("unknown");
        await db`update public.invitations set link_token_revoked_at=${time.now().toISOString()} where id=${f.invitationId}`;
        expect(
          (await loadGuestDeliveryFacts(db, f.homeId, time))[0]?.status,
        ).toBe("unavailable_access");
      } finally {
        await db`delete from public.homes where id=${f.homeId}`;
      }
    },
  );

  it("keeps contact, outbox and attempt tables private to the web runtime", async () => {
    const rows = await db<
      {
        role_name: string;
        table_name: string;
        can_read: boolean;
        can_insert: boolean;
        can_update: boolean;
        can_delete: boolean;
      }[]
    >`
      select role_name,table_name,
        has_table_privilege(role_name,table_name,'SELECT') as can_read,
        has_table_privilege(role_name,table_name,'INSERT') as can_insert,
        has_table_privilege(role_name,table_name,'UPDATE') as can_update,
        has_table_privilege(role_name,table_name,'DELETE') as can_delete
      from unnest(array['layalga_web_runtime','layalga_agent_runtime','anon','authenticated','service_role']) role_name
      cross join unnest(array['public.guest_contacts','public.guest_email_outbox','public.guest_email_attempts']) table_name
    `;
    expect(rows).toHaveLength(15);
    for (const row of rows) {
      const expected = row.role_name === "layalga_web_runtime";
      expect(
        [row.can_read, row.can_insert, row.can_update, row.can_delete],
        `${row.role_name}:${row.table_name}`,
      ).toEqual([
        expected,
        expected,
        expected,
        expected && row.table_name !== "public.guest_email_attempts",
      ]);
    }
    const tables = await db<
      { relrowsecurity: boolean }[]
    >`select relrowsecurity from pg_class where oid in ('public.guest_contacts'::regclass,'public.guest_email_outbox'::regclass,'public.guest_email_attempts'::regclass)`;
    expect(tables).toHaveLength(3);
    expect(tables.every((row) => row.relrowsecurity)).toBe(true);
  });

  it("retains active contacts but deletes terminal contacts after180days and email rows after90days", async () => {
    const old = await fixture(),
      active = await fixture(),
      time = clock();
    const rollback = new Error("rollback retention proof");
    try {
      for (const f of [old, active])
        await registerGuestContact(
          db,
          {
            ...f,
            email: "retention@example.test",
            locale: "en",
            consent: true,
          },
          time,
          secret,
        );
      await db`update public.invitations set status='cancelled' where id=${old.invitationId}`;
      await db`update public.invitations set link_token_expires_at='2029-01-01' where id=${active.invitationId}`;
      await db`insert into public.visits(home_id,party_id,invitation_id,stay,adults,status) values(${active.homeId},${active.partyId},${active.invitationId},daterange('2028-01-01','2028-01-04','[)'),2,'confirmed')`;
      await expect(
        db.begin(async (tx) => {
          await tx`select private.apply_data_retention('2027-09-10T09:00:00Z'::timestamptz)`;
          const contacts = await tx<
            { invitation_id: string }[]
          >`select invitation_id from public.guest_contacts where home_id in (${old.homeId},${active.homeId})`;
          expect(contacts).toEqual([{ invitation_id: active.invitationId }]);
          const mail =
            await tx`select id from public.guest_email_outbox where home_id in (${old.homeId},${active.homeId})`;
          expect(mail).toHaveLength(0);
          throw rollback;
        }),
      ).rejects.toBe(rollback);
    } finally {
      await db`delete from public.homes where id in (${old.homeId},${active.homeId})`;
    }
  });

  it("refreshes a reclaimed lease and fences a superseded send acknowledgement", async () => {
    const f = await fixture(),
      time = clock();
    emailEnv();
    try {
      await registerGuestContact(
        db,
        {
          ...f,
          email: "lease@example.test",
          locale: "en",
          consent: true,
          verifiedGoogle: true,
        },
        time,
        secret,
      );
      await chase(f, time.now());
      await dispatchGuestEmailPings(db, time, async () => {
        throw new EmailNotSentError("first failed");
      });
      await db`update public.guest_email_outbox set status='sending',claim_token=${randomUUID()},lease_until=${new Date(time.now().getTime() - 1).toISOString()},available_at=${time.now().toISOString()} where home_id=${f.homeId}`;
      const send = vi.fn(async () => {
        const [row] = await db<
          { lease_until: Date; attempts: number }[]
        >`select lease_until,attempts from public.guest_email_outbox where home_id=${f.homeId}`;
        expect(row?.lease_until.getTime()).toBe(
          time.now().getTime() + 5 * 60_000,
        );
        expect(row?.attempts).toBe(2);
        await disableGuestContact(db, f, time);
        return { messageId: "late-provider-ack" };
      });
      expect((await dispatchGuestEmailPings(db, time, send)).sent).toBe(1);
      const [row] =
        await db`select status,message_id from public.guest_email_outbox where home_id=${f.homeId}`;
      expect(row).toEqual({ status: "cancelled", message_id: null });
      const [receipt] =
        await db`select status,message_id from public.guest_email_attempts where home_id=${f.homeId} and status='accepted'`;
      expect(receipt).toEqual({
        status: "accepted",
        message_id: "late-provider-ack",
      });
    } finally {
      await db`delete from public.homes where id=${f.homeId}`;
    }
  });

  it("sends one current reminder under concurrent dispatch and never resends accepted mail", async () => {
    const f = await fixture(),
      time = clock();
    emailEnv();
    try {
      await registerGuestContact(
        db,
        {
          ...f,
          email: "verified@example.test",
          locale: "es",
          consent: true,
          verifiedGoogle: true,
        },
        time,
        secret,
      );
      const source = await chase(f, time.now());
      const send = vi.fn().mockResolvedValue({ messageId: "reminder-1" });
      const outcomes = await Promise.all([
        dispatchGuestEmailPings(db, time, send),
        dispatchGuestEmailPings(db, time, send),
      ]);
      expect(outcomes.reduce((sum, r) => sum + r.sent, 0)).toBe(1);
      expect(send).toHaveBeenCalledTimes(1);
      expect(send.mock.calls[0]?.[0].subject).toContain("viniendo");
      const cap = new URL(
        send.mock.calls[0]?.[0].text.match(/https:\/\/\S+/)[0],
      ).searchParams.get("capability")!;
      expect(
        await resolveGuestReturnCapability(db, cap, time, secret),
      ).toMatchObject({ invitationId: f.invitationId });
      expect(
        await resolveGuestReturnCapability(db, cap + "a", time, secret),
      ).toBeNull();
      expect(await inspectGuestVerification(db, cap, time, secret)).toBeNull();
      expect(await loadGuestDeliveryFacts(db, f.homeId, time)).toEqual([
        {
          visitId: source.visitId,
          status: "sent",
          sentAt: time.now().toISOString(),
        },
      ]);
      await dispatchGuestEmailPings(db, time, send);
      expect(send).toHaveBeenCalledTimes(1);
      // A persisted acceptance receipt recovers a lost outbox acknowledgement
      // without issuing a second network request.
      await db`update public.guest_email_outbox set status='sending',message_id=null,sent_at=null,claim_token=${randomUUID()},lease_until=${new Date(time.now().getTime() - 1).toISOString()} where home_id=${f.homeId}`;
      await dispatchGuestEmailPings(db, time, send);
      expect(send).toHaveBeenCalledTimes(1);
      expect(
        (await loadGuestDeliveryFacts(db, f.homeId, time))[0]?.status,
      ).toBe("sent");
      await db`update public.invitations set link_token=${randomUUID()} where id=${f.invitationId}`;
      expect(
        await resolveGuestReturnCapability(db, cap, time, secret),
      ).toBeNull();
    } finally {
      await db`delete from public.homes where id=${f.homeId}`;
    }
  });
  it("retries with bounded backoff, sanitized failures and a terminal third attempt", async () => {
    const f = await fixture(),
      time = clock();
    emailEnv();
    try {
      await registerGuestContact(
        db,
        {
          ...f,
          email: "verified@example.test",
          locale: "en",
          consent: true,
          verifiedGoogle: true,
        },
        time,
        secret,
      );
      await chase(f, time.now());
      const send = vi.fn().mockRejectedValue(
        Object.assign(new EmailNotSentError("private@example.test"), {
          name: "private@example.test",
        }),
      );
      expect((await dispatchGuestEmailPings(db, time, send)).failed).toBe(1);
      await dispatchGuestEmailPings(db, time, send);
      expect(send).toHaveBeenCalledTimes(1);
      time.advance(5 * 60_000);
      await dispatchGuestEmailPings(db, time, send);
      time.advance(10 * 60_000);
      await dispatchGuestEmailPings(db, time, send);
      time.advance(60 * 60_000);
      await dispatchGuestEmailPings(db, time, send);
      expect(send).toHaveBeenCalledTimes(3);
      const [row] =
        await db`select status,attempts,error_name from public.guest_email_outbox where home_id=${f.homeId}`;
      expect(row).toEqual({
        status: "failed",
        attempts: 3,
        error_name: "EmailSendFailed",
      });
    } finally {
      await db`delete from public.homes where id=${f.homeId}`;
    }
  });
  it.each(["cancelled", "rescheduled", "optout"])(
    "suppresses queued reminders after %s",
    async (change) => {
      const f = await fixture(),
        time = clock();
      emailEnv();
      try {
        await registerGuestContact(
          db,
          {
            ...f,
            email: "verified@example.test",
            locale: "en",
            consent: true,
            verifiedGoogle: true,
          },
          time,
          secret,
        );
        const source = await chase(f, time.now());
        const send = vi.fn().mockRejectedValue(new EmailNotSentError("retry"));
        await dispatchGuestEmailPings(db, time, send);
        if (change === "optout") await disableGuestContact(db, f, time);
        else
          await db`update public.visits set status=${change === "cancelled" ? "cancelled" : "confirmed"},reconfirm_requested_at=null where id=${source.visitId}`;
        time.advance(5 * 60_000);
        await dispatchGuestEmailPings(db, time, send);
        expect(send).toHaveBeenCalledTimes(1);
        const [row] =
          await db`select status from public.guest_email_outbox where home_id=${f.homeId}`;
        expect(row?.status).toBe("cancelled");
      } finally {
        await db`delete from public.homes where id=${f.homeId}`;
      }
    },
  );
  it("expires verification and invalidates prior generations on address change", async () => {
    const f = await fixture(),
      time = clock();
    emailEnv();
    try {
      const request = {
        ...f,
        email: "first@example.test",
        locale: "en" as const,
        consent: true as const,
      };
      await registerGuestContact(db, request, time, secret);
      const send = vi.fn().mockResolvedValue({ messageId: "verify" });
      await dispatchGuestEmailPings(db, time, send);
      const cap = new URL(
        send.mock.calls[0]?.[0].text.match(/https:\/\/\S+/)[0],
      ).searchParams.get("capability")!;
      time.advance(86_400_001);
      expect(await inspectGuestVerification(db, cap, time, secret)).toBeNull();
      time.set(new Date("2026-09-10T10:00:00Z"));
      await registerGuestContact(
        db,
        { ...request, email: "second@example.test" },
        time,
        secret,
      );
      expect(await verifyGuestContact(db, cap, time, secret)).toBeNull();
    } finally {
      await db`delete from public.homes where id=${f.homeId}`;
    }
  });

  it("verifies an account-free contact on POST, never GET, and revokes return access on optout", async () => {
    const f = await fixture();
    const time = clock();
    emailEnv();
    try {
      expect(
        await registerGuestContact(
          db,
          { ...f, email: "Guest@example.test", locale: "en", consent: true },
          time,
          secret,
        ),
      ).toMatchObject({ status: "unverified" });
      const calls: string[] = [];
      const delivered = await dispatchGuestEmailPings(
        db,
        time,
        async (message) => {
          calls.push(message.text);
          return { messageId: "verify-1" };
        },
      );
      expect(delivered.sent).toBe(1);
      expect(calls[0]).not.toContain("Private Family");
      const cap = new URL(
        calls[0]!.match(/https:\/\/\S+/)![0],
      ).searchParams.get("capability")!;
      expect(await inspectGuestVerification(db, cap, time, secret)).toEqual({
        locale: "en",
      });
      expect((await loadGuestContact(db, f, time)).status).toBe("unverified");
      const access = await verifyGuestContact(db, cap, time, secret);
      expect(access).not.toBeNull();
      expect(await verifyGuestContact(db, cap, time, secret)).toBeNull();
      expect(
        await resolveGuestReturnCapability(
          db,
          access!.capability,
          time,
          secret,
        ),
      ).toMatchObject({ invitationId: f.invitationId });
      await disableGuestContact(db, f, time);
      expect(
        await resolveGuestReturnCapability(
          db,
          access!.capability,
          time,
          secret,
        ),
      ).toBeNull();
      expect((await loadGuestContact(db, f, time)).status).toBe("disabled");
    } finally {
      await db`delete from public.homes where id=${f.homeId}`;
    }
  });
  it("rejects an expired invitation link", async () => {
    const f = await fixture();
    const time = clock();
    emailEnv();
    try {
      await db`update public.invitations set link_token_expires_at='2026-09-01' where id=${f.invitationId}`;
      await expect(
        registerGuestContact(
          db,
          { ...f, email: "guest@example.test", locale: "en", consent: true },
          time,
          secret,
        ),
      ).rejects.toMatchObject({ code: "unavailable" });
      await expect(loadGuestContact(db, f, time)).rejects.toMatchObject({
        code: "unavailable",
      });
      const send = vi.fn().mockResolvedValue({ messageId: "must-not-send" });
      await dispatchGuestEmailPings(db, time, send);
      expect(send).not.toHaveBeenCalled();
    } finally {
      await db`delete from public.homes where id=${f.homeId}`;
    }
  });
  it("rejects wrong-party enrollment and bounds verification sends per invitation", async () => {
    const f = await fixture();
    const time = clock();
    try {
      await expect(
        registerGuestContact(
          db,
          {
            ...f,
            partyId: randomUUID(),
            email: "guest@example.test",
            locale: "en",
            consent: true,
          },
          time,
          secret,
        ),
      ).rejects.toMatchObject({ code: "unavailable" });
      for (let count = 0; count < 3; count++) {
        if (count === 1) time.advance(23 * 60 * 60_000);
        if (count === 2) time.advance(60_000);
        await registerGuestContact(
          db,
          { ...f, email: "guest@example.test", locale: "en", consent: true },
          time,
          secret,
        );
      }
      time.advance(60 * 60_000);
      await expect(
        registerGuestContact(
          db,
          { ...f, email: "guest@example.test", locale: "en", consent: true },
          time,
          secret,
        ),
      ).rejects.toMatchObject({ code: "rate_limit" });
    } finally {
      await db`delete from public.homes where id=${f.homeId}`;
    }
  });
});
