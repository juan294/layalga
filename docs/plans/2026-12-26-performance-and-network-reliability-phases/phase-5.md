# Phase 5. Recover the result of a one-time action

[Master plan](../2026-12-26-performance-and-network-reliability.md) · [Local acceptance](../2026-12-26-performance-and-network-reliability.md#local-acceptance) · [Audit](../../research/2026-12-26-performance-and-network-reliability.md)

**Entry** · Phase 4 accepted. **Outcome** · A guest or host who loses a success response can explicitly check or recover that same operation without creating a second resource or reactivating a spent link.

## Boundary

The audit observed a second feed, a verified guest without the return cookie, and a cancelled visit behind an invalid link. A normal reread cannot recover a random URL, issue a verified session from an already consumed link, or authenticate through a revoked invitation. Only these cases need evidence of the original attempt. Use the existing action, secret and transaction boundaries. No new service, universal receipt table or durable browser secret.

On an explicit submit create a fresh 32-byte random value with Web Crypto, hold it only in the mounted form and send it in the POST body. Require canonical encoding and length. Bind each use to its purpose and exact server-authorized operation. A missing attempt on an old client keeps one-shot behavior only when the reviewed target can still be verified. An old guest session cancellation with no bound target must return to a fresh review. A malformed supplied value fails before mutation. Never put this value in URLs, session storage, logs, generic action state, audit text, model inputs or analytics. Never return the previous successful action state to the server. Keep the original value across an uncertain reply. Clear it on definitive outcome, abandoned intent, unmount or a confirmed identity change. A second tab cannot claim the first attempt.

Preserve native form submission, human review and redirects. For the hydrated path add a small local pending and uncertain state to the relevant form. Keep it mounted when a response is lost. Present **Check result** before offering any fresh submission. There is no automatic resend. A failed check means unconfirmed. It never proves that the original POST did nothing.

## Calendar URL

```text
@ issueFeed(currentHost, label, locale, attempt) -> one active subscription URL
do:
  1. resolve current host and home, normalize label, validate locale and attempt
  2. use the existing server secret and a distinct issuance purpose to derive a stable token for this home, creator and attempt
  3. compute the existing validation hash and lock home and host as today
  4. if the hash exists, require active, identical home, creator, label and locale, then return the same URL
  5. otherwise on explicit Issue only, insert one feed and one issuance audit, commit before returning
br: Check result -> lookup only, never create on a miss
fail: mismatched, revoked or missing -> no URL, reread Rooms before any fresh issuance
```

Keep the existing independent HMAC validation domain, random issuance for old callers and unique hash at `src/core/calendar/feed-token.ts:12-29` and `supabase/migrations/20260831083526_agent_first_room_coordination.sql:154-166`. Use unambiguous encoding and the project's existing server token pattern at `docs/security/data-lifecycle.md:35-39`. The label is compared after lookup, never an idempotency key. A deliberate new subscription can reuse the label. Mark the returned secret for immediate copying. After a reload, distinguish active feeds by creation time and a short reference, with explicit revocation by full ID before replacement. Never reconstruct from the feed ID. Keep old subscriptions, ETags, language and cancellation events intact.

Own `src/core/calendar/calendar-feed.ts:42-96`, `src/core/calendar/feed-token.ts:12-29`, `src/app/[locale]/(host)/calendar-actions.ts:20-67`, `src/app/[locale]/(host)/room-data.ts:196-201` and `src/components/host/calendar-feed-controls.tsx:24-70`. Bind the open form to its original host context and reject account changes before another issuance. A failed revocation also needs a fresh list and explicit result. Never revoke by label.

## Verification

Add `supabase/migrations/20261226000100_guest_verification_recovery.sql` with two nullable fields on the existing web-only contact, `verification_attempt_hash` and `verified_return_expires_at`. Match `src/core/db/schema.ts:634-659`. Existing rows default to neither. A spent link cannot distinguish the original submitter from another person. The digest supplies that distinction. Using today's invitation expiry alone could extend a cookie after a stay moves. The timestamp preserves the original maximum. Registration and disable clear both fields on generation change. Never backfill proofs or grant new access. Preserve `supabase/migrations/20260905000500_guest_delivery.sql:41-45`.

```text
@ verifyOrRecover(originalVerification, attempt, explicitOperation) -> original guest session or unavailable
do:
  1. validate purpose, signature, expiry, consent, generation, fingerprint, invitation and live access
  2. for a first Verify POST, retain the conditional unverified update and existing outbox cancellation
  3. commit the digest bound to this verification and attempt, and original return expiry, with verified_at
  4. for a separate Recover POST, require that original verification, matching digest and generation, and age below 15 minutes
  5. revalidate live access and restore the same return capability with its original expiry or fail closed
  6. exchange through the existing httpOnly cookie setter and redirect only on success
fail: old row, denied, expired, changed, disabled or revoked -> no session, no new registration
```

Keep the ordinary verification reader and repeated POST rejection. For both verification POSTs validate the signature first, locate the candidate, take the existing home lock and lock the invitation before the contact. Reread live authority and current time after waiting. Follow the write order at `src/core/notifications/guest-contact.ts:174-189`. Never commit verification against a replaced link or a withdrawn generation. Keep the extra fields out of ordinary reads by replacing the wildcard at `src/core/notifications/guest-contact.ts:143-149` with the required columns. The recovery reader shares live validation but checks verified status and the original proof. No GET verifies a guest. Recompute the digest from the supplied original capability, generation and private attempt under a separate purpose, so even a legacy writer that advances the generation invalidates it. Keep the original cookie cap even if the invitation later gains time. Never relax the current earlier cutoff. Use the same database time source for the bounded recovery check and its tests. The 15 minutes is a proposed recovery window, independent of the existing 24-hour verification and 30-day return limits.

Own `src/core/notifications/guest-contact.ts:79-101`, `src/core/notifications/guest-contact.ts:137-172`, `src/core/notifications/guest-contact.ts:247-335`, `src/app/[locale]/guest/verify/page.tsx:26-56` and `src/app/[locale]/guest/email-actions.ts:91-106`. Preserve `src/lib/auth/guest-email-session.ts:11-27` and `src/app/[locale]/guest/return/route.ts:8-26`. Keep recovery columns out of phase 3 projections. If proof is lost, check email preferences through the original live invitation or a linked account. If neither remains, ask the host for access. Never silently send another verification.

## Guest cancellation

```text
@ cancelAndCheck(reviewedVisit, reviewedDates, explicitConsent, attempt) -> acknowledgement only
do:
  1. on deliberate cancellation reauthorize the live invitation and verify the submitted review under the home lock
  2. cancel, revoke access and retire work using the existing transaction
  3. add only a purpose-bound digest of this attempt and the actual reviewed context to the existing cancellation audit
  4. after a lost reply allow a separate read-only POST with that attempt and original review
  5. match only this guest cancellation, household, invitation, visit or no-visit case, dates and audit age below 15 minutes
br: match -> display cancellation complete, no stay data, session or mutation
fail: no match or uncertain -> no assertion of success, reread any independently authorized view
```

Bind the original server-resolved home and invitation to the initial form and Check. These selectors grant no authority. A session cookie at `src/lib/auth/current-guest.ts:17-33` can change in another tab. The session form currently carries neither identifier. Under the home and invitation locks at `src/core/booking/cancellation.ts:27-60` revalidate the submitted link or current server-read email capability, including expiry, fingerprint, contact generation and consent. Compare the resolved household, invitation and party with the reviewed target. A null visit and dates match many invitations. Reject absent or changed session targets before any write, even on an old page. For an old token form the original link must still resolve to the locked invitation. Keep raw credentials server-side during revalidation. Return distinct changed, denied, no-op and committed results for these forms. Only a new commit or matching Check may confirm this attempt. The proof confirms only the fact of this exact cancellation. A cancelled row alone, a reused old token, another guest's proof, a host cancellation and an already cancelled no-op cannot produce that acknowledgement. Do not copy raw dates into the audit for recovery. Keep existing audit redaction. Avoid an unbounded payload search. Limit the lookup by home, kind, invitation and recent creation time, and check its execution plan. The normal invitation reader continues to reject revoked links.

Own `src/components/guest/cancellation-review.tsx:6-65`, both guest page bindings at `src/app/[locale]/g/[token]/page.tsx:91-101` and `src/app/[locale]/guest/page.tsx:69-80`, their actions at `src/app/[locale]/g/[token]/actions.ts:139-152` and `src/app/[locale]/guest/actions.ts:160-178`, `src/core/booking/guest-actions.ts:211-225` and `src/core/booking/cancellation.ts:20-105`. Keep the new path opt-in for these two guest forms only. The host, My visits, pending invitation and private receipt use their existing independent authority. Test them without a proof. A moved stay requires a fresh review. On proof loss check My visits when linked, otherwise ask the host to confirm. Never infer cancellation from “invalid link”.

## Acceptance

Own the related localized labels, guest and host guidance and `docs/security/data-lifecycle.md:35-53`. Document proof lifetimes, retained digest, legacy denial, fallback and data minimization. Extend the calendar feed integration tests, `src/core/notifications/guest-delivery.integration.test.ts:714-748`, `src/core/booking/cancellation.integration.test.ts:235-307`, `tests/e2e/guest-email.spec.ts:52-95`, `tests/e2e/guest-link.spec.ts:52-65` and Rooms browser coverage.

For each operation exercise pre-send failure, process loss, an independent database observation after HTTP success before dropping the reply, concurrent check, late original reply, altered or missing proof and reload. For verification isolate response cookies from the browser before the reset. Test a changed generation and fingerprint, extended and shortened access, consent withdrawal, exact time boundary and contact role denials. Verify one active feed and one audit, byte-identical recovered URL, old-token compatibility and explicit replacement after revocation. Open invitation A with no visit, change the cookie to invitation B with no visit, then submit A. Neither invitation may change. Repeat with an older form lacking selectors, a withdrawn generation and a replaced link while waiting on the lock. Test zero extra bookings, outbox records, cancellation audits or sessions on denial. Check that Activity, status timelines and agent inputs never reveal proofs. Test an old page against the upgraded schema. A fallback to old code can lose recovery but must never increase authority.

**Stop** · Run the full gate and independent review of the new recovery reads. Any way to revive a revoked capability, extend expiry or confirm someone else's operation blocks acceptance.
