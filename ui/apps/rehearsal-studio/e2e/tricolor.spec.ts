import { expect, test } from "@playwright/test";
import { openHost } from "../../../test/e2e/host-helpers.ts";

// Shared chrome (docs/design/shared-tokens-plan.md, T8; D6): the Studio's tricolor bar sits above
// its header, not inside it, and its white band follows the theme.

test("the tricolor bar is the first child of body, above the header, 3 px tall", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const frame = await openHost(page, { app: "rehearsal-studio", host: "claude" });
  const first = frame.locator("body > :first-child");
  await expect(first).toHaveClass(/\bkannel-tricolor\b/);
  await expect(first).toHaveAttribute("aria-hidden", "true");
  await expect(first).toBeVisible();
  expect(await first.evaluate((el) => getComputedStyle(el).height)).toBe("3px");
  await expect(frame.locator(".studio-header")).toBeVisible();
});

test("the white band follows the dark theme", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const frame = await openHost(page, { app: "rehearsal-studio", host: "claude", theme: "dark" });
  const bar = frame.locator(".kannel-tricolor");
  await expect(bar).toBeVisible();
  const image = await bar.evaluate((el) => getComputedStyle(el).backgroundImage);
  expect(image).toContain("rgb(16, 18, 23)");
});
