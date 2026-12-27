import { expect } from "@playwright/test";
import { test } from "./helpers/household";

test("a connection hint leaves the current form alone and never repeats a write", async ({
  page,
  context,
  household,
}) => {
  await household.signIn(context);
  await page.goto("/en/settings");
  const form = page.getByTestId("household-policy-form");
  const field = form.locator("[name=maxFamiliesWithChildren]");
  await field.fill("2");
  const notice = page.getByTestId("connection-notice");
  let writes = 0;
  page.on("request", (r) => {
    if (r.method() === "POST") writes++;
  });
  await context.setOffline(true);
  await expect(notice).toContainText("Connection lost");
  await context.setOffline(false);
  await expect(notice).toBeEmpty();
  await expect(field).toHaveValue("2");
  expect(writes).toBe(0);
  // A stale event must not disable a reachable server.
  await page.evaluate(() => window.dispatchEvent(new Event("offline")));
  await expect(notice).toContainText("Keep this page open");
  await form.getByRole("button", { name: "Save household rules" }).click();
  await expect(form.getByRole("status")).toContainText("Household rules saved");
  await page.evaluate(() => window.dispatchEvent(new Event("online")));
  await expect(notice).toBeEmpty();
  expect(writes).toBe(1);
});
for (const outcome of ["success", "interruption"]) {
  test(`a slow save keeps an independent check available until ${outcome}`, async ({
    page,
    context,
    household,
  }) => {
    test.setTimeout(60_000);
    await household.signIn(context);
    await page.goto("/en/settings");
    const form = page.getByTestId("household-policy-form");
    const button = form.getByRole("button", { name: "Save household rules" });
    const field = form.locator("[name=maxFamiliesWithChildren]");
    await field.fill("2");
    const held = Promise.withResolvers<void>();
    let writes = 0;
    await page.route("**/en/settings", async (route) => {
      if (route.request().method() !== "POST") return route.continue();
      writes++;
      await held.promise;
      return outcome === "success"
        ? route.continue()
        : route.abort("connectionreset");
    });
    try {
      await button.click();
      await expect(form.getByText(/Still waiting/)).toBeVisible({
        timeout: 15_000,
      });
      const check = form.getByRole("link");
      await expect(check).toHaveAttribute("target", "_blank");
      await expect(check).toHaveAttribute("href", "/en/settings");
      await expect(form.getByRole("button").first()).toBeDisabled();
      await expect(field).not.toBeEditable();
      await expect(form.locator("[name=petsTogetherAllowed]")).toBeDisabled();
      await form.evaluate((f) => (f as HTMLFormElement).requestSubmit());
      await expect(field).toHaveValue("2");
      expect(writes).toBe(1);
    } finally {
      held.resolve();
    }
    if (outcome === "success") {
      await expect(form.getByRole("status")).toContainText(
        "Household rules saved",
      );
    } else {
      await expect(form.getByRole("alert")).toContainText("could not confirm");
      await expect(field).toHaveValue("2");
      await expect(button).toBeEnabled();
      await expect(field).toBeEditable();
    }
    await expect(form.getByText(/Still waiting/)).toHaveCount(0);
    expect(writes).toBe(1);
  });
}

test("the household form can still save once before hydration", async ({
  page,
  context,
  household,
}) => {
  await household.signIn(context);
  const ready = Promise.withResolvers<void>();
  await page.route(/\/_next\/static\/.*\.js(\?.*)?$/, async (route) => {
    await ready.promise;
    await route.continue();
  });
  let saves = 0;
  page.on("request", (r) => {
    if (r.method() === "POST") saves++;
  });
  await page.goto("/en/settings", { waitUntil: "commit" });
  const form = page.getByTestId("household-policy-form");
  try {
    await form
      .locator("[name=maxFamiliesWithChildren]")
      .fill("3", { timeout: 15000 });
    await form
      .getByRole("button", { name: "Save household rules" })
      .click({ noWaitAfter: true });
  } finally {
    ready.resolve();
  }
  await expect(form.locator("[name=expectedVersion]")).toHaveValue("2", {
    timeout: 15000,
  });
  await page.goto("/en/settings");
  await expect(form.locator("[name=maxFamiliesWithChildren]")).toHaveValue("3");
  await expect(form.locator("[name=expectedVersion]")).toHaveValue("2");
  expect(saves).toBe(1);
});
