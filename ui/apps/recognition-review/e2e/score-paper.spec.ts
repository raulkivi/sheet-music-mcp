import { expect, test } from "@playwright/test";
import { paintOf, PAPER } from "../../../test/e2e/paper.ts";
import { ReviewFrame } from "./review-frame.ts";

// Score paper (docs/design/shared-tokens-plan.md, T9): the recognized score is on white paper in dark.

test("the recognized score is dark ink on white paper in the dark theme", async ({ page }) => {
  const review = await ReviewFrame.open(page, { host: "claude", theme: "dark" });
  await review.drawn();
  expect(await paintOf(review.score())).toEqual(PAPER);
});
