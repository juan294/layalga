# Phase 1. Repeat searches and unfinished questions

[Master plan](../2026-12-26-performance-and-network-reliability.md) · [Local acceptance](../2026-12-26-performance-and-network-reliability.md#local-acceptance) · [Audit](../../research/2026-12-26-performance-and-network-reliability.md)

**Entry** · Owner approval to implement this phase on the accepted local base. No migration. **Outcome** · A guest can correct dates, lose a connection and try again without sending the last answer or losing newer text.

## Make the first failure reproducible

Run `pnpm exec vitest run --maxWorkers=1 --no-file-parallelism src/core/booking/invitations.integration.test.ts`. The booked-link test uses fixed 2026 dates while the token reader compares with database time. The latent January assertions also expire. See `src/core/booking/invitations.integration.test.ts:297-409` and `src/core/booking/invitations.ts:78-92`, `src/core/booking/invitations.ts:308-336`.

Own only that test's date construction. Read the database UTC date once. Choose September 5 in the following year for the fake clock and capture, December 10–15 for the stay and January 10–15 in the next year for the move. Keep the explicit December 22 and January 22 midnight UTC expectations independent of the production helper. Move reissue, shorter and later dates together. Assert a separate expired live token fails, cancellation and revocation still deny access and a shorter stay never cuts the grace period. Force one incorrect expected day and prove the test catches it. Leave production time, global clocks and seed unchanged.

## Keep the result off the wire

The shared client currently passes the server action directly into React. Both routes ignore the previous result. Keep the two-argument action contract for existing bindings. After hydration intercept this form's explicit submit once, prevent its default dispatch and use a local transition with a fresh FormData and the constant empty state. Use the native result only until the first hydrated search. A rendered result must never become the previous-state argument to the next search. Keep the server action form binding for the first native submission and verify the actual delayed-hydration path. Do not fork the search UI, bind results into hidden inputs or raise the body limit.

```text
@ findDates(form, currentCriteria) -> options or a specific error
pre: keep the current token or session authority, locale, criteria and native form constraints
do:
  1. accept one explicit search, snapshot this form and mark the lookup pending
  2. hide the prior choices from review and from the registered booking tool
  3. call the existing route action with the empty initial state and this snapshot
  4. validate the input and resolve live authority on the server
  5. if successful, show results only when their criteria still match the controls
  6. clear pending, restore focus to the results or the actionable error
fail: invalid dates, no match and closed access keep their distinct messages
fail: transport, session service or database failure -> keep inputs, show retry, no selected rooms
br: editing during the request -> keep newer edits and hide the stale answer
```

Keep the separate final booking action and server checks. Retain the reviewed room and overflow consent rules. The two error handlers currently convert some service errors into invalid input. Cover the session lookup outside the current try block as well. A valid response can yield no options. No automatic retry occurs on connection change.

**Owned source** · `src/components/guest/guest-invite-form.tsx:24-118` and `src/components/guest/guest-invite-form.tsx:185-225`, `src/core/booking/guest-actions.ts:33-53` for an unavailable result, `src/app/[locale]/g/[token]/actions.ts:40-60`, `src/app/[locale]/guest/actions.ts:41-65`, and both locale files. Verify the bindings at `src/app/[locale]/g/[token]/page.tsx:131-138` and `src/app/[locale]/guest/page.tsx:87-90`. Keep `src/components/webmcp/guest-registration.tsx:13-57` in sync with what can be selected. A stale tool handle cannot submit a stay. Public GET search, ranking and preference fallback remain controls at `src/core/booking/public-stay-search.ts:103-134` and `src/core/memory/room-preferences.ts:123-174`.

## Keep edits made in flight

```text
@ turn(text, cause, editRevision) -> one exchange or recoverable failure
do:
  1. increment revision on every edit and remember the revision of an explicit typed send
  2. check the current direct Google session before the turn and again on a private status read
  3. on a normal reply append once, keeping the eight-turn limit
  4. clear the composer only for a typed send whose revision has not changed
br: genuine sign-out or rejected identity -> clear protected state and offer sign-in
fail: unavailable Auth or transport -> preserve draft and criteria, offer explicit retry and structured search
```

Use the existing session lookup that distinguishes unavailable from signed out. Add a narrow conversation-facing lookup in `src/lib/auth/verified-requester.ts:1-9`. Preserve the nullable interface for unrelated callers. Keep the verified Google and direct-session checks at `src/lib/auth/verified-guest-email.ts:1-14` and `src/lib/auth/session-user.ts:22-59`. Guard the second check against a change of signed-in account. Bind the first server-verified identity to the receipt lookup for this turn at `src/core/booking/guest-conversation.ts:250-253`. Use it for comparison only. Never accept a requester ID from the composer. Treat unavailable replies before replacing criteria with the action's empty state.

**Owned source** · `src/app/[locale]/stays/conversation-actions.ts:15-33`, `src/core/booking/guest-conversation.ts:29-39` and `src/core/booking/guest-conversation.ts:287-306`, `src/components/guest/guest-conversation.tsx:51-114` and `src/components/guest/guest-conversation.tsx:280-307`. Preserve the verified requester behavior for request actions, private reads, run authorization and structured search. No change to model selection or the tool schema.

## Tests and budget

- Extend `src/components/guest/guest-invite-form.test.tsx:25-86`, the two route action tests, `src/components/guest/guest-conversation.test.tsx:15-46` and `src/lib/auth/session-user.test.ts:93-109`. Drive both invitation routes with real local identities. Reject stale or forged authority. Cover no result, invalid input, delayed hydration, double clicks, expired access, overlap, choice changes, consent and keyboard focus.
- Extend `tests/e2e/guest-link.spec.ts:29`, `tests/e2e/guest-email.spec.ts:100-116`, `tests/e2e/guest-conversation.spec.ts:112-169` and `tests/e2e/webmcp-registration.spec.ts:79`. Hold the first reply while typing “Second question”, then edit A to B to A. Also select a household while text exists. Keep the newer draft in all three cases. Clear an unchanged submitted draft. Inject Auth 429, invalid session, account switch and offline submission separately. Reconnection causes zero POSTs until the person acts.
- Add a small local-only probe at `scripts/measure-invitation.ts`. Use `pnpm exec tsx scripts/measure-invitation.ts` against the isolated production build. Exercise the audit's 1, 7, 30 and 90 options, two rooms and both 20-room fixtures. At every size the second upload must have zero prior room descriptions, recommendations or explanations, and be within 512 bytes of the clean request with the same criteria on that route. Require HTTP 200 on the former 1,620,283-byte failure, the correct visible choice and six web SQL statements on the token fixture. Keep the session measurements separate.
- Run the exact 90 → 1 → 1 sequence on both revisions. Use three fresh Chromium contexts per revision, 200 ms latency, 200,000 B/s down, 32,000 B/s up, no CPU throttle, preference fallback, two adults, one night from 1 February 2027, no pets or children. If the date is no longer available, shift both revisions to identical future dates and publish the new baseline. Measure click through visible choice. For the original 2,089 ms median the 5× budget is 417.8 ms. Require the candidate median at or below one fifth of the matched baseline. Report individual trials, same-day repeats, unthrottled control and Spanish mobile WebKit body sizes. Run the reverse comparison order to expose warming. Never pool production with development or provider timings.

**Stop** · Run the full local gate. Hold acceptance if the upload reduction, outcome, controls or relative budget fail. An incomparable environment needs a matched rerun. Record the evidence before phase 2.
