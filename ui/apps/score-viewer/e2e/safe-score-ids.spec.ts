import { expect, test, type FrameLocator, type Page } from "@playwright/test";
import { openHost } from "../../../test/e2e/host-helpers.ts";
import { RICH, SAFE_CHARACTERS, withDrawnIds, withMeasureIds, withPartIds } from "../../../test/hostile-ids.ts";

// Hostile score ids in the real browser with the pages' own Verovio WASM (scoreIds.ts): scores
// that do not come through render-mcp reach the in-page Verovio directly. The mock host serves
// the score each page opens on from test/fixtures; here the route hands over the rich fixture
// with hostile ids instead.

const PAGE_IDS = ["score", "status", "headline", "notice", "pane-target", "pane-reference", "page-label"];

const PAGES = [
  { app: "score-viewer", scenario: "inline-satb", fixture: "satb-4bars.musicxml", box: "#score" },
  { app: "recognition-review", scenario: "review", fixture: "recognition-flattened.musicxml", box: "#score" },
  { app: "diff-viewer", scenario: "diff", fixture: "diff-target-annotated.musicxml", box: "#pane-target" },
  { app: "practice-coach", scenario: "coach", fixture: "satb-4bars.musicxml", box: "#score" },
] as const;

const CASES: Record<string, string> = {
  "a double quote in a tied id": withDrawnIds(RICH, 'tie"'),
  "an apostrophe in a part id": withPartIds(RICH, "'"),
  "class names in tie ids": withDrawnIds(RICH, " measure staff note "),
  "page ids as measure ids": withMeasureIds(RICH, PAGE_IDS),
  "script text, hidden Unicode and a long id": withDrawnIds(RICH, `javascript:alert(1)\u200b\u202e\ufeff${"A".repeat(3000)}`),
};

type Target = (typeof PAGES)[number];

/** Opens `target` on `xml` and returns its frame once the score is drawn. */
async function open(page: Page, target: Target, xml: string): Promise<FrameLocator> {
  await page.unroute(`**/fixtures/${target.fixture}`);
  await page.route(`**/fixtures/${target.fixture}`, (route) => route.fulfill({ body: xml, contentType: "application/xml" }));
  const frame = await openHost(page, { app: target.app, scenario: target.scenario });
  await expect(frame.locator(`${target.box} svg`).first()).toBeVisible();
  return frame;
}

/** The drawn bars, the id and class values in the score that are not safe, and repeated page ids. */
function facts(frame: FrameLocator, target: Target) {
  return frame.locator("body").evaluate(
    (body, { box, safe, pageIds }) => {
      const area = body.querySelector(box)!;
      const allowed = new Set(safe);
      const isSafe = (value: string) => [...value].every((character) => allowed.has(character));
      const unsafe: string[] = [];
      for (const element of area.querySelectorAll("[id], [class]")) {
        const id = element.getAttribute("id");
        if (id !== null && !isSafe(id)) unsafe.push(id.slice(0, 60));
        for (const token of element.classList) if (!isSafe(token)) unsafe.push(token.slice(0, 60));
      }
      const repeated = pageIds.filter((id) => body.ownerDocument.querySelectorAll(`[id="${id}"]`).length > 1);
      return { measures: area.querySelectorAll("g.measure").length, unsafe, repeated };
    },
    { box: target.box, safe: SAFE_CHARACTERS, pageIds: PAGE_IDS },
  );
}

for (const target of PAGES) {
  test.describe(`${target.app} with hostile score ids`, () => {
    for (const [name, xml] of Object.entries(CASES)) {
      test(`draws a score with ${name}, with safe ids and the same bars`, async ({ page }) => {
        const plain = await facts(await open(page, target, RICH), target);
        expect(plain.measures).toBeGreaterThan(0);

        const hostile = await facts(await open(page, target, xml), target);

        expect(hostile).toEqual({ measures: plain.measures, unsafe: [], repeated: [] });
      });
    }
  });
}
