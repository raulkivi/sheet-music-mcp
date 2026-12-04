import { expect } from "@playwright/test";
import { touchTargetSpecs } from "../../../test/e2e/touch-targets.ts";

// Touch targets (docs/design/shared-tokens-plan.md, T10): 40 px on phones and touch hosts, 32 px with a pointer.
touchTargetSpecs({
  app: "diff-viewer",
  scenario: "diff",
  ready: async (frame) => {
    await expect(frame.locator("#pane-target > svg").first()).toBeVisible();
  },
});
