import { afterEach, expect, it, vi } from "vitest";
import { loadHostRoomLedger } from "../room-data";
import HostRoomsPage from "./page";

vi.mock("next-intl/server", () => ({
  getTranslations: () => (key: string) => key,
}));
vi.mock("../host-context", () => ({
  loadHostContext: () => ({
    locale: "en",
    host: { homeId: "home" },
    timeZone: "Europe/Madrid",
  }),
}));
vi.mock("@/core/db/client", () => ({
  getDatabaseConnection: () => ({ db: "db" }),
}));
vi.mock("@/components/host/room-ledger", () => ({ RoomLedger: vi.fn() }));
vi.mock("../room-data", () => ({ loadHostRoomLedger: vi.fn() }));

afterEach(() => {
  vi.useRealTimers();
  vi.clearAllMocks();
});

it.each([
  ["2027-12", "2027-12-01", "2028-01-01"],
  ["2026-13", "2026-10-01", "2026-11-01"],
  [undefined, "2026-10-01", "2026-11-01"],
])(
  "checks only the selected month, falling back to the household month for %s",
  async (month, from, to) => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-09-30T23:15:00Z"));
    await HostRoomsPage({
      params: Promise.resolve({ locale: "en" }),
      searchParams: Promise.resolve({ month }),
    });
    expect(loadHostRoomLedger).toHaveBeenCalledExactlyOnceWith("db", "home", [
      from,
      to,
    ]);
  },
);
