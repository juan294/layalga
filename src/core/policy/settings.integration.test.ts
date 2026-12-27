import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { afterAll, afterEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { FakeClock } from "../clock";
import { confirmVisit, createTemporaryHold, BookingPolicyError } from "../booking/holds";
import { recordHostDecision } from "../decisions/host-decision";
import { dispatchHostEmailPings } from "../notifications/email-outbox";
import { setHostEmailPings } from "../notifications/host-email-settings";
import { localAdmin } from "@/test-support/local-supabase";
import {
  HouseholdPolicyNotFoundError,
  PolicyVersionConflictError,
  loadHouseholdPolicy,
  updateHouseholdPolicy,
} from "./settings";

const db = postgres(process.env.DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:54622/postgres", { prepare: false, max: 5 });
afterAll(() => db.end({ timeout: 5 }));

async function fixture() {
  const homeId = randomUUID(), hostId = randomUUID();
  await db`insert into public.homes (id, name, timezone) values (${homeId}, ${homeId}, 'Europe/Madrid')`;
  await db`insert into public.hosts (id, home_id, display_name, locale) values (${hostId}, ${homeId}, 'Host', 'en')`;
  return { homeId, hostId };
}

const initial = { petsTogetherAllowed: false, maxFamiliesWithChildren: 1, version: 1 };

describe("host household policy", () => {
  it("authorizes the host's home, versions actual changes and audits before/after", async () => {
    const f = await fixture();
    try {
      expect(await loadHouseholdPolicy(db, f.homeId, f.hostId)).toEqual(initial);
      await expect(loadHouseholdPolicy(db, f.homeId, randomUUID())).rejects.toBeInstanceOf(HouseholdPolicyNotFoundError);
      await expect(updateHouseholdPolicy(db, { ...f, hostId: randomUUID(), expectedVersion: 1, petsTogetherAllowed: true, maxFamiliesWithChildren: 2 })).rejects.toBeInstanceOf(HouseholdPolicyNotFoundError);
      expect(await updateHouseholdPolicy(db, { ...f, expectedVersion: 1, petsTogetherAllowed: false, maxFamiliesWithChildren: 1 })).toEqual(initial);
      expect(await updateHouseholdPolicy(db, { ...f, expectedVersion: 1, petsTogetherAllowed: true, maxFamiliesWithChildren: 2 })).toEqual({ petsTogetherAllowed: true, maxFamiliesWithChildren: 2, version: 2 });
      await expect(updateHouseholdPolicy(db, { ...f, expectedVersion: 1, petsTogetherAllowed: false, maxFamiliesWithChildren: 1 })).rejects.toBeInstanceOf(PolicyVersionConflictError);
      const rows = await db<{ payload: unknown }[]>`select payload from public.audit_events where home_id = ${f.homeId} and kind = 'household_policy_updated'`;
      expect(rows).toHaveLength(1);
      expect(rows[0]?.payload).toEqual({ hostId: f.hostId, before: initial, after: { petsTogetherAllowed: true, maxFamiliesWithChildren: 2, version: 2 } });
    } finally { await db`delete from public.homes where id = ${f.homeId}`; }
  });

  it("allows exactly one concurrent change from the same policy version", async () => {
    const f = await fixture();
    try {
      const results = await Promise.allSettled([
        updateHouseholdPolicy(db, { ...f, expectedVersion: 1, petsTogetherAllowed: true, maxFamiliesWithChildren: 1 }),
        updateHouseholdPolicy(db, { ...f, expectedVersion: 1, petsTogetherAllowed: false, maxFamiliesWithChildren: 2 }),
      ]);
      expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
      const rejected = results.find((r) => r.status === "rejected");
      expect(rejected?.status === "rejected" && rejected.reason).toBeInstanceOf(PolicyVersionConflictError);
      expect((await loadHouseholdPolicy(db, f.homeId, f.hostId)).version).toBe(2);
    } finally { await db`delete from public.homes where id = ${f.homeId}`; }
  });

  it("waits for the same home advisory lock used by booking", async () => {
    const f = await fixture();
    const applicationName = `policy-lock-${randomUUID()}`;
    const contender = postgres(process.env.DATABASE_URL ?? "postgresql://postgres:postgres@127.0.0.1:54622/postgres", {
      prepare: false,
      max: 1,
      connection: { application_name: applicationName },
    });
    let release!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let locked!: () => void;
    const acquired = new Promise<void>((resolve) => { locked = resolve; });
    const blocker = db.begin(async (tx) => {
      await tx`select pg_advisory_xact_lock(hashtextextended(${f.homeId}::text, 0))`;
      locked();
      await gate;
    });
    await acquired;
    const change = updateHouseholdPolicy(contender, {
      ...f, expectedVersion: 1, petsTogetherAllowed: true, maxFamiliesWithChildren: 1,
    });
    try {
      let waiting = false;
      const deadline = Date.now() + 2_000;
      while (!waiting && Date.now() < deadline) {
        const [row] = await db<{ waiting: boolean }[]>`
          select exists (
            select 1 from pg_stat_activity activity
            join pg_locks lock on lock.pid = activity.pid
            where activity.application_name = ${applicationName}
              and lock.locktype = 'advisory' and not lock.granted
          ) as waiting
        `;
        waiting = row?.waiting ?? false;
      }
      expect(waiting).toBe(true);
    } finally {
      release();
      await blocker;
      await change;
      await contender.end({ timeout: 5 });
      await db`delete from public.homes where id = ${f.homeId}`;
    }
  });

  it.each(["pets", "children"] as const)("rechecks %s policy before confirming an already approved hold", async (reason) => {
    const f = await fixture();
    const clock = new FakeClock(new Date("2026-09-01T10:00:00Z"));
    try {
      await updateHouseholdPolicy(db, { ...f, expectedVersion: 1, petsTogetherAllowed: true, maxFamiliesWithChildren: 2 });
      for (const name of ["One", "Two"]) {
        await db`insert into public.rooms (home_id, name, beds, guest_label, floor_label, sleeping_arrangement, maximum_capacity, inventory_state) values (${f.homeId}, ${name}, 4, ${name}, 'Ground', 'Beds', 4, 'available')`;
      }
      const visits: string[] = [];
      for (const name of ["First", "Second"]) {
        const partyId = randomUUID(), invitationId = randomUUID();
        await db`insert into public.parties (id, home_id, family_name, locale) values (${partyId}, ${f.homeId}, ${name}, 'en')`;
        await db`insert into public.invitations (id, home_id, host_id, party_id, raw_message) values (${invitationId}, ${f.homeId}, ${f.hostId}, ${partyId}, 'Visit')`;
        const visit = await createTemporaryHold(db, clock, { invitationId, stay: ["2026-10-02", "2026-10-04"], adults: 2, children: 1, pets: 1, approvedBy: f.hostId });
        visits.push(visit.visitId);
        if (name === "First") await confirmVisit(db, clock, visit.visitId, f.hostId);
      }
      await updateHouseholdPolicy(db, { ...f, expectedVersion: 2, petsTogetherAllowed: reason !== "pets", maxFamiliesWithChildren: reason === "children" ? 1 : 2 });
      await expect(confirmVisit(db, clock, visits[1]!, f.hostId)).rejects.toMatchObject({
        name: BookingPolicyError.name,
        verdict: { decision: "deny", reason },
      });
      const rows = await db<{ id: string; status: string }[]>`select id, status from public.visits where home_id = ${f.homeId}`;
      expect(rows.find((v) => v.id === visits[0])?.status).toBe("confirmed");
      expect(rows.find((v) => v.id === visits[1])?.status).toBe("hold");
    } finally { await db`delete from public.homes where id = ${f.homeId}`; }
  });

  it("grants policy writes only to web runtime and preserves runtime reads", async () => {
    const roles = ["layalga_web_runtime", "layalga_agent_runtime", "anon", "authenticated", "service_role"];
    const columns = ["pets_together_allowed", "max_families_with_children", "policy_version"];
    const privileges = await db<{
      role_name: string;
      column_name: string;
      can_update: boolean;
      can_read: boolean;
    }[]>`
      select role_name, column_name,
        has_column_privilege(role_name, 'public.homes', column_name, 'UPDATE') as can_update,
        has_column_privilege(role_name, 'public.homes', column_name, 'SELECT') as can_read
      from unnest(${roles}::text[]) role_name
      cross join unnest(${columns}::text[]) column_name
    `;
    expect(privileges).toHaveLength(roles.length * columns.length);
    for (const privilege of privileges) {
      expect(privilege.can_update, `${privilege.role_name}.${privilege.column_name}`).toBe(privilege.role_name === "layalga_web_runtime");
      if (privilege.role_name !== "service_role") {
        expect(privilege.can_read, `${privilege.role_name}.${privilege.column_name}`).toBe(
          privilege.role_name === "layalga_web_runtime" || privilege.role_name === "layalga_agent_runtime",
        );
      }
    }
    // PUBLIC is an ACL pseudo-role rather than a pg_roles entry. Inspect both
    // table and column grants; a table grant would override column revocation.
    const [publicPrivileges] = await db<{ can_update: boolean; can_read: boolean }[]>`
      with grants as (
        select acl.grantee, acl.privilege_type
        from pg_class table_acl
        cross join lateral aclexplode(coalesce(table_acl.relacl, acldefault('r', table_acl.relowner))) acl
        where table_acl.oid = 'public.homes'::regclass
        union all
        select acl.grantee, acl.privilege_type
        from pg_attribute column_acl
        cross join lateral aclexplode(coalesce(column_acl.attacl, '{}'::aclitem[])) acl
        where column_acl.attrelid = 'public.homes'::regclass
          and column_acl.attname = any(${columns}::text[])
      )
      select exists(select 1 from grants where grantee = 0 and privilege_type = 'UPDATE') as can_update,
        exists(select 1 from grants where grantee = 0 and privilege_type = 'SELECT') as can_read
    `;
    expect(publicPrivileges).toEqual({ can_update: false, can_read: false });
  });
});

describe("host email preferences and authorization", () => {
  // A single session per web actor lets us observe the exact PostgreSQL
  // wait chain. The fixture connection controls the decision and reads commits.
  const dispatcher = localAdmin("layalga_web_runtime");
  const preferences = localAdmin("layalga_web_runtime");
  const clock = new FakeClock(new Date("2036-09-10T09:00:00Z"));
  const subject = "A decision is waiting for you at L’Ayalga";
  const poll = { interval: 20, timeout: 3000 };

  afterEach(() => vi.unstubAllEnvs());
  afterAll(async () => {
    await dispatcher.end({ timeout: 5 });
    await preferences.end({ timeout: 5 });
  });

  async function emailFixture(existing: boolean) {
    const { hostId, homeId } = await fixture();
    onTestFinished(async () => {
      await db`delete from public.homes where id = ${homeId}`;
    });
    const host = { id: hostId, homeId };
    const mail = `${hostId}@example.test`;
    const run = randomUUID(), decision = randomUUID();
    await db`insert into public.host_identity_claims (normalized_email, host_id, home_id)
      values (${mail}, ${hostId}, ${homeId})`;
    await db`insert into public.runs (id, home_id, session_id, task, status)
      values (${run}, ${homeId}, ${run}, 'guest_submit', 'interrupted')`;
    await db`insert into public.pending_decisions (
      id, home_id, run_id, agent_session_id, interrupt_id, interrupt_name, reason, created_at
    ) values (
      ${decision}, ${homeId}, ${run}, ${run}, 'one', 'host_approval', '{}', ${clock.now().toISOString()}
    )`;
    if (existing) await preferences.begin((tx) => setHostEmailPings(tx, host, true));
    const readSetting = () => db`
      select email_pings from public.host_notification_settings
      where host_id = ${hostId} and home_id = ${homeId}
    `;
    expect(await readSetting()).toEqual(existing ? [{ email_pings: true }] : []);
    const ping = () => db`
      select status, attempts, subject, error_name, message_id, next_action_at
      from public.host_email_pings where home_id = ${homeId} and host_id = ${hostId}
        and kind = 'pending_decision' and source_id = ${decision}
    `;
    const [sender] = await dispatcher`select pg_backend_pid() as pid, current_user as role`;
    const [writer] = await preferences`select pg_backend_pid() as pid, current_user as role`;
    expect(sender!.role).toBe("layalga_web_runtime");
    expect(writer!.role).toBe("layalga_web_runtime");
    vi.stubEnv("EMAIL", "ses");
    vi.stubEnv("SES_REGION", "us-east-1");
    vi.stubEnv("SES_FROM_ADDRESS", "notify@example.test");
    vi.stubEnv("APP_URL", "https://example.test");
    return { host, decision, mail, ping, readSetting, sender: sender!.pid, writer: writer!.pid };
  }

  async function expectBlocked(pid: number, blocker: number) {
    await expect.poll(async () => {
      const [row] = await db`select ${blocker}::int = any(pg_blocking_pids(${pid})) as blocked`;
      return row!.blocked;
    }, poll).toBe(true);
  }

  it("rejects a host from a different home without overwriting their existing preference", async () => {
    const f = await emailFixture(true);
    const other = await emailFixture(false);
    await expect(preferences.begin((tx) =>
      setHostEmailPings(tx, { id: f.host.id, homeId: other.host.homeId }, false),
    )).rejects.toThrow("Host does not belong to this home");
    expect(await f.readSetting()).toEqual([{ email_pings: true }]);
    expect(await other.readSetting()).toEqual([]);
  });

  it("allows a concurrent host answer to close the decision before authorization", async () => {
    const f = await emailFixture(false);
    const send = vi.fn(async () => ({ messageId: "unexpected" }));
    let delivery: ReturnType<typeof dispatchHostEmailPings> | undefined;
    let answer: ReturnType<typeof recordHostDecision> | undefined;
    try {
      await db.begin(async (tx) => {
        // Queue the real answer first, then authorization. On release the
        // answer must be able to check its decided_by_host_id foreign key.
        const [source] = await tx`
          select pg_backend_pid() as pid from public.pending_decisions
          where id = ${f.decision} for update
        `;
        answer = recordHostDecision(preferences, {
          decisionId: f.decision, hostId: f.host.id, homeId: f.host.homeId, approved: false,
        });
        await expectBlocked(f.writer, source!.pid);
        delivery = dispatchHostEmailPings(dispatcher, clock, send);
        await expectBlocked(f.sender, f.writer);
      });
      const [locks] = await db`
        select ${f.sender}::int = any(pg_blocking_pids(${f.writer}))
          and ${f.writer}::int = any(pg_blocking_pids(${f.sender})) as cycle
      `;
      expect(locks!.cycle).toBe(false);
      const [saved, outcome] = await Promise.all([answer, delivery]);
      expect(saved).toMatchObject({ interruptId: "one" });
      expect(send).not.toHaveBeenCalled();
      expect(await f.ping()).toMatchObject([{
        status: "exhausted", attempts: 1, error_name: "ObsoleteNotification",
      }]);
      expect(outcome).toEqual({ sent: 0, skipped: 1 });
    } finally {
      await Promise.allSettled([answer, delivery]);
    }
  });

  it.each([false, true])(
    "observes an opt-out committed after reservation (existing setting %s)",
    async (existing) => {
      const f = await emailFixture(existing);
      const send = vi.fn(async () => ({ messageId: "unexpected" }));
      let delivery: ReturnType<typeof dispatchHostEmailPings> | undefined;
      try {
        await preferences.begin(async (tx) => {
          // Selection still sees the previous committed preference. The
          // reservation can commit, but authorization must wait for this write.
          await setHostEmailPings(tx, f.host, false);
          delivery = dispatchHostEmailPings(dispatcher, clock, send);
          await expectBlocked(f.sender, f.writer);
          expect(await f.ping()).toMatchObject([{ status: "reserved", attempts: 1, subject }]);
        });
        expect(await delivery).toEqual({ sent: 0, skipped: 1 });
        expect(send).not.toHaveBeenCalled();
        expect(await f.readSetting()).toEqual([{ email_pings: false }]);
        expect(await f.ping()).toEqual([{
          status: "exhausted", attempts: 1, subject, error_name: "ObsoleteNotification",
          message_id: null, next_action_at: null,
        }]);
      } finally {
        await delivery;
      }
    },
  );

  it.each([false, true])(
    "waits for authorization but never the sender (existing setting %s)",
    async (existing) => {
      const f = await emailFixture(existing);
      const release = Promise.withResolvers<void>();
      const send = vi.fn(async () => {
        await release.promise;
        return { messageId: "accepted" };
      });
      let delivery: ReturnType<typeof dispatchHostEmailPings> | undefined;
      let optOut: Promise<void> | undefined;
      try {
        await db.begin(async (tx) => {
          const [source] = await tx`
            select pg_backend_pid() as pid from public.pending_decisions
            where id = ${f.decision} for update
          `;
          delivery = dispatchHostEmailPings(dispatcher, clock, send);
          await expectBlocked(f.sender, source!.pid);
          expect(await f.ping()).toMatchObject([{ status: "reserved", attempts: 1, subject }]);
          optOut = preferences.begin((writer) => setHostEmailPings(writer, f.host, false));
          await expectBlocked(f.writer, f.sender);
          expect(send).not.toHaveBeenCalled();
        });
        await expect.poll(() => send.mock.calls.length, poll).toBe(1);
        await expect.poll(f.readSetting, poll).toEqual([{ email_pings: false }]);
        await optOut;
        expect(await db`select locktype from pg_locks where pid = ${f.sender} and granted`).toEqual([]);
        expect(await f.ping()).toMatchObject([{ status: "dispatching", attempts: 1, subject }]);
        expect(send).toHaveBeenCalledWith(expect.objectContaining({
          toAddress: f.mail, subject,
          text: "A family is requesting approval for a request for dates pending. Review and decide: https://example.test/en#pending-decisions",
        }));
        release.resolve();
        expect(await delivery).toEqual({ sent: 1, skipped: 0 });
        expect(await f.ping()).toEqual([{
          status: "sent", attempts: 1, subject, error_name: null,
          message_id: "accepted", next_action_at: null,
        }]);
      } finally {
        release.resolve();
        await Promise.allSettled([delivery, optOut]);
      }
    },
  );
});
