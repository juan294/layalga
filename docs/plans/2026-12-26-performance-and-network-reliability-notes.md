# Implementation record for performance and network reliability

[2026-12-26-performance-and-network-reliability.md](2026-12-26-performance-and-network-reliability.md) and its seven linked phases were approved together for continuous local implementation, verification, integration into develop and removal of the task worktree. No external actions were authorized. Start at `2647fd25b0be4e4b3b5613cbb34ed14ba7776713` on develop. The coordinator owns `perf/network-recovery` at `/Users/juan/code/layalga-perf-2647fd2` and all integration. The optional `.rpi/project/rpi-implement.md` overlay was absent. No overrides applied.

Private checks and the disposable stack receipt live under `docs/agents/perf-2647fd2/` in the primary checkout. The project is `layalgaperf2647`, with API 56621 and PostgreSQL 56622. No inherited resources are part of the task. The local Supabase CLI 3.8 rejected an extra local flag. The documented `pnpm run db:reset` targeted loopback and applied 38 migrations. I verified the replacement database container and volume.

## Deviations

- Phase 1. The first local build ran with memory off. Its 90-option correction sent 58,333 bytes instead of 59,053. The status text differs by eight bytes per option. Use the same unavailable preference path as the audit in both builds, with the local production model deliberately unconfigured and no network provider. Keep the off sample as a separate control. A short room label also differed from the audit fixture. Compare like inputs.
- Phase 1. A native submission while scripts were held left a serialized room list in React's hidden action fields. The next search initially failed the wire assertion. Discard these fields as well as the previous result. Restoring validated controls after native submission also prevents a valid answer from being hidden. The authentication tests use the real session lookup through `src/app/[locale]/stays/actions.test.ts:178-235`. Existing 429 coverage at `src/lib/auth/session-user.test.ts:93-109` stays in place. The browser test uses a simulated WebMCP registration and a real booking form. Native browser support for that draft API is unverified.
- Phase 2. A worker can lose its claim before it handles an error. For a saved host decision only the current worker can release it. The first full run showed that this rule stranded a reminder when the deadline sweeper had already failed its run. Restore the separate reminder check at `src/agent/run-task.ts:473-480`. The reviewer approved the correction. Check the narrower race between reading that failed run and a new claim on the same job in phase 7.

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
