import { describe, expect, it } from "vitest";

import { hashCalendarFeedToken, issueCalendarFeedToken } from "./feed-token";

describe("calendar feed tokens", () => {
  it("issues opaque tokens and stores only a purpose-bound HMAC", () => {
    const secret = "calendar-secret-that-is-at-least-32-bytes";
    const issued = issueCalendarFeedToken(secret);

    expect(issued.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(issued.tokenHash).toEqual(
      hashCalendarFeedToken(issued.token, secret),
    );
    expect(Buffer.from(issued.tokenHash).toString("utf8")).not.toContain(
      issued.token,
    );
    expect(
      hashCalendarFeedToken(issued.token, `${secret}-different`),
    ).not.toEqual(issued.tokenHash);
  });

  it("binds a recoverable token to its home, creator and canonical attempt", () => {
    const secret = "calendar-secret-that-is-at-least-32-bytes";
    const context = {
      homeId: "home",
      hostId: "host",
      attempt: "ab".repeat(32),
    };
    const issued = issueCalendarFeedToken(secret, context);
    expect(issued.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(issued.token === issueCalendarFeedToken(secret, context).token).toBe(
      true,
    );
    expect(issued.tokenHash).toEqual(
      hashCalendarFeedToken(issued.token, secret),
    );
    for (const change of [
      { homeId: "other" },
      { hostId: "other" },
      { attempt: "bc".repeat(32) },
    ]) {
      expect(
        issueCalendarFeedToken(secret, { ...context, ...change }).token,
      ).not.toBe(issued.token);
    }
    expect(issueCalendarFeedToken(secret).token).not.toBe(
      issueCalendarFeedToken(secret).token,
    );
    expect(() =>
      issueCalendarFeedToken(secret, { ...context, attempt: "AB".repeat(32) }),
    ).toThrow();
  });

  it("rejects secrets that are too short", () => {
    expect(() => issueCalendarFeedToken("short")).toThrow(/32 bytes/);
  });
});
