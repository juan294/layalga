/** Production check on the task's loopback TLS relay. No remote login or e-mail. */
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { once } from "node:events";
import { chromium, expect, type Browser, type Page } from "@playwright/test";
import { openHousehold } from "../tests/e2e/helpers/household";
const origin = "https://127.0.0.1:3179";

async function control(page: Page) {
  await page.waitForFunction(
    () =>
      navigator.serviceWorker?.controller?.scriptURL.endsWith("/connection.js"),
    null,
    { timeout: 10000 },
  );
}

async function lifecycle(browser: Browser) {
  // Exercise a byte update, then retire only this registration with a pass-through worker.
  const bundle = await readFile("public/connection.js", "utf8");
  let script = bundle;
  await using server = createServer((req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (req.url?.endsWith(".js")) {
      res.setHeader("Content-Type", "text/javascript");
      res.end(req.url === "/connection.js" ? script : "// Separate scope");
    } else res.end("online");
  });
  server.listen(3181, "127.0.0.1");
  await once(server, "listening");
  const context = await browser.newContext();
  const url = "http://127.0.0.1:3181/";
  try {
    const first = await context.newPage();
    await first.goto(url);
    await first.evaluate(async () => {
      await navigator.serviceWorker.register("/other.js", { scope: "/other/" });
      await navigator.serviceWorker.register("/connection.js");
      await navigator.serviceWorker.ready;
    });
    await first.reload();
    await control(first);
    script = bundle + "\n// updated";
    await first.evaluate(async () => {
      await (await navigator.serviceWorker.ready).update();
    });
    await expect
      .poll(() =>
        first.evaluate(
          async () => !!(await navigator.serviceWorker.ready).waiting,
        ),
      )
      .toBe(true);
    await first.close();
    const second = await context.newPage();
    await second.goto(url);
    await control(second);
    await expect
      .poll(() =>
        second.evaluate(
          async () => !!(await navigator.serviceWorker.ready).waiting,
        ),
      )
      .toBe(false);
    script =
      'self.addEventListener("activate",event=>event.waitUntil(self.registration.unregister()))';
    await second.evaluate(async () => {
      await (await navigator.serviceWorker.ready).update();
    });
    await expect
      .poll(() =>
        second.evaluate(
          async () => !!(await navigator.serviceWorker.ready).waiting,
        ),
      )
      .toBe(true);
    await second.close();
    const check = await context.newPage();
    await check.goto(url);
    await expect
      .poll(() =>
        check.evaluate(async () =>
          (await navigator.serviceWorker.getRegistrations()).map(
            (r) => new URL(r.scope).pathname,
          ),
        ),
      )
      .toEqual(["/other/"]);
  } finally {
    await context.close();
  }
}

async function main() {
  assert.equal(process.env.MEASURE_LOCAL, "1");
  const db = new URL(process.env.DATABASE_URL!);
  assert.equal(db.host, "127.0.0.1:56622");
  assert.equal(db.search, "");
  assert.equal(process.env.NEXT_PUBLIC_SUPABASE_URL, "http://127.0.0.1:56621");
  // The disposable HTTPS server uses a self-signed loopback certificate.
  const browser = await chromium.launch({
    args: ["--ignore-certificate-errors"],
  });
  try {
    const h = await openHousehold();
    try {
      const token = h.parties[0]!.token;
      const path = "/en/g/" + token;
      for (const enabled of [false, true]) {
        const context = await browser.newContext({
          ignoreHTTPSErrors: true,
          serviceWorkers: enabled ? "allow" : "block",
        });
        try {
          const page = await context.newPage();
          let writes = 0;
          context.on("request", (r) => {
            if (r.method() === "POST") writes++;
          });
          await page.goto(origin + path);
          const form = page.locator(
            '[data-webmcp-guest-search][data-hydrated="true"]',
          );
          await expect(form).toBeVisible();
          if (!enabled) {
            await context.setOffline(true);
            await expect(page.getByTestId("connection-notice")).toContainText(
              "Connection lost",
            );
            assert(
              await page.reload().then(
                () => false,
                () => true,
              ),
            );
            console.log("Unprepared reload failed as expected");
            continue;
          }
          const js = await context.request.get(origin + "/connection.js", {
            maxRedirects: 0,
          });
          assert.equal(js.status(), 200);
          assert.match(js.headers()["content-type"]!, /javascript/);
          assert.equal(
            await js.text(),
            await readFile("public/connection.js", "utf8"),
          );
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
          await page.reload();
          await control(page);
          async function reload(locale: string) {
            await context.setOffline(true);
            const res = await page.reload();
            assert.equal(res?.status(), 503);
            assert(res?.fromServiceWorker());
            assert.equal(res.headers()["cache-control"], "no-store");
            await expect(page.getByRole("heading")).toHaveText(
              locale === "es" ? "Sin conexión" : "Connection lost",
            );
            assert(!(await page.content()).includes(token));
            assert.deepEqual(await page.evaluate(() => caches.keys()), []);
            await context.setOffline(false);
            await page.getByRole("link").click();
            await control(page);
          }
          for (let i = 0; i < 3; i++) {
            await reload("en");
            await expect(form).toBeVisible();
          }
          console.log(
            "Three guided invitation reloads and three explicit recoveries",
          );
          await page.goto(origin + "/es/sign-in");
          await reload("es");
          await expect(page.getByTestId("google-sign-in")).toBeVisible();
          await h.signIn(context);
          await page.goto(origin + "/en");
          await expect(page.getByTestId("host-capture-form")).toBeVisible();
          await reload("en");
          await expect(page.getByTestId("host-capture-form")).toBeVisible();
          assert.equal(writes, 0);
          await page.locator('form[action="/auth/sign-out"] button').click();
          await page.waitForURL(origin + "/en/sign-in");
          await page.goto(origin + "/en");
          await expect(page.getByTestId("host-capture-form")).toHaveCount(0);
          assert.equal(writes, 1);
          const id = "00000000-0000-4000-8000-000000000001";
          for (const suffix of [
            "/guest",
            "/visits",
            "/requests",
            "/requests/" + id,
            "/stays",
            "/stays/" + id,
            "/rooms",
            "/settings",
            "/guests",
            "/activity",
            "/calendar",
          ]) {
            const trial = await context.newPage();
            await context.setOffline(true);
            const offline = await trial.goto(origin + "/es" + suffix);
            assert(
              offline?.fromServiceWorker() && offline.status() === 503,
              suffix,
            );
            await expect(trial.getByRole("heading")).toHaveText("Sin conexión");
            await context.setOffline(false);
            await trial.close();
          }
          for (const suffix of [
            "/en/sign-in?next=/en",
            "/en/guest/verify?invalid=1",
            "/en/guest/return?capability=invalid",
            "/en/requests/review",
            "/en/assistants",
            "/en/oauth/consent",
            "/api/health",
            "/en/runs/" + id + "/status",
          ]) {
            const trial = await context.newPage();
            await context.setOffline(true);
            const failed = await trial.goto(origin + suffix).then(
              () => false,
              () => true,
            );
            assert(failed, suffix);
            await context.setOffline(false);
            const response = await trial.goto(origin + suffix);
            let request = response!.request();
            while (request.redirectedFrom())
              request = request.redirectedFrom()!;
            assert(!(await request.response())?.fromServiceWorker(), suffix);
            await trial.close();
          }
          assert.deepEqual(await page.evaluate(() => caches.keys()), []);
          assert.equal(writes, 1);
          console.log(
            "Both languages, all route shapes, sign-out, exclusions, no cache or replay",
          );
        } finally {
          await context.close();
        }
      }
    } finally {
      await h.close();
    }
    // A denied registration must leave the hydrated UI usable.
    const denied = await browser.newPage({ ignoreHTTPSErrors: true });
    await denied.addInitScript(() => {
      navigator.serviceWorker.register = async () => {
        document.documentElement.dataset.worker = "rejected";
        throw new DOMException("Storage denied", "SecurityError");
      };
    });
    await denied.goto(origin + "/es/sign-in");
    await expect(denied.locator("html")).toHaveAttribute(
      "data-worker",
      "rejected",
    );
    await denied.context().setOffline(true);
    await expect(denied.getByTestId("connection-notice")).not.toBeEmpty();
    await denied.context().setOffline(false);
    await expect(denied.getByTestId("connection-notice")).toBeEmpty();
    await denied.close();
    await lifecycle(browser);
    console.log("Worker update and scoped retirement passed");
  } finally {
    await browser.close();
  }
}
void main();
