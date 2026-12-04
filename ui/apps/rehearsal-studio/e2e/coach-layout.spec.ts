// COACH-12, -13, -14: the Coach report's layout. The Microphone label sits on its radios' baseline,
// the status pill sits with the start and stop controls, the summary leads with coverage, result
// counts and the top finding, the result bars are drawn, and the panel has one title.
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

async function openCoach(page: Page, width: number): Promise<FrameLocator> {
  const frame = await openHost(page, { app: "rehearsal-studio", scenario: "studio-seeded", width: String(width) });
  await frame.getByRole("button", { name: "Add scores" }).click();
  await chooseScore(frame, /Ave verum current/);
  await frame.locator("#context-part").selectOption("P2");
  await frame.getByRole("tab", { name: "Coach", exact: true }).click();
  await expect(frame.locator("#coach-start")).toBeEnabled();
  return frame;
}

async function takeReport(page: Page, width: number): Promise<FrameLocator> {
  const frame = await openCoach(page, width);
  await frame.locator("#coach-start").click();
  await expect(frame.locator("#coach-where")).toContainText("Bar 4");
  await frame.locator("#coach-stop").click();
  await expect(frame.locator("#coach-report")).toBeVisible();
  return frame;
}

async function box(locator: ReturnType<FrameLocator["locator"]>) {
  const found = await locator.boundingBox();
  if (found === null) throw new Error("element has no box");
  return found;
}

const centerY = (b: { y: number; height: number }) => b.y + b.height / 2;

for (const size of SIZES) {
  test.describe(`Coach layout at ${size.width} px`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize(size);
    });

    test("the Microphone label shares a line with its radio buttons", async ({ page }) => {
      const frame = await openCoach(page, size.width);
      const label = await box(frame.locator("#coach-mic-label"));
      const radio = await box(frame.locator("#coach-mic-server"));
      const text = await box(frame.locator("#coach-mic-server + span"));
      expect(Math.abs(centerY(label) - centerY(radio))).toBeLessThanOrEqual(2);
      expect(Math.abs(centerY(label) - centerY(text))).toBeLessThanOrEqual(2);
      // Still one named group for assistive technology.
      await expect(frame.getByRole("radiogroup", { name: "Microphone" })).toBeVisible();
    });

    test("the status pill sits with the start and stop controls", async ({ page }) => {
      const frame = await openCoach(page, size.width);
      const toolbar = frame.getByRole("toolbar", { name: "Session controls" });
      await expect(toolbar.locator("#coach-listen-badge")).toBeVisible();
      const pill = await box(frame.locator("#coach-listen-badge"));
      const stop = await box(frame.locator("#coach-stop"));
      // Same row as the stop button, right after it.
      expect(Math.abs(centerY(pill) - centerY(stop))).toBeLessThanOrEqual(8);
      expect(pill.x).toBeGreaterThan(stop.x);
    });

    test("one title: no 'Coach a take' card heading under the page's Coach title", async ({ page }) => {
      const frame = await takeReport(page, size.width);
      await expect(frame.locator("#panel-coach").getByRole("heading", { name: /^Coach/ })).toHaveCount(0);
      await expect(frame.getByRole("heading", { name: /^Coach/ })).toHaveCount(1);
      // The card header carries the take's details from the view model.
      await expect(frame.locator("#coach-session-label")).toHaveText("Alto · 4 bars · quarter = 90, then 120 from bar 3");
    });

    test("the result bars are drawn in proportion", async ({ page }) => {
      const frame = await takeReport(page, size.width);
      const fills = frame.locator("#coach-histogram .fill");
      await expect(fills).toHaveCount(5);
      const sizes = await fills.evaluateAll((nodes) =>
        nodes.map((node) => ({ width: node.getBoundingClientRect().width, height: node.getBoundingClientRect().height })),
      );
      // On pitch 3 of 7 graded and sound-bearing results: nonzero and taller than 4 px; No sound is 0.
      expect(sizes[0]!.width).toBeGreaterThan(10);
      expect(sizes[0]!.height).toBeGreaterThanOrEqual(6);
      expect(sizes[0]!.width).toBeGreaterThan(sizes[2]!.width);
      expect(sizes[4]!.width).toBe(0);
      const track = await box(frame.locator("#coach-histogram .track").first());
      expect(track.width).toBeGreaterThan(40);
    });

    test("the summary leads with coverage, the share on pitch, the top finding, then the detail", async ({ page }) => {
      const frame = await takeReport(page, size.width);
      const y = async (selector: string) => (await box(frame.locator(selector).first())).y;
      const coverage = await y("#coach-report-coverage");
      const measure = await y("#coach-report-avg");
      const work = await y("#coach-highlights li");
      const heat = await y("#coach-heat");
      const histogram = await y("#coach-histogram");
      const details = await y("#coach-details");
      expect(coverage).toBeLessThan(measure);
      expect(measure).toBeLessThan(work);
      expect(work).toBeLessThan(heat);
      expect(heat).toBeLessThan(histogram);
      expect(histogram).toBeLessThan(details);
    });

    test("no sideways scroll after a take", async ({ page }) => {
      await takeReport(page, size.width);
      const app = page.frames().find((candidate) => candidate !== page.mainFrame())!;
      expect(await scrollsSideways(app)).toBe(false);
    });
  });
}

test.describe("Coach layout at 1360 x 800", () => {
  test.beforeEach(async ({ page }) => {
    await page.setViewportSize(SIZES[0]!);
  });

  test("coverage, the share on pitch and the top finding with its main button show without scrolling", async ({ page }) => {
    const frame = await takeReport(page, 1360);
    for (const selector of ["#coach-report-coverage", "#coach-report-avg", "#coach-highlights li:first-child .finding-actions"]) {
      const b = await box(frame.locator(selector));
      expect(b.y + b.height, selector).toBeLessThanOrEqual(800);
    }
    await expect(frame.locator("#coach-highlights li").first().getByRole("button", { name: /Loop/ })).toBeInViewport();
  });

  // Guard: the panel was about 935 px before COACH-13 and measures about 845 px locally. The limit
  // sits at 900 px so CI font metrics (a line or two more) cannot trip it, while a regression to
  // the old tall layout (935 px) still fails.
  test("the summary panel is shorter than before: under 900 px, was about 935 px", async ({ page }) => {
    const frame = await takeReport(page, 1360);
    const report = await box(frame.locator("#coach-report"));
    expect(report.height).toBeLessThanOrEqual(900);
  });
});
