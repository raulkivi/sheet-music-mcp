// COACH-07: after a take the score shows the take. The active part is emphasized, every note sung
// carries a shape (never color alone) and the cents of a note that was off, bars nobody graded
// are shaded, and the report and the score stay in step both ways.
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

/** The steady take on the Alto, stopped in bar 4 (a bar-2 stop would leave bar 2 tentative). */
async function takeDone(page: Page, width: number, extra: Record<string, string> = {}, stopAt = "Bar 4"): Promise<FrameLocator> {
  const frame = await openHost(page, { app: "rehearsal-studio", scenario: "studio-seeded", width: String(width), ...extra });
  await frame.getByRole("button", { name: "Add scores" }).click();
  await chooseScore(frame, /Ave verum current/);
  await frame.locator("#context-part").selectOption("P2");
  await frame.getByRole("tab", { name: "Coach", exact: true }).click();
  await expect(frame.locator("#coach-start")).toBeEnabled();
  await frame.locator("#coach-start").click();
  await expect(frame.locator("#coach-where")).toContainText(stopAt);
  await frame.locator("#coach-stop").click();
  await expect(frame.locator("#coach-report")).toBeVisible();
  return frame;
}

const noSidewaysScroll = async (page: Page) => {
  const app = page.frames().find((candidate) => candidate !== page.mainFrame())!;
  expect(await scrollsSideways(app)).toBe(false);
};

for (const size of SIZES) {
  test.describe(`Coach score marks at ${size.width} px`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize(size);
    });

    test("marks each note with a shape and its cents, emphasizes the Alto and shades the bar not reached", async ({ page }) => {
      const frame = await takeDone(page, size.width);
      const marks = frame.locator("#coach-score .coach-mark");
      await expect(marks.first()).toBeAttached();
      expect(await marks.count()).toBeGreaterThanOrEqual(6);

      // One shape per result, each different: color is never the only cue.
      const pairs = await marks.evaluateAll((nodes) =>
        nodes.map((node) => [node.getAttribute("data-result"), node.getAttribute("data-shape"), node.getAttribute("data-measure")]),
      );
      const shapeOf = new Map<string, Set<string>>();
      for (const [result, shape] of pairs) {
        if (!shapeOf.has(result!)) shapeOf.set(result!, new Set());
        shapeOf.get(result!)!.add(shape!);
      }
      expect(Object.fromEntries([...shapeOf].map(([result, shapes]) => [result, [...shapes]]))).toEqual({
        on_pitch: ["check"],
        sharp: ["up"],
        wrong_note: ["cross"],
        flat: ["down"],
        uncertain: ["question"],
      });

      // Accessible text on each mark; cents only above notes that were off.
      const wrong = frame.locator('#coach-score [data-mark-id="m2b3"]');
      await expect(wrong.locator("title")).toHaveText("Bar 2 beat 3: possibly wrong note, +70 cents");
      await expect(wrong.locator(".coach-mark-cents")).toHaveText("+70");
      await expect(frame.locator('#coach-score [data-mark-id="m1b1"] .coach-mark-cents')).toHaveCount(0);
      // The worst result of a note colors its head.
      await expect(frame.locator('#coach-score g.note[data-result="wrong_note"]')).toHaveCount(1);

      // The Alto's staff in every bar is emphasized; the other three are softened.
      await expect(frame.locator("#coach-score g.staff.my-part")).toHaveCount(4);
      await expect(frame.locator("#coach-score g.staff.dimmed")).toHaveCount(12);
      // Only bars without a graded note are shaded (bar 4 depends on when the stop lands).
      const graded = new Set(pairs.filter(([result]) => result !== "uncertain").map(([, , bar]) => bar));
      for (const bar of ["1", "2", "3"]) expect(graded.has(bar)).toBe(true);
      await expect(frame.locator("#coach-score .coach-shade")).toHaveCount(graded.has("4") ? 0 : 1);

      // The list of marked notes is the keyboard and screen-reader way to the marks.
      await expect(frame.locator("#coach-marks")).toBeVisible();
      await expect(frame.locator("#coach-marks-summary")).toHaveText(`Marked notes (${await marks.count()})`);

      // Cents labels keep at least 4.5:1 against the score panel.
      const ratio = await wrong.locator(".coach-mark-cents").evaluate((label) => {
        const rgb = (value: string) => (value.match(/\d+(\.\d+)?/g) ?? []).slice(0, 3).map(Number);
        const lum = ([r, g, b]: number[]) => {
          const [R, G, B] = [r!, g!, b!].map((c) => {
            const s = c / 255;
            return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
          });
          return 0.2126 * R! + 0.7152 * G! + 0.0722 * B!;
        };
        const panel = label.closest(".coach-score-panel")!;
        const fg = lum(rgb(getComputedStyle(label).fill));
        const bg = lum(rgb(getComputedStyle(panel).backgroundColor));
        return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
      });
      expect(ratio).toBeGreaterThanOrEqual(4.5);
      await noSidewaysScroll(page);
    });

    test("picking the top Where to work row rings its bar on the score", async ({ page }) => {
      const frame = await takeDone(page, size.width);
      const row = frame.locator("#coach-highlights li").first();
      await expect(row.locator("strong")).toHaveText("Alto, bar 2");
      await row.getByRole("link", { name: "Alto, bar 2: show on the score" }).click();
      const ring = frame.locator("#coach-score .coach-focus");
      await expect(ring).toHaveCount(1);
      await expect(ring).toHaveAttribute("data-measure", "2");
      await expect(row).toHaveAttribute("aria-current", "true");
      // The ringed bar was scrolled into view (on a phone the report is below the score).
      await expect(ring).toBeInViewport();
      await noSidewaysScroll(page);
    });

    test("picking a marked note selects its finding and says what was sung", async ({ page }) => {
      const frame = await takeDone(page, size.width);
      await frame.locator('#coach-score [data-mark-id="m2b3"]').click();
      await expect(frame.locator("#coach-highlights li").first()).toHaveAttribute("aria-current", "true");
      await expect(frame.locator('#coach-score [data-mark-id="m2b3"]')).toHaveClass(/selected/);
      await expect(frame.locator("#coach-where")).toHaveText("Bar 2 · beat 3 · expected B3 · sung +70 cents, about C4 (possibly wrong note)");

      // Bar 3's finding is tentative, so it lives in the Details: picking its note opens them.
      await frame.locator('#coach-score [data-mark-id="m3b1"]').click();
      await expect(frame.locator("#coach-details")).toHaveAttribute("open", "");
      await expect(frame.locator('#coach-findings li[data-finding-id="P2:3"]')).toHaveAttribute("aria-current", "true");
      await expect(frame.locator('#coach-highlights li[aria-current="true"]')).toHaveCount(0);
      await noSidewaysScroll(page);
    });

    test("the keyboard reaches the findings and the marked notes", async ({ page }) => {
      const frame = await takeDone(page, size.width);
      await frame.locator("#coach-highlights li a.finding-show").first().focus();
      await page.keyboard.press("Enter");
      await expect(frame.locator('#coach-score .coach-focus[data-measure="2"]')).toHaveCount(1);

      await frame.locator("#coach-marks-summary").focus();
      await page.keyboard.press("Enter");
      const item = frame.getByRole("button", { name: "Bar 3 beat 1: flat, −30 cents" });
      await item.focus();
      await page.keyboard.press("Enter");
      await expect(item).toHaveAttribute("aria-current", "true");
      await expect(item).toBeFocused();
      await expect(frame.locator('#coach-findings li[data-finding-id="P2:3"]')).toHaveAttribute("aria-current", "true");
      // The open list wraps on a phone.
      await noSidewaysScroll(page);
    });
  });
}

test("a take stopped early shades bar 4, which it never reached", async ({ page }) => {
  await page.setViewportSize({ width: 1360, height: 800 });
  // As in coach-coverage.spec.ts: the stop lands in bar 2 or 3.
  const frame = await takeDone(page, 1360, {}, "Bar 2");
  await expect(frame.locator("#coach-report-coverage")).toContainText("not reached");
  await expect(frame.locator('#coach-score .coach-shade[data-measure="4"]')).toHaveCount(1);
  await expect(frame.locator('#coach-score .coach-mark[data-measure="4"]')).toHaveCount(0);
});

test("without Verovio markup (placeholder server pages) the marks stay reachable as a list", async ({ page }) => {
  await page.setViewportSize({ width: 1360, height: 800 });
  const frame = await takeDone(page, 1360, { csp: "spec" });
  await expect(frame.locator("#coach-score svg[data-server-page]")).toBeVisible();
  await expect(frame.locator("#coach-score .coach-mark")).toHaveCount(0);
  await expect(frame.locator("#coach-marks")).toBeVisible();
  await frame.locator("#coach-marks-summary").click();
  await frame.getByRole("button", { name: "Bar 2 beat 3: possibly wrong note, +70 cents" }).click();
  await expect(frame.locator("#coach-highlights li").first()).toHaveAttribute("aria-current", "true");
});
