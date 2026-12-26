import { renderToStaticMarkup } from "react-dom/server";
import { NextIntlClientProvider } from "next-intl";
import { describe, expect, it, vi } from "vitest";

import en from "../../../messages/en.json";
import type { GuestOptionState } from "@/core/booking/guest-actions";
import {
  GuestInviteForm,
  guestRoomReviewKey,
  guestSearchIsStale,
  guestSelectionCanSubmit,
  overflowConsentGiven,
  overflowSelectionKey,
} from "./guest-invite-form";

const native = vi.hoisted(() => ({
  search: undefined as GuestOptionState | undefined,
  submitting: false,
}));
vi.mock("react", async (original) => ({
  ...(await original<typeof import("react")>()),
  useActionState: (_action: unknown, initial: object) => [
    "options" in initial ? (native.search ?? initial) : initial,
    vi.fn(),
    !("options" in initial) && native.submitting,
  ],
}));

const defaults = {
  from: "2026-09-12",
  to: "2026-09-16",
  nights: 2,
  adults: 2,
  children: 1,
  pets: 0,
  notes: "Please leave the key in the lockbox.",
};

describe("guest invitation form", () => {
  it("keeps the submitted details and review stable while awaiting the result", () => {
    native.search = {
      status: "success",
      options: [
        {
          stay: ["2026-09-12", "2026-09-14"],
          rooms: [],
          recommendedRoomIds: [],
          hasOverlap: false,
        },
      ],
      criteria: defaults,
    };
    native.submitting = true;
    try {
      const html = renderToStaticMarkup(
        <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
          <GuestInviteForm
            defaults={defaults}
            findAction={vi.fn()}
            locale="en"
            submitAction={vi.fn()}
          />
        </NextIntlClientProvider>,
      );
      expect(html).toContain(defaults.notes);
      expect(html).toMatch(/<textarea[^>]*readOnly=""[^>]*>Please/);
      expect(html).toMatch(/<fieldset[^>]*disabled=""/);
      expect(html).toContain(en.Guest.submitting);
    } finally {
      native.search = undefined;
      native.submitting = false;
    }
  });

  it("removes search and review when a native action confirms loss of authority", () => {
    native.search = { status: "error", error: "not_found", options: [] };
    try {
      const html = renderToStaticMarkup(
        <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
          <GuestInviteForm
            defaults={defaults}
            findAction={vi.fn()}
            locale="en"
            submitAction={vi.fn()}
          />
        </NextIntlClientProvider>,
      );
      expect(html).toContain(en.Guest.invalidLinkBody);
      expect(html).not.toContain("<form");
      expect(html).not.toContain(defaults.notes);
    } finally {
      native.search = undefined;
    }
  });

  it("identifies stale searches across every search dimension", () => {
    const current = { ...defaults };
    expect(guestSearchIsStale(current, current)).toBe(false);
    for (const field of [
      "from",
      "to",
      "nights",
      "adults",
      "children",
      "pets",
    ] as const) {
      const changed = {
        ...current,
        [field]:
          field === "nights"
            ? 3
            : field === "from"
              ? "2026-09-13"
              : field === "to"
                ? "2026-09-17"
                : 4,
      };
      expect(guestSearchIsStale(current, changed)).toBe(true);
    }
  });

  it("builds stable review keys and refuses empty or undersized room selections", () => {
    const options = [
      {
        stay: ["2026-09-12", "2026-09-14"] as const,
        rooms: [],
        recommendedRoomIds: ["room-1"],
        hasOverlap: false,
      },
    ];
    expect(guestRoomReviewKey(defaults, options)).toContain("room-1");
    expect(guestSelectionCanSubmit(0, 10, 2)).toBe(false);
    expect(guestSelectionCanSubmit(1, 1, 2)).toBe(false);
    expect(guestSelectionCanSubmit(1, 2, 2)).toBe(true);
  });

  it("renders the hydrated-safe search form with an optional private token", () => {
    const html = renderToStaticMarkup(
      <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
        <GuestInviteForm
          defaults={defaults}
          findAction={vi.fn()}
          locale="en"
          submitAction={vi.fn()}
          token="private-token"
        />
      </NextIntlClientProvider>,
    );

    expect(html).toContain("data-webmcp-guest-search");
    expect(html).toContain('data-hydrated="false"');
    expect(html).toContain('name="token"');
    expect(html).toContain('value="private-token"');
    expect(html).toContain("Find dates");
    expect(html).not.toContain("recommendedRoomIds");
    expect(html).not.toContain('name="options"');
    expect(html).not.toContain('data-testid="guest-submit-form"');
  });

  it("ties overflow consent to the exact stay and room selection", () => {
    const stay = "2026-09-12|2026-09-14";
    const key = overflowSelectionKey(stay, ["room-b", "room-a"]);
    expect(overflowSelectionKey(stay, ["room-a", "room-b"])).toBe(key);
    expect(overflowSelectionKey(stay, ["room-a"])).not.toBe(key);
    expect(
      overflowSelectionKey("2026-09-13|2026-09-15", ["room-a", "room-b"]),
    ).not.toBe(key);
    expect(overflowConsentGiven(key, key)).toBe(true);
    expect(
      overflowConsentGiven(key, overflowSelectionKey(stay, ["room-a"])),
    ).toBe(false);
    expect(overflowConsentGiven(null, key)).toBe(false);
  });
});
