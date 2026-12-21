#!/usr/bin/env node
// Prints the names of the pages a server's wheel must ship (apps.config.mjs), one per line.
// Usage: node scripts/server-pages.mjs <server>   (tools/release-evidence's check-wheel reads it)

import { APPS } from "../apps.config.mjs";

const server = process.argv[2] ?? "";
for (const [name, app] of Object.entries(APPS)) {
  if (app.targets.some((target) => target.server === server)) console.log(name);
}
