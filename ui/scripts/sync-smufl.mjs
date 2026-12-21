#!/usr/bin/env node
// The SMuFL text map has one source, the kit's score/smufl-text-map.json; render-mcp ships a
// byte-identical copy (it cannot read ui/ from a wheel). This writes the copy, or with --check
// fails when it differs. Usage: node scripts/sync-smufl.mjs [--check]

import { copyFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const source = fileURLToPath(new URL("../packages/kit/src/score/smufl-text-map.json", import.meta.url));
const copy = fileURLToPath(new URL("../../render-mcp/src/render_mcp/smufl-text-map.json", import.meta.url));

if (process.argv.includes("--check")) {
  if (!readFileSync(source).equals(readFileSync(copy))) {
    console.error("render-mcp's smufl-text-map.json differs from the kit's: run `npm run sync:smufl` in ui/.");
    process.exit(1);
  }
  console.log("smufl-text-map.json copies match");
} else {
  copyFileSync(source, copy);
  console.log(`copied ${source} -> ${copy}`);
}
