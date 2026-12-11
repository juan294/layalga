import type { Page } from "@playwright/test";

// Next 16.5 `next dev` renders its own `role="status"` indicator ("Rendering...")
// while a page compiles. A bare `getByRole("status")` then matches two elements
// and fails Playwright's strict mode on a cold run. Scope page-level lookups to
// the application's own status region.
export function pageStatus(page: Page) {
  return page.locator('[role="status"]:not([data-indicator-status])');
}
