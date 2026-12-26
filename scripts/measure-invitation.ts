/** Run against a local production build on 3178 and its loopback TLS relay on 3179. */
import assert from "node:assert/strict";
import {
  chromium,
  devices,
  expect,
  webkit,
  type Browser,
  type Page,
} from "@playwright/test";
import { isLoopbackDatabase } from "../src/core/db/connection-target";
import { FIXTURE_ROOMS } from "../src/test-support/fixture-household";
import { openHousehold } from "../tests/e2e/helpers/household";
import {
  registerGuestContact,
  loadLiveGuestContact,
  mintGuestCapability,
} from "../src/core/notifications/guest-contact";
import { GUEST_EMAIL_COOKIE } from "../src/lib/auth/guest-email-cookie";

const from = process.env.MEASURE_FROM ?? "2027-02-01";
const date = (days: number) =>
  new Date(Date.parse(from) + days * 86400000).toISOString().slice(0, 10);
const baseline = process.argv.includes("--baseline");
const controlled = process.argv.includes("--controlled");
const server = "http://127.0.0.1:3178";

async function prepare(page: Page) {
  const cdp = await page.context().newCDPSession(page);
  if (controlled) {
    await page.goto(server + "/en/sign-in");
    await expect
      .poll(
        () =>
          page.evaluate(
            async () =>
              (await navigator.serviceWorker.getRegistration("/"))?.active
                ?.state,
          ),
        { timeout: 12000 },
      )
      .toBe("activated");
    await cdp.send("Network.clearBrowserCache");
  }
  await cdp.send("Network.emulateNetworkConditions", profile);
}

const profile = {
  offline: false,
  latency: 200,
  downloadThroughput: 200000,
  uploadThroughput: 32000,
};

async function trial(
  browser: Browser,
  size: number,
  kind: "two" | "short" | "long",
  session = false,
  slow = false,
) {
  const mobile = browser.browserType().name() === "webkit";
  const origin = mobile ? "https://127.0.0.1:3179" : server;
  const rooms =
    kind === "two"
      ? FIXTURE_ROOMS.slice(0, 2)
      : Array.from({ length: 20 }, (_, i) => ({
          ...FIXTURE_ROOMS[1]!,
          name: "Room " + i,
          guestLabel: ("Room " + i).padEnd(kind === "long" ? 120 : 10, "a"),
          ...(kind === "long"
            ? {
                floorLabel: "b".repeat(120),
                sleepingArrangement: "c".repeat(240),
                overflowArrangement: "d".repeat(240),
              }
            : {}),
        }));
  const h = await openHousehold({
    rooms,
    parties: [{ familyName: "Guest", preferredStay: [from, date(1)] }],
  });
  const guest = h.parties[0]!;
  try {
    const context = await browser.newContext(
      mobile ? { ...devices["iPhone 13"], ignoreHTTPSErrors: true } : {},
    );
    try {
      if (session) {
        await registerGuestContact(h.db, {
          ...guest,
          homeId: h.homeId,
          locale: "en",
          email: "test@example.test",
          consent: true,
          verifiedGoogle: true,
        });
        const [c] =
          await h.db`select id from guest_contacts where invitation_id=${guest.invitationId}`;
        const row = await loadLiveGuestContact(h.db, c!.id, new Date());
        await context.addCookies([
          {
            name: GUEST_EMAIL_COOKIE,
            value: mintGuestCapability(row!, "return", new Date()),
            url: origin,
          },
        ]);
      }
      const page = await context.newPage();
      if (slow) await prepare(page);
      const navigation = await page.goto(
        origin +
          (mobile ? "/es" : "/en") +
          (session ? "/guest" : "/g/" + guest.token),
      );
      if (slow && controlled) assert(navigation?.fromServiceWorker());
      const form = page.locator(
        'form[data-webmcp-guest-search][data-hydrated="true"]',
      );
      await form.waitFor({ timeout: 8000 });
      const count = async () =>
        Number(
          (
            await h.db`select coalesce(sum(calls),0) as n from extensions.pg_stat_statements where userid='layalga_web_runtime'::regrole and toplevel`
          )[0]!.n,
        );
      const results = [];
      // Reload for a clean one-day control after the measured sequence.
      for (const days of [size, 1, 1, 1]) {
        if (results.length === 3) {
          await page.reload();
          await form.waitFor({ timeout: 8000 });
        }
        await form.locator("[name=to]").fill(date(days));
        const response = page.waitForResponse(
          (r) => r.request().method() === "POST",
        );
        const calls = await count();
        const start = performance.now();
        await page.getByTestId("find-options").click();
        const r = await response;
        const body = r.request().postDataBuffer()!;
        if (r.ok()) {
          await expect(page.getByTestId("guest-option")).toHaveCount(days);
          await expect(page.getByTestId("guest-option").first()).toBeVisible();
        }
        const ms = Math.round(performance.now() - start);
        if (r.ok()) {
          const first = page.getByTestId("guest-option").first();
          await expect(first).toHaveValue(`${from}|${date(1)}`);
          await expect(first).toBeChecked();
        }
        const sql = (await count()) - calls;
        const old =
          body.includes("recommendedRoomIds") ||
          body.includes("preferenceExplanation") ||
          body.includes("sleepingArrangement");
        results.push({ bytes: body.length, ms, sql, http: r.status(), old });
        if (!baseline) {
          assert.equal(r.status(), 200);
          assert.equal(old, false);
          if (!session) assert.equal(sql, 6);
        }
        if (!r.ok()) break;
      }
      const clean = results.length === 4 ? results.pop() : undefined;
      if (!baseline) {
        assert(clean);
        for (const repeat of results.slice(1))
          assert(Math.abs(repeat.bytes - clean.bytes) <= 512);
      }
      console.log(
        JSON.stringify({ kind, size, mobile, session, slow, results, clean }),
      );
    } finally {
      await context.close();
    }
  } finally {
    await h.close();
  }
}

async function measureLoad(browser: Browser) {
  const h = await openHousehold();
  try {
    for (let i = 0; i < 3; i++) {
      const context = await browser.newContext();
      try {
        const page = await context.newPage();
        await prepare(page);
        await page.addInitScript(() => {
          const sample = { ready: 0, lcp: 0 };
          Object.assign(window, { sample });
          new PerformanceObserver((entries) => {
            for (const e of entries.getEntries())
              sample.lcp = Math.round(e.startTime);
          }).observe({ type: "largest-contentful-paint", buffered: true });
          const observer = new MutationObserver(() => {
            if (
              document.querySelector(
                '[data-webmcp-guest-search][data-hydrated="true"]',
              )
            ) {
              sample.ready = Math.round(performance.now());
              observer.disconnect();
            }
          });
          observer.observe(document, {
            subtree: true,
            attributes: true,
            childList: true,
          });
        });
        for (const reload of [false, true]) {
          const navigation = reload
            ? await page.reload()
            : await page.goto(server + "/en/g/" + h.parties[0]!.token);
          if (controlled) assert(navigation?.fromServiceWorker());
          await page
            .locator('[data-webmcp-guest-search][data-hydrated="true"]')
            .waitFor();
          await page.waitForLoadState("networkidle");
          const sample = await page.evaluate(() => {
            const transfers = ["navigation", "resource"].flatMap(
              (type) =>
                performance.getEntriesByType(
                  type,
                ) as PerformanceResourceTiming[],
            );
            return {
              ...(
                window as Window &
                  typeof globalThis & { sample: { ready: number; lcp: number } }
              ).sample,
              ...(navigator.serviceWorker.controller
                ? {
                    documentBytes: transfers[0]?.transferSize,
                    documentBody: transfers[0]?.encodedBodySize,
                  }
                : {}),
              bytes: transfers.reduce((sum, e) => sum + e.transferSize, 0),
              pictures: transfers
                .filter((e) => e.name.includes("/landing/house-"))
                .map((e) => [new URL(e.name).pathname, e.encodedBodySize]),
            };
          });
          // A worker response appears in the page's timing as a decoded body.
          // Compare the actual worker fetch with the direct navigation.
          if (controlled && sample.documentBytes) {
            const worker = context
              .serviceWorkers()
              .find((w) => w.url() === server + "/connection.js");
            assert(worker);
            const network = await worker.evaluate(
              () =>
                (
                  performance.getEntriesByType(
                    "resource",
                  ) as PerformanceResourceTiming[]
                )
                  .filter((r) => new URL(r.name).pathname.startsWith("/en/g/"))
                  .at(-1)?.transferSize,
            );
            assert(network);
            sample.bytes += network - sample.documentBytes;
            sample.documentBytes = network;
          }
          console.log(JSON.stringify({ reload, ...sample }));
          assert(sample.ready && sample.lcp);
          if (!reload) {
            assert.equal(sample.pictures.length, baseline ? 4 : 1);
            if (
              !baseline &&
              sample.pictures[0]?.[0] === "/landing/house-invierno.webp"
            )
              assert.equal(sample.pictures[0][1], 95980);
          }
        }
      } finally {
        await context.close();
      }
    }
  } finally {
    await h.close();
  }
}

async function main() {
  assert(
    isLoopbackDatabase(process.env.DATABASE_URL!) &&
      process.env.MEASURE_LOCAL === "1",
    "Use a disposable local stack and MEASURE_LOCAL=1",
  );
  const browser = await chromium.launch();
  try {
    if (process.argv.includes("--load")) return await measureLoad(browser);
    if (!process.argv.includes("--timing")) {
      for (const size of [1, 7, 30, 90]) await trial(browser, size, "two");
      for (const session of [false, true]) {
        await trial(browser, 90, "short", session);
        await trial(browser, 90, "long", session);
      }
    }
    for (let i = 0; i < 3; i++) await trial(browser, 90, "two", false, true);
  } finally {
    await browser.close();
  }
  if (!process.argv.includes("--timing")) {
    const mobile = await webkit.launch();
    try {
      await trial(mobile, 90, "two");
    } finally {
      await mobile.close();
    }
  }
}
void main();
