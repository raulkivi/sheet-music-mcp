import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { importProblem, MIN_NODE, nodeVersionProblem } from "../bin/studio-host.mjs";

const LAUNCHER = fileURLToPath(new URL("../bin/studio-host.mjs", import.meta.url));

describe("the studio-host launcher (plain JavaScript, so any Node can run its checks)", () => {
  it(`needs Node ${MIN_NODE} or later, which runs the TypeScript source directly`, () => {
    for (const version of ["22.18.0", "22.23.5", "23.6.0", "24.0.0", "26.1.0"]) expect(nodeVersionProblem(version), version).toBeUndefined();
    for (const version of ["18.20.0", "20.19.0", "22.17.1", "23.5.0"]) {
      const problem = nodeVersionProblem(version);
      expect(problem, version).toContain(`Node ${version} is too old`);
      expect(problem, version).toContain(`Node ${MIN_NODE} or later`);
    }
  });

  it("explains missing packages as a missing npm ci", () => {
    const missing = Object.assign(new Error("Cannot find package '@modelcontextprotocol/client'"), { code: "ERR_MODULE_NOT_FOUND" });
    expect(importProblem(missing)).toMatch(/npm ci/);
    expect(importProblem(new Error("something else"))).toBeUndefined();
  });

  it("starts the host's command line on this Node", () => {
    const run = spawnSync(process.execPath, [LAUNCHER, "--help"], { encoding: "utf8", timeout: 30_000 });
    expect(run.status).toBe(0);
    expect(run.stdout).toContain("Usage: npm run studio-host");
  });
});
