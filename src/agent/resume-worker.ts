import type { Sql } from "postgres";

import {
  lockDecisionAnswers,
  readResumeEvidence,
  type ResumeTask,
} from "@/core/decisions/resume";

// Both transitions lock the run before the answers. The agent runs between
// transactions, so a tool can commit before a worker loses its lease.
export async function transitionResume(
  sql: Sql,
  task: ResumeTask,
  run: { id: string; claimToken: string },
  step: "claim" | "apply",
) {
  return sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(hashtextextended(${task.homeId}::text, 0))`;
    // A previous app version could enqueue the same answer in two languages.
    const [evidence] =
      step === "claim"
        ? await readResumeEvidence(
            tx,
            task.homeId,
            [{ task, claimed: run.id }],
            true,
          )
        : [];
    const [active] = await tx`
      select id from public.runs
      where id = ${run.id} and home_id = ${task.homeId} and task = 'resume'
        and session_id = ${task.sessionId} and status = 'running'
        and queue_claim_token = ${run.claimToken} and deadline_at > clock_timestamp()
      for update
    `;
    if (!active) throw new Error(`Agent run is no longer active: ${run.id}`);

    const decisions = await lockDecisionAnswers(tx, task);
    if (
      step === "claim" &&
      (evidence?.status !== "active" || evidence.run.id !== run.id)
    ) {
      throw new Error("Decision needs review");
    }
    // A previous execution can own this same run ID. Its effects are unknown.
    for (const decision of decisions) {
      if (decision.claim !== (step === "claim" ? null : run.id))
        throw new Error(
          `Pending decision is already being applied: ${decision.interruptId}`,
        );
    }
    // A decision lock can outlast the lease even while we hold the run lock.
    const live = tx`exists(select 1 from public.runs where id=${run.id} and deadline_at > clock_timestamp())`;
    const ids = decisions.map(({ id }) => id);
    const changed =
      step === "claim"
        ? await tx`
        update public.pending_decisions
        set applied_run_id = ${run.id}, application_error = null
        where id in ${tx(ids)} and ${live}
      `
        : await tx`
        insert into public.audit_events (home_id, run_id, actor, kind, payload)
        select home_id, applied_run_id, 'agent', 'decision_applied',
          jsonb_build_object('pendingDecisionId', id, 'runId', applied_run_id, 'interruptId', interrupt_id)
        from public.pending_decisions where id in ${tx(ids)} and ${live}
      `;
    if (changed.count !== ids.length)
      throw new Error(`Agent run is no longer active: ${run.id}`);
    return decisions;
  });
}
