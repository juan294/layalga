/** Run one probe at a time against the isolated local stack and production build. */
import { chromium, expect, type Browser } from "@playwright/test";
import assert from "node:assert/strict";
import postgres, { type Sql } from "postgres";
import { openHousehold } from "../tests/e2e/helpers/household";
import { issueLinkToken } from "../src/core/booking/invitations";
import { createFixtureRequester } from "../tests/e2e/helpers/requester";
import { loadGuestDeliveryFacts } from "../src/core/notifications/guest-outbox";
import { randomUUID } from "node:crypto";
import { requestsAnswer } from "../src/mcp/projections";
import { closeDatabase, createDatabase } from "../src/core/db/client";
import { SystemClock } from "../src/core/clock";
import {
  dispatchDueJobs,
  noopJobScheduler,
} from "../src/core/reconfirmation/jobs";
import {
  FIXTURE_ROOMS,
  fixtureStay,
} from "../src/test-support/fixture-household";
import {
  submitStayRequest,
  withdrawStayRequest,
  listRequesterStayRequests,
} from "../src/core/booking/stay-requests";
import { searchPublicStays } from "../src/core/booking/public-stay-search";
import { setPublicListing } from "../src/core/booking/public-listings";
import { addReceiptHistory } from "../src/test-support/receipt-history";
import en from "../messages/en.json";

const baseline = process.argv.includes("--baseline");
async function statements(db: Sql) {
  const [row] =
    await db`select coalesce(sum(calls),0) as n from extensions.pg_stat_statements where userid='layalga_web_runtime'::regrole and toplevel`;
  return Number(row!.n);
}
function median(times: number[]) {
  return times.toSorted((a, b) => a - b)[Math.floor(times.length / 2)];
}
async function visits(browser: Browser, n: number, verified: boolean) {
  const h = await openHousehold({ parties: [{ familyName: "Guest" }] });
  let requester: Awaited<ReturnType<typeof createFixtureRequester>> | undefined;
  try {
    const { db } = h;
    requester = await createFixtureRequester(db);
    const ctx = await browser.newContext();
    let cookie = "";
    await requester.signIn({
      async addCookies(items) {
        await ctx.addCookies(items);
        cookie = items.map((c) => c.name + "=" + c.value).join("; ");
      },
    });
    const guest = h.parties[0]!;
    await db`update public.parties set auth_user_id=${requester.userId} where id=${guest.partyId}`;
    if (!n)
      await db`delete from public.invitations where id=${guest.invitationId}`;
    if (n > 1) {
      const tokens = Array.from({ length: n - 1 }, () => issueLinkToken().hash);
      await db`insert into public.invitations(home_id,host_id,party_id,raw_message,structured,status,link_token,link_token_expires_at,created_at)
      select home_id,host_id,party_id,raw_message,structured,status,t,link_token_expires_at,created_at - i*interval '1 minute'
      from public.invitations, unnest(${tokens}::text[]) with ordinality as hashes(t,i)
      where id=${guest.invitationId}`;
    }
    if (verified)
      await db`insert into public.guest_contacts(invitation_id,home_id,party_id,email,locale,consent,verified_at,requested_at,rate_window_at)
      select id,home_id,party_id,'guest@example.test','en',true,now(),now(),now() from public.invitations where home_id=${h.homeId}`;
    const times: number[] = [],
      bytes: number[] = [],
      calls: number[] = [];
    const expected = Math.min(100, n);
    for (let i = 0; i < 6; i++) {
      const before = await statements(db);
      const start = performance.now();
      const response = await fetch("http://127.0.0.1:3178/en/visits", {
        headers: { cookie, "accept-encoding": "gzip" },
        redirect: "error",
      });
      const body = await response.text();
      const ms = +(performance.now() - start).toFixed(2);
      const count = (await statements(db)) - before;
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("content-encoding"), "gzip");
      // Next can stream a template inside a details element. Check the completed DOM separately.
      assert.equal(
        body.match(/data-testid="guest-email-preferences"/g)?.length ?? 0,
        expected,
      );
      if (i) {
        times.push(ms);
        bytes.push(Buffer.byteLength(body));
        calls.push(count);
      }
    }
    const page = await ctx.newPage();
    await page.goto(
      "http://127.0.0.1:3178/en/visits?email=rate_limit&emailInvitation=" +
        guest.invitationId,
    );
    const controls = page.getByTestId("guest-email-preferences");
    await expect(controls).toHaveCount(expected);
    if (expected) {
      await expect(
        page.locator("#guest-email-" + guest.invitationId),
      ).toContainText(en.GuestEmail.rate_limit);
      await expect(
        controls.getByRole("alert", { includeHidden: true }),
      ).toHaveCount(1);
      const status = verified
        ? en.GuestEmail.enabled.replace("{email}", "guest@example.test")
        : en.GuestEmail.no_contact;
      await expect(controls).toContainText(
        Array.from({ length: expected }, () => status),
      );
      await expect(controls.locator("summary")).toHaveText(
        Array.from({ length: expected }, () => en.GuestEmail.title),
      );
    }
    await ctx.close();
    console.log(
      JSON.stringify({
        n,
        verified,
        calls,
        bytes,
        times,
        median: median(times),
      }),
    );
    if (baseline)
      assert(
        calls.every((count) => count === 5 + expected * (verified ? 3 : 2)),
      );
    else assert(calls.every((count) => count > 0 && count <= 6));
  } finally {
    try {
      await requester?.cleanup();
    } finally {
      await h.close();
    }
  }
}

async function delivery(n: number) {
  const h = await openHousehold({ parties: [] });
  let query = "",
    params: unknown[] = [];
  const runtime = postgres(process.env.WEB_URL!, {
    prepare: false,
    debug(_id, sql, args) {
      if (!query && sql.includes("as visit_id")) {
        query = sql;
        params = args.slice();
      }
    },
  });
  try {
    const { db } = h;
    const [role] = await runtime`select current_user`;
    assert.equal(role!.current_user, "layalga_web_runtime");
    const future = Math.min(n / 2, 50);
    const visible = await db<{ id: string }[]>`
     with parties as (
       insert into public.parties(home_id,family_name,locale)
       select ${h.homeId},'Party '||i,'en' from generate_series(1,${n}::int) i returning id
     ), inv as (
       insert into public.invitations(home_id,host_id,party_id,raw_message,status,link_token,link_token_expires_at)
       select ${h.homeId},${h.hostIds[0]!},id,'Visit','converted',gen_random_uuid()::text,now()+interval '60 days' from parties returning id,party_id
     ), stays as (
       select *,current_date+(row_number() over())::int-${n - future}::int as start from inv
     ), booked as (
       insert into public.visits(home_id,party_id,invitation_id,adults,status,stay)
       select ${h.homeId},party_id,id,2,'confirmed',daterange(start,start+1) from stays returning id,stay
     ), assigned as (
       insert into public.visit_rooms(home_id,visit_id,room_id,stay)
       select ${h.homeId},id,${h.roomIds[0]!},stay from booked
     )
     select id from booked where lower(stay)>current_date order by lower(stay) desc limit 50`;
    const ids = visible.map((v) => v.id);
    await db`analyze public.visits,public.invitations,public.parties,public.visit_rooms`;
    const facts = await loadGuestDeliveryFacts(
      runtime,
      h.homeId,
      undefined,
      ids,
    );
    assert.equal(ids.length, future);
    if (!n) {
      assert.deepEqual(facts, []);
      return;
    }
    assert(facts.every((f) => f.status === "no_contact"));
    assert(query);
    const ms: number[] = [];
    for (let i = 0; i < 8; i++) {
      const [plan] = await runtime.unsafe(
        "EXPLAIN (ANALYZE, BUFFERS, TIMING OFF, FORMAT JSON) " + query,
        params as postgres.ParameterOrJSON<never>[],
      );
      const result = plan!["QUERY PLAN"][0];
      assert.equal(result.Plan["Actual Rows"], facts.length);
      if (i) ms.push(result["Execution Time"]);
    }
    console.log(
      JSON.stringify({ n, rows: facts.length, ms, median: median(ms) }),
    );
    if (baseline) assert.equal(facts.length, n);
    else assert.deepEqual(facts.map((f) => f.visitId).sort(), ids.sort());
  } finally {
    await runtime.end();
    await h.close();
  }
}

async function receipts() {
  const h = await openHousehold({ parties: [] });
  const { db } = h;
  const previous = process.env.DATABASE_URL!;
  let account: Awaited<ReturnType<typeof createFixtureRequester>> | undefined;
  try {
    account = await createFixtureRequester(db);
    let cookie = "";
    await account.signIn({
      async addCookies(items) {
        cookie = items.map((c) => c.name + "=" + c.value).join("; ");
      },
    });
    process.env.DATABASE_URL = process.env.WEB_URL!;
    await setPublicListing(
      { id: h.hostIds[0]!, homeId: h.homeId },
      { published: true, displayName: "Household" },
    );
    const [listing] =
      await db`select handle from public.household_public_listings where home_id=${h.homeId}`;
    const criteria = {
      from: "2090-07-01",
      to: "2090-07-15",
      nights: 14,
      adults: 2,
      children: 0,
      pets: 0,
    };
    const choice = (await searchPublicStays(listing!.handle, criteria))
      .options[0]!;
    const outcome = await submitStayRequest(account, {
      criteria,
      handle: listing!.handle,
      roomRefs: choice.recommendedRoomRefs,
      overflowConsent: false,
      locale: "en",
      notes: "Private note",
      requests: "Private request",
      idempotencyKey: randomUUID(),
    });
    assert(outcome.status === "pending");
    await withdrawStayRequest(account.userId, outcome.requestId);
    for (const n of [19, 20, 21, 200]) {
      await db`delete from public.stay_requests where home_id=${h.homeId} and id<>${outcome.requestId}`;
      await addReceiptHistory(db, outcome.requestId, n - 1);
      const response = await fetch("http://127.0.0.1:3178/en/requests", {
        headers: { cookie },
        redirect: "error",
      });
      const body = await response.text();
      const links = [
        ...body.matchAll(/href="\/en\/requests\/([a-f0-9-]+)"/g),
      ].map((m) => m[1]);
      assert.equal(new Set(links).size, n);
      const sizes: number[] = [];
      for (const limit of [20, 21] as const) {
        const rows = async () =>
          Number(
            (
              await db`select coalesce(sum(rows),0) as n from extensions.pg_stat_statements where userid='layalga_web_runtime'::regrole and toplevel and query like '%r.listing_handle as handle%'`
            )[0]!.n,
          );
        const before = await rows();
        const result = await listRequesterStayRequests(account.userId, limit);
        const size = (await rows()) - before;
        assert.equal(size, result.length);
        assert.equal(size, baseline ? n : Math.min(n, limit));
        assert.deepEqual(
          result.map((r) => r.id),
          links.slice(0, size),
        );
        if (limit === 21)
          assert.equal(
            requestsAnswer(result, "http://127.0.0.1:3178").truncated,
            n > 20,
          );
        sizes.push(size);
      }
      console.log(
        JSON.stringify({
          n,
          links: links.length,
          bytes: Buffer.byteLength(body),
          sizes,
        }),
      );
    }
  } finally {
    await closeDatabase();
    process.env.DATABASE_URL = previous;
    try {
      await account?.cleanup();
    } finally {
      await h.close();
    }
  }
}

async function reminderStats(db: Sql) {
  const [row] = await db`
    select sum(calls) as calls,
      sum(calls) filter (where query ilike 'begin%') as begins,
      sum(calls) filter (where query ilike 'commit%') as commits,
      sum(calls) filter (where query ilike '%pg_advisory_xact_lock%') as locks,
      sum(calls) filter (where query ilike '%update public.runs%' and query ilike '%deadline_at <= now()%') as recovery,
      sum(calls) filter (where query ilike '%as actor_requests%') as usage,
      sum(calls) filter (where query ilike '%select job.id from public.scheduled_jobs job%' and query ilike '%job.claim_token%') as current_checks,
      sum(calls) filter (where query ilike '%select job.visit_id, visit.party_id%') as authority
    from extensions.pg_stat_statements
    where userid = 'layalga_web_runtime'::regrole and toplevel`;
  return row!;
}

async function reminders() {
  const { enqueueAgentTask } = await import("../src/agent/run-task");
  const web = createDatabase(process.env.WEB_URL!);
  const deps = {
    db: web.db,
    clock: new SystemClock(),
    scheduler: noopJobScheduler,
    appUrl: "http://127.0.0.1:3178",
    locale: "en" as const,
  };
  async function sample(n: number) {
    const now = new Date();
    const h = await openHousehold({
      rooms: FIXTURE_ROOMS.slice(0, 1),
      parties: Array.from({ length: n }, (_, i) => ({
        familyName: `Family ${i + 1}`,
        preferredStay: fixtureStay(now, i, 1),
      })),
    });
    const { db, homeId } = h;
    try {
      await db`
        with inv as (
          update public.invitations set status = 'converted' where home_id = ${homeId}
          returning id, party_id, structured->'preferredStay' as dates
        ), booked as (
          insert into public.visits(home_id, party_id, invitation_id, adults, status, stay, confirmed_at)
          select ${homeId}, party_id, id, 2, 'confirmed',
            daterange((dates->>0)::date, (dates->>1)::date), now() - interval '1 day'
          from inv returning id, stay
        ), assigned as (
          insert into public.visit_rooms(home_id, visit_id, room_id, stay)
          select ${homeId}, id, ${h.roomIds[0]!}, stay from booked returning visit_id
        )
        insert into public.scheduled_jobs(home_id, visit_id, kind, due_at, available_at)
        select ${homeId}, visit_id, 'reconfirm_chase', now() - interval '1 minute', now() - interval '1 minute'
        from assigned`;

      const before = await reminderStats(db);
      const start = performance.now();
      const results = await dispatchDueJobs(
        web.db,
        deps.clock,
        {
          enqueue: (task, options) => enqueueAgentTask(task, deps, options),
        },
        homeId,
        noopJobScheduler,
      );
      const ms = +(performance.now() - start).toFixed(2);
      const after = await reminderStats(db);
      const delta = (key: string) => Number(after[key]) - Number(before[key]);

      const links = await db<{ id: string; run_id: string }[]>`
        select j.id, j.run_id from public.scheduled_jobs j
        join public.runs r on r.id = j.run_id and r.home_id = j.home_id
        join public.visits v on v.id = j.visit_id and v.home_id = j.home_id
        join public.scheduled_jobs follow on follow.visit_id = v.id and follow.home_id = v.home_id
        where j.home_id = ${homeId} and j.kind = 'reconfirm_chase' and j.status = 'running'
          and j.attempt_count = 1 and j.claim_token is not null
          and r.session_id = 'tick_' || j.id::text and r.task = 'tick' and r.status = 'queued'
          and r.execution_attempt_count = 0 and r.queue_claim_token is null
          and r.payload = jsonb_build_object('task', 'tick', 'homeId', j.home_id, 'jobId', j.id)
          and v.status = 'reconfirm_pending' and follow.kind = 'reconfirm_escalate'
          and follow.status = 'scheduled' and follow.external_ref is null
          and follow.due_at = v.reconfirm_requested_at + interval '24 hours'`;
      const runs = new Map(links.map((link) => [link.id, link.run_id]));
      assert.equal(runs.size, n);
      assert.equal(results.length, n);
      assert.equal(new Set(results.map((r) => r.runId)).size, n);
      for (const result of results) {
        assert(result.status === "queued" && result.action === "chase");
        assert(result.runId && runs.get(result.jobId) === result.runId);
      }
      const [totals] = await db`
        select (select count(*)::int from public.runs where home_id = ${homeId}) as runs,
          (select count(*)::int from public.scheduled_jobs where home_id = ${homeId}) as jobs,
          (select count(*)::int from public.notifications where home_id = ${homeId}) as notifications`;
      assert.deepEqual(totals, { runs: n, jobs: 2 * n, notifications: 0 });
      return {
        ms,
        calls: delta("calls"),
        links: runs.size,
        begins: delta("begins"),
        commits: delta("commits"),
        locks: delta("locks"),
        recovery: delta("recovery"),
        usage: delta("usage"),
        currentChecks: delta("current_checks"),
        authority: delta("authority"),
      };
    } finally {
      await h.close();
    }
  }

  try {
    const [role] = await web.sql`select current_user`;
    assert.equal(role!.current_user, "layalga_web_runtime");
    const batches = [];
    for (const n of [1, 25]) {
      await sample(n); // Discard one warm-up per size, then use five fresh homes.
      const samples = [];
      for (let i = 0; i < 5; i++) samples.push(await sample(n));
      console.log(
        JSON.stringify({
          n,
          median: median(samples.map((s) => s.ms)),
          samples,
        }),
      );
      batches.push({ n, samples });
    }
    for (const { n, samples } of batches) {
      for (const s of samples) {
        if (baseline) assert.equal(s.calls, n === 1 ? 37 : 730);
        else assert(s.calls > 0 && s.calls <= (n === 1 ? 32 : 605));
        assert.equal(s.begins, s.commits);
        assert.equal(s.locks, 3 * n);
        assert.equal(s.recovery, baseline ? 2 * (n + 1) : 2);
        assert.equal(s.usage, baseline ? n : 0);
        assert.equal(s.currentChecks, 2 * n);
        assert.equal(s.authority, n);
      }
    }
  } finally {
    await web.sql.end();
  }
}

async function main() {
  assert.equal(process.env.MEASURE_LOCAL, "1");
  for (const target of [process.env.DATABASE_URL, process.env.WEB_URL]) {
    const url = new URL(target!);
    assert.equal(url.host, "127.0.0.1:56622");
    assert.equal(url.search, "");
  }
  assert.equal(process.env.NEXT_PUBLIC_SUPABASE_URL, "http://127.0.0.1:56621");
  switch (process.argv[2]) {
    case "reminders":
      return reminders();
    case "receipts":
      return receipts();
    case "delivery":
      for (const size of [0, 10, 100, 500, 1000]) await delivery(size);
      return;
    case "visits": {
      const browser = await chromium.launch();
      try {
        for (const n of [0, 1, 5, 20, 100, 101]) {
          await visits(browser, n, false);
          if (n === 20 || n === 100) await visits(browser, n, true);
        }
      } finally {
        await browser.close();
      }
      return;
    }
    case "confirm":
      return (await import("./measure-confirmation")).measureConfirmation();
    default:
      throw new Error("Choose a booking workload");
  }
}
void main();
