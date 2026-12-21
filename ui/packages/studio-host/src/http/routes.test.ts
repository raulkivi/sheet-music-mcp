import { describe, expect, it } from "vitest";
import { STUDIO_WIRE } from "@sheet-music-mcp/ui-kit/studio/HttpStudioHost";
import type { StudioHost } from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import { API_ROUTE_PATHS, runApiRoute } from "./routes.ts";

describe("the API routes", () => {
  it("offers the StudioHost methods only: no route reads or changes the launch config (security 5)", () => {
    // invoke runs on the live socket and the import is the upload route (server.ts).
    expect([...API_ROUTE_PATHS].sort()).toEqual([STUDIO_WIRE.paths.discover, STUDIO_WIRE.paths.read, STUDIO_WIRE.paths.deliver, STUDIO_WIRE.paths.ask].sort());
    expect(Object.keys(STUDIO_WIRE.paths).sort()).toEqual(["ask", "deliver", "discover", "importFiles", "live", "read"]);
  });

  it("runs the route a path names and nothing for any other path", async () => {
    const calls: string[] = [];
    const host = {
      discover: async () => (calls.push("discover"), "d"),
      read: async () => (calls.push("read"), "r"),
      deliver: async () => (calls.push("deliver"), "v"),
      ask: async () => (calls.push("ask"), "a"),
    } as unknown as StudioHost;
    const signal = new AbortController().signal;
    const body = { reference: {}, request: {} };
    for (const path of API_ROUTE_PATHS) expect(await runApiRoute(host, path, body, signal)).toBeDefined();
    expect(calls).toEqual(["discover", "read", "deliver", "ask"]);
    for (const path of ["/api/constructor", "/api/__proto__", "/api/import", "/api/live", "/api/discover/", ""]) {
      expect(runApiRoute(host, path, body, signal)).toBeUndefined();
    }
    expect(calls).toHaveLength(4);
    expect(() => runApiRoute(host, STUDIO_WIRE.paths.read, {}, signal)).toThrow(/reference/);
  });
});
