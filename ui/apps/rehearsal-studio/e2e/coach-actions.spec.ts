// COACH-08, -09: each action appears once per finding, and each Coach state has exactly one filled
// button, the one primaryAction() names.
import { expect, test, type FrameLocator, type Page } from "@playwright/test";
import { openHost } from "../../../test/e2e/host-helpers.ts";
import type { StudioFinding } from "../findings.ts";
import { primaryAction } from "../primaryAction.ts";

const SIZES = [
  { width: 1360, height: 800 },
  { width: 390, height: 844 },
];

async function chooseScore(frame: FrameLocator, name: RegExp): Promise<void> {
  const picker = frame.locator("#library-select");
  if (await picker.isVisible()) {
    const option = picker.locator("option").filter({ hasText: name }).first();
    await picker.selectOption((await option.getAttribute("value")) ?? "");
    return;
  }
  await frame.getByRole("button", { name }).click();
}

async function readyCoach(page: Page, width: number): Promise<FrameLocator> {
  const frame = await openHost(page, { app: "rehearsal-studio", scenario: "studio-seeded", width: String(width) });
  await frame.getByRole("tab", { name: "Library", exact: true }).click();
  await frame.getByRole("button", { name: "Add scores" }).click();
  await chooseScore(frame, /Ave verum current/);
  await frame.locator("#context-part").selectOption("P2");
  await frame.getByRole("tab", { name: "Coach", exact: true }).click();
  await expect(frame.locator("#coach-start")).toBeEnabled();
  return frame;
}

// The steady take stopped in bar 4: the Alto's one actionable finding (+51 cents over 2 notes).
const BAR_2: StudioFinding = {
  id: "P2:2",
  part: "P2",
  partName: "Alto",
  barStart: 2,
  barEnd: 2,
  deviationCents: 51,
  status: "sharp",
  result: "wrong_note",
  evidence: { count: 2, unit: "note" },
  tentative: false,
};

for (const size of SIZES) {
  test.describe(`Coach actions at ${size.width} px`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize(size);
    });

    test("one finding has one Loop, one Slow and one Ask Kratt button", async ({ page }) => {
      const frame = await readyCoach(page, size.width);
      await frame.locator("#coach-start").click();
      await expect(frame.locator("#coach-where")).toContainText("Bar 4");
      await frame.locator("#coach-stop").click();
      await expect(frame.locator("#coach-report")).toBeVisible();
      const report = frame.locator("#coach-report");
      await expect(report.getByRole("button", { name: /^Loop bar 2$/ })).toHaveCount(1);
      await expect(report.getByRole("button", { name: /^Slow bar 2 / })).toHaveCount(1);
      await expect(report.getByRole("button", { name: /^Ask Kratt about Alto, bar 2$/ })).toHaveCount(1);
      // The details keep the evidence and no buttons.
      const details = frame.locator("#coach-details");
      await expect(details.locator("button")).toHaveCount(0);
      await expect(details).not.toHaveAttribute("open", "");
    });

    test("each state has exactly one filled button, the one primaryAction() names", async ({ page }) => {
      const frame = await readyCoach(page, size.width);
      const filled = frame.locator("#panel-coach button.primary:visible");

      await expect(filled).toHaveCount(1);
      await expect(filled).toHaveAccessibleName(primaryAction("idle", []).name);

      await frame.locator("#coach-start").click();
      await expect(frame.locator("#coach-where")).toContainText("Bar 4");
      await expect(filled).toHaveCount(1);
      await expect(filled).toHaveAccessibleName(primaryAction("listening", []).name);

      await frame.locator("#coach-stop").click();
      await expect(frame.locator("#coach-report")).toBeVisible();
      await expect(filled).toHaveCount(1);
      await expect(filled).toHaveAccessibleName(primaryAction("report", [BAR_2]).name);
      // Try again is still there, as a secondary button.
      await expect(frame.getByRole("button", { name: "Try again" })).not.toHaveClass(/primary/);

      await filled.click();
      await expect(frame.getByRole("tab", { name: "Practice" })).toHaveAttribute("aria-selected", "true");
      await expect(frame.locator("#context-bars")).toHaveText("Bar 2");
    });
  });
}
