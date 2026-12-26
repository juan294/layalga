import { randomUUID } from "node:crypto";
import postgres, { type TransactionSql } from "postgres";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { FakeClock } from "@/core/clock";
import { localAdmin, localWebDatabase } from "@/test-support/local-supabase";
import * as template from "./email-template";

import { dispatchHostEmailPings, selectPendingPings } from "./email-outbox";
import {
  EmailNotSentError,
  type EmailMessage,
  type EmailSendResult,
} from "./ses-client";

const databaseUrl =
  process.env.DATABASE_URL ??
  "postgresql://postgres:postgres@127.0.0.1:54622/postgres";
const sql = postgres(databaseUrl, { prepare: false });

const homeId = "50000000-0000-4000-8000-000000000001";
const hostIds = [
  "50000000-0000-4000-8000-000000000201",
  "50000000-0000-4000-8000-000000000202",
] as const;
const hostEmails = [
  "outbox-host-1@example.com",
  "outbox-host-2@example.com",
] as const;
const partyId = "50000000-0000-4000-8000-000000000301";
const invitationId = "50000000-0000-4000-8000-000000000401";
const visitId = "50000000-0000-4000-8000-000000000501";
const runId = "50000000-0000-4000-8000-000000000601";
const decisionId = "50000000-0000-4000-8000-000000000701";

function fakeSend(result: () => Promise<EmailSendResult> | EmailSendResult): {
  send: (message: EmailMessage) => Promise<EmailSendResult>;
  calls: EmailMessage[];
} {
  const calls: EmailMessage[] = [];
  return {
    calls,
    send: async (message) => {
      calls.push(message);
      return result();
    },
  };
}

describe("email outbox", () => {
  beforeEach(async () => {
    await sql`delete from public.homes where id = ${homeId}`;
    await sql`insert into public.homes (id, name, timezone) values (${homeId}, 'Outbox home', 'Europe/Madrid')`;
    await sql`
      insert into public.hosts (id, home_id, display_name, locale)
      values
        (${hostIds[0]}, ${homeId}, 'Host One', 'en'),
        (${hostIds[1]}, ${homeId}, 'Host Two', 'es')
    `;
    await sql`
      insert into public.host_identity_claims (normalized_email, host_id, home_id)
      values
        (${hostEmails[0]}, ${hostIds[0]}, ${homeId}),
        (${hostEmails[1]}, ${hostIds[1]}, ${homeId})
    `;
    await sql`
      insert into public.parties (id, home_id, family_name, locale, link_token)
      values (${partyId}, ${homeId}, 'Outbox Family', 'en', 'outbox-token')
    `;
    await sql`
      insert into public.invitations (id, home_id, host_id, party_id, raw_message)
      values (${invitationId}, ${homeId}, ${hostIds[0]}, ${partyId}, 'raw')
    `;
    await sql`
      insert into public.visits (
        id, home_id, party_id, invitation_id, stay, adults, children, pets, status
      ) values (
        ${visitId}, ${homeId}, ${partyId}, ${invitationId},
        daterange('2026-09-18', '2026-09-21', '[)'), 2, 0, 0, 'hold'
      )
    `;
    await sql`
      insert into public.runs (id, home_id, session_id, task, status)
      values (${runId}, ${homeId}, 'outbox-session', 'host_capture', 'interrupted')
    `;
    await sql`
      insert into public.pending_decisions (
        id, home_id, visit_id, run_id, agent_session_id, interrupt_id,
        interrupt_name, reason, status, created_at
      ) values (
        ${decisionId}, ${homeId}, ${visitId}, ${runId}, 'outbox-session', 'interrupt-1',
        'host_decision',
        ${JSON.stringify({
          reason: "children",
          requestedDraft: {
            stay: ["2026-09-18", "2026-09-21"],
            adults: 2,
            children: 0,
            pets: 0,
            specialRequests: [],
          },
        })}::text::jsonb,
        'pending','2026-09-10T09:00:00Z'
      )
    `;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    vi.unstubAllEnvs();
    await sql`delete from public.homes where id=${homeId}`;
  });

  afterAll(() => sql.end());

  function stubEmailEnv() {
    vi.stubEnv("EMAIL", "ses");
    vi.stubEnv("SES_FROM_ADDRESS", "noreply@layalga.example");
    vi.stubEnv("AWS_REGION", "us-east-1");
    vi.stubEnv("APP_URL", "http://localhost:3008");
    vi.stubEnv("NODE_ENV", "test");
    vi.stubEnv("VERCEL_ENV", undefined);
  }

  it("sends one email per host for one pending decision", async () => {
    stubEmailEnv();
    const clock = new FakeClock(new Date("2026-09-10T09:00:00Z"));
    const { send, calls } = fakeSend(() => ({ messageId: "msg-1" }));

    const result = await dispatchHostEmailPings(sql, clock, send);

    expect(result.sent).toBe(2);
    expect(calls).toHaveLength(2);
    expect(calls.map((call) => call.toAddress).sort()).toEqual([...hostEmails]);
    for (const call of calls) {
      expect(call.text).not.toMatch(/token/i);
      expect(call.text).not.toMatch(/calendar/i);
    }

    const rows = await sql<{ status: string; to_address: string }[]>`
      select status, to_address from public.host_email_pings
      where home_id = ${homeId}
      order by to_address
    `;
    expect(rows).toEqual([
      { status: "sent", to_address: hostEmails[0] },
      { status: "sent", to_address: hostEmails[1] },
    ]);
  });

  async function withStay(work: (request: { id: string }) => Promise<void>) {
    const userId = randomUUID();
    await sql`insert into auth.users(id) values (${userId})`;
    try {
      const [listing] =
        await sql`insert into public.household_public_listings(home_id,display_name,search_name,published)
        values (${homeId}, 'Outbox house','outbox house',true) returning handle`;
      const [room] =
        await sql`insert into public.rooms(home_id,name,beds) values (${homeId},'Test room',2) returning id`;
      const [request] =
        await sql`insert into public.stay_requests(home_id,listing_handle,display_name,requester_id,requester_email,
        idempotency_key,payload_hash,stay,adults,children,pets,room_ids,room_terms,overflow_consent,notes,requests,locale,created_at)
        values (${homeId},${listing!.handle},'Outbox house',${userId},'guest@example.test',${randomUUID()},
          ${"a".repeat(64)},daterange('2031-07-01','2031-07-15','[)'),2,0,0,array[${room!.id}::uuid],
          '[{"guestLabel":"Guest room"}]'::jsonb,false,'','', 'en','2031-06-10T09:00:00Z') returning id`;
      await work({ id: request!.id });
    } finally {
      await sql`delete from auth.users where id=${userId}`;
    }
  }

  it("links a pending stay to the exact host card and leaves a failed ping retryable only while pending", async () => {
    stubEmailEnv();
    await withStay(async (request) => {
      await oneRecipient();
      const clock = new FakeClock(new Date("2031-06-10T09:00:00Z"));
      const failed = fakeSend(() => {
        throw new EmailNotSentError("Synthetic provider failure");
      });
      await dispatchHostEmailPings(sql, clock, failed.send);
      const stayPings = failed.calls.filter((call) =>
        call.text.includes("/review-stay/"),
      );
      expect(stayPings).toHaveLength(1);
      expect(stayPings[0]).toMatchObject({
        toAddress: hostEmails[0],
        text: expect.stringContaining(`/en/review-stay/${request.id}`),
      });
      expect(
        await sql`select status from public.stay_requests where id=${request.id}`,
      ).toMatchObject([{ status: "pending" }]);
      clock.advance(6 * 60 * 1000);
      await sql`update public.host_notification_settings set email_pings=true where host_id=${hostIds[1]}`;
      // Host two's first delivery was due at creation, before host one's retry.
      // Withdrawal during that call must retire the retry without another send.
      const accepted = fakeSend(async () => {
        await sql`update public.stay_requests set status='withdrawn', terminal_at=now(),
          version=version+1 where id=${request.id} and status='pending'`;
        return { messageId: "fixture-provider-accepted" };
      });
      await dispatchHostEmailPings(sql, clock, accepted.send);
      expect(
        accepted.calls.filter((call) => call.text.includes("/review-stay/")),
      ).toHaveLength(1);
      await dispatchHostEmailPings(sql, clock, accepted.send);
      expect(
        accepted.calls.filter((call) => call.text.includes("/review-stay/")),
      ).toHaveLength(1);
      expect(
        await sql`select host_id,status,error_name,attempts from public.host_email_pings where kind='pending_stay_request'
        and source_id=${request.id} order by host_id`,
      ).toEqual([
        {
          host_id: hostIds[0],
          status: "exhausted",
          error_name: "ObsoleteNotification",
          attempts: 2,
        },
        { host_id: hostIds[1], status: "sent", error_name: null, attempts: 1 },
      ]);
      expect(accepted.calls[0]?.toAddress).toBe(hostEmails[1]);
    });
  });

  it.each(["retention", "arrival"])(
    "suppresses a stay at its %s cutoff after losing the marker",
    async (boundary) => {
      stubEmailEnv();
      await withStay(async (request) => {
        // Madrid's midnight following the arrival date, or exactly 90 days since creation.
        const clock = new FakeClock(new Date("2031-07-01T21:59:59.999Z"));
        if (boundary === "retention") {
          clock.set(new Date("2031-06-10T09:00:00Z"));
          await sql`update public.stay_requests set created_at=${clock.now().toISOString()}::timestamptz-interval '90 days'+interval '1 millisecond' where id=${request.id}`;
        }
        const app = localWebDatabase();
        const { send, calls } = fakeSend(() => ({ messageId: randomUUID() }));
        try {
          expect((await dispatchHostEmailPings(app.db, clock, send)).sent).toBe(
            2,
          );
          expect(calls.map((c) => c.subject)).toEqual([
            "Stay request at L’Ayalga",
            "Solicitud de estancia en L’Ayalga",
          ]);
          expect(
            (
              await sql`select subject from host_email_pings where home_id=${homeId} order by host_id`
            ).map((r) => r.subject),
          ).toEqual(calls.map((c) => c.subject));
          await sql`delete from host_email_pings where home_id=${homeId}`;
          clock.advance(1);
          await dispatchHostEmailPings(app.db, clock, send);
          expect(calls).toHaveLength(2);
          expect(await state()).toHaveLength(0);
          expect(
            await sql`select status from stay_requests where id=${request.id}`,
          ).toEqual([{ status: "pending" }]);
        } finally {
          await app.sql.end();
        }
      });
    },
  );

  it("skips a host who turned consent off", async () => {
    stubEmailEnv();
    await sql`
      insert into public.host_notification_settings (host_id, home_id, email_pings)
      values (${hostIds[1]}, ${homeId}, false)
    `;
    const clock = new FakeClock(new Date("2026-09-10T09:00:00Z"));
    const { send, calls } = fakeSend(() => ({ messageId: "msg-1" }));

    const result = await dispatchHostEmailPings(sql, clock, send);

    expect(result.sent).toBe(1);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.toAddress).toBe(hostEmails[0]);
  });

  it("sends nothing on a second run", async () => {
    stubEmailEnv();
    const clock = new FakeClock(new Date("2026-09-10T09:00:00Z"));
    await dispatchHostEmailPings(
      sql,
      clock,
      fakeSend(() => ({ messageId: "msg-1" })).send,
    );

    const render = vi.spyOn(template, "renderEmailDocument");
    const { send, calls } = fakeSend(() => ({ messageId: "msg-2" }));
    const result = await dispatchHostEmailPings(sql, clock, send);

    expect(result.sent).toBe(0);
    expect(result.skipped).toBe(0);
    expect(render).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
  });

  it("retries a failed row after five minutes but not before", async () => {
    stubEmailEnv();
    const clock = new FakeClock(new Date("2026-09-10T09:00:00Z"));
    let attempt = 0;
    const failThenSucceed = async (): Promise<EmailSendResult> => {
      attempt += 1;
      if (attempt === 1) throw new EmailNotSentError("SES throttled");
      return { messageId: "msg-retry" };
    };
    const calls: EmailMessage[] = [];
    const trackedSend = async (message: EmailMessage) => {
      calls.push(message);
      return failThenSucceed();
    };

    const first = await dispatchHostEmailPings(sql, clock, trackedSend);
    expect(first.sent).toBe(1);
    expect(calls).toHaveLength(2);

    const failedRow = await sql<{ id: string; status: string }[]>`
      select id, status from public.host_email_pings
      where home_id = ${homeId} and status = 'retryable'
    `;
    expect(failedRow).toHaveLength(1);

    clock.advance(2 * 60 * 1_000);
    const tooSoon = await dispatchHostEmailPings(sql, clock, trackedSend);
    expect(tooSoon.sent).toBe(0);
    expect(calls).toHaveLength(2);

    clock.advance(4 * 60 * 1_000);
    const retried = await dispatchHostEmailPings(sql, clock, trackedSend);
    expect(retried.sent).toBe(1);
    expect(calls).toHaveLength(3);

    const rows = await sql<{ status: string }[]>`
      select status from public.host_email_pings where home_id = ${homeId}
    `;
    expect(rows.every((row) => row.status === "sent")).toBe(true);
  });

  it("retires an obsolete claimed ping when a visit is cancelled between recipients", async () => {
    stubEmailEnv();
    const clock = new FakeClock(new Date("2026-09-10T09:00:00Z"));
    const { send, calls } = fakeSend(async () => {
      await sql`update public.visits set status = 'cancelled' where id = ${visitId}`;
      return { messageId: "msg-before-cancellation" };
    });

    const result = await dispatchHostEmailPings(sql, clock, send);

    expect(result).toEqual({ sent: 1, skipped: 1 });
    expect(calls).toHaveLength(1);
    const [retired] = await sql<
      {
        status: string;
        error_name: string | null;
        message_id: string | null;
      }[]
    >`
      select status, error_name, message_id from public.host_email_pings
      where home_id = ${homeId} and host_id = ${hostIds[1]}
    `;
    expect(retired).toEqual({
      status: "exhausted",
      error_name: "ObsoleteNotification",
      message_id: null,
    });

    // Even if the source later becomes eligible again, this retired delivery
    // must not be mistaken for a transient SES failure and retried.
    await sql`update public.visits set status = 'hold' where id = ${visitId}`;
    clock.advance(6 * 60 * 1_000);
    const retry = await dispatchHostEmailPings(sql, clock, send);
    expect(retry.sent).toBe(0);
    expect(calls).toHaveLength(1);
  });

  it("suppresses historical escalation after visit cancellation", async () => {
    stubEmailEnv();
    const clock = clockAtStart();
    await escalation(clock);
    const { send, calls } = fakeSend(() => ({ messageId: "unexpected" }));
    expect(await selectPendingPings(sql, clock.now())).toMatchObject([
      { hostId: hostIds[0], kind: "reconfirm_escalation" },
    ]);
    await sql`update public.visits set status='cancelled' where id=${visitId}`;
    expect((await dispatchHostEmailPings(sql, clock, send)).sent).toBe(0);
    expect(calls).toHaveLength(0);
  });

  function oneRecipient() {
    return sql`insert into host_notification_settings(host_id,home_id,email_pings) values (${hostIds[1]},${homeId},false)`;
  }
  function state() {
    return sql`select status,attempts,next_action_at,created_at,error_name,message_id,subject from host_email_pings where home_id=${homeId} and host_id=${hostIds[0]} order by created_at`;
  }
  const clockAtStart = () => new FakeClock(new Date("2026-09-10T09:00:00Z"));
  const minute = 60_000;

  it.each(["transport", "missing id"])(
    "never repeats a send with an ambiguous %s result",
    async (fault) => {
      stubEmailEnv();
      await oneRecipient();
      const clock = clockAtStart();
      const { calls, send } = fakeSend(() => {
        if (fault === "transport") throw new Error("transport timeout");
        return { messageId: "" };
      });
      expect((await dispatchHostEmailPings(sql, clock, send)).sent).toBe(0);
      clock.advance(15 * minute);
      expect(await dispatchHostEmailPings(sql, clock, send)).toEqual({
        sent: 0,
        skipped: 0,
      });
      expect(calls).toHaveLength(1);
      expect(await state()).toMatchObject([
        {
          status: "unknown",
          attempts: 1,
          next_action_at: null,
          message_id: null,
        },
      ]);
    },
  );

  it("stops after three rejections without moving the retention clock", async () => {
    stubEmailEnv();
    await oneRecipient();
    const clock = clockAtStart();
    const { calls, send } = fakeSend(() => {
      throw new EmailNotSentError("no send");
    });
    const start = clock.now();
    for (const [minutes, expected] of [
      [0, 1],
      [4, 1],
      [5, 2],
      [6, 2],
      [14, 2],
      [15, 3],
      [30, 3],
    ] as const) {
      clock.set(new Date(+start + minutes * minute));
      await dispatchHostEmailPings(sql, clock, send);
      expect(calls).toHaveLength(expected);
      expect(await state()).toMatchObject([
        {
          status: expected === 3 ? "exhausted" : "retryable",
          attempts: expected,
          created_at: start,
          next_action_at:
            expected === 3
              ? null
              : new Date(+start + (expected === 1 ? 5 : 15) * minute),
        },
      ]);
    }
  });

  it("does not resend or relabel unresolved legacy work", async () => {
    stubEmailEnv();
    const clock = clockAtStart();
    await sql`insert into host_email_pings(home_id,host_id,source_id,kind,to_address,subject,status,created_at)
      select home_id,host_id,${decisionId},'pending_decision',normalized_email,'old',
       case when host_id=${hostIds[0]} then 'sending' else 'failed' end,'2026-09-09'
      from host_identity_claims where home_id=${homeId}`;
    const { calls, send } = fakeSend(() => ({ messageId: "duplicate" }));
    expect(await dispatchHostEmailPings(sql, clock, send)).toEqual({
      sent: 0,
      skipped: 0,
    });
    expect(calls).toHaveLength(0);
    expect(
      await sql`select status,attempts from host_email_pings where home_id=${homeId} order by host_id`,
    ).toEqual([
      { status: "sending", attempts: 0 },
      { status: "failed", attempts: 0 },
    ]);
  });

  it("uses only one sender on a due retry and accepts a matching late receipt", async () => {
    stubEmailEnv();
    await oneRecipient();
    const clock = clockAtStart();
    await dispatchHostEmailPings(sql, clock, async () => {
      throw new EmailNotSentError("rejected");
    });
    clock.advance(5 * minute);
    const release = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const { calls, send } = fakeSend(async () => {
      started.resolve();
      await release.promise;
      return { messageId: "late" };
    });
    const app = localWebDatabase();
    try {
      const first = dispatchHostEmailPings(app.db, clock, send);
      await Promise.race([started.promise, first]);
      expect(calls).toHaveLength(1);
      expect(await state()).toMatchObject([
        { status: "dispatching", attempts: 2 },
      ]);
      const other = vi.fn(async () => ({ messageId: "wrong" }));
      await dispatchHostEmailPings(sql, clock, other);
      clock.advance(5 * minute);
      await dispatchHostEmailPings(sql, clock, other);
      expect(other).not.toHaveBeenCalled();
      expect(await state()).toMatchObject([{ status: "unknown", attempts: 2 }]);
      release.resolve();
      expect(await first).toEqual({ sent: 1, skipped: 0 });
      expect(await state()).toMatchObject([
        {
          status: "sent",
          attempts: 2,
          message_id: "late",
          subject: calls[0]!.subject,
        },
      ]);
    } finally {
      release.resolve();
      await app.sql.end();
    }
  });

  it("filters a hundred settled rows before the first 25 due deliveries", async () => {
    stubEmailEnv();
    await oneRecipient();
    await sql`update pending_decisions set status='declined' where id=${decisionId}`;
    await sql`update visits set status='escalated',reconfirm_requested_at='2026-09-09' where id=${visitId}`;
    await sql`with rows as (
      insert into notifications (home_id,recipient_kind,recipient_id,visit_id,kind,body_en,body_es,created_at)
      select ${homeId},'host',${hostIds[0]},${visitId},'reconfirm_escalation','Check','Revisa',
        '2026-09-10 08:00Z'::timestamptz+n*interval '1 second' from generate_series(1,126) as n returning *
    ) insert into host_email_pings(home_id,host_id,source_id,kind,to_address,subject,status)
    select home_id,recipient_id,id,kind,${hostEmails[0]},'historic','sent' from rows order by created_at limit 100`;
    const clock = clockAtStart();
    const { calls, send } = fakeSend(() => ({ messageId: randomUUID() }));
    const render = vi.spyOn(template, "renderEmailDocument");
    expect(await dispatchHostEmailPings(sql, clock, send)).toEqual({
      sent: 25,
      skipped: 0,
    });
    expect(
      await sql`select extract(second from n.created_at)::int sec from notifications n left join host_email_pings p on p.source_id=n.id where n.home_id=${homeId} and p.id is null`,
    ).toEqual([{ sec: 6 }]);
    expect(await dispatchHostEmailPings(sql, clock, send)).toEqual({
      sent: 1,
      skipped: 0,
    });
    expect(await dispatchHostEmailPings(sql, clock, send)).toEqual({
      sent: 0,
      skipped: 0,
    });
    expect(calls).toHaveLength(26);
    expect(render).toHaveBeenCalledTimes(26);
    expect(
      await sql`select count(distinct source_id)::int n from host_email_pings where home_id=${homeId} and attempts=1 and status='sent'`,
    ).toEqual([{ n: 26 }]);
  });

  type Authorization = (tx: TransactionSql) => Promise<unknown>;
  // Pause one dispatch immediately after its committed reservation. All SQL and locks stay real.
  function beforeAuthorization(work: () => Promise<void>) {
    return new Proxy(sql, {
      get(target, key) {
        if (key !== "begin") return Reflect.get(target, key);
        return async (fn: Authorization) => {
          await work();
          return target.begin(fn);
        };
      },
    });
  }

  it("reclaims only expired reservations and denies their former owner", async () => {
    stubEmailEnv();
    await oneRecipient();
    const clock = clockAtStart();
    const { calls, send } = fakeSend(() => ({ messageId: "replacement" }));
    const paused = beforeAuthorization(async () => {
      expect(await state()).toMatchObject([
        { status: "reserved", attempts: 1, subject: expect.any(String) },
      ]);
      clock.advance(4 * minute);
      await dispatchHostEmailPings(sql, clock, send);
      expect(calls).toHaveLength(0);
      clock.advance(minute);
      await dispatchHostEmailPings(sql, clock, send);
    });
    expect(await dispatchHostEmailPings(paused, clock, send)).toEqual({
      sent: 0,
      skipped: 1,
    });
    expect(calls).toHaveLength(1);
    expect(await state()).toMatchObject([
      { status: "sent", attempts: 2, message_id: "replacement" },
    ]);
  });

  it("does not start an expired attempt even without a competing owner", async () => {
    stubEmailEnv();
    await oneRecipient();
    const clock = clockAtStart();
    const { calls, send } = fakeSend(() => ({ messageId: "expired" }));
    const expired = beforeAuthorization(async () => clock.advance(5 * minute));
    for (let i = 0; i < 4; i++)
      await dispatchHostEmailPings(expired, clock, send);
    expect(calls).toHaveLength(0);
    expect(await state()).toMatchObject([
      { status: "exhausted", attempts: 3, next_action_at: null },
    ]);
  });

  it.each(["rejection", "success"])(
    "ignores an older attempt's late %s",
    async (outcome) => {
      stubEmailEnv();
      await oneRecipient();
      const clock = clockAtStart();
      const result = await dispatchHostEmailPings(sql, clock, async () => {
        await sql`update host_email_pings set attempts=2,status='sent',message_id='newer',next_action_at=null where home_id=${homeId}`;
        if (outcome === "rejection") throw new EmailNotSentError();
        return { messageId: "old" };
      });
      expect(result).toEqual({ sent: 0, skipped: 1 });
      expect(await state()).toMatchObject([
        { status: "sent", attempts: 2, message_id: "newer", error_name: null },
      ]);
    },
  );

  it.each(["authorization", "before receipt", "after receipt"])(
    "never sends again when the database reply is lost at %s",
    async (point) => {
      stubEmailEnv();
      await oneRecipient();
      const clock = clockAtStart();
      const { calls, send } = fakeSend(() => ({ messageId: "accepted" }));
      let lost = false;
      function disconnect(): never {
        lost = true;
        throw new Error("database response lost");
      }
      const fault = new Proxy(sql, {
        get(target, key) {
          if (point !== "authorization" || key !== "begin")
            return Reflect.get(target, key);
          return async (fn: Authorization) => {
            await target.begin(fn);
            disconnect();
          };
        },
        apply(target, self, args) {
          const query = Reflect.apply(target, self, args);
          if (
            !Array.isArray(args[0]) ||
            !args[0].join(" ").includes("set status='sent'")
          )
            return query;
          if (point === "before receipt") disconnect();
          return Promise.resolve(query).then(disconnect);
        },
      });
      expect((await dispatchHostEmailPings(fault, clock, send)).sent).toBe(0);
      expect(lost).toBe(true);
      clock.advance(5 * minute);
      await dispatchHostEmailPings(sql, clock, send);
      expect(calls).toHaveLength(point === "authorization" ? 0 : 1);
      expect(await state()).toMatchObject([
        { status: point === "after receipt" ? "sent" : "unknown", attempts: 1 },
      ]);
    },
  );

  it.each(["recipient", "content", "closed", "withdrawn"])(
    "rechecks %s after reserving and commits the exact subject",
    async (change) => {
      stubEmailEnv();
      await oneRecipient();
      const clock = clockAtStart();
      await sql`insert into host_identity_claims(home_id,host_id,normalized_email) values(${homeId},${hostIds[0]},'zz-second@example.test')`;
      const { calls, send } = fakeSend(() => ({ messageId: "ok" }));
      const paused = beforeAuthorization(async () => {
        switch (change) {
          case "recipient":
            await sql`delete from host_identity_claims where normalized_email=${hostEmails[0]}`;
            break;
          case "closed":
            await sql`update pending_decisions set status='declined' where id=${decisionId}`;
            break;
          case "withdrawn":
            await sql`update invitations set status='cancelled' where id=${invitationId}`;
            break;
          case "content":
            await sql`update hosts set locale='es' where id=${hostIds[0]}`;
            break;
        }
      });
      expect(await dispatchHostEmailPings(paused, clock, send)).toEqual({
        sent: 0,
        skipped: 1,
      });
      expect(calls).toHaveLength(0);
      expect(await state()).toMatchObject([
        {
          subject: "A decision is waiting for you at L’Ayalga",
          error_name:
            change === "content" ? "ContentChanged" : "ObsoleteNotification",
        },
      ]);
      clock.advance(5 * minute);
      await dispatchHostEmailPings(sql, clock, send);
      if (change === "content") {
        expect(calls).toHaveLength(1);
        expect(calls[0]).toMatchObject({
          toAddress: hostEmails[0],
          subject: "Una decisión te espera en L’Ayalga",
        });
        expect(await state()).toMatchObject([
          { status: "sent", subject: calls[0]!.subject, attempts: 2 },
        ]);
      } else expect(calls).toHaveLength(0);
    },
  );

  it("rechecks the source clock for every host on the seven-day boundary", async () => {
    stubEmailEnv();
    const clock = clockAtStart();
    clock.advance(7 * 24 * 60 * minute - 1);
    const { calls, send } = fakeSend(() => {
      clock.advance(1);
      return { messageId: "once" };
    });
    expect(await dispatchHostEmailPings(sql, clock, send)).toEqual({
      sent: 1,
      skipped: 1,
    });
    await sql`delete from host_email_pings where home_id=${homeId}`;
    await dispatchHostEmailPings(sql, clock, send);
    expect(calls).toHaveLength(1);
  });

  async function escalation(clock: FakeClock) {
    await sql`update pending_decisions set status='declined' where id=${decisionId}`;
    await sql`update visits set status='escalated',reconfirm_requested_at=${clock.now().toISOString()}::timestamptz-interval '91 days' where id=${visitId}`;
    await sql`insert into notifications(home_id,recipient_kind,recipient_id,visit_id,kind,body_en,body_es,created_at)
      values(${homeId},'host',${hostIds[0]},${visitId},'reconfirm_escalation','Check','Revisa',${clock.now().toISOString()}::timestamptz-interval '90 days'+interval '1 millisecond')`;
  }
  it("never recreates an escalation at 90 days after its marker disappears", async () => {
    stubEmailEnv();
    const clock = clockAtStart();
    await escalation(clock);
    const { calls, send } = fakeSend(() => ({ messageId: "once" }));
    const app = localWebDatabase();
    try {
      await dispatchHostEmailPings(app.db, clock, send);
      expect(calls).toHaveLength(1);
      clock.advance(1);
      await sql`delete from host_email_pings where home_id=${homeId}`;
      await dispatchHostEmailPings(app.db, clock, send);
      expect(calls).toHaveLength(1);
      expect(await state()).toHaveLength(0);
    } finally {
      await app.sql.end();
    }
  });

  it("does not alert the host to an escalation after departure", async () => {
    stubEmailEnv();
    const clock = clockAtStart();
    await escalation(clock);
    await sql`update visits set stay=daterange('2026-09-01','2026-09-10','[)') where id=${visitId}`;
    const { calls, send } = fakeSend(() => ({ messageId: "obsolete" }));
    await dispatchHostEmailPings(sql, clock, send);
    expect(calls).toHaveLength(0);
  });

  it("retires an escalation resolved during preparation", async () => {
    stubEmailEnv();
    const clock = clockAtStart();
    await escalation(clock);
    const { calls, send } = fakeSend(() => ({ messageId: "wrong" }));
    const paused = beforeAuthorization(async () => {
      await sql`update visits set status='reconfirmed' where id=${visitId}`;
    });
    expect(await dispatchHostEmailPings(paused, clock, send)).toEqual({
      sent: 0,
      skipped: 1,
    });
    expect(calls).toHaveLength(0);
    expect(await state()).toMatchObject([
      { error_name: "ObsoleteNotification" },
    ]);
  });

  it("denies host delivery state to the agent role", async () => {
    const agent = localAdmin("layalga_agent_runtime");
    try {
      expect(await agent`select current_user`).toEqual([
        { current_user: "layalga_agent_runtime" },
      ]);
      await expect(
        agent`select attempts,next_action_at from host_email_pings limit 1`,
      ).rejects.toMatchObject({ code: "42501" });
      await expect(
        agent`update host_email_pings set attempts=1 where false`,
      ).rejects.toMatchObject({ code: "42501" });
      expect(
        await sql`select role from unnest(array['anon','authenticated','service_role','layalga_agent_runtime']) role
        where has_table_privilege(role,'public.host_email_pings','SELECT,UPDATE,INSERT,DELETE')`,
      ).toHaveLength(0);
    } finally {
      await agent.end();
    }
  });

  it("allows exactly one of two web sessions blocked on the same due retry to reserve and send", async () => {
    stubEmailEnv();
    await oneRecipient();
    const clock = clockAtStart();
    await dispatchHostEmailPings(sql, clock, async () => {
      throw new EmailNotSentError();
    });
    clock.advance(5 * minute);
    const clients = [
      localAdmin("layalga_web_runtime"),
      localAdmin("layalga_web_runtime"),
    ];
    const release = Promise.withResolvers<void>();
    const started = Promise.withResolvers<void>();
    const { calls, send } = fakeSend(async () => {
      started.resolve();
      await release.promise;
      return { messageId: "only" };
    });
    const deliveries: ReturnType<typeof dispatchHostEmailPings>[] = [];
    try {
      const pids = await Promise.all(
        clients.map(
          async (c) => (await c`select pg_backend_pid() as pid`)[0]!.pid,
        ),
      );
      await sql.begin(async (tx) => {
        // An ordinary SELECT still sees the due row. Hold both conditional updates behind the same lock.
        await tx`select id from host_email_pings where home_id=${homeId} and status='retryable' for update`;
        for (const client of clients)
          deliveries.push(dispatchHostEmailPings(client, clock, send));
        await expect
          .poll(async () => {
            const [row] =
              await tx`select count(*)::int as n from unnest(${pids}::int[]) p where cardinality(pg_blocking_pids(p))>0`;
            return row!.n;
          })
          .toBe(2);
      });
      await started.promise;
      expect(await Promise.race(deliveries)).toEqual({ sent: 0, skipped: 1 });
      expect(calls).toHaveLength(1);
      expect(await state()).toMatchObject([
        { status: "dispatching", attempts: 2 },
      ]);
      release.resolve();
      expect(await Promise.all(deliveries)).toContainEqual({
        sent: 1,
        skipped: 0,
      });
      expect(await state()).toMatchObject([
        { status: "sent", attempts: 2, message_id: "only" },
      ]);
    } finally {
      release.resolve();
      await Promise.allSettled(deliveries);
      for (const client of clients) await client.end();
    }
  });

  it("sends only the current escalation after a stay moves and needs reconfirmation again", async () => {
    stubEmailEnv();
    const clock = clockAtStart();
    await escalation(clock);
    await sql`update visits set stay=daterange('2026-09-20','2026-09-23','[)'),reconfirm_requested_at='2026-09-09' where id=${visitId}`;
    const [fresh] =
      await sql`insert into notifications(home_id,recipient_kind,recipient_id,visit_id,kind,body_en,body_es,created_at)
      values(${homeId},'host',${hostIds[0]},${visitId},'reconfirm_escalation','Check','Revisa',${clock.now().toISOString()}) returning id`;
    const { calls, send } = fakeSend(() => ({ messageId: "current" }));
    await dispatchHostEmailPings(sql, clock, send);
    expect(calls).toHaveLength(1);
    expect(
      await sql`select source_id from host_email_pings where home_id=${homeId}`,
    ).toEqual([{ source_id: fresh!.id }]);
  });

  it("never selects a guest as a recipient", async () => {
    stubEmailEnv();
    const clock = new FakeClock(new Date("2026-09-10T09:00:00Z"));
    const { send, calls } = fakeSend(() => ({ messageId: "msg-1" }));

    await dispatchHostEmailPings(sql, clock, send);

    for (const call of calls) {
      expect(hostEmails).toContain(call.toAddress);
    }
  });
});
