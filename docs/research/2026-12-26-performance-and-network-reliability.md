# L’Ayalga performance and network reliability

**Research · 26 December 2026 · local evidence**

Repository `juan294/layalga` at `/Users/juan/code/layalga`, clean `develop` and local `origin/develop` at `c28dedbe17100e0e8d5e11776bfb86f3f48c58a7`. All line numbers refer to that revision, before this report.

## What slows people down, and what survives a lost connection?

**The same one-day search took 2.089 seconds after a broad search and 0.328 seconds after a narrow search.** The previous results travelled back to the server even though the search ignored them. The 6.37× ratio is the clearest evidence in the requested 5× to 10× range. It compares two existing states in a fixed sequence on a 256 kbit/s uplink with guest preference lookup unavailable. With 20 rooms and long but valid descriptions, a repeat search failed before it reached the application database.

**Recovery depends on the operation.** After I dropped two replies in the public booking flow, retrying recovered the same request and confirmed stay. In a separate approval flow, the host saw “Your decision was saved and is being applied.” No work was queued to apply it, and there was no retry button. A calendar link could be created but never reach its owner. Offline reload failed in all three controlled invitation trials. No site-wide speedup or guarantee of offline completion follows from these tests.

| Finding | What the evidence establishes | Limit of that evidence |
| --- | --- | --- |
| [F1 Invitation search](#f1-invitation-search) | 6.37× difference for the same dates, guests and single match. A 1.62 MB upload failed. | An unthrottled pair took 57 and 56 ms. |
| [F2 Opening a page](#f2-opening-a-page) | The search form became ready in 3.91 s cold and 0.565 s on reload. Three images that were invisible on load accounted for 266,442 bytes. | Reload reused several assets. The picture bytes alone cannot explain a 6.9× difference. |
| [F3 Page reads](#f3-page-reads) | The visits page issued 45 to 65 SQL statements for 20 live invitations. It reached 305 for 100 with contacts. | A count of calls, including permission checks. These are synthetic sizes. |
| [F4 Booking](#f4-booking) | Public confirmation made 54 SQL calls. Its median rose from 72 ms to 2.19 s under controlled database delay. | Sensitivity to a server connection. No hosted delay or removable fraction measured. |
| [F5 Data volume](#f5-data-volume) | With 1,000 visits the host delivery panel read 20× the rows it showed. Two assistant paths kept at most 20 receipts. | The measured local SQL for these lists took milliseconds or less. |
| [F6 Lost work and replies](#f6-lost-work-and-replies) | A decision stalled, a calendar URL was lost and a reply erased new text. Guests who lost verification or cancellation replies could no longer check the result through the same link. | Confirmed states under specific faults. Frequency unknown. |
| [F7 Background work](#f7-background-work) | Preparing 25 reminders issued 730 statements. Two unclaimed runs blocked a third in four passes. A late host email failure overwrote a newer success. | Injected execution and mail failures. No live worker capacity or inbox observation. |

All timings use synthetic data and the existing implementation. Each finding separates measured results from source traces, conditional calculations and unknowns. Expand its sources for file and line references.

[Other operations and recovery paths](#other-operations-and-recovery-paths) · [Test record and scope](#test-record-and-scope) · [Independent challenge and final findings](#independent-challenge-and-final-findings)

## F1 Invitation search

An invited guest asks for dates. Both the invitation link and the email session open pages that use the same search form. React supplies the previous result as the first argument. Editing dates hides old options but keeps the state. Each option contains the room descriptions, recommendation and explanation. The two handlers accept `_previous` and search with the new form data. [React 19.3, useActionState](https://react.dev/reference/react/useActionState) describes the argument. The request capture establishes what crossed the wire here.

**Local production build, token page.** Start each case in a fresh Chromium context, wait for `data-hydrated`, choose one night from 1 February 2027, two adults, no children or pets. All dates in the window were available. Submit twice. The first upload was 1,536 bytes in every row. Playwright request sizes matched the captured body lengths. The second body contained one `recommendedRoomIds` field per prior option.

| Previous options | Available rooms | Second upload in bytes | Ratio to first | Second result |
| ---: | --- | ---: | ---: | --- |
| 1 | 2 | 2,271 | 1.5× | 200 |
| 7 | 2 | 6,099 | 4.0× | 200 |
| 30 | 2 | 20,773 | 13.5× | 200 |
| 90 | 2 | 59,053 | 38.4× | 200 |
| 90 | 20, short descriptions | 426,883 | 277.9× | 200 |
| 90 | 20, long descriptions | 1,620,283 | 1,054.9× | 500, route error, zero web SQL |

**Elapsed time.** Chromium network emulation used 200 ms latency, 200,000 B/s down and 32,000 B/s up, with no CPU throttling. Each row has three fresh contexts. Time starts just before the click and includes receipt of the response and waiting for a visible option. The two one-day rows were consecutive in the same three sessions. Each returned one option, a 492-byte response body and six SQL statements.

| Sequence | Individual times in ms | Median in ms |
| --- | --- | ---: |
| Initial 90 days | 320, 332, 323 | 323 |
| Narrow to one day | 2,077, 2,118, 2,089 | 2,089 |
| Repeat that one day | 328, 329, 310 | 328 |

The extra 56,782 upload bytes alone take 1.77 s at that rate. The measured median difference was 1.76 s. An independent series repeating 90 days gave 351 versus 2,115 ms. Without throttling one pair took 57 and 56 ms. Spanish mobile WebKit over local HTTPS also sent 1,536 then 59,053 bytes. These search measurements covered only the token route. The session route shares the state path.

**What would qualify as 5× or 10×?** Starting from 2,089 ms, the same search would have to finish in 417.8 ms for 5× or 208.9 ms for 10×. The 328 ms median crosses only the first threshold. All three pairs ran in the same order, so browser state and warm-up are also possible contributors. Adding 200 ms of common work to both one-day medians would give 2,289 / 528 = 4.34×. That extra 200 ms is illustrative.

When enabled, preference recall follows the room reads, adds an ownership query and can read three provider pages or 100 records under a shared two-second timer. The timer bounds only the wait for those pages. The final booking submission uses separate form state.

**Failure boundary.** The long case used 20 available rooms with standard capacity two, maximum four, host approval for overflow, and 120, 120, 240 and 240 ASCII characters in guest label, floor and the two sleeping descriptions. The values fit the permitted limits. Actual description lengths are unknown. Even changing the second query to one day produced the same 500. A development server separately logged “Body exceeded 1 MB limit”. The [Next.js Server Actions guide, 11 November 2026](https://nextjs.org/docs/app/api-reference/config/next-config-js/serverActions) documents the default limit. Opening a fresh form starts again with empty options.

**Counterchecks.** The public listing search uses a GET and returns up to 12 options, detecting truncation at the next match. The host room form consumes its previous state locally. Neither path establishes the same upload pattern. The common room search loads five sets for the window and enumerates possible stays in memory. It checks occupancy, overrides, policy and capacity per candidate. Successful token searches made six web SQL calls whether they returned one or 90 options. Preference lookup was on the unavailable path in this build.

<details>
<summary>Sources for F1</summary>

- **Form state and the two server actions** `src/app/[locale]/g/[token]/page.tsx:131-138`, `src/app/[locale]/guest/page.tsx:87-90`, `src/components/guest/guest-invite-form.tsx:24-27`, `src/components/guest/guest-invite-form.tsx:56-96`, `src/components/guest/guest-invite-form.tsx:110-118`, `src/app/[locale]/g/[token]/actions.ts:40-60`, `src/app/[locale]/guest/actions.ts:41-60`, `src/core/booking/guest-actions.ts:72-123`, `src/core/booking/guest-room-contract.ts:13-22`
- **Preference recall and final submission** `src/core/booking/guest-actions.ts:79-89`, `src/core/memory/room-preferences.ts:24-26`, `src/core/memory/room-preferences.ts:129-173`, `src/components/guest/guest-invite-form.tsx:56-63`
- **Window, rooms and request size** `src/core/booking/option-window.ts:5-12`, `src/core/rooms/limits.ts:1-2`, `src/app/[locale]/(host)/room-actions.ts:33-44`, `next.config.ts:31-64`, `node_modules/next/dist/docs/app/api-reference/config/next-config-js/serverActions.md:69`
- **Public search, host forms and availability** `src/app/[locale]/stays/[handle]/page.tsx:32-49`, `src/app/[locale]/stays/[handle]/page.tsx:70-100`, `src/core/booking/public-stay-search.ts:16`, `src/core/booking/public-stay-search.ts:103-134`, `src/components/host/room-action-form.tsx:22-49`, `src/core/rooms/search.ts:31-147`, `src/core/booking/stay-options.ts:30-72`, `src/core/rooms/availability.ts:87-149`, `src/core/rooms/recommendation.ts:35-97`, `src/core/memory/room-preferences.ts:123-174`

</details>

## F2 Opening a page

**Cold and repeat visits.** Three fresh Chromium contexts opened the English invitation and then reloaded under the F1 network profile. A performance observer recorded the latest largest contentful paint (LCP) sample. A mutation observer timed the form's own ready flag from navigation start. The flag only measures that effect. Resource Timing transfer sizes include browser estimates for headers and the effects of caching.

| Local invitation measurement | Cold trials | Reload trials |
| --- | --- | --- |
| Transferred bytes | 693,439 / 693,458 / 693,446 | 26,538 / 26,544 / 26,548 |
| LCP in ms | 3,832 / 3,824 / 3,832 | 588 / 596 / 584 |
| Search form ready in ms | 3,920 / 3,911 / 3,911 | 552 / 565 / 571 |

The cold response started at about 201 ms. The encoded bodies were roughly 25 KB of document, 165,900 bytes of JavaScript (11 files, 541,270 decoded bytes), 8,564 of CSS, 125,212 of fonts and 362,422 of WebP. The document includes the locale messages and three font families apply to the layout. Raw translation file sizes do not measure their transfer cost.

**What the browser displayed.** All four pictures loaded on the invitation. Winter was visible at 95,980 bytes. Spring (88,160), summer (82,088) and autumn (96,194) were at opacity zero. The invisible images alone were 38.4% of estimated cold transfer. The host overview shares this hero. Sign-in renders a single seasonal image. The test attributes bytes to these files, without assigning them a specific paint delay.

**Offline.** In all three contexts the loaded search control remained visible, service worker registrations numbered zero, and an offline reload failed with `ERR_INTERNET_DISCONNECTED`. I excluded a conflicting trial that mixed Playwright offline mode and an online DevTools network override. The three results above used the same DevTools session to switch offline. Separate browser-context checks without the override also failed to reload sign-in, Today and the invitation. Submitting the invitation search while offline reached no web SQL, showed “This page could not be opened” and left the form absent 2.3 s after reconnection. The error boundary offers a manual retry.

No application service worker, IndexedDB write queue or reconnect handler appeared in `src` or `public`. Theme and season state and a short-lived request draft have separate purposes. The installed framework's experimental offline detection defaults off, with no project override. An open page can still display earlier information while availability or authorization changes on the server.

<details>
<summary>Sources for F2</summary>

- **Layout and form readiness** `src/app/[locale]/layout.tsx:36-50`, `src/app/[locale]/layout.tsx:82-118`, `src/components/guest/guest-invite-form.tsx:94-96`
- **Seasonal images** `src/components/host/today-hero.tsx:25-34`, `src/components/host/today-hero.module.css:10-23`, `src/components/guest/guest-shell.tsx:50-62`, `src/app/[locale]/sign-in/postcard-art.tsx:15-32`
- **Failure page, stored state and offline detection** `src/app/[locale]/error.tsx:14-27`, `src/components/season-sync.tsx:30-40`, `src/components/theme-switcher.tsx:49-67`, `src/components/guest/stay-selection-form.tsx:50-81`, `next.config.ts:31-64`, `node_modules/next/dist/server/config-shared.js:214`, `node_modules/next/dist/docs/app/guides/offline-support.md:15-21`

</details>

## F3 Page reads

**Warm local HTTP.** One warm-up and five sequential GETs per route against the production build. Playwright's request client used the appropriate cookie jar and requested gzip. All listed routes returned 200 without a path redirect. Elapsed time includes reading the body and excludes subresources, rendering and user input. The last column is a sample decoded length. PostgreSQL time is mean summed execution time per request. It excludes Auth service work, driver and network time and may overlap across connections.

| Page or endpoint | Web SQL calls per GET | SQL ms | Median HTTP ms | Decoded bytes |
| --- | ---: | ---: | ---: | ---: |
| Sign-in | 0 | 0 | 9 | 64,910 |
| Token invitation, no visit | 6 | 0.06 | 13 | 78,700 |
| Today, no upcoming visit | 18 | 0.22 | 19 | 92,786 |
| Rooms | 7 | 0.12 | 15 | 106,594 |
| Calendar | 4 | 0.07 | 16 | 126,545 |
| Activity | 3 | 0.04 | 11 | 67,663 |
| Settings | 5 | 0.07 | 12 | 74,156 |
| Signed-in search, `q=Audit`, one match | 3 | 0.04 | 13 | 66,407 |
| Published listing, 1 February to 1 March, one night | 9 | 0.08 | 16 | 105,554 |
| My requests, empty | 6 | 0.03 | 12 | 65,895 |
| My visits, empty | 5 | 0.04 | 12 | 64,578 |
| Queued run, invitation token, no events | 2 | 0.03 | 6 | 108 |

**Where the calls come from.** The proxy asks Auth for claims on applicable requests. The layout resolves identities and optionally checks whether request history exists. Request-scoped caching of the user and inner host context leaves two host queries on Today. Its parallel group includes a six-part status read, parties, decisions, capture history and pending requests. Reading receipts also expires old requests in a transaction. The token page repeated the invitation lookup for the email controls. The published listing resolved the listing twice.

**The visits page grows with invitations, even without any visits.** One signed-in account, one linked party, N unexpired tentative invitations, no visits. Every row below returned 200 with exactly N email sections. The two contact cases used a verified contact per invitation, no delivery history and local email disabled. The body also includes N pending invitation controls.

| Eligible invitations | Contacts | Calls | Median HTTP ms | Decoded bytes |
| ---: | ---: | ---: | ---: | ---: |
| 1 | 0 | 7 | 18 | 71,335 |
| 5 | 0 | 15 | 14 | 90,547 |
| 20 | 0 | 45 | 24 | 162,192 |
| 20 | 20 | 65 | 42 | 188,734 |
| 100 | 0 | 205 | 79 | 556,667 |
| 100 | 100 | 305 | 124 | 694,022 |

The visit list stops at 20. The pending and email lists each stop at 100 under different predicates. Every email section separately rechecks authority and reads its contact. Each existing contact adds a last-delivery lookup. The measured formula was **5 + 2N + contacts**. Collapsed controls also incurred those reads. SQL count can therefore grow by an order of magnitude without equivalent elapsed time growth. The counts alone say nothing about which checks are safe to omit.

<details>
<summary>Sources for F3</summary>

- **Auth, layout and page queries** `src/proxy.ts:32-55`, `src/lib/supabase/proxy.ts:8-24`, `src/lib/auth/current-user.ts:16-27`, `src/lib/auth/current-host.ts:29-61`, `src/app/[locale]/layout.tsx:85-94`, `src/app/[locale]/(host)/host-context.ts:20-25`, `src/app/[locale]/(host)/page.tsx:86-151`, `src/app/[locale]/(host)/hub-status.ts:35-72`, `src/core/booking/stay-requests.ts:169-188`, `src/core/booking/guest-invitation.ts:85-102`, `src/components/guest/guest-email-preferences.tsx:16-27`, `src/lib/auth/guest-contact-authority.ts:21-29`, `src/app/[locale]/stays/[handle]/page.tsx:32-49`, `src/core/booking/public-stay-search.ts:38-53`
- **Limits, permissions, contacts and delivery history** `src/app/[locale]/visits/page.tsx:31-36`, `src/app/[locale]/visits/page.tsx:89-111`, `src/lib/auth/guest-account.ts:45-67`, `src/components/guest/account-pending-invitations.tsx:17-33`, `src/components/guest/account-email-preferences.tsx:20-47`, `src/components/guest/guest-email-preferences.tsx:49-71`, `src/core/notifications/guest-contact.ts:174-189`, `src/core/notifications/guest-contact.ts:205-229`

</details>

## F4 Booking

**A public proposal reserves no room.** The server prepares a selection and the browser stores a sealed token only after a successful response. It is bound to the browser and account, expires after 15 minutes and lives in tab storage. Review looks for an existing receipt before checking current availability. An identical send with the same key returns that receipt. The same key with changed content conflicts. A new preparation creates a different key. Five concurrent distinct keys produced three pending proposals under the default cap in the integration test. A pending proposal still requires a host decision.

[MDN sessionStorage, 12 October 2026](https://developer.mozilla.org/en-US/docs/Web/API/Window/sessionStorage) distinguishes a reload from closing the tab. A committed receipt can outlive the draft.

**Database delay experiment.** I called the actual core functions as the web role, through a local TCP relay with no added delay and then with 20 ms added to each PostgreSQL-to-driver data chunk. Both conditions used the relay. The delay applied once per chunk, with possible overlap. A statement can involve several chunks. This does not simulate a 20 ms mobile link or establish a hosted database round trip. One warm-up and five fresh households per condition, one requester per household, two adults, one room, 1 to 4 March 2027, no external scheduler. Medians exclude fixture setup and counter collection.

| Operation in order | SQL calls | Local ms | With delay ms |
| --- | ---: | ---: | ---: |
| Public availability | 6 | 4.30 | 132.60 |
| First submission | 13 | 13.74 | 445.03 |
| Identical submission, same key | 4 | 3.63 | 131.52 |
| Read private receipt | 4 | 4.42 | 132.71 |
| Host confirms version 1 | 54 | 71.69 | 2,193.29 |
| Host repeats that answer and version | 5 | 6.19 | 177.78 |

All measured sequences returned the same request ID on resend, a pending receipt before confirmation, the same visit ID on replay and one visit in the database. Replaying a completed decision does less work by definition. The 54-to-5 ratio cannot quantify a speedup for first confirmation.

**Why confirmation is different.** Submission serializes one requester and listing. Confirmation takes the household lock, checks host and version, locks the proposal, rechecks current dates, terms and rooms, creates the invitation, holds and confirms inside a savepoint, and records the outcome. A competing booking can produce `needs_new_selection`. A conflicting repeat does not replace a final answer. The first confirmation trace included two transaction pairs, a savepoint, repeated allocation and visit reads and two scheduled-job insertion attempts. After commit, schedule synchronization checks for cancellation and existing work again. Two attempts do not establish two jobs. A scheduling failure can leave a committed stay with the durable job still available to the tick runner.

The database requires the combination of household, requester and request key to be unique. It also excludes overlaps for the same room. The concurrency tests include twenty final-room races, a race without the household lock and concurrent dates for one invitation.

**When a reply disappears.** Existing browser tests reset connections after fetching the response and verify the outcome after retry. That alone leaves the first write uncertain. I repeated both actions in Chromium on a fresh development server with local Auth. A separate SQL connection read committed state after each HTTP 200 and before Playwright dropped it. For the guest's structured 1 to 4 March request, the database already held one pending proposal and zero visits. Retrying with the same Send button returned that receipt. For the host, the database already held one confirmed request and one visit. Confirming again preserved both IDs and counts. The guest saw “Confirmed” on reload. This browser test covered one booking. The core trials above used separate households.

**Other ways to check the outcome.** The host notification link opens the pending card or a final outcome. The guest's confirmed receipt reads live visit state and offers a retry if the read fails. Withdrawal also works from the server-rendered receipt before client scripts load, with a connection. After a reload, request history is a second way to see the committed result. Opening history runs a scoped expiration update before the read, so its work can include writes and lock waits.

<details>
<summary>Sources for F4</summary>

- **Selection, receipt and replay** `src/components/guest/stay-selection-form.tsx:50-81`, `src/lib/auth/stay-request-draft.ts:10-34`, `src/lib/auth/stay-request-draft.ts:43-67`, `src/components/guest/request-review.tsx:46-90`, `src/app/[locale]/requests/actions.ts:36-85`, `src/app/[locale]/requests/actions.ts:103-130`, `src/core/booking/stay-requests.ts:52-56`, `src/core/booking/stay-requests.ts:77-97`, `src/core/booking/stay-requests.ts:128-158`, `src/core/booking/stay-requests.integration.test.ts:66-76`, `src/core/booking/stay-requests.integration.test.ts:152-164`
- **Host confirmation and scheduling** `src/app/[locale]/(host)/stay-decision-actions.ts:21-37`, `src/core/booking/decide-stay-request.ts:112-186`, `src/core/booking/decide-stay-request.ts:207-297`, `src/core/booking/public-stay-search.ts:140-199`, `src/core/booking/holds.ts:172-215`, `src/core/booking/holds.ts:279-320`, `src/core/reconfirmation/jobs.ts:119-152`
- **Database constraints and concurrent requests** `supabase/migrations/20261121000200_stay_requests.sql:31-43`, `supabase/migrations/20260831000100_core.sql:90-108`, `src/core/booking/holds.concurrency.test.ts:181-195`, `src/core/booking/holds.concurrency.test.ts:229-254`
- **Browser retries, receipt and history** `tests/e2e/guest-conversation.spec.ts:137-169`, `tests/e2e/stay-request.spec.ts:128-151`, `tests/e2e/stay-decision.spec.ts:97-146`, `tests/e2e/stay-request.spec.ts:222-249`, `src/app/[locale]/review-stay/[id]/page.tsx:19-43`, `src/app/[locale]/requests/[id]/page.tsx:45-70`, `src/components/guest/request-review.tsx:199-207`, `src/app/[locale]/requests/page.tsx:34-44`, `src/core/booking/stay-requests.ts:59-75`, `src/core/booking/stay-requests.ts:184-188`, `src/core/booking/stay-requests.ts:237-254`

</details>

## F5 Data volume

**Host overview.** Each scale point used a single synthetic household with N distinct parties, one converted invitation, confirmed one-night visit and room assignment per party, on consecutive nonoverlapping dates. The number of future stays was the smaller of half the sample and 50. I analyzed the four tables, then ran the SQL from the indicated readers with bound household and time parameters. These are medians of seven warm PostgreSQL executions after one discarded execution, in milliseconds. There were no contacts or outbox rows for these parties.

| SQL read | 10 | 100 | 500 | 1,000 | Evidence from the last plan |
| --- | ---: | ---: | ---: | ---: | --- |
| Parties for invitation capture | 0.056 | 0.839 | 0.922 | 1.825 | Two indexed subqueries, 1,000 loops each, 6,019 shared buffer hits overall |
| Cancellation choices | 0.042 | 0.576 | 0.586 | 1.145 | Latest visit searched 1,000 times for at most 100 results, 3,048 hits |
| Visible upcoming visits | 0.038 | 0.072 | 0.155 | 0.289 | 50 rows, latest start first |
| Delivery facts | 0.057 | 0.108 | 0.379 | 0.787 | 1,000 rows for those 50 visible visits |

The first two correlated reads ran inside SQL. They were not thousands of client requests. The party subqueries switched from sequential to index scans between 100 and 500. The delivery panel skips facts when there are no upcoming visits. Otherwise it builds a map from the wider read. Under the tested distributions, 500 and 1,000 facts corresponded to 10× and 20× the rendered count. The broader history of contacts, notifications and deliveries was not populated in this experiment.

**Directory.** The published-name lookup normalizes the query, applies a substring test and sorts by name and handle. It reads up to 11 matches to display ten. On 100 then 10,000 synthetic published listings, the plans scanned all rows, with top-N sorting for a common term. Median execution was 0.037 then 1.198 ms when all matched, 0.019 then 0.697 ms when none matched. Both data sets were rolled back. Even this 100-fold increase in rows yielded little absolute local delay.

**Request history.** I submitted and withdrew one proposal for a synthetic guest, then copied its shape with distinct keys and hourly timestamps. At 20 and 200 recent receipts, the web role read 20 and 200 records. The website returned 20 and 200 distinct detail links (75,142 and 157,942 decoded bytes). The assistant projection returned 20 in both cases and flagged truncation only in the second. Its underlying SQL read 10× what the second answer showed, taking 0.50 ms in that sample. The chat status branch also slices after loading history. The full history has a separate consumer on the website. Retention removes older unconfirmed terminal requests when maintenance runs and scrubs confirmed proposals. Typical account volume is unknown.

<details>
<summary>Sources for F5</summary>

- **Host overview** `src/app/[locale]/(host)/page.tsx:143-148`, `src/app/[locale]/(host)/page.tsx:302-307`, `src/components/host/cancellation-panel.tsx:29-33`, `src/components/host/guest-delivery-panel.tsx:21-44`, `src/components/host/guest-delivery-panel.tsx:53-66`, `src/core/notifications/guest-outbox.ts:317-349`
- **Directory** `src/app/[locale]/stays/page.tsx:18-27`, `src/core/booking/public-listings.ts:5`, `src/core/booking/public-listings.ts:18-54`, `supabase/migrations/20261121000100_household_public_listings.sql:1-18`
- **Website, assistant and retention** `src/core/booking/stay-requests.ts:169-188`, `src/core/booking/stay-requests.ts:222-235`, `src/app/[locale]/requests/page.tsx:34-57`, `src/mcp/tools.ts:251-264`, `src/mcp/projections.ts:13`, `src/mcp/projections.ts:94-108`, `src/core/booking/guest-conversation.ts:287-306`, `supabase/migrations/20261121000200_stay_requests.sql:70-84`

</details>

## F6 Lost work and replies

A failure before send, a committed change with no reply and a failed follow-up have different outcomes. A lost response alone cannot establish whether a POST took effect. [RFC 9110 §9.2.2, June 2022](https://www.rfc-editor.org/rfc/rfc9110.html#section-9.2.2) ties automatic retry to known request semantics or evidence that the first request did not apply.

### A saved host decision can wait with no work queued

**Reproduced on the local development server.** This is an interrupted agent task asking the host for approval, separate from the direct public proposal in F4. I seeded an interrupted guest submission, a matching pending decision and 30 completed household capture attempts in the last hour. The fixture isolates the decision and queue boundary. It does not model how often a real home reaches this limit.

1. Approve returned HTTP 500. The row said `approved`. Both `applied_run_id` and `application_error` were null. There were zero resume runs.
2. On reopening Today, the card said “Your decision was saved and is being applied.” It had no retry button or other control.
3. Separately calling the same recording and enqueue functions produced “Agent request limit reached; try again later”. After aging the 30 rows to 61 minutes, replaying the identical answer as the same host queued one run. This required an explicit new call. I did not observe automatic recovery or completion.

The action saves and clears the error before it tries to queue. The household cap is checked before insert. The page shows an unapplied answer but exposes Retry only when an application error exists. The existing worker failure and lease recovery paths operate on created runs. They have no resume row to reclaim in this case. The health query in F7 does not count this state.

**A second limit survives the hourly reset.** In a separate database probe I queued the same resume intent three times, setting its run to failed and the decision error to a synthetic worker failure after each enqueue. A fourth identical attempt cleared the error and raised “Agent request retry limit reached”. After moving the run start back 61 minutes the same check still rejected it. One failed row remained at three attempts. The card condition therefore points to the applying message again. The database transitions were tested. The last display is inferred from the same reader.

<details>
<summary>Sources for F6, host decisions</summary>

- **Recording, queue admission, card and health** `src/core/decisions/host-decision.integration.test.ts:23-45`, `src/app/[locale]/(host)/actions.ts:156-184`, `src/core/decisions/host-decision.ts:27-47`, `src/agent/run-task.ts:867-891`, `src/agent/run-task.ts:903-944`, `src/app/[locale]/(host)/page.tsx:121-129`, `src/app/[locale]/(host)/page.tsx:187-188`, `src/components/host/pending-decisions.tsx:167-194`, `messages/en.json:361`, `src/agent/run-task.ts:289-336`, `src/core/reconfirmation/jobs.ts:707-762`
- **Retry limit and card state** `src/agent/run-task.ts:816-831`, `src/agent/run-task.ts:1016-1025`, `src/core/decisions/host-decision.ts:30-45`, `src/components/host/pending-decisions.tsx:167-194`

</details>

### A calendar subscription can exist without a usable link

**Reproduced.** Playwright let the Rooms POST reach the development server and receive HTTP 200, verified one active feed, then reset the browser connection before delivering the response. The page showed an error. Reopening Rooms showed the label and no URL. Issuing the same label again left two active rows with one newly visible URL. The original can be revoked by ID. The stored hash cannot supply the lost URL. No external calendar subscribed during this test.

Each issue creates a fresh token. Listing reads feed metadata. A conditional feed read still resolves the token, selects up to 500 calendar events including eligible cancellations, renders and then compares the ETag. A 304 saves the body while retaining that work.

### Email verification and cancellation can succeed without a usable confirmation

**Verification.** A guest without an account opened a verification link for a synthetic visit awaiting reconfirmation. I sent the verification POST through an isolated Playwright request context so its cookies could not reach the tab, checked the committed row, then reset the browser response. The server returned 200 with a session cookie and the contact became verified. The tab had no guest cookie. The verification link now showed invalid. On a settled navigation to the guest session page, the browser reached sign-in. The original invitation still opened the visit.

**Cancellation.** I then cancelled from that invitation and dropped the 200 response after checking the visit and link. The database said cancelled and revoked. The original link now showed invalid, so this guest could no longer read the outcome there. No email was sent.

<details>
<summary>Sources for F6, calendar and guest links</summary>

- **Issue, revoke, list and read** `src/app/[locale]/(host)/calendar-actions.ts:20-43`, `src/core/calendar/calendar-feed.ts:40-95`, `src/app/[locale]/(host)/room-data.ts:196-201`, `src/components/host/calendar-feed-controls.tsx:42-60`, `src/core/calendar/calendar-feed.ts:105-180`, `src/app/calendar/[token]/route.ts:23-37`
- **Verification, cancellation and revoked links** `tests/e2e/guest-email.spec.ts:20-47`, `src/app/[locale]/guest/verify/page.tsx:26-56`, `src/app/[locale]/guest/email-actions.ts:97-105`, `src/lib/auth/guest-email-session.ts:12-27`, `src/app/[locale]/guest/page.tsx:33-43`, `src/app/[locale]/g/[token]/actions.ts:139-152`, `tests/e2e/guest-link.spec.ts:52-65`

</details>

### A slow answer can erase the next question

**Reproduced.** On the signed-in search page I held a successful answer to “Did the hosts confirm?” after it reached the browser proxy. Ask was disabled but the input accepted “Second question”. Releasing the response cleared all 15 new characters. In a separate offline submission, the 15-character unsent draft survived in memory with error feedback and a link to structured search. No new POST appeared in 2.5 seconds after reconnect.

The client retains eight exchanges and clears the current input on a successful return. A sign-in result clears the conversation. The session lookup distinguishes an Auth outage, but its user-only wrapper returns null for either unavailability or sign-out. That can trigger the sign-in branch. A thrown error has a separate unavailable branch. The status command checks the requester again and reads receipts directly. The browser sends the current message and criteria, without the prior transcript. When interpretation needs Bedrock it uses one attempt with an 8 s abort signal. This bounds that call only. No live Auth outage or Bedrock call was induced.

<details>
<summary>Sources for F6, conversation</summary>

- **Client state, Auth and search** `src/components/guest/guest-conversation.tsx:56-81`, `src/components/guest/guest-conversation.tsx:108-113`, `src/components/guest/guest-conversation.tsx:288-307`, `src/app/[locale]/stays/conversation-actions.ts:15-32`, `src/lib/auth/verified-requester.ts:5-8`, `src/lib/auth/session-user.ts:23-59`, `src/lib/auth/session-user.test.ts:93-109`, `src/core/booking/guest-conversation-contract.ts:11-43`, `src/core/booking/guest-conversation.ts:29-38`, `src/core/booking/guest-conversation.ts:287-335`, `src/core/booking/guest-conversation-model.ts:12-32`

</details>

## F7 Background work

### Reminder preparation and execution

**Local measurement.** I created a home with distinct confirmed visits, one assigned room on nonoverlapping dates, and a due reconfirmation chase per visit. I called `dispatchDueJobs` scoped to that home with the real web-role `enqueueAgentTask`, system clock and inert external scheduler. No worker ran. All jobs became linked to queued runs. A single-job sample made 37 statements and took 42 ms. A full 25-job sample made **730 statements** and took 410 ms. Each sample represents one execution.

The full sample included 126 BEGIN and 126 COMMIT statements, 75 advisory lock calls, 52 stale-run update statements and 25 usage aggregates. A claim takes one eligible row with `SKIP LOCKED`. Preparation rechecks it, updates the visit and schedules escalation. The dispatcher reconciles stale runs once and each enqueue repeats reconciliation for the home. Admission aggregates the home's run history under a lock, even though the tick task is exempt from the numeric cap. The 26 reconciliation passes explain the 52 statements. They do not mean 52 runs changed. The retention function can redact run content without removing the row.

**Conditional capacity.** The configured tick runs once per minute with a 300 s function limit. It prepares up to 25 jobs serially, suppresses opportunistic dispatch for them, selects at most two eligible runs globally in one pass, waits for both executor calls, then dispatches host and guest mail in order. With 25 eligible queued runs, no competing work, no other consumer and two successful selections per invocation, the final selection requires at least 13 invocations. At exact one-minute spacing that is 12 minutes from first selection to last. This calculation assumes a fixed batch and cadence. Real throughput was not measured.

**What the executor acknowledges.** Interactive web dispatch can start after the web response. For the cron queue, the `execute_run` handler waits for execution to settle. It catches a worker rejection, reports it and can still return `accepted`. The separate `scheduled_tick` operation can acknowledge while work continues. The slower of the two queue calls can delay both mail stages. Commit `1f43ca1` introduced the wait for queued AgentCore execution.

**Failure before a worker claim.** In a fresh local database I prepared three distinct chase runs and injected a transport error at the executor boundary, before any worker claim. At simulated minutes 0, 1 and 2, each pass picked runs 1 and 2. All three rows stayed queued at zero execution attempts. After aging the queue and job claim timestamps by 11 minutes, dispatch reclaimed no jobs. Health counted three stale jobs and 660 seconds of unclaimed work. A fourth pass still selected only 1 and 2. The drain reported two failures and included both IDs in `claimedRunIds` each time. That field alone does not establish a database claim.

With the same three queued rows, I also ran the real `acceptAgentRunExecution` wrapper with a rejecting execution callback. Two failures were reported inside the wrapper. The drain counted two dispatched and zero failed. No row advanced. An ongoing failure before claim can therefore delay unrelated newer work in this queue. The scheduler skips stale jobs linked to queued or running work. A successful claim or a different consumer changes the conditions. This test used no live service.

**Recovery after claim.** Claims use tokens and deadlines. The queued worker sets a four-minute deadline, with a five-second margin in the model budget. The direct claim query also recognizes six-minute-old claims. The normal dispatch path reconciles expired deadlines first. A missed worker deadline can requeue eligible work below three execution attempts. Terminal recovery can release an associated decision. Scheduled failures wait one then five minutes and quarantine on the third failed attempt. Explicit replay resets a quarantined job. Completion checks required notification rows. The health reader times out after two seconds and flags stale or retrying work and oldest unclaimed work over ten minutes. That check cannot establish inbox delivery.

<details>
<summary>Sources for F7, scheduling and execution</summary>

- **Preparation and admission** `src/core/reconfirmation/jobs.ts:15-18`, `src/core/reconfirmation/jobs.ts:200-275`, `src/core/reconfirmation/jobs.ts:498-540`, `src/core/reconfirmation/jobs.ts:613-649`, `src/core/reconfirmation/jobs.ts:707-762`, `src/core/reconfirmation/state-machine.ts:48-68`, `src/agent/run-task.ts:111-120`, `src/agent/run-task.ts:773-780`, `src/agent/run-task.ts:867-870`, `src/agent/run-task.ts:903-944`, `supabase/migrations/20261015084815_drop_demo_schema.sql:43-60`
- **Cadence, dispatch and executor response** `vercel.json:9-18`, `src/app/api/ticks/route.ts:12-33`, `src/agent/queue.ts:29-59`, `src/agent/queue.ts:83-102`, `src/agent/client.ts:51-72`, `src/agent/client.ts:131-137`, `src/agent/client.ts:75-100`, `src/agent/runtime/handler.ts:67-116`, `src/agent/runtime/async-execution.ts:22-36`, `src/agent/runtime/async-execution.test.ts:49-60`, `src/agent/runtime/handler.test.ts:134-154`, `src/core/reconfirmation/jobs.ts:279-294`
- **Queue, stale jobs and health** `src/agent/queue.ts:33-50`, `src/agent/queue.ts:83-102`, `src/agent/run-task.ts:652-697`, `src/core/reconfirmation/jobs.ts:613-635`, `src/agent/runtime/async-execution.ts:22-36`, `src/app/api/health/health.ts:42-70`
- **Claims, retries, quarantine and deadlines** `src/agent/run-task.ts:457-479`, `src/agent/run-task.ts:638-697`, `src/core/reconfirmation/jobs.ts:296-308`, `src/core/reconfirmation/jobs.ts:336-352`, `src/core/reconfirmation/jobs.ts:573-602`, `src/core/reconfirmation/jobs.ts:707-762`, `src/core/reconfirmation/jobs.ts:808-845`, `src/app/api/health/health.ts:14-19`, `src/app/api/health/health.ts:35-84`, `src/app/api/health/health.ts:117-123`, `src/app/api/health/route.ts:19-43`

</details>

### Host and guest mail have different retry behavior

**Host retry race reproduced with a fake sender.** I isolated one eligible host alert using an injected clock eight days ahead of the other local fixtures and verified the sole recipient was synthetic. The first call threw. A dispatch four minutes later made no call. At minute six I held the reclaimed send open, completed a second dispatch, then released the first. Both returned one sent. Three calls including the failure left one sent row. **No email left the machine.** This demonstrates two attempts for one retry, without evidence of two real deliveries.

**Late failure, separate probe.** With a second synthetic alert I let the newer retry succeed, observed `sent`, then made the older retry throw. The row changed to `failed`. Another dispatch at the same clock time called the stub again and returned to `sent`. Both final writes match on ID alone. An ambiguous timeout or failure to store a provider response can also enter the host retry path. Those two provider scenarios are source inferences.

A new host ping has a unique claim. Reclamation uses age since original creation. The first reclaim leaves that timestamp old, so a second dispatch can change `sending` to `sending` and also send. The host dispatcher iterates candidates serially with no batch limit in the selector, rendering before deciding whether to skip an existing ping. Existing tests cover ordinary repeats and the five-minute boundary.

**Guest mail.** The guest dispatcher processes up to 25 items serially. It refreshes a five-minute lease, checks current consent and records authorization before sending. Accepted attempts can restore sent state. Explicit failures can retry after five and ten minutes, with three attempts total. An ambiguous send becomes `UnknownDelivery` and is excluded from automatic retry. A verification uncertainty has distinct guest feedback. The SES client makes one attempt. A timeout can follow provider acceptance, as described in the [AWS SES sending error guide](https://docs.aws.amazon.com/ses/latest/dg/troubleshoot-error-messages.html).

<details>
<summary>Sources for F7, email</summary>

- **Host mail** `src/core/notifications/email-outbox.ts:90-103`, `src/core/notifications/email-outbox.ts:189-213`, `src/core/notifications/email-outbox.ts:245-274`, `src/core/notifications/email-outbox.ts:291-340`, `src/core/notifications/email-outbox.ts:370-406`, `src/core/notifications/ses-client.ts:96-104`, `src/core/notifications/email-outbox.integration.test.ts:226-282`
- **Guest mail** `src/core/notifications/ses-client.ts:33-60`, `src/core/notifications/guest-outbox.ts:15`, `src/core/notifications/guest-outbox.ts:180-246`, `src/core/notifications/guest-outbox.ts:268-301`, `src/components/guest/guest-email-preferences.tsx:71-86`, `src/core/notifications/guest-delivery.integration.test.ts:493-541`, `src/core/notifications/guest-delivery.integration.test.ts:586-641`

</details>

## Other operations and recovery paths

These are source traces, with test evidence where cited. The browser fault results are limited to the cases identified above. The distinction that matters for a retry is whether the same identity, reviewed data and operation key survive.

### Guests and hosts

| Operation | Waiting, durable state and recovery |
| --- | --- |
| Sign in, claim, return, sign out | The browser prepares a return path before Google redirects. Callback exchanges the code and checks the account and applicable invitation or host claim. A failed return can prompt another sign-in. Sign-out allows five seconds for local session revocation and sends cookie deletions even on failure. Receiving those deletions still needs a response. |
| Capture an invitation or recover a link | The mounted form retains a capture UUID for a retry. Starting a new submission or remounting can create a different ID. Version 2 ties intent to host and capture ID and guards changed input. The creator can inspect history five runs at a time. Recovery checks the completed run and live invitation. Legacy replacement needs confirmation. Missing evidence, revocation, cancellation or expiry can prevent recovery. |
| Submit an invitation, change a stay or reconfirm | Submission enqueues a run. A change request also queues work. A direct yes needs no run key. It changes only a pending reconfirmation. A stale yes after escalation has no effect. The private request route verifies ownership and checks pre-arrival state. Identical guest submissions, legacy captures and host room requests use fixed ten-minute time buckets. Two close retries can straddle a boundary. Queued change keys also depend on the current visit state. A new run key alone does not prove a duplicate visit. The home lock and existing-visit check still apply. |
| Cancel an invitation or visit | The transaction locks the home, verifies the caller and compares the reviewed visit ID and dates. Moved dates require a fresh review. Already cancelled is a no-op inside this function. Successful cancellation revokes the link. A token-only caller who lost the success page can then see an invalid link on return. A linked account can still see cancelled visits within its history window. |
| Register, verify or disable email | Each registration advances the generation and cancels older pending work. Disabling email withdraws consent, advances the generation again and marks queued, sending and failed rows as cancelled. Three registrations can exhaust the allowance until 24 hours after the last registration. Verification on POST commits before the return session reaches the browser. F6 confirms loss of the session despite successful verification. The return link has a separate validity check. |
| Room inventory, opening or closing dates, private blocks and proposals | The ledger loads five groups concurrently. Direct block and override creation assign a fresh UUID on each server invocation. Core checks keyed replay and conflicting occupancy. After a lost reply another submission can conflict. The ledger displays stored controls. The client preserves invalid fields and shows a pending, saved or error state. Natural-language proposals have separate request, apply and dismiss actions. |
| Settings, household policy, public listing, host email | Settings reads mail preferences then listing. Policy writes distinguish stale versions. Listing changes set household publication state. Email preference upserts the host's row. On an exception that action logs and returns without a failure result. Reloading settings reads persisted state. |
| Calendar, activity and current outcomes | Calendar reads the selected month. Activity combines audit and notification entries and returns 20. Today displays eight current outcomes with escalated and pending visits first. The capped lists do not establish that older entries are absent. |
| View or forget guest memory | When enabled, all invited parties start separate memory reads. Each reads all pages and sorts records. A single rejected promise rejects the combined read. Forget reads pages, deletes records in batches of 100, then deletes events one by one before recording a local audit. An interruption can leave partial external deletion. The host action logs failure and a subsequent panel read can show remaining records. No live memory provider was tested. |

<details>
<summary>Sources for guest and host operations</summary>

- **Sign in, claim, return, sign out** `src/app/[locale]/sign-in/sign-in-button.tsx:25-67`, `src/app/auth/prepare/route.ts:19-27`, `src/app/auth/callback/route.ts:23-82`, `src/lib/auth/stay-sign-in-path.ts:4-26`, `src/app/auth/sign-out/route.ts:8-17`, `src/app/auth/sign-out/route.ts:27-64`
- **Capture an invitation or recover a link** `src/components/host/capture-invitation-form.tsx:59-85`, `src/components/host/capture-invitation-form.tsx:194-220`, `src/agent/run-task.ts:732-770`, `src/agent/run-task.ts:810-848`, `src/agent/run-task.ts:986-994`, `src/app/[locale]/(host)/capture-history.ts:5-31`, `src/core/booking/capture-links.ts:37-65`, `src/core/booking/capture-links.ts:86-117`
- **Submit an invitation, change a stay or reconfirm** `src/core/booking/guest-actions.ts:126-194`, `src/app/[locale]/requests/visit-actions.ts:17-55`, `src/core/booking/requested-visit.ts:19-31`, `src/agent/run-task.ts:991-1025`, `src/core/booking/holds.ts:172-193`, `src/core/reconfirmation/apply-guest-answer.ts:26-64`, `src/core/reconfirmation/state-machine.ts:71-94`
- **Cancel an invitation or visit** `src/core/booking/cancellation.ts:26-92`, `src/core/booking/cancellation.integration.test.ts:235-277`, `src/core/booking/cancellation.integration.test.ts:283-307`, `src/core/booking/invitations.ts:327-336`, `src/app/[locale]/g/[token]/page.tsx:38-59`, `src/app/[locale]/guest/actions.ts:160-177`, `src/lib/auth/guest-account.ts:45-67`
- **Register, verify or disable email** `src/core/notifications/guest-contact.ts:152-171`, `src/core/notifications/guest-contact.ts:247-292`, `src/core/notifications/guest-contact.ts:308-335`, `src/app/[locale]/guest/email-actions.ts:97-105`, `src/app/[locale]/guest/return/route.ts:8-26`, `src/core/notifications/guest-delivery.integration.test.ts:714-748`
- **Room inventory, opening or closing dates, private blocks and proposals** `src/app/[locale]/(host)/room-data.ts:81-201`, `src/app/[locale]/(host)/room-actions.ts:47-88`, `src/app/[locale]/(host)/room-actions.ts:111-124`, `src/app/[locale]/(host)/room-actions.ts:166-179`, `src/app/[locale]/(host)/room-actions.ts:202-295`, `src/core/rooms/operations.ts:277-324`, `src/core/rooms/operations.ts:401-465`, `src/components/host/room-action-form.tsx:22-49`
- **Settings, household policy, public listing, host email** `src/app/[locale]/(host)/settings/page.tsx:30-42`, `src/app/[locale]/(host)/policy-actions.ts:24-43`, `src/core/booking/public-listings.ts:84-111`, `src/app/[locale]/(host)/actions.ts:193-214`
- **Calendar, activity and current outcomes** `src/app/[locale]/(host)/calendar/page.tsx:40-64`, `src/app/[locale]/(host)/activity/page.tsx:38-56`, `src/components/host/host-outcomes.tsx:44-54`
- **View or forget guest memory** `src/app/[locale]/(host)/guests/page.tsx:21-38`, `src/app/[locale]/(host)/memory-data.ts:33-77`, `src/core/memory/forget.ts:27-86`, `src/app/[locale]/(host)/actions.ts:216-250`

</details>

### Following a run

The internal task endpoint checks authorization, validates a task and returns the enqueue result or an error. For a queued task the durable run ID is the handle for observing later work.

The status page reads an authorized snapshot and a server-derived duration. The polling endpoint joins the run to all matching timeline events before checking the viewer. Only authorized callers receive a snapshot. Later polls request the timeline again, with caching disabled. The two-call sample in F3 covers an empty timeline and token authority. A requester or host can use different reads.

The browser allows one active fetch in a polling cycle, pauses scheduling when hidden, and resumes on visibility. The 10 s timeout includes body reading. Non-OK responses, including a 404, share the error path. Failure delays include jitter and cap at 30 s. Manual retry remains available after the deadline. The successful delays are 1.5, 3, 5, 8, 12 and then 15 seconds. With zero response time, continuous visibility and no state change this gives 19 polls in 240 seconds or 27 in the six-minute fallback. The effect restarts on status changes. These are illustrative counts. The page measures the server duration from the client's polling start, so reopening does not measure remaining worker time.

<details>
<summary>Sources for run status</summary>

- **Task submission** `src/app/api/agent/run/route.ts:11-37`, `src/agent/run-task.ts:189-199`
- **Status and timeline** `src/app/[locale]/runs/[id]/status/page.tsx:24-32`, `src/app/[locale]/runs/[id]/status/page.tsx:84-109`, `src/app/api/runs/run-data.ts:72-167`, `src/app/api/runs/[id]/route.ts:17-24`
- **Polling, deadlines and retry** `src/components/runs/run-status-poller.tsx:19-22`, `src/components/runs/run-status-poller.tsx:77-153`, `src/components/runs/run-status-poller.tsx:204-215`, `src/components/runs/run-status-poller.tsx:235-264`, `src/components/runs/run-status-poller.tsx:290-296`, `src/components/frontend-utils.ts:3-5`, `src/components/frontend-utils.ts:43-61`

</details>

### Connected assistants and browser tools

- The remote endpoint and its metadata are feature-gated. Metadata allows 300 s caching. Three read tools cover listing discovery, availability and personal request status. The access path checks the client, host identity, allowance, live user and verified email. Key and user lookups each have a three-second timeout. Refusal, rate limit and service unavailability have distinct results.
- Consent rechecks the guest and authorization request before a decision. Disconnect checks the grant before revocation and reads it again afterward. The result can remain unconfirmed when the second read fails. The connections page can reread grants.
- Browser tools depend on an optional browser interface. A missing interface or failed registration leaves ordinary forms in place. The tests supply a simulated interface. The server still checks the session and inputs. No native external assistant session was timed.

<details>
<summary>Sources for connected assistants and browser tools</summary>

- **Discovery and access** `src/app/api/mcp/route.ts:25-33`, `src/app/api/mcp/metadata/route.ts:8-15`, `src/mcp/tools.ts:101-159`, `src/mcp/tools.ts:251-264`, `src/lib/auth/assistant-bearer.ts:51`, `src/lib/auth/assistant-bearer.ts:90-95`, `src/lib/auth/assistant-bearer.ts:112-155`, `src/lib/auth/assistant-bearer.ts:214-228`
- **Consent and revocation** `src/app/[locale]/oauth/consent/page.tsx:27-35`, `src/lib/auth/assistant-consent.ts:64-119`, `src/lib/auth/connected-assistants.ts:46-91`, `src/app/[locale]/assistants/page.tsx:29-33`
- **Browser integration** `src/components/webmcp/register-tools.ts:3-20`, `src/components/webmcp/public-registration.tsx:43-64`, `src/components/webmcp/guest-registration.tsx:13-57`, `src/app/[locale]/stays/actions.ts:16-32`, `tests/e2e/webmcp-registration.spec.ts:14-18`

</details>

## Test record and scope

**Candidate.** The coordinator ran sequential checks on a clean tracked export of `c28dedbe17100e0e8d5e11776bfb86f3f48c58a7` with the local installed dependencies copied separately. I counted 23 page files, 11 route handlers and 17 localized server-action modules. This inventory includes display and redirect routes. A separate timing sample for every route, action and combination of flags was outside the observed data. The build identifier was `IPXGx1f9_JedAZIfvL9Ao`. No deployment, production household, hosted SQL, real OAuth provider, mail recipient, remote model or paid service was used for the experiments.

**Runtime.** Node 24.24.0, pnpm 11.22.0, Next.js 16.5.0, React 19.3.1, postgres.js 4.2.0, Supabase CLI 3.8.0, PostgreSQL 17.12, Vitest 4.1.12 and Playwright 1.65.2. Chromium 159.0.8154.6 and WebKit 27.2 with an iPhone 13 profile. A loopback TLS relay allowed the Spanish WebKit run after local HTTP failed. The mobile profile emulates a phone on a desktop browser engine.

**Reproduction boundary.** A separate disposable Supabase project used different ports and project ID, local Auth with external Google disabled, PostgreSQL, Kong and REST. A fresh start applied the seed and all 38 migrations through `20261125000100`. No original project stack was reset. Fixture setup used administrative rights only locally. Request counts and SQL plans used `layalga_web_runtime`. The default household had one host, two invited parties, two visible rooms and one withheld room. Local Auth sessions used synthetic identities.

The browser suite and browser probes in F6 used the development server and scripted runtime. F1 to F3 used `next start` for production-build behavior. Local HTTP and absent provider settings do not meet the deployed environment contract. The production-build probes used the room preference fallback, disabled email and no remote worker. The F7 mail probe enabled the code path with a test address and injected sender. No real service latency is included.

**SQL accounting.** I took differences of top-level [PostgreSQL 17 pg_stat_statements](https://www.postgresql.org/docs/17/pgstatstatements.html) counters for the web role before and after each isolated operation or repeated group. Counts include transaction control and exclude nested statements, Auth roles and setup work. They are neither packet counts nor independent round trips. The database client sets four connections per pool, disables prepared statements and sets the pipeline limit to one with a Supavisor compatibility comment. Direct loopback PostgreSQL did not exercise hosted pooling. The application factory supplies no queue or query timeout. The installed driver's defaults are 30 seconds for connecting and zero for the queue and query timers. With zero, those timers are disabled. The URL, environment and database can impose other limits. The two-second health check says nothing about a waiting booking transaction.

For F5 I extracted the four reader queries and the directory query with parameters substituted for template expressions. I used `EXPLAIN (ANALYZE, BUFFERS, TIMING OFF, FORMAT JSON)`, read execution time and checked actual loops and shared hits. Buffer hits can revisit the same block. See [PostgreSQL 17, Using EXPLAIN §14.1](https://www.postgresql.org/docs/17/using-explain.html). The probes used small, warm samples and fixed input distributions. They do not measure throughput under contention, cold disk, field percentiles or mobile CPU cost.

| Sequential local check | Outcome | Coverage boundary |
| --- | --- | --- |
| `pnpm run test:unit` | 1,297 passed in 168 files | Unit and component checks |
| `pnpm run test:integration` | 424 of 425 passed, one failing file out of 59 | Date-sensitive invitation case below |
| `pnpm run test:e2e` | 78 passed, 71 Chromium and 7 mobile WebKit | The filter invocation ran the full suite. Script and hydration warnings appeared in development output. Their cause was not isolated. |
| `pnpm run build` | Passed | Clean production build after separating development output. No release certification. |

**Failed test.** The invitation test sets its app clock to 5 September 2026 and confirms a 10 to 15 December stay. It expects to retrieve a token expiring at 00:00 UTC on 22 December. The lookup compares with PostgreSQL `now()`. On 26 December it returned no invitation. In a separate control, the same synthetic token was absent with 22 December expiry and present with 22 January 2027 expiry. The test stopped before its later rescheduling, shortening and revocation assertions. This explains the failure on this date. It does not show early expiry for a valid live link.

**History and compatibility.** The local `main` reference was `78714c7a1a4c998be3ca2c4be1e1bc8818ae4b03`. Within `src`, `supabase` and `package.json`, the comparison to the candidate included dependencies, tests and the worker change, with no migration difference. Changes `3b64601` and `d41521f` guard release of failed run work. The passing tests cover reclamation and a requeued worker that fails. F6 occurs before a resume run exists. Earlier capture payloads and queued resumes lacking a locale remain relevant after a code update. The fresh local schema does not recreate a production upgrade history.

<details>
<summary>Sources for tests and runtime</summary>

- **Runtime and browser configuration** `package.json:6`, `package.json:50-54`, `package.json:61`, `package.json:73`, `playwright.config.ts:21-63`
- **Household and identity fixtures** `src/test-support/fixture-household.ts:78-113`, `src/test-support/fixture-household.ts:183-257`, `src/test-support/host-session.ts:20-65`, `tests/e2e/helpers/requester.ts:9-61`, `src/test-support/local-supabase.ts:39-52`
- **Environment and provider paths** `src/lib/server/env.ts:81-173`, `src/core/memory/room-preferences.ts:123-174`, `src/core/notifications/email-outbox.ts:245-256`
- **Pool, timeouts and health** `src/core/db/client.ts:7-18`, `src/core/db/client.ts:81-91`, `node_modules/postgres/src/index.js:511-557`, `node_modules/postgres/src/pool.js:78`, `node_modules/postgres/src/pool.js:200-208`, `node_modules/postgres/src/startup.js:86`
- **Invitation test and expiry** `src/core/booking/invitations.integration.test.ts:297-337`, `src/core/booking/invitations.ts:84-86`, `src/core/booking/invitations.ts:308-336`
- **Lease recovery and older payloads** `src/agent/run-task.ts:305-336`, `src/agent/interrupt-resume.test.ts:237-264`, `src/agent/task.ts:78-95`, `src/app/[locale]/(host)/capture-history.ts:21-31`

</details>

**External references.** All linked primary documentation was opened on 26 December 2026. Version or update information appears with each link where available. The [Web Vitals guidance, 31 October 2024](https://web.dev/articles/vitals) uses field data at the 75th percentile separated by mobile and desktop. No field LCP, INP or CLS distribution was measured. Hosted network distance, real household sizes, concurrency, retry frequency, long outages, device restarts and provider failures remain unknown. They prevent an estimate of how many people experience each result or what a change would save across the site.

## Research handoff

The owner authorized research and independent challenge. The coordinator owns this report and all runtime evidence. Two read-only investigators separately traced durable writes and UI interactions, tests and recovery paths. Each had one slot, an eight-minute budget, no file ownership, services, tests or external actions, and returned source locations and counterexamples. I checked the relevant readers and writers and ran the local fault probes. The local Graphify index supplied orientation only. The work compared the source at the recorded commit directly. The optional overlay `.rpi/project/rpi-research.md` was absent. No project override applied.

The coordinator verified workdir, daemon, container and network IDs, volume, mounts and consumers against the original disposable receipt before scoped disposal. Project `layalga-audit-c28d` used Auth `0642b81e36c9`, database `6be2b9fb1dce`, gateway `c5b72bf2a3fb`, REST `f05f79a25f31`, network `f5c62230bc04` and volume `supabase_db_layalga-audit-c28d`. The project, synthetic data and separate export were removed. Final inventory found no project containers, network, volume or listeners on 3178–3180 and 56321–56322. The same ownership checks and disposal were repeated for both follow-up projects.

| Follow-up | Project and volume | Removed identities and checks |
| --- | --- | --- |
| Queue, retry cap and late mail result | `layalga-audit-q-c28d`, `supabase_db_layalga-audit-q-c28d` | PostgreSQL `06b64837f70c`, network `04817afa75f1`. Port 56422 clear. |
| Lost request, confirmation, verification and cancellation replies | `layalga-audit-r-c28d`, `supabase_db_layalga-audit-r-c28d` | PostgreSQL `f5d17383c2f9`, Auth `ae1d138287c2`, gateway `57130bdda80a`, REST `5a048a457ae6`, network `6d3bae8a088f`. Ports 3182, 56521 and 56522 clear. |

Only local ownership records remain. No delegated resources remain.

### Independent challenge and final findings

A third investigator reviewed the finished draft in a separate context. One slot, five-minute limit, read-only report, source and arithmetic review, no edits, services, tests or external access. The requested result was a list of claims that failed or survived challenge with citations. The reviewer did not repeat the runtime probes. I resolved the objections as follows.

| Challenge | Final disposition |
| --- | --- |
| F1 could be read as a promised speedup | Retained the 6.37× ratio only for the tested sequence. Added the common-delay calculation, provider boundary and independent submission path. |
| F4 timing of the first commit | Reproduced both browser actions and read committed IDs before dropping each reply. The original tests alone could not prove that timing. |
| F6 retries and stale answers | Reproduced a separate three-attempt ceiling. Distinguished a direct reconfirmation from a queued change. Verified the one-use email and cancellation outcomes in the browser. |
| F7 acknowledgment timing and work before claim | Corrected the timing using the awaited handler and its test. Reproduced repeated selection and the mismatch between dispatch counters and stored state. |
| F7 late host mail failure | Verified that an older failed attempt can overwrite a sent row. Real inbox duplication remains unknown. |

The review did not challenge the measured image bytes, growth in SQL calls per invitation or the number of delivery rows read. Those findings retain their local scope. The audit supports a large difference for repeat search on a constrained uplink, several specific recovery gaps and measurable work that grows with data. The evidence cannot establish a general 5× to 10× gain, offline completion or the safety of removing any booking check.

This report ends at research. It records current behavior and the limits of the measurements. No application, schema, deployment or CI change was authorized or made. A design decision, estimated gain for a change and implementation require separate assessment and approval.
