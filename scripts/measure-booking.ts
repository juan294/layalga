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
import { closeDatabase } from "../src/core/db/client";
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

async function main() {
  assert.equal(process.env.MEASURE_LOCAL, "1");
  for (const target of [process.env.DATABASE_URL, process.env.WEB_URL]) {
    const url = new URL(target!);
    assert.equal(url.host, "127.0.0.1:56622");
    assert.equal(url.search, "");
  }
  assert.equal(process.env.NEXT_PUBLIC_SUPABASE_URL, "http://127.0.0.1:56621");
  switch (process.argv[2]) {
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
