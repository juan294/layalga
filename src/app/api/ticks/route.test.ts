import { afterEach, describe, expect, it, vi } from "vitest";

import type { AgentEnqueuer } from "@/core/reconfirmation/jobs";

import { isTickRequestAuthorized } from "./authorization";
import { GET } from "./route";

const mocks = vi.hoisted(() => ({
  dispatch: vi.fn(),
  enqueue: vi.fn(),
  executeQueued: vi.fn(),
  drain: vi.fn(),
  hostMail: vi.fn(),
  guestMail: vi.fn(),
}));
vi.mock("@/agent/client", () => ({ getAgentClient: () => mocks }));
vi.mock("@/agent/queue", () => ({ drainAgentQueue: mocks.drain }));
vi.mock("@/core/db/client", () => ({ getDatabaseConnection: () => ({ db: {} }) }));
vi.mock("@/core/reconfirmation/jobs", () => ({ dispatchDueJobs: mocks.dispatch }));
vi.mock("@/core/notifications/email-outbox", () => ({
  dispatchHostEmailPingsSafely: mocks.hostMail,
}));
vi.mock("@/core/notifications/guest-outbox", () => ({
  dispatchGuestEmailPingsSafely: mocks.guestMail,
}));

describe("tick route authorization", () => {
  const tickSecret = "t".repeat(32);
  const cronSecret = "c".repeat(32);

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.clearAllMocks();
  });

  it("only passes the completed sweep to persistence on the authorized path", async () => {
    vi.stubEnv("TICK_SECRET", tickSecret);
    const url = "https://example.test/api/ticks?reconciledHomeId=untrusted";
    expect((await GET(new Request(url))).status).toBe(401);
    expect(mocks.dispatch).not.toHaveBeenCalled();
    const task = { task: "tick" as const, homeId: "home", jobId: "job" };
    const preparation = { reconciledHomeId: null };
    const jobs = [{ jobId: task.jobId, status: "queued", runId: "run" }];
    mocks.dispatch.mockImplementationOnce(async (_, __, agent: AgentEnqueuer) => {
      await agent.enqueue(task, preparation);
      return jobs;
    });
    const queue = { claimedRunIds: ["run"], dispatched: 1 };
    mocks.drain.mockImplementationOnce(async (_, __, execute) => {
      await execute("run", task);
      return queue;
    });
    mocks.guestMail.mockResolvedValueOnce({ sent: 0 });
    const response = await GET(
      new Request(url, { headers: { "x-layalga-internal": tickSecret } }),
    );
    expect(mocks.enqueue).toHaveBeenCalledWith(task, {
      opportunistic: false,
      preparation,
    });
    expect(mocks.drain.mock.calls[0]?.[3]).toEqual({ concurrency: 2 });
    expect(mocks.executeQueued).toHaveBeenCalledWith("run", task);
    expect(mocks.hostMail).toHaveBeenCalledOnce();
    await expect(response.json()).resolves.toEqual({
      jobs,
      count: 1,
      queue,
      guestEmail: { sent: 0 },
    });
  });

  it("fails closed when no secrets are configured", () => {
    const request = new Request("https://example.test/api/ticks");

    expect(isTickRequestAuthorized(request, {})).toBe(false);
  });

  it("accepts the internal tick secret header", () => {
    const request = new Request("https://example.test/api/ticks", {
      headers: { "x-layalga-internal": tickSecret },
    });

    expect(isTickRequestAuthorized(request, { TICK_SECRET: tickSecret })).toBe(
      true,
    );
  });

  it("accepts Vercel Cron bearer authorization", () => {
    const request = new Request("https://example.test/api/ticks", {
      headers: { authorization: `Bearer ${cronSecret}` },
    });

    expect(isTickRequestAuthorized(request, { CRON_SECRET: cronSecret })).toBe(
      true,
    );
  });

  it("rejects configured secrets shorter than 32 bytes", () => {
    const request = new Request("https://example.test/api/ticks", {
      headers: { "x-layalga-internal": "short-secret" },
    });

    expect(
      isTickRequestAuthorized(request, { TICK_SECRET: "short-secret" }),
    ).toBe(false);
  });

  it("does not trust the Vercel Cron user agent without its secret", () => {
    const request = new Request("https://example.test/api/ticks", {
      headers: { "user-agent": "vercel-cron/1.0" },
    });

    expect(isTickRequestAuthorized(request, { CRON_SECRET: cronSecret })).toBe(
      false,
    );
  });
});
