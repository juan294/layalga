# Runtime database and host identity

The application must not use the Supabase `postgres` owner credential outside the local stack. Migration `20260831001100_secure_invitation_identity.sql` creates two login roles with no password and two NOLOGIN grant roles:

| External service                   | Login role      | Grant role              |
| ---------------------------------- | --------------- | ----------------------- |
| Vercel web and local agent runtime | `layalga_web`   | `layalga_web_runtime`   |
| AgentCore runtime                  | `layalga_agent` | `layalga_agent_runtime` |

The roles cannot create roles or databases, bypass RLS, replicate, use the `auth` schema, create objects in `public`, or run the retention function. The web role can read prepared host mappings and update only their `auth_user_id` and `claimed_at` claim-state columns. It cannot insert or delete mappings or update their email, host, or home columns. The web role holds insert and delete grants on host rows (`20260831001100_secure_invitation_identity.sql`). The application does not use them, but the production release gate does: its fixture households insert and delete host rows through the web role (`src/test-support/fixture-household.ts`, `.github/workflows/production-probes.yml`). Do not revoke them without changing the gate. It can update only `hosts.auth_user_id`; the application claim transaction still verifies the immutable email-to-host mapping, and unique constraints reject duplicate user claims. The agent role has read-only host access. `src/core/db/client.ts` rejects a remote `postgres` or `postgres.<project-ref>` URL before opening a connection.

Migration `20260831083526_agent_first_room_coordination.sql` narrows `layalga_agent_runtime`'s room access further: `select` on a restricted column subset of `rooms` (no `private_notes`), `select` and `delete` plus column-scoped `insert` on `visit_rooms`, and `select` and `insert` on `room_action_proposal_rooms`. It grants no access to `private_room_blocks` or write access to `room_availability_overrides` — those stay host-only through `layalga_web`. The agent can only ever create a pending room-action proposal; applying one still runs through a host-authenticated web action.

The September 5 completion migrations `20260905000100` through `20260905000700` shipped with v1.0.0 and remain applied in production. They extend invitation access for finite booked stays, support cancellation, add `visits.guest_notes`, version the existing household policy, and add guest contacts/outbox/attempt receipts and recovery indexes. Notes use the existing visits grants and trusted booking-state path; they are not model-prompt input. Only `layalga_web_runtime` can update the policy columns. The agent reads current policy and cannot mutate it. Guest contact/delivery tables explicitly deny agent, public, anon, authenticated and service-role privileges and enable RLS; the web runtime alone receives their required DML. The retention function remains maintenance-only.

## Connected-assistant access held by Auth

Migration `20261125000100_assistant_access.sql` adds the allowlist, the request windows and the access token hook for connected assistants. It ships dark: hosted Auth calls the hook only after activation gate G2 of the [activation runbook](assistant-access-activation.md). The hook runs as `supabase_auth_admin` with `security invoker`, so these grants are its complete rights:

| Grant to `supabase_auth_admin`                                                                           | Line         | Purpose                                                       |
| -------------------------------------------------------------------------------------------------------- | ------------ | ------------------------------------------------------------- |
| `usage` on schemas `public` and `private`                                                                | `:34`        | Reach the hook and the tables it reads                        |
| `execute` on `private.access_token_hook(jsonb)`                                                          | `:103`       | Run the hook. Every other role has the right revoked (`:101`) |
| `select` on `public.assistant_clients` and policy `auth_hook_assistant_clients`                          | `:27`, `:37` | Check the client, its exact callback and `enabled`            |
| `select (auth_user_id)` on `public.hosts` and policy `auth_hook_hosts`                                   | `:35`, `:42` | Refuse an account that a host row holds                       |
| `select (normalized_email)` on `public.host_identity_claims` and policy `auth_hook_host_identity_claims` | `:36`, `:40` | Refuse a prepared host email                                  |

Both new tables enable RLS and revoke every right from `public`, `anon`, `authenticated`, `service_role` and both runtime roles before the grants above (`:22` to `:25`). `layalga_web_runtime` can read `assistant_clients` and can select, insert and update `assistant_request_windows` (`:27` to `:32`). The agent role gets nothing. The web role cannot write the allowlist: an insert, an update of `enabled`, a delete of a client or of a count, and a call of the hook all fail with `42501` in `src/core/assistant-access/schema.integration.test.ts` ("keeps the web runtime from activating a client or erasing a count"). The same file pins the readable host columns, the five policies and that only `supabase_auth_admin` can run the hook. An operator adds or enables a client only through the administrative connection.

## AgentCore runtime identity

Since [ADR 0002](../decisions/0002-agent-runtime.md)'s production runtime addendum, the AgentCore runtime `arn:aws:bedrock-agentcore:us-east-1:106403001709:runtime/layalga_agent-mONXXjFms4` is the production agent execution path. Its `DATABASE_URL` (set in `.env.agentcore` and read by `scripts/deploy-agentcore.sh`) is the same pooled `layalga_agent` login described above, not a separate credential; the runtime never connects as the database owner and never receives the `layalga_web` URL. `AGENT_EXECUTION_RUNTIME=agentcore` in that same env selects the agent-process environment profile, which validates only the database URL, the application URL, the link token secret, and the model settings, and does not read or need the web-only secrets (Supabase publishable keys, cron secret, calendar feed secret).

The AgentCore and web `DATABASE_URL` values use the Supabase pooler's **transaction-mode** port (`6543`), not session mode (`5432`). Each AgentCore microVM and each Vercel function instance can hold its own `postgres.js` pool, so concurrent instances can exceed a session-mode login's client cap. Transaction mode multiplexes these short-lived borrows over a smaller number of backend connections. The runtimes still use separate `layalga_agent` and `layalga_web` logins with their existing least-privilege grants.

IAM documents govern what each identity can call outside the database:

| Document                                                                                | Grants to                                                      | Covers                                                                                                                                                                                                                                                                               |
| --------------------------------------------------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `infra/iam/web-bedrock-policy.json`                                                     | `layalga-web` (IAM user)                                       | `bedrock:InvokeModel` on the checked-in model inference-profile and foundation-model allowlist (review against the configured model before release), `bedrock-agentcore:InvokeAgentRuntime` on `layalga_agent-*` runtimes, and an explicit deny on `GetWorkloadAccessTokenForUserId` |
| `infra/iam/agentcore-runtime-trust.json` / `infra/iam/agentcore-runtime-execution.json` | `layalga-agentcore-runtime` (IAM role, assumed by the runtime) | The runtime's own Bedrock model invocation, X-Ray, and CloudWatch metrics permissions                                                                                                                                                                                                |
| `infra/iam/web-ses-policy.json`                                                         | `layalga-web`                                                  | `ses:SendEmail`/`ses:SendRawEmail` on the `thecreativetoken.com` identity, conditioned on `ses:FromAddress = noreply@layalga.thecreativetoken.com` and `ses:Recipients` pinned to the two host addresses                                                                             |
| `infra/iam/memory-data-plane.json`                                                      | `layalga-web` and inline on `layalga-agentcore-runtime`        | Memory data-plane actions on the single household resource; includes exact-party reads for deterministic room recommendations                                                                                                                                                        |
| `infra/iam/web-ses-guest-policy.json` — prepared, not applied                           | `layalga-web` only, after separate authorization               | `ses:SendEmail` scoped to the existing verified identity and sender; application consent, verification and source checks restrict guest eligibility                                                                                                                                  |

The web IAM user can invoke the model/runtime and send host email; guest sender permission is prepared separately and remains unapplied by this implementation. It never holds an AgentCore workload identity token. The runtime role can call the model and write traces/metrics; it does not hold SES or guest-contact table rights. See [guest email readiness](guest-email-readiness.md) for activation and evidence boundaries.

**Configured model and fallback:** production selects `us.anthropic.claude-sonnet-4-6`. Since 2026-09-05 both `agentcore-runtime-execution.json` and `web-bedrock-policy.json` allow Sonnet 4.5 and 4.6 (the web policy was applied to `layalga-web` as the inline policy `layalga-web-bedrock` with `aws iam put-user-policy`), so the `AGENT_RUNTIME=local` fallback can invoke the configured model. Before a fallback, confirm the Vercel `BEDROCK_MODEL_ID` is one of those two models; a different model needs a reviewed policy change first.

## Credential provisioning and rotation

The migration deliberately sets no password. Initial provisioning is complete in production. Repeat this procedure only for an authorized credential rotation or recovery, before starting the affected candidate runtime:

1. Connect with the separate administrative migration credential. Do not expose it to the web or agent process.
2. Use `\password layalga_web` and `\password layalga_agent` in `psql`. Enter unique generated passwords at the prompts. Do not put either password in shell history, command arguments, repository files, logs, or issue comments.
3. Build one pooled Supabase URL for each login role. Set the web URL as the Vercel `DATABASE_URL`. Set the agent URL as the AgentCore `DATABASE_URL`. Keep the administrative URL only in the migration/release secret boundary.
4. Remove the unused hosted Supabase secret key from the web runtime if no separate release operation consumes it. The application does not use that key for database access.
5. Restart or redeploy only after both runtime secret stores contain the new URLs.

The repository cannot prove that secret swap. Release evidence must show the connected role without exposing the URL:

```sql
select current_user;

select
  current_user,
  rolsuper,
  rolcreaterole,
  rolcreatedb,
  rolreplication,
  rolbypassrls
from pg_roles
where rolname = current_user;

select
  has_schema_privilege(current_user, 'auth', 'USAGE') as auth_schema_usage,
  has_schema_privilege(current_user, 'public', 'CREATE') as public_schema_create,
  has_table_privilege(current_user, 'public.invitations', 'SELECT,INSERT,UPDATE')
    as invitation_dml,
  has_column_privilege(
    current_user,
    'public.host_identity_claims',
    'auth_user_id',
    'UPDATE'
  ) as identity_claim_update,
  has_column_privilege(
    current_user,
    'public.host_identity_claims',
    'host_id',
    'UPDATE'
  ) as identity_redirect;
```

Expected: `current_user` is the service-specific login; every role capability, schema capability, and `identity_redirect` is `false`; `invitation_dml` is `true`; and `identity_claim_update` is true only for `layalga_web`. A production value starting with `postgres` is a release blocker.

## Provision one host identity

Host authorization no longer uses an email's position in a list. Insert each normalized provider email against the intended stable host ID. The database derives and verifies the home ID:

```sql
insert into public.host_identity_claims (
  normalized_email,
  host_id,
  home_id
)
select
  lower(btrim(:'host_email')),
  host.id,
  host.home_id
from public.hosts as host
where host.id = :'host_id'::uuid;
```

Run this only through the administrative connection. The web role can read and claim a prepared mapping, but it cannot insert, delete, or redirect one. Existing claimed users are backfilled from `auth.users`. Duplicate user claims, conflicting emails, and missing mappings fail closed.

Juan González and Jordan Lynn are the two stable host identities (`…0201` and `…0202`) of the real household, home `00000000-0000-4000-8000-000000000001`. The real-use conversion migration keeps both host rows, their claim rows and any existing Google auth binding; it deletes every synthetic guest, invitation, visit, room and demo clock row of that home, together with its runs, agent sessions, decisions, notifications, email pings, room proposals, blocks and overrides, and audit events other than memory erasure records (`supabase/migrations/20261015082739_convert_household_to_real_use.sql`). Host email pings reach only the two addresses that `infra/iam/web-ses-policy.json` allows.

To add another host, insert a host row first, then provision its claim with the statement above. The display name must be unique in the household:

```sql
insert into public.hosts (home_id, display_name, locale)
values (
  '00000000-0000-4000-8000-000000000001'::uuid,
  :'display_name',
  'en'
)
returning id;
```

The person's first Google sign-in binds their auth user to the host row and the claim. A claim for a host that another auth user already holds fails closed with a claim conflict. For local development, the seed already maps the two operators' addresses (`supabase/seed.sql`); insert a claim for another Google email against one of the two local seed hosts to sign in as someone else.

Verify the mapping without printing the email:

```sql
select
  host_id,
  home_id,
  auth_user_id is not null as claimed
from public.host_identity_claims
where normalized_email = lower(btrim(:'host_email'));
```

## Replay a quarantined scheduled job

A scheduled job waits one minute after its first failure and five minutes after its second failure. Its third failure changes its status to `quarantined` and creates a `scheduled_job_quarantined` audit event. Inspect the job and its audit event before replay. Do not change a queued or running job.

Use an operator database session to replay one verified quarantined job:

```sql
update public.scheduled_jobs
set status = 'scheduled',
    attempt_count = 0,
    available_at = now(),
    quarantined_at = null,
    claim_token = null,
    claimed_at = null,
    run_id = null,
    last_error = null
where id = :'job_id'::uuid
  and status = 'quarantined'
returning id, status, available_at;
```

The statement must return exactly one row. The next cron invocation can claim the job. Notification uniqueness prevents duplicate in-app rows. This procedure is for `scheduled_jobs`, not an instruction to replay external-email attempts.

## Inspect a saved decision that needs review

**Today** asks for a review when the system cannot prove that a saved answer was never processed, for example after the agent started and then failed. The card shows a decision reference. The app does not retry these answers, because the agent may already have changed the booking.

Use an operator database session to read the decision, its runs and the current visit. This query changes nothing:

```sql
select d.status as answer, d.decided_at, d.application_error,
  run.id as run_id, run.status as run_status, run.started_at, run.finished_at,
  visit.id as visit_id, visit.status as visit_status, visit.stay,
  exists (
    select 1 from public.audit_events a
    where a.home_id = d.home_id and a.kind = 'decision_applied'
      and a.payload->>'pendingDecisionId' = d.id::text
  ) as applied
from public.pending_decisions d
left join public.runs run
  on run.home_id = d.home_id and run.session_id = d.agent_session_id
  and run.task = 'resume' and run.started_at >= d.created_at
left join public.visits visit
  on visit.home_id = d.home_id
  and 'inv_' || visit.invitation_id::text = d.agent_session_id
where d.id = :'decision_id'::uuid
order by run.started_at;
```

The query lists every later answer run in the same conversation, so a row can belong to another decision. Compare the visit with the answer:

- When the booking already matches, tell the host that nothing more is needed.
- When it does not match, ask the guest to send the change again in different words. An identical request for an unchanged visit returns the old run and starts nothing.
- When the new run fails too, the conversation is still paused on the old question and rejects new messages. The host must cancel the invitation and create a new one. This also cancels its visit and releases the rooms, so agree on it with the host first.

Do not clear `applied_run_id` or restart the run, because that can apply the answer twice. The card stays on **Today** until the invitation is cancelled. The expiry of a hold does not remove it.

## Inspect guest delivery without duplicating a send

The host panel reports per-visit contact/delivery state separately from reply state. `sent` means the provider accepted a send; it does not prove inbox delivery. `unknown` means a send reached authorization but no reliable provider outcome was recorded. Inspect the exact outbox source and its `guest_email_attempts` receipts through an authorized operator connection without printing contact addresses or capabilities. Never reset an authorized/unknown attempt to queued merely to clear the panel. The dispatcher recovers accepted receipts without resending and reclaims expired claims only when they never reached authorization.

Cancellation, contact changes and final send authorization share the home lock. Withdrawal suppresses future authorizations; an authorized in-flight email cannot be recalled. Before treating missing reminders as a scheduler fault, distinguish no contact, unverified consent, disabled email, invalid invitation access, not-yet-due work, provider failure and guest silence.
