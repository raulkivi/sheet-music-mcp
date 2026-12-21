import { PassThrough } from "node:stream";
import { describe, expect, it } from "vitest";
import { LaunchError, stdioConnector } from "./connection.ts";
import { fakeSpec, isRunning, waitForExit } from "./testing.ts";

/** A log sink and a wait for the "child-pid=" line the fake server's tree modes print. */
function childPidLog(): { stream: PassThrough; childPid: () => Promise<number> } {
  const stream = new PassThrough();
  let text = "";
  stream.on("data", (chunk: Buffer) => (text += chunk.toString()));
  return {
    stream,
    async childPid() {
      const deadline = Date.now() + 5_000;
      for (;;) {
        const found = /child-pid=(\d+)/.exec(text);
        if (found) return Number(found[1]);
        if (Date.now() > deadline) throw new Error("the fake server printed no child pid");
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
    },
  };
}

describe("stdioConnector", () => {
  const connect = stdioConnector({ startTimeoutMs: 2_000 });

  it("starts a stdio server, lists its tools, calls one and stops the child on close", async () => {
    const connection = await connect(fakeSpec("ok"));
    try {
      expect(connection.pid).toBeGreaterThan(0);
      expect(await connection.listTools()).toEqual(["render_page_svg", "get_pdf", "read_pdf_chunk", "health_check"]);
      const result = await connection.callTool("health_check", {});
      expect(result.structuredContent).toEqual({ status: "ready", checks: [{ name: "fake engine", status: "ok" }] });
    } finally {
      await connection.close();
    }
    await waitForExit(connection.pid!);
  });

  it("reports a command that does not exist as not_found", async () => {
    const error = await connect({ command: "/nonexistent/studio-host-test/uvx", args: [], env: {} }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LaunchError);
    expect((error as LaunchError).reason).toBe("not_found");
  });

  it("reports a child that exits during start as failed", async () => {
    const error = await connect(fakeSpec("crash")).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LaunchError);
    expect((error as LaunchError).reason).toBe("failed");
  });

  it("gives up on a child that never answers and kills it", async () => {
    const pids: number[] = [];
    const quick = stdioConnector({ startTimeoutMs: 300, onSpawn: (pid) => pids.push(pid) });
    const error = await quick(fakeSpec("silent")).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(LaunchError);
    expect((error as LaunchError).reason).toBe("timeout");
    expect(pids).toHaveLength(1);
    await waitForExit(pids[0]!);
  });

  it("kills a child that is still starting when the start is aborted", async () => {
    const pids: number[] = [];
    const slow = stdioConnector({ startTimeoutMs: 60_000, onSpawn: (pid) => pids.push(pid) });
    const controller = new AbortController();
    const pending = slow(fakeSpec("silent"), controller.signal).catch((e: unknown) => e);
    while (pids.length === 0) await new Promise((resolve) => setTimeout(resolve, 10));
    const started = Date.now();
    controller.abort();
    const error = await pending;
    expect(error).toBeInstanceOf(LaunchError);
    expect((error as LaunchError).reason).toBe("failed");
    await waitForExit(pids[0]!, 5_000);
    expect(Date.now() - started).toBeLessThan(5_000);
  });

  it("resolves closed when the child dies after start", async () => {
    const connection = await connect(fakeSpec("die-on-call"));
    await expect(connection.callTool("health_check", {})).rejects.toThrow();
    await connection.closed;
    expect(isRunning(connection.pid!)).toBe(false);
  });

  it("kills a child that ignores the end of stdin and SIGTERM", async () => {
    const connection = await connect(fakeSpec("stubborn"));
    await connection.close();
    await waitForExit(connection.pid!, 2_000);
  }, 15_000);

  // A checkout server is uv with the Python server as its child. These use a real two-level
  // process tree: a parent that starts a child, and a child that ignores SIGTERM.
  it("ends a server that ignores the polite stop together with its child process", async () => {
    const log = childPidLog();
    const quick = stdioConnector({ startTimeoutMs: 5_000, stopGraceMs: 200, serverLogs: log.stream });
    const connection = await quick(fakeSpec("tree"));
    const child = await log.childPid();
    expect(isRunning(connection.pid!)).toBe(true);
    expect(isRunning(child)).toBe(true);
    await connection.close();
    await waitForExit(connection.pid!, 2_000);
    await waitForExit(child, 2_000);
  }, 15_000);

  it("ends a child that outlives a server which stopped politely", async () => {
    const log = childPidLog();
    const quick = stdioConnector({ startTimeoutMs: 5_000, stopGraceMs: 200, serverLogs: log.stream });
    const connection = await quick(fakeSpec("polite-tree"));
    const child = await log.childPid();
    await connection.close();
    await waitForExit(connection.pid!, 2_000);
    await waitForExit(child, 2_000);
  }, 15_000);
});
