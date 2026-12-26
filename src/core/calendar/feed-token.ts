import "@/core/server-only";

import { createHmac, randomBytes } from "node:crypto";
import { isAttempt } from "@/core/action-attempt";

const TOKEN_DOMAIN = "calendar-feed:v1";

export interface IssuedCalendarFeedToken {
  token: string;
  tokenHash: Uint8Array;
}

export function hashCalendarFeedToken(
  token: string,
  secret: string,
): Uint8Array {
  validateSecret(secret);
  if (!token) throw new Error("Calendar feed token is required");
  return createHmac("sha256", secret)
    .update(`${TOKEN_DOMAIN}:${token}`, "utf8")
    .digest();
}

export function issueCalendarFeedToken(
  secret: string,
  context?: { homeId: string; hostId: string; attempt: string },
): IssuedCalendarFeedToken {
  validateSecret(secret);
  if (context && !isAttempt(context.attempt))
    throw new RangeError("Invalid calendar attempt");
  const token = context
    ? createHmac("sha256", secret)
        .update(
          JSON.stringify([
            "calendar-feed-issue:v1",
            context.homeId,
            context.hostId,
            context.attempt,
          ]),
        )
        .digest("base64url")
    : randomBytes(32).toString("base64url");
  return { token, tokenHash: hashCalendarFeedToken(token, secret) };
}

function validateSecret(secret: string): void {
  if (Buffer.byteLength(secret, "utf8") < 32) {
    throw new Error("CALENDAR_FEED_SECRET must contain at least 32 bytes");
  }
}
