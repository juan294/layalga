import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { NextIntlClientProvider } from "next-intl";
import en from "../../../messages/en.json";
import {
  GuestConversation,
  latestUsableReply,
  shouldClearDraft,
} from "./guest-conversation";
import { structuredStayPath } from "./structured-stay-path";
vi.mock("@/app/[locale]/stays/conversation-actions", () => ({
  guestConversationTurn: vi.fn(),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/app/[locale]/requests/actions", () => ({
  prepareStayRequest: vi.fn(),
}));
describe("guest booking conversation", () => {
  it("keeps private turns out of URLs and exposes the structured alternative", () => {
    const html = renderToStaticMarkup(
      <NextIntlClientProvider locale="en" timeZone="UTC" messages={en}>
        <GuestConversation locale="en" />
      </NextIntlClientProvider>,
    );
    expect(html).toContain('method="post"');
    expect(html).toContain('maxLength="600"');
    expect(html).toContain('href="#structured-stay-search"');
    expect(html).not.toContain('name="message"');
  });
  it("accepts typing only once the message can be sent", () => {
    const html = renderToStaticMarkup(
      <NextIntlClientProvider locale="en" timeZone="UTC" messages={en}>
        <GuestConversation locale="en" />
      </NextIntlClientProvider>,
    );
    expect(html).toMatch(
      /<input[^>]*id="guest-conversation-message"[^>]*disabled/,
    );
  });
  it("clears only the unchanged typed question on a successful reply", () => {
    expect(shouldClearDraft("status", 1, 1)).toBe(true);
    expect(shouldClearDraft("unavailable", 1, 1)).toBe(false);
    expect(shouldClearDraft("status", 1, 2)).toBe(false);
    expect(shouldClearDraft("status", 1, 3)).toBe(false);
    expect(shouldClearDraft("clarify", null, 3)).toBe(false);
  });
  it("keeps the previous search on an Auth outage and accepts a new structured fallback", () => {
    const handle = "5cce56f7-ecb4-44df-ad7a-ed9430381451";
    const previous = {
      kind: "clarify" as const,
      message: "How many adults?",
      state: { handle, nights: 3 },
    };
    const unavailable = {
      kind: "unavailable" as const,
      message: "Please retry.",
      state: {},
    };
    expect(latestUsableReply(previous, unavailable)).toEqual(previous);
    const fallback = {
      ...unavailable,
      state: { handle, nights: 3, adults: 2 },
      criteria: {
        from: "2030-07-01",
        to: "2030-08-01",
        nights: 3,
        adults: 2,
        children: 0,
        pets: 0,
      },
    };
    expect(latestUsableReply(previous, fallback)).toEqual(fallback);
  });
  it("carries only public dates and counts into the matching structured home", () => {
    const handle = "5cce56f7-ecb4-44df-ad7a-ed9430381451";
    const link = structuredStayPath("es", {
      handle,
      name: "private search text",
      from: "2030-07-01",
      to: "2030-08-01",
      nights: 14,
      adults: 2,
      children: 0,
      pets: 0,
    });
    expect(link).toBe(
      `/es/stays/${handle}?from=2030-07-01&to=2030-08-01&nights=14&adults=2&children=0&pets=0#structured-stay-search`,
    );
    expect(structuredStayPath("en", { name: "private search text" })).toBe(
      "#structured-stay-search",
    );
  });
});
