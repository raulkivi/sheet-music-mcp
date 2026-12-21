import { describe, expect, it } from "vitest";
// @ts-expect-error -- plain .mjs without type declarations
import { APPS } from "../../apps.config.mjs";
import { SERVER_INVENTORY, type ServerId } from "@sheet-music-mcp/ui-kit/studio/serverInventory";
import { NoSuchTool, type ToolBackend } from "./tool-backends.ts";
import { scopeToApp, toolsOfApp } from "./tool-scope.ts";

const everything: ToolBackend = {
  async callTool(call) {
    return { content: [{ type: "text", text: call.name }] };
  },
};

describe("toolsOfApp", () => {
  it("lists the tools of the one server that serves the page", () => {
    const tools = toolsOfApp("practice-coach")!;
    expect(tools.has("get_current_position")).toBe(true);
    expect(tools.has("render_page_svg")).toBe(false);
    expect(toolsOfApp("score-viewer")!.has("render_page_svg")).toBe(true);
  });

  it("for a page with several servers lists only the tools every one of them has", () => {
    const tools = toolsOfApp("setup-doctor")!;
    expect(tools.has("health_check")).toBe(true);
    expect(tools.has("render_page_svg")).toBe(false);
  });

  it("does not scope a page that no server serves", () => {
    expect(toolsOfApp("rehearsal-studio")).toBeUndefined();
  });

  it("knows every registered server", () => {
    for (const app of Object.values(APPS) as { targets: { server: string }[] }[]) {
      for (const target of app.targets) expect(SERVER_INVENTORY[target.server as ServerId], target.server).toBeDefined();
    }
  });
});

describe("scopeToApp", () => {
  it("refuses a tool the page's own server does not have, even when the backend would answer it", async () => {
    const scoped = scopeToApp(everything, "practice-coach");
    await expect(scoped.callTool({ name: "render_page_svg", arguments: {} })).rejects.toBeInstanceOf(NoSuchTool);
    await expect(scoped.callTool({ name: "get_current_position", arguments: {} })).resolves.toBeDefined();
  });

  it("passes everything for an unscoped page", async () => {
    await expect(scopeToApp(everything, "rehearsal-studio").callTool({ name: "anything" })).resolves.toBeDefined();
  });
});
