import { expect, it } from "vitest";
import { readAttempt, guestAttemptHash } from "./action-attempt";

it("allows legacy submission only with no attempt or check fields", () => {
  const data = new FormData();
  expect(readAttempt(data)).toEqual({ mode: "submit" });
  data.append("checkResult", "1");
  expect(readAttempt(data)).toBeNull();
  const valid = "ab".repeat(32);
  for (const value of [
    "",
    valid.slice(1),
    valid + "0",
    valid + "\n",
    valid.toUpperCase(),
    new File([], "proof"),
  ]) {
    data.set("attempt", value);
    expect(readAttempt(data)).toBeNull();
  }
  data.set("attempt", valid);
  expect(readAttempt(data)).toEqual({ mode: "check", attempt: valid });
  data.append("checkResult", "1");
  expect(readAttempt(data)).toBeNull();
  data.set("checkResult", "0");
  expect(readAttempt(data)).toBeNull();
  data.delete("checkResult");
  expect(readAttempt(data)).toEqual({ mode: "submit", attempt: valid });
  data.append("attempt", valid);
  expect(readAttempt(data)).toBeNull();
});

it("separates proof purposes and unambiguously binds the original context", () => {
  const value = "a".repeat(64);
  const digest = guestAttemptHash("verify", value, ["a", "b:c"]);
  expect(digest).toMatch(/^[a-f0-9]{64}$/);
  expect(guestAttemptHash("cancel", value, ["a", "b:c"])).not.toBe(digest);
  expect(guestAttemptHash("verify", value, ["a:b", "c"])).not.toBe(digest);
});
