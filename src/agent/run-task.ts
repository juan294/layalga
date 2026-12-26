import { createHash, randomUUID } from "node:crypto";
import {
  admitResume,
  RequestLimitError,
  resumeIntentKey,
} from "@/core/decisions/resume";

import {
  InterruptResponseContent,
  type BaseModelConfig,
  type Model,
} from "@strands-agents/sdk";
import type { TransactionSql } from "postgres";

import { sqlClient, type DatabaseClient } from "@/core/db/client";
import { applyGuestReconfirmation } from "@/core/reconfirmation/apply-guest-answer";
import {
  completeDispatchedJob,
  failDispatchedJob,
  reconcileStaleRuns,
  type TickPreparation,
  type DispatchedJobClaim,
} from "@/core/reconfirmation/jobs";
import { invitationSpecialRequests } from "@/lib/json-object";
import { parseServerEnvironment } from "@/lib/server/env";

import { buildAgent } from "./agent";
import { transitionResume } from "./resume-worker";
import type { AgentAuthority, AgentDeps, ExecutionRuntime } from "./deps";
import { CaptureInputError } from "@/core/booking/invitations";
import { scriptedOutcome } from "./scripted-outcomes";
import { recordCaptureMemory } from "./record-capture-memory";
import { resumedRunSummary, type ResumeVisitStatus } from "./resume-summary";
import {
  agentTaskSchema,
  isCaptureTask,
  parseStoredRunResult,
  type AgentTask,
  type RunResult,
} from "./task";

export interface RunAgentDeps extends AgentDeps {
  model?: Model<BaseModelConfig>;
  executionRuntime?: ExecutionRuntime;
}

const AGENT_EXECUTION_FAILURE = {
  code: "agent_execution_failed",
  summary: "The agent could not complete this request.",
} as const;

export function interruptedRunSummary(locale: "en" | "es"): string {
  return locale === "es"
    ? "La revisión del anfitrión es necesaria antes de continuar con esta reserva."
    : "Host review is required before this booking can continue.";
}

/** Resolves the execution runtime for a deps object exactly once per entry point. */
function runtimeOf(deps: RunAgentDeps): ExecutionRuntime {
  return deps.executionRuntime ?? "local";
}

/** The `{ summary, executedOn }` shape every terminal run-result write carries. */
function terminalResultJson(
  summary: string,
  executedOn: ExecutionRuntime,
): { summary: string; executedOn: ExecutionRuntime } {
  return { summary, executedOn };
}

/**
 * Runs a household-memory write (`MemoryManager.flush()` or
 * `recordCaptureMemory`) and swallows any failure: a memory write is best
 * effort and must never fail the run it rides along with, the same
 * boundary `dispatchHostEmailPingsSafely` draws around email delivery
 * (`src/core/notifications/email-outbox.ts`). Logs once, with no content
 * (an error name only, matching the existing `[..._FAILED]` log shape).
 */
async function safeMemoryWrite(
  runId: string,
  stage: "flush" | "capture",
  write: () => Promise<void> | undefined,
): Promise<void> {
  try {
    await write();
  } catch (error) {
    const errorName = error instanceof Error ? error.name : "UnknownError";
    console.error("[MEMORY_WRITE_FAILED]", { runId, stage, errorName });
  }
}

/**
 * A run this call has already claimed for itself, before any other process
 * (in particular a queue drain) could see it: `runId`/`sessionId`/`task`
 * describe the run, and `claimToken` is the same token
 * `executeClaimedAgentTask` would otherwise get from `claimQueuedRun`.
 * `claimToken` is `null` for queued work, including an in-flight duplicate or
 * a distinct task deferred behind its session owner. The caller uses the normal
 * `executeQueuedAgentRun` claim attempt in those cases.
 */
interface EnqueueStart {
  runId: string;
  sessionId: string;
  task: AgentTask;
  claimToken: string | null;
}

/**
 * Resolves authority and session id, then starts (or replays) the run, with
 * or without claiming it in the same insert/update (`options.claimImmediately`).
 * Shared by `enqueueAgentTask` (never claims immediately, so its return
 * shape is unchanged for every existing caller) and `runAgentTask` (always
 * requests an immediate claim for a run this process can execute synchronously).
 */
async function enqueueAgentTaskInternal(
  payload: AgentTask,
  deps: RunAgentDeps,
  options: { claimImmediately: boolean; preparation?: TickPreparation },
): Promise<{ start: EnqueueStart } | { result: RunResult }> {
  const task = agentTaskSchema.parse(payload);
  const sql = sqlClient(deps.db);
  const authority = await authorityForTask(task, deps);
  const sessionId = await resolveSessionId(task, { ...deps, authority });
  const swept = options.preparation?.reconciledHomeId;
  if (task.task !== "tick" || (swept !== null && swept !== task.homeId)) {
    await reconcileStaleRuns(deps.db, task.homeId);
  }
  const queuedAt = deps.clock.now();
  const runPayload =
    task.task === "guest_submit"
      ? {
          ...task,
          trustedSpecialRequests: authority.guestSubmission!.specialRequests,
        }
      : task;
  const runStart = await startRun({
    sql,
    task,
    sessionId,
    runPayload,
    startedAt: queuedAt,
    actorKey: actorKeyForTask(task),
    intentKey: await intentKeyForTask(task, sql, queuedAt),
    claimImmediately: options.claimImmediately,
    linkRun: options.preparation?.linkRun,
  });
  if (runStart.replay) {
    // A genuinely terminal replay (completed/interrupted/failed with no
    // retry) short-circuits with its final result. A still-in-flight
    // replay (another request already has this exact intent queued or
    // running) keeps its `queuedRunResult` shape and status "queued" --
    // this call never claims it immediately, whatever `claimImmediately`
    // was asked for, so the caller falls back to a normal claim attempt
    // (which itself safely no-ops into "already being executed" if the
    // other request still holds it).
    if (runStart.result.status !== "queued") return { result: runStart.result };
    return {
      start: {
        runId: runStart.result.runId,
        sessionId: runStart.result.sessionId,
        task,
        claimToken: null,
      },
    };
  }
  return {
    start: {
      runId: runStart.runId,
      sessionId,
      task: runStart.task,
      claimToken: runStart.claimToken,
    },
  };
}

/**
 * Claim an immediately executable task in the same transaction that creates it,
 * so a queue drain cannot take it between persistence and execution. If another
 * run owns this session, persist the new task as queued instead; its original
 * session and intent survive until the owner finishes or its lease is recovered.
 * All claim transactions end before invoking the model.
 */
export async function runAgentTask(
  payload: AgentTask,
  deps: RunAgentDeps,
): Promise<RunResult> {
  const outcome = await enqueueAgentTaskInternal(payload, deps, {
    claimImmediately: true,
  });
  if ("result" in outcome) return outcome.result;
  const { runId, sessionId, task, claimToken } = outcome.start;
  return claimToken
    ? executeClaimedAgentTask(task, deps, { id: runId, claimToken }, sessionId)
    : executeQueuedAgentRun(runId, deps);
}

export async function enqueueAgentTask(
  payload: AgentTask,
  deps: RunAgentDeps,
  preparation?: TickPreparation,
): Promise<RunResult> {
  const outcome = await enqueueAgentTaskInternal(payload, deps, {
    claimImmediately: false,
    preparation,
  });
  if ("result" in outcome) return outcome.result;
  return queuedRunResult(outcome.start.runId, outcome.start.sessionId);
}

export async function executeQueuedAgentRun(
  runId: string,
  deps: RunAgentDeps,
): Promise<RunResult> {
  const executedOn = runtimeOf(deps);
  const sql = sqlClient(deps.db);
  const claimed = await claimQueuedRun(sql, runId);
  if (!claimed) {
    const [existing] = await sql<
      {
        status: "queued" | "running" | "completed" | "interrupted" | "failed";
        session_id: string;
        result: unknown;
      }[]
    >`
      select status, session_id, result from public.runs where id = ${runId}
    `;
    if (!existing) throw new Error(`Agent run not found: ${runId}`);
    if (existing.status === "completed" || existing.status === "interrupted") {
      return storedRunResult(
        sql as unknown as TransactionSql,
        runId,
        existing.session_id,
        existing.status,
        existing.result,
      );
    }
    if (existing.status === "queued") {
      return queuedRunResult(runId, existing.session_id);
    }
    if (existing.status === "failed") {
      throw new Error("Agent run is in a terminal failed state");
    }
    throw new Error("Agent run is already being executed");
  }

  const parsed = agentTaskSchema.safeParse(claimed.payload);
  if (!parsed.success) {
    await failClaimedRun(sql, runId, claimed.queue_claim_token, executedOn);
    throw new Error("Persisted agent task is invalid");
  }
  const task = parsed.data;
  if (
    task.homeId !== claimed.home_id ||
    (task.task === "resume" && task.sessionId !== claimed.session_id)
  ) {
    await failClaimedRun(sql, runId, claimed.queue_claim_token, executedOn);
    throw new Error(
      task.homeId !== claimed.home_id
        ? "Persisted agent task is outside its run home"
        : "Persisted agent task is outside its run session",
    );
  }

  return executeClaimedAgentTask(
    task,
    deps,
    {
      id: runId,
      claimToken: claimed.queue_claim_token,
      jobClaim: claimed.job_claim_token
        ? {
            token: claimed.job_claim_token,
            executionAttempt: claimed.execution_attempt_count,
            availableAt: claimed.queue_available_at,
          }
        : undefined,
    },
    claimed.session_id,
  );
}

/**
 * Executes a task the caller already holds the claim for -- whether from
 * `claimQueuedRun` (`executeQueuedAgentRun`) or from an immediate claim
 * taken at insert time (`runAgentTask`). Resolves authority fresh (never
 * trusts a persisted or in-memory authority across the claim boundary) and
 * marks the run failed on any error, the same recovery both callers relied
 * on before this was factored out.
 */
async function executeClaimedAgentTask(
  task: AgentTask,
  input: RunAgentDeps,
  run: { id: string; claimToken: string; jobClaim?: DispatchedJobClaim },
  sessionId: string,
): Promise<RunResult> {
  const sql = sqlClient(input.db);
  const executedOn = runtimeOf(input);

  let resumeNotInvoked = false;
  try {
    const authority = await authorityForTask(task, input);
    // A replay can arrive in a different language from the persisted answer.
    const deps = {
      ...input,
      authority,
      locale: task.task === "resume" ? (task.locale ?? "en") : input.locale,
    };
    if (task.task === "guest_submit") {
      const [stored] = await sql<
        { payload: unknown }[]
      >`select payload from public.runs where id = ${run.id}`;
      const requests = specialRequestsFromRunPayload(stored?.payload);
      if (requests)
        authority.guestSubmission = canonicalGuestSubmission(
          task,
          {},
          requests,
        );
    }
    if (task.task === "guest_reconfirm" && task.answer === "yes") {
      await applyGuestReconfirmation(
        deps.db,
        deps.clock,
        deps.scheduler,
        task.homeId,
        task.visitId,
        "yes",
      );
      return await finish(
        sql,
        run.id,
        sessionId,
        "Reconfirmed",
        deps.clock.now(),
        run.claimToken,
        executedOn,
      );
    }

    const resumeDecisions =
      task.task === "resume"
        ? await transitionResume(sql, task, run, "claim")
        : [];
    // A prior worker can have taken this answer. Only a fresh decision
    // claim proves that no earlier invocation owns its effects.
    resumeNotInvoked = task.task === "resume";

    let captureFailure: Error | undefined;
    const agent = buildAgent({
      sessionId,
      deps: isCaptureTask(task)
        ? {
            ...deps,
            captureLease: { runId: run.id, claimToken: run.claimToken },
            onCaptureFailure: (error) => {
              captureFailure = error;
            },
          }
        : deps,
      task: task.task,
      homeId: task.homeId,
      model: deps.model,
      captureRunId: isCaptureTask(task) ? run.id : undefined,
      sessionLease: { runId: run.id, claimToken: run.claimToken },
    });
    const invokeArgs =
      task.task === "resume"
        ? task.responses.map(
            ({ interruptId, response }) =>
              new InterruptResponseContent({ interruptId, response }),
          )
        : await buildPrompt(task, deps);
    const [lease] = await sql<{ remaining_ms: number | null }[]>`
      update public.runs set heartbeat_at = now()
      where id = ${run.id} and status = 'running'
        and queue_claim_token = ${run.claimToken}
        and (task <> 'resume' or deadline_at > clock_timestamp())
      returning floor(extract(epoch from (deadline_at - now())) * 1000)::int
        as remaining_ms
    `;
    if (!lease) throw new Error(`Agent run is no longer active: ${run.id}`);
    resumeNotInvoked = false;
    const result = await agent.invoke(invokeArgs, {
      invocationState: { runId: run.id },
      cancelSignal: AbortSignal.timeout(workerBudgetMs(lease.remaining_ms)),
    });
    if (captureFailure) throw captureFailure;
    if (result.stopReason === "cancelled") {
      throw new Error("Agent execution budget exceeded");
    }
    // Extraction runs in the background; this is the one-shot-run boundary
    // where remaining buffered turns must be saved before the process moves
    // on. A no-op agent (MEMORY=none, or no store attached to this task).
    // A flush failure must never fail the run itself, the same way
    // dispatchHostEmailPingsSafely never fails the request that triggers it
    // (src/core/notifications/email-outbox.ts).
    await safeMemoryWrite(run.id, "flush", () => agent.memoryManager?.flush());

    if (result.stopReason === "interrupt") {
      const publicSummary = interruptedRunSummary(deps.locale);
      return await sql.begin(async (sql) => {
        await sql`select pg_advisory_xact_lock(hashtextextended(${task.homeId}::text, 0))`;
        const [active] =
          await sql`select id from public.runs where id = ${run.id} and status = 'running' and queue_claim_token = ${run.claimToken}`;
        if (!active)
          throw new Error("The request was withdrawn while awaiting review");
        const ids: string[] = [];
        for (const interrupt of result.interrupts ?? []) {
          const [decision] = await sql<{ id: string }[]>`
          insert into public.pending_decisions (
            home_id, run_id, agent_session_id, interrupt_id, interrupt_name, reason
          ) select
            ${task.homeId}, ${run.id}, ${sessionId}, ${interrupt.id},
            ${interrupt.name}, ${JSON.stringify(interrupt.reason ?? null)}::text::jsonb
          where exists (select 1 from public.runs where id = ${run.id} and status = 'running' and queue_claim_token = ${run.claimToken})
          on conflict (agent_session_id, interrupt_id) do update
          set reason = excluded.reason
          returning id
        `;
          if (decision) ids.push(decision.id);
        }
        await sql`
        update public.runs set status = 'interrupted', result = ${JSON.stringify(
          terminalResultJson(publicSummary, executedOn),
        )}::text::jsonb, finished_at = ${deps.clock.now().toISOString()},
          queue_claim_token = null, queue_claimed_at = null, last_error = null
        where id = ${run.id} and status = 'running'
          and queue_claim_token = ${run.claimToken}
      `;
        return {
          runId: run.id,
          status: "interrupted",
          sessionId,
          pendingDecisionIds: ids,
          summary: publicSummary,
          executedOn,
        };
      });
    }

    if (task.task === "resume") {
      await transitionResume(sql, task, run, "apply");
    }
    if (task.task === "tick") {
      await completeDispatchedJob(deps.db, task.jobId, run.id);
    }
    if (isCaptureTask(task)) {
      await safeMemoryWrite(run.id, "capture", () =>
        recordCaptureMemory(deps, run.id, sessionId, task.homeId),
      );
    }
    const summary =
      task.task === "resume"
        ? resumedRunSummary({
            locale: deps.locale,
            decisions: resumeDecisions,
            visitStatus: await resumedVisitStatus(sql, task),
          })
        : result.toString();
    return await finish(
      sql,
      run.id,
      sessionId,
      summary,
      deps.clock.now(),
      run.claimToken,
      executedOn,
    );
  } catch (error) {
    const failed = await failClaimedRun(
      sql,
      run.id,
      run.claimToken,
      executedOn,
      {
        error,
        finishedAt: input.clock.now(),
        resumeNotInvoked,
      },
    );
    if (task.task === "resume" && failed) {
      await releaseFailedDecision(
        sql,
        task,
        run.id,
        sessionId,
        error,
        failed.request_attempt_count,
      );
    }
    if (task.task === "tick" && run.jobClaim) {
      // The sweeper can fail this run first. Check the linked run at release.
      await failDispatchedJob(
        input.db,
        input.clock.now(),
        task.jobId,
        run.id,
        run.jobClaim,
      );
    }
    throw error;
  }
}

async function releaseFailedDecision(
  sql: ReturnType<typeof sqlClient>,
  task: Extract<AgentTask, { task: "resume" }>,
  runId: string,
  sessionId: string,
  error: unknown,
  requestAttempt: number,
): Promise<void> {
  // The row lock stops a retry from restarting this run during the release.
  await sql`
    update public.pending_decisions
    set application_error = ${error instanceof Error ? error.message : String(error)},
      applied_run_id = null
    where home_id = ${task.homeId}
      and not exists (
        select 1 from public.audit_events
        where kind = 'decision_applied' and home_id = ${task.homeId}
          and payload->>'pendingDecisionId' = public.pending_decisions.id::text
      )
      and agent_session_id = ${sessionId}
      and interrupt_id in ${sql(task.responses.map(({ interruptId }) => interruptId))}
      and status in ('approved', 'declined')
      and applied_run_id = ${runId}
      and exists (
        select 1 from public.runs
        where id = ${runId} and status = 'failed'
          and request_attempt_count = ${requestAttempt} for share
      )
  `;
}

async function resumedVisitStatus(
  sql: ReturnType<typeof sqlClient>,
  task: Extract<AgentTask, { task: "resume" }>,
): Promise<ResumeVisitStatus> {
  if (!task.sessionId.startsWith("inv_")) return null;
  const invitationId = task.sessionId.slice(4);
  const [visit] = await sql<{ status: Exclude<ResumeVisitStatus, null> }[]>`
    select status
    from public.visits
    where home_id = ${task.homeId} and invitation_id = ${invitationId}
    order by created_at desc
    limit 1
  `;
  return visit?.status ?? null;
}

interface StartRunInput {
  sql: ReturnType<typeof sqlClient>;
  task: AgentTask;
  sessionId: string;
  runPayload: AgentTask | (AgentTask & { trustedSpecialRequests: string[] });
  startedAt: Date;
  actorKey: string;
  intentKey: string;
  /** Claim at insertion/retry when the session is free; otherwise leave queued. */
  claimImmediately: boolean;
  linkRun?: TickPreparation["linkRun"];
}

type StartRunResult =
  | { replay: false; runId: string; claimToken: string | null; task: AgentTask }
  | { replay: true; result: RunResult };

interface ClaimedRunRow {
  id: string;
  home_id: string;
  session_id: string;
  payload: unknown;
  queue_claim_token: string;
  job_claim_token: string | null;
  queue_available_at: string | null;
  execution_attempt_count: number;
}

/** Longest a worker may run; recovery reclaims the run at its 4-minute deadline. */
const WORKER_BUDGET_MS = 240_000;
/** The worker stops this long before the deadline so recovery never overlaps it. */
const DEADLINE_MARGIN_MS = 5_000;

/** Time the worker may use, bounded by what remains of its recovery deadline. */
export function workerBudgetMs(remainingMs: number | null): number {
  if (remainingMs === null) return WORKER_BUDGET_MS;
  return Math.max(
    0,
    Math.min(WORKER_BUDGET_MS, remainingMs - DEADLINE_MARGIN_MS),
  );
}

async function claimQueuedRun(
  sql: ReturnType<typeof sqlClient>,
  runId: string,
): Promise<ClaimedRunRow | undefined> {
  const claimToken = randomUUID();
  const rows = await sql.begin<ClaimedRunRow[]>(async (transaction) => {
    const [run] = await transaction<{ home_id: string; session_id: string }[]>`
      select home_id, session_id from public.runs where id = ${runId}
    `;
    if (!run) return [];
    // Share startRun's short claim lock; model execution happens after commit.
    await transaction`
      select pg_advisory_xact_lock(hashtextextended(${run.home_id}::text, 0))
    `;
    // Capture the linked job lease with the worker claim. A later authority read
    // can fail or observe a new job attempt that reused this run ID.
    return transaction<ClaimedRunRow[]>`
      with claimable as (
        select id from public.runs
        where id = ${runId}
          and not exists (
            select 1 from public.runs active
            where active.home_id = ${run.home_id}
              and active.session_id = ${run.session_id}
              and active.status = 'running' and active.id <> ${runId}
          )
          and execution_attempt_count < 3
          and (
            (status = 'queued' and queue_available_at <= now())
            or (
              status = 'running'
              and queue_claimed_at <= now() - interval '6 minutes'
            )
          )
        for update skip locked
      )
      update public.runs as run
      set status = 'running', queue_claimed_at = now(),
        queue_claim_token = ${claimToken},
        execution_attempt_count = run.execution_attempt_count + 1,
        heartbeat_at = now(),
        deadline_at = now() + interval '4 minutes', last_error = null
      from claimable
      where run.id = claimable.id
      returning run.id, run.home_id, run.session_id, run.payload,
        run.queue_claim_token, run.execution_attempt_count, run.queue_available_at::text,
        case when run.task = 'tick' then (
          select job.claim_token from public.scheduled_jobs job
          where job.run_id = run.id and job.home_id = run.home_id
        ) end as job_claim_token
    `;
  });
  return rows[0];
}

async function failClaimedRun(
  sql: ReturnType<typeof sqlClient>,
  runId: string,
  claimToken: string,
  executedOn: ExecutionRuntime,
  failure?: { error: unknown; finishedAt: Date; resumeNotInvoked: boolean },
) {
  const summary =
    failure?.error instanceof CaptureInputError &&
    failure.error.reason === "name"
      ? scriptedOutcome("captureNameUsed")
      : AGENT_EXECUTION_FAILURE.summary;
  const [failed] = await sql<{ request_attempt_count: number }[]>`
    update public.runs
    set status = 'failed', finished_at = coalesce(${failure?.finishedAt.toISOString() ?? null}::timestamptz, now()),
      result = ${JSON.stringify({
        ...AGENT_EXECUTION_FAILURE,
        ...terminalResultJson(summary, executedOn),
      })}::text::jsonb || case
        when ${failure?.resumeNotInvoked ?? false} and execution_attempt_count = 1
          then '{"resume_not_invoked":true}'::jsonb
        else '{}'::jsonb
      end,
      queue_claimed_at = null, queue_claim_token = null,
      last_error = 'Agent execution failed'
    where id = ${runId} and status = 'running'
      and queue_claim_token = ${claimToken}
    returning request_attempt_count
  `;
  return failed;
}

function queuedRunResult(runId: string, sessionId: string): RunResult {
  return {
    runId,
    status: "queued",
    sessionId,
    pendingDecisionIds: [],
    summary: "Your request is queued.",
  };
}

/** Resume the persisted capture, including legacy intents whose time bucket has elapsed. */
export async function retryHostCaptureRun(
  database: DatabaseClient,
  host: { id: string; homeId: string },
  runId: string,
): Promise<AgentTask | null> {
  return sqlClient(database).begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtextextended(${host.homeId}::text, 0))`;
    const [row] = await tx<{ task: string; payload: unknown }[]>`
      select r.task,r.payload from public.runs r join public.hosts h
        on h.id=${host.id} and h.home_id=r.home_id
      where r.id=${runId} and r.home_id=${host.homeId}
        and r.session_id=${"capture_" + host.id} and r.task in ('host_capture','host_capture_v2')
        and r.status='failed' and r.request_attempt_count < 3 for update of r`;
    const parsed = agentTaskSchema.safeParse(row?.payload);
    if (!parsed.success || !isCaptureTask(parsed.data)) return null;
    const task = parsed.data;
    if (
      task.task !== row?.task ||
      task.hostId !== host.id ||
      task.homeId !== host.homeId
    )
      return null;
    if (
      task.task === "host_capture_v2" &&
      task.partyChoice.kind === "returning"
    ) {
      const [party] =
        await tx`select id from public.parties where home_id=${host.homeId} and id=${task.partyChoice.partyId}`;
      if (!party) return null;
    }
    const now = new Date();
    const actor = actorKeyForTask(task);
    assertRequestLimit(task, await loadRequestUsage(tx, task, actor, now));
    await tx`update public.runs set status='queued', started_at=${now.toISOString()}, finished_at=null, result=null,
      actor_key=${actor}, queue_available_at=now(), queue_claimed_at=null, queue_claim_token=null,
      deadline_at=null, heartbeat_at=null, execution_attempt_count=0, last_error=null,
      last_dispatched_at=null,
      request_attempt_count=request_attempt_count+1 where id=${runId}`;
    return task;
  });
}

async function startRun(input: StartRunInput): Promise<StartRunResult> {
  const { sql, task, sessionId, runPayload, startedAt, actorKey } = input;
  const admit = async (
    transaction: TransactionSql,
  ): Promise<StartRunResult> => {
    await transaction`
      select pg_advisory_xact_lock(hashtextextended(${task.homeId}::text, 0))
    `;
    const resume =
      task.task === "resume" ? await admitResume(transaction, task) : null;
    const intentKey = resume ? resumeIntentKey(resume) : input.intentKey;
    const payloadJson = JSON.stringify(resume ?? runPayload);
    const activeSession = input.claimImmediately
      ? await transaction<{ id: string }[]>`
          select id from public.runs
          where home_id = ${task.homeId} and session_id = ${sessionId}
            and status = 'running'
          limit 1
        `
      : [];
    const claimImmediately =
      input.claimImmediately && activeSession.length === 0;
    const claimToken = claimImmediately ? randomUUID() : null;
    const status = claimImmediately ? "running" : "queued";
    const executionAttemptCount = claimImmediately ? 1 : 0;
    const [existing] = await transaction<
      {
        id: string;
        status: "queued" | "running" | "completed" | "interrupted" | "failed";
        result: unknown;
        request_attempt_count: number;
        matches_payload: boolean;
        has_payload: boolean;
      }[]
    >`
      select id, status, result, request_attempt_count,
        payload = ${payloadJson}::text::jsonb as matches_payload,
        coalesce(payload ? 'task', false) as has_payload
      from public.runs
      where home_id = ${task.homeId} and intent_key = ${intentKey}
    `;
    if (existing) {
      if (task.task === "host_capture_v2" && !existing.matches_payload) {
        throw new CaptureInputError(
          existing.has_payload ? "changed" : "scrubbed",
        );
      }
      if (existing.status === "queued" || existing.status === "running") {
        return {
          replay: true,
          result: queuedRunResult(existing.id, sessionId),
        };
      }
      if (task.task === "tick" || existing.status === "failed") {
        const interactiveRetry = task.task !== "tick";
        if (interactiveRetry) {
          if (existing.request_attempt_count >= 3) {
            throw new Error("Agent request retry limit reached");
          }
          assertRequestLimit(
            task,
            await loadRequestUsage(transaction, task, actorKey, startedAt),
          );
        }
        // Queue leases use database wall time. An injected household clock
        // can jump forward between requests and must not expire active
        // worker leases.
        const [restarted] = await transaction<{ id: string }[]>`
          update public.runs
          set status = ${status}, result = null,
            started_at = ${startedAt.toISOString()}, finished_at = null,
            heartbeat_at = case when ${claimImmediately} then now() else null end,
            deadline_at = case when ${claimImmediately} then now() + interval '4 minutes' else null end,
            queue_available_at = now(), last_dispatched_at = null,
            queue_claimed_at = case when ${claimImmediately} then now() else null end,
            queue_claim_token = ${claimToken},
            execution_attempt_count = ${executionAttemptCount},
            last_error = null,
            payload = ${payloadJson}::text::jsonb,
            request_attempt_count = request_attempt_count + ${interactiveRetry ? 1 : 0}
          where id = ${existing.id} and status = ${existing.status}
          returning id
        `;
        if (!restarted) throw new Error("Failed to retry the agent request");
        return {
          replay: false,
          runId: restarted.id,
          claimToken,
          task: resume ?? task,
        };
      }
      return {
        replay: true,
        result: await storedRunResult(
          transaction,
          existing.id,
          sessionId,
          existing.status,
          existing.result,
        ),
      };
    }

    if (task.task !== "tick") {
      assertRequestLimit(
        task,
        await loadRequestUsage(transaction, task, actorKey, startedAt),
      );
    }

    const [created] = await transaction<{ id: string }[]>`
      insert into public.runs (
        home_id, session_id, task, status, payload, queue_available_at,
        actor_key, intent_key, started_at,
        queue_claimed_at, queue_claim_token, heartbeat_at, deadline_at,
        execution_attempt_count
      ) values (
        ${task.homeId}, ${sessionId}, ${task.task}, ${status},
        ${payloadJson}::text::jsonb, now(),
        ${actorKey}, ${intentKey},
        ${startedAt.toISOString()},
        case when ${claimImmediately} then now() else null end,
        ${claimToken},
        case when ${claimImmediately} then now() else null end,
        case when ${claimImmediately} then now() + interval '4 minutes' else null end,
        ${executionAttemptCount}
      )
      returning id
    `;
    if (!created) throw new Error("Failed to start agent run");
    return { replay: false, runId: created.id, claimToken, task };
  };
  return sql.begin(async (transaction) => {
    const run = await admit(transaction);
    if (task.task === "tick" && input.linkRun) {
      await input.linkRun(
        transaction,
        task,
        run.replay ? run.result.runId : run.runId,
      );
    }
    return run;
  });
}

interface RequestUsage {
  actor_requests: number;
  actor_active: number;
  home_requests: number;
  home_active: number;
}

async function loadRequestUsage(
  transaction: TransactionSql,
  task: AgentTask,
  actorKey: string,
  startedAt: Date,
): Promise<RequestUsage> {
  const windowStart = new Date(startedAt.getTime() - 10 * 60 * 1_000);
  const hourStart = new Date(startedAt.getTime() - 60 * 60 * 1_000);
  const [usage] = await transaction<RequestUsage[]>`
    select
      coalesce(sum(request_attempt_count) filter (
        where actor_key = ${actorKey}
          and task in ${transaction(isCaptureTask(task) ? ["host_capture", "host_capture_v2"] : [task.task])}
          and started_at >= ${windowStart.toISOString()}
      ), 0)::int as actor_requests,
      count(*) filter (
        where actor_key = ${actorKey} and status = 'running'
      )::int as actor_active,
      coalesce(sum(request_attempt_count) filter (
        where started_at >= ${hourStart.toISOString()}
          and task <> 'tick'
      ), 0)::int as home_requests,
      count(*) filter (
        where status = 'running' and task <> 'tick'
      )::int as home_active
    from public.runs
    where home_id = ${task.homeId}
  `;
  if (!usage) throw new Error("Failed to read agent request usage");
  return usage;
}

function assertRequestLimit(task: AgentTask, usage: RequestUsage): void {
  if (
    task.task !== "tick" &&
    (usage.actor_requests >= 5 ||
      usage.actor_active >= 2 ||
      usage.home_requests >= 30 ||
      usage.home_active >= 4)
  ) {
    throw new RequestLimitError(
      usage.actor_active >= 2 || usage.home_active >= 4 ? "active" : "rate",
    );
  }
}

async function storedRunResult(
  transaction: TransactionSql,
  runId: string,
  sessionId: string,
  status: "completed" | "interrupted" | "failed",
  storedResult: unknown,
): Promise<RunResult> {
  const { summary = "Agent run finished", executedOn } =
    parseStoredRunResult(storedResult);
  const pendingDecisionIds =
    status === "interrupted"
      ? (
          await transaction<{ id: string }[]>`
            select id from public.pending_decisions
            where run_id = ${runId} and status = 'pending'
            order by created_at, id
          `
        ).map(({ id }) => id)
      : [];
  return { runId, sessionId, status, pendingDecisionIds, summary, executedOn };
}

function actorKeyForTask(task: AgentTask): string {
  const actor =
    isCaptureTask(task) || task.task === "host_room_request"
      ? `host:${task.hostId}`
      : task.task === "resume"
        ? `host:${task.responses
            .map(({ response }) => response.hostId)
            .sort()
            .join(",")}`
        : task.task === "tick"
          ? `job:${task.jobId}`
          : task.task === "guest_submit"
            ? `invitation:${task.invitationId}`
            : `visit:${task.visitId}`;
  return digest(actor);
}

async function intentKeyForTask(
  task: AgentTask,
  sql: ReturnType<typeof sqlClient>,
  startedAt: Date,
): Promise<string> {
  if (task.task === "resume") return resumeIntentKey(task);
  if (task.task === "host_capture_v2") {
    return digest(JSON.stringify([task.task, task.hostId, task.captureId]));
  }
  let state: unknown = null;
  if (task.task === "guest_change" || task.task === "guest_reconfirm") {
    const [visit] = await sql<
      {
        stay: string;
        status: string;
        adults: number;
        children: number;
        pets: number;
        special_requests: string[];
        reconfirm_requested_at: Date | null;
        reconfirmed_at: Date | null;
        escalated_at: Date | null;
      }[]
    >`
      select stay::text, status, adults, children, pets, special_requests,
        reconfirm_requested_at, reconfirmed_at, escalated_at
      from public.visits
      where id = ${task.visitId} and home_id = ${task.homeId}
    `;
    state = visit ?? null;
  }
  // Public submissions use a bounded retry window because this Server Action
  // path has no caller-generated submission ID. Retries inside the window are
  // one intent; identical input in a later window is a legitimate new intent.
  const retryWindow =
    task.task === "host_capture" ||
    task.task === "host_room_request" ||
    task.task === "guest_submit"
      ? Math.floor(startedAt.getTime() / (10 * 60 * 1_000))
      : null;
  return digest(JSON.stringify({ task, state, retryWindow }));
}

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

async function finish(
  sql: ReturnType<typeof sqlClient>,
  runId: string,
  sessionId: string,
  summary: string,
  now: Date,
  claimToken: string,
  executedOn: ExecutionRuntime,
): Promise<RunResult> {
  const [completed] = await sql<{ id: string }[]>`
    update public.runs set status = 'completed', result = ${JSON.stringify(
      terminalResultJson(summary, executedOn),
    )}::text::jsonb,
      finished_at = ${now.toISOString()}, heartbeat_at = now(),
      queue_claimed_at = null, queue_claim_token = null, last_error = null
      where id = ${runId} and status = 'running'
        and queue_claim_token = ${claimToken}
      returning id
  `;
  if (!completed) throw new Error(`Agent run is no longer active: ${runId}`);
  return {
    runId,
    status: "completed",
    sessionId,
    pendingDecisionIds: [],
    summary,
    executedOn,
  };
}

async function resolveSessionId(
  task: AgentTask,
  deps: AgentDeps,
): Promise<string> {
  if (task.task === "resume") return task.sessionId;
  if (task.task === "tick") return `tick_${task.jobId}`;
  if (task.task === "guest_submit") return `inv_${task.invitationId}`;
  const sql = sqlClient(deps.db);
  if (task.task === "guest_change" || task.task === "guest_reconfirm") {
    const [row] = await sql<{ invitation_id: string }[]>`
      select invitation_id from public.visits
      where id = ${task.visitId} and home_id = ${task.homeId}
    `;
    if (!row) throw new Error(`Visit not found: ${task.visitId}`);
    return `inv_${row.invitation_id}`;
  }
  return task.task === "host_room_request"
    ? `room_${task.hostId}`
    : `capture_${task.hostId}`;
}

async function authorityForTask(
  task: AgentTask,
  deps: AgentDeps,
): Promise<AgentAuthority> {
  const sql = sqlClient(deps.db);
  if (isCaptureTask(task) || task.task === "host_room_request") {
    const [host] = await sql<{ id: string }[]>`
      select id from public.hosts
      where id = ${task.hostId} and home_id = ${task.homeId}
    `;
    if (!host) throw new Error("Host does not belong to the task home");
    if (
      task.task === "host_capture_v2" &&
      task.partyChoice.kind === "returning"
    ) {
      const [party] = await sql<{ id: string }[]>`
        select id from public.parties where home_id = ${task.homeId} and id = ${task.partyChoice.partyId}
      `;
      if (!party) throw new CaptureInputError("party");
      return { homeId: task.homeId, hostId: host.id, partyId: party.id };
    }
    return { homeId: task.homeId, hostId: host.id };
  }
  if (task.task === "guest_submit") {
    const [invitation] = await sql<
      { id: string; party_id: string; structured: unknown }[]
    >`
      select id, party_id, structured from public.invitations
      where id = ${task.invitationId} and home_id = ${task.homeId}
        and status <> 'cancelled'
    `;
    if (!invitation)
      throw new Error("Invitation does not belong to the task home");
    return {
      homeId: task.homeId,
      invitationId: task.invitationId,
      partyId: invitation.party_id,
      guestSubmission: canonicalGuestSubmission(task, invitation.structured),
    };
  }
  if (task.task === "guest_change" || task.task === "guest_reconfirm") {
    const [visit] = await sql<{ invitation_id: string; party_id: string }[]>`
      select invitation_id, party_id from public.visits
      where id = ${task.visitId} and home_id = ${task.homeId} and status <> 'cancelled'
        and exists (select 1 from public.invitations i where i.id = visits.invitation_id and i.status <> 'cancelled')
    `;
    if (!visit)
      throw new Error(
        "Visit does not belong to the task home or was cancelled",
      );
    return {
      homeId: task.homeId,
      invitationId: visit.invitation_id,
      visitId: task.visitId,
      partyId: visit.party_id,
    };
  }
  if (task.task === "tick") {
    const [job] = await sql<{ visit_id: string; party_id: string }[]>`
      select job.visit_id, visit.party_id
      from public.scheduled_jobs job
      join public.visits visit on visit.id = job.visit_id
      where job.id = ${task.jobId} and job.home_id = ${task.homeId}
        and job.status <> 'cancelled' and visit.status <> 'cancelled'
        and exists (select 1 from public.invitations i where i.id = visit.invitation_id and i.status <> 'cancelled')
    `;
    if (!job) throw new Error("Scheduled job does not belong to the task home");
    return {
      homeId: task.homeId,
      jobId: task.jobId,
      visitId: job.visit_id,
      partyId: job.party_id,
    };
  }

  for (const { interruptId, response } of task.responses) {
    const [decision] = await sql<{ id: string }[]>`
      select id from public.pending_decisions
      where home_id = ${task.homeId}
        and agent_session_id = ${task.sessionId}
        and interrupt_id = ${interruptId}
    `;
    if (!decision) throw new Error("Decision does not belong to the task home");
    const [host] = await sql<{ id: string }[]>`
      select id from public.hosts
      where id = ${response.hostId} and home_id = ${task.homeId}
    `;
    if (!host)
      throw new Error("Decision host does not belong to the task home");
  }
  if (task.sessionId.startsWith("inv_")) {
    const invitationId = task.sessionId.slice(4);
    const [record] = await sql<
      { visit_id: string | null; party_id: string; structured: unknown }[]
    >`
      select v.id as visit_id, i.party_id, i.structured
      from public.invitations i
      left join public.visits v on v.invitation_id = i.id and v.home_id = i.home_id
      where i.id = ${invitationId} and i.home_id = ${task.homeId} and i.status <> 'cancelled'
      order by v.created_at desc nulls last
      limit 1
    `;
    if (!record)
      throw new Error("Agent session invitation is outside the task home");
    const [submissionRun] = await sql<{ payload: unknown }[]>`
      select run.payload
      from public.pending_decisions decision
      join public.runs run on run.id = decision.run_id
      where decision.home_id = ${task.homeId}
        and decision.agent_session_id = ${task.sessionId}
        and decision.interrupt_id = ${task.responses[0]!.interruptId}
    `;
    const parsedSubmission = agentTaskSchema.safeParse(submissionRun?.payload);
    const trustedSpecialRequests = specialRequestsFromRunPayload(
      submissionRun?.payload,
    );
    return {
      homeId: task.homeId,
      invitationId,
      visitId: record.visit_id ?? undefined,
      partyId: record.party_id,
      guestSubmission:
        parsedSubmission.success &&
        parsedSubmission.data.task === "guest_submit"
          ? canonicalGuestSubmission(
              parsedSubmission.data,
              record.structured,
              trustedSpecialRequests,
            )
          : undefined,
    };
  }
  if (task.sessionId.startsWith("capture_")) {
    const hostId = task.sessionId.slice(8);
    const [host] = await sql<{ id: string }[]>`
      select id from public.hosts where id = ${hostId} and home_id = ${task.homeId}
    `;
    if (!host) throw new Error("Agent session host is outside the task home");
    return { homeId: task.homeId, hostId };
  }
  throw new Error("Unsupported agent session scope");
}

function canonicalGuestSubmission(
  task: Extract<AgentTask, { task: "guest_submit" }>,
  structured: unknown,
  trustedSpecialRequests?: string[],
): NonNullable<AgentAuthority["guestSubmission"]> {
  return {
    stay: task.stay,
    adults: task.adults,
    children: task.children,
    pets: task.pets,
    specialRequests:
      trustedSpecialRequests ??
      uniqueStrings([
        ...invitationSpecialRequests(structured),
        ...(task.requests ? [task.requests] : []),
      ]),
    notes: task.notes?.trim() || undefined,
    roomIds: task.roomIds,
    overflowConsent: task.overflowConsent,
  };
}

function specialRequestsFromRunPayload(payload: unknown): string[] | undefined {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return undefined;
  }
  const value = (payload as { trustedSpecialRequests?: unknown })
    .trustedSpecialRequests;
  return Array.isArray(value) &&
    value.every((request) => typeof request === "string")
    ? uniqueStrings(value)
    : undefined;
}

function uniqueStrings(values: readonly string[]): string[] {
  return [...new Set(values.map((value) => value.trim()).filter(Boolean))];
}

/**
 * Appended to a prompt to ask the model to recall a matched party's memory
 * first (D7 / task 3.6), and to bound what that recall may affect: recalled
 * facts inform the host, they never overwrite what the host's own message
 * states. A recalled fact that changed adults, children, pets, dates,
 * arrival time, or specialRequests is exactly the bug this bounds against
 * (a demo run once turned a remembered "ground floor room" preference into
 * a specialRequests entry that interrupted for host approval the family
 * never asked to trigger).
 */
const SEARCH_MEMORY_INSTRUCTION =
  " Before doing anything else, call search_memory to check what this household remembers about this family (arrival habits, room needs, pets, accessibility), and take any relevant preference into account. Facts from search_memory never change adults, children, pets, dates, arrival time, or specialRequests: only what the message you were given states goes into those fields.";

/** Appended only to the host_capture search instruction (task 3.6 / D7 continued): where a recalled fact belongs. */
const REMEMBERED_CONTEXT_INSTRUCTION =
  " Put what the house remembers into rememberedContext and mention it in the one-line summary.";

/**
 * Appended to the guest_submit and guest_change prompts whenever memory is
 * on (a steer, since extraction reads the conversation regardless of what
 * this text says): those two tasks keep an extraction-backed writable
 * store (unlike host_capture, which never is -- see `src/agent/memory.ts`),
 * so anything the model writes in its own reply becomes part of what
 * extraction can turn into a long-term record. Memory search results and
 * earlier turns in the same session may already contain a personal name;
 * without this steer the model could repeat one back in its own message,
 * and that gets re-extracted, compounding the leak. It cannot erase a name
 * already in the conversation, only stop the model from reintroducing one.
 */
const MEMORY_NAME_STEER_INSTRUCTION =
  ' Memory search results and earlier turns in this conversation may contain personal names. In your own reply, refer to this family only as "this family", never by name.';

/**
 * Appended to the guest_submit and guest_change prompts: a steer, not the
 * enforcement. `notify` is for telling a host something, never a guest (a
 * production run once tried it anyway and surfaced the tool's refusal in
 * the guest-facing summary); this text asks the model not to bother trying.
 * The actual rule is enforced deterministically in the tool itself
 * (`assertGuestNotificationChannel`, `src/agent/tools/notify.ts`), which
 * refuses a `party` recipient for any `kind` but `reconfirm_chase`
 * regardless of what the model attempts. The application itself is what
 * tells the guest the outcome, through the private link.
 */
const NO_NOTIFY_INSTRUCTION =
  " Do not call notify. The application delivers the outcome through the private link.";

// A `resume` invocation carries no text prompt of its own (see the
// `InterruptResponseContent` branch in `executeClaimedAgentTask` below) --
// it continues the same agent session as the original guest interaction,
// so there is no per-turn string to append an instruction to the way the
// other tasks above do. That resume-only language and no-notify steer
// instead lives on the system prompt, appended in `buildAgent`
// (`src/agent/agent.ts`) from `RESUME_SYSTEM_PROMPT_SUFFIX`
// (`src/agent/system-prompt.ts`) -- kept out of this module specifically
// to avoid a circular import (`agent.ts` already imports `buildAgent` from
// this file).

async function buildPrompt(
  task: Exclude<AgentTask, { task: "resume" }>,
  deps: AgentDeps,
): Promise<string> {
  const sql = sqlClient(deps.db);
  const memoryEnabled = parseServerEnvironment().memory === "agentcore";
  if (isCaptureTask(task)) {
    // The host's display name never enters the prompt (D7): the minimizer's
    // "pasted this invitation" regex is now a no-op for this text, kept for
    // the older shape any in-flight session snapshot may still carry.
    const searchInstruction =
      memoryEnabled && deps.authority?.partyId
        ? SEARCH_MEMORY_INSTRUCTION + REMEMBERED_CONTEXT_INSTRUCTION
        : "";
    return `The host pasted this invitation (locale ${task.locale}): """${task.rawMessage}""". Structure it with capture_invitation and reply with a one-line summary for the host. The application will deliver the private link outside the model transcript.${searchInstruction}`;
  }
  if (task.task === "host_room_request") {
    return `The host requests this room action (locale ${task.locale}): """${task.rawMessage}""". Use list_guest_rooms or find_room_options to resolve only guest-safe room facts. Then call prepare_room_action exactly once with kind private_block, open, or close; an exact half-open stay; the selected room IDs; and a generic calendar-safe summary with no person's name or private detail. Prepare only. Do not apply the action and do not claim that any room was blocked, opened, or closed. Tell the host that the proposal needs visible confirmation.`;
  }
  if (task.task === "guest_submit") {
    // The family name never enters the prompt (D7): the minimizer's
    // "Party ... chose" regex is now a no-op for this text, kept for the
    // older shape any in-flight session snapshot may still carry.
    const searchInstruction = memoryEnabled ? SEARCH_MEMORY_INSTRUCTION : "";
    const nameSteer = memoryEnabled ? MEMORY_NAME_STEER_INSTRUCTION : "";
    // Information, arrival details and explicit request prose stay in trusted
    // server state. The policy hook supplies requests for approval; the model
    // does not need these raw fields in its conversation or memory extraction.
    return `The invited party (invitation ${task.invitationId}) chose ${task.stay.join(" to ")}, ${task.adults} adults, ${task.children} children, ${task.pets} pets. Place a hold, then confirm it, and tell the guest what happens next in their language. The policy layer supplies any explicit requests needing host approval.${searchInstruction}${nameSteer}${NO_NOTIFY_INSTRUCTION}`;
  }
  if (
    task.task === "guest_change" ||
    (task.task === "guest_reconfirm" && task.answer === "change")
  ) {
    // The family name never enters the prompt (D7): the minimizer's
    // "Party ... asks to change" regex is now a no-op for this text, kept
    // for the older shape any in-flight session snapshot may still carry.
    const nameSteer = memoryEnabled ? MEMORY_NAME_STEER_INSTRUCTION : "";
    return `The invited party asks to change visit ${task.visitId}: """${task.message ?? "Please change the stay"}""". If this message means the guest cannot attend, wants to withdraw, or may mean cancellation, call prepare_cancellation, then explain the exact review and confirmation step. Never reschedule a cancellation request. No cancellation happens until the guest explicitly confirms in their invitation. Otherwise use find_visit_options if dates are unclear, then reschedule_visit.${nameSteer}${NO_NOTIFY_INSTRUCTION}`;
  }
  if (task.task === "guest_reconfirm") return "Record the reconfirmation.";
  const [job] = await sql<
    {
      kind: string;
      visit_id: string;
      family_name: string;
      stay_start: string;
    }[]
  >`
    select j.kind, j.visit_id, p.family_name, lower(v.stay)::text as stay_start
    from public.scheduled_jobs j join public.visits v on v.id = j.visit_id
    join public.parties p on p.id = v.party_id
    where j.id = ${task.jobId} and j.home_id = ${task.homeId}
  `;
  if (!job) throw new Error(`Scheduled job not found: ${task.jobId}`);
  if (job.kind === "reconfirm_chase") {
    return `Visit ${job.visit_id} for ${job.family_name} starts ${job.stay_start}. Write the reconfirmation request to the party with notify (kind 'reconfirm_chase', scheduledJobId '${task.jobId}'); do not change the booking.`;
  }
  return `Visit ${job.visit_id} for ${job.family_name} was not reconfirmed within 24 hours. Tell both hosts with notify (kind 'reconfirm_escalation', scheduledJobId '${task.jobId}', one call per host) what is at stake and what they can do.`;
}
