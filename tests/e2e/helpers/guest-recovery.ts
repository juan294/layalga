import { expect, type Page, type Request } from "@playwright/test";
import en from "../../../messages/en.json" with { type: "json" };

/** Reconnect without retrying, then let the guest explicitly read the saved state. */
export async function checkGuestPost(
  page: Page,
  buttonId: string,
  {
    afterCommit,
    beforeRetry,
    verify,
  }: {
    afterCommit: () => Promise<void>;
    beforeRetry?: () => Promise<void>;
    verify: (fresh: Page, committed: boolean) => Promise<void>;
  },
) {
  const context = page.context();
  const button = page.getByTestId(buttonId);
  const notice = page.getByTestId("connection-notice");
  const alert = page
    .getByRole("alert")
    .filter({ hasText: en.Connection.unknown });
  let posts = 0;
  const count = (request: Request) => {
    if (request.method() === "POST" && request.url() === page.url()) posts++;
  };
  page.on("request", count);
  for (const committed of [false, true]) {
    let dropped = false;
    if (committed) {
      await page.route(
        page.url(),
        async (route) => {
          try {
            const response = await route.fetch({ maxRedirects: 0 });
            expect(response.headers()["x-action-redirect"]).toBeTruthy();
            await afterCommit();
            dropped = true;
          } finally {
            await route.abort("connectionreset");
          }
        },
        { times: 1 },
      );
    } else {
      await context.setOffline(true);
      await expect(notice).toHaveText(en.Connection.offline);
    }
    await button.click();
    if (committed)
      await expect.poll(() => dropped, { timeout: 35_000 }).toBe(true);
    await expect(alert).toBeVisible({ timeout: 30_000 });
    await expect(alert).toContainText(
      buttonId.startsWith("guest-email")
        ? en.Connection.email
        : en.Connection.invitation,
    );
    expect(posts).toBe(committed ? 2 : 1);
    if (committed) {
      expect(await page.evaluate(() => navigator.onLine)).toBe(true);
      await context.setOffline(true);
      await expect(notice).toHaveText(en.Connection.offline);
    }
    await context.setOffline(false);
    await expect(notice).toBeEmpty();
    await expect(alert).toBeVisible();
    const opened = context.waitForEvent("page");
    await alert.getByRole("link", { name: en.Connection.check }).click();
    const fresh = await opened;
    try {
      await verify(fresh, committed);
    } finally {
      await fresh.close();
    }
    await expect(alert).toBeVisible();
    if (!committed) await beforeRetry?.();
    expect(posts).toBe(committed ? 2 : 1);
  }
  page.off("request", count);
}
