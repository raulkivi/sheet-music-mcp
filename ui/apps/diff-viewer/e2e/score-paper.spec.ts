import { expect, test } from "@playwright/test";
import { paintOf, PAPER } from "../../../test/e2e/paper.ts";
import { DiffViewerFrame } from "./diff-frame.ts";

// Score paper (docs/design/shared-tokens-plan.md, T9): both panes are on white paper in dark.

test("both score panes are dark ink on white paper in the dark theme", async ({ page }) => {
  const diff = await DiffViewerFrame.open(page, { host: "claude", theme: "dark" });
  await diff.scoresDrawn();
  for (const which of ["reference", "target"] as const) expect(await paintOf(diff.pane(which))).toEqual(PAPER);
});
