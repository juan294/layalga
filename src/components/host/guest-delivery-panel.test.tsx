import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import { GuestDeliveryPanel } from "./guest-delivery-panel";

const { sql, facts } = vi.hoisted(() => ({ sql: vi.fn(), facts: vi.fn() }));
vi.mock("@/core/db/client", () => ({
  getDatabaseConnection: () => ({ sql, db: sql }),
}));
vi.mock("@/core/notifications/guest-outbox", () => ({
  loadGuestDeliveryFacts: facts,
}));
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string) => key,
}));

it("skips empty lists, keeps the displayed order and omits a cancellation between reads", async () => {
  const props = { homeId: "home", locale: "en" as const };
  sql.mockResolvedValueOnce([]);
  expect(await GuestDeliveryPanel(props)).toBeNull();
  expect(facts).not.toHaveBeenCalled();
  const visit = {
    start: "2031-02-01",
    end: "2031-02-03",
    timezone: "Europe/Madrid",
  };
  sql.mockResolvedValueOnce(
    ["First", "Gone", "Last"].map((id) => ({ ...visit, id, family_name: id })),
  );
  facts.mockResolvedValueOnce([
    { visitId: "Last", status: "no_contact" },
    { visitId: "First", status: "disabled" },
  ]);
  const html = renderToStaticMarkup(await GuestDeliveryPanel(props));
  expect(html).not.toContain("Gone");
  expect(html).toMatch(/First.*statuses.disabled.*Last.*statuses.no_contact/);
  expect(facts).toHaveBeenCalledWith(sql, "home", expect.anything(), [
    "First",
    "Gone",
    "Last",
  ]);
});
