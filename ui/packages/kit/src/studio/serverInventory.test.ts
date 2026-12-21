import { describe, expect, it } from "vitest";
import {
  SERVER_ERROR_CODES,
  SERVER_IDS,
  SERVER_INVENTORY,
  findTool,
  pathInputs,
  requiresPath,
  type ServerId,
  type ToolContract,
} from "./serverInventory.ts";

const names = (filter: (tool: ToolContract) => boolean) =>
  SERVER_IDS.flatMap((id) => SERVER_INVENTORY[id].tools.filter(filter).map((tool) => `${id}/${tool.name}`)).sort();

describe("server inventory", () => {
  it("covers exactly the six existing servers", () => {
    expect([...SERVER_IDS].sort()).toEqual([
      "comparer-mcp",
      "musicxml-abc-mcp",
      "omr-mcp",
      "pitch-mcp",
      "render-mcp",
      "synth-mcp",
    ]);
    expect(Object.keys(SERVER_INVENTORY).sort()).toEqual([...SERVER_IDS].sort());
  });

  it("gives every server health_check and list_capabilities, and describe_score to all but OMR", () => {
    for (const id of SERVER_IDS) {
      expect(findTool(id, "health_check")?.results).toEqual(["checks", "status"]);
      expect(findTool(id, "list_capabilities")?.delivery.kind).toBe("text");
      expect(findTool(id, "describe_score") !== undefined).toBe(id !== "omr-mcp");
    }
  });

  it("marks the app-only tools", () => {
    expect(names((tool) => tool.visibility === "app")).toEqual([
      "comparer-mcp/export_diff_scores",
      "comparer-mcp/get_diff_changes",
      "comparer-mcp/get_diff_scores",
      "musicxml-abc-mcp/get_abc",
      "omr-mcp/get_recognized_score",
      "omr-mcp/get_source_preview",
      "pitch-mcp/get_score_for_session",
      "pitch-mcp/push_audio_chunk",
      "render-mcp/get_pdf",
      "render-mcp/get_score_xml",
      "render-mcp/read_pdf_chunk",
      "render-mcp/render_page_svg",
      "synth-mcp/get_score_xml",
      "synth-mcp/read_audio_chunk",
    ]);
  });

  it("marks the deprecated tools", () => {
    expect(names((tool) => tool.deprecated === true)).toEqual([
      "comparer-mcp/compare_musicxml",
      "comparer-mcp/compare_musicxml_files",
      "comparer-mcp/generate_comparison_report",
      "comparer-mcp/list_changes",
      "comparer-mcp/quick_similarity",
      "omr-mcp/list_supported_formats",
    ]);
  });

  it("records required inputs and structured results of the tools the Studio calls", () => {
    expect(findTool("render-mcp", "render_page_svg")).toMatchObject({
      required: ["musicxml", "page", "width_px", "zoom"],
      results: ["page", "page_count", "svg"],
    });
    expect(findTool("musicxml-abc-mcp", "apply_abc_edit")).toMatchObject({
      // part and measures are required with a score, but an export's abc_id replaces all three (APP-10).
      required: ["abc"],
      optional: ["musicxml", "musicxml_path", "abc_id", "part", "measures", "return"],
    });
    expect(findTool("pitch-mcp", "push_audio_chunk")?.required).toEqual(["session_id", "pcm_b64", "sample_rate"]);
    expect(findTool("comparer-mcp", "get_diff_scores")?.results).toEqual([
      "diff_id",
      "legend",
      "reference_musicxml",
      "target_musicxml",
    ]);
  });

  it("names how each tool delivers its result", () => {
    const by = (kind: string) => names((tool) => tool.delivery.kind === kind);
    expect(by("score")).toEqual([
      "comparer-mcp/export_annotated_musicxml",
      "musicxml-abc-mcp/abc_to_musicxml",
      "musicxml-abc-mcp/apply_abc_edit",
      "omr-mcp/get_recognized_score",
      "omr-mcp/recognize_sheet",
      "omr-mcp/recognize_sheets",
    ]);
    expect(by("file")).toEqual([
      "comparer-mcp/export_diff_scores",
      "omr-mcp/recognize_sheet_to_file",
      "render-mcp/render_to_image",
      "render-mcp/render_to_pdf",
    ]);
    expect(findTool("synth-mcp", "synthesize")?.delivery).toEqual({
      kind: "artifact",
      idKey: "audio_id",
      chunkTool: "read_audio_chunk",
      mediaType: "audio/wav",
    });
    // The starting-pitches clip is read by id like a track; the tool still writes the file too.
    expect(findTool("synth-mcp", "starting_pitches")?.delivery).toEqual(findTool("synth-mcp", "synthesize")?.delivery);
    expect(findTool("render-mcp", "get_pdf")?.delivery).toEqual({
      kind: "artifact",
      idKey: "pdf_id",
      chunkTool: "read_pdf_chunk",
      mediaType: "application/pdf",
    });
  });

  it("points every artifact at a chunk tool on the same server", () => {
    for (const id of SERVER_IDS) {
      for (const tool of SERVER_INVENTORY[id].tools) {
        if (tool.delivery.kind !== "artifact") continue;
        expect(tool.results).toContain(tool.delivery.idKey);
        expect(findTool(id, tool.delivery.chunkTool)?.delivery.kind).toBe("chunk");
      }
    }
  });

  it("separates tools that need a local path from those that also take inline data", () => {
    expect(names(requiresPath)).toEqual([
      "comparer-mcp/compare_musicxml_files",
      "omr-mcp/recognize_sheet_to_file",
      "pitch-mcp/analyze_recording",
    ]);
    const recognize = findTool("omr-mcp", "recognize_sheet");
    expect(recognize && requiresPath(recognize)).toBe(false);
    expect(recognize && pathInputs(recognize)).toEqual(["image"]);
    const synthesize = findTool("synth-mcp", "synthesize");
    expect(synthesize && pathInputs(synthesize)).toEqual(["musicxml_path", "output_path"]);
  });

  it("models the input alternatives in the real server schemas", () => {
    expect(findTool("synth-mcp", "synthesize")?.alternatives).toEqual([
      { kind: "exactlyOne", inputs: ["musicxml", "musicxml_path"] },
    ]);
    expect(findTool("pitch-mcp", "load_score")?.alternatives).toEqual([
      { kind: "atLeastOne", inputs: ["part", "part_id"] },
      { kind: "exactlyOne", inputs: ["musicxml", "musicxml_path"] },
    ]);
    expect(findTool("comparer-mcp", "compare_scores")?.alternatives).toEqual([
      { kind: "exactlyOne", inputs: ["reference_xml", "reference_path"] },
      { kind: "exactlyOne", inputs: ["target_xml", "target_path"] },
    ]);

    const scoreAlternatives = [
      "render-mcp/render_to_pdf",
      "render-mcp/render_to_image",
      "render-mcp/describe_score",
      "synth-mcp/get_parts",
      "synth-mcp/synthesize",
      "synth-mcp/starting_pitches",
      "synth-mcp/describe_score",
      "musicxml-abc-mcp/musicxml_to_abc",
      "musicxml-abc-mcp/apply_abc_edit",
      "musicxml-abc-mcp/describe_score",
      "pitch-mcp/analyze_recording",
      "pitch-mcp/load_score",
      "pitch-mcp/start_practice",
      "pitch-mcp/describe_score",
    ];
    for (const key of scoreAlternatives) {
      const [server, tool] = key.split("/") as [ServerId, string];
      expect(findTool(server, tool)?.alternatives, key).toContainEqual({
        kind: "exactlyOne",
        inputs: ["musicxml", "musicxml_path"],
      });
    }
    for (const tool of [
      "compare_scores",
      "compare_musicxml",
      "quick_similarity",
      "list_changes",
      "generate_comparison_report",
      "export_annotated_musicxml",
    ]) {
      expect(findTool("comparer-mcp", tool)?.alternatives, tool).toEqual([
        { kind: "exactlyOne", inputs: ["reference_xml", "reference_path"] },
        { kind: "exactlyOne", inputs: ["target_xml", "target_path"] },
      ]);
    }
    expect(findTool("comparer-mcp", "compare_musicxml_files")?.alternatives).toBeUndefined();
    expect(findTool("musicxml-abc-mcp", "abc_to_musicxml")?.alternatives).toBeUndefined();
  });

  it("lists every input once and keeps each tool name unique per server", () => {
    for (const id of SERVER_IDS) {
      const tools = SERVER_INVENTORY[id].tools.map((tool) => tool.name);
      expect(new Set(tools).size).toBe(tools.length);
      for (const tool of SERVER_INVENTORY[id].tools) {
        const inputs = [...tool.required, ...tool.optional];
        expect(new Set(inputs).size).toBe(inputs.length);
      }
    }
  });

  it("knows the shared error codes of the {error, error_code} envelope", () => {
    expect([...SERVER_ERROR_CODES].sort()).toEqual([
      "FILE_NOT_FOUND",
      "FILE_TOO_LARGE",
      "INVALID_INPUT",
      "INVALID_PARAMETER",
      "PROCESSING_FAILED",
      "RESOURCE_NOT_FOUND",
      "SESSION_NOT_FOUND",
      "UI_ASSET_MISSING",
      "UNSUPPORTED_FORMAT",
    ]);
  });

  it("lists PDF as an input format of the multi-page recognition tools, behind the omr-mcp pdf feature", () => {
    for (const name of ["recognize_sheets", "start_recognition"]) {
      expect(findTool("omr-mcp", name)?.inputFormats, name).toEqual([
        { format: "png" },
        { format: "jpeg" },
        { format: "pdf", feature: "pdf" },
      ]);
    }
    expect(findTool("omr-mcp", "get_recognition_job")?.optionalResults).toEqual(["page_sources"]);
    expect(findTool("omr-mcp", "recognize_sheets")?.optionalResults).toEqual(["page_sources"]);
    expect(findTool("render-mcp", "get_pdf")?.inputFormats).toBeUndefined();
  });
});
