import { afterEach, beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireHost: vi.fn(),
  issueCalendarFeed: vi.fn(),
  revokeCalendarFeed: vi.fn(),
  revalidatePath: vi.fn(),
  reportActionError: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: mocks.revalidatePath }));
vi.mock("@/lib/auth/current-host", () => ({ requireHost: mocks.requireHost }));
vi.mock("@/lib/server/action-errors", () => ({
  reportActionError: mocks.reportActionError,
}));
vi.mock("@/lib/server/env", () => ({
  parseServerEnvironment: () => ({ appUrl: "https://fixture.test/" }),
}));
vi.mock("@/core/calendar/calendar-feed", () => mocks);
vi.mock("@/core/db/client", () => ({
  getDatabaseConnection: () => ({ db: "db" }),
}));

import {
  issueCalendarFeedAction,
  revokeCalendarFeedAction,
} from "./calendar-actions";

const owner = { id: crypto.randomUUID(), homeId: crypto.randomUUID() };
const feedId = crypto.randomUUID();
const idle = { status: "idle" } as const;
function request() {
  const form = new FormData();
  form.set("locale", "es");
  form.set("label", "   Kitchen   ");
  form.set("attempt", "ab".repeat(32));
  return form;
}

afterEach(() => {
  vi.unstubAllEnvs();
});
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubEnv(
    "CALENDAR_FEED_SECRET",
    "calendar-feed-tests-have-no-live-secrets",
  );
  mocks.requireHost.mockResolvedValue(owner);
  mocks.issueCalendarFeed.mockResolvedValue({ id: feedId, token: "fixture" });
  mocks.revokeCalendarFeed.mockResolvedValue(true);
});

it("checks a matching attempt only and never trusts a previous successful action result", async () => {
  const form = request();
  form.set("checkResult", "1");
  const result = await issueCalendarFeedAction(
    owner,
    { status: "success", feedId, subscriptionUrl: "old" },
    form,
  );
  expect(result).toEqual({
    status: "success",
    feedId,
    subscriptionUrl: "https://fixture.test/calendar/fixture",
  });
  expect(mocks.issueCalendarFeed).toHaveBeenCalledWith("db", {
    homeId: owner.homeId,
    hostId: owner.id,
    label: "Kitchen",
    locale: "es",
    mode: "check",
    attempt: form.get("attempt"),
    secret: process.env.CALENDAR_FEED_SECRET,
  });
  expect(mocks.revalidatePath).toHaveBeenCalledWith("/es/rooms");
});

it("keeps a native one-shot issue bound to the reviewed host", async () => {
  const form = request();
  form.delete("attempt");
  expect((await issueCalendarFeedAction(owner, idle, form)).status).toBe(
    "success",
  );
  expect(mocks.issueCalendarFeed).toHaveBeenCalledWith(
    "db",
    expect.objectContaining({ mode: "submit", hostId: owner.id }),
  );
});

it("rejects older unbound form signatures without touching either feed", async () => {
  const form = request();
  form.delete("attempt");
  form.set("feedId", feedId);
  expect(
    await Reflect.apply(issueCalendarFeedAction, null, [idle, form]),
  ).toEqual({ status: "error" });
  expect(await Reflect.apply(revokeCalendarFeedAction, null, [form])).toBe(
    "error",
  );
  expect(mocks.issueCalendarFeed).not.toHaveBeenCalled();
  expect(mocks.revokeCalendarFeed).not.toHaveBeenCalled();
});

it.each(["host", "home"])(
  "refuses issue, check and revoke after a changed %s",
  async (kind) => {
    mocks.requireHost.mockResolvedValue({
      ...owner,
      [kind === "host" ? "id" : "homeId"]: crypto.randomUUID(),
    });
    const form = request();
    expect((await issueCalendarFeedAction(owner, idle, form)).status).toBe(
      "changed",
    );
    form.set("checkResult", "1");
    expect((await issueCalendarFeedAction(owner, idle, form)).status).toBe(
      "changed",
    );
    form.delete("attempt");
    form.delete("label");
    form.delete("checkResult");
    form.set("feedId", feedId);
    expect(await revokeCalendarFeedAction(owner, "idle", form)).toBe("error");
    expect(mocks.issueCalendarFeed).not.toHaveBeenCalled();
    expect(mocks.revokeCalendarFeed).not.toHaveBeenCalled();
  },
);

it("rejects malformed, duplicate or unbound fields without issuing", async () => {
  for (const [key, value] of [
    ["attempt", "A".repeat(64)],
    ["locale", "de"],
    ["label", " "],
    ["checkResult", "yes"],
  ]) {
    const form = request();
    form.set(key, value);
    expect((await issueCalendarFeedAction(owner, idle, form)).status).not.toBe(
      "success",
    );
  }
  const form = request();
  form.append("attempt", "ac".repeat(32));
  await issueCalendarFeedAction(owner, idle, form);
  form.delete("attempt");
  form.set("checkResult", "1");
  await issueCalendarFeedAction(owner, idle, form);
  expect(mocks.issueCalendarFeed).not.toHaveBeenCalled();
});

it("reports an interrupted issuance and keeps a missed check unconfirmed", async () => {
  const form = request();
  mocks.issueCalendarFeed
    .mockRejectedValueOnce(new Error("db"))
    .mockResolvedValueOnce(null);
  expect(await issueCalendarFeedAction(owner, idle, form)).toEqual({
    status: "unconfirmed",
  });
  expect(mocks.reportActionError).toHaveBeenCalledWith(
    "calendar_feed_issue_failed",
    expect.any(Error),
  );
  form.set("checkResult", "1");
  expect(await issueCalendarFeedAction(owner, idle, form)).toEqual({
    status: "unconfirmed",
  });
});

it.each(["label", "attempt", "checkResult"])(
  "refuses a revoke mixed with %s",
  async (key) => {
    const form = new FormData();
    form.set("locale", "es");
    form.set("feedId", feedId);
    form.set(key, key === "attempt" ? "ab".repeat(32) : "1");
    expect(await revokeCalendarFeedAction(owner, "idle", form)).toBe("error");
    expect(mocks.revokeCalendarFeed).not.toHaveBeenCalled();
  },
);
it("refuses an issue carrying a revocation ID", async () => {
  const form = request();
  form.set("feedId", feedId);
  expect(await issueCalendarFeedAction(owner, idle, form)).toEqual({
    status: "error",
  });
  expect(mocks.issueCalendarFeed).not.toHaveBeenCalled();
});
it("revokes by full id and reports a failure when the change is unconfirmed", async () => {
  const form = new FormData();
  form.set("locale", "es");
  form.set("feedId", feedId);
  mocks.revokeCalendarFeed
    .mockRejectedValueOnce(new Error("db"))
    .mockResolvedValueOnce(false);
  expect(await revokeCalendarFeedAction(owner, "idle", form)).toBe("error");
  expect(mocks.reportActionError).toHaveBeenCalledWith(
    "calendar_feed_revoke_failed",
    expect.any(Error),
  );
  expect(await revokeCalendarFeedAction(owner, "idle", form)).toBe("error");
  expect(await revokeCalendarFeedAction(owner, "idle", form)).toBe("revoked");
  expect(mocks.revokeCalendarFeed).toHaveBeenCalledWith("db", {
    homeId: owner.homeId,
    hostId: owner.id,
    feedId,
  });
});
