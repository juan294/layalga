# Phase 3. Load less and keep booking checks

[Master plan](../2026-12-26-performance-and-network-reliability.md) · [Local acceptance](../2026-12-26-performance-and-network-reliability.md#local-acceptance) · [Audit](../../research/2026-12-26-performance-and-network-reliability.md)

**Entry** · Phase 2 accepted. **Outcome** · The invitation, Today, visits and status views do less work for exactly the same data. The normal confirmation path writes one durable chase job without asking a disabled scheduler to create it again. No schema change.

## 1. Load only the selected photograph

Change `src/components/host/today-hero.tsx:9-36` and `src/components/host/today-hero.module.css:1-34`. Render one visible picture from the supplied season, preserving the WebP source, JPEG fallback, empty alt, crop, veil, dimensions, stamp and text. Remove the unused opacity switch. Do not select again in the browser. The household date drives `src/app/[locale]/(host)/page.tsx:250-259` and `src/components/guest/guest-shell.tsx:50-62`. A QA palette override in `src/components/season-sync.tsx:16-43` has a separate purpose. Sign-in remains the single-image control at `src/app/[locale]/sign-in/postcard-art.tsx:15-32`.

Extend the phase 1 production probe and visual browser cases. For the same cold winter invitation, require one house image, zero hidden seasonal transfers and at least 266,442 fewer encoded house-image bytes against the four original files. The winter file was 95,980 bytes. Compare total transfer, largest contentful paint and form readiness on three fresh sessions and reloads. Report medians and individual values against 693,446 cold bytes and 3,911 ms. Investigate any repeatable regression before accepting. Assert one correct source for every season on both guest routes and Today, including a household date boundary. Check desktop, narrow WebKit, both locales, sign-in, missing WebP support and the palette override.

## 2. Bound My visits reads

Keep these measurements reproducible with one focused local script, `scripts/measure-booking.ts`. Run `pnpm exec tsx scripts/measure-booking.ts visits` and repeat with `delivery`, `receipts` and `confirm` for their respective sections. Collect the baseline before editing each path. Use the same probe on both revisions and refuse any target outside the verified disposable stack. Do not add a benchmarking dependency.

```text
@ listAccountEmailState(verifiedAccount, now) -> ordered invitation controls
do:
  1. restrict invitations to this account and household-party join, then apply existing eligibility and 100-row limit
  2. preserve unavailable controls for an invitation without a live token, with no contact fields
  3. left join the contact by home, party and invitation, then the latest delivery of this generation
  4. project only the existing display state and address, once per control
  5. pass this checked server result to the renderer, still authorizing every submitted change afresh
fail: failed read -> show unavailable, never manufacture no contact
```

Own `src/components/guest/account-email-preferences.tsx:20-47`, `src/components/guest/guest-email-preferences.tsx:16-86` and `src/core/notifications/guest-contact.ts:174-229`. Replace the existing account list read with one scoped query including the delivery lookup. Keep the existing order by invitation creation and the independent pending and visit limits. Preserve a whole row for each eligible invitation even without a contact. Use the same state projection for both paths. Distinguish missing, disabled, unverified, enabled, definite failure and unknown verification delivery. Order latest by creation then ID. Keep email, feedback and verified Google address attached to the right invitation. Never hydrate the client with a map of other contacts.

The token and guest session still use the single-authority path. Do not allow POST data to supply state or bypass `src/lib/auth/guest-contact-authority.ts:21-45`. Exercise both caller types and `src/app/[locale]/visits/page.tsx:31-36`, `src/app/[locale]/visits/page.tsx:89-111`. Include two accounts, duplicate family names, a removed claim, revocation, expired and cancelled invitations, missing token, two generations, newest failure versus older success, and reversed statuses. Compare the rendered controls and an independently seeded expected state with email enabled locally through an inert boundary and disabled.

**Budget** · Use the audit's one account, one party and zero visits. After a warm-up, take five authenticated gzip GETs at 0, 1, 5, 20, 100 and 101 invitations. Include 20 and 100 with every contact verified. Hold at most six web statements on this fixture, versus 45, 65, 205 and 305 for the high-count cases. Require min(N,100) eligible controls with matching labels and feedback. Confirm ownership again after the page is open. Record decoded bytes and HTTP medians separately. A smaller result caused by omitted controls fails.

## 3. Bound the delivery and receipt readers

- In `src/components/host/guest-delivery-panel.tsx:21-44` pass only the visible visit IDs to `src/core/notifications/guest-outbox.ts:317-349`. Keep home and noncancelled predicates. Filter before the delivery join, skip the query for an empty list and preserve the original order in the renderer. Keep an unfiltered call available to existing non-panel tests. Test cancellation between reads. Omit a vanished fact from this render. Only a returned fact can report no contact. Cover the current fallback at `src/components/host/guest-delivery-panel.tsx:54-66`.
- In `src/core/booking/stay-requests.ts:169-188` and `src/core/booking/stay-requests.ts:222-235` add an internal bounded requester read. Apply SQL LIMIT after ownership, expiration and pending-first sort. Use 21 for the 20-item assistant plus its truncation check at `src/mcp/tools.ts:50-56` and `src/mcp/projections.ts:94-108`. Use 20 for `src/core/booking/guest-conversation.ts:35-38`. Keep defensive output limits. Only server code chooses the bound. The existing website list, single receipt, host inbox, withdrawal, review replay and existence check keep their original scopes. In particular `src/app/[locale]/requests/page.tsx:34-57` must still show all 200 links. Keep expiration inside the transaction even for rows beyond the returned page.

Run the four original scale points, with the smaller of half the visits and 50 in the future. Compare seven warm plans after one discarded execution with the audit's role, distribution and EXPLAIN options. Require at most 50 delivery facts at 500 and 1,000 visits, with matching IDs, and no change to the zero case. Also populate real contact generations and mixed delivery states. Test 0, 19, 20, 21 and 200 receipts with tied dates, pending, expired, withdrawn and confirmed records across owners. Observe the rows returned by SQL before projection. At 21 require assistant truncation, at 20 require false. Test actual chat, MCP and web outputs, including equal first 20 and no notes or contact data in assistant responses.

## 4. Avoid a second scheduling transaction

```text
@ confirm(host, reviewedVersion, exactSelection) -> durable decision
do:
  1. keep the original lock, caller, version, terms, capacity, consent and savepoint checks
  2. persist the hold, confirmed visit, access extension, chase job, receipt and audit, then commit
  3. if the committed plan already has its job and the scheduler is the built-in no-op, return the receipt
  4. otherwise keep cancellation and synchronization outside the transaction
fail: external scheduling failure -> keep the existing durable job and warning
br: lost reply -> replay the same version and answer, returning the original visit
```

Limit the fast path to `src/core/booking/decide-stay-request.ts:277-297`. Use the concrete no-op supplied by `src/agent/scheduler/index.ts:114-137` or the built-in singleton at `src/core/reconfirmation/jobs.ts:88-93`. Retain the slow path for custom schedulers and any pending external cancellations. Make no change to general scheduling, confirmation, reschedule or cancellation callers. The job exists at `src/core/booking/holds.ts:945-978` before `src/core/booking/holds.ts:981-999` reaches `src/core/reconfirmation/jobs.ts:119-157` and `src/core/reconfirmation/jobs.ts:847-880`. Never skip the in-transaction insert.

**Budget** · Repeat the paired no-delay and 20 ms per PostgreSQL response chunk experiments from F4. One warm-up, five independent homes per condition, 1–4 March 2027, one room, two adults, no external scheduler. Record individual times, medians and counted statements. Require at least the redundant six-statement second transaction to disappear, at most 48 versus 54 calls, with one active chase and the same due time. Compare against 71.69 and 2,193.29 ms. Report actual gain. The delay models a database connection. Preserve the existing five-call replay ceiling in the matched fixture.

## Acceptance

Extend `src/core/notifications/guest-delivery.integration.test.ts:98-112`, `src/core/booking/stay-requests.integration.test.ts:152-164`, `src/core/booking/stay-decision-races.integration.test.ts:87-121`, the MCP endpoint and projection tests, and `tests/e2e/stay-request.spec.ts:128-151` and `tests/e2e/stay-decision.spec.ts:97-146`. For both guest send and host confirm read committed IDs independently before dropping HTTP 200. Retry and reload with exactly one request and one visit. Preserve stale version, concurrent last room, changed terms, decline, cross-home denial, changed-key content, no-script withdrawal and time-zone boundaries. Keep the custom scheduler tests at `src/core/booking/holds.concurrency.test.ts:287-349` and the real self-service probe at `scripts/self-service-booking-probe.ts:118-129`.

**Stop** · Run the full gate. Block on an authorization, data, rendering or job difference, even with faster timings.
