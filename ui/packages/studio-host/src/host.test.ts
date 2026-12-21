import { afterEach, describe, expect, it, vi } from "vitest";
import { SERVER_IDS, type ServerId } from "@sheet-music-mcp/ui-kit/studio/serverInventory";
import type { StudioReference } from "@sheet-music-mcp/ui-kit/studio/references";
import { stdioConnector, type Connector, type ServerConnection, type ToolCallResult } from "./connection.ts";
import { CallLimiter } from "./callLimiter.ts";
import { createStudioHost, LocalStudioHost } from "./host.ts";
import type { LaunchSpec } from "./launchConfig.ts";
import { ServerPool } from "./pool.ts";
import { fakeSpec, isRunning } from "./testing.ts";

const CLOCK = () => new Date("2026-12-21T10:00:00.000Z");

function stubConnection(result: ToolCallResult | Error, tools = ["health_check", "render_page_svg"]): ServerConnection {
  return {
    pid: undefined,
    closed: new Promise(() => {}),
    listTools: async () => tools,
    callTool: async () => {
      if (result instanceof Error) throw result;
      return result;
    },
    close: async () => {},
  };
}

function hostWith(connection: ServerConnection, server: ServerId = "render-mcp"): LocalStudioHost {
  const pool = new ServerPool({
    resolve: (id) => (id === server ? { command: "fake", args: [], env: {} } : undefined),
    connect: async () => connection,
  });
  return new LocalStudioHost({ pool, clock: CLOCK });
}

const pools: ServerPool[] = [];
afterEach(async () => {
  await Promise.all(pools.splice(0).map((pool) => pool.stop()));
});

describe("LocalStudioHost.discover with real child processes", () => {
  it("reports a running fake server reachable with its tools, a missing command not configured and a crash unreachable", async () => {
    const specs: Partial<Record<ServerId, LaunchSpec>> = {
      "render-mcp": fakeSpec("ok"),
      "synth-mcp": { command: "/nonexistent/studio-host-test/uv", args: [], env: {} },
      "pitch-mcp": fakeSpec("crash"),
    };
    const pool = new ServerPool({ resolve: (server) => specs[server], connect: stdioConnector({ startTimeoutMs: 5_000 }) });
    pools.push(pool);
    const snapshot = await new LocalStudioHost({ pool, clock: CLOCK }).discover();

    expect(Object.keys(snapshot.servers).sort()).toEqual([...SERVER_IDS].sort());
    expect(snapshot.servers["render-mcp"]).toEqual({
      server: "render-mcp",
      availability: "reachable",
      readiness: "ready",
      tools: ["render_page_svg", "health_check"],
    });
    expect(snapshot.servers["synth-mcp"]).toEqual({ server: "synth-mcp", availability: "not_configured", tools: [] });
    expect(snapshot.servers["pitch-mcp"]).toEqual({ server: "pitch-mcp", availability: "unreachable", tools: [] });
    expect(snapshot.servers["omr-mcp"].availability).toBe("not_configured");
    expect(snapshot.assistant).toBe("not_configured");
    expect(snapshot.observedAt).toBe("2026-12-21T10:00:00.000Z");
  });

  it("stops every child it started when the host stops", async () => {
    const pids: number[] = [];
    const pool = new ServerPool({
      resolve: () => fakeSpec("ok"),
      connect: stdioConnector({ startTimeoutMs: 5_000, onSpawn: (pid) => pids.push(pid) }),
    });
    const host = new LocalStudioHost({ pool, clock: CLOCK });
    await host.discover();
    expect(pids).toHaveLength(SERVER_IDS.length);
    await host.stop();
    for (const pid of pids) expect(isRunning(pid)).toBe(false);
  });
});

describe("LocalStudioHost.discover", () => {
  it("marks a server whose health check fails as unavailable, keeping its tools", async () => {
    const host = hostWith(stubConnection({ isError: true, structuredContent: { error: "boom", error_code: "PROCESSING_FAILED" } }));
    const snapshot = await host.discover();
    expect(snapshot.servers["render-mcp"]).toMatchObject({ availability: "reachable", readiness: "unavailable" });
  });

  it("does not call health_check on a server that does not list it", async () => {
    const connection = stubConnection({ structuredContent: { status: "ready", checks: [] } }, ["render_page_svg"]);
    const callTool = vi.spyOn(connection, "callTool");
    const snapshot = await hostWith(connection).discover();
    expect(callTool).not.toHaveBeenCalled();
    expect(snapshot.servers["render-mcp"]).toEqual({ server: "render-mcp", availability: "reachable", tools: ["render_page_svg"] });
  });

  it("reports a server whose tool list fails as unreachable", async () => {
    const connection = stubConnection({});
    connection.listTools = async () => {
      throw new Error("connection closed");
    };
    expect((await hostWith(connection).discover()).servers["render-mcp"].availability).toBe("unreachable");
  });
});

describe("LocalStudioHost.invoke", () => {
  it("calls health_check and returns its report as data", async () => {
    const report = { status: "degraded", checks: [{ name: "fluidsynth", status: "warn" }] };
    const outcome = await hostWith(stubConnection({ structuredContent: report })).invoke({ server: "render-mcp", tool: "health_check" });
    expect(outcome).toEqual({ ok: true, state: "succeeded", data: report, references: [] });
  });

  it("reads a report sent as JSON text when there is no structured content", async () => {
    const report = { status: "ready", checks: [] };
    const outcome = await hostWith(stubConnection({ content: [{ type: "text", text: JSON.stringify(report) }] })).invoke({
      server: "render-mcp",
      tool: "health_check",
    });
    expect(outcome).toMatchObject({ ok: true, data: report });
  });

  it("refuses an unknown server without starting anything", async () => {
    const connect = vi.fn<Connector>();
    const host = new LocalStudioHost({ pool: new ServerPool({ resolve: () => fakeSpec("ok"), connect }), clock: CLOCK });
    const outcome = await host.invoke({ server: "evil-mcp" as ServerId, tool: "health_check" });
    expect(outcome).toMatchObject({ ok: false, state: "failed", error: { code: "TOOL_UNAVAILABLE", recoverable: false } });
    expect(connect).not.toHaveBeenCalled();
  });

  it("refuses a tool outside the allow-list without calling the server", async () => {
    const connection = stubConnection({ structuredContent: {} });
    const callTool = vi.spyOn(connection, "callTool");
    for (const tool of ["render_to_pdf", "shutdown", "__proto__", "read_pdf_chunk"]) {
      const outcome = await hostWith(connection).invoke({ server: "render-mcp", tool });
      expect(outcome).toMatchObject({ ok: false, state: "failed", error: { code: "TOOL_UNAVAILABLE" } });
    }
    expect(callTool).not.toHaveBeenCalled();
  });

  it("refuses references and parents, which this phase does not carry", async () => {
    const reference = { id: "r1" } as unknown as StudioReference;
    const host = hostWith(stubConnection({ structuredContent: {} }));
    expect(await host.invoke({ server: "render-mcp", tool: "health_check", refs: { musicxml: reference } })).toMatchObject({
      ok: false,
      error: { code: "TOOL_UNAVAILABLE" },
    });
    expect(await host.invoke({ server: "render-mcp", tool: "health_check", parent: reference })).toMatchObject({
      ok: false,
      error: { code: "TOOL_UNAVAILABLE" },
    });
  });

  it("refuses arguments larger than the request bound", async () => {
    const host = hostWith(stubConnection({ structuredContent: {} }));
    const outcome = await host.invoke({ server: "render-mcp", tool: "health_check", args: { pad: "x".repeat(70_000) } });
    expect(outcome).toMatchObject({ ok: false, error: { code: "FILE_TOO_LARGE" } });
    expect((outcome as { error: { error: string } }).error.error).toMatch(/64 KiB/);
  });

  it("reports a server that is not running as unavailable", async () => {
    const host = hostWith(stubConnection({}), "synth-mcp");
    expect(await host.invoke({ server: "render-mcp", tool: "health_check" })).toMatchObject({
      ok: false,
      error: { code: "SERVER_UNAVAILABLE", recoverable: true },
    });
  });

  it("maps a server error to its code and strips absolute paths", async () => {
    const outcome = await hostWith(
      stubConnection({
        isError: true,
        structuredContent: { error: "Cannot read /home/singer/a.musicxml", error_code: "FILE_NOT_FOUND" },
      }),
    ).invoke({ server: "render-mcp", tool: "health_check" });
    expect(outcome).toEqual({
      ok: false,
      state: "failed",
      error: { error: "Cannot read <path>", code: "FILE_NOT_FOUND", recoverable: false },
    });
  });

  it("strips absolute paths from a transport failure", async () => {
    const outcome = await hostWith(stubConnection(new Error("spawn /home/singer/.venv/bin/python EPIPE"))).invoke({
      server: "render-mcp",
      tool: "health_check",
    });
    expect(outcome).toMatchObject({ ok: false, error: { code: "SERVER_UNAVAILABLE" } });
    expect(JSON.stringify(outcome)).not.toContain("/home/");
  });

  it("settles as canceled when the request is aborted", async () => {
    const connection = stubConnection({ structuredContent: {} });
    connection.callTool = () => new Promise(() => {});
    const controller = new AbortController();
    const pending = hostWith(connection).invoke({ server: "render-mcp", tool: "health_check" }, { signal: controller.signal });
    controller.abort();
    expect(await pending).toMatchObject({ ok: false, state: "canceled", error: { code: "CANCELED" } });
  });
});

describe("LocalStudioHost call limits", () => {
  function poolFor(connection: ServerConnection): ServerPool {
    return new ServerPool({ resolve: () => ({ command: "fake", args: [], env: {} }), connect: async () => connection });
  }

  it("gives every tool call a timeout and aborts the call when it runs out", async () => {
    let seen: AbortSignal | undefined;
    const connection: ServerConnection = {
      ...stubConnection({}),
      callTool: (_name, _args, signal) => {
        seen = signal;
        return new Promise(() => {});
      },
    };
    const limiter = new CallLimiter({ maxConcurrent: 4, maxQueued: 4, timeoutMs: 40 });
    const host = new LocalStudioHost({ pool: poolFor(connection), clock: CLOCK, limiter });
    const outcome = await host.invoke({ server: "render-mcp", tool: "health_check" });
    expect(outcome).toMatchObject({ ok: false, state: "failed", error: { code: "SERVER_UNAVAILABLE" } });
    expect(seen?.aborted).toBe(true);
    // discover's health_check is bounded the same way.
    const snapshot = await host.discover();
    expect(snapshot.servers["render-mcp"].readiness).toBe("unavailable");
  });

  it("bounds the number of tool calls running at once and refuses beyond the queue", async () => {
    let running = 0;
    let most = 0;
    const release: Array<() => void> = [];
    const connection: ServerConnection = {
      ...stubConnection({}),
      callTool: async () => {
        running += 1;
        most = Math.max(most, running);
        await new Promise<void>((resolve) => release.push(resolve));
        running -= 1;
        return { structuredContent: { status: "ready", checks: [] } };
      },
    };
    const limiter = new CallLimiter({ maxConcurrent: 2, maxQueued: 2, timeoutMs: 10_000 });
    const host = new LocalStudioHost({ pool: poolFor(connection), clock: CLOCK, limiter });
    const calls = Array.from({ length: 5 }, () => host.invoke({ server: "render-mcp", tool: "health_check" }));
    while (release.length < 2) await new Promise((resolve) => setTimeout(resolve, 5));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(most).toBe(2);
    while (release.length > 0 || running > 0) {
      release.shift()?.();
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const outcomes = await Promise.all(calls);
    expect(outcomes.filter((outcome) => outcome.ok)).toHaveLength(4);
    expect(outcomes.filter((outcome) => !outcome.ok)).toEqual([
      expect.objectContaining({ error: expect.objectContaining({ code: "SERVER_UNAVAILABLE", error: expect.stringMatching(/busy/) }) }),
    ]);
    expect(most).toBe(2);
  });
});

describe("LocalStudioHost methods of later phases", () => {
  it("settles read, deliver, importFiles and ask with unavailable outcomes", async () => {
    const host = hostWith(stubConnection({}));
    const reference = { id: "r1" } as unknown as StudioReference;
    expect(await host.read(reference)).toMatchObject({ ok: false, error: { code: "SERVER_UNAVAILABLE" } });
    expect(await host.deliver({ reference })).toMatchObject({ ok: false, error: { code: "SERVER_UNAVAILABLE" } });
    expect(await host.importFiles({ accept: ["score"] })).toMatchObject({ ok: false, error: { code: "SERVER_UNAVAILABLE" } });
    expect(
      await host.ask({ kind: "chat", text: "hi", sessionId: "s", contextVersion: "c", history: [], context: {} }),
    ).toMatchObject({ ok: false, error: { code: "ASSISTANT_UNAVAILABLE" } });
  });
});

describe("createStudioHost", () => {
  it("builds launches from the config and skips a checkout folder that has no pyproject.toml", async () => {
    const connect = vi.fn<Connector>(async () => stubConnection({ structuredContent: { status: "ready", checks: [] } }));
    const host = createStudioHost({
      config: {
        servers: {
          "render-mcp": { kind: "checkout", directory: "/repo/render-mcp" },
          "synth-mcp": { kind: "checkout", directory: "/repo/missing" },
          "pitch-mcp": { kind: "uvx", version: "0.3.0" },
        },
      },
      outputRoot: "/out",
      env: { PATH: "/usr/bin" },
      connect,
      fileExists: (path) => path === "/repo/render-mcp/pyproject.toml",
      clock: CLOCK,
    });
    const snapshot = await host.discover();
    expect(snapshot.servers["render-mcp"].availability).toBe("reachable");
    expect(snapshot.servers["synth-mcp"].availability).toBe("not_configured");
    expect(snapshot.servers["pitch-mcp"].availability).toBe("reachable");
    const commands = connect.mock.calls.map(([spec]) => [spec.command, ...spec.args]).sort();
    expect(commands).toEqual([
      ["uv", "run", "--frozen", "--directory", "/repo/render-mcp", "render-mcp"],
      ["uvx", "pitch-mcp==0.3.0"],
    ]);
    await host.stop();
  });
});
