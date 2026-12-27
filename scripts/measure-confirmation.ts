import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createConnection, createServer } from "node:net";
import type { Sql } from "postgres";

import { decideRequestedStay } from "../src/core/booking/decide-stay-request";
import { searchPublicStays } from "../src/core/booking/public-stay-search";
import {
  getRequesterStayRequest,
  submitStayRequest,
} from "../src/core/booking/stay-requests";
import { closeDatabase, getDatabaseConnection } from "../src/core/db/client";
import { noopJobScheduler } from "../src/core/reconfirmation/jobs";
import {
  createFixtureHousehold,
  FIXTURE_ROOMS,
} from "../src/test-support/fixture-household";
import {
  localAdmin,
  localWebDatabaseUrl,
} from "../src/test-support/local-supabase";

const criteria = {
  from: "2027-03-01",
  to: "2027-03-04",
  nights: 3,
  adults: 2,
  children: 0,
  pets: 0,
};

async function counters(admin: Sql) {
  const [row] = await admin`
    select sum(calls)::int as calls,
      sum(calls) filter (where ltrim(query) ilike 'begin%')::int as transactions,
      sum(calls) filter (where ltrim(query) ilike 'insert into public.scheduled_jobs%')::int as inserts
    from extensions.pg_stat_statements
    where userid = 'layalga_web_runtime'::regrole and toplevel
  `;
  return row!;
}

type Samples = Record<
  string,
  { ms: number; calls: number; transactions: number; inserts: number }[]
>;

async function trial(admin: Sql, samples: Samples) {
  async function measure<T>(operation: string, run: () => Promise<T>) {
    const before = await counters(admin);
    const start = performance.now();
    const result = await run();
    const ms = Number((performance.now() - start).toFixed(2));
    const after = await counters(admin);
    (samples[operation] ??= []).push({
      ms,
      calls: after.calls - before.calls,
      transactions: after.transactions - before.transactions,
      inserts: after.inserts - before.inserts,
    });
    return result;
  }

  const userId = randomUUID();
  const email = userId + "@example.test";
  const home = await createFixtureHousehold(admin, {
    label: "Confirmation " + userId,
    tokenSecret: "local-only",
    rooms: FIXTURE_ROOMS.slice(0, 1),
    parties: [],
  });
  try {
    await admin`insert into auth.users(id,email,email_confirmed_at,aud,role)
      values (${userId},${email},now(),'authenticated','authenticated')`;
    const [listing] =
      await admin`insert into public.household_public_listings(home_id,display_name,search_name,published)
      values (${home.homeId},'House','house',true) returning handle`;
    const handle = listing!.handle;
    const search = await measure("search", () =>
      searchPublicStays(handle, criteria),
    );
    assert.equal(search.options.length, 1);
    const input = {
      handle,
      criteria,
      roomRefs: search.options[0]!.recommendedRoomRefs,
      overflowConsent: false,
      locale: "en" as const,
      notes: "",
      requests: "",
      idempotencyKey: randomUUID(),
    };
    const send = () => submitStayRequest({ userId, email }, input);
    const sent = await measure("send", send);
    assert(sent.status === "pending");
    const { requestId } = sent;
    assert.deepEqual(await measure("resend", send), {
      status: "replayed",
      requestId,
    });
    const receipt = await measure("receipt", () =>
      getRequesterStayRequest(userId, requestId),
    );
    assert.equal(receipt?.status, "pending");
    const host = { homeId: home.homeId, id: home.hostIds[0]! };
    const confirm = () =>
      decideRequestedStay(host, requestId, 1, "confirm", {
        scheduler: noopJobScheduler,
      });
    const booked = await measure("confirm", confirm);
    assert(booked.status === "confirmed" && booked.visitId && !booked.replayed);
    assert.deepEqual(await measure("replay", confirm), {
      ...booked,
      replayed: true,
    });
    const visits =
      await admin`select id from public.visits where home_id=${home.homeId}`;
    assert.deepEqual([...visits], [{ id: booked.visitId }]);
    const jobs =
      await admin`select visit_id, kind, status, due_at from public.scheduled_jobs where home_id=${home.homeId}`;
    assert.deepEqual(
      [...jobs],
      [
        {
          visit_id: booked.visitId,
          kind: "reconfirm_chase",
          status: "scheduled",
          due_at: new Date("2027-02-26T08:00:00Z"),
        },
      ],
    );
  } finally {
    await home.cleanup();
    await admin`delete from auth.users where id=${userId} and email=${email}`;
  }
}

// Both conditions use the same local relay. Each response chunk has its own
// timer so overlapping chunks do not each add another database round trip.
export async function measureConfirmation() {
  const original = process.env.DATABASE_URL;
  const web = new URL(localWebDatabaseUrl());
  assert(
    process.env.MEASURE_LOCAL === "1" &&
      original &&
      web.host === "127.0.0.1:56622",
  );
  const admin = localAdmin();
  let delay = 0;
  await using relay = createServer({ noDelay: true }, (driver) => {
    const db = createConnection({
      host: "127.0.0.1",
      port: 56622,
      noDelay: true,
    });
    driver.pipe(db);
    db.on("data", (chunk) => {
      if (delay) setTimeout(() => driver.write(chunk), delay);
      else driver.write(chunk);
    });
    driver.on("error", () => db.destroy()).on("close", () => db.destroy());
    db.on("error", () => driver.destroy()).on("close", () => driver.destroy());
  });
  try {
    relay.listen(3180, "127.0.0.1");
    await once(relay, "listening");
    await closeDatabase();
    web.port = "3180";
    process.env.DATABASE_URL = web.toString();
    const [role] = await getDatabaseConnection().sql`select current_user`;
    assert.equal(role!.current_user, "layalga_web_runtime");
    const baseline = process.argv.includes("--baseline");
    for (delay of [0, 20]) {
      const samples: Samples = {};
      await trial(admin, {});
      for (let i = 0; i < 5; i++) await trial(admin, samples);
      for (const [operation, runs] of Object.entries(samples)) {
        const median = runs.map((run) => run.ms).sort((a, b) => a - b)[2];
        console.log(JSON.stringify({ delay, operation, median, runs }));
      }
      for (const run of samples.confirm!) {
        assert.equal(run.transactions, baseline ? 2 : 1);
        assert.equal(run.inserts, baseline ? 2 : 1);
        assert(baseline ? run.calls === 54 : run.calls <= 48);
      }
      assert(samples.replay!.every((run) => run.calls <= 5));
    }
  } finally {
    await closeDatabase();
    process.env.DATABASE_URL = original;
    await admin.end();
  }
}
