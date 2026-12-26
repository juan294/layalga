import type { Clock } from "@/core/clock";
import { sqlClient, type DatabaseClient } from "@/core/db/client";

import { enqueueAgentTask, executeQueuedAgentRun } from "./run-task";
import type { AgentRunAccepted } from "./runtime/async-execution";
import { agentTaskSchema, type AgentTask, type RunResult } from "./task";

export { enqueueAgentTask, executeQueuedAgentRun };

export interface QueueDrainResult {
  claimedRunIds: string[];
  completed: number;
  interrupted: number;
  dispatched: number;
  failed: number;
}

export type QueuedAgentExecutor = (
  runId: string,
  task: AgentTask,
) => Promise<RunResult | AgentRunAccepted>;

// Keep PostgreSQL's full timestamp precision and the original JSON for late validation.
interface DispatchRow {
  id: string;
  payload: string;
  status: "queued" | "running";
  last_dispatched_at: string;
  queue_claim_token: string | null;
  queue_claimed_at: string | null;
  request_attempt_count: number;
  execution_attempt_count: number;
}

export async function drainAgentQueue(
  database: DatabaseClient,
  _clock: Clock,
  execute: QueuedAgentExecutor,
  options: { concurrency?: number } = {},
): Promise<QueueDrainResult> {
  const sql = sqlClient(database);
  const concurrency = Math.min(Math.max(options.concurrency ?? 2, 1), 4);
  // Database time governs dispatch and claims. The household clock can jump between ticks.
  // Choose a session head before filtering recent picks or taking locks. A locked or
  // recently selected head must still block its siblings.
  const candidates = await sql<DispatchRow[]>`
    with heads as (
      select distinct on (r.home_id,r.session_id)
        r.id, r.started_at, r.status, r.request_attempt_count, r.execution_attempt_count,
        r.queue_available_at, r.queue_claimed_at, r.queue_claim_token, r.last_dispatched_at,
        coalesce(r.queue_available_at, r.queue_claimed_at) as ready_at
      from public.runs r
      where r.execution_attempt_count < 3
        and ((r.status = 'queued' and r.queue_available_at <= statement_timestamp())
          or (r.status = 'running' and r.queue_claimed_at <= statement_timestamp() - interval '6 minutes'))
        and not exists (
          select 1 from public.runs active
          where active.home_id = r.home_id and active.session_id = r.session_id
            and active.status = 'running' and active.id <> r.id
        )
      order by r.home_id, r.session_id, ready_at, r.started_at, r.id
    ), picked as (
      select h.*, greatest(h.ready_at, h.last_dispatched_at) as priority
      from heads h join public.runs base on base.id = h.id
      where h.last_dispatched_at is null
         or h.last_dispatched_at <= statement_timestamp() - interval '30 seconds'
      order by priority, h.started_at, h.id
      limit ${concurrency}
      for update of base skip locked
    ), stamped as (
      update public.runs r set last_dispatched_at = statement_timestamp()
      from picked p
      where r.id = p.id
        and (r.status, r.request_attempt_count, r.execution_attempt_count, r.queue_available_at,
             r.queue_claimed_at, r.queue_claim_token, r.last_dispatched_at)
          is not distinct from
            (p.status, p.request_attempt_count, p.execution_attempt_count, p.queue_available_at,
             p.queue_claimed_at, p.queue_claim_token, p.last_dispatched_at)
      returning r.id, r.payload::text, r.status, r.queue_claim_token, r.queue_claimed_at::text,
        r.request_attempt_count, r.execution_attempt_count, r.last_dispatched_at::text,
        p.priority, p.started_at
    )
    select * from stamped order by priority, started_at, id
  `;

  const claimedRunIds: string[] = [];
  let completed = 0;
  let interrupted = 0;
  let dispatched = 0;
  let failed = 0;
  await Promise.all(
    candidates.map(async (candidate) => {
      const parsed = agentTaskSchema.safeParse(JSON.parse(candidate.payload));
      if (!parsed.success) {
        const invalidated = await sql<{ id: string }[]>`
          update public.runs
          set status = 'failed', finished_at = statement_timestamp(),
            result = ${JSON.stringify({
              code: "invalid_persisted_task",
              summary: "The queued request could not be read.",
            })}::text::jsonb,
            queue_claimed_at = null, queue_claim_token = null,
            last_error = 'Invalid persisted agent task'
          where id = ${candidate.id}
            and last_dispatched_at = ${candidate.last_dispatched_at}::timestamptz
            and status = ${candidate.status}
            and request_attempt_count = ${candidate.request_attempt_count}
            and execution_attempt_count = ${candidate.execution_attempt_count}
            and queue_claim_token is not distinct from ${candidate.queue_claim_token}::uuid
            and queue_claimed_at is not distinct from ${candidate.queue_claimed_at}::timestamptz
            and payload = ${candidate.payload}::text::jsonb
          returning id
        `;
        failed += invalidated.length;
        return;
      }
      try {
        const result = await execute(candidate.id, parsed.data);
        if (result.status === "queued") return;
        claimedRunIds.push(candidate.id);
        if (result.status === "completed") completed += 1;
        if (result.status === "interrupted") interrupted += 1;
        if (result.status === "accepted") dispatched += 1;
      } catch (error) {
        if (
          !(error instanceof Error) ||
          !error.message.includes("already being executed")
        ) {
          claimedRunIds.push(candidate.id);
          failed += 1;
        }
      }
    }),
  );

  return { claimedRunIds, completed, interrupted, dispatched, failed };
}
