import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";

import { Agent } from "@strands-agents/sdk";
import postgres from "postgres";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";

import { resumeIntentKey } from "@/core/decisions/resume";
import { agentTaskSchema } from "./task";
import { FakeClock } from "@/core/clock";
import { loadHostDecisions } from "@/core/decisions/host-decision";
import { reconcileStaleRuns } from "@/core/reconfirmation/jobs";

import * as agent from "./agent";
import { NoopScheduler } from "./deps";
import {
  enqueueAgentTask,
  executeQueuedAgentRun,
  runAgentTask,
} from "./run-task";
import { ScriptedModel } from "./scripted-model";
import { InterruptedModel } from "./test-support/interrupted-model";
import type { AgentTask } from "./task";

const url =
  process.env.DATABASE_URL ??
  "postgresql://postgres:postgres@127.0.0.1:54622/postgres";
const sql = postgres(url, { prepare: false });
const homeId = "10000000-0000-4000-8000-000000000001";
const invitationId = "10000000-0000-4000-8000-000000000402";
const declinedInvitationId = "10000000-0000-4000-8000-000000000403";
const hostId = "10000000-0000-4000-8000-000000000201";

describe("interrupt and resume", () => {
  beforeEach(async () => {
    await sql`delete from public.homes where id = ${homeId}`;
    await sql`delete from public.agent_sessions where session_id like 'inv_10000000%'`;
    await sql`insert into public.homes (id, name, timezone) values (${homeId}, 'Interrupt home', 'Europe/Madrid')`;
    await sql`
      insert into public.rooms (
        home_id, name, beds, guest_label, floor_label, sleeping_arrangement,
        maximum_capacity, inventory_state
      ) values (${homeId}, 'Room', 3, 'Room', 'Ground', 'Three beds', 3, 'available')
    `;
    await sql`insert into public.hosts (id, home_id, display_name, locale) values (${hostId}, ${homeId}, 'Nel', 'es')`;
    const partyId = "10000000-0000-4000-8000-000000000302";
    const declinedPartyId = "10000000-0000-4000-8000-000000000303";
    await sql`insert into public.parties (id, home_id, family_name, locale, link_token) values (${partyId}, ${homeId}, 'Parkers', 'en', 'interrupt-token')`;
    await sql`insert into public.parties (id, home_id, family_name, locale, link_token) values (${declinedPartyId}, ${homeId}, 'Declined', 'en', 'decline-token')`;
    await sql`insert into public.invitations (id, home_id, host_id, party_id, raw_message, structured) values (${invitationId}, ${homeId}, ${hostId}, ${partyId}, 'Wheelchair', ${sql.json({ specialRequests: ["wheelchair access"] })})`;
    await sql`insert into public.invitations (id, home_id, host_id, party_id, raw_message, structured) values (${declinedInvitationId}, ${homeId}, ${hostId}, ${declinedPartyId}, 'Special request', ${sql.json({ specialRequests: ["quiet room"] })})`;
  });
  afterAll(() => sql.end());
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("resumes an approved tool exactly once in a new process", async () => {
    const first = await runAgentTask(
      submit(),
      deps(
        new ScriptedModel([
          {
            toolUse: {
              name: "create_temporary_hold",
              input: holdInput(invitationId),
            },
          },
          { text: "unused before restart" },
        ]),
      ),
    );
    expect(first.status).toBe("interrupted");
    expect(first.summary).toBe(
      "Host review is required before this booking can continue.",
    );
    expect(first.summary).not.toContain("stayApprovalHash");
    const [interruptedRun] = await sql<{ result: { summary: string } }[]>`
      select result from public.runs where id = ${first.runId}
    `;
    expect(interruptedRun?.result.summary).toBe(first.summary);
    const [decision] = await sql<
      {
        id: string;
        interrupt_id: string;
        interrupt_name: string;
        reason: { decision: string } | string;
      }[]
    >`
      select id, interrupt_id, interrupt_name, reason from public.pending_decisions where run_id = ${first.runId}
    `;
    const reason =
      typeof decision?.reason === "string"
        ? JSON.parse(decision.reason)
        : decision?.reason;
    expect(reason?.decision).toBe("interrupt");
    expect(decision?.interrupt_name).toBe("host_decision");
    expect(
      await sql`select id from public.visits where home_id = ${homeId}`,
    ).toHaveLength(0);
    await recordDecision(decision!.id, "approved");
    const [recorded] = await sql<
      { status: string; applied_run_id: string | null }[]
    >`
      select status, applied_run_id
      from public.pending_decisions where id = ${decision!.id}
    `;
    expect(recorded).toEqual({ status: "approved", applied_run_id: null });
    await expect(
      runAgentTask(
        {
          task: "resume",
          homeId,
          sessionId: first.sessionId,
          responses: [
            {
              interruptId: decision!.interrupt_id,
              response: { approved: true, hostId, note: "wrong note" },
            },
          ],
        },
        deps(new ScriptedModel([])),
      ),
    ).rejects.toThrow("has not been recorded by this host");
    expect(
      await sql`
      select id from public.runs where home_id = ${homeId} and task = 'resume'
    `,
    ).toHaveLength(0);
    expect(await decisionHold(decision!.id)).toEqual({
      applied_run_id: null,
      application_error: null,
    });

    const stdout = execFileSync(
      process.execPath,
      [
        "--import",
        "tsx",
        "src/agent/test-support/resume-child.ts",
        first.sessionId,
        decision!.interrupt_id,
        JSON.stringify({ approved: true, hostId }),
        homeId,
      ],
      {
        cwd: process.cwd(),
        env: { ...process.env, DATABASE_URL: url },
        encoding: "utf8",
      },
    );
    const resumed = JSON.parse(stdout) as {
      runId: string;
      status: string;
      summary: string;
    };
    expect(resumed.status).toBe("completed");
    expect(resumed.summary).toContain("| Host review | Approved |");
    expect(resumed.summary).toContain(
      "| Special request | wheelchair access |",
    );
    expect(resumed.summary).toContain("| Visit | Held pending confirmation |");
    expect(resumed.summary).not.toContain("without host escalation");
    expect(resumed.summary).not.toContain("No special requests");
    const visits = await sql<
      { status: string; approval_stay_hash: string | null }[]
    >`
      select status, approval_stay_hash from public.visits where invitation_id = ${invitationId}
    `;
    expect(visits).toHaveLength(1);
    expect(visits[0]).toMatchObject({ status: "hold" });
    expect(visits[0]?.approval_stay_hash).toBeTruthy();
    const audits = await sql<{ payload: { name: string } }[]>`
      select payload from public.audit_events where run_id = ${resumed.runId}
        and kind = 'tool_call'
        and payload->>'name' = 'create_temporary_hold'
    `;
    expect(audits).toHaveLength(1);
    const applied = await sql<
      { payload: { pendingDecisionId: string; interruptId: string } }[]
    >`
      select payload from public.audit_events where kind = 'decision_applied'
        and payload->>'pendingDecisionId' = ${decision!.id}
    `;
    expect(applied).toHaveLength(1);
    expect(applied[0]?.payload.interruptId).toBe(decision!.interrupt_id);
    const [finalDecision] = await sql<
      { status: string; applied_run_id: string }[]
    >`
      select status, applied_run_id
      from public.pending_decisions where id = ${decision!.id}
    `;
    expect(finalDecision).toEqual({
      status: "approved",
      applied_run_id: resumed.runId,
    });

    const declinedModel = new ScriptedModel([
      {
        toolUse: {
          name: "create_temporary_hold",
          input: {
            ...holdInput(declinedInvitationId),
            stay: ["2026-09-22", "2026-09-24"],
            specialRequests: ["quiet room"],
          },
        },
      },
      { text: "Declined by host: not this weekend." },
    ]);
    const declinedFirst = await runAgentTask(
      submit(declinedInvitationId, ["2026-09-22", "2026-09-24"], "quiet room"),
      deps(declinedModel),
    );
    const [declinedDecision] = await sql<
      { id: string; interrupt_id: string }[]
    >`
      select id, interrupt_id from public.pending_decisions where run_id = ${declinedFirst.runId}
    `;
    await recordDecision(declinedDecision!.id, "declined", "not this weekend");
    const declined = await runAgentTask(
      {
        task: "resume",
        homeId,
        sessionId: declinedFirst.sessionId,
        responses: [
          {
            interruptId: declinedDecision!.interrupt_id,
            response: {
              approved: false,
              hostId,
              note: "not this weekend",
            },
          },
        ],
      },
      deps(declinedModel),
    );
    expect(declined.status).toBe("completed");
    expect(declined.summary).toContain("| Host review | Declined |");
    expect(declined.summary).toContain("| Host note | not this weekend |");
    expect(
      await sql`select id from public.visits where invitation_id = ${declinedInvitationId}`,
    ).toHaveLength(0);
  }, 30_000);

  it("rejects a wrong note in an already queued response before invoking", async () => {
    const { resume, decisionId } = await approvedResume();
    const worker = deps(new ScriptedModel([]));
    const { runId } = await enqueueAgentTask(resume, worker);
    await sql`
      update public.runs
      set payload = jsonb_set(payload, '{responses,0,response,note}', '"wrong note"')
      where id = ${runId}
    `;
    const invoke = vi.spyOn(Agent.prototype, "invoke");
    await expect(executeQueuedAgentRun(runId, worker)).rejects.toThrow(
      "has not been recorded by this host",
    );
    expect(invoke).not.toHaveBeenCalled();
    expect((await decisionHold(decisionId))?.applied_run_id).toBeNull();
  });

  it("requires proof before a retry and stops at three setup failures", async () => {
    const { resume, decisionId } = await approvedResume();
    const worker = deps(new ScriptedModel([]));
    const { runId } = await enqueueAgentTask(resume, worker);
    const invoke = vi.spyOn(Agent.prototype, "invoke");
    vi.spyOn(agent, "buildAgent").mockImplementation(() => {
      throw new Error("setup failed");
    });
    // Drop the reply after the first terminal write commits. The worker
    // cannot run its separate release query, leaving the decision claimed.
    const dropReply = new Proxy(sql, {
      apply(target, receiver, args) {
        const query = Reflect.apply(target, receiver, args);
        if (
          Array.isArray(args[0]) &&
          args[0].join(" ").includes("set status = 'failed'")
        ) {
          return Promise.resolve(query).then(() => {
            throw new Error("lost reply");
          });
        }
        return query;
      },
    });
    for (const attempt of [1, 2, 3]) {
      if (attempt > 1) {
        expect(await enqueueAgentTask(resume, worker)).toMatchObject({ runId });
        expect((await decisionHold(decisionId))?.applied_run_id).toBeNull();
      }
      const current = attempt === 1 ? { ...worker, db: dropReply } : worker;
      await expect(executeQueuedAgentRun(runId, current)).rejects.toThrow(
        attempt === 1 ? "lost reply" : "setup failed",
      );
      expect(await decisionHold(decisionId)).toEqual({
        applied_run_id: attempt === 1 ? runId : null,
        application_error: attempt === 1 ? null : "setup failed",
      });
      expect(
        await sql`
        select status, request_attempt_count, result->'resume_not_invoked' as proof
        from public.runs where id = ${runId}
      `,
      ).toEqual([
        { status: "failed", request_attempt_count: attempt, proof: true },
      ]);
    }
    await expect(enqueueAgentTask(resume, worker)).rejects.toThrow(
      "retry limit",
    );
    expect(await loadHostDecisions(sql, homeId, hostId)).toMatchObject([
      { recovery: { status: "exhausted" } },
    ]);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("cannot prove safety from the attempt count when a prior claim survived", async () => {
    const { resume, decisionId } = await approvedResume();
    const worker = deps(new ScriptedModel([]));
    const { runId } = await enqueueAgentTask(resume, worker);
    await sql`update public.pending_decisions set applied_run_id = ${runId} where id = ${decisionId}`;
    const invoke = vi.spyOn(Agent.prototype, "invoke");
    await expect(executeQueuedAgentRun(runId, worker)).rejects.toThrow(
      "already being applied",
    );
    expect(invoke).not.toHaveBeenCalled();
    expect(
      await sql`
      select status, result->'resume_not_invoked' as proof from public.runs where id = ${runId}
    `,
    ).toEqual([{ status: "failed", proof: null }]);
  });

  it.each(["expired", "changed answer"])(
    "refuses an audit on a live token with %s evidence",
    async (condition) => {
      const { resume, decisionId } = await approvedResume();
      const worker = deps(new ScriptedModel([{ text: "Held" }]));
      const { runId } = await enqueueAgentTask(resume, worker);
      afterInvocation(() =>
        condition === "expired"
          ? sql`update public.runs set deadline_at = now() where id = ${runId}`
          : sql`update public.pending_decisions set note = 'different' where id = ${decisionId}`,
      );
      await expect(executeQueuedAgentRun(runId, worker)).rejects.toThrow(
        condition === "expired" ? "no longer active" : "has not been recorded",
      );
      expect(await holds()).toHaveLength(1);
      expect(await appliedAudits(runId)).toHaveLength(0);
      expect(
        await sql`
      select status, result->'resume_not_invoked' as proof from public.runs where id = ${runId}
    `,
      ).toEqual([{ status: "failed", proof: null }]);
    },
  );

  it.each(["queued", "immediate"])(
    "uses the original language after a retry in a different locale (%s)",
    async (mode) => {
      const { resume } = await approvedResume();
      const worker = deps(new ScriptedModel([{ text: "Held" }]));
      const { runId } = await enqueueAgentTask(
        { ...resume, locale: "es" },
        worker,
      );
      await sql`update runs set status='failed',execution_attempt_count=1,result='{"resume_not_invoked":true}',finished_at=now() where id=${runId}`;
      if (mode === "queued") await enqueueAgentTask(resume, worker);
      const result =
        mode === "queued"
          ? await executeQueuedAgentRun(runId, worker)
          : await runAgentTask(resume, worker);
      expect(result.runId).toBe(runId);
      expect(result.summary).toContain("| Revisión del anfitrión | Aprobada |");
    },
  );

  it("recovers an expired lease before the decision was claimed", async () => {
    const { resume } = await approvedResume();
    const worker = deps(new ScriptedModel([{ text: "Held" }]));
    const { runId } = await enqueueAgentTask(resume, worker);
    await sql`
      update public.runs set status = 'running', queue_claim_token = ${randomUUID()},
        queue_claimed_at = now() - interval '5 minutes',
        execution_attempt_count = 1, deadline_at = now() - interval '1 minute'
      where id = ${runId}
    `;
    expect(await reconcileStaleRuns(sql, homeId)).toBe(1);
    expect(await executeQueuedAgentRun(runId, worker)).toMatchObject({
      runId,
      status: "completed",
    });
    expect(await appliedAudits(runId)).toHaveLength(1);
  });

  it("stops a replacement before a second invocation after a committed hold", async () => {
    const { resume, decisionId } = await approvedResume();
    const worker = deps(new ScriptedModel([{ text: "Held" }]));
    const { runId } = await enqueueAgentTask(resume, worker);
    const invoke = afterInvocation(async () => {
      expect(await holds()).toHaveLength(1);
      await sql`update public.runs set deadline_at = now() where id = ${runId}`;
      expect(await reconcileStaleRuns(sql, homeId)).toBe(1);
    });

    await expect(executeQueuedAgentRun(runId, worker)).rejects.toThrow(
      "no longer active",
    );
    expect((await decisionHold(decisionId))?.applied_run_id).toBe(runId);
    expect(await appliedAudits(runId)).toHaveLength(0);
    await expect(executeQueuedAgentRun(runId, worker)).rejects.toThrow(
      "already being applied",
    );
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(await holds()).toHaveLength(1);
    expect(await appliedAudits(runId)).toHaveLength(0);
    expect(
      await sql`
      select status, execution_attempt_count, result->'resume_not_invoked' as proof
      from public.runs where id = ${runId}
    `,
    ).toEqual([{ status: "failed", execution_attempt_count: 2, proof: null }]);
    await expect(enqueueAgentTask(resume, worker)).rejects.toThrow("review");
    expect(await loadHostDecisions(sql, homeId, hostId)).toMatchObject([
      { recovery: { status: "review" } },
    ]);
  });

  it("refuses a second legacy queue entry when another locale may have committed the hold", async () => {
    const { resume } = await approvedResume();
    const worker = deps(new ScriptedModel([{ text: "Held" }]));
    const { runId } = await enqueueAgentTask(resume, worker);
    const invoke = afterInvocation(async () => {
      throw new Error("failed after hold");
    });
    await expect(executeQueuedAgentRun(runId, worker)).rejects.toThrow(
      "failed after hold",
    );
    expect(await holds()).toHaveLength(1);
    expect(await appliedAudits(runId)).toHaveLength(0);
    const other = agentTaskSchema.parse({
      ...resume,
      locale: "es",
    }) as typeof resume;
    const [duplicate] = await sql<
      { id: string }[]
    >`insert into runs(home_id,session_id,task,payload,status,intent_key,queue_available_at)
      values(${homeId},${other.sessionId},'resume',${JSON.stringify(other)}::text::jsonb,'queued',${resumeIntentKey(other)},now())
      returning id`;
    const outcome = await executeQueuedAgentRun(duplicate!.id, worker).catch(
      (error) => error,
    );
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(outcome).toBeInstanceOf(Error);
    expect(outcome.message).toMatch(/review/);
    expect(await holds()).toHaveLength(1);
    expect(await appliedAudits(duplicate!.id)).toHaveLength(0);
  });

  it("rejects a late success after another worker takes the token", async () => {
    const { resume, decisionId } = await approvedResume();
    const worker = deps(new ScriptedModel([{ text: "Held" }]));
    const { runId } = await enqueueAgentTask(resume, worker);
    const newToken = randomUUID();
    afterInvocation(
      () => sql`
      update public.runs set queue_claim_token = ${newToken} where id = ${runId}
    `,
    );
    await expect(executeQueuedAgentRun(runId, worker)).rejects.toThrow(
      "no longer active",
    );
    expect(
      await sql`
      select id from public.runs where status = 'running' and queue_claim_token = ${newToken}
    `,
    ).toEqual([{ id: runId }]);
    expect(await decisionHold(decisionId)).toEqual({
      applied_run_id: runId,
      application_error: null,
    });
    expect(await appliedAudits(runId)).toHaveLength(0);
  });

  it("keeps a reclaimed decision when the worker that lost its lease fails", async () => {
    const { resume, decisionId } = await approvedResume();
    const newClaimToken = randomUUID();
    const model = new InterruptedModel(
      () => sql`
        update public.runs set queue_claim_token = ${newClaimToken}
        where session_id = ${resume.sessionId} and status = 'running'
      `,
    );

    // The session storage refuses a worker that no longer holds the claim.
    await expect(runAgentTask(resume, deps(model))).rejects.toThrow(
      "Failed to write",
    );

    const [reclaimed] = await sql<{ id: string }[]>`
      select id from public.runs
      where queue_claim_token = ${newClaimToken} and status = 'running'
    `;
    expect(await decisionHold(decisionId)).toEqual({
      applied_run_id: reclaimed!.id,
      application_error: null,
    });
    // A run left running would fail the health check of a shared stack.
    await sql`delete from public.homes where id = ${homeId}`;
  });

  it("releases the decision when a requeued run fails before it executes", async () => {
    const { resume, decisionId } = await approvedResume();
    const queued = await enqueueAgentTask(resume, deps(new ScriptedModel([])));
    await sql`
      update public.pending_decisions set applied_run_id = ${queued.runId}
      where id = ${decisionId}
    `;
    await sql`update public.invitations set status = 'cancelled' where id = ${invitationId}`;

    await expect(
      executeQueuedAgentRun(queued.runId, deps(new ScriptedModel([]))),
    ).rejects.toThrow("outside the task home");

    expect(await decisionHold(decisionId)).toEqual({
      applied_run_id: null,
      application_error: "Agent session invitation is outside the task home",
    });
  });
});

function afterInvocation(beforeReturn: () => Promise<unknown>) {
  const invoke = Agent.prototype.invoke;
  return vi
    .spyOn(Agent.prototype, "invoke")
    .mockImplementationOnce(async function (this: Agent, ...args) {
      const result = await invoke.apply(this, args);
      await beforeReturn();
      return result;
    });
}

function holds() {
  return sql`
    select id from public.visits where invitation_id = ${invitationId} and status = 'hold'
  `;
}

function appliedAudits(runId: string) {
  return sql`
    select id from public.audit_events where run_id = ${runId} and kind = 'decision_applied'
  `;
}

async function approvedResume() {
  const first = await runAgentTask(
    submit(),
    deps(
      new ScriptedModel([
        {
          toolUse: {
            name: "create_temporary_hold",
            input: holdInput(invitationId),
          },
        },
      ]),
    ),
  );
  const [decision] = await sql<{ id: string; interrupt_id: string }[]>`
    select id, interrupt_id from public.pending_decisions where run_id = ${first.runId}
  `;
  await recordDecision(decision!.id, "approved");
  const resume: Extract<AgentTask, { task: "resume" }> = {
    task: "resume",
    homeId,
    sessionId: first.sessionId,
    responses: [
      {
        interruptId: decision!.interrupt_id,
        response: { approved: true, hostId },
      },
    ],
  };
  return { resume, decisionId: decision!.id };
}

async function decisionHold(id: string) {
  const [held] = await sql<
    { applied_run_id: string | null; application_error: string | null }[]
  >`
    select applied_run_id, application_error
    from public.pending_decisions where id = ${id}
  `;
  return held;
}

function submit(
  id = invitationId,
  stay: [string, string] = ["2026-09-19", "2026-09-21"],
  notes = "wheelchair access",
): AgentTask {
  return {
    task: "guest_submit",
    homeId,
    invitationId: id,
    stay,
    adults: 2,
    children: 0,
    pets: 1,
    notes,
    locale: "en",
  };
}
function holdInput(id: string) {
  return {
    invitationId: id,
    stay: ["2026-09-19", "2026-09-21"],
    adults: 2,
    children: 0,
    pets: 1,
    specialRequests: ["wheelchair access"],
  };
}
function deps(model: ScriptedModel) {
  return {
    db: sql,
    clock: new FakeClock(new Date("2026-09-07T08:00:00Z")),
    scheduler: new NoopScheduler(),
    appUrl: "http://localhost:3008",
    locale: "en" as const,
    model,
  };
}
async function recordDecision(
  id: string,
  status: "approved" | "declined",
  note?: string,
) {
  await sql`
    update public.pending_decisions
    set status = ${status}, decided_by_host_id = ${hostId},
      decided_at = '2026-09-07T08:00:00Z', note = ${note ?? null}
    where id = ${id}
  `;
}
