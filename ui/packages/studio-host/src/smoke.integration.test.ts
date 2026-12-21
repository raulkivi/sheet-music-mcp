// Real end-to-end smoke test: the host starts render-mcp from this checkout with `uv run --frozen`,
// discovers it, calls health_check through the host and stops it, leaving no process behind.
// Skipped unless uv is on PATH and render-mcp has its environment
// (`uv sync --frozen --extra dev` in render-mcp/), so the default run needs no Python.

import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { createStudioHost } from "./host.ts";
import { isRunning, waitForExit } from "./testing.ts";

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const RENDER_MCP = join(REPO_ROOT, "render-mcp");
const hasUv = spawnSync("uv", ["--version"], { stdio: "ignore" }).status === 0;
const ready = hasUv && existsSync(join(RENDER_MCP, ".venv")) && existsSync(join(RENDER_MCP, "pyproject.toml"));

/**
 * Every descendant of a process, from /proc (Linux); empty elsewhere. Children are read from every
 * thread: uv starts the Python server from a worker thread, not from its main one.
 */
function descendants(pid: number): number[] {
  const found: number[] = [];
  const visit = (parent: number) => {
    const children: number[] = [];
    try {
      for (const task of readdirSync(`/proc/${parent}/task`)) {
        const text = readFileSync(`/proc/${parent}/task/${task}/children`, "utf8");
        children.push(...text.trim().split(/\s+/).filter(Boolean).map(Number));
      }
    } catch {
      return;
    }
    for (const child of children) {
      found.push(child);
      visit(child);
    }
  };
  visit(pid);
  return found;
}

describe.skipIf(!ready)("studio host with the real render-mcp (integration)", () => {
  it("discovers render-mcp, calls health_check through the host and leaves no process behind", async () => {
    const outputRoot = mkdtempSync(join(tmpdir(), "studio-host-smoke-"));
    const pids: number[] = [];
    const host = createStudioHost({
      config: { servers: { "render-mcp": { kind: "checkout", directory: RENDER_MCP } } },
      outputRoot,
      connectorOptions: { onSpawn: (pid) => pids.push(pid) },
    });
    try {
      const snapshot = await host.discover();
      const render = snapshot.servers["render-mcp"];
      expect(render.availability).toBe("reachable");
      expect(render.tools).toEqual(expect.arrayContaining(["health_check", "render_page_svg", "describe_score"]));
      expect(["ready", "degraded"]).toContain(render.readiness);
      expect(snapshot.servers["synth-mcp"].availability).toBe("not_configured");

      const outcome = await host.invoke({ server: "render-mcp", tool: "health_check" });
      expect(outcome.ok).toBe(true);
      if (outcome.ok) expect(["ready", "degraded"]).toContain(outcome.data.status);

      const refused = await host.invoke({ server: "render-mcp", tool: "render_page_svg" });
      expect(refused).toMatchObject({ ok: false, error: { code: "TOOL_UNAVAILABLE" } });

      expect(pids).toHaveLength(1);
      const tree = [pids[0]!, ...descendants(pids[0]!)];
      // uv and the Python server it started (the tree is known on Linux only).
      if (existsSync("/proc/self/task")) expect(tree.length).toBeGreaterThanOrEqual(2);
      expect(tree.every(isRunning)).toBe(true);
      await host.stop();
      for (const pid of tree) await waitForExit(pid, 10_000);
    } finally {
      await host.stop();
      rmSync(outputRoot, { recursive: true, force: true });
    }
  }, 180_000);
});
