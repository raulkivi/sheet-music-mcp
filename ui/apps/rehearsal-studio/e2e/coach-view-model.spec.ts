// COACH-01, -02, -04, -05: the Coach report renders one view model at desktop and phone width:
// the share of notes on pitch, labeled cents, sample counts, the marked tempo and the title.
import { expect, test, type FrameLocator, type Page } from "@playwright/test";
import { openHost } from "../../../test/e2e/host-helpers.ts";
import { scrollsSideways } from "../../../test/e2e/layout.ts";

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

/** A steady take sung up to bar 4, so bar 2 has both of its notes (+32 and +70 cents). */
async function takeReport(page: Page, width: number): Promise<FrameLocator> {
  const frame = await openHost(page, { app: "rehearsal-studio", scenario: "studio-seeded", width: String(width) });
  await frame.getByRole("tab", { name: "Library", exact: true }).click();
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
  test.describe(`Coach view model at ${size.width} px`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize(size);
    });

    test("heading: library name first, printed title explained, marked tempo with its change", async ({ page }) => {
      const frame = await takeReport(page, size.width);
      await expect(frame.locator("#coach-score-title")).toHaveText("Ave verum current");
      await expect(frame.locator("#coach-score-subtitle")).toHaveText("Printed title: Practice SATB");
      await expect(frame.locator("#coach-session-label")).toHaveText(
        "Alto · 4 bars · quarter = 90, then 120 from bar 3",
      );
    });

    test("summary leads with notes on pitch; cents say what they measure; no confidence figure", async ({ page }) => {
      const frame = await takeReport(page, size.width);
      await expect(frame.locator("#coach-report-avg")).toHaveText(
        /^\d+ % of notes on pitch \(\d+ of \d+ graded notes within 25 cents\)$/,
      );
      const bar2 = frame.locator("#coach-heat li").filter({ hasText: /^Bar 2,/ });
      await expect(bar2).toHaveText("Bar 2, Possibly wrong note, bar average +51 cents · 2 notes");
      await expect(bar2).toHaveClass(/tone-danger/);
      await expect(frame.locator("#panel-coach")).not.toContainText(/confidence/i);
    });

    test("findings: the actionable one first, a one-note finding tentative and neutral", async ({ page }) => {
      const frame = await takeReport(page, size.width);
      const rows = frame.locator("#coach-findings li");
      const first = rows.first();
      await expect(first.locator("strong")).toHaveText("Alto, bar 2");
      await expect(first.locator("strong + span")).toHaveText(
        "Possibly wrong note · bar average +51 cents · based on 2 notes",
      );
      await expect(first).toHaveAttribute("data-tentative", "false");
      const tentative = rows.filter({ hasText: "Alto, bar 3" });
      await expect(tentative).toHaveAttribute("data-tentative", "true");
      await expect(tentative).toHaveAttribute("data-tone", "neutral");
      await expect(tentative).toContainText("Possibly flat · bar average −30 cents · based on 1 note, too few to be sure");
    });

    test("slow-down names its marked base tempo and the resulting tempo", async ({ page }) => {
      const frame = await takeReport(page, size.width);
      const slow = frame.locator("#coach-highlights li").first().locator('[data-finding-action="slow"]');
      await expect(slow).toHaveText("Slow to 65 % of quarter = 90");
      await expect(slow).toHaveAccessibleName("Slow bar 2 to 65 % of quarter = 90 (quarter = 59)");
      // The tentative bar 3 is not actionable: it only appears in the details, without buttons.
      const bar3 = frame.locator("#coach-findings li").filter({ hasText: "Alto, bar 3" });
      await expect(bar3.locator("button")).toHaveCount(0);
      await expect(frame.locator("#coach-highlights li").filter({ hasText: "Alto, bar 3" })).toHaveCount(0);
    });

    test("the library shows the same take measure as the summary", async ({ page }) => {
      const frame = await takeReport(page, size.width);
      const summary = (await frame.locator("#coach-report-avg").textContent()) ?? "";
      const percent = /^(\d+) % of notes on pitch/.exec(summary)![1];
      await frame.getByRole("tab", { name: "Library", exact: true }).click();
      const line = `last take ${percent} % on pitch`;
      if (size.width >= 1100) {
        await expect(frame.locator("#library-scores")).toContainText(line);
      } else {
        await expect(
          frame.locator("#library-select option").filter({ hasText: /Ave verum current/ }),
        ).toContainText(line);
      }
    });

    test("the report has no sideways scroll", async ({ page }) => {
      await takeReport(page, size.width);
      const app = page.frames().find((candidate) => candidate !== page.mainFrame())!;
      expect(await scrollsSideways(app)).toBe(false);
    });
  });
}
