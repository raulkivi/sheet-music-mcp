import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
// @ts-expect-error -- plain .mjs module without type declarations
import { boardsOutOfDate, embedTokens } from "../../scripts/lib/mockupTokens.mjs";

const embed = embedTokens as (html: string, css: string) => string;
const outOfDate = boardsOutOfDate as (dir: string, css: string) => string[];

const CSS = ":root{--a:1}\n.kannel-tricolor{height:3px}\n";
const BOARDS = resolve(__dirname, "../../../docs/design/interactive");
const SCRIPT = resolve(__dirname, "../../scripts/sync-mockup-tokens.mjs");
const PAGE = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<script type="application/json" id="fixture">{"a": [1,  2]}</script>
</head>
<body><p>hi</p></body>
</html>
`;

function tempBoards(): string {
  const dir = mkdtempSync(join(tmpdir(), "mockups-"));
  for (const name of ["ScoreViewer.dc.html", "Main.dc.html"]) {
    copyFileSync(join(BOARDS, name), join(dir, name));
  }
  return dir;
}

describe("embedTokens", () => {
  it("inserts the element right after <head> when absent", () => {
    const out = embed(PAGE, CSS);
    expect(out).toContain('<style id="kannel-tokens">');
    expect(out.indexOf("<head>")).toBeLessThan(out.indexOf('<style id="kannel-tokens">'));
    expect(out.indexOf('<style id="kannel-tokens">')).toBeLessThan(out.indexOf("<meta"));
    expect(out).toContain(".kannel-tricolor{height:3px}");
  });

  it("replaces existing content", () => {
    const old = PAGE.replace("<head>", '<head>\n<style id="kannel-tokens">\nold{x:y}\n</style>');
    const out = embed(old, CSS);
    expect(out).not.toContain("old{x:y}");
    expect(out).toContain(":root{--a:1}");
    expect(out.match(/id="kannel-tokens"/g)).toHaveLength(1);
  });

  it("is idempotent", () => {
    const once = embed(PAGE, CSS);
    expect(embed(once, CSS)).toBe(once);
  });

  it("leaves the rest of the HTML byte-identical", () => {
    const out = embed(PAGE, CSS);
    const stripped = out.replace(/\s*<style id="kannel-tokens">[\s\S]*?<\/style>/, "");
    expect(stripped).toBe(PAGE);
    expect(out).toContain('<script type="application/json" id="fixture">{"a": [1,  2]}</script>');
  });
});

describe("boardsOutOfDate", () => {
  it("lists both boards before embedding and none after", () => {
    const dir = tempBoards();
    expect(outOfDate(dir, CSS).sort()).toEqual(["Main.dc.html", "ScoreViewer.dc.html"]);
    for (const name of ["ScoreViewer.dc.html", "Main.dc.html"]) {
      const file = join(dir, name);
      writeFileSync(file, embed(readFileSync(file, "utf8"), CSS));
    }
    expect(outOfDate(dir, CSS)).toEqual([]);
  });
});

describe("sync-mockup-tokens --check", () => {
  it("exits 0 on the synced real boards and writes nothing", () => {
    const before = readFileSync(join(BOARDS, "Main.dc.html"), "utf8");
    const r = spawnSync("node", [SCRIPT, "--check"], { encoding: "utf8" });
    expect(r.status).toBe(0);
    expect(readFileSync(join(BOARDS, "Main.dc.html"), "utf8")).toBe(before);
  });
});

describe("embedTokens frame-scoped copies", () => {
  const KIT = `:root{--a:1}
:root[data-theme="dark"] {
  --a: 2;
  --b: 3;
}
:root[data-touch="true"] {
  --t: 40px;
}
`;
  const out = embed(PAGE, KIT);

  it("re-emits the dark and touch rules for nested frames, after the kit CSS", () => {
    const block = out.match(/<style id="kannel-tokens">([\s\S]*?)<\/style>/)![1] ?? "";
    expect(block).toContain(KIT.trimEnd());
    const tail = block.slice(block.indexOf(KIT.trimEnd()) + KIT.trimEnd().length);
    expect(tail).toMatch(/\n\[data-theme="dark"\] \{\s*--a: 2;\s*--b: 3;\s*\}/);
    expect(tail).toMatch(/\n\[data-touch="true"\] \{\s*--t: 40px;\s*\}/);
  });

  it("re-emits the light root under the light frame attribute, before the dark copy", () => {
    const block = out.match(/<style id="kannel-tokens">([\s\S]*?)<\/style>/)![1] ?? "";
    const light = block.indexOf('[data-theme="light"] {');
    expect(light).toBeGreaterThan(block.indexOf(KIT.trimEnd()));
    expect(light).toBeLessThan(block.indexOf('\n[data-theme="dark"] {'));
    expect(block.slice(light)).toMatch(/^\[data-theme="light"\] \{\s*--a:\s*1;?\s*\}/);
  });

  it("explains that the frame-scoped copies are generated", () => {
    expect(out).toMatch(/Frame-scoped copies[^*]*generated/);
  });

  it("is idempotent and adds nothing when the kit has no such rules", () => {
    expect(embed(out, KIT)).toBe(out);
    expect(embed(PAGE, CSS)).not.toContain('[data-theme="dark"]');
  });
});

const KIT_CSS =
  readFileSync(resolve(__dirname, "../../packages/kit/src/tokens.css"), "utf8") +
  "\n" +
  readFileSync(resolve(__dirname, "../../packages/kit/src/chrome.css"), "utf8");
const BOARD_FILES = readdirSync(BOARDS).filter((n) => n.endsWith(".dc.html")).sort();
const TOKENS_BLOCK = /<style id="kannel-tokens">[\s\S]*?<\/style>/;
const FIXTURE_BLOCK = /<script type="application\/json" id="fixture">[\s\S]*?<\/script>/;

/** The board with the generated token block and the fixture copy removed: what a person edits. */
const authored = (html: string) => html.replace(TOKENS_BLOCK, "").replace(FIXTURE_BLOCK, "");

describe("real boards follow the Kannel rules", () => {
  it("covers all eight boards", () => {
    expect(BOARD_FILES).toHaveLength(8);
    expect(BOARD_FILES).toContain("Main.dc.html");
  });

  describe.each(BOARD_FILES)("%s", (name) => {
    const html = readFileSync(join(BOARDS, name), "utf8");
    const body = authored(html);

    it("embeds the kit tokens and chrome exactly", () => {
      expect(embed(html, KIT_CSS)).toBe(html);
      expect(html.match(/id="kannel-tokens"/g)).toHaveLength(1);
    });

    it("has no hex or rgb color outside the token block and the fixture", () => {
      // "&#8249;" style entities are not colors.
      expect(body.match(/(?<![&\w])#[0-9a-fA-F]{3,8}\b/g) ?? []).toEqual([]);
      expect(body.match(/\brgba?\(|\bhsla?\(/g) ?? []).toEqual([]);
    });

    it("sets every font size from the type scale", () => {
      const sizes = [
        ...[...body.matchAll(/font-size\s*[:=]\s*["']?([^;"'}]+)/g)].map((m) => m[1]!.trim()),
        ...[...body.matchAll(/(?<![-\w])font\s*:\s*([^;"'}]+)/g)].map((m) => m[1]!.trim()).filter((v) => v !== "inherit"),
      ];
      expect(sizes.filter((v) => !/var\(--font-size-(xs|sm|md|lg|xl|2xl)\)/.test(v))).toEqual([]);
    });

    it("starts the app frame with the tricolor element", () => {
      expect(body).toMatch(/<\/helmet>\s*<div\b[^>]*>\s*<div class="kannel-tricolor" aria-hidden="true"><\/div>/);
      expect(body).not.toMatch(/linear-gradient/);
    });

    it("draws every staff inside kannel-paper", () => {
      const staves = body.match(/<svg\b[^>]*viewBox="0 0 600[^>]*>/g) ?? [];
      for (const tag of staves) expect(tag).toMatch(/class="[^"]*\bkannel-paper\b/);
    });

    it("passes no var() through an SVG presentation attribute", () => {
      // Presentation attributes take plain paint values; var() works only in style="".
      const attrs = [...body.matchAll(/\s([a-z][a-z-]*)="[^"]*var\(/g)].map((m) => m[1]);
      expect(attrs.filter((a) => a !== "style")).toEqual([]);
    });

    it("sizes controls from the target token, not pixels", () => {
      expect(body).not.toMatch(/min-(height|width)\s*:\s*(32|40|44)px/);
    });

    it("marks any phone-width frame as touch", () => {
      const phones = body.match(/<[a-z]+\b[^>]*\bwidth:\s*360px[^>]*>/g) ?? [];
      for (const tag of phones) expect(tag).toContain('data-touch="true"');
    });
  });
});
