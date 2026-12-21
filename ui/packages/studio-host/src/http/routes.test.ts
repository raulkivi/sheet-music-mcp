import { describe, expect, it } from "vitest";
import { STUDIO_WIRE } from "@sheet-music-mcp/ui-kit/studio/HttpStudioHost";
import type { StudioHost } from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import { apiRoutes } from "./routes.ts";

describe("apiRoutes", () => {
  it("offers the StudioHost methods only: no route reads or changes the launch config (security 5)", () => {
    const routes = apiRoutes({} as StudioHost);
    // invoke runs on the live socket and the import is the upload route (server.ts).
    expect([...routes.keys()].sort()).toEqual([STUDIO_WIRE.paths.discover, STUDIO_WIRE.paths.read, STUDIO_WIRE.paths.deliver, STUDIO_WIRE.paths.ask].sort());
    expect(Object.keys(STUDIO_WIRE.paths).sort()).toEqual(["ask", "deliver", "discover", "importFiles", "live", "read"]);
  });
});
