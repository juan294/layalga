import { beforeEach, describe, expect, it, vi } from "vitest";
import { RequestLimitError } from "@/core/decisions/resume";

const mocks = vi.hoisted(() => ({
  sql: Object.assign(vi.fn(), { begin: vi.fn() }),
  tx: vi.fn(),
  enqueue: vi.fn(),
  revalidatePath: vi.fn(),
  reportActionError: vi.fn(),
  requireHost: vi.fn(),
  forgetPartyMemory: vi.fn(),
  parseServerEnvironment: vi.fn(),
  database: {},
}));

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/agent/client", () => ({
  getAgentClient: () => ({ enqueue: mocks.enqueue }),
}));
vi.mock("@/core/db/client", () => ({
  getDatabaseConnection: () => ({ db: mocks.database }),
  sqlClient: () => mocks.sql,
}));
vi.mock("@/core/memory/forget", () => ({
  forgetPartyMemory: mocks.forgetPartyMemory,
}));
vi.mock("@/lib/auth/current-host", () => ({ requireHost: mocks.requireHost }));
vi.mock("@/lib/server/env", () => ({
  parseServerEnvironment: mocks.parseServerEnvironment,
}));
vi.mock("@/lib/server/action-errors", () => ({
  reportActionError: mocks.reportActionError,
  reportedActionError: (code: string) => new Error(code),
}));

import {
  captureInvitationAction,
  decideAction,
  forgetPartyMemoryAction,
  updateEmailPingsAction,
} from "./actions";

const host = {
  id: "00000000-0000-4000-8000-000000000201",
  homeId: "00000000-0000-4000-8000-000000000001",
};
const otherHostId = "00000000-0000-4000-8000-000000000202";

function pingsForm(emailPings: boolean) {
  const form = new FormData();
  form.set("locale", "en");
  form.set("emailPings", String(emailPings));
  return form;
}

describe("decideAction", () => {
  function answer() {
    const form = new FormData();
    form.set("locale", "es");
    form.set("decisionId", crypto.randomUUID());
    form.set("decision", "approve");
    form.set("note", " Original note ");
    return form;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireHost.mockResolvedValue({ ...host, locale: "en" });
    mocks.sql.mockResolvedValue([
      { agent_session_id: "session", interrupt_id: "interrupt" },
    ]);
  });

  it.each([[], ["yes"], ["approve", "decline"]])(
    "rejects a missing, invalid or ambiguous decision before any write",
    async (...values: string[]) => {
      const form = new FormData();
      form.set("decisionId", crypto.randomUUID());
      for (const value of values) form.append("decision", value);
      expect(await decideAction("idle", form)).toBe("invalid");
      expect(mocks.sql).not.toHaveBeenCalled();
      expect(mocks.enqueue).not.toHaveBeenCalled();
    },
  );

  it.each(["rate", "active"] as const)(
    "reads back a saved answer on the %s limit",
    async (reason) => {
      mocks.enqueue.mockRejectedValueOnce(new RequestLimitError(reason));
      expect(await decideAction("idle", answer())).toBe(reason);
      expect(mocks.revalidatePath).toHaveBeenCalledWith("/es");
      expect(mocks.enqueue).toHaveBeenCalledWith({
        task: "resume",
        locale: "en",
        homeId: host.homeId,
        sessionId: "session",
        responses: [
          {
            interruptId: "interrupt",
            response: {
              approved: true,
              note: "Original note",
              hostId: host.id,
            },
          },
        ],
      });
    },
  );

  it("uses the current card after a stale answer without enqueuing", async () => {
    mocks.sql.mockResolvedValue([]);
    expect(await decideAction("idle", answer())).toBe("idle");
    expect(mocks.enqueue).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/es");
  });

  it("keeps an uncertain result separate from an admission limit", async () => {
    mocks.enqueue.mockRejectedValueOnce(
      new Error("Agent request limit reached; try again later"),
    );
    expect(await decideAction("idle", answer())).toBe("check");
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/es");
  });

  it("lets a successful redirect reach the run page", async () => {
    const runId = crypto.randomUUID();
    mocks.enqueue.mockResolvedValueOnce({ runId });
    const form = answer();
    form.set("decision", "decline");
    await expect(decideAction("idle", form)).rejects.toMatchObject({
      digest: expect.stringContaining(
        `/es/runs/${runId}/status?returnTo=%2Fes`,
      ),
    });
    expect(
      mocks.enqueue.mock.calls[0]?.[0].responses[0].response.approved,
    ).toBe(false);
    expect(mocks.reportActionError).not.toHaveBeenCalled();
  });
});

describe("updateEmailPingsAction", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireHost.mockResolvedValue(host);
    mocks.sql.begin.mockImplementation((run) => run(mocks.tx));
    mocks.tx.mockResolvedValue([{ id: host.id }]);
  });

  it.each([true, false])(
    "locks the household and authenticated host before setting email pings to %s",
    async (enabled) => {
      const form = pingsForm(enabled);
      form.set("hostId", otherHostId);
      form.set("homeId", crypto.randomUUID());
      expect(await updateEmailPingsAction("idle", form)).toBe("saved");
      expect(mocks.requireHost).toHaveBeenCalledWith("en");
      expect(mocks.sql.begin).toHaveBeenCalledOnce();
      expect(mocks.sql).not.toHaveBeenCalled();
      const statements = mocks.tx.mock.calls.map(([sql, ...args]) => [
        sql.join("?"),
        ...args,
      ]);
      expect(statements).toEqual([
        [expect.stringContaining("pg_advisory_xact_lock"), host.homeId],
        [
          expect.stringMatching(/from public\.hosts\s+.*for no key update/is),
          host.id,
          host.homeId,
        ],
        [
          expect.stringContaining("host_notification_settings"),
          host.id,
          host.homeId,
          enabled,
        ],
      ]);
      expect(mocks.revalidatePath).toHaveBeenCalledWith("/en/settings");
    },
  );

  it("refuses a stale host without writing any setting", async () => {
    mocks.tx.mockResolvedValue([]);
    expect(await updateEmailPingsAction("idle", pingsForm(false))).toBe("check");
    expect(mocks.tx).toHaveBeenCalledTimes(2);
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("reports database failures and directs the host to check the stored setting", async () => {
    mocks.sql.begin.mockRejectedValueOnce(new Error("db down"));

    await expect(updateEmailPingsAction("idle", pingsForm(true))).resolves.toBe(
      "check",
    );
    expect(mocks.reportActionError).toHaveBeenCalledWith(
      "email_settings_update_failed",
      expect.any(Error),
    );
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});

describe("forgetPartyMemoryAction", () => {
  const partyId = "44444444-4444-4444-8444-444444444444";
  const otherPartyId = "55555555-5555-4555-8555-555555555555";

  function forgetForm(id: string) {
    const form = new FormData();
    form.set("locale", "en");
    form.set("partyId", id);
    return form;
  }

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.requireHost.mockResolvedValue(host);
    mocks.parseServerEnvironment.mockReturnValue({
      memory: "agentcore",
      memoryId: "mem-test",
      awsRegion: "us-east-1",
    });
  });

  it("forgets a party of the caller's own home and revalidates the page", async () => {
    mocks.sql.mockResolvedValue([{ id: partyId }]);
    mocks.forgetPartyMemory.mockResolvedValue({
      deletedRecords: 2,
      deletedEvents: 1,
    });

    expect(await forgetPartyMemoryAction("idle", forgetForm(partyId))).toBe(
      "saved",
    );

    expect(mocks.requireHost).toHaveBeenCalledWith("en");
    const [strings, ...values] = mocks.sql.mock.calls[0] as [
      TemplateStringsArray,
      ...unknown[],
    ];
    expect(strings.join("?")).toContain("public.parties");
    expect(values).toContain(partyId);
    expect(values).toContain(host.homeId);
    expect(mocks.forgetPartyMemory).toHaveBeenCalledWith(
      mocks.database,
      host.homeId,
      partyId,
      "mem-test",
      "us-east-1",
    );
    expect(mocks.revalidatePath).toHaveBeenCalledWith("/en/guests");
  });

  it("does nothing when the party does not belong to the caller's home", async () => {
    mocks.sql.mockResolvedValue([]);

    expect(
      await forgetPartyMemoryAction("idle", forgetForm(otherPartyId)),
    ).toBe("check");

    expect(mocks.forgetPartyMemory).not.toHaveBeenCalled();
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });

  it("does nothing when MEMORY is not agentcore", async () => {
    mocks.parseServerEnvironment.mockReturnValue({ memory: "none" });

    expect(await forgetPartyMemoryAction("idle", forgetForm(partyId))).toBe(
      "check",
    );

    expect(mocks.sql).not.toHaveBeenCalled();
    expect(mocks.forgetPartyMemory).not.toHaveBeenCalled();
  });

  it("rejects a malformed partyId without querying the database", async () => {
    expect(
      await forgetPartyMemoryAction("idle", forgetForm("not-a-uuid")),
    ).toBe("check");

    expect(mocks.sql).not.toHaveBeenCalled();
    expect(mocks.forgetPartyMemory).not.toHaveBeenCalled();
  });

  it("does not mistake an authentication redirect for interrupted deletion", async () => {
    const signIn = new Error("sign in");
    mocks.requireHost.mockRejectedValueOnce(signIn);
    await expect(
      forgetPartyMemoryAction("idle", forgetForm(partyId)),
    ).rejects.toBe(signIn);
    expect(mocks.forgetPartyMemory).not.toHaveBeenCalled();
    expect(mocks.reportActionError).not.toHaveBeenCalled();
  });

  it("reports interrupted erasure and directs the host to check what remains", async () => {
    mocks.sql.mockResolvedValue([{ id: partyId }]);
    mocks.forgetPartyMemory.mockRejectedValue(new Error("aws down"));

    await expect(
      forgetPartyMemoryAction("idle", forgetForm(partyId)),
    ).resolves.toBe("check");
    expect(mocks.reportActionError).toHaveBeenCalledWith(
      "memory_forget_failed",
      expect.any(Error),
    );
    expect(mocks.revalidatePath).not.toHaveBeenCalled();
  });
});

describe("captureInvitationAction", () => {
  it("keeps a missing returning selection a field error", async () => {
    mocks.requireHost.mockResolvedValue(host);
    const form = new FormData();
    form.set("captureId", crypto.randomUUID());
    form.set("locale", "es");
    form.set("partyKind", "returning");
    form.set("rawMessage", "Invite our friends");
    expect(await captureInvitationAction({ status: "idle" }, form)).toEqual({
      status: "error",
      error: "party",
    });
  });
});
