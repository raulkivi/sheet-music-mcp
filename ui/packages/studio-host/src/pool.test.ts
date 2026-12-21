import { describe, expect, it, vi } from "vitest";
import type { ServerId } from "@sheet-music-mcp/ui-kit/studio/serverInventory";
import { LaunchError, type Connector, type ServerConnection, type ToolCallResult } from "./connection.ts";
import type { LaunchSpec } from "./launchConfig.ts";
import { ServerPool } from "./pool.ts";

class FakeConnection implements ServerConnection {
  readonly pid = undefined;
  closeCalls = 0;
  readonly closed: Promise<void>;
  private finish!: () => void;

  constructor(private readonly tools: string[] = ["health_check"]) {
    this.closed = new Promise((resolve) => (this.finish = resolve));
  }

  async listTools(): Promise<string[]> {
    return this.tools;
  }

  async callTool(): Promise<ToolCallResult> {
    return { structuredContent: { status: "ready", checks: [] } };
  }

  async close(): Promise<void> {
    this.closeCalls += 1;
    this.finish();
  }

  crash(): void {
    this.finish();
  }
}

const SPEC: LaunchSpec = { command: "fake", args: [], env: {} };
const configured = (server: ServerId) => (server === "render-mcp" ? SPEC : undefined);

describe("ServerPool", () => {
  it("starts a configured server once, even for concurrent requests", async () => {
    const connection = new FakeConnection();
    const connect = vi.fn<Connector>(async () => connection);
    const pool = new ServerPool({ resolve: configured, connect });
    const [first, second] = await Promise.all([pool.acquire("render-mcp"), pool.acquire("render-mcp")]);
    expect(first).toEqual({ availability: "reachable", connection });
    expect(second).toEqual(first);
    expect(connect).toHaveBeenCalledTimes(1);
    expect(connect).toHaveBeenCalledWith(SPEC, expect.any(AbortSignal));
  });

  it("reports a server without a launch entry as not configured and starts nothing", async () => {
    const connect = vi.fn<Connector>();
    const pool = new ServerPool({ resolve: configured, connect });
    expect(await pool.acquire("omr-mcp")).toMatchObject({ availability: "not_configured" });
    expect(connect).not.toHaveBeenCalled();
  });

  it("maps a missing command to not configured and other start failures to unreachable", async () => {
    const missing = new ServerPool({
      resolve: configured,
      connect: async () => {
        throw new LaunchError("not_found", "uvx was not found");
      },
    });
    expect(await missing.acquire("render-mcp")).toMatchObject({ availability: "not_configured" });
    const failing = new ServerPool({
      resolve: configured,
      connect: async () => {
        throw new LaunchError("failed", "exited");
      },
    });
    expect(await failing.acquire("render-mcp")).toMatchObject({ availability: "unreachable" });
  });

  it("keeps absolute paths out of the reason a server did not start", async () => {
    const pool = new ServerPool({
      resolve: configured,
      connect: async () => {
        throw new Error("spawn /home/singer/.local/bin/uv EACCES in /home/singer/repo/render-mcp");
      },
    });
    const acquired = await pool.acquire("render-mcp");
    expect(acquired).toMatchObject({ availability: "unreachable" });
    const reason = (acquired as { reason: string }).reason;
    expect(reason).toContain("EACCES");
    expect(reason).not.toContain("/home");
    const missing = new ServerPool({
      resolve: configured,
      connect: async () => {
        throw new LaunchError("not_found", "The command /opt/tools/uvx was not found.");
      },
    });
    expect(await missing.acquire("render-mcp")).toEqual({
      availability: "not_configured",
      reason: "The command <path> was not found.",
    });
  });

  it("starts a server again after its child ended", async () => {
    const first = new FakeConnection();
    const second = new FakeConnection();
    const connect = vi.fn<Connector>().mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    const pool = new ServerPool({ resolve: configured, connect });
    await pool.acquire("render-mcp");
    first.crash();
    await first.closed;
    expect(await pool.acquire("render-mcp")).toEqual({ availability: "reachable", connection: second });
  });

  it("closes every child on stop and starts none afterwards", async () => {
    const connection = new FakeConnection();
    const connect = vi.fn<Connector>(async () => connection);
    const pool = new ServerPool({ resolve: configured, connect });
    await pool.acquire("render-mcp");
    await pool.stop();
    expect(connection.closeCalls).toBe(1);
    expect(await pool.acquire("render-mcp")).toMatchObject({ availability: "unreachable" });
    expect(connect).toHaveBeenCalledTimes(1);
    await pool.stop();
    expect(connection.closeCalls).toBe(1);
  });

  it("aborts a start in flight on stop instead of waiting for it", async () => {
    let seen: AbortSignal | undefined;
    const pool = new ServerPool({
      resolve: configured,
      connect: (_spec, signal) =>
        new Promise<ServerConnection>((_resolve, reject) => {
          seen = signal;
          signal?.addEventListener("abort", () => reject(new LaunchError("failed", "stopped")));
        }),
    });
    const pending = pool.acquire("render-mcp");
    await Promise.resolve();
    await pool.stop();
    expect(seen?.aborted).toBe(true);
    expect(await pending).toMatchObject({ availability: "unreachable" });
  });

  it("closes a child whose start finishes after stop began", async () => {
    const connection = new FakeConnection();
    let release!: (value: ServerConnection) => void;
    const pool = new ServerPool({
      resolve: configured,
      connect: () => new Promise<ServerConnection>((resolve) => (release = resolve)),
    });
    const pending = pool.acquire("render-mcp");
    await Promise.resolve();
    const stopping = pool.stop();
    release(connection);
    await stopping;
    expect(connection.closeCalls).toBe(1);
    expect(await pending).toMatchObject({ availability: "unreachable" });
  });
});
