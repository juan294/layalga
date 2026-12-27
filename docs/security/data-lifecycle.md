# Data lifecycle

L’Ayalga keeps booking state in PostgreSQL and sends task prompts to Amazon Bedrock only when the non-scripted model is active. The scripted model stays in process. Prompt construction omits known host-display and family-name fields, guest contact addresses, private capabilities, and informational arrival/note fields supplied through trusted booking state. This is field minimization, not a guarantee that arbitrary free text contains no personal information: raw invitation and change-request text can name people and can reach the model provider and traces. Do not use real private household information in tests, fixtures or the local development seed.

This boundary does not claim that the model provider stores nothing. AWS account settings, service logging, and provider terms remain an operator responsibility. The application stores its own Strands session snapshots in `agent_sessions` and applies the policy below.

## Automatic policy

Supabase Cron calls `private.apply_data_retention()` daily at 03:17 UTC.

| Data                                                    | Boundary                                                                                                                                                                     | Action                                                                          |
| ------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| Completed or failed run payload and result              | 30 days after completion                                                                                                                                                     | Replace payload with `{}` and remove result                                     |
| Terminal agent session snapshots                        | 30 days after the last write                                                                                                                                                 | Delete snapshot                                                                 |
| Converted or cancelled invitation message and structure | 180 days after capture, when no active visit, open job, pending decision, or failed decision application depends on it                                                       | Replace text with an empty string and structure with `{}`                       |
| Special requests and informational `visits.guest_notes` | 180 days after the stay ends for cancelled or reconfirmed visits, when no open job or unresolved decision depends on it                                                      | Remove special requests and clear notes                                         |
| Notification bodies                                     | 180 days, when no open scheduled job depends on the notification                                                                                                             | Replace both language bodies with expiry markers                                |
| Audit payload detail                                    | 365 days                                                                                                                                                                     | Replace payload with `{}`; retain actor, kind, time, home, and run relationship |
| Host email ping rows                                    | 90 days after creation                                                                                                                                                       | Delete the row                                                                  |
| Guest email outbox and attempt receipts                 | 90 days after outbox creation                                                                                                                                                | Delete outbox; attempt receipts cascade                                         |
| Guest reminder contacts                                 | Last contact update older than 180 days; invitation cancelled, access expired over 180 days ago, or a stay ended over 180 days ago; no noncancelled recent or unbounded stay | Delete contact and dependent delivery records                                   |
| Cron execution detail                                   | 30 days                                                                                                                                                                      | Delete execution detail                                                         |
| Connected-assistant request windows                     | 2 days after the window starts; a window that a request is counting is skipped until the next run                                                                            | Delete the row                                                                  |

Prompt/session cleanup preserves running or interrupted work, unresolved decisions and the sessions/jobs those states need. Retention applies to every household. The contract migration of the second real-use release ([drop demo schema](../../supabase/migrations/20261015084815_drop_demo_schema.sql)) removed the former demo-home exemption from the retention function together with the `homes.demo` column. The guest-contact/outbox retention uses the explicit rules above. See migrations [guest notes](../../supabase/migrations/20260905000300_guest_notes.sql), [guest delivery](../../supabase/migrations/20260905000500_guest_delivery.sql) and [attempt receipts](../../supabase/migrations/20260905000600_guest_delivery_attempts.sql).

Home, host, party, invitation, visit, decision, job, and audit identity rows remain as relationship and accountability evidence until explicit household deletion. Unbooked bearer access starts at 30 days. Confirmation, rescheduling and reissue preserve access through at least finite checkout plus seven days; shortening a stay need not shorten an already valid link. Revocation and cancellation remain authoritative. The database retains the validation hash. A recoverable invitation also retains the metadata described below.

The retention function is in the unexposed `private` schema. The web and agent roles cannot execute it directly. PostgreSQL Cron runs it through the database maintenance boundary.

## Durable execution metadata

An accepted agent request creates a `runs` row before execution. Queued and running rows retain the minimum task envelope, lease, attempt count, and idempotency key needed for recovery. Terminal prompt and session data follows the retention rules above. Audit metadata remains so an operator can explain the outcome without retaining private message text.

An invitation URL grants guest access. For a new agent capture, the invitation records its unique capture run ID in the same transaction as the booking write. Retrying a run reuses its invitation. The run and audit timeline carry identity references. The capture and reveal operations keep guest bearer values out of run data, application log fields, prompts and memory.

The trusted server can reconstruct a new-format token. It uses HMAC-SHA256 under `LINK_TOKEN_SECRET` with a versioned invitation-link purpose, the invitation UUID and a random generation. The database stores the scheme version, generation, locale chosen at issuance and validation hash. The host reveal action authenticates the original creator, verifies the exact completed run and invitation in that home, checks active access, and compares the derived hash to the stored hash before returning the URL. Subsequent reveals retain the generation, expiry and URL language even if the party later changes language. The public guest entry point continues to check the validation hash.

Hash-only invitations predate recovery. The web action needs one unambiguous invitation from the exact creator's capture audit, with enough retained run evidence to verify ownership. Missing or contradictory evidence makes recovery unavailable. An explicit replacement under the invitation row lock issues a recoverable token for the existing active expiration window. It invalidates the old invitation URL and the guest email capabilities bound to its fingerprint. A cancelled, expired or revoked link stays unavailable. A guest account claim binds the account to the party ID.

Guest or host cancellation requires review and an explicit authorized mutation. Cancellation releases occupancy and retires pending work; withdrawal before a visit exists prevents stale queued or approved work from creating it. Informational notes are separate from explicit approval requests, bounded to 1,000 characters, and visible to the same guest and authorized hosts. They use the existing visits grants, but are excluded from model prompts and memory input. Host policy updates validate pets-together and a 1–20 overlapping-families limit, compare an expected version, audit real changes, and serialize with booking. They do not rewrite confirmed stays.

## Guest contact, consent and return capabilities

The September 5 guest email implementation is locally verified; production migration/IAM rollout and real-recipient proof are pending. [The readiness runbook](../release/guest-email-readiness.md) records those limits.

There is one contact per invitation, bound to the trusted home and party. Reminder enrollment requires explicit consent. A typed address needs a verification POST; its GET page only previews the action and reveals no family/stay details. The Google path derives verified identity server-side. Enrollment is bounded to three requests, resetting only after 24 hours without a request.

Purpose-separated HMAC capabilities under `LINK_TOKEN_SECRET` bind contact generation, invitation ID, current invitation-token fingerprint and expiry. Verification expires within 24 hours; return access within 30 days; both are capped by current invitation expiry. A return GET establishes a cookie but never reconfirms a visit. Every guest-session request resolves the capability against current consent, verified contact, generation and noncancelled/nonrevoked invitation access. Opt-out and address changes increment generation and cancel queued work; reissue/revocation invalidates the invitation fingerprint or live access.

`guest_contacts`, `guest_email_outbox` and `guest_email_attempts` are web-only tables with RLS and explicit grants denying agent, public, anon, authenticated and service-role access. Contact addresses and capabilities never enter agent tasks or memory. Before an external send, the worker takes the shared home/contact lock, checks current consent and access, and for reminders verifies the authoritative notification, visit/job cycle and prearrival date in the home's timezone. It commits an authorized receipt before SES, then records acceptance independently of later opt-out/cancellation. Withdrawal prevents subsequent authorization; it cannot recall already authorized in-flight email. Unresolved authorized sends become `unknown` and are not automatically resent. Only claims that never reached authorization can be safely reclaimed. Sanitized error names and provider message IDs are evidence of attempts, not proof of inbox delivery.

Host delivery statuses distinguish no contact, unverified/disabled contact, unavailable invitation access, ready, queued, service acceptance, failure and unknown. Guest silence remains a separate visit fact. Original in-app reminders continue even when email is unavailable.

## Room inventory and guest disclosure

The public repository and its test fixtures do not define the real household layout. They do not contain real house plans, photographs, source paths, GPS data, or a real room list. A host enters real inventory later through the authenticated room ledger. Until the host supplies complete guest-facing room facts and makes the room available, it remains draft and fails closed.

Room data has separate disclosure levels:

| Audience                    | Room data                                                                                                                                     |
| --------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| Host web view               | Internal and guest labels, floor and sleeping details, capacities, inventory state, overflow policy, date controls, and private notes         |
| Guest invitation            | Guest label, floor label, sleeping arrangement, capacities, overflow arrangement when relevant, and availability for that invitation's search |
| Guest visit record          | Guest-visible labels for that guest's own assigned rooms                                                                                      |
| Agent and WebMCP read tools | Bounded, non-private fields only; database-derived text is marked as untrusted                                                                |
| Connected assistant (MCP)   | Listed household names and handles, guest room terms under answer-local labels, dates and the guest's own request and visit status            |
| Calendar feed               | Guest-visible room labels and guest count only                                                                                                |

For guest-initiated stays, the website and its browser tools require a verified Google session before looking up a household or showing availability. A host chooses whether signed-in guests can find the household by name. The requester’s account controls access to their request history and receipts. Private invitation links authorize their own invitation flow.

A guest does not receive hidden or unavailable rooms, internal room names, private room notes, private block notes, another party's identity, or another party's room assignment. Search results are not booking authority. Hold and reschedule transactions read the exact room IDs and availability again under the home lock before they write shared occupancy rows.

## Private household use and proposals

A private room block uses the same room and date exclusion constraint as a guest visit. Its public-safe label and private note are separate. The private note stays in the host boundary and is not copied to agent prompts, guest DTOs, WebMCP results, audit payloads, or calendar events.

The Strands coordinator can prepare a bounded room-action proposal from a host request. It cannot apply the proposal. A host-authenticated Server Action reloads the proposal, verifies its home scope and current room state, and applies it once. This keeps natural-language assistance separate from write authority.

WebMCP follows the same rule. Page tools can read bounded visible state or prepare a visible form. They do not accept home, host, invitation, or database authority in their schemas, and they do not submit a booking, block, opening, or closure. The person reviews and submits through the normal application control.

## Connected assistants

The read-only assistant channel ([guest booking channels](../architecture/guest-booking-channels.md#remote-assistant-channel)) is off unless `ASSISTANT_ACCESS` is `on` (the default is `none`) and a registered client is enabled. The [roadmap](../roadmap.md) records the production state. This section describes the boundary that applies when an assistant is connected.

### What an assistant vendor receives

Tool answers contain only listed household display names and handles, website links, check-in and checkout dates, guest room terms (guest label, floor label, sleeping and overflow arrangements, standard and maximum capacity) under labels such as `r1`, and the signed-in guest's own requests with household name, dates, request status and visit status (`src/mcp/projections.ts:18`). They contain no room references, internal room names, private notes, notes or requests, email address, user ID, request ID or another guest's request. The endpoint test scans every answer for these values (`src/mcp/endpoint.integration.test.ts`). The `[MCP_REQUEST]` log line records the assistant, the Origin as a class (`absent`, `own`, `claude`, `chatgpt` or `other`), the protocol version only when the endpoint serves it, a known method name, a known tool name, the outcome, the time and the time of the Auth `/user` read, never a token, an account, a header value or an argument value.

The sign-in service is outside this boundary (accepted limit 1 of `2026-11-25-read-only-mcp.md`). A client access token can call Supabase Auth `GET /auth/v1/user` and `/auth/v1/oauth/userinfo`, which return the account's email, identities and metadata. The access token hook blanks `email` and `phone` and removes `user_metadata`, `app_metadata` and `amr` from the token itself (`supabase/migrations/20261125000100_assistant_access.sql:90`), but a vendor that calls Auth directly can read those fields until the grant ends. The consent page and the privacy notice say this in plain words.

### Stored state

| Data                                                                                                                                                        | Where                                                                                    | Lifetime                                                                                                                               |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Allowed clients: client ID, assistant name, one exact `https` callback, `enabled` (default `false`)                                                         | `public.assistant_clients` (`supabase/migrations/20261125000100_assistant_access.sql:4`) | Until an operator removes the row. No runtime role can insert, update or delete it                                                     |
| Request counts: one minute and one 24-hour window per account and client, and one minute window per client. The subject holds the user ID and the client ID | `public.assistant_request_windows` (`:14`)                                               | Deleted by the daily retention run two days after the window starts (`:114`)                                                           |
| Grants and sessions of a connection                                                                                                                         | `auth.oauth_consents` and `auth.sessions`, held by Supabase Auth                         | Until the guest disconnects on the **Connected assistants** page, an operator deletes the client's sessions, or the account is deleted |

The application keeps no copy of an assistant's access or refresh token and no identity cache. Disconnect revokes the grant at Auth, and the next call fails at `/user`. Web sign-out does not disconnect an assistant.

### Pilot household

The assistant pilot (gate G6 of the [activation runbook](../release/assistant-access-activation.md#g6-claude-pilot)) uses one synthetic published household that `pnpm run pilot:household` creates in production (`scripts/pilot-household.ts`). It holds a home named `Pilot household <id>`, three synthetic rooms, one host row with no sign-in account and a published listing. The command writes no person's name or email, and nobody can confirm a request on it. It never reads or writes the real household. Like every published household, its listing is visible to any signed-in Google account that searches a matching name, such as "pilot" or "house", for as long as it exists. Such a person can send it a stay request. That request stores the sender's email, dates and text, nobody answers it, and removal deletes it without telling the sender.

It exists from the start of G6 until the pilot ends, and at most 14 days: the command's record file carries that `removeBy` date. The owner removes it by id with `pilot:household remove`, also in the G6 rollback; there is no automatic removal. Removal deletes only the home with that id and its `Pilot household <id>` name, and the cascade removes its rooms, host row, listing and every stay request sent to it, from the pilot guest or anyone else. The removal output counts those requests (`removedStayRequests`). The pilot guest's own Google account is not part of the household and stays. Each production run of the command needs owner authorization.

### The `/user` limit

Every accepted call reads Auth `GET /user` with a 3-second limit (`src/lib/auth/assistant-bearer.ts:49`). A revoked grant, a deleted or banned user, or an unverifiable token is a 401; a timeout or an Auth fault is a 503 with `Retry-After`, and the connection stays. The rate count runs before this call, so a valid token cannot send Auth more than the account and client limits allow.

## Interrupted one-time actions

When a person confirms an email, cancels through an invitation or reminder session, or creates a calendar, the hydrated form generates 32 random bytes for that submission. The open form sends the value only in the initial POST and an explicit **Check result** POST. Closing the page loses this proof. No app cache, browser storage, URL, audit text or agent input contains the raw attempt. Reconnecting issues no write. Without a proof, a previous success cannot be claimed from a new form. A legacy session cancellation without a reviewed invitation must return to review.

The email contact retains a purpose-specific HMAC of the attempt and original signed verification, including its generation, plus the original return expiry. Both fields start empty. A new registration or withdrawal of consent clears them. The digest can outlive the 15-minute recovery window under the existing contact retention policy. The original signed link, consent, generation, fingerprint and live invitation must still match. A shorter current expiry wins. Recovery cannot extend the original return expiry or create another verification email.

A guest cancellation stores a separate HMAC with the existing cancellation audit. It binds the original credential, household, party, invitation, reviewed visit and dates, including a withdrawal with no visit. The audit contains no raw credential, attempt or reviewed dates. For 15 minutes a matching check can acknowledge the cancellation. It grants no session and returns no booking details. The digest follows the existing 365-day audit payload retention.

## Calendar feed capabilities

An iCalendar URL is a bearer capability. The server derives a 32-byte token using a dedicated issuance HMAC over the household, host and random attempt. A separate HMAC under `CALENDAR_FEED_SECRET` validates the token. Only that validation hash is stored. Legacy calls without proof still get a random token. A check can reproduce the URL only for the same active feed, creator, label, locale and attempt. A revoked feed stays revoked. Neither the displayed reference nor the label can reconstruct a token. The host sees the subscription URL when the feed is issued and can revoke that feed independently. Unknown and revoked tokens return the same not-found response.

The feed publishes at most the 500 most recent eligible all-day events, ordered by stay before deterministic rendering, with generic summaries. It can include the guest count and guest-visible room labels. It excludes guest and host names, email addresses, invitation content, special requests, arrival details, private notes, raw proposal text, and all capability tokens. Reading the feed does not mutate application state.

Local fixtures, HTTP reads and a parser verify iCalendar generation and privacy. These checks do not subscribe a real family calendar or write to Google Calendar or iCloud. Treat any issued URL as a secret even during local testing, and revoke it after accidental disclosure.

## Host email pings

The web runtime sends notifications for pending decisions, pending stay requests and reconfirmation escalations. It selects one claimed email address per host and checks the address, current host preference and source again just before it authorizes delivery at `src/core/notifications/email-outbox.ts:372-406`. A message can include a family name, stay dates, a reason and a host page link. It excludes guest and calendar credentials. Guest reminders use the separate consent described above.

The host outbox retains one row per kind, source and host. It records the recipient, subject, status, attempt count, next action time, creation and acceptance times, provider message ID and failure category. It excludes the rendered body. Lost acknowledgements and uncertain legacy sends stop automatic delivery. Today shows an alert to the affected host while the item needs attention. Retention runs 90 days from original creation. The sender excludes decisions aged seven days or more and other sources aged 90 days or more so removing the receipt does not restart delivery.

Because the AWS SES account for this project already has production access and `thecreativetoken.com` is a verified domain identity, sending is not limited to a sandbox recipient allowlist; the IAM policy in `infra/iam/web-ses-policy.json` restricts the web runtime's `layalga-web` user to the verified sender address and the two host addresses regardless.

## Household memory and Forget

Returning-guest recall is stored in a single AgentCore Memory resource, `LayalgaHouseholdMemory-CBgKZc7mK4`, under one namespace per party, `/parties/home-<homeId>/party-<partyId>` (`src/agent/memory.ts`). Two extraction strategies turn raw conversational events into long-term memory records: `HouseholdPreferences` (a `userPreference` strategy over `/parties/{actorId}/preferences`) and `HouseholdFacts` (a `semantic` strategy over `/parties/{actorId}/facts`). Raw events expire automatically 30 days after they are written, at the memory resource's `eventExpiryDuration`; the long-term records the strategies extract from those events persist independently of that expiry, until a host erases them.

Host capture conversations are excluded from memory extraction because raw invitation text can name people. The deterministic `recordCaptureMemory` path omits the family-name field and writes bounded invitation facts; free-text facts can still contain personal information. Known guest prompt identity fields are omitted, and informational notes and reminder contacts are not memory input. Agent recall uses `search_memory`, with successful calls audited on the run timeline, rather than automatic prompt injection.

Guest options and the agent room-search tool also use `loadPartyRoomPreferences` to read the exact trusted party namespace directly. This path is bounded to three pages, 100 records and two seconds, and maps only supported ground-floor, upper-floor, separate-bed and double-bed preferences. It returns a bounded explanation rather than raw memory. Feasibility, standard capacity and room count precede preference ranking; manual choice and booking policy remain authoritative. Off, missing, unavailable, unusable and conflicting inputs have visible fallbacks; unavailable reads log only a sanitized marker. These direct reads do not create a `search_memory` audit event. Ground floor does not establish accessibility.

A guest task's memory store is scoped to its own party's namespace and cannot read or write another party's. Returning-party capture can read only the party namespace selected by the host and verified in the household. New and legacy captures have no recall store. The host page's "What L'Ayalga remembers" panel lists each party's current records by calling `ListMemoryRecords` on that party's namespace. A host's Forget action (`forgetPartyMemory`, `src/core/memory/forget.ts`) deletes every memory record under the party's namespace in batches of 100 and every raw event across every session for that party's actor id, then writes an auditable `memory_forgotten` event with actor `host` recording the deleted counts — the erasure itself is accountable, the same way every other consequential action in this system is.

Memory whose party no longer exists, such as the fixture parties a production probe run leaves after its database cleanup or parties deleted from a home that still exists, is erased with `pnpm run memory:forget-orphans` (`scripts/forget-orphaned-memory.ts`). It deletes the records and events of each `home-<uuid>/party-<uuid>` actor whose party is not in that home, never an actor whose party exists, and writes no audit row because the party is gone. It stops when the homes read is empty, and `--apply` stops when the real household is not among the homes read or when `DATABASE_URL` does not name the production project given with `--project-ref`. It reports only unless run with `--apply`, and each production run needs owner authorization.

The IAM policy in `infra/iam/memory-data-plane.json` scopes the eleven `bedrock-agentcore:*` data-plane actions memory read, write, and Forget need to that one memory resource ARN, attached to the web runtime's `layalga-web` user and inline on the AgentCore runtime's execution role.

## Tracing spans and CloudWatch retention

Amazon Bedrock AgentCore Runtime exports OpenTelemetry spans through ADOT for Node once `scripts/enable-transaction-search.sh` has been run once at the account level. `invoke_agent` spans carry conversation messages, `chat` spans carry the prompt sent to Bedrock, and `execute_tool` spans carry each tool call's input and result, so span content includes the same prompt and tool text described above, when such data is present, plus the `layalga.home_id`, `layalga.task`, and `session.id` identifiers `buildAgent` attaches (`src/agent/agent.ts`); known identity fields are minimized, but arbitrary invitation or request text can still identify people. Spans land in the AgentCore runtime's own CloudWatch log group, `/aws/bedrock-agentcore/runtimes/<runtime-id>-DEFAULT`, which `enable-transaction-search.sh` sets to a 14-day retention so span content does not accumulate indefinitely; that retention is independent of, and shorter than, the 30- and 180-day database retention windows above.

## Deferred channels

Telegram is not an implemented notification or booking channel. It needs an explicit account-to-person binding, consent, replay protection, and a safe way to move from a message to visible confirmation.

The read-only remote MCP server is described under [connected assistants](#connected-assistants). No assistant can use it until a registered client is enabled. Direct Google Calendar or iCloud writes and two-way synchronization need a separate authorization and conflict model.
