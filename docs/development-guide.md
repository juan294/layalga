# L’Ayalga development guide

## Local setup

Requirements: Node.js 24, pnpm 11, Docker, and Supabase CLI 2.116 or later.

```bash
pnpm install --frozen-lockfile
cp .env.example .env.local
pnpm run db:start
pnpm run db:reset
pnpm run dev
```

For a fully local run with the scripted test model, set these values in `.env.local`:

```dotenv
DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:54622/postgres
APP_URL=http://localhost:3008
AGENT_RUNTIME=local
MODEL=scripted
SCHEDULER=none
EMAIL=none
MEMORY=none
LINK_TOKEN_SECRET=replace-with-at-least-32-random-bytes
TICK_SECRET=replace-with-at-least-32-random-bytes
AGENT_ROUTE_SECRET=replace-with-a-different-at-least-32-random-byte-secret
CRON_SECRET=replace-with-at-least-32-random-bytes
CALENDAR_FEED_SECRET=replace-with-a-different-at-least-32-random-byte-secret
GOOGLE_OAUTH_CLIENT_ID=replace-with-google-oauth-client-id
SUPABASE_AUTH_EXTERNAL_GOOGLE_CLIENT_SECRET=replace-with-google-oauth-client-secret
```

Set `NEXT_PUBLIC_SUPABASE_URL=http://127.0.0.1:54621` and use the publishable key reported by `supabase status` for this local stack.

`pnpm run db:reset` loads a small local development household: one home, three rooms and two hosts. Its two host claims map the two operators' Google addresses, the same mapping the production household uses. To sign in locally as someone else, map your own Google email to one of the local hosts with a `host_identity_claims` row, as the [runtime database and identity runbook](release/runtime-database-and-identity.md) describes.

Browser tests do not need Google. They create their own fixture household and sign a host in through the local Supabase email provider with `signInAsHost` (`src/test-support/host-session.ts`). That helper refuses any Supabase URL that is not `127.0.0.1` or `localhost`.

An invited guest can use the private link without an account. They can also sign in with Google, claim the matching invitation, and review their visits at `/<locale>/visits`. Signing out does not invalidate the invitation-specific private link.

To configure Google sign-in, create a Google OAuth web client and enable the Google provider in Supabase. The authorized Google callbacks are the hosted Supabase callback plus both supported local Supabase ports, `54321` and `54621`. Local Supabase allows the exact application return URL `http://localhost:3008/auth/callback` through `supabase/config.toml`. A hosted Supabase project used for local sign-in must allow that same exact application return URL. Keep the client secret in `.env.local`, Supabase Auth, and the deployment secret store only. Before sign-in, provision the normalized email to one explicit host and home in `host_identity_claims`; an unmatched or conflicting identity fails closed. See the [runtime database and identity runbook](release/runtime-database-and-identity.md).

Run the complete local checks in this order:

```bash
pnpm run typecheck
pnpm run lint
pnpm run test
pnpm run test:coverage
pnpm run build
pnpm run test:e2e
pnpm run release:probes -- --target local --base http://127.0.0.1:3008
```

The release probes need a running local dev server. The local probes create three fixture households and a synthetic requester, exercise the booking flows and remove their fixtures. The [release verification playbook](release/e2e-pro-playbook.md) contains the exact environment and cleanup contract. The [data lifecycle](security/data-lifecycle.md) defines automatic retention and the Amazon Bedrock prompt boundary.

## Safety contracts

- Each guest URL is scoped to one invitation. URLs contain high-entropy tokens; only invitation-scoped HMACs are stored.
- Guest views never reveal another party name or room assignment. A guest sees only the guest-visible room labels available to them and the labels assigned to their own visit.
- Draft, inactive, incomplete, closed, occupied, and unopened withheld rooms fail closed in guest availability.
- Private room notes, private block notes, internal room names, calendar feed tokens, and real house source material stay outside guest and agent outputs.
- Calendar subscription URLs are bearer capabilities. Store them as secrets and revoke a feed if its URL is exposed.
- Host access uses Supabase Google Auth, with a normalized email mapped to one explicit host and home. Google is the only sign-in.
- Public tables have RLS enabled and no direct client policies. Hosted web and agent processes use separate non-owner PostgreSQL roles with explicit object grants; migration and release operations use a separate administrative connection.
- Policy runs before consequential tools, and the database independently enforces room exclusivity.
- Run, decision, tool, scheduler, and notification actions are auditable.
- A daily state-aware retention job minimizes terminal prompt/session data while preserving active interrupts, pending decisions, open jobs and audit metadata. It applies to every household; guest-contact/outbox cleanup has its own retention rules.
- Release probes write only to fixture households that they create, tag with a run ID and delete. They never read or write the real household.
- Guest memory reads are party-scoped; host capture extraction is disabled, and deterministic capture memory omits structured names. Arbitrary raw invitation text can contain personal information. Hosts can erase party memory.
- Guest reminders require verified consent, current access and live source checks. Send receipts distinguish provider acceptance, definite failure and unknown outcomes.
