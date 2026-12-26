import "./server-only";
import { createHmac } from "node:crypto";

export type ActionAttempt =
  { mode: "submit"; attempt?: string } | { mode: "check"; attempt: string };

export function isAttempt(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length === 64 &&
    /^[0-9a-f]+$/.test(value)
  );
}

/** Old clients can submit once. A malformed check must never become a write. */
export function readAttempt(form: FormData): ActionAttempt | null {
  const values = form.getAll("attempt");
  const checks = form.getAll("checkResult");
  if (!checks.length && !values.length) return { mode: "submit" };
  const attempt = values[0];
  if (values.length !== 1 || !isAttempt(attempt)) return null;
  if (!checks.length) return { mode: "submit", attempt };
  return checks.length === 1 && checks[0] === "1"
    ? { mode: "check", attempt }
    : null;
}

export function guestAttemptHash(
  purpose: "verify" | "cancel",
  attempt: string,
  context: readonly unknown[],
  secret = process.env.LINK_TOKEN_SECRET,
) {
  if (!secret || !isAttempt(attempt))
    throw new Error("Missing guest recovery credentials");
  return createHmac("sha256", secret)
    .update(JSON.stringify(["guest-attempt:v1", purpose, attempt, ...context]))
    .digest("hex");
}
