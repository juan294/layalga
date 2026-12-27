# Implementation record for performance and network reliability

[2026-12-26-performance-and-network-reliability.md](2026-12-26-performance-and-network-reliability.md) and its seven linked phases were approved together for continuous local implementation, verification, integration into develop and removal of the task worktree. No external actions were authorized. Start at `2647fd25b0be4e4b3b5613cbb34ed14ba7776713` on develop. The coordinator owns `perf/network-recovery` at `/Users/juan/code/layalga-perf-2647fd2` and all integration. The optional `.rpi/project/rpi-implement.md` overlay was absent. No overrides applied.

Private checks and the disposable stack receipt live under `docs/agents/perf-2647fd2/` in the primary checkout. The project is `layalgaperf2647`, with API 56621 and PostgreSQL 56622. No inherited resources are part of the task. The local Supabase CLI 3.8 rejected an extra local flag. The documented `pnpm run db:reset` targeted loopback and applied 38 migrations. I verified the replacement database container and volume.

## Deviations

- Phase 1. The first local build ran with memory off. Its 90-option correction sent 58,333 bytes instead of 59,053. The status text differs by eight bytes per option. Use the same unavailable preference path as the audit in both builds, with the local production model deliberately unconfigured and no network provider. Keep the off sample as a separate control. A short room label also differed from the audit fixture. Compare like inputs.
- Phase 1. A native submission while scripts were held left a serialized room list in React's hidden action fields. The next search initially failed the wire assertion. Discard these fields as well as the previous result. Restoring validated controls after native submission also prevents a valid answer from being hidden. The authentication tests use the real session lookup through `src/app/[locale]/stays/actions.test.ts:178-235`. Existing 429 coverage at `src/lib/auth/session-user.test.ts:93-109` stays in place. The browser test uses a simulated WebMCP registration and a real booking form. Native browser support for that draft API is unverified.
- Phase 2. A worker can lose its claim before it handles an error. For a saved host decision only the current worker can release it. The first full run showed that this rule stranded a reminder when the deadline sweeper had already failed its run. Restore the separate reminder check at `src/agent/run-task.ts:473-480`. The reviewer approved the correction. Check the narrower race between reading that failed run and a new claim on the same job in phase 7.
- Phase 3. My visits must include only still-eligible invitations. PostgreSQL refused a missing token with a live expiry (23514) under `supabase/migrations/20260831001100_secure_invitation_identity.sql:31-34`. The later change at `supabase/migrations/20260831001400_retention_link_lifecycle_compat.sql:1-5` only drops the default. Keep the existing expiry filter. A null pair stays out of the list and cannot displace a live invitation. An unavailable row has no contact details or form.
- Phase 3. The first visits probe signed in as a host and did four base reads. A local verified requester exercises the additional history check at `src/app/[locale]/layout.tsx:91-93` and matches the five-read baseline. Next.js sometimes streams a template inside a control. Check text in the completed DOM. A mixed working directory in an early history probe left an idle pool after fixture cleanup. I ended that task process and repeated the comparisons using only one checkout per process.
- Phase 3. The server time zone changed the photo at a seasonal boundary. In Los Angeles a Madrid spring midnight selected winter. Test and compute the season from the household's calendar month and day. The first narrow WebKit captures showed the stamp over a dark tree. Extend the existing veil under narrow text at `src/components/host/today-hero.module.css:78`. A typecheck caught an invalid scheduler constructor narrowing. Check the concrete prototype and method before using the fast path.
- Phase 4. A room change can affect a future month. A fresh check now opens the submitted month at `src/app/[locale]/(host)/rooms/page.tsx:32-41`. A stale proposal returns a conflict. Bind session actions to the invitation shown at `src/app/[locale]/guest/page.tsx:58-99` before continuing with cancellation in phase 5. A second tab could otherwise change the active invitation.
- Phase 4. Review reproduced editable inputs during a slow save, another enabled email registration after an unknown result and an unusable email check after session revocation. Protect the pending fields, require a fresh registration view, link to the account invitation fragment and explain original invitation, My visits and host recovery. A static test first assumed a particular React attribute order. Check the named input regardless of order. Corrected the read-only database test's boolean option after typecheck.
- Phase 4. Chromium rejected the self-signed worker script even with the page's TLS exception. The check uses a fresh process with a certificate exception confined to local fixtures. Use direct assignment in its rejected-registration probe to avoid the TypeScript runner's helper in the browser. The page reported 79,436 decoded bytes for the controlled navigation. `scripts/measure-invitation.ts:249-268` replaces the page's document transfer value with the worker's approximately 25,800-byte network measurement. Neither registration nor the asset cache is preinstalled on first visit.
- Phase 5. A driver-level expiry test failed because application timestamps arrived as text. Normalize both representations before comparing expiry or displaying feed time. The cancellation audit had stored JSON as a string. Write a JSON object for new events and leave old events unclaimable. The old timeline projection test initially expected a cancellation event, but its explicit whitelist already excludes the entire event.
- Phase 5. Native calendar submission stalled until the action binding moved to the server. Review reproduced a mixed check and revocation, stale issuance after account changes and a missing native replacement path. Separate the forms, lock on changed identity and provide a fresh Rooms read. Native revocation can itself return a fresh form. Test replacement in either case and reject any echo of the old URL. Disable tracing on private guest submissions. Visual review also found misleading instructions to keep a stay after submitting cancellation. Hide that hint on submission and keep the check and alternate link distinct on small screens.
- Phase 5. ESLint includes the private screenshot probe. Replaced its untyped parameter with Playwright's Locator type. The tracked candidate and product inputs did not change. Record the initial lint failure with the sequential lint repeat.
- Phase 6. Locking a host for update while a decision writer held its source produced a PostgreSQL wait cycle. The answer's foreign key needed key-share access. Use `FOR NO KEY UPDATE` on that host after the shared advisory lock at `src/core/notifications/host-email-settings.ts:6-19`. The decision can finish first and suppress delivery. No locks remain while waiting for the provider.
- Phase 6. Use `exhausted` with `ObsoleteNotification` so retired messages never match a legacy retry. A first delivery due at source creation precedes a later retry. The withdrawal test now verifies both actual recipients and terminal states. A test proxy initially used the wrong transaction overload. Type it with the real callback.
- Phase 6. The original sender and Today could both surface a prior escalation after rescheduling the same visit. Review reproduced two calls and an obsolete warning. Require a notification from the current reconfirmation cycle in both reads, stop at household-local departure and verify that the cancellation fixture is eligible before cancelling it. Review also required contention before reservation. Added the blocked two-session case alongside the late-receipt case.
- Phase 7. A live lease fixture used a fixed September date for operational time. At the December database clock it was months past expiry. Set the claim and four-minute deadline from PostgreSQL while leaving the household clock in September. The first delivery fixture lacked a notification step, then tried to read a link cleared at completion. Use the existing scripted tick model and match completed runs by persisted job ID.
- Phase 7. Two separate attempts can use the same run ID. The first repair read the job claim too late. A lost authority read left work waiting for the ten-minute job lease. A second reproduction let an earlier execution release a failed replacement within the same job claim. Return the linked token and execution count in the existing worker claim. Require both at failure release and lock the failed row. The focused typecheck also caught a string in a test connection option. The corrected boolean passed.
- Phase 7. The first review run returned no report. A fresh reviewer found a worker could claim a committed run before its job link existed and a standalone restart could reuse both claim token and execution count. Both tests failed on `4903953c`. Move the same link update into admission for both runtime clients. Include the precise database availability timestamp in the release check. The fallback link is for injected enqueuers that own persistence. They cannot provide that atomicity unless they use the transaction callback.

## Phase 1. Searches and unfinished questions

The coordinator owns the invitation, measurement and integration work. The interactions worker owned the conversation, requester and their tests. The base is `2647fd2`. The independently reviewed source tree is `df6195865194b45b23f543d4d26353cf0b099014`. This record identifies the source before its notes. All phases use the same local-only port override recorded in the dispatch check. Next.js generated an unrelated upgrade reminder during development. I excluded that generated text.

- The original invitation test failed on the December grace date. In the clean export, changing the expected December 22 to December 23 with `sed -i '' 's/}-12-22T/}-12-23T/' src/core/booking/invitations.integration.test.ts` made the corrected test fail. Restoring the expectation passed all seven tests. Production time is unchanged. See `src/core/booking/invitations.integration.test.ts:297-418`.
- The unmodified form posted recommendations a second time. The old composer erased the second question. Before repair the turn tests also reproduced a 429 treated as sign-out and private status after an account change. The four conversation suites passed 79 tests after the change. The combined eight suites passed 105 on rerun after one local database role test exceeded five seconds. No timeout or coverage threshold changed.
- Independent review found a late empty result stealing focus, a retained tool changing a second selection, an insufficient measurement control and a native post losing an edited party size. I reproduced each behavioral defect. The test for native focus initially selected two headings. It now addresses the exact rooms heading. Five focused production-build browser cases passed, as did 29 tests covering native result fields, service errors and preserved authority. The reviewer approved the corrected source.
- Simplification retained one six-field projection for success and recoverable errors at `src/core/booking/guest-action-input.ts:17-27`. Draft ownership depends on edit revision at `src/components/guest/guest-conversation.tsx:69-76`. The empty options array stays stable between unrelated renders, and tool cleanup invalidates retained handles at `src/components/webmcp/guest-registration.tsx:18-46`. The local transition in `src/components/guest/guest-invite-form.tsx:124-152` makes one explicit request. Reconnection made none.

### Local invitation measurement

Node 24.22.3, pnpm 11.22.0 and Next.js 16.5.0. Use the same synthetic household shape and unavailable preference path on both builds. `scripts/measure-invitation.ts:20-186` uses 1 February 2027, two adults, one night and 90 → 1 → 1. A fresh load then measures one day on the same route. Run `MEASURE_LOCAL=1 pnpm exec tsx scripts/measure-invitation.ts` on the isolated stack with the local production server and TLS relay. Add `--baseline` for the unmodified export. Reverse order with `--timing`. The long cases returned 500 on the old build, so their times measure rejection only. All candidate selections must match the requested stay, return 200 and carry no prior descriptions, recommendations or explanations.

| Route, rooms and initial choices | Old bytes | New bytes | Clean bytes | Old ms without throttling | New ms without throttling |
| --- | ---: | ---: | ---: | ---: | ---: |
| link two 1 | 2271 | 1000 | 1000 | 69 | 61 |
| link two 7 | 6099 | 1000 | 1000 | 70 | 59 |
| link two 30 | 20773 | 1000 | 1000 | 72 | 55 |
| link two 90 | 59053 | 1000 | 1000 | 75 | 48 |
| link short 90 | 426883 | 1000 | 1000 | 102 | 49 |
| link long 90 | 1620283 | 1000 | 1000 | 78 | 47 |
| session short 90 | 426745 | 862 | 862 | 105 | 86 |
| session long 90 | 1620145 | 862 | 862 | 71 | 50 |
| mobile two 90 | 59053 | 1000 | 1000 | 85 | 65 |

All corrections matched the clean request. The token cases used six top-level statements under the web role, including transaction control. Email sessions also used six. The mobile sample used Spanish on WebKit through loopback TLS. I checked the offline form on desktop and mobile in English and Spanish. Both keep all controls visible and put the retry guidance directly after the button without clipping.

At 200 ms latency, 200,000 B/s down and 32,000 B/s up, three fresh Chromium contexts yielded the following click-to-visible times. The 417.8 ms absolute budget and one-fifth relative budget both passed.

| Order | Old correction ms | New correction ms | Old one-day repeat ms | New one-day repeat ms | Median improvement |
| --- | --- | --- | --- | --- | --- |
| Old first | 2163, 2142, 2138 | 311, 324, 311 | 346, 363, 358 | 296, 306, 310 | 2142 to 311 ms, 6.89× |
| New first | 2152, 2147, 2125 | 316, 304, 314 | 330, 350, 355 | 319, 333, 319 | 2147 to 314 ms, 6.84× |

The first sample of the intermediate build reached 315 ms. The table uses the corrected native search implementation. The five focused cases and measurements used the production build at `d311ea81`, identical to the reviewed code except for a test locator. No production service was contacted.

- [x] Phase 1 gate. Bootstrap, typecheck, lint, 1,733 tests, 1,308 unit coverage tests, 83 browser cases (76 Chromium and seven mobile WebKit), build, agent bundle and ten local probe steps passed in order. Unit coverage was 57.52% statements, 54.82% branches, 59.80% functions and 58.66% lines. Lint retained the unrelated unused directive warning at `src/agent/test-support/interrupted-model.ts:11`. The private dispatch record validated. Continue with saved host decisions on the same isolated stack.

## Phase 2. Saved decisions and interrupted workers

Base `beb3637`. The interactions worker owned the host controls, actions and browser cases. The durability worker owned the initial worker transitions and tests. The coordinator integrated the worker and owned admission, saved answers, card reads and verification. The final reviewed source tree is `d0ad8d214847909bbdfe5e19ff4e1a2d9e1c49b6`.

- The original admission path accepted a changed note and gave different locales separate work. The original decision summary also used the language of the retry. Preserve the first answer, host, note, timestamp and stored language. Resolve the whole response set at `src/core/decisions/resume.ts:32-132`. The card query at `src/core/decisions/host-decision.ts:90` used one statement for zero or one pending row and two for both one and 30 saved answers. A failed run can restart in place only with proof that invocation never began. Three such attempts exhaust the key.
- The worker now validates the saved answer, locks in the same order and checks ownership at claim and audit at `src/agent/resume-worker.ts:7-70`. A blocked decision outlived its lease in the first test. The update now checks the deadline after the wait. I checked the review findings on retained queue entries, locale, missing history and run links. Reuse one evidence reader for admission, cards and legacy worker claims. Batch decision writes and keep the provider call outside the lock. A lost claim cannot release another worker's decision.
- For a negative control I used an isolated copy with the corrected fixture at `src/agent/interrupt-resume.test.ts:253-501` and `git show 214a777b93f3a190583210bc0ef27c202a37c791:src/agent/resume-worker.ts > src/agent/resume-worker.ts`. With `node node_modules/vitest/vitest.mjs run --maxWorkers=1 --no-file-parallelism src/agent/interrupt-resume.test.ts -t 'legacy queue'` the old worker invoked the model twice after a committed hold. Restoring the current worker produced one invocation. Two earlier malformed fixture attempts provided no proof.
- On a real local reload after 30 completed attempts the deciding host could recover once. Two tabs and a lost redirect preserved one request, one claim and one completed run at `tests/e2e/host-view.spec.ts:416-530`. A different household could read neither the page nor the API result. The English and Spanish recovery controls fit at 390 and 1280 pixels. The retry card identifies the saved choice. The review card exposes the reference and gives the host a way to check the outcome.

- The first full run caught a stranded reconfirmation job at `src/core/reconfirmation/jobs.test.ts:181-196`. After the repair all 96 targeted tests passed, including a running replacement and a dead run. A separate Settings navigation at `tests/e2e/host-view.spec.ts:686-694` was interrupted during a cold development compilation. The unchanged scenario passed three consecutive focused runs. No retries or timeout changes were added to the suite.

- [x] Phase 2 gate. Bootstrap, typecheck, lint, 1,779 tests, 1,325 unit coverage tests, 85 browser cases (78 Chromium and 7 mobile WebKit), build, agent bundle and 10 local probe steps passed in order. Unit coverage was 56.97% statements, 54.16% branches, 59.01% functions and 58.22% lines. The private dispatch record validated. Continue with the booking measurements.

## Phase 3. Page reads and booking costs

Base `e247e3f`. The interactions worker owned the household photograph and My visits. The durability worker owned confirmation scheduling and the lost-reply browser cases. The coordinator owned the delivery panel, bounded receipts, measurement, mobile contrast and integration.

- The original code loaded all four pictures and issued separate SQL for each contact. The new image and contact cases failed before the change. The batch at `src/core/notifications/guest-contact.ts:228-268` scopes by the verified account, home, party, invitation and generation. It uses the same server-side display state as an individual invitation. Tests cover local enabled and disabled email, authority lost after the page opened, different households, tie order, revocation and no contact.
- The initial delivery test returned a row for an empty selection. A separate panel test reported a contact for a visit that had just been cancelled. Filter by the IDs displayed and skip facts that disappeared at `src/components/host/guest-delivery-panel.tsx:39-73`. The first receipt test returned 200 records for a 20-item chat response. Keep expiration inside the transaction, then limit the ordered SQL only for those two assistant callers at `src/core/booking/stay-requests.ts:169-189`.
- In the isolated export, `sed -i '' 's/listRequests(access.userId, 21)/listRequests(access.userId, 20)/' src/mcp/tools.ts` broke the live protocol test. `node node_modules/vitest/vitest.mjs run --maxWorkers=1 --no-file-parallelism src/mcp/endpoint.integration.test.ts -t 'signals truncation'` reported false for 21 rows. Restoring the original file passed.
- The original no-op scheduler touched the chase row after commit. A test compared row versions against the confirmed visit at `src/core/booking/stay-decision-races.integration.test.ts:130-177`. The repair at `src/core/booking/decide-stay-request.ts:283-304` leaves a committed job alone when nothing external needs cancellation and the built-in scheduler does no work. A custom scheduler still ran once. Six browser scenarios passed, including independent proof of a committed proposal and visit before the successful replies were dropped at `tests/e2e/stay-request.spec.ts:81-134` and `tests/e2e/stay-decision.spec.ts:97-161`.
- The reviewer challenged the identity of the database role and the ordering of the assistant answer. I verified the role at `scripts/measure-booking.ts:150-151`. An owner connection failed the check as intended. I repeated both delivery series under the web role. The official client compared each projected field to the web history, including pending and confirmed stays at `src/mcp/endpoint.integration.test.ts:284-322`. The reviewer approved source tree `9ef122cd4573e7241f7b9b3814531447aa357dd4`. The final focused run passed 209 tests.
- The simplification pass kept one household date calculation, one state projection and a shared fixture for terminal receipts. The expiry query stays independent of the display limit. The delivery panel omits cancelled facts, avoids an empty read and preserves the order of its original list.

### Invitation load

Three fresh Chromium contexts and their reloads used the phase 1 network profile. Run `pnpm exec tsx scripts/measure-invitation.ts --load`. On the baseline append `--baseline`. See `scripts/measure-invitation.ts:161-242`. The audit measured 693,446 cold bytes and 3,911 ms to form readiness. This comparison starts after phases 1 and 2. Transfer includes header estimates.

| Load | Measure | Earlier trials | Current trials | Median change |
| --- | --- | --- | --- | --- |
| Cold | Bytes | 694024, 694008, 694033 | 426531, 426530, 426529 | 694024 → 426530 |
| Cold | Largest paint ms | 3824, 3812, 3824 | 2532, 2516, 2512 | 3824 → 2516 |
| Cold | Ready ms | 3871, 3895, 3896 | 2554, 2525, 2524 | 3895 → 2525 |
| Reload | Bytes | 26861, 26845, 26824 | 25823, 25803, 25806 | 26845 → 25806 |
| Reload | Largest paint ms | 588, 584, 584 | 580, 584, 576 | 584 → 580 |
| Reload | Ready ms | 561, 552, 558 | 566, 572, 563 | 558 → 566 |

Winter transferred 95,980 encoded image bytes in one request. The earlier total was 362,422. All 266,442 hidden bytes disappeared. I checked the token link, email session, Today and sign-in using Chromium and mobile WebKit in English and Spanish. The palette override left the household image intact. Switching the browser's advertised source to an unsupported type loaded the JPEG. Sign-in still followed its own override.

I repeated the image comparison in reverse order. Cold readiness was 3,901, 3,902 and 3,888 ms before and 2,529, 2,530 and 2,547 ms after. Warm readiness was 549, 553 and 551 ms before and 568, 570 and 571 ms after. In a separate check of 15 warm reloads per build, median last script completion was 223.7 → 224.3 ms, document response end 343.5 → 344.3 ms, load 561 → 531.1 ms, largest paint 580 → 580 ms and form effect 549 → 566 ms. Warm form times were 552, 548, 549, 553, 543, 557, 546, 551, 549, 544, 549, 551, 546, 551, 552 → 571, 563, 562, 560, 564, 568, 566, 566, 563, 567, 561, 565, 568, 567, 566 ms. The 17 ms difference is repeatable on this local profile. No extra transfer or later paint accounts for it. The exact scheduling cause remains unverified. Keep the one-image version for the cold saving and leave the readiness marker unchanged.

### My visits

Run `pnpm exec tsx scripts/measure-booking.ts visits` with the phase 1 local server setup and WEB_URL set to the disposable web role. Use `--baseline` on the clean export. The same script accepts `delivery`, `receipts` and `confirm`. It uses loopback API 56621 and database 56622. The subjects have one linked party and zero visits. After a warm-up, each of the five authenticated gzip requests returned 200. I counted the controls in each response and checked the visible labels, status and feedback placement in the completed DOM. See `scripts/measure-booking.ts:31-133`.

| Invitations / contacts | Web statements each | HTTP ms before | HTTP ms after | Median ms | Median decoded bytes |
| --- | --- | --- | --- | --- | --- |
| 0 / 0 | 5 → 5 | 24.82, 18.5, 18.15, 23.78, 20.27 | 24.07, 23.47, 22.1, 21.74, 21.94 | 20.27 → 22.1 | 67256 → 67253 |
| 1 / 0 | 7 → 5 | 20.27, 22.27, 20.13, 21.16, 18.03 | 18.92, 22.69, 18.54, 16.83, 17.84 | 20.27 → 18.54 | 72213 → 71950 |
| 5 / 0 | 15 → 5 | 18.72, 17.04, 18.88, 17.35, 16.38 | 19.47, 20.96, 22.02, 19.54, 20.09 | 17.35 → 20.09 | 91325 → 90122 |
| 20 / 0 | 45 → 5 | 22.36, 25.63, 26.57, 24.55, 23.16 | 18.5, 19.25, 19.91, 19.72, 17.71 | 24.55 → 19.25 | 162970 → 161239 |
| 20 / 20 | 65 → 5 | 39.04, 38.35, 38.98, 35.04, 36.76 | 20.7, 24.83, 23.55, 19.71, 18.99 | 38.35 → 20.7 | 188290 → 186436 |
| 100 / 0 | 205 → 5 | 73.67, 90.36, 89.04, 80.02, 82.36 | 34.61, 26.17, 25.25, 26.54, 33.74 | 82.36 → 26.54 | 566900 → 548187 |
| 100 / 100 | 305 → 5 | 120.17, 127.23, 115.59, 107, 104.94 | 32.59, 45.2, 34.6, 33.65, 45.08 | 115.59 → 34.6 | 695600 → 673973 |
| 101 / 0 | 205 → 5 | 83.32, 73.36, 73.38, 59, 70.76 | 34.89, 29.08, 25.74, 26.01, 33.54 | 73.36 → 29.08 | 566700 → 532932 |

### Delivery facts and receipts

I selected the future visits using the audit distribution and compared the IDs returned by the real reader. Each sample used the web role, analyzed tables and `EXPLAIN (ANALYZE, BUFFERS, TIMING OFF, FORMAT JSON)` on the captured parameterized SQL after discarding one warm-up. No contact rows entered the scale test. The tests cover separate generations, delivery statuses, another home and cancellation between reads at `src/core/notifications/guest-delivery.integration.test.ts:160`. An empty panel asked for no facts.

| Visits | Rows | Earlier execution ms | Current execution ms | Median ms |
| --- | --- | --- | --- | --- |
| 10 | 10 → 5 | 0.107, 0.081, 0.057, 0.061, 0.424, 0.059, 0.071 | 0.112, 0.09, 0.141, 0.113, 0.121, 0.085, 0.104 | 0.071 → 0.112 |
| 100 | 100 → 50 | 0.15, 0.136, 0.161, 0.187, 0.21, 0.444, 0.181 | 0.232, 0.208, 0.139, 0.145, 0.132, 0.133, 0.149 | 0.181 → 0.145 |
| 500 | 500 → 50 | 0.42, 0.421, 0.552, 0.484, 0.562, 0.407, 0.55 | 0.306, 0.299, 0.349, 0.216, 0.347, 0.235, 0.225 | 0.484 → 0.299 |
| 1000 | 1000 → 50 | 0.894, 1.008, 0.711, 0.78, 2.003, 0.859, 0.74 | 0.54, 0.584, 0.543, 0.62, 0.392, 0.297, 0.289 | 0.859 → 0.54 |

Receipt counts below come from the web role's statement row counters before projection. A separate authenticated HTTP request checked every detail link. The ordering was identical. See `scripts/measure-booking.ts:204-299`.

| Web links | Web bytes | Chat rows | Assistant rows |
| --- | --- | --- | --- |
| 19 | 75696 → 75693 | 19 → 19 | 19 → 19 |
| 20 | 76164 → 76161 | 20 → 20 | 20 → 20 |
| 21 | 76632 → 76629 | 21 → 20 | 21 → 21 |
| 200 | 160604 → 160601 | 200 → 20 | 200 → 21 |

### Confirmation

One warm-up and five independent households per condition, 1 to 4 March 2027, two adults and one room. Delay applies to each PostgreSQL response chunk through local port 3180. Replay used five statements. Every confirmation produced one visit and one active chase due 26 February at 08:00 UTC. See `scripts/measure-confirmation.ts:33-194`.

| Delay ms | Action | Calls | Earlier ms | Current ms | Median ms |
| --- | --- | --- | --- | --- | --- |
| 0 | search | 6 → 6 | 4.99, 3.47, 6.57, 3.38, 4.93 | 5.68, 2.85, 2.99, 4.08, 4.85 | 4.93 → 4.08 |
| 0 | send | 13 → 13 | 13.21, 12.84, 17.36, 9.36, 14.55 | 15.69, 8, 8.4, 11.4, 16.7 | 13.21 → 11.4 |
| 0 | resend | 4 → 4 | 3.23, 3.25, 4.12, 2.6, 2.71 | 3.11, 2.31, 2.55, 2.86, 3.17 | 3.23 → 2.86 |
| 0 | receipt | 4 → 4 | 4.83, 2.66, 4.6, 3.06, 2.32 | 3.18, 2.28, 2.37, 3.24, 4.36 | 3.06 → 3.18 |
| 0 | confirm | 54 → 46 | 55.01, 75.94, 61.47, 59.47, 54.12 | 42.66, 34.26, 37.75, 43.1, 45.19 | 59.47 → 42.66 |
| 0 | replay | 5 → 5 | 3.77, 6.96, 4.11, 5.44, 3.16 | 3.38, 3.33, 4.42, 4.78, 3.77 | 4.11 → 3.77 |
| 20 | search | 6 → 6 | 132.31, 134.1, 134.4, 134.55, 135.31 | 137.06, 130.66, 135.6, 135.74, 137.21 | 134.4 → 135.74 |
| 20 | send | 13 → 13 | 446.52, 443.28, 435.36, 446.09, 441.58 | 444.07, 446.58, 441.15, 444.12, 442.77 | 443.28 → 444.07 |
| 20 | resend | 4 → 4 | 135.66, 132.94, 132.25, 127.86, 132.7 | 132.3, 132.88, 133.16, 133.45, 128.75 | 132.7 → 132.88 |
| 20 | receipt | 4 → 4 | 131.83, 129.61, 133.67, 132.78, 135 | 130.78, 134.09, 134.48, 133.89, 134.21 | 132.78 → 134.09 |
| 20 | confirm | 54 → 46 | 2205.31, 2174.43, 2193.42, 2205.24, 2199.31 | 1903.11, 1902.94, 1891.65, 1890.53, 1868.52 | 2199.31 → 1891.65 |
| 20 | replay | 5 → 5 | 179.24, 181.3, 180.05, 175.67, 176.97 | 176.27, 182.09, 176.71, 174.4, 174.97 | 179.24 → 176.27 |

The confirmation budget passed in every trial. The audit measured 71.69 ms and 2,193.29 ms. An earlier pair measured 70.98 → 74.84 ms locally and 2,210.92 → 1,890.67 ms with delay. No-delay timings moved in both directions. The matched delayed sample improved by 14%. The replay still cost five statements.

- [x] Phase 3 gate. Bootstrap, typecheck, lint, 1,797 tests, 1,332 unit coverage tests, 87 browser cases (79 Chromium and 8 mobile WebKit), build, agent bundle and 10 local probe steps passed in order. Unit coverage was 57.07% statements, 54.12% branches, 59.36% functions and 58.3% lines. The private dispatch record validated. Continue with network interruptions.

## Phase 4. Recovering a page or a save

Base `74a12ce`. The interactions worker owned guest actions and drafts. The durability worker owned host changes, memory and the Auth correction. The coordinator owned the open-form adapter, notice, offline document, route probes and review repairs. The independent reviewer requested changes on `d40e4821` and approved the revised tree `9becc61d68f4f49016ae95bf8927afc59cac7f7d`.

- The original settings test timed out waiting for help after ten seconds. An open page now keeps the draft, locks the in-flight submission and offers a separate read. Reconnection clears only the network hint. `src/components/recoverable-action.tsx:50-106` preserves the native action. The pre-hydration browser test at `tests/e2e/connection.spec.ts:89-123` withheld external scripts and confirmed a single save and version increment. Fully disabling JavaScript in the development server left streamed content hidden. This work makes no general promise of JavaScript-free access.
- Browser checks covered a disconnected send, a committed change with its reply discarded and a fresh read without a second write. Examples include the room ledger and proposals at `tests/e2e/room-feedback.spec.ts:119-309` and the session opt-out at `tests/e2e/guest-email.spec.ts:352-390`. Two 21-case runs included the isolated email-enabled path with the sender disabled. The five review regressions passed after fixing fields, registration and session advice. Temporary Auth errors of 429 and 503 previously redirected. They now fail before SQL. Signed-out and non-host users still redirect at `src/lib/auth/current-host.ts:34-45`.
- A local HTTP substitute for AgentCore on 127.0.0.1 port 3184 used the real SDK, page and action. A failed second page hid the partial records, kept the empty peer visible and recovered on reread. The first offline Forget produced zero deletions and audits. An explicit new attempt with a dropped response produced one deletion and one audit. A new tab showed the empty result. The action checks ownership at `src/app/[locale]/(host)/actions.ts:229-267`. `src/core/memory/forget.test.ts:237-297` also interrupted a batch and rejected the audit write after the simulated provider had changed.
- `MEASURE_LOCAL=1 pnpm exec tsx scripts/check-offline.ts` exercised `scripts/check-offline.ts:19-284` on the local TLS production build. With no worker, a disconnected reload failed. With control, 3/3 invitations, Spanish sign-in and Today returned a generic 503, then recovered through a deliberate link. All allowed shapes, online and offline exclusions, sign-out, rejected registration, scope-preserving update and retirement passed. Zero app cache entries or automatic writes. Unsupported clients still receive guidance on open forms. A first offline visit cannot recover from the network and a reload does not restore an unsent draft.
- In the isolated export, `sed -i '' 's/request.method !== "GET"/request.method !== "POST"/' public/connection.js` broke all three worker tests including the forbidden write. `node node_modules/vitest/vitest.mjs run --maxWorkers=1 --no-file-parallelism src/components/connection-worker.test.ts` passed all three after restoration. The final focused run passed 42 checks. The reuse pass kept a single submission guard. The quality pass removed the unused failure translation and separated the button from its helper text. The efficiency pass removed unused recovery elements and left timing inactive until a form is pending. Twelve screenshots at 390 and 1280 pixels showed both languages, clear wrapping and check links.

### Production build with a controlling worker

Use the phase 1 build settings. Add `--controlled` to `pnpm exec tsx scripts/measure-invitation.ts --load` and to the `--timing` run. `scripts/measure-invitation.ts:24-47` primes the worker on sign-in and clears the HTTP cache. All documents below were served through the worker. Page throttling covers action requests and assets. The worker's own navigation fetch has a separate network context. Do not attribute a navigation speedup to these figures.

| Measure | Three trials | Median |
| --- | --- | ---: |
| Cold transfer bytes | 428066, 428073, 428086 | 428073 |
| Reload bytes | 26119, 26100, 26124 | 26119 |
| Cold largest paint ms | 2324, 2260, 2264 | 2264 |
| Reload largest paint ms | 360, 364, 356 | 360 |
| Cold form ready ms | 2380, 2321, 2327 | 2327 |
| Reload form ready ms | 347, 350, 345 | 347 |
| 90 days ms | 316, 284, 332 | 316 |
| Correction ms | 301, 311, 299 | 301 |
| One-day repeat ms | 309, 308, 306 | 308 |
| One-day clean control ms | 275, 290, 265 | 275 |

Each correction sent 1,000 bytes, returned 200 and used six web statements. The median stayed below the 417.8 ms limit. Only the 95,980-byte winter picture transferred. Cold transfer was 1,543 bytes above phase 3 and 265,951 below its matched baseline, retaining the entire 266,442-byte saving on hidden pictures.

- [x] Phase 4 gate. Bootstrap, typecheck, lint, 1,828 tests, 1,362 unit coverage tests, 110 browser cases (102 Chromium and 8 mobile WebKit), build, agent bundle and 10 local probe steps passed in order. Unit coverage was 57.77% statements, 55.11% branches, 59.73% functions and 58.99% lines. The private dispatch record validated. Continue with recoverable calendar and guest actions.

## Phase 5. Recovering three one-time results

Base `7c774e6`. The interactions worker owned guest cancellations. The durability worker owned calendar feeds. The coordinator owned email verification, the shared form and proof format, database checks, integration and review repairs. Independent review requested four corrections on `31ddeb6b` and approved the revised tree `045f40459e8acdc425e333df9a17b5f2d55dda7a`.

- Reuse and efficiency review kept one parser at `src/core/action-attempt.ts:16-27` and one open-form check at `src/components/one-time-form.tsx:62-127`. An uncertain reply keeps the original private POST in memory. Only a deliberate check can reuse it. Closing the page loses this option. Existing labels, token validation, account reads and outbox state still work. No additional polling, storage service or general receipt table.
- Calendar issuance uses the existing home lock and token hash at `src/core/calendar/calendar-feed.ts:44-100`. Browser tests proved byte-identical recovery after HTTP success, one issuance audit, an absent check before delivery, changed owners, late replies, explicit replacement and lost revocation. Guest verification at `src/core/notifications/guest-contact.ts:386-455` checks the original generation, fingerprint, invitation, consent and both expiry bounds after locking. The tests withheld the returned cookie and required an explicit new exchange. A deliberate mutation accepting any recorded digest returned a session for another attempt. The original test passed again after restoration.
- `src/core/booking/cancellation.ts:42-88` acknowledges only the exact cancellation for under 15 minutes. A switched session, moved stay, old session form, replaced link, missing proof and older independent withdrawals were exercised. The worker measured 0.026 and 0.027 ms in two synthetic homes with 1,000 older events each. Both plans used a limit and the existing home and time index. The timeline allows only three event kinds at `src/app/api/runs/run-data.ts:91-95`. Activity, ordinary contact reads and the capture-memory input omit the proof.
- Applied `supabase/migrations/20261226000100_guest_verification_recovery.sql:1-4` to two prior contacts, one verified. Both new columns remained null. Grants, enabled RLS, one policy and 30 default ACL entries were unchanged. The web role updated both rows. Checked denied roles, including an actual agent-role read. All 33 prior-version tests in the three affected integration suites passed on that schema. A fresh reset applied 39 migrations to the owned stack.
- Killed a separate web-role Node process after all three commits and before it returned any result. A fresh process recovered all three. Independent counts before and after were one active feed, one issuance audit, one verified contact and one cancellation audit. Local proof is in `p5crash`. Inspected 12 English and Spanish recovery screens at 390 and 1280 pixels. The focused run passed 114 tests in 12 files.

- [x] Phase 5 gate. Bootstrap, typecheck, lint, 1,876 tests, 1,391 unit coverage tests, 125 browser cases (117 Chromium and 8 mobile WebKit), build, agent bundle and 10 local probe steps passed, including the separate lint repeat. Unit coverage was 57.86% statements, 55.47% branches, 59.54% functions and 59.07% lines. The private dispatch record validated. Continue with host mail.

## Phase 6. Host email delivery

Base `8207cf3`. The interactions worker owned Today and host guidance. The durability worker owned settings and lock-order tests. The coordinator owned sender, schema, lifecycle, review repairs and browser checks. Independent review requested changes on `95bd92c8` and approved the revised tree `c39bc5e5fd81e4f8725d746ec426e4a5ee8fde75`.

- The original sender retried a timeout, treated a missing message ID as acceptance and resent two ambiguous older rows. `src/core/notifications/email-outbox.ts:263-315` reserves before rendering. `src/core/notifications/email-outbox.ts:373-477` rechecks the owner, lease, address, source and rendered content before committing authorization. Only that caller may send. A definitive failure permits retries at five and fifteen minutes in the fixed-clock fixture. Checks at minutes 4, 6, 14 and 30 produced no additional calls. The original creation time never moved.
- Two web sessions reached the same reservation update under a real lock at `src/core/notifications/email-outbox.integration.test.ts:829-884`. One skipped and one sent. Stale writes could not replace a newer outcome. A matching late acceptance settled an unknown send. Delivery state survived process loss in `p6crash`. A killed reservation recovered after five minutes on attempt two. A process killed after authorization left one unknown attempt and no further provider calls. All senders were local substitutes.
- Tested the first and later opt-outs in both orders, a concurrent decision, an updated address, duplicate address claims, source expiry, a changed locale and closure of each kind. An authorized message can still arrive after opt-out. The warning shares the existing host status query at `src/app/[locale]/(host)/hub-status.ts:57-87`. The worker observed six statements in that reader, one ping check taking 0.071 ms with 1,000 extra settled rows. Three browser cases retained the in-app actions and cleared the warning on resolution. Inspected Today at 390 and 1280 pixels in English and Spanish.
- `supabase/migrations/20261226000200_host_ping_attempts.sql:1-8` retained four old messages and their statuses with zero attempts and no new timestamp. Negative counts failed. The web role updated four fixtures. RLS stayed enabled, with one policy, unchanged grants and 30 default ACL entries. Checked actual agent read and write denials. All 15 legacy tests in three suites passed, then the clean installation applied 40 migrations. Upgrade the schema before the sender. Retire previous web dispatchers before relying on exclusivity. Legacy ambiguous rows remain untouched. Use a compatible forward fix for new attempt states.
- Reuse and efficiency review retained one subject selector, one authorization check against the live candidate and the existing indexes. The original 100-settled plus 26-due fixture returned 26 sends and 100 skips. The new one returned 25, one, then zero, with 26 renders and 26 distinct receipts. With 10,000 synthetic settled rows the expiry update ran in 0.090, 0.086, 0.025 and 0.019 ms. A temporary partial index yielded 0.023, 0.010, 0.009 and 0.007 ms. Rolled back the experiment. The absolute saving does not justify maintaining the index. Treat these as local SQL samples only.
- Quality review confirmed separate handling of provider and persistence failures. Two mutations each produced two calls instead of one, first when treating a timeout as a rejection and then when removing the reconfirmation-cycle filter. Restoring each condition passed its regression. The final focused run passed 137 tests in ten files.

- [x] Phase 6 gate. Bootstrap, typecheck, lint, 1,918 tests, 1,393 unit coverage tests, 128 browser cases (120 Chromium and 8 mobile WebKit), build, agent bundle and 10 local probe steps passed in order. Unit coverage was 57.71% statements, 55.33% branches, 59.56% functions and 58.91% lines. The private dispatch record validated. Continue with queue dispatch and reminder recovery.

## Phase 7. Queue dispatch and reminder preparation

Base `c02abcb`. The durability worker owned the preparation path, worker retries and their tests. The interactions worker owned the measurement script. The coordinator owned selection, migration, database and process checks, review repairs and integration. The independent reviewer approved source tree `33f19e1fcec8bff4166a145ca2e7ae2ac73ff90e` after both corrections.

- Before the change the two oldest runs took both places four times. `src/agent/queue.ts:43-86` ranks one eligible head per session, skips locked or recently selected heads and stamps at most four, two on a scheduled pass. A thrown transport and a rejecting worker behind the accepting wrapper each produced 1 and 2, then 3, then two empty selections in four immediate passes. All three still had zero worker attempts and a 660-second wait kept health degraded. The historical `claimedRunIds` response includes refused handoffs.
- Tests at `src/agent/queue.test.ts:463-789` covered a clock in 2001 and 2099, a locked head with waiting siblings, concurrent selectors, a stale running owner with no availability, future work, three exhausted attempts, malformed input, a direct request ahead of waiting work and a cancelled visit. A delayed invalidation at `src/agent/queue.ts:93-114` changed zero rows after either restart, a payload correction or a changed dispatch timestamp. The actual capture retry refused the invalid payload before repair.
- `src/core/reconfirmation/jobs.ts:213-292` sweeps the requested scope once. Only matching prepared ticks skip that work at `src/agent/run-task.ts:119-146`. Admission retains the home lock. The transaction at `src/agent/run-task.ts:866-876` now saves the link before the run becomes visible. A lost job lease rolled back the run. The web and agent sessions at `src/core/reconfirmation/jobs.test.ts:242-384` verified one-minute and five-minute retries, third-failure quarantine and no fourth attempt. The standalone restart preserved its own delay. The worker holds its job and execution identities from `src/agent/run-task.ts:633-645` and releases only the same failed attempt at `src/core/reconfirmation/jobs.ts:614-642`.
- Applied `supabase/migrations/20261226000300_run_dispatch_time.sql:1-2` to five prior states. Existing rows retained their status with a null marker. The web role stamped two rows and the agent read two. Grants, enabled RLS, two policies and 30 default ACL entries were unchanged. The two previous-version suites passed all 35 tests. The clean reset applied 41 migrations. Ship additive migrations before readers. Retire old dispatchers before relying on fair selection. A rollback must keep the compatible phase 6 host sender.
- Reuse review retained one linking operation and the existing scripted model. Quality review checked the stale release and restart tests. Two mutations disabled the 30-second exclusion and moved linkage out of the transaction. The first repeated recent handoffs. The second left an orphan and a stuck job. The four tests passed on restoration. Efficiency review retained the original bounds and indexes. The final focused run passed 92 tests across eight files.

### Queue timing and recovery

The web role ran `EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON)` on the actual selector after analyzing the fixture, with one warm-up per size. Tied rows used ID order. A separate drain added one new session between each pair of simulated minute ticks. The disposable fixture advanced only prior handoff timestamps. Call time includes the database round trip and a refusing executor.

| Runs / sessions | Five database times in ms | Median call ms | Passes to select every original head |
| --- | --- | ---: | ---: |
| 3 / 3 | 0.130, 0.113, 0.094, 0.110, 0.125 | 1.76 | 2 |
| 25 / 25 | 0.155, 0.157, 0.138, 0.277, 0.172 | 1.73 | 13 |
| 25 / 20 | 0.156, 0.140, 0.171, 0.140, 0.161 | 1.79 | 10 |
| 1,000 / 900 | 2.298, 2.114, 2.170, 2.115, 2.153 | 3.83 | 450 |

Small plans used sequential scans. The 1,000-run plan also used the existing status and ID indexes. All sorts stayed in memory. After heads 899 and 900, heads 1 and 2 retried, then the first new arrival and head 3. No worker attempts or original availability changes occurred. See `p7perf2` and the private plans and progression logs.

### Reminder preparation

Run `pnpm exec tsx scripts/measure-booking.ts reminders` on this branch and the identical probe with `--baseline` on a clean export of `c02abcb`. Use the earlier local fixture settings, with no worker or external scheduler. `scripts/measure-booking.ts:313-455` discards one warm-up, then prepares one home per sample with disjoint confirmed stays. Counts include transaction control. These final pairs supersede earlier measurements before the linkage repair.

| Order | Jobs | SQL | Five preparation times in ms | Median ms |
| --- | ---: | ---: | --- | ---: |
| Old first | 1 | 37 | 24.31, 29.77, 28.39, 20.71, 23.89 | 24.31 |
| Old first | 25 | 730 | 423.38, 377.46, 584.1, 508.11, 474.16 | 474.16 |
| New second | 1 | 32 | 19.91, 21.09, 28.76, 21.49, 23.31 | 21.49 |
| New second | 25 | 605 | 479.08, 505.86, 488.03, 541.82, 586.54 | 505.86 |
| New first | 1 | 32 | 40.64, 44.52, 45.33, 40.39, 40.44 | 40.64 |
| New first | 25 | 605 | 506.39, 487.23, 420.22, 572.67, 488.43 | 488.43 |
| Old second | 1 | 37 | 29.9, 27.58, 39.26, 29.32, 26.78 | 29.32 |
| Old second | 25 | 730 | 810.93, 744.15, 729.19, 806.44, 642 | 744.15 |

Both orders removed 125 of 730 statements for 25 jobs. Recovery updates fell from 52 to two and usage aggregates from 25 to zero. Each batch kept 25 links and follow-ups, 75 advisory locks, 50 job checks and 25 authority checks. No notifications fired during preparation. Timing moved in opposite directions between orders at both sizes, so the SQL reduction is the reliable result.

A separate local Next.js development server ran the authenticated tick with the web role, scripted model, email off and no external scheduler. An unauthenticated GET returned 401. I killed the dispatch process after two committed stamps, before the callback. A fresh tick handled the third job. Aging the stamps by one database minute let the next tick finish the original two. The three IDs survived with one attempt and one notification each. The two requests used 38 and 67 statements. With fresh data the actual route used 63 statements for one job (97.65 ms), then 689 to prepare 25 and complete two (771.26 ms). Eleven further pairs used 67 each. The last job used 38. All 25 finished once over 13 passes. These measurements include dependency setup, worker execution and the mail checks. See `p7actual.tick`.

### Local results against the audit

| Finding | Earlier behavior | Verified change |
| --- | --- | --- |
| F1. Invitation correction | 59,053 uploaded bytes, median 2,142 ms | 1,000 bytes and 311 ms on the 256 kbit/s uplink. The 1,620,283-byte failure now returns HTTP 200. |
| F2. First view | 694,024 bytes cold and 3,895 ms to readiness | Phase 3 measured 426,530 bytes and 2,525 ms. With the phase 4 recovery worker the cold median was 428,073 bytes. One matched warm repeat added 17 ms to readiness. |
| F3. My visits | 305 statements for 100 invitations with contacts | Five statements and the same visible rows. Local HTTP medians were 115.59 and 34.60 ms. Small samples varied in both directions. |
| F4. Confirmation | 54 calls and 2,199.31 ms with injected database delay | 46 calls and 1,891.65 ms. Replay still used five calls. |
| F5. Data volume | 1,000 delivery rows and up to 200 receipts fetched for short lists | 50 delivery rows, 20 chat rows and 21 for the assistant's 20 plus overflow. All 200 web links remained. |
| F6. Lost replies | Unapplied decisions, erased edits, lost one-time results and zero successful offline reloads in three tests | Saved decisions have a bounded retry. New edits stayed visible. All three one-time results survived simulated server loss. All three controlled reloads showed recovery guidance. |
| F7. Background work | A third session waited through four passes. A late email failure could overwrite success. Preparing 25 jobs used 730 calls. | The third session was selected on pass two. A late failure cannot undo the newer result. The same batch used 605 calls. |

These are matched local experiments from the phases above. They do not predict hosted costs, network quality or device speed. Recovery guidance needs a previously controlled page. Unsaved input stays in the open form and can be lost on reload. A disconnected browser cannot confirm a booking, deliver email or complete sign-in. Deferred local writes and general background replay remain outside this implementation. Live identity providers, actual radios, hosted schedulers and provider delivery were outside the local checks.

- [x] Phase 7 gate. Bootstrap, typecheck, lint, 1,944 tests, 1,395 unit coverage tests, 128 browser cases (120 Chromium and 8 mobile WebKit), build, agent bundle and 10 local probe steps passed in order. Unit coverage was 57.65% statements, 55.06% branches, 59.62% functions and 58.84% lines. The private dispatch record validated. The only lint warning remained the unused directive at `src/agent/test-support/interrupted-model.ts:11`.

### Integration and resource record

All seven phases are accepted for the requested local integration. The phase commits before this one are `beb3637`, `e247e3f`, `74a12ce`, `7c774e6`, `8207cf3` and `c02abcb` in order. Each committed tree differed from its tested source only by this record. The final gate used the source tree above with the same isolated database and port overrides. The integration checkout remained clean at `2647fd2` during verification. The local finish is a fast-forward to the commit containing this record, followed by removal of the temporary worktree and branch. The exact commit and post-merge checks go in the private receipt.

At 21:23 Madrid time on 26 December 2026 I rechecked the daemon, labels, recorded workdir, network, volume identities, mounts and consumers. Scoped disposal removed the 12 containers, network and three volumes for `layalgaperf2647`. All owned ports were free. The primary database volume remained present. I removed 15 disposable comparison and mutation directories after saving the probes and evidence. No external operation or release is included.
