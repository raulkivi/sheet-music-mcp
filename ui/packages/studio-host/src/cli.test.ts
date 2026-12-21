import { describe, expect, it } from "vitest";
import type { CapabilitySnapshot } from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import { SERVER_IDS } from "@sheet-music-mcp/ui-kit/studio/serverInventory";
import { formatSnapshot, parseCliArgs, UsageError } from "./cli.ts";

describe("parseCliArgs", () => {
  it("defaults to the checkout that holds this package", () => {
    expect(parseCliArgs([], "/repo")).toEqual({ kind: "checkout", repoRoot: "/repo", serverLogs: false });
  });

  it("reads a config file, an output root and the server log switch", () => {
    expect(parseCliArgs(["--config", "host.json", "--output-root", "/tmp/out", "--server-logs"], "/repo")).toEqual({
      kind: "config",
      configFile: "host.json",
      outputRoot: "/tmp/out",
      serverLogs: true,
    });
    expect(parseCliArgs(["--checkout", "/other"], "/repo")).toMatchObject({ kind: "checkout", repoRoot: "/other" });
  });

  it("refuses unknown options, missing values and both sources at once", () => {
    expect(() => parseCliArgs(["--listen", "0.0.0.0"], "/repo")).toThrow(UsageError);
    expect(() => parseCliArgs(["--config"], "/repo")).toThrow(UsageError);
    expect(() => parseCliArgs(["--config", "a.json", "--checkout", "/r"], "/repo")).toThrow(UsageError);
  });

  it("recognizes help", () => {
    expect(parseCliArgs(["--help"], "/repo")).toEqual({ kind: "help" });
  });
});

describe("formatSnapshot", () => {
  it("prints one row per server with availability, health and tool count", () => {
    const servers = Object.fromEntries(
      SERVER_IDS.map((server) => [server, { server, availability: "not_configured", tools: [] }]),
    ) as unknown as CapabilitySnapshot["servers"];
    const snapshot: CapabilitySnapshot = {
      servers: {
        ...servers,
        "render-mcp": { server: "render-mcp", availability: "reachable", readiness: "ready", tools: ["a", "b"] },
        "pitch-mcp": { server: "pitch-mcp", availability: "unreachable", tools: [] },
      },
      assistant: "not_configured",
      observedAt: "2026-12-21T10:00:00.000Z",
    };
    const text = formatSnapshot(snapshot);
    const lines = text.trimEnd().split("\n");
    expect(lines[0]).toMatch(/^Server\s+Availability\s+Health\s+Tools$/);
    expect(lines).toHaveLength(1 + SERVER_IDS.length + 1);
    expect(text).toMatch(/render-mcp\s+reachable\s+ready\s+2/);
    expect(text).toMatch(/pitch-mcp\s+unreachable\s+-\s+0/);
    expect(text).toMatch(/omr-mcp\s+not configured\s+-\s+0/);
    expect(lines.at(-1)).toBe("Assistant: not configured (no assistant in this release)");
  });
});
