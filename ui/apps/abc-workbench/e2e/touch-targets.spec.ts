import { expect } from "@playwright/test";
import { touchTargetSpecs } from "../../../test/e2e/touch-targets.ts";

// Touch targets (docs/design/shared-tokens-plan.md, T10): 40 px on phones and touch hosts, 32 px with a pointer.
touchTargetSpecs({
  app: "abc-workbench",
  scenario: "abc-edit",
  ready: async (frame) => {
    await expect(frame.locator("#summary")).not.toHaveText("");
  },
});
