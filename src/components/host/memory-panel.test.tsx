import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import en from "../../../messages/en.json";
import es from "../../../messages/es.json";
import { NextIntlClientProvider } from "next-intl";
import * as recovery from "@/components/recoverable-action";
import { MemoryPanel } from "./memory-panel";

vi.mock("@/app/[locale]/(host)/actions", () => ({
  forgetPartyMemoryAction: vi.fn(),
}));

it.each([
  ["en", en.Host.memory],
  ["es", es.Host.memory],
] as const)(
  "offers a fresh read for unavailable records and keeps other families visible in %s",
  (locale, labels) => {
    const html = renderToStaticMarkup(
      <MemoryPanel
        locale={locale}
        labels={labels}
        parties={[
          { partyId: "unavailable", partyName: "A", records: null },
          { partyId: "empty", partyName: "B", records: [] },
          {
            partyId: "seen",
            partyName: "C",
            records: [
              { id: "one", text: "Early arrival", createdAtLabel: "June" },
            ],
          },
        ]}
      />,
    );

    expect(html).toContain(labels.unavailable);
    expect(html).toContain(`href="/${locale}/guests"`);
    expect(html).toContain(labels.reload);
    expect(html).toContain("Early arrival");
    expect(html.split(labels.recordsEmpty)).toHaveLength(2);
    expect(html).not.toContain('value="unavailable"');
    // Raw events may remain even when no records are visible.
    expect(html).toContain('value="empty"');
    expect(html).toContain('value="seen"');
    expect(html).not.toContain(labels.erased);
  },
);

it("omits the panel when memory is disabled or no party has an invitation", () => {
  expect(
    renderToStaticMarkup(
      <MemoryPanel locale="en" labels={en.Host.memory} parties={[]} />,
    ),
  ).toBe("");
});

it.each([
  ["check", false],
  ["saved", true],
  ["saved", false],
] as const)(
  "shows deletion confirmation only after an acknowledged audit (%s, lost reply %s)",
  (state, uncertain) => {
    const result = vi.spyOn(recovery, "useRecoverableAction").mockReturnValue({
      formProps: { action: vi.fn(), onSubmit: vi.fn() },
      state,
      pending: false,
      uncertain,
    });
    const html = renderToStaticMarkup(
      <NextIntlClientProvider
        locale="es"
        messages={es}
        timeZone="Europe/Madrid"
      >
        <MemoryPanel
          locale="es"
          labels={es.Host.memory}
          parties={[{ partyId: "party", partyName: "Familia", records: [] }]}
        />
      </NextIntlClientProvider>,
    );
    result.mockRestore();
    if (state === "check" || uncertain) {
      expect(html).toContain(es.Connection.memory);
      expect(html).toContain('target="_blank"');
      expect(html).toContain("<fieldset disabled");
      expect(html).not.toContain(es.Host.memory.erased);
    } else {
      expect(html).not.toContain(es.Connection.memory);
      expect(html).toContain(es.Host.memory.erased);
    }
  },
);
