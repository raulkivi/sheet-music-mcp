import { describe, expect, it } from "vitest";
import { SERVER_IDS } from "@sheet-music-mcp/ui-kit/studio/serverInventory";
import { HOST_TOOL_ALLOWLIST, isAllowedTool, isKnownServer } from "./allowlist.ts";

describe("allowlist", () => {
  it("knows exactly the six servers", () => {
    for (const server of SERVER_IDS) expect(isKnownServer(server)).toBe(true);
    for (const name of ["evil-mcp", "", "render-mcp ", "__proto__", "constructor", "toString"]) {
      expect(isKnownServer(name)).toBe(false);
    }
  });

  it("allows only health_check in phase 1, on every server", () => {
    for (const server of SERVER_IDS) {
      expect([...HOST_TOOL_ALLOWLIST[server]]).toEqual(["health_check"]);
      expect(isAllowedTool(server, "health_check")).toBe(true);
      expect(isAllowedTool(server, "render_page_svg")).toBe(false);
      expect(isAllowedTool(server, "__proto__")).toBe(false);
    }
  });

  it("refuses any tool on an unknown server", () => {
    expect(isAllowedTool("evil-mcp", "health_check")).toBe(false);
  });
});
