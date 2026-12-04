import { expect, test } from "@playwright/test";
import { openHost } from "../../../test/e2e/host-helpers.ts";

// Shared Kannel tokens (docs/design/shared-tokens-plan.md, T7): the Studio declares none of its own,
// so the dark host set must reach the marker and the danger tone.

const SETS = [
  { theme: "dark", marker: "#f2c14e", color: "rgb(240, 154, 148)", background: "rgb(58, 28, 26)" },
  { theme: "light", marker: "#b7850f", color: "rgb(168, 50, 45)", background: "rgb(249, 227, 225)" },
] as const;

for (const set of SETS) {
  test(`Studio uses the ${set.theme} Kannel marker and danger tone at 1280 px`, async ({ page }) => {
    await page.setViewportSize({ width: 1280, height: 900 });
    const frame = await openHost(page, { app: "rehearsal-studio", host: "claude", theme: set.theme });
    await expect(frame.locator(".studio-shell")).toBeVisible();
    const probe = await frame.locator("body").evaluate((body) => {
      const el = document.createElement("span");
      el.className = "tone-danger";
      body.append(el);
      const style = getComputedStyle(el);
      const result = {
        marker: getComputedStyle(document.documentElement).getPropertyValue("--kannel-marker").trim().toLowerCase(),
        color: style.color,
        background: style.backgroundColor,
      };
      el.remove();
      return result;
    });
    expect(probe).toEqual({ marker: set.marker, color: set.color, background: set.background });
  });
}
