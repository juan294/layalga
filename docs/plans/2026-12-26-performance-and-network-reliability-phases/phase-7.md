# Phase 7. Keep the queue moving

[Master plan](../2026-12-26-performance-and-network-reliability.md) · [Local acceptance](../2026-12-26-performance-and-network-reliability.md#local-acceptance) · [Audit](../../research/2026-12-26-performance-and-network-reliability.md)

**Entry** · Phase 6 accepted. **Outcome** · A failed handoff no longer consumes both places on every pass. A batch of reminders performs one recovery sweep, and failures after a claim still follow the existing worker rules.

## Move failed dispatches behind waiting sessions

The executor can reject before the worker takes ownership. Its wrapper can also catch a rejection and return `accepted`. An attempt counter or code in a catch block alone misses this case. A process can die before either outcome. Never move `queue_available_at` to defer a selection. The worker uses it to claim work and health uses it to measure age. See `src/agent/run-task.ts:652-695`, `src/app/api/health/health.ts:59-69` and `src/agent/runtime/async-execution.ts:22-36`.

Add one nullable `last_dispatched_at` to `public.runs` in `supabase/migrations/20261226000300_run_dispatch_time.sql` and mirror it in `src/core/db/schema.ts:383-396`. Existing rows start null. No backfill or new queue. The dispatcher alone stamps selection. Use the existing eligibility index at `supabase/migrations/20260831001500_durable_agent_queue.sql:24-26` as the starting point. Verify the plan on the measured queue and the larger fixture before considering an index.

```text
@ selectForDispatch(limit) -> eligible IDs and their committed payloads
do:
  1. use database time and preserve the current queued, stale, attempt and active-session predicates
  2. take the oldest eligible head per home and session, breaking ties by started_at then id
  3. exclude heads selected in the last 30 seconds, without letting a later sibling overtake
  4. order heads by the later of original availability and last dispatch, then started_at and id
  5. lock up to the existing bound on base rows with SKIP LOCKED, recheck, stamp and return atomically
  6. end the transaction before parsing or calling an executor
  7. dispatch with the existing concurrency and record only the observed outcome
fail: refusal, no claim after acceptance or process loss -> leave the original age and attempts unchanged
br: next minute -> other waiting sessions lead, the failed head remains eligible for a later attempt
```

Own `src/agent/queue.ts:23-102`. Use a single bounded SQL selection and update. Rank eligible IDs separately from the lock on base rows. Use the original locked row's state, attempt, eligibility and dispatch timestamp in the conditional update so a concurrent pass cannot return a stale choice. Keep the existing six-minute stale-running path, including legacy rows with missing availability. A stale running owner blocks queued siblings until recovered. When invalidating malformed input after selection, require the same returned dispatch stamp, request and execution counts, status, claim identity and still-invalid payload in the update at `src/agent/queue.ts:59-80`. A late validator must not fail a restarted row. Preserve worker claims, four-minute deadlines, run ID and attempt counts. Reset the new marker only when an explicit new request attempt restarts that row at `src/agent/run-task.ts:836-851` or through the separate capture retry at `src/agent/run-task.ts:731-769`. A stale lease recovered after the existing deadline is already outside the 30-second exclusion.

The 30-second exclusion is shorter than one scheduled minute. It limits overlapping picks before a worker can claim. It is not a worker lease. Order within a session here applies only to drain selection. Direct interactive dispatch at `src/agent/client.ts:51-71` can bypass a waiting sibling. It must still respect the active-session check at `src/agent/run-task.ts:668-684`. Retain the clock parameter for caller compatibility, use PostgreSQL time for operational eligibility and test a household clock far ahead and behind. Preserve the existing queue response shape used at `src/app/api/ticks/route.ts:25-33`. Its historical `claimedRunIds` field includes attempts even on failure. Do not rely on that name or the dispatched count to show a claim or success. Use the stored row, run status and notification evidence. Keep `execute_run` awaiting execution, and `scheduled_tick` separate. No extra invocation to probe an uncertain remote outcome.

## Remove repeated work during preparation

```text
@ prepareDueJobs(scope) -> jobs linked to runs
do:
  1. reconcile stale runs once for this scope before claiming jobs
  2. retain hold expiration, per-job locking, current-state checks and the existing 25-job ceiling
  3. pass a server-only already-reconciled option solely to tick enqueues inside this invocation
  4. for a new tick skip the unused usage aggregate inside the existing admission lock
  5. keep replay, job-to-run linkage, required notification check and failure recovery
fail: sweep failed -> do not pass the option or report a prepared batch
br: expiry after the sweep -> normal next pass recovers it
```

Carry the option from the existing batch callback through `src/core/reconfirmation/jobs.ts:30-32`, `src/core/reconfirmation/jobs.ts:200-275`, `src/app/api/ticks/route.ts:22-24`, `src/agent/client.ts:20-55` including the stored persistence callback, and `src/agent/runtime/local.ts:9-35` to `src/agent/run-task.ts:111-138` and `src/agent/run-task.ts:189-198`. Do not infer this option from `opportunistic: false`. Check task kind and scope before skipping. Never serialize it in the task, accept it from a caller's JSON or forward it to a model. The first-insert quota branch is `src/agent/run-task.ts:867-870`. Quotas already exclude ticks at `src/agent/run-task.ts:935-944`. Keep every non-tick usage check in place, including the phase 2 retry ceiling.

Standalone enqueue, direct invocation and the internal HTTP endpoint at `src/app/api/agent/run/route.ts:17-33` keep normal reconciliation. The local and AgentCore dispatch paths still run their own authority checks. Keep `src/core/reconfirmation/jobs.ts:296-308`, `src/core/reconfirmation/jobs.ts:613-649` and `src/core/reconfirmation/jobs.ts:707-762` intact unless the tests expose a conflict. An unresolved linked job cannot be claimed a second time solely because its executor is slow.

## Acceptance

- Extend `src/agent/queue.test.ts:453-499`, `src/core/reconfirmation/jobs.test.ts:122` and `src/agent/runtime/async-execution.test.ts:49-60`. Before the fix, reproduce four passes selecting runs 1 and 2. With three independent ready sessions and two broken transports, select the third on pass two. Repeat with the real accepting wrapper and a rejecting execution callback. Kill a pass after the stamp and before the call, advance **database** age in the disposable fixture, then restore service. Prove the original runs finish and each required notification exists once. At 660 seconds without a claim, health remains degraded and execution attempts remain zero.
- Use concurrent database connections. Verify no simultaneous selection of the same head, no same-session overtake in the drain, a direct request alongside a waiting sibling, future work left alone, one stale owner, cancellation between pick and claim, malformed payload, third-attempt stop, delayed success and recovered lease. An old failure must not undo newer work. Pause the invalidation after it reads a malformed payload. An explicit capture retry on that malformed row must fail at `src/agent/run-task.ts:745-746`. In a separate disposable case restore a valid failed capture before calling the real retry, then let the stale invalidation finish. Also exercise an ordinary restart. Require an immediate fresh selection and zero stale updates in both restart cases. Test 25 and 1,000 queued runs with additional arrivals, ties and repeated session IDs. Record actual plans, selection times and progression of the oldest retries. Check both direct and tick executors. The SQL-string double at `src/agent/queue-unit.test.ts:35-45` cannot prove the selector. Move selector-dependent checks into real database tests. Keep independent result mapping assertions.
- Extend the phase 3 probe with `pnpm exec tsx scripts/measure-booking.ts reminders`. Repeat the F7 single and 25-job workload on both revisions with the real web-role enqueuer, a fixed due set in one home, disjoint visits, inert external scheduler and no worker. Verify the original 37 and 730 statements before comparing. The target is at most 32 and 605 respectively. For 25 the arithmetic is 730 minus 25 redundant transactions of four statements each and 25 exempt aggregates. Expect one sweep, two recovery updates, no usage aggregates, 25 correct links and no dropped checks. Compare elapsed time across five matched fresh samples. The original 410 ms was one observation. Count the HTTP tick separately because `src/agent/runtime/deps.ts:19-24` adds work before dispatch and email.
- Exercise scripts, injected clients, local after-response dispatch and the authenticated route. Preserve job failure waits, quarantine on the third failure, explicit replay, terminal deadline release and guest and host mail behavior. No increased concurrency, extra paid attempts, altered cron or new release check. Twenty-five ready sessions still require at least thirteen ideal two-selection passes if no other consumer participates.
- Apply the additive migration before reader activation. Old workers may ignore the timestamp safely for claiming. Old dispatchers cannot guarantee fair selection. Verify mixed readers and upgrade before claiming the benefit. A rollback must retain the phase 6 compatible mail sender. No production action is part of this phase.

**Stop** · Run the full gate on the combined candidate. Record actual before and after results for F1 through F7, outstanding platform limits and cleanup. No release, push or further workflow is implied.
