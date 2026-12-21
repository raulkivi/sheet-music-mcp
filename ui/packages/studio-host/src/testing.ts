// Test helpers shared by the studio-host tests: the fake stdio server script and process checks.
// Not exported from the package entry.

import { fileURLToPath } from "node:url";
import type { LaunchSpec } from "./launchConfig.ts";

export const FAKE_SERVER = fileURLToPath(new URL("../test-fixtures/fake-mcp-server.mjs", import.meta.url));

export type FakeMode = "ok" | "synth" | "pitch" | "omr" | "abc" | "comparer" | "crash" | "silent" | "stubborn" | "tool-error" | "die-on-call" | "tree" | "polite-tree";

/** Starts the fake MCP server with this Node binary; no Python, no network. */
export function fakeSpec(mode: FakeMode): LaunchSpec {
  return { command: process.execPath, args: [FAKE_SERVER, mode], env: {} };
}

/** True while a process with this id exists. */
export function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Waits until the process is gone, or fails after the deadline. */
export async function waitForExit(pid: number, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (isRunning(pid)) {
    if (Date.now() > deadline) throw new Error(`process ${pid} is still running`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}
