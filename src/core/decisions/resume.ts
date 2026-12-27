import { createHash } from "node:crypto";
import type { Sql, TransactionSql } from "postgres";
import { agentTaskSchema, type AgentTask } from "@/agent/task";

export class RequestLimitError extends Error {
  constructor(readonly reason: "active" | "rate") {
    super("Agent request limit reached; try again later");
  }
}

export type ResumeTask = Extract<AgentTask, { task: "resume" }>;

export function resumeIntentKey(task: ResumeTask) {
  // Match the existing stored key, including schema field order and optional locale.
  return createHash("sha256")
    .update(JSON.stringify({ task, state: null, retryWindow: null }))
    .digest("hex");
}

interface ResumeRun {
  task: string;
  id: string;
  session_id: string;
  intent_key: string;
  payload: unknown;
  status: "queued" | "running" | "completed" | "failed" | "interrupted";
  request_attempt_count: number;
  not_invoked: boolean;
  /** For a run emptied by retention: interrupts that were raised after it started. */
  later_interrupts: string[] | null;
}

/** One read for all visible sessions. Admission takes run locks before decision locks. */
export async function readResumeEvidence(
  sql: Sql | TransactionSql,
  homeId: string,
  requests: { task: ResumeTask; claimed: string | null }[],
  lock = false,
) {
  if (!requests.length) return [];
  const sessions = requests.map(({ task }) => task.sessionId);
  const variants = requests.map(({ task }) => {
    const keys = new Map<string, ResumeTask>();
    for (const locale of ["en", "es", undefined] as const) {
      const parsed = agentTaskSchema.safeParse({ ...task, locale });
      if (parsed.success && parsed.data.task === "resume")
        keys.set(resumeIntentKey(parsed.data), parsed.data);
    }
    return keys;
  });
  const keys = variants.flatMap((map) => [...map.keys()]);
  const rows = await sql<ResumeRun[]>`
    select id, task, session_id, intent_key, payload, status, request_attempt_count,
      result @> '{"resume_not_invoked":true}'::jsonb and execution_attempt_count=1 as not_invoked,
      case when payload='{}'::jsonb and status in ('completed','failed') then array(
        select d.interrupt_id from public.pending_decisions d
        where d.home_id=runs.home_id and d.agent_session_id=runs.session_id and d.created_at>runs.started_at
      ) end as later_interrupts
    from public.runs where home_id=${homeId} and
      ((task='resume' and session_id=any(${sessions}::text[])) or intent_key=any(${keys}::text[]))
    order by id ${lock ? sql`for update` : sql``}
  `;
  const bySession = Map.groupBy(rows, (row) => row.session_id);
  const byKey = new Map(rows.map((row) => [row.intent_key, row]));
  return requests.map(({ task, claimed }, index): Evidence => {
    const choices = variants[index]!;
    if (!choices.size) return { status: "review" };
    for (const key of choices.keys()) {
      const row = byKey.get(key);
      if (row && (row.session_id !== task.sessionId || row.task !== "resume"))
        return { status: "review" };
    }
    return resumeEvidence(
      task,
      bySession.get(task.sessionId) ?? [],
      claimed,
      choices,
    );
  });
}

type Evidence =
  | { status: "new" }
  | { status: "review"; runId?: string }
  | {
      status: "active" | "retry" | "exhausted";
      run: ResumeRun;
      task: ResumeTask;
    };

/** Compare a whole response set. Never split an interrupted multi-response request. */
function resumeEvidence(
  input: ResumeTask,
  runs: ResumeRun[],
  claimed: string | null,
  variants: Map<string, ResumeTask>,
): Evidence {
  let match: { run: ResumeRun; task: ResumeTask } | undefined;
  for (const run of runs) {
    const variant = variants.get(run.intent_key);
    const parsed = agentTaskSchema.safeParse(run.payload);
    if (parsed.success && parsed.data.task === "resume") {
      const task = parsed.data;
      if (task.homeId !== input.homeId || task.sessionId !== input.sessionId)
        return { status: "review" };
      if (
        !variant &&
        !task.responses.some((a) =>
          input.responses.some((b) => a.interruptId === b.interruptId),
        )
      )
        continue;
      if (resumeIntentKey(task) !== run.intent_key) return { status: "review" };
    } else if (
      !run.payload ||
      typeof run.payload !== "object" ||
      Object.keys(run.payload).length
    )
      return { status: "review" };
    // Retention removed the responses. A run that started before every decision
    // in this answer cannot contain it.
    else if (
      !variant &&
      input.responses.every(({ interruptId }) =>
        run.later_interrupts?.includes(interruptId),
      )
    )
      continue;
    if (!variant || match) return { status: "review" };
    match = { run, task: variant };
  }
  if (claimed && claimed !== match?.run.id) return { status: "review" };
  if (!match) return { status: "new" };
  if (match.run.status === "queued" || match.run.status === "running")
    return { status: "active", ...match };
  if (match.run.status !== "failed" || !match.run.not_invoked)
    return { status: "review", runId: match.run.id };
  return {
    status: match.run.request_attempt_count >= 3 ? "exhausted" : "retry",
    ...match,
  };
}

interface SavedDecision {
  id: string;
  interrupt_id: string;
  status: string;
  decided_by_host_id: string | null;
  note: string | null;
  reason: unknown;
  applied_run_id: string | null;
  failed: boolean;
  applied: boolean;
}

export async function lockDecisionAnswers(
  tx: TransactionSql,
  task: ResumeTask,
) {
  const rows = await tx<SavedDecision[]>`
      select d.id, d.interrupt_id, d.status, d.decided_by_host_id, d.note, d.reason, d.applied_run_id, d.application_error is not null as failed,
        exists (
          select 1 from public.audit_events a
          where a.home_id = d.home_id and a.kind = 'decision_applied'
            and (a.payload->>'pendingDecisionId' = d.id::text or (a.run_id=d.applied_run_id and a.payload='{}'::jsonb))
        ) as applied
      from public.pending_decisions d
      where d.home_id = ${task.homeId} and d.agent_session_id = ${task.sessionId}
        and d.interrupt_id in ${tx(task.responses.map(({ interruptId }) => interruptId))}
      order by d.id for update
    `;
  const answers = new Map(rows.map((row) => [row.interrupt_id, row]));
  return task.responses.map(({ interruptId, response }) => {
    const row = answers.get(interruptId);
    if (!row) throw new Error(`Pending decision not found: ${interruptId}`);
    answers.delete(interruptId);
    if (
      row.status !== (response.approved ? "approved" : "declined") ||
      row.decided_by_host_id !== response.hostId ||
      row.note !== (response.note ?? null)
    ) {
      throw new Error(
        `Pending decision has not been recorded by this host: ${interruptId}`,
      );
    }

    if (row.applied) throw new Error("Decision already applied");
    return {
      id: row.id,
      interruptId,
      reason: row.reason,
      approved: response.approved,
      note: row.note,
      claim: row.applied_run_id,
      failed: row.failed,
    };
  });
}

/** Called only inside the existing household lock. No provider work in this transaction. */
export async function admitResume(sql: TransactionSql, task: ResumeTask) {
  const [evidence] = await readResumeEvidence(
    sql,
    task.homeId,
    [{ task, claimed: null }],
    true,
  );
  if (!evidence) throw new Error("Missing resume evidence");
  const decisions = await lockDecisionAnswers(sql, task);
  const claims = new Set(decisions.flatMap((d) => (d.claim ? [d.claim] : [])));
  if (claims.size && (!("run" in evidence) || !claims.has(evidence.run.id)))
    throw new Error("Conflicting decision claim");
  if (
    evidence.status === "review" ||
    claims.size > 1 ||
    (evidence.status === "new" && decisions.some((d) => d.failed))
  )
    throw new Error("Decision needs review");
  if (evidence.status === "exhausted")
    throw new Error("Agent request retry limit reached");
  if (evidence.status === "retry" && claims.size) {
    await sql`update public.pending_decisions set applied_run_id=null
      where home_id=${task.homeId} and applied_run_id=${evidence.run.id}
      and id=any(${decisions.map((d) => d.id)}::uuid[])`;
  }
  return "task" in evidence ? evidence.task : task;
}
