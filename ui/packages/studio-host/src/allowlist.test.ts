import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { outcomeOf } from "@sheet-music-mcp/ui-kit/studio/capabilityMap";
import { findTool, requiresPath, SERVER_IDS } from "@sheet-music-mcp/ui-kit/studio/serverInventory";
import { ADAPTER_TOOLS, HOST_TOOL_ALLOWLIST, HOST_WORKFLOWS, isAllowedTool, isKnownServer, isPageCallable } from "./allowlist.ts";
import { forcesInlineReturn, scoreFields } from "./toolRules.ts";

describe("allowlist", () => {
  it("knows exactly the six servers", () => {
    for (const server of SERVER_IDS) expect(isKnownServer(server)).toBe(true);
    for (const name of ["evil-mcp", "", "render-mcp ", "__proto__", "constructor", "toString"]) {
      expect(isKnownServer(name)).toBe(false);
    }
  });

  it("allows health_check on every server, View and PDF export on render-mcp, Practice on synth-mcp, Coach on pitch-mcp, Edit and Compare", () => {
    expect([...HOST_TOOL_ALLOWLIST["render-mcp"]].sort()).toEqual(["get_pdf", "health_check", "read_pdf_chunk", "render_page_svg"]);
    expect([...HOST_TOOL_ALLOWLIST["synth-mcp"]].sort()).toEqual(["get_score_xml", "health_check", "read_audio_chunk", "starting_pitches", "synthesize"]);
    expect([...HOST_TOOL_ALLOWLIST["pitch-mcp"]].sort()).toEqual([
      "get_score_for_session",
      "health_check",
      "list_sessions",
      "load_score",
      "push_audio_chunk",
      "start_monitoring",
      "stop_monitoring",
    ]);
    expect([...HOST_TOOL_ALLOWLIST["musicxml-abc-mcp"]].sort()).toEqual(["apply_abc_edit", "health_check", "musicxml_to_abc", "validate_abc"]);
    expect([...HOST_TOOL_ALLOWLIST["comparer-mcp"]].sort()).toEqual(["compare_scores", "get_diff_scores", "health_check"]);
    expect([...HOST_TOOL_ALLOWLIST["omr-mcp"]].sort()).toEqual([
      "cancel_recognition",
      "get_recognition_job",
      "get_recognized_score",
      "get_source_preview",
      "health_check",
      "start_recognition",
    ]);
    for (const server of SERVER_IDS) {
      expect(isAllowedTool(server, "health_check")).toBe(true);
      expect(isAllowedTool(server, "__proto__")).toBe(false);
      expect(isAllowedTool(server, "render_to_pdf")).toBe(false);
    }
  });

  it("leaves out the tools that open the server microphone, write a file or read a path (phase 4)", () => {
    // start_practice opens the server microphone; get_current_position only polls it.
    expect(isAllowedTool("pitch-mcp", "start_practice")).toBe(false);
    expect(isAllowedTool("pitch-mcp", "get_current_position")).toBe(false);
    expect(isAllowedTool("pitch-mcp", "analyze_recording")).toBe(false);
    // Phase 5: the tools that take paths or write files for recognition and comparison.
    for (const tool of ["recognize_sheet", "recognize_sheets", "recognize_sheet_to_file"]) expect(isAllowedTool("omr-mcp", tool), tool).toBe(false);
    for (const tool of ["export_diff_scores", "export_annotated_musicxml", "compare_musicxml_files"]) expect(isAllowedTool("comparer-mcp", tool), tool).toBe(false);
    for (const tool of ["abc_to_musicxml", "get_abc", "describe_score"]) expect(isAllowedTool("musicxml-abc-mcp", tool), tool).toBe(false);
  });

  it("takes its tools from the Studio's action map, plus the few the Practice and Coach adapters call besides", () => {
    expect(HOST_WORKFLOWS).toEqual([
      { action: "save_score" },
      { action: "prepare_export", variant: "pdf" },
      { action: "set_playing", variant: "unprepared" },
      { action: "toggle_coaching", variant: "start_monitoring" },
      { action: "toggle_coaching", variant: "push_audio_chunk" },
      { action: "toggle_coaching", variant: "stop_monitoring" },
      { action: "apply_edit" },
      { action: "open_report" },
      { action: "prepare_export", variant: "annotated" },
      { action: "run_import", variant: "photo" },
      { action: "run_import", variant: "pdf" },
      { action: "rerun_recognition", variant: "oemer" },
      { action: "rerun_recognition", variant: "audiveris" },
    ]);
    const fromMap = new Set<string>();
    for (const { action, variant } of HOST_WORKFLOWS) {
      const outcome = outcomeOf(action, variant);
      const steps = outcome?.kind === "compound" ? outcome.steps : outcome === undefined ? [] : [outcome];
      for (const step of steps) if (step.kind === "tool") for (const tool of step.steps) fromMap.add(`${tool.server}/${tool.tool}`);
    }
    for (const { server, tool } of ADAPTER_TOOLS) fromMap.add(`${server}/${tool}`);
    const allowed = SERVER_IDS.flatMap((server) => [...HOST_TOOL_ALLOWLIST[server]].filter((tool) => tool !== "health_check").map((tool) => `${server}/${tool}`));
    expect(allowed.sort()).toEqual([...fromMap].sort());
  });

  it("lists, for each adapter tool, the page source that calls it", () => {
    for (const entry of ADAPTER_TOOLS) {
      const source = readFileSync(fileURLToPath(new URL(`../../../apps/${entry.calledFrom}`, import.meta.url)), "utf8");
      expect(source, `${entry.calledFrom} calls ${entry.tool}`).toContain(`"${entry.tool}"`);
    }
  });

  it("allows no tool that writes a server file, returns a path or cannot run without one", () => {
    for (const server of SERVER_IDS) {
      for (const name of HOST_TOOL_ALLOWLIST[server]) {
        const tool = findTool(server, name);
        expect(tool, `${server}/${name}`).toBeDefined();
        expect(tool!.delivery.kind, `${server}/${name}`).not.toBe("file");
        expect(requiresPath(tool!), `${server}/${name}`).toBe(false);
        // A tool that hands back a score writes a file unless asked for it inline: the host keeps
        // the score as a reference, and asks for "inline" wherever the tool has a return mode.
        if (tool!.delivery.kind === "score") {
          expect(scoreFields(server, name), `${server}/${name}`).not.toEqual([]);
          expect(forcesInlineReturn(server, name), `${server}/${name}`).toBe(tool!.optional.includes("return"));
        }
      }
    }
  });

  it("allows starting_pitches for Practice: its clip comes back as an audio_id the host copies", () => {
    expect(isAllowedTool("synth-mcp", "starting_pitches")).toBe(true);
    expect(isPageCallable("synth-mcp", "starting_pitches")).toBe(true);
    expect(ADAPTER_TOOLS).toContainEqual({ server: "synth-mcp", tool: "starting_pitches", calledFrom: "practice-player/player.ts" });
  });

  it("keeps chunk tools for the host's own reads: the page reads through read, not invoke", () => {
    expect(isPageCallable("render-mcp", "render_page_svg")).toBe(true);
    expect(isPageCallable("render-mcp", "get_pdf")).toBe(true);
    expect(isPageCallable("render-mcp", "read_pdf_chunk")).toBe(false);
    expect(isPageCallable("synth-mcp", "synthesize")).toBe(true);
    expect(isPageCallable("synth-mcp", "read_audio_chunk")).toBe(false);
    expect(isPageCallable("render-mcp", "render_to_pdf")).toBe(false);
    expect(isPageCallable("evil-mcp", "health_check")).toBe(false);
    // The host reads a recognition's page preview whole and answers an image reference.
    expect(isPageCallable("omr-mcp", "get_source_preview")).toBe(true);
  });

  it("refuses any tool on an unknown server", () => {
    expect(isAllowedTool("evil-mcp", "health_check")).toBe(false);
  });
});
