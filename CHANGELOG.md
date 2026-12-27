# Changelog

All notable changes to L’Ayalga are documented in this file.

## [Unreleased]

### Security

- The check that stops the app from running as the database owner now reads the user that postgres.js connects as. From postgres.js 4.3.0, a `user` parameter in the database URL replaces the username, and the check read only the username.
- Updated Fastify 5.12.8 to 5.12.10, two security releases. The AgentCore bundle of v2.7.0 already contains 5.12.10.

### Changed

- Updated runtime dependencies: Strands Agents SDK 1.28.0 to 1.30.0, the AWS SDK clients 3.1184.0 to 3.1197.0, postgres.js 4.2.0 to 4.3.0, `@supabase/supabase-js` 2.120.0 to 2.121.0, `next-intl` 4.16.3 to 4.17.5 and `jose` 6.2.19 to 6.3.1.
- Updated `@modelcontextprotocol/server` 2.3.0 to 2.6.0. `package.json` and the override now name the same version. An invalid `initialize` or `tools/list` request from a connected assistant now gets the error code -32602 instead of -32603. Tool calls are unchanged.
- Updated development tools (`@modelcontextprotocol/client` 2.6.0, Playwright 1.66.1, Prettier 3.10.3, `tsx` 4.23.16 and type packages) and the CodeQL action 4.39.7.

## [2.7.0] - 2026-12-27

Faster stay searches, recovery after a lost connection or a lost reply, safer host email alerts and security updates. Three migrations, which only add columns and allowed status values: `20261226000100_guest_verification_recovery.sql`, `20261226000200_host_ping_attempts.sql` and `20261226000300_run_dispatch_time.sql`. Apply them before the web app deploys. The AgentCore bundle changes, so this release deploys it.

Effects of the upgrade: a saved decision that v2.6.0 shows with a retry button changes to a review when its run failed before the upgrade, and a host alert that v2.6.0 left as failed or sending is not sent again. Both stay visible on **Today**. Older versions run on the new schema but do not continue the new email retry states, so after a rollback a host alert that waited for a retry is not sent.

### Added

- **Check result** after a lost reply. A guest who confirms an email address or cancels, and a host who creates a calendar link, can ask the open page what was saved. The check never repeats the action. Guests can check for 15 minutes. A host gets the same private calendar link while the page stays open.
- A host can retry their own saved decision when its processing never started, up to three attempts. Other hosts see its progress. When the agent had already started, or the result is unclear, the card gives a reference and asks for a review instead of offering a retry. v2.6.0 offered a retry there, which could repeat work.
- A **Connection lost** page in English and Spanish for browsers that opened the site before. It covers the main guest and host pages, not links with extra parameters, run status pages or the review page that alert emails open. A small service worker (`/connection.js`) serves it only when a page cannot load. It stores no pages and sends nothing when the connection returns. An unsent draft is still lost on reload.
- **Today** warns a host when an alert email may not have arrived.

### Changed

- A repeat stay search sends only the new dates and guest counts, not the previous answer. In a local test on a slow connection, a search after 90 results uploaded 1,000 bytes instead of 59,053 and answered in 0.3 seconds instead of 2.1. A search after 90 results with long room descriptions failed before and now works.
- Forms keep the entered text when a save is slow or fails, except the note on a decision after a lost reply. After ten seconds they offer a way to check the saved record in a new tab.
- Applying or dismissing a room proposal that no longer changes anything shows a conflict instead of a success message.
- Invitation pages load one seasonal picture instead of four, and **My visits** needs 5 database statements instead of up to 305 for 100 invitations.
- Host alert emails are tried again after 5 minutes and then after 10 more, at most three attempts, and only when the provider did not accept the message. When the provider may have accepted it, there is no automatic retry, so a host does not get the same alert twice. The sender checks the email setting, the address and the request again just before it sends.
- Waiting agent work no longer stays behind two older runs that cannot start: the queue selects the same run at most once every 30 seconds.
- Updated runtime dependencies: Next.js 16.4.6 to 16.5.3, Strands Agents SDK 1.26.0 to 1.28.0, `bedrock-agentcore` 0.4.7 to 0.6.0, the AWS SDK clients 3.1175.0 to 3.1184.0, postgres.js 4.1.1 to 4.2.0, `jose` 6.2.10 to 6.2.19, `@supabase/supabase-js` 2.119.2 to 2.120.0 and `next-intl` 4.15.3 to 4.16.3. `@modelcontextprotocol/server` stays at 2.3.0.
- Updated development tools (`@modelcontextprotocol/client` 2.5.0, Playwright 1.65.2, Prettier 3.10.2, `eslint-config-prettier` 10.2.0, `eslint-config-next` 16.5.3 and type packages) and the `setup-node` and CodeQL actions.

### Fixed

- A worker that lost its lease on a run no longer releases the host decision, or fails the scheduled job, that the new owner of the run holds.
- A run that fails its authority check, before the agent starts, now releases its scheduled job, or a host decision that it already held, at once.
- A reminder job and its agent run are now linked in one transaction, so a run cannot start before its job knows about it.
- On host pages and in the stay conversation, a temporary fault or rate limit in the sign-in service no longer looks like a sign-out. Other guest pages can still ask for sign-in during such a fault.
- A guest action applies only to the invitation shown on the page, also when another tab opened a different invitation.
- The seasonal picture follows the household's date, not the server's time zone.

### Security

- Updated Next.js to 16.5.3. Version 16.5.2 fixed eight advisories, five of them high severity, that cover 16.0.0 to 16.5.1.
- Raised `vite` to 8.2.6 (GHSA-p4f5-76q4-ffq7, critical, development only) and `semver` 6 to 6.3.2 (GHSA-rfgr-cjwv-66j6).
- Removed the unused optional `@tobilu/qmd` tree from the lockfile, with `better-sqlite3`, which only it had brought in. `@tobilu/qmd` is an optional peer of the Strands SDK for a local search feature that nothing here imports, and it carried `node-llama-cpp`, `cmake-js`, `tar` and `simple-git`.
- Raised `minimatch` to 11.0.12, `cross-spawn` to 7.1.2 and `ws` to 8.23.2 for published advisories.

### Known issues

Accepted by the product owner on 2026-12-27 for repair in a later release.

- S3: when the agent stops partway through a host's decision, the card asks for a review and offers no retry, because a retry could apply the decision twice. The guest's conversation can stay paused and reject new messages. The host then cancels the invitation, which releases its rooms, and creates a new one. The [runtime runbook](docs/release/runtime-database-and-identity.md) has the operator steps.
- S3: when the database fails just before the agent starts on a host's decision, the card asks for a review although a retry would be safe.
- S4: a retry that the host leaves unused for more than 30 days changes to a review, because data retention empties the old run.
- S4: after a rollback of the web app only, a run that the older version claimed before its job link was saved waits for its ten-minute lease before it continues.
- S4: after a full rollback, v2.6.0 can offer a retry again for a decision under review. Follow the operator steps before a rollback.

## [2.6.0] - 2026-11-27

Read-only access for connected assistants, shipped switched off, plus two fixes. One migration: `20261125000100_assistant_access.sql`. The AgentCore bundle changes, so this release deploys it: it gets the dependency updates, the database host check and the `LeaseLostError` name.

### Added

- Read-only access for connected assistants, switched off. A guest can connect Claude to read listed households, dates, room terms and the status of their own requests through `/api/mcp`, after Google sign-in and approval on an L’Ayalga consent page. The assistant cannot send, change or withdraw anything. Guests see and disconnect assistants on a new **Connected assistants** page. Migration `20261125000100_assistant_access.sql` adds the client allowlist, request counts and an access token hook. It also lets `supabase_auth_admin` read the columns of `hosts` and `host_identity_claims` that the hook needs, through grants and RLS policies, and replaces `private.apply_data_retention`, whose output gains `deletedAssistantWindows`. `ASSISTANT_ACCESS` defaults to `none`, which keeps consent, the endpoint, the header link and the privacy section off. The **Connected assistants** page stays reachable, so a guest can always disconnect, and the consent page says that connections are off. Any value other than `none` or `on` (for example `off`) stops the web app from starting. Hosted activation follows `docs/release/assistant-access-activation.md`, one owner-authorized gate at a time.
- The new `[MCP_REQUEST]` log line records the Origin as a class, the protocol version when the endpoint serves it, and the time of the Auth `/user` read (`userMs`), for pilot checks P2 and P4. It records no header or body text.
- `pnpm run pilot:household -- create|remove` creates the synthetic published household of the assistant pilot and removes it by id (gate G6). It runs only with an explicit target and acknowledgement, keeps a record file as its marker, and never touches the real household.

### Changed

- Updated the AWS SDK clients 3.1173.0 to 3.1175.0 and the ADOT distro 0.14.0 to 0.15.0. The web app adds `@modelcontextprotocol/server` 2.3.0 and `jose` 6.2.10 for the endpoint.
- With `AGENT_RUNTIME=local`, a failed queued agent run logs its error name, the name of its cause and, for a session error, only the field path; production uses `agentcore` and does not get these fields. On every runtime, a lost lease logs as `LeaseLostError`. No message text reaches the log.

### Fixed

- A signed-in guest can sign out from the email verification page. The page hid its origin from the browser's form requests, so sign-out answered 403 and the guest stayed signed in.

### Security

- The runtime database check judges the host that the database driver actually connects to. A `host` parameter in `DATABASE_URL` could make an owner credential on a remote server pass as a local one.

## [2.5.3] - 2026-11-25

A sign-in security release for the web app. It has no migrations.

### Security

- Web sign-in refuses access tokens issued to connected OAuth clients, so a connected app cannot act as a host or guest on the website. The OAuth server is off in production, so no such token exists today.

### Fixed

- Sign-out removes the session from this device even when the sign-in service does not answer, and returns within about five seconds. The service may then keep its own record of the session. A page that a signed-in account loads during the outage does not show the button.
- A refused sign-in ends only that session. It previously signed the account out on every device.

## [2.5.2] - 2026-11-25

A booking fix and a dependency update. It has no migrations and updates both the web app and the AgentCore runtime.

### Fixed

- The guest conversation accepts text only once the page is interactive. Text typed earlier stayed in the field, but **Ask** remained disabled.

### Changed

- Updated `postgres` (postgres.js) 3.4.9 to 4.1.1, which the web app and the AgentCore runtime both use. Version 4 removes `sql.array()`, so list values are plain parameters. It also pipelines queries outside transactions by default, and Supavisor before 2.10 can hang on those in transaction mode, so every production connection sets `max_pipeline: 1`. A database query that hangs after this release may point to the driver. In that case, roll back both the web app and AgentCore.
- Updated `@strands-agents/sdk` 1.25.0 to 1.26.0, the AWS SDK clients 3.1169.0 to 3.1173.0, the ADOT distro 0.13.0 to 0.14.0, `@supabase/supabase-js` 2.119.0 to 2.119.2 and `next-intl` 4.15.1 to 4.15.3.
- The CodeQL and dependency review workflow actions were updated, and Dependabot moves the two CodeQL actions together.

## [2.5.1] - 2026-11-22

### Changed

- Guests sign in with Google before searching for a household, checking room availability or preparing a stay through the website or its WebMCP tools. “My stay requests” appears after the guest sends their first request.
- Google sign-in restores the selected household and search dates. Saved drafts belong to the account that prepared them. A guest with an unsent draft from v2.5.0 must select the rooms again.

## [2.5.0] - 2026-11-21

### Added

- Hosts can publish their household name in Settings. Guests can find a listed home without an invitation, compare available dates and rooms, and see any extra sleeping arrangements before choosing.
- Guests can plan a stay in English or Spanish, refine the dates or room preferences, sign in with Google and send an exact request. A private receipt shows the host’s answer and lets the guest withdraw a pending request.
- One host can confirm or decline. Confirmation rechecks the dates, rooms and household rules and books the stay immediately. Pending requests leave the rooms available. A guest whose selection has changed can choose new dates or rooms.
- Compatible browsers can use four WebMCP tools to find a household, search availability, prepare the visible selection and read the signed-in guest’s receipt. The guest reviews and sends the prepared request on the page. A standalone ChatGPT app remains a separate integration. [Guest booking channels](docs/architecture/guest-booking-channels.md)

### Changed

- Apply the four migrations dated November 21 in order before deploying the web application. They add public listings, privately owned stay requests, the pending-request host notification type and the host decision reference. Existing households start unlisted and can continue sending private invitations.
- The development server reuses its database pool across route reloads. The local release probes now exercise a first-time guest booking for fourteen nights and check that precisely one host decision creates one confirmed stay.

## [2.4.0] - 2026-11-19

Invitation identity and link recovery, the November 18 triage fixes and a dependency update. It has two migrations and updates both the web app and the AgentCore runtime. Plan: [invitation identity and link recovery](docs/plans/2026-11-18-invitation-identity-and-link-recovery.md). Guest email activation remains separate.

### Added

- When a host captures an invitation, they choose **New party** (the default) or an existing party record, shown with its recent invitation and stay dates. Capture and memory recall use the selected party ID and never match by surname.
- Two unrelated parties in one household can share a display name and keep separate invitations, guest accounts, visit histories and memory (migration `20261119000100_allow_shared_party_names.sql`).
- The creator of a completed capture can reveal its guest link from the progress screen and reopen it later from the dashboard history. Repeated reveals return the same link while it is valid. A link from before this release can be replaced only after the host confirms that the old URL stops working (migration `20261118000200_invitation_link_recovery.sql`).
- `/api/health` reports how long the oldest claimable queued run or due job has waited, and degrades only after ten minutes.

### Changed

- New-format guest links are derived from the existing link secret and invitation metadata, so the server can show the same active link again. Guest access still verifies the stored hash. The [data lifecycle](docs/security/data-lifecycle.md) describes the change.
- An invitation is bound to its capture run in the same transaction as the capture, and a failed capture audit fails the run so that the host's retry restores it for the original invitation.
- The language menu is a disclosure with navigation links.
- Dependencies: Next.js 16.4.6, React 19.3.1, next-intl 4.15.1, Strands Agents SDK 1.25.0, AWS SDK 3.1169.0, Supabase JS 2.119.0, bedrock-agentcore 0.4.7, Fastify 5.12.8 and Playwright 1.65.1. CodeQL init and analyze are pinned together.

### Fixed

- A worker that lost its queue claim can no longer overwrite the session of a replacement worker or an approval continuation. The worker stops before its recovery deadline.
- A first guest submission can confirm or reschedule only a visit of its own invitation.
- Guests are asked again for overflow consent when the room selection changes.
- Switching language keeps verification, calendar and return state.
- Run status stops polling at its deadline and times out stalled status requests.
- An empty or too long change request shows a field error.
- The guest booking preparation WebMCP tool registers only while room options are visible.
- Guest capability URLs no longer appear in the Next.js development request log.

### Upgrade notes

- Roll out in the order in the [release playbook](docs/release/e2e-pro-playbook.md#v240-rollout-order): apply `20261118000200` alone, deploy the web app, then AgentCore, pass the production probes, and only then apply `20261119000100`. The shared-name migration was renamed from `20261118000100` before release so that it sorts last. Only local and CI databases had applied it under the old name.
- After duplicate names exist, a rollback must keep explicit-party behavior on both web and AgentCore. After the first recoverable link is issued, keep a web reader that shows the same active link.

## [2.3.1] - 2026-10-27

Reliability fixes for agent execution, booking, guest email and household controls. No database migrations. The release updates both the web app and AgentCore runtime; guest email activation remains separate.

### Fixed

- Serialize runs that share an agent session so concurrent work cannot overwrite session state; independent sessions can still run concurrently.
- Return queued AgentCore work promptly while keeping runtime invocation consumption within the background dispatch lifetime.
- Prevent a second active visit for one invitation, preserving an unambiguous cancellation target.
- Show room-management errors and a recovery action, while preserving entered values.
- Validate guest room-search tool criteria before invoking the server and return actionable correction messages.
- Keep theme switching usable when browser storage is unavailable.
- Stop automatic guest email resends when SES acceptance is uncertain; retain bounded retries for definite failures and show verification uncertainty with explicit recovery.
- Allow AgentCore rollback to a recorded S3 object version without requiring a local bundle ZIP.
- Wait for successful server-action responses and the resulting UI or exact run status without waiting for stream completion.

### Security

- Update locked dependencies and overrides to patched releases identified during the pre-launch audit.
- Include the previously deployed Next.js 16.4.2 security hotfix in the versioned release history.

## [2.3.0] - 2026-10-17

Sign-in identity: the header shows which Google account is signed in, Google always offers its account picker, and the host dashboard no longer reads as the guest view. It has no migrations. Plan: [host sign-in identity](docs/plans/2026-10-17-host-sign-in-identity.md).

### Added

- A header chip with the signed-in account's verified email and Google avatar, with a monogram when there is no avatar. The avatar comes from the Google identity data that the provider sets, never from user-editable metadata, and is limited to `https` hosts under `googleusercontent.com`. It loads without a referrer.
- `img-src` in the content security policy allows `https://*.googleusercontent.com`, for the avatar only.
- A locale parity test for the message files.

### Changed

- "Continue with Google" always shows Google's account picker (`prompt=select_account`) on the host sign-in page, the guest visits page and the invitation claim.
- The host dashboard is titled "Household ledger" under a "Host dashboard" eyebrow (Spanish: "Libro del hogar" under "Panel del anfitrión"); the sub-page breadcrumb follows.
- The layout, `getCurrentHost` and the guest visits and invitation pages share one Supabase Auth lookup per request instead of one each. Server actions and route handlers keep their own lookups.
- On a phone the account chip takes its own row above the header controls.

## [2.2.1] - 2026-10-17

Dependency and security update. It has no migrations and no feature changes.

### Security

- Raised eight `@opentelemetry/instrumentation-*` database packages (`cassandra-driver`, `knex`, `mongoose`, `mysql`, `mysql2`, `oracledb`, `pg`, `tedious`) to their first patched releases (GHSA-qqmp-wf37-98f9, the `db.user` span attribute). The overrides apply to the web workspace and to the AgentCore bundle, whose derived package is built by `scripts/build-agent-bundle.sh`.
- Raised `brace-expansion` 1.x and 5.x to 1.1.21 and 5.0.12, and pinned patched transitive releases of `proxy-addr`, `fast-uri`, `@grpc/grpc-js`, `source-map-js` and `simple-git`. `pnpm audit --prod` went from 4 critical and 14 high findings to 1 high.

### Changed

- Applied the open Dependabot updates, among them `@strands-agents/sdk` 1.16.0 to 1.20.0, the ADOT distro 0.12.0 to 0.13.0, the AWS SDK clients 3.1127.0 to 3.1150.0, `next` 16.3.4 to 16.3.8, `react` 19.2.8 to 19.2.9 and `zod` 4.5.4 to 4.6.7. The AgentCore runtime moves from version 40 to 41 with this release.
- Pinned `next` to 16.3.8 and `react` to 19.2.9, because `next` 16.4.0 and 16.4.1 hang server action streams.
- CodeQL init and analyze actions move together.

### Known issues

- `braces` (GHSA-vfj7-8cjw-p6xm) stays open. The advisory lists no patched release and the registry's newest version is 3.0.3. It is reachable through `eslint-config-next` (development) and the unused `@tobilu/qmd` chain.

## [2.2.0] - 2026-10-16

Real-use launch, release 2 (contract): phase 6 of the [plan](docs/plans/2026-10-15-real-use-launch.md). It removes the demo schema that release 1 left in place.

### Removed

- The demo schema: `homes.demo`, `demo_clock`, `demo_mutation_leases`, `demo_mutation_limits`, `private.review_access_events` and `private.restore_demo_identity_claims()`. The migration stops if any home still has `demo = true`. The web runtime role loses `usage` on the `private` schema.
- The demo predicates in the data retention function, which now applies the same thresholds to every home.
- `pnpm run forget-synthetic-memory`, which was needed only for release 1.

### Added

- `pnpm run contract:preflight -- --runtime-id <id> --expected-version <n>`, which stops unless the AgentCore DEFAULT endpoint is READY and serves the expected runtime version.

## [2.1.0] - 2026-10-15

Google sign-in for real use.

### Added

- A public privacy notice at `/en/privacy` and `/es/privacy`, linked from the sign-in page. Google requires it before the OAuth app can leave Testing.
- `pnpm run memory:forget-orphans`, which forgets AgentCore Memory whose home no longer exists, such as the fixture parties of production probe runs (owner decision P2-R1, option (a)). It reports by default, deletes only with `--apply`, and refuses to run when the homes read is empty or, with `--apply`, lacks the real household.

### Changed

- An invited guest who linked an invitation to Google can sign in from the main sign-in page and lands on their visits. Accounts that are neither hosts nor invited guests still get the not-a-host message, which now points guests to their invitation link.
- Forgetting a party's memory lists every record and event before deleting any, and a partly failed batch delete now fails instead of being counted as deleted.

## [2.0.0] - 2026-10-15

Real-use launch, release 1 (expand): phases 1 to 4 of the [plan](docs/plans/2026-10-15-real-use-launch.md). The hackathon judging period closed on 2026-10-14. The demo schema stays in the database until release 2 drops it.

### Added

- A shared fixture household builder for browser tests and release probes, and `signInAsHost`, which signs a fixture host in through real local Supabase Auth and refuses any non-local Supabase URL.
- A conversion migration that turns home `00000000-0000-4000-8000-000000000001` into the real household: it sets `demo = false`, deletes the synthetic parties, invitations, rooms and demo clock row, and keeps both hosts and their identity claims.
- `release:probes --target local|production`, `--cleanup-only <run id>`, and `PAUSED` or `BLOCKED` failure states. Every probe now runs on two fixture households that the probe creates and deletes.
- The hackathon archive, `docs/archive/hackathon/`, with a README that marks it as a record of the judged demo.

### Changed

- Google is the only sign-in. Hosts are admitted only through `host_identity_claims` rows.
- The scripted model is test-only. Production refuses `MODEL=scripted`, and the AgentCore bundle build fails if the scripted model is included.
- The `Production probes` workflow takes the acknowledgement `WRITE PROBE FIXTURE`, runs six probes on fixture households through the internal agent route, and no longer installs a browser.
- The local seed is a small development household without demo data.
- The README, `CLAUDE.md`, `AGENTS.md`, user manuals, release playbook, runbooks, data lifecycle and roadmap describe real household use.

### Removed

- Demo mode: `DEMO_MODE`, the demo host and guest sessions and the "Enter as" sign-in, the demo API routes, the demo clock, the guided demo and the synthetic data banners.
- The review-access ledger code and `pnpm review:access`. The ledger table stays until the second real-use release drops the demo schema.
- The `demo:e2e` driver and the coordination benchmark, which drove the guided demo.

## [1.3.11] - 2026-09-14

### Added

- Record privacy-minimized host and guest demo-entry events in a durable review-access ledger so hackathon judging activity can be checked without relying on short-lived platform logs.
- Add `pnpm review:access` for a summarized review-access report; automated production probes identify themselves and do not enter the ledger.

## [1.3.10] - 2026-09-13

### Added

- Added a 1200 × 630 social sharing image, multi-size favicon, browser icon, Apple touch icon, and localized Open Graph and Twitter card metadata for English and Spanish links.

### Changed

- Corrected the presenter preparation text so the demo instructions match the current guided flow.

## [1.3.9] - 2026-09-12

### Changed

- The guided demo controls now use calm scenario-start language while retaining the same isolated synthetic reset behavior. This prevents browser presenters from treating the expected demo setup as a destructive production operation that needs another confirmation.

## [1.3.8] - 2026-09-12

### Fixed

- Resumed AgentCore runs now build their public result from the recorded host decision, verified request context, and actual visit state. A model-generated summary can no longer claim that approval was unnecessary or that a reviewed special request did not exist.

### Added

- Added a ChatGPT Work presenter prompt for the recorded English demo, with visible narration, state checks, and controlled pauses beside the built-in browser.

## [1.3.7] - 2026-09-12

### Changed

- The English guided demo now uses the Parker family name throughout the visible
  scenario, seed data, tests, and submission narration.

## [1.3.6] - 2026-09-12

### Changed

- The sign-in page now welcomes visitors to the home without repeating the product name, uses warmer invitation copy, and lets that copy wrap naturally across the available panel width.

## [1.3.5] - 2026-09-12

### Fixed

- Agent summaries now render a safe structured subset of Markdown, so headings, tables, lists, emphasis, and code remain readable instead of appearing as raw syntax. Emoji and internal UUIDs are removed at the prompt and presentation boundaries.
- Interrupted runs no longer store or display the Strands interrupt payload as a public result, preventing internal IDs, approval hashes, and policy context from leaking into the run page.
- Resumed-run prompts require the summary to describe the recorded host decision accurately instead of claiming that approval was unnecessary after a host approved the request.

### Changed

- The sign-in page now welcomes hosts and guests with warmer, cooperative language.
- The three published AWS Builder Center articles and their URLs are recorded in the submission documentation.
- The three-minute demo script uses one visible English tab, removes the unreadable architecture cutaway, and closes on the signed-in product instead of the post-cancellation sign-in state.

## [1.3.3] - 2026-09-11

### Changed

- Published the final hackathon judge guide, evidence index, NotebookLM source set, Devpost copy, and four-minute production recording script against the behavior proven in v1.3.2.
- Corrected architecture diagrams and operational-time documentation to show that AgentCore invocations remain open until execution settles and worker leases use PostgreSQL wall time.

## [1.3.2] - 2026-09-11

### Added

- A manually dispatched, approval-gated production workflow validates the exact deployed `main` commit before running the guided demo and all nine release probes with the production runtime, email, and memory assertions.
- Real-browser regression coverage checks the guest visit states and run-status surfaces through categorical computed styles, including colour versus transparency and width versus zero, across light and dark themes.

### Fixed

- Shared run-status design tokens now live on the document root, so timeline surfaces retain their paper, ink, border, and pulse styling wherever the components render.
- AgentCore queued-run invocations now remain open until execution finishes, and worker leases use database wall time so demo-clock jumps cannot reclaim active runs.

### Changed

- The release playbook now defines the protected `production-probes` environment, exact-SHA dispatch procedure, secret rotation rules, and release-system impact for the guarded production probe workflow.

## [1.3.1] - 2026-09-10

### Fixed

- The guest ledger CSS module declared its `--guest-*` design tokens only inside the `.shell` wrapper that v1.3.0's shell unification replaced, so every rule reading them resolved to an invalid `var()` and fell back to initial values: guest form inputs lost their border and 44px height, the teal "Find available stays" primary button rendered as plain text, body copy inherited ink instead of graphite, and the "Manage your visit" disclosure rows lost their separators. The aliases now live on `:root`, where they still follow the season and the theme, and `.shell` keeps its layout properties for the standalone ledger routes. The host components that import the same module (`cancellation-panel`, `host-visit-notes`) never had a `.shell` ancestor and are fixed by the same change (#146).

### Changed

- Closed the remaining gaps against the signed-in shell handoff: the panel eyebrow stacks above the Fraunces heading and is sized like the host panel headings, the lede is sized as panel body copy, a form that opens a panel no longer carries a top rule, the "Manage your visit" disclosure rows are ruled top and bottom at 52px, and the demo guide sits directly inside the dashed demo-tooling zone instead of in a second bordered note (#146).

## [1.3.0] - 2026-09-10

### Changed

- Unified the signed-in shell between host and guest views: sign-out moved into the shared site header (visible whenever a host or guest session is active) and out of the Today hero and the guest ledger card. Both guest routes (`/guest`, `/g/[token]`) are restructured onto the host page's seasonal-hero and panel-grid composition -- a "Find dates" panel and a "Manage your visit" panel (ruled disclosure rows for email reminders, cancellation, and the token page's optional account claim), with the demo guide moved into the same dashed demo-tooling zone the host page uses (#142).

## [1.2.1] - 2026-09-09

### Fixed

- The host dashboard header's sign-out button was nearly unreadable: a transparent, ink-outlined button sitting directly over the hero photo where the veil overlay fades to fully transparent. It now uses the same solid button style as other primary actions (#137).
- The cookie-backed guest session page (`/guest`) had no way to sign out, even though the sign-out endpoint already cleared its session cookies -- only the claimed-account page linked to it. Added the same sign-out control there (#137).

## [1.2.0] - 2026-09-09

### Added

- The site header and sign-in postcard's language switcher becomes a compact `EN ▼` dropdown (opens on click, closes on outside click or Escape) in place of always-visible locale links, and the three-button theme group becomes a single icon button that cycles auto → light → dark (#131).

### Changed

- Batched dependency updates: AWS SDK clients (Bedrock AgentCore, Bedrock runtime, S3, Scheduler, SES) to 3.1127.0, `@supabase/ssr` to 0.12.6, `@supabase/supabase-js` to 2.115.0, `fastify` to 5.12.3, `next` to 16.3.4, `next-intl` to 4.14.2, `zod` to 4.5.4, and dev tooling (`@playwright/test`, `@types/node`, `@types/react-dom`, `eslint-config-next`, `tsx`); `supabase/setup-cli` GitHub Action to v3 (#119, #124, #125, #132).

### Fixed

- The design-sync export for `RunStatusPoller` had drifted from the shipped component (a missing required `events` field and a stale `deadlineAt` prop), crashing its preview cards in the Claude Design project; the sync tooling itself is unaffected by production behavior (#133).

## [1.1.0] - 2026-09-08

### Added

- Host dashboard restructured into a hub-and-spoke IA: a "Today" overview (pending decisions, current visits, invitation capture, demo tooling) plus five sub-routes (`/rooms`, `/calendar`, `/guests`, `/settings`, `/activity`) reached through status-bearing hub cards, each with a breadcrumb back to Today. Underlying functionality is unchanged, only relocated.
- A seasonal-artwork header on the Today overview, cross-fading with the demo clock's date the same way the sign-in postcard already does.
- A theme selector (Auto/Light/Dark) on the sign-in/landing page; it was previously only available once signed in.

### Fixed

- `capture_invitation` bounds `rememberedContext` to five entries of at most 120 characters instead of rejecting the call; a production run had retried after a 121-character recall failed validation.
- `infra/iam/web-bedrock-policy.json` uses region-wildcard foundation-model ARNs in place of per-region entries; the per-region version exceeded the 2048-byte inline user policy size limit on apply (#118).
- `data-theme` is always stamped on `<html>` ("auto" by default) instead of left absent, so design-sync's token scanner can register the dark-theme custom properties a bare `:not([data-theme="light"])` selector hid from it.
- `RunStatusPoller` compared the server's `runs.deadline_at` (computed from a demo home's simulated clock, routinely behind the real wall clock) directly against the browser's real `Date.now()`, so polling stopped before ever making a request even though the run was completing correctly on the backend. It now applies the deadline as a clock-agnostic duration relative to the client's own polling start time.

### Changed

- `infra/iam/web-bedrock-policy.json` allows Sonnet 4.6 as well as 4.5, applied to `layalga-web`, so the `AGENT_RUNTIME=local` fallback can invoke the production model.
- The release procedure applies migrations before the release pull request merges into `main`, and documents `gh pr update-branch` for the up-to-date rule.

### Documentation

- ADR 0002 release addendum for v1.0.0 (runtime versions 20 and 21, bundle versions, the two Sonnet 4.6 findings); playbook status, history, rollback, and measured durations; runtime runbook fallback note; CLAUDE.md deployment state.

## [1.0.0] - 2026-09-05

### Added

- Reproducible local coordination benchmark, separate participant protocol, refreshed product/submission guides and editable architecture diagrams.
- Explicit guest/host cancellation and invitation withdrawal, including retirement of related rooms, jobs, pending decisions and stale queued work (#101).
- Verified, consenting guest reminder contacts, account-free verification and revocable return capabilities; web-only outbox and attempt receipts distinguish accepted, failed and unknown sends. Production IAM and rollout remain pending (#100).
- Informational notes separated from immutable approval requests; hosts can configure versioned household rules under the booking lock (#102, #107).
- Actual guest-room recommendations use bounded party-scoped memory, explain supported preferences and fallbacks, and preserve policy and exact guest choice (#106).
- Decision-first host dashboard, current visit outcomes, automatic secure capture handoff, and reset-separated guided routine/exception scenarios (#104, #105).

### Fixed

- Guided scenario and clock controls wait for their JavaScript handler before accepting clicks, preventing lost starts during a cold page load (#104).
- Invitation access extends through at least checkout plus seven days on confirmation, reschedule and reissue, retaining expiry and revocation checks (#103).
- Guest date defaults and search use household time; expired holds no longer hide rooms, and demo resets renew finite bearer access. Semantic clock controls select actual current reminder jobs, recover eligible delivery retries, preserve unanswered guidance and handle repeated no-work steps (#104).
- A run started synchronously is inserted already claimed, so the per-minute drain can no longer dispatch it first and fail the caller with "Agent run is no longer active". The AgentCore database URL now uses the transaction-mode pooler port (#95).
- Capture conversations no longer feed memory extraction; a separate deterministic capture event omits the `partyName` field. This minimizes stored identity fields but does not remove names from arbitrary free text. Guest prompts steer the model to say "this family".
- The "What L'Ayalga remembers" panel renders preference records as text, one row per record with its date, and hides duplicates.
- The memory seed's forget path is covered end to end so a reseed leaves only the seeded facts.
- `capture_invitation` reuses the invitation a run already captured instead of creating a duplicate when the model calls the tool again; the reuse is recorded as a second `tool_call` audit row.
- Release probes and the shared tagged-artifact cleanup identify captured invitations through the run's enqueue payload and the capture audit row, not the model-restated `raw_message`, which Sonnet 4.6 may return without the probe tag.

### Changed

- Git-triggered Vercel deployments are enabled only for `main`; feature and `develop` previews are disabled (#110).
- The demo sign-in button reads "Enter as Host" instead of the host's name, and the Spanish sign-in tagline is written in Spanish (#94).

### Documentation

- Added a repository review route, rubric evidence cards, agent entry-point links, and a public `/llms.txt` index. Clarified current model configuration, pending video status, and the limits of scripted tests, memory minimization, and tracing.

- System guide, three-minute demo script, host and guest manuals, the Everyday Agents pitch, a Strands usage inventory, a judge guide, a docs index, four supporting diagrams, and a refreshed draw.io architecture view (#94, #96, #97, and this release).

### Changed

- Git-triggered Vercel deployments are enabled only for `main`; feature and `develop` previews are disabled (#110).
- The demo sign-in button reads "Enter as Host" instead of the host's name, and the Spanish sign-in tagline is written in Spanish (#94).

### Documentation

- Added a repository review route, rubric evidence cards, agent entry-point links, and a public `/llms.txt` index. Clarified current model configuration, pending video status, and the limits of scripted tests, memory minimization, and tracing.

- System guide, three-minute demo script, host and guest manuals, the Everyday Agents pitch, a Strands usage inventory, a judge guide, a docs index, four supporting diagrams, and a refreshed draw.io architecture view (#94, #96, #97, and this release).

## [0.5.0] - 2026-09-04

### Added

- Per-run agent timeline on the run status page and the capture poller: every tool call, policy verdict, and applied decision in order, with the runtime that executed the run. Events carry only the kind, time, tool name, and verdict decision.
- OpenTelemetry tracing from the AgentCore runtime through ADOT for Node and Strands 1.16.0, with CloudWatch Transaction Search enabled, 100 percent sampling for the demo, and 14-day retention on the runtime log group. `scripts/enable-transaction-search.sh` applies the account setup.
- Host email pings through Amazon SES: a web-runtime outbox sends one email per consenting host when a run pauses for a decision and when a reconfirmation escalates, idempotent per source, with a per-host consent toggle and a masked address on the host page. Guests never receive email.
- Returning-guest memory through Strands MemoryManager and AgentCore Memory: per-party stores scoped by task, tool-driven recall through `search_memory`, a deterministic capture event that omits the party-name field, and a host panel that lists and forgets what the house remembers.
- `--expect-runtime`, `--expect-email`, and `--expect-memory` on the release probes; `scripts/create-memory.sh`, `scripts/seed-memory.ts`, and `--s3-version-id` on `scripts/deploy-agentcore.sh`.
- A light and dark override on top of the seasonal palette, and a signed guest session entry for the demo.

### Changed

- The AgentCore bundle ships ADOT through an explicit include list and excludes the optional `@tobilu/qmd` tree, 38 MiB zipped.
- README, ADR 0002, the release playbook, the runtime identity runbook, the data-lifecycle document, the architecture diagram, the Devpost draft, the video script, and the builder.aws posts describe the shipped state.

### Fixed

- Pinned the patched `@opentelemetry/propagator-jaeger` (GHSA-45rx-2jwx-cxfr).
- Memory failures never fail a run.
- Corrected the sign-in season artwork swap and a site-wide serif regression.

## [0.4.0] - 2026-09-04

### Added

- Made the Amazon Bedrock AgentCore runtime live and selectable for production dispatch: every terminal run result now records `executedOn` (`local` or `agentcore`), bare tasks on AgentCore run to completion through the extracted request handler, and the EventBridge target sends a `scheduled_tick` envelope.
- Added `scripts/deploy-agentcore.sh`, which bundles, uploads, creates or updates the runtime, and waits for `READY`, and `scripts/agentcore-smoke.ts`, which proves a run executed on AgentCore and removes its tagged rows.
- Added `--expect-runtime` to the release probes, which now re-drain every 15 seconds for up to 90 seconds and assert where the capture and resume runs executed.
- Added an agent-process profile to the server environment validator, selected by `AGENT_EXECUTION_RUNTIME=agentcore`, so the runtime container validates only the contract it depends on.
- Redesigned sign-in as a seasonal split postcard with four seasonal illustrations.
- Added the hackathon final-stretch research and plan.

### Fixed

- Pinned the patched `qs` transitive dependency.
- The AgentCore handler logs structured error detail, including zod issue paths, because hand-built zod errors are not `Error` instances.
- The demo driver waits up to 120 seconds for an agent run, covering an AgentCore cold start plus real model latency.
- The temporary-hold path serializes per home with an advisory lock instead of `select ... for update`, so the read-only agent runtime role can apply a host-approved hold; previously the approved overflow hold failed with a permission error and the policy hook opened a second identical decision.
- Reconfirmation delivery is guaranteed by the job engine: when the agent run leaves a chase or escalation recipient without a notification, the engine writes the missing bilingual notification itself and records a `notification_fallback` audit event.

### Changed

- Granted the web IAM user `bedrock-agentcore:InvokeAgentRuntime` on the `layalga_agent` runtimes.
- Demo room names are generic for judges.
- Design-sync conventions header and RoomLedger preview grid fix; worktree checkouts are ignored by git and excluded from vitest.

## [0.3.0] - 2026-09-01

### Added

- Added a seasonal palette that rotates the interface accent through the year.
- Added a dependency and security baseline with issue templates, a pull request template, Dependabot, CodeQL, and dependency review.

### Fixed

- Decoupled door states from the seasonal accent so status colour never shifts with the season.
- Kept the unknown door state visually neutral.
- Fixed mobile viewport units and tap targets across the host and guest journeys.
- Restored 44px touch targets on selects and guest fields.
- Scoped the push accountability hook guards to the git push segment so unrelated commands are no longer intercepted.

### Changed

- Made the host RoomLedger a presentational design-system component.
- Consolidated the September dependency updates.

## [0.2.0] - 2026-08-31

### Added

- Added a real room inventory model with capacities, sleeping arrangements, overflow policies, availability overrides, and private blocks.
- Added agent-first room coordination with guest-safe room tools and host-approved room proposals.
- Added WebMCP tools that read or prepare visible host and guest forms without submitting them.
- Added revocable, privacy-preserving iCalendar feeds.
- Added exact multi-room guest selection and host approval for overflow arrangements.

### Fixed

- Fixed the AgentCore package, runtime import boundary, advisory locking, and streaming response handling.

### Changed

- Generalized room occupancy records so they support guest visits and private household blocks.

## [0.1.2] - 2026-08-30

### Fixed

- Replaced the synthetic host identities with the two real operators, Juan González and Jordan Lynn.
- Preserved Juan’s existing Google account binding while provisioning Jordan’s account for later use.
- Kept demo resets limited to exactly two host recipients so reconfirmation sends one escalation to each host.

### Changed

- Updated the README, architecture diagram, video script, runbook, and Devpost copy to use the real host identities and the `v0.1.2` release target.

## [0.1.1] - 2026-08-30

### Added

- Added bilingual host and private guest journeys for invitation capture, room-aware booking, visit changes, and reconfirmation.
- Added deterministic household policy, durable Strands interrupts, exact host decisions, and auditable resume behavior.
- Added durable queued agent execution, Vercel Cron recovery, bounded scheduled-job retries, and operator-visible quarantine.
- Added optional Google guest claims, a personal visits view, and explicit host identity claims.
- Added the synthetic four-beat demo, mobile browser coverage, and eight release probes with scoped cleanup.

### Fixed

- Bound request sizes, idempotency, rate limits, searches, leases, attempts, and worker concurrency.
- Secured invitation capabilities, tenant relationships, runtime database roles, prompt retention, and nonce-based content security policy.
- Corrected calendar navigation, time-zone rendering, decision re-evaluation, expired holds, localized outcomes, pending controls, target sizes, and WebKit hydration.
- Updated CI test partitioning and browser installation, plus the demo driver and concurrency probe, to follow database, mobile, and queued-run contracts correctly.

### Changed

- Updated architecture, operations, security, release, and submission documentation to match the final pre-launch candidate.
- Removed the unused hosted Supabase secret placeholder from the application environment contract.
