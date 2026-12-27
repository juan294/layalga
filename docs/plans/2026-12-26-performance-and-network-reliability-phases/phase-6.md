# Phase 6. Give each host email one sender

[Master plan](../2026-12-26-performance-and-network-reliability.md) · [Local acceptance](../2026-12-26-performance-and-network-reliability.md#local-acceptance) · [Audit](../../research/2026-12-26-performance-and-network-reliability.md)

**Entry** · Phase 5 accepted. **Outcome** · Overlapping requests cannot send the same retry together. A delayed failure cannot overwrite acceptance. The host can act on the original in-app item even if delivery is uncertain.

## State in the existing outbox

At `src/core/notifications/email-outbox.ts:384-406` two dispatchers can both reclaim an old row. The terminal writes at `src/core/notifications/email-outbox.ts:325-338` use ID alone. The unique source key protects only the initial insert. Changing `created_at` would move the 90-day deletion boundary at `supabase/migrations/20261015084815_drop_demo_schema.sql:185-187`.

Add `supabase/migrations/20261226000200_host_ping_attempts.sql` and mirror it at `src/core/db/schema.ts:585-616`. Keep the existing unique key, immutable creation time, grants and RLS from `supabase/migrations/20260904000100_host_email_pings.sql:7-32` and `supabase/migrations/20260904000100_host_email_pings.sql:44-62`. Add a nonnegative attempt count defaulting to zero for legacy rows and a nullable next-action timestamp. Use the monotone attempt number to identify the owner of the current attempt. Expand the status check. New in-flight states must not match the old sender's `sending` or `failed` retry predicate.

| Status | Meaning and only automatic exit |
| --- | --- |
| `reserved` | No send has begun. Only this attempt can authorize. After five minutes an abandoned reservation is eligible for a new attempt within the cap. |
| `dispatching` | Authorization committed. The network may already have accepted the send. Resolve the matching response or mark unknown after five minutes. Never reclaim for a second send. |
| `retryable` | Proven no send or explicit rejection. Next attempt after five minutes for the first failure, ten for the second. |
| `sent` | Provider acceptance recorded. No retry. |
| `unknown` | Timeout, missing acknowledgement, lost acceptance write or abandoned authorized send. No automatic retry. A matching late acceptance can establish sent. |
| `exhausted` | Three reservations consumed with no confirmed send. Stop. An obsolete source keeps the existing terminal obsolete marker. |

## Ordered work

```text
@ dispatchHostMail(clock, sender) -> accepted and skipped counts
pre: email is enabled, this is a web runtime, no database lock crosses the provider call
do:
  1. resolve expired authorizations as unknown and exhausted reservations as terminal
  2. select up to 25 due, still eligible source and host pairs in deterministic oldest-due order
  3. compute the localized subject, insert reserved at attempt 1 or advance a due row with expected attempt and status
  4. if no row returned, skip without rendering the body or sending
  5. render the body, then lock, recheck eligibility and authorize this reservation in one short transaction
  6. commit dispatching before one provider call
  7. persist outcome only for that ID, attempt and allowed prior state, checking the affected row
fail: before authorization -> retry only if safe and still eligible, or retire obsolete work
fail: explicit EmailNotSentError -> schedule within cap, else exhausted
fail: ambiguous transport or database response -> do not send again, recover the stored state
```

Own the selector, reservation, finalization and rendering order at `src/core/notifications/email-outbox.ts:72-238` and `src/core/notifications/email-outbox.ts:245-406`. The subject is required even for a reservation at `supabase/migrations/20260904000100_host_email_pings.sql:14-16`. Share the existing localized subject selection at `src/core/notifications/email-outbox.ts:455-534` with the renderer. Store the exact subject at authorization. Exclude terminal and not-yet-due rows **before** limiting. Recheck a specific reservation independently of the due-list filter. Limit by source, host and home, and compare the selected address with the stored one. Recheck pending decision, live escalation or pending stay, withdrawal, home-local arrival, opt-out and deterministic recipient. Use current time per attempt, not the beginning of a long batch. Recheck the lease while authorizing. Only an observed successful transition can start a send. No recovery path may call the provider after an ambiguous authorization result.

Own the settings upsert at `src/app/[locale]/(host)/actions.ts:193-214` as well. Serialize the upsert and authorization with the same existing household advisory lock at `src/core/booking/holds.ts:593-598`, then lock the authenticated or targeted host row in that home. The setting can be absent, so locking only a settings row cannot work. For authorization lock the relevant decision, escalated visit or stay request before the ping. Reread eligibility after waiting, including opt-out, current address and render inputs. Retire a stale recipient or obsolete source. If only content changed, leave it safely unsent for a fresh render within the cap. Change exactly the live reservation to `dispatching` and commit. Rendering and provider I/O stay outside the transaction. Preserve phase 4 feedback on conflict or error.

Keep the provider classifier at `src/core/notifications/ses-client.ts:17-52` and `src/core/notifications/ses-client.ts:96-104`. A generic exception is ambiguous. A database error while saving an accepted message ID is not a provider rejection. Restrict failure transitions to the active dispatch. Losing a conditional update cannot increment sent. Count skipped for selected attempts that lost ownership or became obsolete. Already settled rows no longer enter a batch or count as skipped. Preserve callers' safe return and error isolation.

For sources that may remain open longer than the 90-day ping retention, do not first issue or recreate a notification at age 90 days or later. Respect the earlier seven-day decision cutoff. Preserve the underlying in-app item regardless of email age. This deliberately forgoes a very late first alert rather than treating a deleted marker as permission to send again. Check source timestamps on all three branches and align synthetic source dates with the test clock.

## Readers, recovery and rollout

- Tick, Today and submitted or replayed stay requests share one dispatch contract at `src/app/api/ticks/route.ts:31-32`, `src/app/[locale]/(host)/page.tsx:72-74` and `src/app/[locale]/requests/actions.ts:110-128`. Leave these entry points enabled. No email failure rolls back a booking. Keep the host's decision, pending request or escalation visible. Show the current host a short warning on Today when an actionable item has uncertain or exhausted host delivery. Read only this host and home, with no address, content or other recipient exposed. Fold the existence check into the existing host status read at `src/app/[locale]/(host)/hub-status.ts:35-72`. A resolved source no longer needs the warning. Update both locales and the host guide.
- Old sent and obsolete rows stay terminal. Treat unclassified legacy sending and failed rows as possibly sent. After old senders have drained, show uncertainty without reclaiming them. Never relabel a live legacy writer's work in flight. Existing web versions can still reclaim prior legacy rows. Any later deployment must expand first and retire old web dispatchers before certifying exclusivity. An older reader cannot process new retry states. Roll forward with a compatible sender if recovery is needed. No grant to the agent. Guest consent, attempts and notices remain independent at `src/core/notifications/guest-outbox.ts:180-246`.
- Keep host subscription settings scoped to the current host. A pre-send opt-out must prevent authorization. A later opt-out cannot recall a send that was already authorized. Document that uncertainty is safer than promising exactly-once delivery.

## Acceptance

Extend `src/core/notifications/email-outbox.integration.test.ts:151-205` and `src/core/notifications/email-outbox.integration.test.ts:226-315`. Preserve the failure test with an explicit definitive rejection and add a distinct plain-error case. Replace the old repeated-scan skipped-count expectation with zero selected settled rows, no new renders and no sends. Keep the obsolete recheck case, actual stored states and opt-out assertions.

1. With one due retry, start two dispatchers and hold the winning sender. Require one outbound call and one successful finalization. Simulate an older attempt's final writes against a later sent row. Both affect zero rows. Kill an unissued reservation, reclaim after five minutes and prove its former owner cannot authorize.
2. Test timeout, missing message ID, send accepted before persistence failure, timeout after authorization, late acceptance and restart at each boundary. Count calls and stored results at minutes 4, 5, 6, 14 and 15 and beyond the cap. An unknown attempt causes zero further sends. Check the warning, the in-app action and its removal for all source kinds.
3. Start with no settings row. On two connections, pause after selection, commit the first opt-out, then authorize. Require no provider call. Reverse the order, verify the setting waits for authorization only, and allow the one authorized attempt to finish. Repeat with an existing setting and with each source closing before authorization. Check the non-null subject and exact final text on an upgraded database. Adapt the settings assertion at `src/app/[locale]/(host)/actions.test.ts:70` to the transaction.
4. Put 100 settled rows ahead of 26 eligible recipients. Expect 25 then one unique attempts without starvation. Exercise legacy statuses, age just below and at 90 days, marker deletion, duplicate addresses, changed address, opt-out, cancellation between selection and authorization and guest sender isolation. Use an injected sender with no live recipient. Test the actual web role, retention and denied roles.

**Stop** · Run the full gate. Ambiguous automatic resend, cross-host disclosure, active legacy overlap in an acceptance fixture or a stale write changing a newer result blocks acceptance.
