import { createHmac, randomUUID } from "node:crypto";

import { AuthApiError, AuthRetryableFetchError } from "@supabase/supabase-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  user: null as { id: string } | null,
  claims: {} as Record<string, unknown>,
  getUser: vi.fn(),
  sql: vi.fn(),
  cookies: new Map<string, string>(),
}));

vi.mock("server-only", () => ({}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      mocks.cookies.has(name)
        ? { name, value: mocks.cookies.get(name) }
        : undefined,
  }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: async () =>
    (await import("@/test-support/web-session")).webSession(
      mocks.getUser,
      mocks.claims,
    ),
}));
vi.mock("@/core/db/client", () => ({
  getDatabaseConnection: () => ({ sql: mocks.sql }),
}));

import { getCurrentHost, requireHost } from "./current-host";

describe("host authentication", () => {
  beforeEach(() => {
    mocks.user = null;
    mocks.claims = {};
    mocks.getUser.mockReset().mockImplementation(async () => ({
      data: { user: mocks.user },
    }));
    mocks.sql.mockReset();
    mocks.cookies.clear();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it.each([
    new AuthApiError("busy", 429, "over_request_rate_limit"),
    new AuthRetryableFetchError("unavailable", 503),
  ])(
    "stops a required operation without redirecting when Auth returns $status",
    async (error) => {
      mocks.getUser.mockResolvedValue({ data: { user: null }, error });
      await expect(requireHost("es")).rejects.toThrow(
        "Host authentication unavailable",
      );
      expect(mocks.getUser).toHaveBeenCalledTimes(1);
      expect(mocks.sql).not.toHaveBeenCalled();
      await expect(getCurrentHost()).resolves.toBeNull();
    },
  );

  it("redirects signed-out hosts to sign-in in their locale", async () => {
    await expect(requireHost("es")).rejects.toMatchObject({
      digest: expect.stringContaining("/es/sign-in"),
    });
    expect(mocks.getUser).toHaveBeenCalledTimes(1);
    expect(mocks.sql).not.toHaveBeenCalled();
  });

  it("redirects an authenticated account with no host binding", async () => {
    mocks.user = { id: "guest" };
    mocks.sql.mockResolvedValue([]);
    await expect(requireHost()).rejects.toMatchObject({
      digest: expect.stringContaining("/en/sign-in"),
    });
    expect(mocks.getUser).toHaveBeenCalledTimes(1);
    expect(mocks.sql).toHaveBeenCalledExactlyOnceWith(
      expect.anything(),
      "guest",
    );
  });

  it("ignores a leftover demo host cookie without a Supabase user", async () => {
    const secret = "abcdef0123456789abcdef0123456789";
    vi.stubEnv("DEMO_MODE", "true");
    vi.stubEnv("DEMO_SESSION_SECRET", secret);
    mocks.cookies.set("layalga_demo_host", signedDemoHostCookie(secret));
    // A demo-era lookup would find this host if the cookie were still read.
    mocks.sql.mockResolvedValue([
      {
        id: "00000000-0000-4000-8000-000000000201",
        home_id: "00000000-0000-4000-8000-000000000001",
        display_name: "Host",
        locale: "en",
        demo: true,
      },
    ]);

    await expect(getCurrentHost()).resolves.toBeNull();
    expect(mocks.sql).not.toHaveBeenCalled();
  });

  it("refuses a connected client's token for a host's account", async () => {
    mocks.user = { id: "user-1" };
    mocks.claims = { client_id: "assistant" };
    await expect(requireHost()).rejects.toMatchObject({
      digest: expect.stringContaining("/en/sign-in"),
    });

    await expect(getCurrentHost()).resolves.toBeNull();
    expect(mocks.sql).not.toHaveBeenCalled();
  });

  it.each([
    ["optional", getCurrentHost],
    ["required", requireHost],
  ] as const)(
    "resolves the %s host from one verified lookup",
    async (_kind, readHost) => {
      mocks.user = { id: "user-1" };
      mocks.sql.mockResolvedValue([
        {
          id: "host-1",
          home_id: "home-1",
          display_name: "Host",
          locale: "en",
          timezone: "Europe/Madrid",
        },
      ]);

      await expect(readHost()).resolves.toEqual({
        id: "host-1",
        homeId: "home-1",
        displayName: "Host",
        locale: "en",
        timeZone: "Europe/Madrid",
      });
      expect(mocks.getUser).toHaveBeenCalledTimes(1);
      expect(mocks.sql).toHaveBeenCalledExactlyOnceWith(
        expect.anything(),
        "user-1",
      );
    },
  );
});

/** The retired `layalga_demo_host` format: `v1.<payload>.<HMAC-SHA256>`. */
function signedDemoHostCookie(secret: string): string {
  const payload = Buffer.from(
    JSON.stringify({
      hostId: "00000000-0000-4000-8000-000000000201",
      sessionId: randomUUID(),
      expiresAt: Date.now() + 3_600_000,
    }),
  ).toString("base64url");
  const signature = createHmac("sha256", secret)
    .update(`v1.${payload}`)
    .digest("base64url");
  return `v1.${payload}.${signature}`;
}
