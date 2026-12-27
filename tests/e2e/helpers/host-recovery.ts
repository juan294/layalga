import {
  expect,
  type Locator,
  type Page,
  type Request,
} from "@playwright/test";
import en from "../../../messages/en.json" with { type: "json" };

/** Check the same form before the server sees it, then after a durable write. */
export async function checkHostRecovery(
  page: Page,
  form: Locator,
  checks: {
    stored(saved: boolean): Promise<void>;
    draft?(): Promise<void>;
    pending?(): Promise<void>;
    fresh(view: Page, saved: boolean): Promise<void>;
    month?: string;
    redirect?: boolean;
  },
) {
  const context = page.context();
  const notice = page.getByTestId("connection-notice");
  const button = form.locator('button[type="submit"]');
  const alert = form.getByRole("alert");
  const url = page.url();
  const current = new URL(url);
  const target = checks.month
    ? `${current.pathname}?month=${checks.month}`
    : current.pathname;
  let writes = 0;
  function count(request: Request) {
    if (request.method() === "POST" && request.headers()["next-action"])
      writes++;
  }
  page.on("request", count);
  for (const saved of [false, true]) {
    if (saved) {
      // The response must never reach the browser. Observe the commit first.
      await page.route(
        url,
        async (route) => {
          if (route.request().method() !== "POST") return route.continue();
          try {
            await checks.pending?.();
            const response = await route.fetch({ maxRedirects: 0 });
            if (checks.redirect) {
              expect(response.headers()["x-action-redirect"]).toContain(
                "/runs/",
              );
            } else {
              expect(response.status()).toBe(200);
            }
            await checks.stored(true);
          } finally {
            await route.abort("connectionreset");
          }
        },
        { times: 1 },
      );
    } else {
      await context.setOffline(true);
      await expect(notice).toContainText(en.Connection.offline);
    }
    const failed = page.waitForEvent("requestfailed", {
      predicate: (request) =>
        request.method() === "POST" &&
        Boolean(request.headers()["next-action"]),
    });
    try {
      await button.click();
      await failed;
      await expect(alert).toContainText(en.Connection.unknown, {
        timeout: 30_000,
      });
      await expect(alert).toContainText(
        current.pathname.endsWith("/rooms")
          ? en.Connection.rooms
          : en.Connection.settings,
      );
      await checks.draft?.();
      if (saved) {
        expect(await page.evaluate(() => navigator.onLine)).toBe(true);
        await context.setOffline(true);
        await expect(notice).toContainText(en.Connection.offline);
      }
    } finally {
      await context.setOffline(false);
    }
    await expect(notice).toBeEmpty();
    const check = alert.getByRole("link", { name: en.Connection.check });
    await expect(check).toHaveAttribute("target", "_blank");
    const opened = context.waitForEvent("page");
    await check.click();
    const view = await opened;
    try {
      await expect(view).toHaveURL(target);
      await checks.fresh(view, saved);
    } finally {
      await view.close();
    }
    await checks.draft?.();
    await checks.stored(saved);
    expect(writes).toBe(saved ? 2 : 1);
    if (!saved && (await button.isDisabled())) await page.reload();
  }
  page.off("request", count);
}
