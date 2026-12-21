#!/usr/bin/env node
// Fails when a built wheel lacks a page apps.config.mjs gives its server, or holds one it does not
// (UIP-8). The publish workflow runs it between the build and the upload.
// Usage: node scripts/check-wheel.mjs <server> <wheel>...

import { readFileSync } from "node:fs";
import { APPS } from "../apps.config.mjs";
import { wheelProblems, zipEntries } from "./lib/wheel.mjs";

const [server, ...wheels] = process.argv.slice(2);
if (!server || wheels.length === 0) {
  console.error("Usage: node scripts/check-wheel.mjs <server> <wheel>...");
  process.exit(2);
}
let failed = false;
for (const wheel of wheels) {
  const problems = wheelProblems(APPS, server, zipEntries(readFileSync(wheel)));
  for (const problem of problems) console.error(`${wheel}: ${problem}`);
  if (problems.length > 0) failed = true;
  else console.log(`${wheel}: pages ok`);
}
process.exit(failed ? 1 : 0);
