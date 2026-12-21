#!/usr/bin/env node
// Fails early, with the way out, when Playwright has no browser to start (UIP-4). Without it every
// spec times out one by one. Run by `npm run test:e2e` before the host build.

import { existsSync } from "node:fs";
import { chromium } from "@playwright/test";
import { browserProblem } from "./lib/browser.mjs";

const problem = browserProblem({ env: process.env, bundledPath: chromium.executablePath(), exists: existsSync });
if (problem) {
  console.error(problem);
  process.exit(1);
}
