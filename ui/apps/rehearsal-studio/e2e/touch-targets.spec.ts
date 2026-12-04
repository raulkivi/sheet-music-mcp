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

// The Coach report after a take adds controls the seeded Studio does not show, such as the cents help button.
touchTargetSpecs({
  app: "rehearsal-studio",
  scenario: "studio-seeded",
  label: "Coach report",
  // The finding title link is the keyboard's way in; a tap anywhere on its row picks the finding too.
  allow: ["a.finding-show"],
  ready: async (frame) => {
    const picker = frame.locator("#library-select");
    await frame.getByRole("button", { name: "Add scores" }).click();
    if (await picker.isVisible()) {
      const option = picker.locator("option").filter({ hasText: /Ave verum current/ }).first();
      await picker.selectOption((await option.getAttribute("value")) ?? "");
    } else {
      await frame.getByRole("button", { name: /Ave verum current/ }).click();
    }
    await frame.locator("#context-part").selectOption("P2");
    await frame.getByRole("tab", { name: "Coach", exact: true }).click();
    await expect(frame.locator("#coach-start")).toBeEnabled();
    await frame.locator("#coach-start").click();
    await expect(frame.locator("#coach-where")).toContainText("Bar 4");
    await frame.locator("#coach-stop").click();
    await expect(frame.locator("#coach-cents-help-button")).toBeVisible();
  },
});
