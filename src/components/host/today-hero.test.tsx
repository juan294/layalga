import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import { GuestShell } from "@/components/guest/guest-shell";
import { householdSeason } from "@/lib/season";
import { TodayHero } from "./today-hero";

vi.mock("next-intl/server", () => import("@/test-support/next-intl-server"));

test.each([
  ["2026-03-20T23:30Z", "primavera"],
  ["2026-06-20T22:30Z", "verano"],
  ["2026-09-20T22:30Z", "otono"],
  ["2026-12-20T23:30Z", "invierno"],
])(
  "renders only the household photo for %s on Today and the guest shell",
  async (now, expected) => {
    const season = householdSeason(now, "Europe/Madrid");
    function expectPhoto(html: string) {
      expect(html.match(/<picture>/g)).toHaveLength(1);
      expect(html.match(/house-[^.]+\.(?:webp|jpg)/g)).toEqual([
        `house-${expected}.webp`,
        `house-${expected}.jpg`,
      ]);
      expect(html).toContain('type="image/webp"');
      expect(html).toContain('alt=""');
    }
    const host = renderToStaticMarkup(
      <TodayHero
        season={season}
        eyebrow="Home"
        title="Today"
        welcomeLabel="Host"
        dateSeasonLabel="Household date"
      />,
    );
    expect(host).toContain("Household date");
    expectPhoto(host);
    for (const locale of ["en", "es"] as const) {
      const guest = renderToStaticMarkup(
        await GuestShell({
          locale,
          season,
          status: "invited",
          statusKey: "invited",
          title: "Visit",
          partyName: "Parkers",
          primaryPanel: null,
          managePanel: null,
        }),
      );
      expect(guest).toContain("today-hero-stamp");
      expectPhoto(guest);
    }
  },
);
