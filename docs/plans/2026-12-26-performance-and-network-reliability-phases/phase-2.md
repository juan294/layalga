# Phase 2. Recover saved host decisions

[Master plan](../2026-12-26-performance-and-network-reliability.md) · [Local acceptance](../2026-12-26-performance-and-network-reliability.md#local-acceptance) · [Audit](../../research/2026-12-26-performance-and-network-reliability.md)

**Entry** · Phase 1 accepted. **Outcome** · A host who reopens Today can tell whether a saved approval or decline has a worker, can do something about missing work and cannot accidentally answer twice.

## Decision and ownership

Keep the durable answer even when admission fails. A catch block alone misses a crash between the two calls in `src/app/[locale]/(host)/actions.ts:156-184`. Wrapping the whole client call in a transaction would hold a lock across other connections and dispatch. Instead derive the card from the answer, run and application evidence. Keep the existing worker as the only claimant. No new table, column, periodic repair or new approval.

Own `src/core/decisions/host-decision.ts:21-47`, `src/agent/run-task.ts:773-891` and `src/agent/run-task.ts:986-1025` for the admission check, `src/app/[locale]/(host)/actions.ts:141-191`, `src/app/[locale]/(host)/page.tsx:86-129` and `src/app/[locale]/(host)/page.tsx:187-188`, `src/components/host/pending-decisions.tsx:18-58` and `src/components/host/pending-decisions.tsx:167-194`, the retry button at `src/components/host/pending-decision-button.tsx:52-61` and both locales. Keep the public stay decision path in phase 3 separate.

## Resolve one answer

```text
@ resumeStatus(home, decision, viewer) -> allowed action and optional authorized run link
do:
  1. authenticate the host, read this household's decision and original session
  2. reject cancelled work, a different home or a changed answer
  3. match only this session, interrupt, deciding host, choice and original note
  4. check decision_applied evidence, worker ownership, run status and request attempt count
  5. return the state below, with Retry restricted to the deciding host
fail: unavailable or conflicting evidence -> show Check again or Review with the decision reference
```

Read all visible decisions in a set. Start with pending work, saved answers without an applied ID, and decisions joined to a queued, running, interrupted or failed resume. Exclude applied outcomes before computing overlaps. Use the run and home to narrow the audit join, then check the decision ID. Keep completed history out of the card query. Redaction after 365 days at `supabase/migrations/20261015084815_drop_demo_schema.sql:179-183` must never revive a closed card. Use one additional grouped query at most, none when no saved decisions need it. Join the original run on `run_id` only for context. Resume runs are separate. Match task, home, session and the response for that interrupt. Use the existing parsed task and key calculation for English, Spanish and omitted locale. The key includes locale. Reuse an existing variant exactly, even after a language change. Never derive a fourth attempt by switching locale. Redaction can remove payload after 30 days while leaving the key. Reconcile retained keys with available payloads. Treat conflicting variants, an unresolvable scrubbed run for this session, or a multi-response resume that cannot be replayed as a unit as review-only. Preserve valid multi-response and no-locale worker input at `src/agent/task.ts:78-95`. See `supabase/migrations/20261015084815_drop_demo_schema.sql:43-59`.

| Evidence | Today and recovery |
| --- | --- |
| Pending | Show the original review. Require an explicit approve or decline value. A malformed button value cannot become a decline. |
| Answer saved, no matching run | Show “Saved. Processing has not started.” The deciding host can retry the exact answer. Another host sees who must retry. |
| Queued or running, including a worker claim with no applied audit | Show status with the authorized run link. Do not retry. The current reader drops rows with an applied ID as soon as the worker claims them. Keep these visible until the outcome is known. |
| Admission temporarily refused | Show the saved answer, explain the limit and offer a later explicit retry. The hourly and active-work limits differ. Never promise a fixed unlock time. |
| Failed before invocation, fewer than three requests | Offer the deciding host a retry against the same run only with positive evidence below. An interrupted, ambiguous or legacy failure goes to review. |
| Attempts exhausted, contradictory evidence or missing history | Show a stable reference and direct the host to check the run and household activity before contacting the project operator. Activity shows only 20 rows at `src/app/[locale]/(host)/activity/page.tsx:38-56`. A missing entry cannot prove failure. No retry, reset or new answer. Never display raw worker errors. |
| Applied audit or cancellation | Remove the actionable card. The run or activity shows the outcome. A failed later step must not reactivate the decision. |

```text
@ submitAnswer(host, decisionId, reviewedChoice, note) -> current status or run
do:
  1. validate, record the first answer, keep its original host, note and time on identical replay
  2. reread persisted identity, preserve earlier failure evidence until admission is known
  3. inside startRun's existing home lock recheck status, immutable response and matching runs
  4. return the existing active run, retry an eligible failed run in place or admit one new run
  5. commit before dispatch, then open the run or show the current card
fail: cap, rollback, disconnect or process loss -> read back on Today, never assume processing
```

Do not treat a missing audit as proof that no tool ran. An invocation at `src/agent/run-task.ts:457-479` can commit a hold before the audit. On the first execution of a request attempt, record an internal `resume_not_invoked` flag in the existing terminal failure result only if this worker knows it failed before calling the agent. Set it in the same conditional failure update at `src/agent/run-task.ts:577-593` or `src/agent/run-task.ts:701-719`. Keep the public code and summary unchanged at `src/app/api/runs/run-data.ts:157-167`. A missing flag, a prior execution with uncertain effects, an applied audit or a different owner precludes this retry. A verified pre-invocation failure can release its own stranded decision claim while restarting, in the same transaction. An admission refusal before creating a run needs no such flag.

Use the existing household lock for admission, cancellation and both short worker transitions. Lock the run before the decisions in stable order, consistent with `src/core/reconfirmation/jobs.ts:714-762`. Recheck the running state, live claim token, deadline, household, session and exact saved answer at claim and again before inserting any applied audit at `src/agent/run-task.ts:392-428` and `src/agent/run-task.ts:523-549`. Keep the heartbeat. Never hold a transaction across invocation. Retain the conditional release at `src/agent/run-task.ts:305-336` only for the worker that actually marked the run failed. A recovered worker that finds its run already holds a decision from a prior execution must stop for review before invoking again. A new lease on the same ID does not prove the old invocation had no effect. Keep recovery for work that died before taking the decision. Test both outcomes with the same run ID. Preserve retry ceilings at `src/agent/run-task.ts:822-832` and `src/agent/run-task.ts:935-944`. The UI can use typed admission outcomes, never message matching. A lost redirect must not be swallowed as an enqueue error.

## Prove it

- Start with the audit's interrupted submission and 30 completed household attempts. Assert the answer exists, zero resume runs and the new card on a real reload. Stop execution immediately after the answer in a separate case. Age the blocking rows to 61 minutes. Retry once and concurrently from two tabs. Expect one matching run, one applied audit and one business effect. Repeat for decline and a lost successful reply.
- Exercise old null and non-null errors, changed host, locale, missing locale, changed note, changed answer, wrong household, malformed input, conflicting evidence, multiple interrupts and cancellation during admission. Use three positively identified pre-invocation failures for the retry ceiling. A fourth request must leave the count at three and show the final instructions before and after the hour. Test a valid different interrupt in the same session.
- Force a failure before invocation, including death after the failure update but before release. Verify that only this case can use the new retry flag. Commit a hold, lose the worker before audit and resume recovery. Require one hold, no second invocation and explicit review. Let the old worker return both success and failure after token replacement. Neither may write an audit or change the owner's claim. Test redacted history. Update the wrong-note scenario at `src/agent/interrupt-resume.test.ts:100-123` to require rejection before admission, then independently seed an invalid queued response and prove the worker still rejects it. A correct submission must still finish after a process restart.
- Keep the separate release-probe caller working at `scripts/release-probes.ts:610-632`. Extend `src/core/decisions/host-decision.integration.test.ts:56-90`, `src/agent/interrupt-resume.test.ts:94-159` and `src/agent/interrupt-resume.test.ts:237-264`, plus `tests/e2e/host-view.spec.ts:415`. Check the original actor, one lease, stale worker failure, recovery after deadline, retry cap and no queued work after cancellation. Verify the run page and API deny other households at `src/app/api/runs/run-data.ts:116-144`. Compare 0, 1 and 30 cards, with no SQL loop per card.

**Stop** · Run the full local gate. Do not accept a button with no valid server path, a masked failure, a renewed exhausted key or a changed release-probe contract.
