import { expect, test } from "@playwright/test";
import { GOLD, paintOf, PAPER } from "../../../test/e2e/paper.ts";
import { PlayerFrame } from "./player-frame.ts";

// Score paper (docs/design/shared-tokens-plan.md, T9): white with dark ink and a gold playhead in dark.

test("the score is on white paper and the playhead is light gold in the dark theme", async ({ page }) => {
  const player = await PlayerFrame.ready(page, { host: "claude", theme: "dark" });
  const score = player.content.locator("#score");
  expect(await paintOf(score)).toEqual(PAPER);
  const note = score.locator(".note").first();
  await note.evaluate((el) => el.classList.add("playing"));
  expect(await note.evaluate((el) => getComputedStyle(el).color)).toBe(GOLD);
});

test("the score is on white paper in the light theme", async ({ page }) => {
  const player = await PlayerFrame.ready(page, { host: "claude", theme: "light" });
  expect(await paintOf(player.content.locator("#score"))).toEqual(PAPER);
});
