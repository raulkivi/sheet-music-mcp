import { expect } from "@playwright/test";
import { touchTargetSpecs } from "../../../test/e2e/touch-targets.ts";

// Touch targets (docs/design/shared-tokens-plan.md, T10): 40 px on phones and touch hosts, 32 px with a pointer.
touchTargetSpecs({
  app: "rehearsal-studio",
  scenario: "studio-seeded",
  ready: async (frame) => {
    await expect(frame.locator("#studio-shell")).toBeVisible();
  },
});
