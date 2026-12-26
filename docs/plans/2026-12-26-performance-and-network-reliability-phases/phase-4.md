# Phase 4. Recover when the connection drops

[Master plan](../2026-12-26-performance-and-network-reliability.md) · [Local acceptance](../2026-12-26-performance-and-network-reliability.md#local-acceptance) · [Audit](../../research/2026-12-26-performance-and-network-reliability.md)

**Entry** · Phase 3 accepted. **Outcome** · A guest or host knows whether to wait, check a saved result or retry. A previously connected browser has a safe page to return to when a full navigation fails. No database or provider change.

## Open forms

Show a compact localized connectivity hint in `src/app/[locale]/layout.tsx:105-120` through a new client component `src/components/connection-notice.tsx`. An offline event is a hint. Do not disable the site solely on `navigator.onLine`. A return online must never dispatch a form, refresh away edits or announce success. Use a polite live region, with “Connection lost. Keep this page open. Check any recent change before sending it again.” Keep the existing ready and pending labels. Remove the hint on reconnect while keeping unresolved operation guidance.

```text
@ submitFromOpenForm(reviewedInput) -> saved result, rejected input or uncertain result
do:
  1. retain the current editable fields in component memory and prevent a second in-flight submit
  2. on explicit submit use the existing server action and its normal validation
  3. on a definitive response render that result, respecting framework redirects and lost authorization
  4. on rejection of the transport keep the form mounted and identify the server view to check
fail: read failure -> offer repeat of that read, keeping edits
fail: write outcome unknown -> offer Check first, never generate a fresh intent automatically
br: reconnection -> change the notice only, keep the same run or operation identity
```

For an explicit submission still waiting after 10 seconds, add “Still waiting” to its pending state with the readback option below. This proposed threshold matches the existing status request timer at `src/components/runs/run-status-poller.tsx:22`. It never cancels a write, enables a duplicate click or declares failure. Keep the draft open while checking in a separate view. Test a stalled connection without an offline event, a late success and an eventual rejection.

Keep errors local using the existing form pattern at `src/components/host/room-action-form.tsx:22-49`. A client adapter must propagate framework control flow and preserve the original native action on forms that already work before hydration. Avoid a global submit interceptor. Use specific recovery text for existing inline errors. Keep the arrival time and notes at `src/components/guest/guest-invite-form.tsx:436-449` in the parent state above the conditional result at `src/components/guest/guest-invite-form.tsx:213-226`. Clear them on a confirmed change of authority. A read retry may hide choices and reset stale selection or consent. It must not erase text or let a new result silently reuse a different room review. Exercise a failed search during editing and an interrupted final submit separately. At `src/app/[locale]/error.tsx:14-27` the fallback offers a fresh read and explains that a prior change may have completed. Resetting the route cannot replay the mutation.

| Path and owned boundary | Recovery and preservation case |
| --- | --- |
| Invited guest submission and changes, `src/components/guest/guest-invite-form.tsx:301-317`, `src/components/guest/guest-change-form.tsx:21-63` | Keep the current room review, notes and typed change on transport failure. Reopen the current invitation or visit to check progress. If a run ID arrived, use its status. If the result is still ambiguous, ask the host to check before resubmitting. Preserve the explicit cancellation review and keep the distinction between reconfirm and change. |
| Host rooms, policy and listing, `src/components/host/room-action-form.tsx:22-49`, `src/components/host/household-policy-form.tsx:21-43`, `src/components/host/public-listing-settings.tsx:23-45` | Exercise the ledger bindings at `src/components/host/room-ledger.tsx:118-220`, `src/components/host/room-ledger.tsx:237-286` and `src/components/host/room-ledger.tsx:390`. Preserve unsent field values. Show the ledger or saved settings in a fresh read before another change. Keep version conflicts. Creation actions assign new IDs at `src/app/[locale]/(host)/room-actions.ts:111-124` and `src/app/[locale]/(host)/room-actions.ts:166-179`. Never automatically repeat a block, opening or closure. |
| Email settings and memory, `src/app/[locale]/(host)/actions.ts:193-250`, `src/app/[locale]/(host)/settings/page.tsx:43-82`, `src/components/host/memory-panel.tsx:45-83` | Replace log-only errors with explicit localized failure or uncertain completion. Read the stored setting on reload. After interrupted deletion, show that partial deletion is possible, reload remaining records and require explicit Forget again. Report success only when the existing erasure and audit finish. |
| Host memory list, `src/app/[locale]/(host)/memory-data.ts:12-77`, `src/app/[locale]/(host)/guests/page.tsx:24-62` and `src/components/host/memory-panel.tsx:16-28` | Catch a failed paginated read for that party only. Discard its incomplete pages. Display unavailable with a reload action. Keep other parties visible, distinguish genuinely empty from unavailable and preserve disabled-memory behavior. Do not infer full erasure from a missing record. |

**Preservation checks** · Keep the existing capture UUID, history recovery and explicit new submission at `src/components/host/capture-invitation-form.tsx:59-98` and `src/app/[locale]/(host)/capture-history.ts:21-50`. Keep public review bound to the same draft and receipt at `src/components/guest/request-review.tsx:46-90`. Confirm a direct yes after escalation has no effect at `src/core/reconfirmation/apply-guest-answer.ts:26-64`. A guest changing email must check the current preference before another registration. Three registrations can consume the allowance at `src/core/notifications/guest-contact.ts:247-274`. Use the existing hidden-tab pause, bounded status retry and manual check at `src/components/runs/run-status-poller.tsx:77-153` and `src/components/runs/run-status-poller.tsx:204-264`. Preserve direct sign-in and return, sign-out, account switching, assistant consent and post-revocation readback. Test these at the actual routes. The [audit recovery inventory](../../research/2026-12-26-performance-and-network-reliability.md#other-operations-and-recovery-paths) gives the remaining entry points. No API retry policy or assistant action gains a write capability.

## A reload with no network

The existing error component cannot render after the offline browser loses the document. The measured result was three browser errors in three invitation reloads. That example warrants one small navigation fallback. Do not enable the installed experimental retry option. It can repeat server actions on reconnect (`node_modules/next/dist/docs/app/guides/offline-support.md:15-21`).

```text
@ navigate(request) -> unchanged response or static connection instructions
pre: a secure browser previously installed this site's worker and it is active
do:
  1. handle only same-origin GET document navigations on the allowlist below
  2. pass the original Request to fetch once, preserving cookies, redirects and HTTP errors
  3. only on network rejection return a localized static 503 with a manual reload link
br: anything else -> leave the browser in control
```

Use one fixed same-origin file `public/connection.js`, registered once per app load after hydration only in production builds. Use only query-free paths under `/en` or `/es`. Allow the locale root and the exact suffixes `/sign-in`, `/g/[token]`, `/guest`, `/visits`, `/requests`, `/requests/[id]` for UUIDs, `/stays`, `/stays/[handle]`, `/rooms`, `/settings`, `/guests`, `/activity` and `/calendar`. A token or handle occupies one segment. Never echo it. Reject extra segments and encoded separators. Exclude handoff or capability queries, OAuth, email verification and return, sign-out, the calendar feed, run/token queries, APIs, remote assistants, server actions, RSC or prefetch requests, subresources and non-GET traffic. Pass every online response through unmodified, including 401, 403, 404, 500 and redirects.

Supply the fallback from fixed English and Spanish literals. Include a same-document reload link, no external resources, scripts, interpolation, tracking or persistence. Set no-store, no-referrer, nosniff and a restrictive document CSP including denial of framing. Never store requests, URLs, credentials, capabilities, booking data, notes or responses in a cache or offline queue. Keep server CSP and auth unchanged at `src/proxy.ts:13-55`. The file name contains a dot and must return JavaScript without an auth redirect. Do not replace another worker or claim other tabs forcibly. Test updating the same script and retiring it with a pass-through version that unregisters only its own registration. Removing the registration call alone is insufficient for existing clients.

The [MDN registration and scope rules](https://developer.mozilla.org/en-US/docs/Web/API/ServiceWorkerContainer/register), [fetch handling](https://developer.mozilla.org/en-US/docs/Web/API/ServiceWorkerGlobalScope/fetch_event) and [online status guidance](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/onLine) were checked on 26 December 2026. Register the fixed script in a supported secure context. Call `respondWith` synchronously only for eligible requests. If unsupported or registration fails, the open-form protections still work. No promise covers a first offline visit, a lost unsaved draft after reload or committing a shared change while disconnected.

## Acceptance

- Extend `tests/e2e/room-feedback.spec.ts:20`, `tests/e2e/host-view.spec.ts:570`, `tests/e2e/guest-visit-record.spec.ts:87`, `tests/e2e/assistant-consent.spec.ts:96` and related component tests only where behavior changes. For each changed write test offline before send, commit before dropping the reply, reconnect with zero extra mutations and a successful explicit reread. Verify field contents, action count, persisted value and correct next step. Cover an offline hint with a reachable server and a failed fetch with an online hint.
- Replace the silent failure expectations at `src/app/[locale]/(host)/actions.test.ts:77-87` and `src/app/[locale]/(host)/actions.test.ts:164-175` while retaining log and authorization checks. Test partial memory failure on page two plus one successful and one empty party. Check interrupted delete after one batch and after a provider change but before local audit. Exercise the injected external boundary in `src/app/[locale]/(host)/memory-data.test.ts:6` and `src/core/memory/forget.test.ts:15`. Keep successful list ordering, all pages, ownership rejection and disabled mode.
- Add a local production-build check at `scripts/check-offline.ts`. Run `pnpm exec tsx scripts/check-offline.ts` against the isolated TLS server. Use independent clean profiles with and without a worker, wait for an active controller and disconnect at the browser level. Do not mix conflicting network overrides or rely on request interception that an active worker can bypass. Require 3/3 guided invitation reloads and equivalent sign-in and Today cases with working manual recovery. Check all allowlisted route shapes, the excluded routes online and offline, active update, rejection, no private cached responses, correct role after sign-out and no background writes. Recheck phase 1 timing and phase 3 transfer budgets with the worker controlling the page.

**Stop** · Run the full gate. A private fallback, implicit replay, lost edited input in a promised mounted form, or interference with auth, navigation or status polling blocks acceptance.
