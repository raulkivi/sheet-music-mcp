#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const ui = (path) => fileURLToPath(new URL(`../${path}`, import.meta.url));
const result = spawnSync(
  process.execPath,
  [ui("node_modules/vite/bin/vite.js"), "build"],
  {
    cwd: ui("."),
    stdio: "inherit",
    env: {
      ...process.env,
      APP: "rehearsal-studio",
      STUDIO_TEST_BUILD: "1",
    },
  },
);

if (result.status !== 0) process.exit(result.status ?? 1);
