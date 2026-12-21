import { describe, expect, it } from "vitest";
import { STUDIO_WIRE } from "@sheet-music-mcp/ui-kit/studio/HttpStudioHost";
import type { StudioHost } from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import { API_ROUTE_PATHS, runApiRoute } from "./routes.ts";

describe("the API routes", () => {
  it("offers the StudioHost methods only: no route reads or changes the launch config (security 5)", () => {
    // invoke runs on the live socket and the import is the upload route (server.ts).
    // The library routes list and delete kept scores; neither takes or answers a location.
    const expected = [
      STUDIO_WIRE.paths.discover,
      STUDIO_WIRE.paths.read,
      STUDIO_WIRE.paths.deliver,
      STUDIO_WIRE.paths.ask,
      STUDIO_WIRE.paths.library,
      STUDIO_WIRE.paths.libraryDelete,
    ];
    expect([...API_ROUTE_PATHS].sort()).toEqual(expected.sort());
    expect(Object.keys(STUDIO_WIRE.paths).sort()).toEqual(["ask", "deliver", "discover", "importFiles", "library", "libraryDelete", "live", "read"]);
  });

  it("runs the route a path names and nothing for any other path", async () => {
    const calls: string[] = [];
    const host = {
      discover: async () => (calls.push("discover"), "d"),
      read: async () => (calls.push("read"), "r"),
      deliver: async () => (calls.push("deliver"), "v"),
      ask: async () => (calls.push("ask"), "a"),
      listLibrary: async () => (calls.push("listLibrary"), "l"),
      deleteFromLibrary: async (request: unknown) => (calls.push(`deleteFromLibrary ${JSON.stringify(request)}`), "x"),
    } as unknown as StudioHost;
    const signal = new AbortController().signal;
    const body = { reference: {}, request: { wholeLineage: true } };
    for (const path of API_ROUTE_PATHS) expect(await runApiRoute(host, path, body, signal)).toBeDefined();
    expect(calls).toEqual(["discover", "read", "deliver", "ask", "listLibrary", 'deleteFromLibrary {"wholeLineage":true}']);
    for (const path of ["/api/constructor", "/api/__proto__", "/api/import", "/api/live", "/api/discover/", ""]) {
      expect(runApiRoute(host, path, body, signal)).toBeUndefined();
    }
    expect(calls).toHaveLength(6);
    expect(() => runApiRoute(host, STUDIO_WIRE.paths.read, {}, signal)).toThrow(/reference/);
    expect(() => runApiRoute(host, STUDIO_WIRE.paths.libraryDelete, {}, signal)).toThrow(/request/);
  });

  it("answers that nothing is kept when the host has no library", async () => {
    const host = { discover: async () => "d" } as unknown as StudioHost;
    const signal = new AbortController().signal;
    expect(await runApiRoute(host, STUDIO_WIRE.paths.library, {}, signal)).toEqual({ ok: true, available: false });
    expect(await runApiRoute(host, STUDIO_WIRE.paths.libraryDelete, { request: {} }, signal)).toMatchObject({
      ok: false,
      error: { code: "RESOURCE_NOT_FOUND" },
    });
  });
});
