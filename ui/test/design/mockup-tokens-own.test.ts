import { mkdtempSync, writeFileSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { describe, expect, it } from "vitest";
// @ts-expect-error -- plain .mjs module without type declarations
import { embedTokens, boardsOutOfDate } from "../../scripts/lib/mockupTokens.mjs";

const embed = embedTokens as (html: string, css: string) => string;
const stale = boardsOutOfDate as (dir: string, css: string) => string[];

// "$&" and "$1" catch accidental interpretation of css as a replacement pattern.
// A plain rule, not :root: a :root rule would also be emitted as a light frame copy.
const CSS = ".ink{color:#000;$&;$1}\n";
const TRIMMED = ".ink{color:#000;$&;$1}";
const BLOCK = `<style id="kannel-tokens">\n${TRIMMED}\n</style>`;
const PAGE = (inner: string) =>
  `<!doctype html>\n<html>\n<head>\n${inner}\n<meta charset="utf-8">\n<script type="application/json" id="fixture">{"$ref":"$.a"}</script>\n</head><body>ok</body></html>`;

const tmp = () => mkdtempSync(join(tmpdir(), "mockup-tokens-"));

describe("embedTokens", () => {
  it("inserts the block on a new line after <head> when absent", () => {
    const html = PAGE("<title>x</title>");
    expect(embed(html, CSS)).toBe(
      `<!doctype html>\n<html>\n<head>\n${BLOCK}\n<title>x</title>\n<meta charset="utf-8">\n<script type="application/json" id="fixture">{"$ref":"$.a"}</script>\n</head><body>ok</body></html>`,
    );
  });

  it("replaces an existing block and leaves everything else byte-identical", () => {
    const html = PAGE("<title>x</title>\n<style id=\"kannel-tokens\">OLD</style>");
    expect(embed(html, CSS)).toBe(
      `<!doctype html>\n<html>\n<head>\n<title>x</title>\n${BLOCK}\n<meta charset="utf-8">\n<script type="application/json" id="fixture">{"$ref":"$.a"}</script>\n</head><body>ok</body></html>`,
    );
  });

  it("is idempotent on both the insert and replace paths", () => {
    const html = PAGE("<title>x</title>");
    expect(embed(embed(html, CSS), CSS)).toBe(embed(html, CSS));
    const withBlock = PAGE("<style id=\"kannel-tokens\">stale</style>");
    expect(embed(embed(withBlock, CSS), CSS)).toBe(embed(withBlock, CSS));
  });

  it("treats trailing newlines in css as the same content", () => {
    expect(embed(PAGE(""), CSS)).toBe(embed(PAGE(""), `${CSS}\n\n`));
  });
});

describe("boardsOutOfDate", () => {
  it("flags differing and missing copies, ignores other files, returns sorted names", () => {
    const dir = tmp();
    writeFileSync(join(dir, "current.dc.html"), embed(PAGE(""), CSS));
    writeFileSync(join(dir, "old.dc.html"), embed(PAGE(""), ":root{--ink:red}"));
    writeFileSync(join(dir, "z-missing.dc.html"), PAGE(""));
    writeFileSync(join(dir, "notes.html"), "not a board");
    expect(stale(dir, CSS)).toEqual(["old.dc.html", "z-missing.dc.html"]);
  });

  it("returns an empty list when every board matches", () => {
    const dir = tmp();
    writeFileSync(join(dir, "a.dc.html"), embed(PAGE(""), CSS));
    writeFileSync(join(dir, "b.dc.html"), embed(embed(PAGE(""), CSS), CSS));
    expect(stale(dir, CSS)).toEqual([]);
  });
});
