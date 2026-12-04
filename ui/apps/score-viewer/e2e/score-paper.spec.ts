import { expect, test } from "@playwright/test";
import { openHost } from "../../../test/e2e/host-helpers.ts";
import { paintOf, PAPER } from "../../../test/e2e/paper.ts";

// Score paper (docs/design/shared-tokens-plan.md, T9): the score is white with dark ink in both themes.

for (const theme of ["dark", "light"] as const) {
  test(`the score is dark ink on white paper in the ${theme} theme`, async ({ page }) => {
    const frame = await openHost(page, { host: "claude", theme });
    await expect(frame.locator("#score svg").first()).toBeVisible();
    expect(await paintOf(frame.locator("#score"))).toEqual(PAPER);
    expect(await frame.locator("#score svg.definition-scale").first().evaluate((el) => getComputedStyle(el).color)).toBe(PAPER.color);
  });
}
