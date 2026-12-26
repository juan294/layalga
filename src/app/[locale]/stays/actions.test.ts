import { AuthApiError } from "@supabase/supabase-js";
import { beforeEach, expect, it, vi } from "vitest";
import { guestConversationTurn } from "./conversation-actions";
import { hasStaySession, lookupHouseholds, lookupStays } from "./actions";

// Exercise the real actions and authorization rules with controlled Auth and SQL responses.
const { sql, getUser } = vi.hoisted(() => ({
  sql: Object.assign(vi.fn(), { begin: vi.fn() }),
  getUser: vi.fn(),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () =>
    (await import("@/test-support/web-session")).webSession(getUser),
}));
const verified = {
  id: "0fcc5db4-fa07-4717-8861-3a4b20659cc4",
  email: "guest@example.invalid",
  email_confirmed_at: "2030-01-01",
  identities: [{ provider: "google" }],
};
vi.mock("@/core/db/client", async (load) => ({
  ...(await load<object>()),
  getDatabaseConnection: () => ({ sql }),
}));

const valid = {
  handle: "d5e0b5a2-5155-4f81-9ab4-05ab2630582f",
  from: "2032-07-01",
  to: "2032-07-28",
  nights: 14,
  adults: 2,
  children: 0,
  pets: 0,
};
const invalid = { status: "invalid", options: [], truncated: false };

beforeEach(() => {
  getUser.mockReset().mockResolvedValue({ data: { user: verified } });
  sql.mockReset().mockResolvedValue([]);
  sql.begin.mockReset().mockImplementation((read) => read(sql));
});

it.each([
  { ...valid, nights: true },
  { ...valid, children: null },
  { ...valid, pets: [] },
  { ...valid, adults: ["2"] },
  { ...valid, children: "" },
  { ...valid, pets: " " },
  { ...valid, nights: "0x0e" },
  { ...valid, nights: "1e1" },
  { ...valid, nights: "+14" },
  { ...valid, nights: "14.0" },
  { ...valid, adults: 1.5 },
  { ...valid, children: -1 },
  { ...valid, adults: 13 },
  { ...valid, to: "2032-11-01" },
  { ...valid, from: ["2032-07-01"] },
  { ...valid, homeId: "other" },
  { ...valid, locale: "en" },
  { ...valid, pets: undefined },
  { ...valid, handle: "invalid" },
])("rejects malformed stay criteria before reading inventory", async (data) => {
  expect(await lookupStays(data)).toEqual(invalid);
  expect(sql).not.toHaveBeenCalled();
});

it.each([null, true, [valid], "booking"])(
  "rejects a non-object stay request",
  async (data) => {
    expect(await lookupStays(data)).toEqual(invalid);
    expect(sql).not.toHaveBeenCalled();
  },
);

it("accepts integers and unsigned decimal form fields", async () => {
  const missing = { status: "not_found", options: [], truncated: false };
  expect(await lookupStays(valid)).toEqual(missing);
  expect(
    await lookupStays({ ...valid, nights: "14", adults: "02", pets: "0" }),
  ).toEqual(missing);
  expect(sql).toHaveBeenCalledTimes(2);
});

it.each([null, true, ["casa"], { name: "casa" }, " "])(
  "rejects malformed listing queries before reading the database",
  async (name) => {
    expect(await lookupHouseholds(name)).toEqual({
      status: "invalid",
      listings: [],
      truncated: false,
    });
    expect(sql).not.toHaveBeenCalled();
  },
);

it("allows both failed searches to be retried without returning stale matches or provider details", async () => {
  const failure = new Error("database connection unavailable");
  sql.mockRejectedValueOnce(failure);
  expect(await lookupHouseholds("Casa")).toEqual({
    status: "unavailable",
    listings: [],
    truncated: false,
  });
  expect(await lookupHouseholds("Casa")).toEqual({
    status: "success",
    listings: [],
    truncated: false,
  });
  sql.mockRejectedValueOnce(failure);
  expect(await lookupStays(valid)).toEqual({
    status: "unavailable",
    options: [],
    truncated: false,
  });
  expect(await lookupStays(valid)).toEqual({
    status: "not_found",
    options: [],
    truncated: false,
  });
});

it.each([
  null,
  { ...verified, identities: [{ provider: "email" }] },
  { ...verified, email_confirmed_at: null },
])(
  "requires a verified Google session before discovery, availability, and conversation",
  async (user) => {
    getUser.mockResolvedValue({ data: { user } });
    expect(await lookupHouseholds("Casa")).toMatchObject({
      status: "sign_in",
      listings: [],
    });
    expect(await lookupStays(valid)).toMatchObject({
      status: "sign_in",
      options: [],
    });
    expect(
      await guestConversationTurn({
        locale: "es",
        message: "envía mi solicitud",
      }),
    ).toMatchObject({
      kind: "sign_in",
      state: {},
      message: expect.stringMatching(/Google/),
    });
    expect(sql).not.toHaveBeenCalled();
  },
);

it("returns retryable failures when the session cannot be verified", async () => {
  getUser.mockRejectedValue(new Error("auth unavailable"));
  expect(await lookupHouseholds("Casa")).toMatchObject({
    status: "unavailable",
    listings: [],
  });
  expect(await lookupStays(valid)).toMatchObject({
    status: "unavailable",
    options: [],
  });
  expect(
    await guestConversationTurn({
      locale: "en",
      message: "show me a household",
    }),
  ).toMatchObject({ kind: "unavailable", state: {} });
  expect(sql).not.toHaveBeenCalled();
});

const question = { locale: "en", message: "Did the hosts confirm?" };
const busy = {
  data: { user: null },
  error: new AuthApiError("busy", 429, "over_request_rate_limit"),
};

it("keeps the existing signed-in check for structured search", async () => {
  getUser.mockResolvedValueOnce(busy);
  expect(await hasStaySession()).toBe(false);
  expect(await hasStaySession()).toBe(true);
});

it.each([1, 2])(
  "keeps a conversation retryable on Auth 429 at check %i",
  async (check) => {
    if (check === 2)
      getUser.mockResolvedValueOnce({ data: { user: verified } });
    getUser.mockResolvedValueOnce(busy);
    expect(await guestConversationTurn(question)).toMatchObject({
      kind: "unavailable",
    });
    expect(getUser).toHaveBeenCalledTimes(check);
    expect(sql.begin).not.toHaveBeenCalled();
  },
);

it.each([
  {
    data: { user: null },
    error: new AuthApiError("gone", 403, "session_not_found"),
  },
  {
    data: { user: { ...verified, id: "abc1dbd0-5ef6-4643-8498-df161029f076" } },
  },
  { data: { user: { ...verified, email_confirmed_at: null } } },
])(
  "refuses private receipts when the verified requester changes or disappears",
  async (second) => {
    getUser
      .mockResolvedValueOnce({ data: { user: verified } })
      .mockResolvedValueOnce(second);
    expect(await guestConversationTurn(question)).toMatchObject({
      kind: "sign_in",
    });
    expect(getUser).toHaveBeenCalledTimes(2);
    expect(sql.begin).not.toHaveBeenCalled();
  },
);

it("reads private receipts only after rechecking the same requester", async () => {
  expect(
    await guestConversationTurn({ ...question, userId: verified.id }),
  ).toMatchObject({
    kind: "clarify",
  });
  expect(sql.begin).not.toHaveBeenCalled();
  getUser.mockClear();
  expect(await guestConversationTurn(question)).toMatchObject({
    kind: "status",
    receipts: [],
  });
  expect(getUser).toHaveBeenCalledTimes(2);
  expect(sql.begin).toHaveBeenCalledOnce();
});
