import { expect, test } from "@playwright/test";
import { openHost } from "../../../test/e2e/host-helpers.ts";

// Shared chrome (docs/design/shared-tokens-plan.md, T8; D6): the kit's tricolor bar is the first
// element in body, 3 px tall, and its white band follows the theme.

test("the tricolor bar is the first child of body and 3 px tall", async ({ page }) => {
  const frame = await openHost(page, { app: "recognition-review" });
  const first = frame.locator("body > :first-child");
  await expect(first).toHaveClass(/\bkannel-tricolor\b/);
  await expect(first).toHaveAttribute("aria-hidden", "true");
  await expect(first).toBeVisible();
  expect(await first.evaluate((el) => getComputedStyle(el).height)).toBe("3px");
});

test("the white band follows the dark theme", async ({ page }) => {
  const frame = await openHost(page, { app: "recognition-review", theme: "dark" });
  const bar = frame.locator(".kannel-tricolor");
  await expect(bar).toBeVisible();
  const image = await bar.evaluate((el) => getComputedStyle(el).backgroundImage);
  expect(image).toContain("rgb(16, 18, 23)");
});
