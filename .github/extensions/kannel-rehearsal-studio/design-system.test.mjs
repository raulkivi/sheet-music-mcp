import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const root = new URL(".", import.meta.url);

test("canvas consumes the canonical Kannel tokens", async () => {
  const html = await readFile(new URL("studio.html", root), "utf8");

  assert.match(html, /href="\/design-tokens\.css"/);
  assert.doesNotMatch(html, /--accent:\s*#[0-9a-f]{3,8}/i);
  assert.match(html, /--font-sans/);
});

test("canvas preserves key design-system interaction rules", async () => {
  const html = await readFile(new URL("studio.html", root), "utf8");

  assert.match(html, /outline:\s*2px solid var\(--color-ring-primary\)/);
  assert.match(html, /transition:\s*transform 120ms ease/);
  assert.match(html, /min-height:\s*40px/);
  assert.match(html, /linear-gradient\(to bottom,\s*#0072ce 0 1px,\s*#15171c 1px 2px,\s*#fff 2px 3px\)/);
});

test("canvas server serves the repository design tokens", async () => {
  const server = await readFile(new URL("server.mjs", root), "utf8");

  assert.match(server, /\/design-tokens\.css/);
  assert.match(server, /ui\/packages\/kit\/src\/tokens\.css/);
  assert.match(server, /\/design-chrome\.css/);
  assert.match(server, /ui\/packages\/kit\/src\/chrome\.css/);
});

test("canvas links the kit chrome after the tokens", async () => {
  const html = await readFile(new URL("studio.html", root), "utf8");
  const tokens = html.indexOf('href="/design-tokens.css"');
  const chrome = html.indexOf('href="/design-chrome.css"');
  assert.ok(tokens >= 0 && chrome > tokens);
});

test("canvas fixes key UX and accessibility regressions", async () => {
  const html = await readFile(new URL("studio.html", root), "utf8");

  // Four-part SATB SVG includes Tenor staff
  assert.match(html, />T\.<\/text>/);
  // No double-escaped literal newlines in ABC editor render
  assert.doesNotMatch(html, /X:1\\\\nT:Ave verum corpus/);
  // Distinct non-color status icons for Setup checks
  assert.match(html, /id="icon-status-ready"/);
  assert.match(html, /id="icon-status-check"/);
  assert.match(html, /id="icon-status-must-fix"/);
  // Accessible scrubbable timeline input
  assert.match(html, /type="range"[^>]*data-action="seek"/);
});
