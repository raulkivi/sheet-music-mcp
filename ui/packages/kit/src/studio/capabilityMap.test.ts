import { describe, expect, it } from "vitest";
import {
  CAPABILITY_GAPS,
  GAP_IDS,
  PHASE2_ACTIONS,
  PHASE2_CONTROLS,
  STUDIO_ACTION_IDS,
  controlOutcomes,
  isStudioActionId,
  outcomeOf,
  resolveCapability,
  type ActionOutcome,
  type StudioActionId,
} from "./capabilityMap.ts";
import { SERVER_IDS, SERVER_INVENTORY, findTool, requiresPath } from "./serverInventory.ts";
import type { CapabilitySnapshot, ServerStatus } from "./StudioHost.ts";
import type { ServerId } from "./serverInventory.ts";

function everyOutcome(): Array<[string, ActionOutcome]> {
  return STUDIO_ACTION_IDS.flatMap((action) => {
    const contract = PHASE2_ACTIONS[action];
    if ("variants" in contract) {
      return Object.entries(contract.variants).map(([variant, outcome]): [string, ActionOutcome] => [`${action}:${variant}`, outcome]);
    }
    return [[action, contract] as [string, ActionOutcome]];
  });
}

function snapshot(change: Partial<Record<ServerId, Partial<ServerStatus>>> = {}, assistant: CapabilitySnapshot["assistant"] = "reachable"): CapabilitySnapshot {
  const servers = Object.fromEntries(
    SERVER_IDS.map((server) => [
      server,
      {
        server,
        availability: "reachable",
        tools: SERVER_INVENTORY[server].tools.map((tool) => tool.name),
        features: server === "omr-mcp" ? ["engine:oemer", "engine:audiveris"] : [],
        ...change[server],
      },
    ]),
  ) as Record<ServerId, ServerStatus>;
  return { servers, assistant, observedAt: "2026-01-01T00:00:00.000Z" };
}

describe("Phase 2 capability map", () => {
  it("gives every action a contract and every variant an outcome", () => {
    expect(Object.keys(PHASE2_ACTIONS).sort()).toEqual([...STUDIO_ACTION_IDS].sort());
    for (const [label, outcome] of everyOutcome()) {
      expect(["compound", "tool", "host", "assistant", "unsupported"], label).toContain(outcome.kind);
    }
  });

  it("binds every control to a known action", () => {
    for (const [control, binding] of Object.entries(PHASE2_CONTROLS)) {
      expect(isStudioActionId(binding.action), control).toBe(true);
      expect(controlOutcomes(control).length, control).toBeGreaterThan(0);
    }
  });

  it("calls only existing tools on the server that owns them", () => {
    for (const [label, outcome] of everyOutcome()) {
      const toolOutcomes = outcome.kind === "tool" ? [outcome] : outcome.kind === "compound" ? outcome.steps.filter((step) => step.kind === "tool") : [];
      for (const toolOutcome of toolOutcomes) {
        expect(toolOutcome.steps.length, label).toBeGreaterThan(0);
        for (const step of toolOutcome.steps) expect(findTool(step.server, step.tool), `${label} → ${step.tool}`).toBeDefined();
      }
    }
  });

  it("maps direct score downloads as compound prepare and host-deliver workflows", () => {
    const score = controlOutcomes("save-score");
    const recognized = controlOutcomes("save-recognized");
    expect(score).toEqual([
      {
        kind: "compound",
        steps: [
          { kind: "tool", steps: [{ server: "render-mcp", tool: "render_page_svg" }] },
          { kind: "host", uses: "deliver" },
        ],
      },
    ]);
    expect(recognized).toEqual([
      {
        kind: "compound",
        steps: [
          { kind: "host" },
          { kind: "host", uses: "deliver" },
        ],
      },
    ]);
  });

  it("never relies on deprecated, path-writing or path-requiring tools", () => {
    for (const [label, outcome] of everyOutcome()) {
      const toolOutcomes = outcome.kind === "tool" ? [outcome] : outcome.kind === "compound" ? outcome.steps.filter((step) => step.kind === "tool") : [];
      for (const toolOutcome of toolOutcomes) {
        for (const step of toolOutcome.steps) {
        const tool = findTool(step.server, step.tool);
        expect(tool?.deprecated, label).not.toBe(true);
        expect(tool?.delivery.kind, label).not.toBe("file");
        expect(tool && requiresPath(tool), label).toBe(false);
        }
      }
    }
  });

  it("exports the annotated comparison through get_diff_scores, never the path-returning export", () => {
    const annotated = outcomeOf("prepare_export", "annotated");
    expect(annotated?.kind === "tool" && annotated.steps.map((step) => step.tool)).toEqual(["compare_scores", "get_diff_scores"]);
  });

  it("requires the complete ABC proposal tool chain for edits", () => {
    const edit = outcomeOf("apply_edit");
    expect(edit?.kind === "tool" && edit.steps.map((step) => step.tool)).toEqual([
      "musicxml_to_abc",
      "validate_abc",
      "apply_abc_edit",
    ]);
    for (const missing of ["musicxml_to_abc", "validate_abc", "apply_abc_edit"]) {
      const tools = snapshot()["servers"]["musicxml-abc-mcp"].tools.filter(
        (tool) => tool !== missing,
      );
      expect(resolveCapability(
        "apply_edit",
        undefined,
        snapshot({ "musicxml-abc-mcp": { tools } }),
      )).toMatchObject({
        capability: "unsupported",
        reason: { code: "TOOL_UNAVAILABLE", tool: missing },
      });
    }
  });

  it("keeps navigation, review and edit selections in the host", () => {
    for (const action of ["set_mode", "select_score", "toggle_hunk", "select_diff", "resolve_issue"] as const) {
      expect(outcomeOf(action)?.kind, action).toBe("host");
    }
    expect(outcomeOf("set_import_source", "musicxml")).toEqual({ kind: "host" });
    expect(outcomeOf("set_import_source", "photo")).toEqual({ kind: "host" });
    expect(outcomeOf("prepare_export", "musicxml")?.kind).toBe("host");
  });

  it("keeps playback transport and timing local while content changes may synthesize", () => {
    expect(outcomeOf("set_playing", "prepared")).toEqual({ kind: "host" });
    expect(outcomeOf("set_playing", "unprepared")).toEqual(outcomeOf("select_voice"));
    for (const action of ["restart_playback", "set_progress", "set_loop", "toggle_loop", "set_tempo"] as const) {
      expect(outcomeOf(action), action).toEqual({ kind: "host" });
    }
    for (const action of ["select_voice", "toggle_count_in", "set_mix_mode"] as const) {
      const outcome = outcomeOf(action);
      expect(outcome?.kind, action).toBe("tool");
      expect(outcome?.kind === "tool" && outcome.steps.map((step) => step.tool), action).toEqual(["synthesize", "read_audio_chunk"]);
    }
    expect(outcomeOf("prepare_export", "audio")).toEqual(outcomeOf("select_voice"));
  });

  it("models coaching as lifecycle branches rather than one sequential tool chain", () => {
    const contract = PHASE2_ACTIONS.toggle_coaching;
    expect("variants" in contract).toBe(true);
    if (!("variants" in contract)) return;
    const branches = Object.fromEntries(
      Object.entries(contract.variants).map(([variant, outcome]) => [
        variant,
        outcome.kind === "tool" ? outcome.steps.map((step) => step.tool) : [],
      ]),
    );
    expect(branches).toEqual({
      start_practice: ["start_practice"],
      start_monitoring: ["start_monitoring"],
      push_audio_chunk: ["push_audio_chunk"],
      get_current_position: ["get_current_position"],
      stop_monitoring: ["stop_monitoring"],
    });
  });

  it("names the StudioHost method behind host actions that leave the Studio state", () => {
    expect(outcomeOf("browse_import")).toEqual({ kind: "host", uses: "importFiles" });
    expect(outcomeOf("run_import", "musicxml")).toEqual({ kind: "host", uses: "importFiles" });
    expect(outcomeOf("download_export")).toEqual({ kind: "host", uses: "deliver" });
    expect(outcomeOf("run_setup")).toEqual({ kind: "host", uses: "discover" });
    expect(outcomeOf("set_mode")).toEqual({ kind: "host" });
  });

  it("routes assistant actions through StudioHost.ask", () => {
    for (const action of ["send_message", "ask_revise", "explain"] as const) expect(outcomeOf(action)?.kind, action).toBe("assistant");
  });

  it("classifies every gap with a reason and refers only to known gaps", () => {
    const ids = Object.keys(CAPABILITY_GAPS);
    for (const gap of Object.values(CAPABILITY_GAPS)) {
      expect(["phase2-required", "degraded", "follow-up"]).toContain(gap.classification);
      expect(gap.reason.code).toMatch(/^[A-Z][A-Z_]+$/);
      expect(gap.reason.message.length).toBeGreaterThan(20);
    }
    const referenced = new Set<string>();
    for (const [, outcome] of everyOutcome()) {
      if (outcome.kind === "unsupported") referenced.add(outcome.gap);
      if (outcome.kind === "tool") for (const gap of outcome.gaps ?? []) referenced.add(gap);
    }
    expect([...referenced].sort()).toEqual(ids.sort());
  });

  it("marks controls without a Phase 2 capability as explicitly unsupported", () => {
    expect(outcomeOf("fix_setup")).toEqual({ kind: "unsupported", gap: "setup-repair" });
    expect(outcomeOf("set_setup_scenario")).toEqual({ kind: "unsupported", gap: "prototype-preview" });
    expect(outcomeOf("set_viewport")).toEqual({ kind: "unsupported", gap: "prototype-preview" });
    expect(outcomeOf("open_profile")).toEqual({ kind: "unsupported", gap: "accounts" });
    expect(CAPABILITY_GAPS["setup-repair"].classification).toBe("follow-up");
  });

  it("closes the frozen OMR job-control gap with the implemented tools", () => {
    for (const [name, required] of [
      ["start_recognition", ["images"]],
      ["get_recognition_job", ["job_id"]],
      ["cancel_recognition", ["job_id"]],
    ] as const) {
      expect(findTool("omr-mcp", name)?.required).toEqual(required);
    }
    const run = outcomeOf("run_import", "photo");
    expect(run?.kind === "tool" && run.steps.map((step) => step.tool)).toEqual([
      "start_recognition",
      "get_recognition_job",
      "get_recognized_score",
      "get_source_preview",
    ]);
    expect(run?.kind === "tool" && run.gaps).toBeUndefined();
  });

  it("asks for a variant when the outcome depends on one", () => {
    expect(outcomeOf("prepare_export")).toBeUndefined();
    expect(outcomeOf("prepare_export", "video")).toBeUndefined();
    expect(controlOutcomes("prepare-export", "PDF")).toEqual([outcomeOf("prepare_export", "pdf")]);
    expect(controlOutcomes("save-recognized")).toEqual([
      {
        kind: "compound",
        steps: [
          outcomeOf("prepare_export", "musicxml") as Extract<ActionOutcome, { kind: "host" | "tool" }>,
          { kind: "host", uses: "deliver" },
        ],
      },
    ]);
    expect(controlOutcomes("rerun")).toHaveLength(2);
    expect(controlOutcomes("no-such-control")).toEqual([]);
  });
});

describe("capability resolution", () => {
  it("is unknown before discovery for server-backed actions, but host actions always work", () => {
    expect(resolveCapability("set_playing", "prepared")).toEqual({ capability: "supported" });
    expect(resolveCapability("set_playing", "unprepared").capability).toBe("unknown");
    expect(resolveCapability("select_voice").capability).toBe("unknown");
    expect(resolveCapability("send_message").capability).toBe("unknown");
    expect(resolveCapability("set_mode")).toEqual({ capability: "supported" });
  });

  it("supports a tool action only when every step's tool is listed", () => {
    expect(resolveCapability("select_voice", undefined, snapshot())).toEqual({ capability: "supported" });
    const noChunks = snapshot({ "synth-mcp": { tools: ["synthesize", "health_check"] } });
    expect(resolveCapability("select_voice", undefined, noChunks)).toMatchObject({
      capability: "unsupported",
      reason: { code: "TOOL_UNAVAILABLE" },
    });
  });

  it("resolves compound actions through every preparation tool", () => {
    expect(resolveCapability("save_score").capability).toBe("unknown");
    const withoutRenderer = snapshot({ "render-mcp": { tools: ["get_pdf", "read_pdf_chunk"] } });
    expect(resolveCapability("save_score", undefined, withoutRenderer)).toMatchObject({
      capability: "unsupported",
      reason: { code: "TOOL_UNAVAILABLE", tool: "render_page_svg" },
    });
    expect(resolveCapability("save_score", undefined, snapshot()).capability).toBe("supported");
  });

  it("does not treat a healthy process as permission for a workflow", () => {
    const healthyButEmpty = snapshot({ "pitch-mcp": { availability: "reachable", tools: ["health_check"] } });
    for (const branch of ["start_practice", "start_monitoring", "push_audio_chunk", "get_current_position", "stop_monitoring"]) {
      expect(resolveCapability("toggle_coaching", branch, healthyButEmpty).capability).toBe("unsupported");
    }
  });

  it("explains an unreachable or unconfigured server", () => {
    expect(resolveCapability("validate_edit", undefined, snapshot({ "musicxml-abc-mcp": { availability: "unreachable" } }))).toMatchObject({
      capability: "unsupported",
      reason: { code: "SERVER_UNAVAILABLE" },
    });
    expect(resolveCapability("open_report", undefined, snapshot({ "comparer-mcp": { availability: "not_configured" } }))).toMatchObject({
      capability: "unsupported",
      reason: { code: "SERVER_UNAVAILABLE" },
    });
  });

  it("checks optional features such as the Audiveris engine", () => {
    expect(resolveCapability("rerun_recognition", "audiveris", snapshot()).capability).toBe("supported");
    expect(resolveCapability("rerun_recognition", "audiveris", snapshot({ "omr-mcp": { features: ["engine:oemer"] } }))).toMatchObject({
      capability: "unsupported",
      reason: { code: "FEATURE_UNAVAILABLE" },
    });
    const unreported = snapshot({ "omr-mcp": { features: undefined } });
    expect(resolveCapability("rerun_recognition", "audiveris", unreported).capability).toBe("unknown");
    expect(resolveCapability("rerun_recognition", "oemer", unreported).capability).toBe("supported");
  });

  it("reports the gap reason for an unsupported action", () => {
    expect(resolveCapability("fix_setup", undefined, snapshot())).toEqual({
      capability: "unsupported",
      reason: { ...CAPABILITY_GAPS["setup-repair"].reason, gap: "setup-repair" },
    });
  });

  it("gates PDF import on the omr-mcp pdf feature instead of a gap", () => {
    const pdf = { kind: "tool", requires: [{ server: "omr-mcp", feature: "pdf" }] };
    expect(outcomeOf("run_import", "pdf")).toMatchObject(pdf);
    expect(outcomeOf("set_import_source", "pdf")).toMatchObject(pdf);
    expect(GAP_IDS).not.toContain("pdf-import");
    const withPdf = snapshot({ "omr-mcp": { features: ["engine:oemer", "pdf"] } });
    expect(resolveCapability("run_import", "pdf", withPdf).capability).toBe("supported");
    expect(resolveCapability("run_import", "pdf", snapshot())).toMatchObject({
      capability: "unsupported",
      reason: { code: "FEATURE_UNAVAILABLE", server: "omr-mcp" },
    });
    expect(resolveCapability("run_import", "pdf", snapshot({ "omr-mcp": { features: undefined } })).capability).toBe("unknown");
  });

  it("depends on the assistant for assistant actions", () => {
    expect(resolveCapability("explain", undefined, snapshot()).capability).toBe("supported");
    expect(resolveCapability("explain", undefined, snapshot({}, "not_configured"))).toMatchObject({
      capability: "unsupported",
      reason: { code: "ASSISTANT_UNAVAILABLE" },
    });
  });

  it("rejects a variant the action does not define", () => {
    expect(resolveCapability("prepare_export" as StudioActionId, "video", snapshot())).toMatchObject({
      capability: "unsupported",
      reason: { code: "UNKNOWN_VARIANT" },
    });
  });
});
