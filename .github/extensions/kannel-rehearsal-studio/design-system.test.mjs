import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

const kitRoot = new URL("../../../ui/packages/kit/src/", import.meta.url);

/** Declarations of the kit's light :root block (the first block of tokens.css). */
async function kitLightTokens() {
  const css = await readFile(new URL("tokens.css", kitRoot), "utf8");
  const block = css.match(/:root\s*\{([\s\S]*?)\n\}/)[1];
  return new Map([...block.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
}

/** The text of every <style> element and every style="" attribute, as declaration sources. */
function styleSources(html) {
  const blocks = [...html.matchAll(/<style[^>]*>([\s\S]*?)<\/style>/g)].map((m) => m[1]);
  const inline = [...html.matchAll(/\sstyle="([^"]*)"/g)].map((m) => m[1]);
  return { blocks, inline };
}

/** Every var(--name, fallback) with balanced parentheses. */
function varsWithFallback(text) {
  const found = [];
  for (let i = text.indexOf("var(--"); i >= 0; i = text.indexOf("var(--", i + 1)) {
    let depth = 0;
    let end = i + 3;
    for (; end < text.length; end += 1) {
      if (text[end] === "(") depth += 1;
      if (text[end] === ")" && (depth -= 1) === 0) break;
    }
    const inner = text.slice(i + 4, end);
    const comma = inner.indexOf(",");
    if (comma > 0) found.push({ name: inner.slice(0, comma).trim(), fallback: inner.slice(comma + 1).trim() });
  }
  return found;
}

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
  assert.match(html, /min-height:\s*var\(--kannel-target-min, 32px\)/);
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

test("canvas fallbacks equal the kit light values (D11)", async () => {
  const html = await readFile(new URL("studio.html", root), "utf8");
  const kit = await kitLightTokens();
  const { blocks, inline } = styleSources(html);
  const checked = varsWithFallback([...blocks, ...inline].join("\n")).filter((v) =>
    /^--(kannel|color|font|border-radius)-/.test(v.name),
  );

  assert.ok(checked.length > 20, "expected the canvas to use kit tokens with fallbacks");
  for (const { name, fallback } of checked) {
    if (name.startsWith("--font-size-")) continue; // covered by the type-scale test
    assert.ok(kit.has(name), `${name} is not a kit token`);
    assert.equal(fallback, kit.get(name), `${name} fallback differs from the kit light value`);
  }
});

test("canvas does not redeclare kit tokens", async () => {
  const html = await readFile(new URL("studio.html", root), "utf8");
  const kit = await kitLightTokens();
  const { blocks } = styleSources(html);
  for (const name of kit.keys()) {
    assert.doesNotMatch(blocks.join("\n"), new RegExp(`(^|[;{\\s])${name}\\s*:`), `${name} is declared locally`);
  }
});

test("canvas font sizes come from the kit type scale", async () => {
  const html = await readFile(new URL("studio.html", root), "utf8");
  const kit = await kitLightTokens();
  const { blocks, inline } = styleSources(html);
  const css = [...blocks, ...inline].join("\n");
  const scaled = /var\((--font-size-(?:xs|sm|md|lg|xl|2xl)),\s*(\d+px)\)/g;

  for (const m of css.matchAll(scaled)) {
    assert.equal(m[2], kit.get(m[1]), `${m[1]} fallback differs from the kit`);
  }
  const bare = css.replace(scaled, "SCALED");
  for (const m of bare.matchAll(/font-size:[ \t]*([^;}"\n]+)/g)) {
    const value = m[1].trim();
    assert.ok(value === "inherit" || value === "0" || !/\d(px|rem|em|pt)\b/.test(value), `font-size: ${value}`);
  }
  for (const m of bare.matchAll(/(?:^|[;{\s])font:[ \t]*([^;}"\n]+)/g)) {
    assert.doesNotMatch(m[1], /\d(px|rem|em|pt)\b(?!\s*\))/, `font: ${m[1]}`);
  }
});

test("canvas uses the shared tricolor once, first in the app shell", async () => {
  const html = await readFile(new URL("studio.html", root), "utf8");

  assert.equal(html.match(/class="[^"]*\bkannel-tricolor\b/g)?.length, 1);
  assert.match(html, /<div class="prototype"[^>]*>\s*<div class="kannel-tricolor" aria-hidden="true"><\/div>/);
  assert.doesNotMatch(html, /linear-gradient\([^)]*#0072ce/i);
  assert.doesNotMatch(html, /#15171c 1px 2px/);
});

test("canvas score panes are kannel-paper", async () => {
  const html = await readFile(new URL("studio.html", root), "utf8");

  assert.match(html, /<div class="score-stage kannel-paper">/);
  assert.doesNotMatch(html, /\.score-stage\s*\{[^}]*background/);
});

test("canvas controls use the target token and the phone state is touch", async () => {
  const html = await readFile(new URL("studio.html", root), "utf8");
  const { blocks } = styleSources(html);
  const control =
    /button|input|select|textarea|\[role="tab"\]|\.(quiet-button|primary|secondary|pill|mode-tab|icon-button|send-button|play-button|global-nav-btn|source-button|score-item|library-action|mix-preset|tempo-chip|toggle-button|loop-input)\b/;

  for (const [, selector, body] of blocks.join("\n").matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!control.test(selector)) continue;
    for (const m of body.matchAll(/min-height:\s*([^;]+)/g)) {
      const value = m[1].trim();
      const px = /^(\d+)px$/.exec(value);
      assert.ok(
        value === "var(--kannel-target-min, 32px)" || value === "0" || (px && Number(px[1]) > 40),
        `${selector.trim()} min-height: ${value}`,
      );
    }
  }
  assert.doesNotMatch(html, /style="[^"]*min-height:\s*\d+px/);
  assert.match(html, /prototype\.dataset\.touch\s*=/);
  assert.match(html, /document\.documentElement\.dataset\.touch\s*=/);
});
