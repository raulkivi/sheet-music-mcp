import { expect, test } from "../../../test/e2e/host-fixture.ts";
import { messages, openHost, pageLabel } from "../../../test/e2e/host-helpers.ts";

// APP-1 and APP-9 (ui/docs/mcp-apps-remediation-plan.md): the opening render call reads
// musicxml_path, so the page has no score of its own. It fetches the score the call drew by the
// result's score_id (app-only get_score_xml) and honors the call's page and measures.

async function toolCalls(page: import("@playwright/test").Page) {
  return (await messages(page, "tools/call")).filter((m) => m.direction === "app->host").map((m) => m.params);
}

test("APP-1: a render call with a path shows page 1 of the score", async ({ page }) => {
  const frame = await openHost(page, { scenario: "path" });
  await expect(frame.locator("#score svg").first()).toBeVisible();
  await expect(frame.locator("#page-label")).toHaveText(/^Page 1 \/ \d+$/);
  await expect(frame.locator("#notice")).toBeHidden();
  await expect(frame.locator("#saved-path")).toHaveText("/tmp/sheet-music-output/score.pdf");
  expect(await toolCalls(page)).toContainEqual(expect.objectContaining({ name: "get_score_xml", arguments: { score_id: "mock-score-satb-4bars" } }));
});

test("APP-1: a path call to a server without score_id still explains why nothing is drawn", async ({ page }) => {
  const frame = await openHost(page, { scenario: "path-only" });
  await expect(frame.locator("#notice")).toContainText("needs the score inline");
  await expect(frame.locator("#score svg")).toHaveCount(0);
});

test("APP-9: measures=[5,8] shows four bars, and the PDF is made from them", async ({ page }) => {
  const frame = await openHost(page, { scenario: "path-measures" });
  await expect(frame.locator("#score svg").first()).toBeVisible();
  // Verovio draws one g.measure per bar of the system (all four parts share it).
  await expect(frame.locator("#score svg g.measure")).toHaveCount(4);
  await frame.locator("#download-pdf").click();
  await expect(frame.locator("#status")).toContainText("PDF ready");
  const pdf = (await toolCalls(page)).find((call) => call?.name === "get_pdf");
  expect(String((pdf?.arguments as { musicxml: string }).musicxml).match(/<measure /g)).toHaveLength(16);
});

test("APP-9: page=3 opens page 3", async ({ page }) => {
  const frame = await openHost(page, { scenario: "path-page" });
  await expect(frame.locator("#score svg").first()).toBeVisible();
  await expect.poll(async () => (await pageLabel(frame)).page).toBe(3);
});

test("APP-1, APP-9: the real render-mcp serves the score of a path call, cut to its measures", async ({ page, renderMcp }) => {
  const frame = await openHost(page, { scenario: "path-measures", server: "real" });
  await expect(frame.locator("#score svg").first()).toBeVisible();
  await expect(frame.locator("#score svg g.measure")).toHaveCount(4);
  expect(renderMcp.calls.map((call) => call.name)).toEqual(["render_to_pdf", "get_score_xml"]);
});
