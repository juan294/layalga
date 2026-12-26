import { randomUUID } from "node:crypto";

import {
  Model,
  type BaseModelConfig,
  type Message,
  type ModelStreamEvent,
  type StreamOptions,
} from "@strands-agents/sdk";
import postgres from "postgres";
import { afterAll, describe, expect, it } from "vitest";

import { FakeClock, SystemClock } from "@/core/clock";

import { checkDatabaseHealth, healthStatus } from "@/app/api/health/health";
import { closeDatabase } from "@/core/db/client";
import { localWebDatabase } from "@/test-support/local-supabase";
import { dispatchDueJobs } from "@/core/reconfirmation/jobs";
import { acceptAgentRunExecution } from "./runtime/async-execution";
import { NoopScheduler } from "./deps";
import {
  drainAgentQueue,
  enqueueAgentTask,
  executeQueuedAgentRun,
} from "./queue";
import { retryHostCaptureRun, runAgentTask } from "./run-task";
import { scriptedModelForTask } from "./scripted-model-selection";
import { withdrawInvitation } from "@/core/booking/cancellation";
import { ScriptedModel } from "./scripted-model";
import type { AgentTask } from "./task";

const databaseUrl =
  process.env.DATABASE_URL ??
  "postgresql://postgres:postgres@127.0.0.1:54622/postgres";
const sql = postgres(databaseUrl, { prepare: false });

/**
 * Wraps a `ScriptedModel`, holding its first `stream()` call open until an
 * external gate resolves. Lets a test start a synchronous `runAgentTask`
 * call, observe the run mid-flight (row already inserted, model not yet
 * "responded"), run something concurrently against it, and only then let
 * the run finish -- the shape of the production race (`runAgentTask` vs.
 * the queue drain) without depending on real wall-clock timing.
 */
class GatedModel extends Model<BaseModelConfig> {
  constructor(
    private readonly inner: ScriptedModel,
    private readonly gate: Promise<void>,
    private readonly onStream: () => void = () => {},
  ) {
    super();
  }

  updateConfig(config: Partial<BaseModelConfig>): void {
    this.inner.updateConfig(config);
  }

  getConfig(): BaseModelConfig {
    return this.inner.getConfig();
  }

  async *stream(
    messages: Message[],
    options?: StreamOptions,
  ): AsyncIterable<ModelStreamEvent> {
    this.onStream();
    await this.gate;
    yield* this.inner.stream(messages, options);
  }
}

/** Polls until a run row for this home reaches `status`, or times out. */
async function waitForRunStatus(
  homeId: string,
  status: string,
  timeoutMs = 2_000,
): Promise<string> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    const [run] = await sql<{ id: string }[]>`
      select id from public.runs where home_id = ${homeId} and status = ${status}
    `;
    if (run) return run.id;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`No run reached status "${status}" for home ${homeId}`);
}

describe("durable agent queue", () => {
  afterAll(() => sql.end());
  afterAll(() => closeDatabase());

  it("replays only an unchanged capture UUID and shares the legacy capture budget", async () => {
    const fixture = await seedHost();
    const runtime = deps(new ScriptedModel([]));
    const legacy = hostTask(fixture, "Same invitation");
    const task = {
      ...legacy,
      task: "host_capture_v2" as const,
      captureId: randomUUID(),
      partyChoice: { kind: "new" as const },
    };
    try {
      const first = await enqueueAgentTask(task, runtime);
      expect((await enqueueAgentTask(task, runtime)).runId).toBe(first.runId);
      await expect(
        enqueueAgentTask({ ...task, rawMessage: "Changed" }, runtime),
      ).rejects.toMatchObject({ reason: "changed" });
      const second = await enqueueAgentTask(
        { ...task, captureId: randomUUID() },
        runtime,
      );
      expect(second.runId).not.toBe(first.runId);
      await sql`update public.runs set payload = '{}'::jsonb where id = ${first.runId}`;
      await expect(enqueueAgentTask(task, runtime)).rejects.toMatchObject({
        reason: "scrubbed",
      });
      for (let index = 0; index < 3; index++)
        await enqueueAgentTask(
          { ...legacy, rawMessage: `Legacy ${index}` },
          runtime,
        );
      await expect(
        enqueueAgentTask({ ...task, captureId: randomUUID() }, runtime),
      ).rejects.toThrow("request limit");
    } finally {
      await cleanup(fixture.homeId);
    }
  });

  it.each([
    ["immediate", "immediate"],
    ["immediate", "queued"],
    ["queued", "immediate"],
    ["queued", "queued"],
  ])(
    "defers a %s session owner against a distinct %s request",
    async (firstPath, secondPath) => {
      const fixture = await seedHost();
      const [otherHost] = await sql<{ id: string }[]>`
      insert into public.hosts (home_id, display_name, locale)
      values (${fixture.homeId}, 'Other host', 'en') returning id
    `;
      const other = { homeId: fixture.homeId, hostId: otherHost!.id };
      const gate = Promise.withResolvers<void>();
      const entered = Promise.withResolvers<void>();
      const model = new GatedModel(
        new ScriptedModel([{ text: "First finished." }]),
        gate.promise,
        entered.resolve,
      );
      let firstExecution: Promise<unknown> | undefined;
      try {
        const firstTask = hostTask(fixture, "First invitation.");
        firstExecution =
          firstPath === "immediate"
            ? runAgentTask(firstTask, deps(model))
            : executeQueuedAgentRun(
                (await enqueueAgentTask(firstTask, deps(model))).runId,
                deps(model),
              );
        await entered.promise;
        const secondTask = hostTask(fixture, "Second distinct invitation.");
        const secondDeps = deps(
          new ScriptedModel([{ text: "Second finished." }]),
        );
        const deferred =
          secondPath === "immediate"
            ? await runAgentTask(secondTask, secondDeps)
            : await executeQueuedAgentRun(
                (await enqueueAgentTask(secondTask, secondDeps)).runId,
                secondDeps,
              );

        // The first SDK session has already loaded its messages and is still
        // inside stream(). A completed second run here overwrites that session.
        expect(deferred.status).toBe("queued");
        const [waiting] = await sql<
          { status: string; execution_attempt_count: number }[]
        >`
        select status, execution_attempt_count from public.runs where id = ${deferred.runId}
      `;
        expect(waiting).toEqual({
          status: "queued",
          execution_attempt_count: 0,
        });
        const replay = await enqueueAgentTask(secondTask, secondDeps);
        expect(replay.runId).toBe(deferred.runId);

        // Another session must finish while the first session is still gated.
        await expect(
          runAgentTask(
            hostTask(other, "Unrelated invitation."),
            deps(new ScriptedModel([{ text: "Unrelated finished." }])),
          ),
        ).resolves.toMatchObject({ status: "completed" });
        gate.resolve();
        await firstExecution;
        await expect(
          executeQueuedAgentRun(deferred.runId, secondDeps),
        ).resolves.toMatchObject({
          runId: deferred.runId,
          status: "completed",
        });
      } finally {
        gate.resolve();
        await firstExecution;
        await cleanup(fixture.homeId);
      }
    },
  );

  it("is never visible to the drain after runAgentTask starts it (sync-claim race)", async () => {
    const fixture = await seedHost();
    const clock = new FakeClock(new Date("2026-09-01T10:00:00Z"));
    try {
      const completed = await runAgentTask(
        hostTask(fixture, "Invite the Vega family."),
        deps(new ScriptedModel([{ text: "Invitation recorded." }]), clock),
      );
      expect(completed.status).toBe("completed");

      const drained = await drainAgentQueue(sql, clock, (runId) =>
        executeQueuedAgentRun(
          runId,
          deps(new ScriptedModel([{ text: "Must not run." }]), clock),
        ),
      );

      expect(drained.claimedRunIds).not.toContain(completed.runId);
      const [row] = await sql<{ status: string }[]>`
        select status from public.runs where id = ${completed.runId}
      `;
      expect(row?.status).toBe("completed");
    } finally {
      await cleanup(fixture.homeId);
    }
  });

  it("runs a synchronous call to completion, undisturbed, while the drain finds nothing to claim (sync-claim race)", async () => {
    const fixture = await seedHost();
    const clock = new FakeClock(new Date("2026-09-01T10:00:00Z"));
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const gatedModel = new GatedModel(
      new ScriptedModel([{ text: "Invitation recorded." }]),
      gate,
    );

    try {
      const runPromise = runAgentTask(
        hostTask(fixture, "Invite the Vega family, slowly."),
        deps(gatedModel, clock),
      );

      // Wait for the row to land -- it must already be `running` (never
      // observably `queued`), which is the fix itself: before it, this
      // synchronous call still inserted `queued` first, so a drain landing
      // in this exact window would have claimed it.
      const runId = await waitForRunStatus(fixture.homeId, "running");

      const drained = await drainAgentQueue(
        sql,
        new SystemClock(),
        (candidateId) =>
          executeQueuedAgentRun(
            candidateId,
            deps(new ScriptedModel([{ text: "Must not run." }]), clock),
          ),
      );
      expect(drained.claimedRunIds).toEqual([]);

      // The model is still gated: the run has not finished yet, and the
      // drain must not have touched or failed it.
      const [midFlight] = await sql<{ status: string }[]>`
        select status from public.runs where id = ${runId}
      `;
      expect(midFlight?.status).toBe("running");

      release();
      const result = await runPromise;

      // The bug produced "Agent run is no longer active" here, because the
      // drain had already claimed and dispatched the row out from under
      // this synchronous call's own final write.
      expect(result).toMatchObject({ runId, status: "completed" });
      const [finished] = await sql<{ status: string }[]>`
        select status from public.runs where id = ${runId}
      `;
      expect(finished?.status).toBe("completed");
    } finally {
      await cleanup(fixture.homeId);
    }
  });

  it("keeps a queued run leased while the injected clock advances", async () => {
    const fixture = await seedHost();
    const clock = new FakeClock(new Date("2026-09-07T08:00:00Z"));
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const model = new GatedModel(
      new ScriptedModel([{ text: "Invitation recorded." }]),
      gate,
    );

    try {
      const queued = await enqueueAgentTask(
        hostTask(fixture, "Invite the lease family."),
        deps(model, clock),
      );
      const execution = executeQueuedAgentRun(queued.runId, deps(model, clock));
      await waitForRunStatus(fixture.homeId, "running");

      clock.advance(10 * 60 * 1_000);
      await enqueueAgentTask(
        hostTask(fixture, "Invite another family."),
        deps(new ScriptedModel([]), clock),
      );
      const drained = await drainAgentQueue(sql, new SystemClock(), (runId) =>
        Promise.resolve({ status: "accepted", runId }),
      );

      expect(drained.claimedRunIds).not.toContain(queued.runId);
      const [leased] = await sql<
        { status: string; lease_is_current: boolean }[]
      >`
        select status,
          queue_claimed_at > now() - interval '10 seconds'
            and deadline_at > now() + interval '3 minutes'
            as lease_is_current
        from public.runs where id = ${queued.runId}
      `;
      expect(leased).toEqual({ status: "running", lease_is_current: true });

      release();
      await expect(execution).resolves.toMatchObject({
        runId: queued.runId,
        status: "completed",
      });
    } finally {
      release();
      await cleanup(fixture.homeId);
    }
  });

  it("finds nothing to claim for a runAgentTask run under sustained concurrent draining (sync-claim race)", async () => {
    const fixture = await seedHost();
    const clock = new FakeClock(new Date("2026-09-01T10:00:00Z"));
    try {
      // Drains back-to-back, as fast as it can, for this call's entire
      // lifetime -- defense in depth alongside the gated-model race above:
      // the run must never be a legitimate drain target at any point this
      // tight loop can observe, not just while genuinely long-running.
      let racing = true;
      let everClaimed = false;
      const racer = (async () => {
        while (racing) {
          const drained = await drainAgentQueue(sql, clock, (runId) =>
            executeQueuedAgentRun(
              runId,
              deps(new ScriptedModel([{ text: "Must not run." }]), clock),
            ),
          );
          if (drained.claimedRunIds.length > 0) everClaimed = true;
        }
      })();

      const result = await runAgentTask(
        hostTask(fixture, "Invite the Vega family."),
        deps(new ScriptedModel([{ text: "Invitation recorded." }]), clock),
      );
      racing = false;
      await racer;

      expect(everClaimed).toBe(false);
      expect(result.status).toBe("completed");
    } finally {
      await cleanup(fixture.homeId);
    }
  });

  it("persists a validated task and returns its run before model execution", async () => {
    const fixture = await seedHost();
    const model = new ScriptedModel([{ text: "Invitation recorded." }]);
    try {
      const queued = await enqueueAgentTask(
        hostTask(fixture, "Invite the Vega family."),
        deps(model),
      );

      expect(queued).toMatchObject({
        status: "queued",
        pendingDecisionIds: [],
        summary: "Your request is queued.",
      });
      const [stored] = await sql<
        {
          status: string;
          execution_attempt_count: number;
          payload: AgentTask;
        }[]
      >`
        select status, execution_attempt_count, payload
        from public.runs where id = ${queued.runId}
      `;
      expect(stored).toMatchObject({
        status: "queued",
        execution_attempt_count: 0,
        payload: expect.objectContaining({
          task: "host_capture",
          homeId: fixture.homeId,
          hostId: fixture.hostId,
        }),
      });

      const completed = await executeQueuedAgentRun(queued.runId, deps(model));
      expect(completed).toMatchObject({
        runId: queued.runId,
        status: "completed",
      });
    } finally {
      await cleanup(fixture.homeId);
    }
  });

  it("rechecks tenant authority before executing persisted input", async () => {
    const fixture = await seedHost();
    try {
      const queued = await enqueueAgentTask(
        hostTask(fixture, "Invite a family."),
        deps(new ScriptedModel([{ text: "Must not run." }])),
      );
      await sql`delete from public.hosts where id = ${fixture.hostId}`;

      await expect(
        executeQueuedAgentRun(
          queued.runId,
          deps(new ScriptedModel([{ text: "Must not run." }])),
        ),
      ).rejects.toThrow("Host does not belong");
      const [failed] = await sql<
        { status: string; result: { code: string; summary: string } }[]
      >`
        select status, result from public.runs where id = ${queued.runId}
      `;
      expect(failed).toEqual({
        status: "failed",
        result: {
          code: "agent_execution_failed",
          summary: "The agent could not complete this request.",
          executedOn: "local",
        },
      });
    } finally {
      await cleanup(fixture.homeId);
    }
  });

  it.each(["throws", "accepts"] as const)(
    "rotates past unclaimed runs when the executor %s and delivers each reminder once",
    async (behavior) => {
      const f = await seedHost();
      const clock = new FakeClock(new Date("2099-09-15T07:00:00Z"));
      try {
        const ids = await queuedReminders(f, clock);
        const failures: string[] = [];
        const passes: number[][] = [];
        for (let n = 0; n < 4; n++) {
          const picks: number[] = [];
          const result = await drainAgentQueue(
            sql,
            clock,
            async (runId, task) => {
              picks.push(ids.indexOf(runId) + 1);
              if (behavior === "throws") throw new Error("transport lost");
              return acceptAgentRunExecution(
                { operation: "execute_run", runId, task },
                {
                  addAsyncTask: () => 1,
                  completeAsyncTask: () => {},
                  track: () => {},
                  reportFailure: (id) => {
                    failures.push(id);
                  },
                  execute: async () => {
                    throw new Error("no worker");
                  },
                },
              );
            },
          );
          expect(result.dispatched).toBe(
            behavior === "accepts" ? picks.length : 0,
          );
          expect(result.failed).toBe(behavior === "throws" ? picks.length : 0);
          expect(result.claimedRunIds).toHaveLength(picks.length);
          passes.push(picks.sort());
          clock.advance(60_000);
        }
        expect(passes).toEqual([[1, 2], [3], [], []]);
        expect(failures).toHaveLength(behavior === "accepts" ? 3 : 0);
        const rows =
          await sql`select status,execution_attempt_count as attempts from runs where home_id=${f.homeId}`;
        expect(rows).toEqual(Array(3).fill({ status: "queued", attempts: 0 }));
        const ops = await checkDatabaseHealth();
        expect(ops.oldestUnclaimedWorkSeconds).toBeGreaterThanOrEqual(660);
        expect(healthStatus({ ready: true, issues: [] }, ops)).toBe("degraded");
        // Age only the handoff. A recovered worker must use the original links.
        await sql`update runs set last_dispatched_at=now()-interval '1 minute' where home_id=${f.homeId}`;
        for (let n = 0; n < 2; n++) {
          const result = await drainAgentQueue(sql, clock, (id, task) => {
            const runtime = deps(new ScriptedModel([]), clock);
            return executeQueuedAgentRun(id, {
              ...runtime,
              model: scriptedModelForTask(task, runtime),
            });
          });
          expect(result.failed).toBe(0);
          expect(result.completed).toBe(n === 0 ? 2 : 1);
        }
        const delivered =
          await sql`select r.id as run_id, count(n.id)::int as notifications
        from scheduled_jobs j join runs r on r.payload->>'jobId'=j.id::text and r.home_id=j.home_id
        left join notifications n on n.scheduled_job_id=j.id and n.kind='reconfirm_chase'
        where j.home_id=${f.homeId} and j.status='done' and r.status='completed' and r.execution_attempt_count=1 and j.run_id is null group by r.id`;
        expect(delivered).toHaveLength(3);
        expect(delivered).toEqual(
          expect.arrayContaining(
            ids.map((run_id) => ({ run_id, notifications: 1 })),
          ),
        );
      } finally {
        await cleanup(f.homeId);
      }
    },
  );

  it("uses database time, keeps the oldest session member first and rotates waiting sessions at the next minute", async () => {
    const f = await seedHost();
    const clock = new FakeClock(new Date("2001-01-01"));
    try {
      const ids = await queuedSessions(f, 5);
      await sql`update runs set session_id='same' where id in (${ids[0]},${ids[1]})`;
      await sql`update runs set queue_available_at=now()+interval '1 hour' where id=${ids[4]}`;
      const pick = async (concurrency = 2) => {
        const ids: string[] = [];
        await drainAgentQueue(
          sql,
          clock,
          async (id) => {
            ids.push(id);
            throw new Error("transport");
          },
          { concurrency },
        );
        return ids;
      };
      expect(await pick()).toEqual([ids[0], ids[2]]);
      clock.set(new Date("2099-01-01"));
      await sql`update runs set last_dispatched_at=now()-interval '1 minute' where home_id=${f.homeId} and last_dispatched_at is not null`;
      expect(await pick()).toEqual([ids[3], ids[0]]);
      expect(await pick(0)).toEqual([ids[2]]);
      expect(await pick()).toEqual([]);
      expect(
        await sql`select id from runs where home_id=${f.homeId} and last_dispatched_at is null order by started_at`,
      ).toEqual([{ id: ids[1] }, { id: ids[4] }]);
    } finally {
      await cleanup(f.homeId);
    }
  });

  it("selects different heads on concurrent connections and skips a locked head without overtaking it", async () => {
    const f = await seedHost();
    const app = localWebDatabase();
    try {
      const ids = await queuedSessions(f, 7);
      await sql`update runs set session_id='same' where id in (${ids[0]},${ids[1]})`;
      const seen: string[] = [];
      const execute = async (id: string) => {
        seen.push(id);
        return { status: "accepted" as const, runId: id };
      };
      await sql.begin(async (tx) => {
        await tx`select id from runs where id=${ids[0]} for update`;
        await Promise.all([
          drainAgentQueue(app.db, new SystemClock(), execute),
          drainAgentQueue(sql, new SystemClock(), execute),
        ]);
        expect(seen.sort()).toEqual(ids.slice(2, 6).sort());
      });
      const result = await drainAgentQueue(sql, new SystemClock(), execute, {
        concurrency: 20,
      });
      expect(result.claimedRunIds).toEqual([ids[0], ids[6]]);
      expect(new Set(seen).size).toBe(6);
    } finally {
      await app.sql.end();
      await cleanup(f.homeId);
    }
  });

  it("keeps a legacy stale lease ahead of its sibling, skips a final attempt and invalidates only malformed input", async () => {
    const f = await seedHost();
    try {
      const ids = await queuedSessions(f, 5);
      await sql`update runs set session_id='same' where id in (${ids[0]},${ids[1]})`;
      await sql`update runs set status='running', queue_available_at=null,queue_claimed_at=now()-interval '7 minutes',queue_claim_token=gen_random_uuid(),execution_attempt_count=1 where id=${ids[1]}`;
      await sql`update runs set execution_attempt_count=3 where id=${ids[2]}`;
      await sql`update runs set payload='{}' where id=${ids[3]}`;
      const result = await drainAgentQueue(
        sql,
        new SystemClock(),
        async (id) => ({ status: "accepted", runId: id }),
        { concurrency: 4 },
      );
      expect(result.claimedRunIds.sort()).toEqual([ids[1], ids[4]].sort());
      expect(result.failed).toBe(1);
      expect(
        await sql`select id,result->>'code' as code from runs where home_id=${f.homeId} and status='failed'`,
      ).toEqual([{ id: ids[3], code: "invalid_persisted_task" }]);
    } finally {
      await cleanup(f.homeId);
    }
  });

  it("keeps the selection limit between one and four", async () => {
    const f = await seedHost();
    try {
      const ids = await queuedSessions(f, 7);
      const pick = (concurrency: number) =>
        drainAgentQueue(
          sql,
          new SystemClock(),
          async (runId) => ({ status: "accepted", runId }),
          { concurrency },
        );
      expect((await pick(0)).claimedRunIds).toEqual(ids.slice(0, 1));
      expect((await pick(10)).claimedRunIds).toEqual(ids.slice(1, 5));
      expect((await pick(2)).claimedRunIds).toEqual(ids.slice(5));
    } finally {
      await cleanup(f.homeId);
    }
  });

  it.each([
    "capture retry",
    "ordinary restart",
    "payload correction",
    "new dispatch",
  ] as const)("discards a late invalidation after a %s", async (recovery) => {
    const f = await seedHost();
    const paused = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    // Delay only the actual invalidation query. Other connections can now repair or restart the row.
    const delayed = new Proxy(sql, {
      apply(target, self, args) {
        const query = Reflect.apply(target, self, args);
        if (
          Array.isArray(args[0]) &&
          args[0].join(" ").includes("Invalid persisted agent task")
        ) {
          paused.resolve();
          return resume.promise.then(() => query);
        }
        return query;
      },
    });
    const runtime = deps(new ScriptedModel([]));
    const task = hostTask(f, "Dinner for the whole family");
    const host = { id: f.hostId, homeId: f.homeId };
    const accept = async (runId: string) => ({
      status: "accepted" as const,
      runId,
    });
    let draining: ReturnType<typeof drainAgentQueue> | undefined;
    try {
      const { runId } = await enqueueAgentTask(task, runtime);
      await sql`update runs set payload='{}' where id=${runId}`;
      draining = drainAgentQueue(delayed, runtime.clock, accept);
      await Promise.race([
        paused.promise,
        draining.then(() => {
          throw new Error("Missing invalidation");
        }),
      ]);
      const restarting =
        recovery === "capture retry" || recovery === "ordinary restart";
      if (recovery === "new dispatch") {
        await sql`update runs set last_dispatched_at=now()-interval '1 minute' where id=${runId}`;
      } else {
        if (restarting) {
          await sql`update runs set status='failed',finished_at=now() where id=${runId}`;
          expect(await retryHostCaptureRun(sql, host, runId)).toBeNull();
        }
        await sql`update runs set payload=${JSON.stringify(task)}::text::jsonb where id=${runId}`;
        if (recovery === "ordinary restart")
          expect((await enqueueAgentTask(task, runtime)).runId).toBe(runId);
        if (recovery === "capture retry")
          expect(await retryHostCaptureRun(sql, host, runId)).toEqual(task);
        if (restarting) {
          const fresh = await drainAgentQueue(sql, runtime.clock, accept);
          expect(fresh.claimedRunIds).toEqual([runId]);
        }
      }
      resume.resolve();
      expect((await draining).failed).toBe(0);
      expect(
        await sql`select status,request_attempt_count,execution_attempt_count from runs where id=${runId}`,
      ).toEqual([
        {
          status: "queued",
          request_attempt_count: restarting ? 2 : 1,
          execution_attempt_count: 0,
        },
      ]);
    } finally {
      resume.resolve();
      await draining;
      await cleanup(f.homeId);
    }
  });

  it("allows direct work alongside a waiting sibling, then drains the original request", async () => {
    const f = await seedHost();
    const runtime = deps(
      new ScriptedModel([{ text: "Direct." }, { text: "Earlier." }]),
    );
    try {
      const first = await enqueueAgentTask(hostTask(f, "First"), runtime);
      const direct = await runAgentTask(hostTask(f, "Second"), runtime);
      expect(direct).toMatchObject({
        status: "completed",
        sessionId: first.sessionId,
      });
      const result = await drainAgentQueue(sql, runtime.clock, (id) =>
        executeQueuedAgentRun(id, runtime),
      );
      expect(result).toMatchObject({
        claimedRunIds: [first.runId],
        completed: 1,
      });
    } finally {
      await cleanup(f.homeId);
    }
  });

  it("honors a guest cancellation between dispatch and claim", async () => {
    const f = await seedHost();
    const clock = new FakeClock(new Date("2099-09-15T07:00:00Z"));
    try {
      const [runId] = await queuedReminders(f, clock);
      const picked = await drainAgentQueue(
        sql,
        clock,
        async (id) => ({ status: "accepted", runId: id }),
        { concurrency: 1 },
      );
      expect(picked.claimedRunIds).toEqual([runId]);
      const [visit] =
        await sql`select v.id,v.invitation_id,v.party_id,lower(v.stay)::text as arrival,upper(v.stay)::text as departure
        from visits v join scheduled_jobs j on j.visit_id=v.id where j.run_id=${runId!}`;
      await withdrawInvitation(sql, {
        homeId: f.homeId,
        invitationId: visit!.invitation_id,
        actor: { kind: "guest", partyId: visit!.party_id },
        expectedVisitId: visit!.id,
        expectedStay: [visit!.arrival, visit!.departure],
      });
      await expect(
        executeQueuedAgentRun(runId!, deps(new ScriptedModel([]), clock)),
      ).rejects.toThrow("terminal failed");
      expect(
        await sql`select execution_attempt_count from runs where id=${runId!}`,
      ).toEqual([{ execution_attempt_count: 0 }]);
      expect(
        await sql`select status from scheduled_jobs where visit_id=${visit!.id} and kind='reconfirm_chase'`,
      ).toEqual([{ status: "cancelled" }]);
      expect(
        await sql`select id from notifications where visit_id=${visit!.id}`,
      ).toEqual([]);
    } finally {
      await cleanup(f.homeId);
    }
  });

  it("claims queued and expired work once with bounded concurrency", async () => {
    const fixture = await seedHost();
    const clock = new FakeClock(new Date());
    try {
      const first = await enqueueAgentTask(
        hostTask(fixture, "Invite family one."),
        deps(new ScriptedModel([]), clock),
      );
      const second = await enqueueAgentTask(
        hostTask(fixture, "Invite family two."),
        deps(new ScriptedModel([]), clock),
      );
      await sql`
        update public.runs
        set status = 'running', queue_claimed_at = ${new Date(
          clock.now().getTime() - 11 * 60 * 1_000,
        ).toISOString()}, queue_claim_token = ${randomUUID()}
        where id = ${first.runId}
      `;
      clock.advance(1_000);

      const drained = await drainAgentQueue(
        sql,
        clock,
        (runId, task) =>
          executeQueuedAgentRun(
            runId,
            deps(
              new ScriptedModel([{ text: `Completed ${task.task}.` }]),
              clock,
            ),
          ),
        { concurrency: 2 },
      );

      expect(drained.claimedRunIds).toEqual([first.runId]);
      expect(drained.completed).toBe(1);
      const nextDrain = await drainAgentQueue(sql, clock, (runId) =>
        executeQueuedAgentRun(
          runId,
          deps(new ScriptedModel([{ text: "Recovered." }]), clock),
        ),
      );
      expect(nextDrain.claimedRunIds).toEqual([second.runId]);
      expect(nextDrain.completed).toBe(1);
      expect(drained.failed).toBe(0);
      const rows = await sql<{ id: string; status: string }[]>`
        select id, status from public.runs
        where id in (${first.runId}, ${second.runId})
        order by id
      `;
      expect(rows.every(({ status }) => status === "completed")).toBe(true);
    } finally {
      await cleanup(fixture.homeId);
    }
  });

  it("does not let a worker that lost its lease overwrite session state", async () => {
    const fixture = await seedHost();
    const clock = new FakeClock(new Date("2026-09-01T10:00:00Z"));
    const gate = Promise.withResolvers<void>();
    const entered = Promise.withResolvers<void>();
    const model = new GatedModel(
      new ScriptedModel([{ text: "Late answer." }]),
      gate.promise,
      entered.resolve,
    );
    try {
      const slow = runAgentTask(
        hostTask(fixture, "Invite a slow family."),
        deps(model, clock),
      );
      const slowOutcome = slow.then(
        () => "completed",
        (error: Error) => error.message,
      );
      await entered.promise;
      const before = await sql`
        select key, data from public.agent_sessions
        where session_id = ${`capture_${fixture.hostId}`} order by key
      `;
      expect(before.length).toBeGreaterThan(0);

      // Recovery gave the lease to a replacement worker while this one waited.
      await sql`
        update public.runs set queue_claim_token = ${randomUUID()}
        where home_id = ${fixture.homeId}
      `;
      gate.resolve();

      expect(await slowOutcome).toMatch(/Failed to write .* to storage/);
      const after = await sql`
        select key, data from public.agent_sessions
        where session_id = ${`capture_${fixture.hostId}`} order by key
      `;
      expect(after).toEqual(before);
    } finally {
      gate.resolve();
      await cleanup(fixture.homeId);
    }
  });

  it("does not reclaim a live rollout lease before its deadline", async () => {
    const fixture = await seedHost();
    const clock = new FakeClock(new Date("2026-09-01T10:00:00Z"));
    try {
      const queued = await enqueueAgentTask(
        hostTask(fixture, "Invite the rollout family."),
        deps(new ScriptedModel([]), clock),
      );
      await sql`
        update public.runs
        set status = 'running', queue_claimed_at = now(),
          queue_claim_token = ${randomUUID()}, execution_attempt_count = 1,
          heartbeat_at = now(), deadline_at = now() + interval '4 minutes'
        where id = ${queued.runId}
      `;

      const drained = await drainAgentQueue(sql, clock, (runId) =>
        executeQueuedAgentRun(
          runId,
          deps(new ScriptedModel([{ text: "Too early." }]), clock),
        ),
      );
      expect(drained.claimedRunIds).toEqual([]);
      const [run] = await sql<
        { status: string; execution_attempt_count: number }[]
      >`
        select status, execution_attempt_count
        from public.runs where id = ${queued.runId}
      `;
      expect(run).toEqual({ status: "running", execution_attempt_count: 1 });
    } finally {
      await cleanup(fixture.homeId);
    }
  });
});

function deps(
  model: Model<BaseModelConfig>,
  clock = new FakeClock(new Date("2026-09-01T10:00:00Z")),
) {
  return {
    db: sql,
    clock,
    scheduler: new NoopScheduler(),
    appUrl: "http://localhost:3008",
    locale: "en" as const,
    model,
  };
}

function hostTask(
  fixture: Awaited<ReturnType<typeof seedHost>>,
  rawMessage: string,
) {
  return {
    task: "host_capture" as const,
    homeId: fixture.homeId,
    hostId: fixture.hostId,
    rawMessage,
    locale: "en" as const,
  };
}

async function queuedSessions(
  f: Awaited<ReturnType<typeof seedHost>>,
  count: number,
) {
  const rows = await sql<{ id: string }[]>`
    with inserted as (
      insert into runs(home_id,session_id,task,status,payload,started_at,queue_available_at)
      select ${f.homeId},'waiting-'||i,'host_capture','queued',${JSON.stringify(hostTask(f, "An invitation"))}::text::jsonb,
        now()-interval '1 hour'+i*interval '1 second',now()-interval '11 minutes' from generate_series(1,${count}::int) i
      returning id,started_at
    ) select id from inserted order by started_at`;
  return rows.map((r) => r.id);
}

async function queuedReminders(
  f: Awaited<ReturnType<typeof seedHost>>,
  clock: FakeClock,
) {
  for (let n = 0; n < 3; n++) {
    await sql`with party as (
      insert into parties(home_id,family_name,locale) values(${f.homeId},'Family','en') returning id
    ), invitation as (
      insert into invitations(home_id,host_id,party_id,raw_message)
      select ${f.homeId},${f.hostId},id,'Family' from party returning id,party_id
    ), visit as (
      insert into visits(home_id,party_id,invitation_id,stay,adults,status,confirmed_at)
      select ${f.homeId},party_id,id,daterange('2099-09-18'::date+${n}::int,'2099-09-19'::date+${n}::int,'[)'),2,'confirmed','2099-09-07' from invitation returning id
    ) insert into scheduled_jobs(home_id,visit_id,kind,due_at,available_at)
      select ${f.homeId},id,'reconfirm_chase','2099-09-15T07:00Z','2099-09-15T07:00Z' from visit`;
  }
  const jobs = await dispatchDueJobs(
    sql,
    clock,
    {
      enqueue: (task) =>
        enqueueAgentTask(task, deps(new ScriptedModel([]), clock)),
    },
    f.homeId,
  );
  expect(jobs.map((j) => j.status)).toEqual(["queued", "queued", "queued"]);
  const ids = jobs.map((j) => j.runId!);
  await sql`update runs r set queue_available_at=now()-interval '660 seconds'+ (t.n-1)*interval '1 second'
    from unnest(${ids}::uuid[]) with ordinality t(id,n) where t.id=r.id`;
  return ids;
}

async function seedHost() {
  const [home] = await sql<{ id: string }[]>`
    insert into public.homes (name, timezone)
    values (${`Queue ${randomUUID()}`}, 'Europe/Madrid')
    returning id
  `;
  const [host] = await sql<{ id: string }[]>`
    insert into public.hosts (home_id, display_name, locale)
    values (${home!.id}, 'Host', 'en') returning id
  `;
  return { homeId: home!.id, hostId: host!.id };
}

async function cleanup(homeId: string) {
  await sql`delete from public.homes where id = ${homeId}`;
}
