import { readFileSync } from "node:fs";
import { expect, test } from "../../../test/e2e/host-fixture.ts";
import { messages, openHost } from "../../../test/e2e/host-helpers.ts";

// R1 / U1 (docs/research/ui-and-sound-testing-plan.md): the host calls the real render-mcp over
// stdio. Under the spec's default CSP the page cannot run Verovio, so every page it shows comes
// from the server's render_page_svg; nothing here is a placeholder.

test("renders a page through the real render-mcp over stdio (R1)", async ({ page, renderMcp }) => {
  const frame = await openHost(page, { scenario: "inline-satb", csp: "spec", server: "real" });

  await expect(frame.locator("#engine")).toHaveAttribute("data-engine", "server");
  await expect(frame.locator("#score svg").first()).toBeVisible();
  await expect(frame.locator("#page-label")).toHaveText(/^Page 1 \/ \d+$/);
  await expect(frame.locator("#notice")).toBeHidden();
  // Verovio's own markup, not the placeholder pages of the default host.
  await expect(frame.locator("#score svg[data-server-page]")).toHaveCount(0);
  await expect(frame.locator("#score svg .staff").first()).toBeAttached();

  // The tool result came from the real render_to_pdf, which wrote a PDF under the test's output root.
  await expect(frame.locator("#saved-path")).toHaveText(/\.pdf$/);
  expect(await frame.locator("#saved-path").textContent()).toContain(renderMcp.outputRoot);

  // The host played the model's render_to_pdf call, then relayed the view's own calls.
  expect(renderMcp.calls.map((call) => call.name)).toEqual(["render_to_pdf", "render_page_svg"]);
  const [viewCall] = await messages(page, "tools/call");
  expect(viewCall!.params).toMatchObject({ name: "render_page_svg", arguments: { page: 1, zoom: 1, text_font: "system" } });
  // The server's text_font "system" path: the tempo note is a Unicode symbol, not a blocked font.
  await expect(frame.locator("#score .tempo").first()).toContainText("\u2669");
});

test("Download PDF saves a real PDF made by the real render-mcp (T4.2)", async ({ page, renderMcp }) => {
  const frame = await openHost(page, { scenario: "inline-satb", csp: "spec", server: "real" });
  await expect(frame.locator("#score svg").first()).toBeVisible();

  const [download] = await Promise.all([page.waitForEvent("download"), frame.locator("#download-pdf").click()]);

  expect(download.suggestedFilename()).toBe("score.pdf");
  const bytes = readFileSync(await download.path());
  expect(bytes.subarray(0, 4).toString("latin1")).toBe("%PDF");
  expect(bytes.length).toBeGreaterThan(1000);
  expect(renderMcp.calls.map((call) => call.name)).toEqual(expect.arrayContaining(["get_pdf", "read_pdf_chunk"]));
});
