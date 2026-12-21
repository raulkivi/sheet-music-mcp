import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { stdioConnector } from "./connection.ts";
import { LocalStudioHost } from "./host.ts";
import { ServerPool } from "./pool.ts";
import { ReferenceStore } from "./referenceStore.ts";
import { stopOnSignals } from "./shutdown.ts";
import { fakeSpec, isRunning } from "./testing.ts";

async function until(condition: () => boolean, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!condition()) {
    if (Date.now() > deadline) throw new Error("condition not met in time");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

describe("stopOnSignals", () => {
  for (const [signal, code] of [
    ["SIGINT", 130],
    ["SIGTERM", 143],
  ] as const) {
    it(`stops the children and exits with ${code} on ${signal}`, async () => {
      const pids: number[] = [];
      const pool = new ServerPool({
        resolve: (server) => (server === "render-mcp" ? fakeSpec("ok") : undefined),
        connect: stdioConnector({ startTimeoutMs: 5_000, onSpawn: (pid) => pids.push(pid) }),
      });
      const folder = mkdtempSync(join(tmpdir(), "studio-host-shutdown-"));
      const host = new LocalStudioHost({ pool, store: ReferenceStore.create(folder) });
      await host.discover();
      expect(pids).toHaveLength(1);
      expect(isRunning(pids[0]!)).toBe(true);

      const source = new EventEmitter();
      const exit = vi.fn();
      stopOnSignals(source, () => host.stop(), exit);
      source.emit(signal);
      await until(() => exit.mock.calls.length > 0);

      expect(exit).toHaveBeenCalledWith(code);
      expect(isRunning(pids[0]!)).toBe(false);
      rmSync(folder, { recursive: true, force: true });
    });
  }

  it("stops once when signals repeat, and the returned function removes the handlers", async () => {
    const source = new EventEmitter();
    const stop = vi.fn(async () => {});
    const exit = vi.fn();
    const remove = stopOnSignals(source, stop, exit);
    source.emit("SIGINT");
    source.emit("SIGTERM");
    await until(() => exit.mock.calls.length > 0);
    expect(stop).toHaveBeenCalledTimes(1);
    expect(exit).toHaveBeenCalledTimes(1);
    remove();
    expect(source.listenerCount("SIGINT")).toBe(0);
    expect(source.listenerCount("SIGTERM")).toBe(0);
  });

  it("still exits, with status 1, when stopping fails", async () => {
    const source = new EventEmitter();
    const exit = vi.fn();
    stopOnSignals(source, async () => {
      throw new Error("close failed");
    }, exit);
    source.emit("SIGTERM");
    await until(() => exit.mock.calls.length > 0);
    expect(exit).toHaveBeenCalledWith(1);
  });
});
