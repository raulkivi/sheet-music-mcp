import { expect, test } from "@playwright/test";
import { CoachFrame } from "../../../test/e2e/coach-frame.ts";
import { GOLD, paintOf, PAPER } from "../../../test/e2e/paper.ts";

// Score paper (docs/design/shared-tokens-plan.md, T9): white with dark ink and a gold cursor in dark.

test("the score stage is on white paper and the cursor is light gold in the dark theme", async ({ page }) => {
  const coach = await CoachFrame.open(page, { host: "claude", theme: "dark" });
  await coach.ready();
  expect(await paintOf(coach.content.locator("#score-wrap"))).toEqual(PAPER);
  expect(await coach.content.locator("#cursor").evaluate((el) => getComputedStyle(el).backgroundColor)).toBe(GOLD);
});

test("the score stage is on white paper in the light theme", async ({ page }) => {
  const coach = await CoachFrame.open(page, { host: "claude", theme: "light" });
  await coach.ready();
  expect(await paintOf(coach.content.locator("#score-wrap"))).toEqual(PAPER);
});
