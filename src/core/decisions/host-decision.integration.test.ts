import { randomUUID } from "node:crypto";

import postgres from "postgres";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  createFixtureHousehold,
  type FixtureHousehold,
} from "@/test-support/fixture-household";

import { SystemClock } from "@/core/clock";
import { transitionResume } from "@/agent/resume-worker";
import { NoopScheduler } from "@/agent/deps";
import { enqueueAgentTask } from "@/agent/run-task";
import { loadHostDecisions, recordHostDecision } from "./host-decision";

const db = postgres(
  process.env.DATABASE_URL ??
    "postgresql://postgres:postgres@127.0.0.1:54622/postgres",
  { max: 2, prepare: false },
);

describe("recordHostDecision", () => {
  let household: FixtureHousehold;
  let decisionId: string;
  let sessionId: string;
  function answer() {
    return {
      decisionId,
      homeId: household.homeId,
      hostId: household.hostIds[0]!,
      approved: true,
      note: "Welcome",
    };
  }
  function submit(
    locale?: "es" | "en",
    note = "Welcome",
    interruptId = "interrupt-1",
  ) {
    return enqueueAgentTask(
      {
        task: "resume",
        homeId: household.homeId,
        sessionId,
        locale,
        responses: [
          {
            interruptId,
            response: { approved: true, hostId: household.hostIds[0]!, note },
          },
        ],
      },
      {
        db,
        locale: "en",
        appUrl: "http://localhost:3008",
        scheduler: new NoopScheduler(),
        clock: new SystemClock(),
      },
    );
  }
  function cards(viewer = 0) {
    return loadHostDecisions(db, household.homeId, household.hostIds[viewer]!);
  }

  beforeEach(async () => {
    household = await createFixtureHousehold(db, {
      label: `Decision ${randomUUID()}`,
      tokenSecret: "0123456789abcdef0123456789abcdef",
      hosts: 2,
      rooms: [],
      parties: [],
    });
    sessionId = "capture_" + household.hostIds[0];
    const [run] = await db<{ id: string }[]>`
      insert into public.runs (home_id, session_id, task, payload, status)
      values (${household.homeId}, ${sessionId}, 'guest_submit', '{}'::jsonb, 'interrupted')
      returning id
    `;
    const [decision] = await db<{ id: string }[]>`
      insert into public.pending_decisions (
        home_id, run_id, agent_session_id, interrupt_id, interrupt_name, reason
      ) values (
        ${household.homeId}, ${run!.id}, ${sessionId}, 'interrupt-1',
        'host_approval', '{}'::jsonb
      )
      returning id
    `;
    decisionId = decision!.id;
  });

  afterEach(async () => {
    await household.cleanup();
  });

  afterAll(async () => {
    await db.end({ timeout: 5 });
  });

  it("keeps the original answer and its failure evidence through a retry", async () => {
    await recordHostDecision(db, answer());
    await db`update pending_decisions set decided_at='2026-02-01',application_error='Private diagnostic' where id=${decisionId}`;
    expect(await recordHostDecision(db, answer())).not.toBeNull();
    const [row] =
      await db`select decided_at,application_error from pending_decisions where id=${decisionId}`;
    expect(row).toEqual({
      decided_at: new Date("2026-02-01Z"),
      application_error: "Private diagnostic",
    });
    expect(
      await recordHostDecision(db, { ...answer(), note: "changed" }),
    ).toBeNull();
  });

  it("requires review if the failure record survives without the run", async () => {
    await recordHostDecision(db, answer());
    await db`update pending_decisions set application_error='Private diagnostic' where id=${decisionId}`;
    const rows = await cards();
    expect(rows).toMatchObject([{ recovery: { status: "review" } }]);
    expect(JSON.stringify(rows)).not.toContain("Private diagnostic");
    await expect(submit("es")).rejects.toThrow("review");
    expect(
      await db`select id from runs where home_id=${household.homeId} and task='resume'`,
    ).toHaveLength(0);
  });

  it("rejects a changed note before enqueue", async () => {
    await recordHostDecision(db, answer());
    await expect(submit("es", "wrong")).rejects.toThrow(
      "has not been recorded by this host",
    );
    expect(
      await db`select id from runs where home_id=${household.homeId} and task='resume'`,
    ).toHaveLength(0);
  });

  it("joins concurrent locale variants to one request", async () => {
    await recordHostDecision(db, answer());
    const [first, second] = await Promise.all([submit(), submit("es")]);
    expect(first.runId).toBe(second.runId);
    expect(await cards()).toMatchObject([
      { recovery: { status: "active", runId: first.runId } },
    ]);
  });

  it("shows a durable answer before admission to the deciding host only", async () => {
    await recordHostDecision(db, answer());
    expect(await cards()).toMatchObject([{ recovery: { status: "retry" } }]);
    expect(await cards(1)).toMatchObject([
      { recovery: { status: "other_host" } },
    ]);
  });

  it.each([undefined, "es", "en"] as const)(
    "restarts only the original proven pre-invocation request (%s)",
    async (locale) => {
      await recordHostDecision(db, answer());
      const { runId } = await submit(locale);
      for (const count of [1, 2, 3]) {
        await db`update runs set status='failed',result='{"resume_not_invoked":true}',execution_attempt_count=1,finished_at=now() where id=${runId}`;
        await db`update pending_decisions set applied_run_id=${runId} where id=${decisionId}`;
        expect(await cards()).toMatchObject([
          { recovery: { status: count < 3 ? "retry" : "exhausted" } },
        ]);
        if (count === 3) break;
        expect(await submit(locale === "es" ? "en" : "es")).toMatchObject({
          runId,
        });
        const [row] =
          await db`select request_attempt_count, payload->>'locale' as locale, applied_run_id from runs join pending_decisions on pending_decisions.home_id=runs.home_id where runs.id=${runId}`;
        expect(row).toEqual({
          request_attempt_count: count + 1,
          locale: locale ?? null,
          applied_run_id: null,
        });
      }
      await expect(submit("es")).rejects.toThrow("retry limit");
      await db`update runs set started_at=now()-interval '61 minutes' where id=${runId}`;
      await expect(submit("en")).rejects.toThrow("retry limit");
      expect(await cards()).toMatchObject([
        { recovery: { status: "exhausted" } },
      ]);
      expect(
        await db`select request_attempt_count from runs where home_id=${household.homeId} and task='resume'`,
      ).toMatchObject([{ request_attempt_count: 3 }]);
    },
  );

  it("never revives a cancelled or applied decision even after redaction", async () => {
    await recordHostDecision(db, answer());
    const { runId } = await submit();
    await db`update pending_decisions set applied_run_id=${runId} where id=${decisionId}`;
    expect(await cards()).toMatchObject([
      { recovery: { status: "active", runId } },
    ]);
    await db`insert into audit_events(home_id,run_id,actor,kind,payload) values(${household.homeId},${runId},'agent','decision_applied',${db.json({ pendingDecisionId: decisionId })})`;
    await db`update runs set status='failed',result='{"resume_not_invoked":true}' where id=${runId}`;
    expect(await cards()).toEqual([]);
    await expect(submit("en")).rejects.toThrow();
    await db`update audit_events set payload='{}' where run_id=${runId}`;
    await db`update runs set payload='{}',result=null where id=${runId}`;
    expect(await cards()).toEqual([]);
    await db`update pending_decisions set status='cancelled',applied_run_id=null where id=${decisionId}`;
    expect(await cards()).toEqual([]);
    await expect(submit("es")).rejects.toThrow();
  });

  it("blocks ambiguous failure, conflicting variants and scrubbed history", async () => {
    await recordHostDecision(db, answer());
    const { runId } = await submit("en");
    await db`update runs set status='failed',result='{}',finished_at=now() where id=${runId}`;
    await expect(submit("es")).rejects.toThrow();
    expect(await cards()).toMatchObject([
      { recovery: { status: "review", runId } },
    ]);
    await db`insert into runs(home_id,session_id,task,payload,status) select home_id,session_id,task,payload,'failed' from runs where id=${runId}`;
    await expect(submit("en")).rejects.toThrow();
    expect((await cards())[0]?.recovery).toEqual({ status: "review" });
    await db`update runs set payload='{}',result=null where task='resume' and home_id=${household.homeId}`;
    await expect(submit()).rejects.toThrow();
    expect(await cards()).toMatchObject([{ recovery: { status: "review" } }]);
  });

  // Retention empties a finished run after 30 days. The guest can change the
  // same visit later, in the same session.
  async function ageAndRedact(runId: string) {
    await db`update pending_decisions set created_at=now()-interval '32 days' where home_id=${household.homeId}`;
    await db`update runs set started_at=now()-interval '31 days',finished_at=now()-interval '31 days' where id=${runId}`;
    await db`select private.apply_data_retention(now())`;
    const [run] = await db`select payload,result from runs where id=${runId}`;
    expect(run).toEqual({ payload: {}, result: null });
  }

  it("processes a new answer after retention empties an older run", async () => {
    await recordHostDecision(db, answer());
    const old = await submit("en");
    await db`update runs set status='completed' where id=${old.runId}`;
    await db`update pending_decisions set applied_run_id=${old.runId} where id=${decisionId}`;
    await db`insert into audit_events(home_id,run_id,actor,kind,payload) values(${household.homeId},${old.runId},'agent','decision_applied',${db.json({ pendingDecisionId: decisionId })})`;
    await ageAndRedact(old.runId);

    const [later] = await db<{ id: string }[]>`
      insert into pending_decisions(home_id,run_id,agent_session_id,interrupt_id,interrupt_name,reason)
      select home_id,run_id,agent_session_id,'interrupt-2',interrupt_name,reason from pending_decisions where id=${decisionId}
      returning id`;
    await recordHostDecision(db, { ...answer(), decisionId: later!.id });
    expect(await cards()).toMatchObject([{ recovery: { status: "retry" } }]);
    const next = await submit("en", "Welcome", "interrupt-2");
    expect(next.runId).not.toBe(old.runId);
    expect(await cards()).toMatchObject([
      { recovery: { status: "active", runId: next.runId } },
    ]);

    const [claim] = await db<{ token: string }[]>`
      update runs set status='running',queue_claim_token=gen_random_uuid(),deadline_at=now()+interval '1 minute'
      where id=${next.runId} returning queue_claim_token as token`;
    const claimed = await transitionResume(
      db,
      {
        task: "resume",
        homeId: household.homeId,
        sessionId,
        locale: "en",
        responses: [
          {
            interruptId: "interrupt-2",
            response: {
              approved: true,
              hostId: household.hostIds[0]!,
              note: "Welcome",
            },
          },
        ],
      },
      { id: next.runId, claimToken: claim!.token },
      "claim",
    );
    expect(claimed).toMatchObject([{ id: later!.id }]);
  });

  it("still reviews an answer that an emptied run could have contained", async () => {
    await recordHostDecision(db, answer());
    const [run] = await db<{ id: string }[]>`
      insert into runs(home_id,session_id,task,payload,status) values(${household.homeId},${sessionId},'resume','{"unknown":1}','failed') returning id`;
    await ageAndRedact(run!.id);
    expect(await cards()).toMatchObject([{ recovery: { status: "review" } }]);
    await expect(submit()).rejects.toThrow("review");
  });

  it("keeps different interrupts in one session independent", async () => {
    await recordHostDecision(db, answer());
    await db`insert into pending_decisions(home_id,run_id,agent_session_id,interrupt_id,interrupt_name,reason,status,decided_by_host_id,note)
      select home_id,run_id,agent_session_id,'another',interrupt_name,reason,status,decided_by_host_id,note from pending_decisions where id=${decisionId}`;
    const one = await submit("en");
    const two = await submit("es", "Welcome", "another");
    expect(two.runId).not.toBe(one.runId);
    expect((await cards()).map((card) => card.recovery.runId).sort()).toEqual(
      [one.runId, two.runId].sort(),
    );
  });

  it("reads empty, pending and saved lists with a bounded statement count", async () => {
    let calls = 0;
    const measured = postgres(
      process.env.DATABASE_URL ??
        "postgresql://postgres:postgres@127.0.0.1:54622/postgres",
      {
        prepare: false,
        max: 1,
        debug: () => {
          calls++;
        },
      },
    );
    try {
      const read = async (home = household.homeId) => {
        calls = 0;
        const rows = await loadHostDecisions(
          measured,
          home,
          household.hostIds[0]!,
        );
        return [rows.length, calls];
      };
      expect(await read(randomUUID())).toEqual([0, 1]);
      expect(await read()).toEqual([1, 1]);
      await recordHostDecision(db, answer());
      expect(await read()).toEqual([1, 2]);
      await db`insert into pending_decisions(home_id,run_id,agent_session_id,interrupt_id,interrupt_name,reason,status,decided_by_host_id,note)
        select home_id,run_id,agent_session_id,'another-'||n,interrupt_name,reason,status,decided_by_host_id,note
        from pending_decisions,generate_series(1,29)n where id=${decisionId}`;
      expect(await read()).toEqual([30, 2]);
    } finally {
      await measured.end();
    }
  });

  it("checks cancellation under the household lock immediately before admission", async () => {
    const { homeId } = household;
    await recordHostDecision(db, answer());
    let outcome: Promise<unknown> | undefined;
    await db.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtextextended(${homeId}::text,0))`;
      outcome = submit().catch((error) => error);
      // Observe the blocked admission in the other connection, without a timing assumption.
      const end = Date.now() + 2500;
      while (true) {
        const [blocked] =
          await tx`select exists(select 1 from pg_locks waiter join pg_locks owner using(locktype,classid,objid,objsubid)
          where owner.pid=pg_backend_pid() and owner.granted and not waiter.granted and owner.locktype='advisory') as waiting`;
        if (blocked?.waiting) break;
        if (Date.now() > end)
          throw new Error("Admission did not wait for the household lock");
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      await tx`update pending_decisions set status='cancelled' where id=${decisionId}`;
    });
    expect(await outcome).toBeInstanceOf(Error);
    expect(
      await db`select id from runs where home_id=${homeId} and task='resume'`,
    ).toHaveLength(0);
  });

  it("distinguishes a live work cap from an hourly cap without admitting a run", async () => {
    const { homeId } = household;
    await recordHostDecision(db, answer());
    await db`insert into runs(home_id,session_id,task,status,deadline_at) select ${homeId},'lim-'||i,'host_capture','running',now()+interval '1 minute' from generate_series(1,4)i`;
    await expect(submit()).rejects.toMatchObject({ reason: "active" });
    await db`update runs set status='completed' where home_id=${homeId} and task='host_capture'`;
    await db`insert into runs(home_id,session_id,task,status) select ${homeId},'lim2-'||i,'host_capture','completed' from generate_series(1,26)i`;
    await expect(submit()).rejects.toMatchObject({ reason: "rate" });
    expect(await cards()).toMatchObject([{ recovery: { status: "retry" } }]);
    expect(
      await db`select id from runs where home_id=${homeId} and task='resume'`,
    ).toHaveLength(0);
  });

  it("keeps a valid multi-response request together", async () => {
    const { homeId, hostId } = answer();
    await recordHostDecision(db, answer());
    await db`insert into pending_decisions(home_id,run_id,agent_session_id,interrupt_id,interrupt_name,reason,status,decided_by_host_id,note)
      select home_id,run_id,agent_session_id,'another',interrupt_name,reason,status,decided_by_host_id,note from pending_decisions where id=${decisionId}`;
    const run = await enqueueAgentTask(
      {
        task: "resume",
        homeId,
        sessionId,
        responses: ["interrupt-1", "another"].map((interruptId) => ({
          interruptId,
          response: { hostId, approved: true, note: "Welcome" },
        })),
      },
      {
        db,
        locale: "en",
        appUrl: "http://localhost:3008",
        clock: new SystemClock(),
        scheduler: new NoopScheduler(),
      },
    );
    expect(run.status).toBe("queued");
    expect((await cards()).map((c) => c.recovery.status)).toEqual([
      "review",
      "review",
    ]);
    await expect(submit("es")).rejects.toThrow("review");
    expect(
      await db`select id from runs where home_id=${homeId} and task='resume'`,
    ).toMatchObject([{ id: run.runId }]);
  });

  it("refuses a retained key attached to the wrong session", async () => {
    await recordHostDecision(db, answer());
    const { runId } = await submit("en");
    await db`update runs set session_id='different' where id=${runId}`;
    await expect(submit("en")).rejects.toThrow();
    expect(await cards()).toMatchObject([{ recovery: { status: "review" } }]);
  });

  it("denies a worker whose lease expires while waiting on a locked decision", async () => {
    const { homeId, hostId } = answer();
    await recordHostDecision(db, answer());
    const { runId } = await submit();
    const claimToken = randomUUID();
    const task = {
      task: "resume" as const,
      homeId,
      sessionId,
      responses: [
        {
          interruptId: "interrupt-1",
          response: { hostId, approved: true, note: "Welcome" },
        },
      ],
    };
    await db`update runs set status='running',queue_claim_token=${claimToken},
      deadline_at=clock_timestamp()+interval '1 second' where id=${runId}`;
    let outcome: Promise<unknown> | undefined;
    await db.begin(async (tx) => {
      await tx`select id from pending_decisions where id=${decisionId} for update`;
      outcome = transitionResume(
        db,
        task,
        { id: runId, claimToken },
        "claim",
      ).catch((error) => error);
      const end = Date.now() + 1500;
      while (true) {
        const [blocked] =
          await tx`select exists(select 1 from pg_locks waiter join pg_locks owner using(transactionid) where owner.pid=pg_backend_pid() and owner.granted and not waiter.granted) as waiting`;
        if (blocked?.waiting) break;
        if (Date.now() > end)
          throw new Error("Worker did not wait for the locked decision");
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      await tx`select pg_sleep(greatest(0,extract(epoch from deadline_at-clock_timestamp()))+0.02) from runs where id=${runId}`;
    });
    expect(await outcome).toBeInstanceOf(Error);
    expect(
      await db`select applied_run_id from pending_decisions where id=${decisionId}`,
    ).toMatchObject([{ applied_run_id: null }]);
  });

  it("records the approval and returns the session to resume", async () => {
    const recorded = await recordHostDecision(db, {
      decisionId,
      homeId: household.homeId,
      hostId: household.hostIds[0]!,
      approved: true,
      note: "Welcome",
    });
    expect(recorded).toEqual({
      agentSessionId: sessionId,
      interruptId: "interrupt-1",
    });
    const [row] = await db<
      { status: string; decided_by_host_id: string; note: string }[]
    >`select status, decided_by_host_id, note from public.pending_decisions where id = ${decisionId}`;
    expect(row).toEqual({
      status: "approved",
      decided_by_host_id: household.hostIds[0],
      note: "Welcome",
    });
  });

  it("lets the same host retry an unapplied decision but not another host or home", async () => {
    const input = {
      decisionId,
      homeId: household.homeId,
      hostId: household.hostIds[0]!,
      approved: false,
    };
    expect(await recordHostDecision(db, input)).not.toBeNull();
    expect(await recordHostDecision(db, input)).not.toBeNull();
    expect(
      await recordHostDecision(db, { ...input, hostId: household.hostIds[1]! }),
    ).toBeNull();
    expect(
      await recordHostDecision(db, { ...input, approved: true }),
    ).toBeNull();
    expect(
      await recordHostDecision(db, { ...input, homeId: randomUUID() }),
    ).toBeNull();
  });
});
