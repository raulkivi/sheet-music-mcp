#!/usr/bin/env node
// Keeps the kannel-tokens style block in docs/design/interactive/*.dc.html identical to the kit CSS,
// so mockups never drift from the real token values. Usage: node scripts/sync-mockup-tokens.mjs [--check]

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath, pathToFileURL } from "node:url";
import { embedTokens, boardsOutOfDate } from "./lib/mockupTokens.mjs";

const BOARDS = fileURLToPath(new URL("../../docs/design/interactive", import.meta.url));
const read = (rel) => readFileSync(new URL(rel, import.meta.url), "utf8");
const TOKEN_CSS = read("../packages/kit/src/tokens.css") + "\n" + read("../packages/kit/src/chrome.css");

function main(argv) {
  if (argv.includes("--check")) {
    const stale = boardsOutOfDate(BOARDS, TOKEN_CSS);
    if (stale.length === 0) return 0;
    console.error(`${stale.length} board(s) out of date with kit tokens:`);
    for (const name of stale) console.error(name);
    return 1;
  }
  const updated = [];
  for (const name of readdirSync(BOARDS).filter((n) => n.endsWith(".dc.html")).sort()) {
    const path = new URL(`../../docs/design/interactive/${name}`, import.meta.url);
    const html = readFileSync(path, "utf8");
    const next = embedTokens(html, TOKEN_CSS);
    if (next !== html) {
      writeFileSync(path, next);
      updated.push(name);
    }
  }
  console.log(updated.length === 0 ? "all boards up to date" : `updated:\n${updated.join("\n")}`);
  return 0;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exitCode = main(process.argv.slice(2));
}
