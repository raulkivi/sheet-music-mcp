#!/usr/bin/env node
// Fails the build when a built page is over its limit in size-budget.json.
// Usage: node scripts/check-size.mjs [dist/<name>.html ...]   (no paths = every registered app)

import { readFileSync, statSync } from "node:fs";
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { APPS } from "../apps.config.mjs";
import { appNames, distFile } from "./lib/apps.mjs";
import { sizeProblems } from "./lib/budget.mjs";

const ui = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const paths = process.argv.length > 2 ? process.argv.slice(2) : appNames(APPS).map((name) => ui(distFile(name)));
const { limits } = JSON.parse(readFileSync(ui("size-budget.json"), "utf8"));
const sizes = Object.fromEntries(paths.map((path) => [basename(path, ".html"), statSync(path).size]));
const problems = sizeProblems(limits, sizes);
for (const problem of problems) console.error(problem);
if (problems.length === 0) for (const [name, size] of Object.entries(sizes)) console.log(`${name}: ${size} bytes (limit ${limits[name]})`);
process.exit(problems.length > 0 ? 1 : 0);
