// COACH-15: one wording and number style in the Coach report: "bar", "N %", one minus sign, one
// level for the summary's sections, the unit "cents" explained, and no developer wording.
import { expect, test, type FrameLocator, type Page } from "@playwright/test";
import { openHost } from "../../../test/e2e/host-helpers.ts";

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

async function takeReport(page: Page, width: number): Promise<FrameLocator> {
  const frame = await openHost(page, { app: "rehearsal-studio", scenario: "studio-seeded", width: String(width) });
  await frame.getByRole("button", { name: "Add scores" }).click();
  await chooseScore(frame, /Ave verum current/);
  await frame.locator("#context-part").selectOption("P2");
  await frame.getByRole("tab", { name: "Coach", exact: true }).click();
  await frame.locator("#coach-start").click();
  await expect(frame.locator("#coach-where")).toContainText("Bar 4");
  await frame.locator("#coach-stop").click();
  await expect(frame.locator("#coach-report")).toBeVisible();
  return frame;
}

for (const size of SIZES) {
  test.describe(`Coach wording at ${size.width} px`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize(size);
    });

    test("the Studio's own text says bar, never m., and writes percent as N %", async ({ page }) => {
      const frame = await takeReport(page, size.width);
      const text = (await frame.locator("#panel-coach").innerText()).replace(/\s+/g, " ");
      // Where to work and the details come from the view model: bar, never the server's "m.".
      const own = await frame.locator("#coach-heat, #coach-highlights, #coach-findings, #coach-report-avg, #coach-report-coverage").allInnerTexts();
      expect(own.join(" ")).not.toMatch(/\bm\.\s?\d/);
      expect(own.join(" ")).toMatch(/bars? \d/i);
      expect(text).not.toMatch(/\d%/);
      expect(text).toMatch(/\d+ %/);
    });

    test("one minus sign in the report and on the score marks, never a hyphen before a number", async ({ page }) => {
      const frame = await takeReport(page, size.width);
      const report = (await frame.locator("#coach-report").innerText()).replace(/\s+/g, " ");
      expect(report).toContain("−30 cents");
      expect(report).not.toMatch(/(^|[\s(])-\d/);
      const marks = await frame.locator(".coach-mark-cents").allTextContents();
      expect(marks.length).toBeGreaterThan(0);
      for (const label of marks) expect(label).not.toMatch(/^-/);
      expect(marks.some((label) => label.startsWith("−"))).toBe(true);
    });

    test("the summary's sections share one heading level and style", async ({ page }) => {
      const frame = await takeReport(page, size.width);
      const titles = frame.locator("#coach-report .coach-section-title");
      await expect(titles).toHaveText(["Where to work", "Accuracy by bar", "Notes by result", "Details"]);
      const looks = await titles.evaluateAll((nodes) =>
        nodes.map((node) => {
          const style = getComputedStyle(node);
          return [style.fontSize, style.fontWeight, style.fontFamily, style.color].join("|");
        }),
      );
      expect(new Set(looks).size).toBe(1);
      // The three headings are real headings of one level; Details is the disclosure's summary.
      const levels = await frame.locator("#coach-report h5.coach-section-title").count();
      expect(levels).toBe(3);
      await expect(frame.locator("#coach-report summary.coach-section-title")).toHaveText("Details");
    });

    test("finding titles in Where to work and Details look the same", async ({ page }) => {
      const frame = await takeReport(page, size.width);
      await frame.locator("#coach-details summary").click();
      const looks = await frame.locator("#coach-highlights li strong, #coach-findings li strong").evaluateAll((nodes) =>
        nodes.map((node) => {
          const style = getComputedStyle(node);
          return [style.fontSize, style.fontWeight, style.fontFamily].join("|");
        }),
      );
      expect(looks.length).toBeGreaterThan(1);
      expect(new Set(looks).size).toBe(1);
    });

    test("cents are explained by a control that works from the keyboard", async ({ page }) => {
      const frame = await takeReport(page, size.width);
      const help = frame.getByRole("button", { name: "What are cents?" });
      await expect(help).toBeVisible();
      await expect(help).toHaveAttribute("aria-expanded", "false");
      const text = frame.locator("#coach-cents-help");
      await expect(text).toBeHidden();
      await help.focus();
      await page.keyboard.press("Enter");
      await expect(help).toHaveAttribute("aria-expanded", "true");
      await expect(text).toBeVisible();
      await expect(text).toHaveText("100 cents = one semitone");
      await page.keyboard.press("Space");
      await expect(text).toBeHidden();
    });

    test("Tab alone reaches the cents help", async ({ page }) => {
      const frame = await takeReport(page, size.width);
      await frame.locator("#coach-start").focus();
      const help = frame.locator("#coach-cents-help-button");
      let reached = false;
      for (let presses = 0; presses < 30 && !reached; presses += 1) {
        await page.keyboard.press("Tab");
        reached = await help.evaluate((button) => button.ownerDocument.activeElement === button);
      }
      expect(reached).toBe(true);
    });
  });
}

test("a disconnected Studio speaks to the singer, not about workflow operations", async ({ page }) => {
  const frame = await openHost(page, { app: "rehearsal-studio", scenario: "studio-health-error" });
  await frame.getByRole("tab", { name: "Setup" }).click();
  const text = await frame.locator("body").innerText();
  expect(text).not.toMatch(/workflow operation/i);
  expect(text).not.toMatch(/Studio host/);
  await expect(frame.locator("#setup-summary")).toContainText("Studio is not connected. Open Setup for details.");
});
