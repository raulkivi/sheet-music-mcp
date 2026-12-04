import { spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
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
  it("exits 1 on the unsynced real boards and writes nothing", () => {
    const before = readFileSync(join(BOARDS, "Main.dc.html"), "utf8");
    const r = spawnSync("node", [SCRIPT, "--check"], { encoding: "utf8" });
    expect(r.status).toBe(1);
    expect(r.stdout + r.stderr).toContain("Main.dc.html");
    expect(readFileSync(join(BOARDS, "Main.dc.html"), "utf8")).toBe(before);
  });
});
