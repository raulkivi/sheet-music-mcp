import { describe, expect, it } from "vitest";
import { outcomeOf } from "@sheet-music-mcp/ui-kit/studio/capabilityMap";
import { findTool, requiresPath, SERVER_IDS } from "@sheet-music-mcp/ui-kit/studio/serverInventory";
import { HOST_TOOL_ALLOWLIST, HOST_WORKFLOWS, isAllowedTool, isKnownServer, isPageCallable } from "./allowlist.ts";

describe("allowlist", () => {
  it("knows exactly the six servers", () => {
    for (const server of SERVER_IDS) expect(isKnownServer(server)).toBe(true);
    for (const name of ["evil-mcp", "", "render-mcp ", "__proto__", "constructor", "toString"]) {
      expect(isKnownServer(name)).toBe(false);
    }
  });

  it("allows health_check on every server and the View and PDF export tools on render-mcp (phase 3)", () => {
    expect([...HOST_TOOL_ALLOWLIST["render-mcp"]].sort()).toEqual(["get_pdf", "health_check", "read_pdf_chunk", "render_page_svg"]);
    for (const server of SERVER_IDS.filter((server) => server !== "render-mcp")) {
      expect([...HOST_TOOL_ALLOWLIST[server]], server).toEqual(["health_check"]);
    }
    for (const server of SERVER_IDS) {
      expect(isAllowedTool(server, "health_check")).toBe(true);
      expect(isAllowedTool(server, "__proto__")).toBe(false);
      expect(isAllowedTool(server, "render_to_pdf")).toBe(false);
    }
  });

  it("takes its tools from the Studio's action map, for the workflows this phase carries", () => {
    expect(HOST_WORKFLOWS).toEqual([{ action: "save_score" }, { action: "prepare_export", variant: "pdf" }]);
    const fromMap = new Set<string>();
    for (const { action, variant } of HOST_WORKFLOWS) {
      const outcome = outcomeOf(action, variant);
      const steps = outcome?.kind === "compound" ? outcome.steps : outcome === undefined ? [] : [outcome];
      for (const step of steps) if (step.kind === "tool") for (const tool of step.steps) fromMap.add(`${tool.server}/${tool.tool}`);
    }
    const allowed = SERVER_IDS.flatMap((server) => [...HOST_TOOL_ALLOWLIST[server]].filter((tool) => tool !== "health_check").map((tool) => `${server}/${tool}`));
    expect(allowed.sort()).toEqual([...fromMap].sort());
  });

  it("allows no tool that writes a server file, returns a path or cannot run without one", () => {
    for (const server of SERVER_IDS) {
      for (const name of HOST_TOOL_ALLOWLIST[server]) {
        const tool = findTool(server, name);
        expect(tool, `${server}/${name}`).toBeDefined();
        expect(["file", "score"]).not.toContain(tool!.delivery.kind);
        expect(requiresPath(tool!), `${server}/${name}`).toBe(false);
      }
    }
  });

  it("keeps chunk tools for the host's own reads: the page reads through read, not invoke", () => {
    expect(isPageCallable("render-mcp", "render_page_svg")).toBe(true);
    expect(isPageCallable("render-mcp", "get_pdf")).toBe(true);
    expect(isPageCallable("render-mcp", "read_pdf_chunk")).toBe(false);
    expect(isPageCallable("render-mcp", "render_to_pdf")).toBe(false);
    expect(isPageCallable("evil-mcp", "health_check")).toBe(false);
  });

  it("refuses any tool on an unknown server", () => {
    expect(isAllowedTool("evil-mcp", "health_check")).toBe(false);
  });
});
