// The six existing MCP servers and the tools each one lists, as the Studio may call them. Inputs and
// structured results mirror each tool's input and output schema; ui/test/studio-contracts.test.ts
// fails when a server adds, removes, hides or deprecates a tool without this inventory following.

/** The existing servers. The Studio adds no server of its own. */
export const SERVER_IDS = ["omr-mcp", "render-mcp", "synth-mcp", "musicxml-abc-mcp", "pitch-mcp", "comparer-mcp"] as const;
export type ServerId = (typeof SERVER_IDS)[number];

/** "app" tools carry `_meta.ui.visibility: ["app"]`: callable by a UI, hidden from the model. */
export type ToolVisibility = "public" | "app";

export interface InputAlternative {
  kind: "exactlyOne" | "atLeastOne";
  /** Inputs participating in the schema alternative; each member is a top-level required key. */
  inputs: readonly string[];
}

/** How a tool hands back its result. */
export type ToolDelivery =
  /** JSON in structuredContent, matching the tool's output schema. */
  | { kind: "structured" }
  /** Text content only; no output schema. */
  | { kind: "text" }
  /** A MusicXML score through deliver_score: inline in the content, or a server path ("return"). */
  | { kind: "score" }
  /** Writes a file on the server's machine and returns its path. The Studio does not call these. */
  | { kind: "file" }
  /** An opaque, expiring artifact id that the named chunk tool on the same server reads. */
  | { kind: "artifact"; idKey: string; chunkTool: string; mediaType: string }
  /** One base64 slice of an artifact: offset, length, byte_length and eof. */
  | { kind: "chunk" };

/** An input file format; `feature` names the optional server feature (list_capabilities) it needs. */
export interface InputFormat {
  format: string;
  feature?: string;
}

export interface ToolContract {
  name: string;
  visibility: ToolVisibility;
  /** Required inputs, in schema order. */
  required: readonly string[];
  /** Optional inputs, in schema order. */
  optional: readonly string[];
  /** Top-level keys of the structured result; empty when the tool has no output schema. */
  results: readonly string[];
  /** Result keys present only sometimes, such as `page_sources` when an input was a PDF. */
  optionalResults?: readonly string[];
  delivery: ToolDelivery;
  /** Allowed values of enumerated inputs. */
  enums?: Readonly<Record<string, readonly string[]>>;
  /** JSON Schema alternatives that supplement the tool's directly required inputs. */
  alternatives?: readonly InputAlternative[];
  /** The ui:// resource a host shows with the result; the Studio never opens it. */
  ui?: string;
  /** Inputs that take a local path or inline data, beyond the ones whose name ends in "path". */
  pathInputs?: readonly string[];
  /** File formats the path or inline inputs accept, when they differ by feature. */
  inputFormats?: readonly InputFormat[];
  deprecated?: boolean;
}

export interface ServerContract {
  server: ServerId;
  /** Python package under `<server>/src/`. */
  pythonPackage: string;
  /** Host segment of the server's ui:// resources. */
  uiNamespace: string;
  purpose: string;
  tools: readonly ToolContract[];
}

/**
 * Error codes of the shared `{error, error_code}` envelope (docs/conventions.md). Host-side codes
 * such as CANCELED live in StudioHost.ts.
 */
export const SERVER_ERROR_CODES = [
  "INVALID_INPUT",
  "INVALID_PARAMETER",
  "FILE_NOT_FOUND",
  "FILE_TOO_LARGE",
  "UNSUPPORTED_FORMAT",
  "PROCESSING_FAILED",
  "RESOURCE_NOT_FOUND",
  "SESSION_NOT_FOUND",
  "UI_ASSET_MISSING",
] as const;
export type ServerErrorCode = (typeof SERVER_ERROR_CODES)[number];

/** Server artifacts and recognition jobs expire after this long by default (sheet_music_mcp_core.artifacts). */
export const ARTIFACT_TTL_SECONDS = 3600;

/** Page images, plus PDF handouts when omr-mcp reports its `pdf` feature (the optional pypdfium2 extra). */
const OMR_PAGE_FORMATS: readonly InputFormat[] = [
  { format: "png" },
  { format: "jpeg" },
  { format: "pdf", feature: "pdf" },
];

const STRUCTURED: ToolDelivery = { kind: "structured" };
const TEXT: ToolDelivery = { kind: "text" };
const SCORE: ToolDelivery = { kind: "score" };
const FILE: ToolDelivery = { kind: "file" };
const CHUNK: ToolDelivery = { kind: "chunk" };
const SCORE_ALTERNATIVE: InputAlternative = { kind: "exactlyOne", inputs: ["musicxml", "musicxml_path"] };
const PART_ALTERNATIVE: InputAlternative = { kind: "atLeastOne", inputs: ["part", "part_id"] };
const REFERENCE_ALTERNATIVE: InputAlternative = { kind: "exactlyOne", inputs: ["reference_xml", "reference_path"] };
const TARGET_ALTERNATIVE: InputAlternative = { kind: "exactlyOne", inputs: ["target_xml", "target_path"] };
const COMPARISON_ALTERNATIVES = [REFERENCE_ALTERNATIVE, TARGET_ALTERNATIVE] as const;

/** Every tool each server lists, in the order its list_tools returns them. */
export const SERVER_INVENTORY: Readonly<Record<ServerId, ServerContract>> = {
  "omr-mcp": {
    server: "omr-mcp",
    pythonPackage: "omr_mcp",
    uiNamespace: "omr",
    purpose: "Sheet-music image to MusicXML (oemer or Audiveris).",
    tools: [
      {
        name: "recognize_sheet",
        visibility: "public",
        required: ["image"],
        optional: ["format", "engine", "return"],
        results: ["job_id", "metadata", "pages", "warnings"],
        delivery: SCORE,
        enums: { format: ["path", "base64"], engine: ["oemer", "audiveris"], return: ["auto", "path", "inline"] },
        ui: "ui://omr/recognition-review",
        pathInputs: ["image"],
      },
      {
        name: "recognize_sheet_to_file",
        visibility: "public",
        required: ["input_path"],
        optional: ["output_path", "engine"],
        results: [],
        delivery: FILE,
        enums: { engine: ["oemer", "audiveris"] },
      },
      {
        name: "recognize_sheets",
        visibility: "public",
        required: ["images"],
        optional: ["engine", "return"],
        results: ["job_id", "metadata", "pages", "warnings"],
        delivery: SCORE,
        enums: { engine: ["oemer", "audiveris"], return: ["auto", "path", "inline"] },
        ui: "ui://omr/recognition-review",
        pathInputs: ["images"],
        inputFormats: OMR_PAGE_FORMATS,
        optionalResults: ["page_sources"],
      },
      {
        name: "start_recognition",
        visibility: "public",
        required: ["images"],
        optional: ["engine"],
        results: ["job_id", "state"],
        delivery: STRUCTURED,
        enums: { engine: ["oemer", "audiveris"] },
        pathInputs: ["images"],
        inputFormats: OMR_PAGE_FORMATS,
      },
      {
        name: "get_recognition_job",
        visibility: "public",
        required: ["job_id"],
        optional: [],
        results: ["job_id", "state", "progress", "total", "message", "metadata", "pages", "warnings"],
        optionalResults: ["page_sources"],
        delivery: STRUCTURED,
      },
      {
        name: "cancel_recognition",
        visibility: "public",
        required: ["job_id"],
        optional: [],
        results: ["job_id", "state", "progress", "total", "message"],
        delivery: STRUCTURED,
      },
      {
        name: "get_recognized_score",
        visibility: "app",
        required: ["job_id"],
        optional: [],
        results: ["job_id", "musicxml"],
        delivery: SCORE,
        ui: "ui://omr/recognition-review",
      },
      {
        name: "get_source_preview",
        visibility: "app",
        required: ["job_id"],
        optional: ["page", "offset", "length"],
        results: ["artifact_id", "byte_length", "data_b64", "eof", "job_id", "length", "offset", "page"],
        delivery: CHUNK,
        ui: "ui://omr/recognition-review",
      },
      { name: "list_capabilities", visibility: "public", required: [], optional: [], results: [], delivery: TEXT },
      {
        name: "list_supported_formats",
        visibility: "public",
        required: [],
        optional: [],
        results: [],
        delivery: TEXT,
        deprecated: true,
      },
      {
        name: "health_check",
        visibility: "public",
        required: [],
        optional: [],
        results: ["checks", "status"],
        delivery: STRUCTURED,
        ui: "ui://omr/setup-doctor",
      },
    ],
  },
  "render-mcp": {
    server: "render-mcp",
    pythonPackage: "render_mcp",
    uiNamespace: "render",
    purpose: "MusicXML to PDF, PNG or SVG pages.",
    tools: [
      {
        name: "render_to_pdf",
        visibility: "public",
        required: [],
        optional: ["musicxml", "musicxml_path", "measures", "parts", "page_size", "output_path"],
        results: ["backend", "page_count", "pdf_path", "score_id"],
        delivery: FILE,
        ui: "ui://render/score-viewer",
        alternatives: [SCORE_ALTERNATIVE],
      },
      {
        name: "render_to_image",
        visibility: "public",
        required: [],
        optional: ["musicxml", "musicxml_path", "measures", "parts", "page", "format", "dpi", "page_size", "background", "output_path"],
        results: ["backend", "format", "height_px", "image_path", "page", "score_id", "total_pages", "width_px"],
        delivery: FILE,
        enums: { format: ["png", "svg"] },
        ui: "ui://render/score-viewer",
        alternatives: [SCORE_ALTERNATIVE],
      },
      { name: "list_capabilities", visibility: "public", required: [], optional: [], results: [], delivery: TEXT },
      {
        name: "health_check",
        visibility: "public",
        required: [],
        optional: [],
        results: ["checks", "status"],
        delivery: STRUCTURED,
        ui: "ui://render/setup-doctor",
      },
      {
        name: "describe_score",
        visibility: "public",
        required: [],
        optional: ["musicxml", "musicxml_path"],
        results: [],
        delivery: TEXT,
        alternatives: [SCORE_ALTERNATIVE],
      },
      {
        name: "render_page_svg",
        visibility: "app",
        required: ["musicxml", "page", "width_px", "zoom"],
        optional: ["text_font"],
        results: ["page", "page_count", "svg"],
        delivery: STRUCTURED,
        ui: "ui://render/score-viewer",
      },
      {
        name: "get_pdf",
        visibility: "app",
        required: ["musicxml"],
        optional: [],
        results: ["backend", "byte_length", "page_count", "pdf_id"],
        delivery: { kind: "artifact", idKey: "pdf_id", chunkTool: "read_pdf_chunk", mediaType: "application/pdf" },
        ui: "ui://render/score-viewer",
      },
      {
        name: "read_pdf_chunk",
        visibility: "app",
        required: ["pdf_id", "offset", "length"],
        optional: [],
        results: ["artifact_id", "byte_length", "data_b64", "eof", "length", "offset"],
        delivery: CHUNK,
        ui: "ui://render/score-viewer",
      },
      {
        name: "get_score_xml",
        visibility: "app",
        required: ["score_id"],
        optional: [],
        results: ["musicxml", "score_id"],
        delivery: STRUCTURED,
        ui: "ui://render/score-viewer",
      },
    ],
  },
  "synth-mcp": {
    server: "synth-mcp",
    pythonPackage: "synth_mcp",
    uiNamespace: "synth",
    purpose: "MusicXML to practice audio.",
    tools: [
      {
        name: "get_parts",
        visibility: "public",
        required: [],
        optional: ["musicxml", "musicxml_path"],
        results: ["parts"],
        delivery: STRUCTURED,
        alternatives: [SCORE_ALTERNATIVE],
      },
      {
        name: "synthesize",
        visibility: "public",
        required: [],
        optional: [
          "musicxml",
          "musicxml_path",
          "parts",
          "part_ids",
          "tempo_factor",
          "output_path",
          "measures",
          "repeat",
          "count_in_bars",
          "metronome",
          "timbre",
          "part_gains",
          "preset",
          "focus_part",
        ],
        results: ["audio_id", "byte_length", "channels", "count_in_seconds", "duration_seconds", "parts", "sample_rate", "tempo_factor"],
        delivery: { kind: "artifact", idKey: "audio_id", chunkTool: "read_audio_chunk", mediaType: "audio/wav" },
        enums: { timbre: ["score", "piano", "choir", "organ"], preset: ["learning", "karaoke", "equal"] },
        ui: "ui://synth/practice-player",
        alternatives: [SCORE_ALTERNATIVE],
      },
      {
        name: "starting_pitches",
        visibility: "public",
        required: [],
        optional: ["musicxml", "musicxml_path", "parts", "output_path"],
        // audio_id and byte_length are left out when there is no clip (no soundfont, or no notes).
        results: ["audio_id", "byte_length", "duration_seconds", "parts", "text"],
        optionalResults: ["audio_unavailable"],
        delivery: { kind: "artifact", idKey: "audio_id", chunkTool: "read_audio_chunk", mediaType: "audio/wav" },
        alternatives: [SCORE_ALTERNATIVE],
      },
      { name: "list_capabilities", visibility: "public", required: [], optional: [], results: [], delivery: TEXT },
      {
        name: "health_check",
        visibility: "public",
        required: [],
        optional: [],
        results: ["checks", "status"],
        delivery: STRUCTURED,
        ui: "ui://synth/setup-doctor",
      },
      {
        name: "describe_score",
        visibility: "public",
        required: [],
        optional: ["musicxml", "musicxml_path"],
        results: [],
        delivery: TEXT,
        alternatives: [SCORE_ALTERNATIVE],
      },
      {
        name: "read_audio_chunk",
        visibility: "app",
        required: ["audio_id", "offset", "length"],
        optional: [],
        results: ["artifact_id", "byte_length", "data_b64", "eof", "length", "offset"],
        delivery: CHUNK,
        ui: "ui://synth/practice-player",
      },
      {
        name: "get_score_xml",
        visibility: "app",
        required: ["audio_id"],
        optional: [],
        results: ["audio_id", "musicxml"],
        delivery: STRUCTURED,
        ui: "ui://synth/practice-player",
      },
    ],
  },
  "musicxml-abc-mcp": {
    server: "musicxml-abc-mcp",
    pythonPackage: "musicxml_abc_mcp",
    uiNamespace: "abc",
    purpose: "MusicXML and ABC conversion, validation and measure edits.",
    tools: [
      {
        name: "musicxml_to_abc",
        visibility: "public",
        required: [],
        optional: ["musicxml", "musicxml_path", "part", "part_id", "measures"],
        results: ["abc", "abc_id", "applies_to_score", "parts_included", "warnings"],
        delivery: STRUCTURED,
        ui: "ui://abc/workbench",
        alternatives: [SCORE_ALTERNATIVE],
      },
      {
        name: "abc_to_musicxml",
        visibility: "public",
        required: ["abc"],
        optional: ["abc_id", "return"],
        results: ["delivery", "musicxml_bytes", "warnings"],
        delivery: SCORE,
        enums: { return: ["auto", "path", "inline"] },
        ui: "ui://abc/workbench",
      },
      {
        name: "apply_abc_edit",
        visibility: "public",
        // The server's oneOf also accepts an export's abc_id in place of the score, part and
        // measures (APP-10); the Studio always sends a score, so only that pair is modeled here.
        required: ["abc"],
        optional: ["musicxml", "musicxml_path", "abc_id", "part", "measures", "return"],
        results: ["delivery", "measures", "measures_replaced", "musicxml_bytes", "part", "warnings"],
        delivery: SCORE,
        enums: { return: ["auto", "path", "inline"] },
        alternatives: [SCORE_ALTERNATIVE],
      },
      {
        name: "validate_abc",
        visibility: "public",
        required: ["abc"],
        optional: [],
        results: ["errors", "valid", "warnings"],
        delivery: STRUCTURED,
      },
      {
        name: "get_abc",
        visibility: "app",
        required: [],
        optional: ["abc_id"],
        results: ["abc", "abc_id", "applies_to_score", "parts_included", "warnings"],
        delivery: STRUCTURED,
        ui: "ui://abc/workbench",
      },
      { name: "list_capabilities", visibility: "public", required: [], optional: [], results: [], delivery: TEXT },
      {
        name: "health_check",
        visibility: "public",
        required: [],
        optional: [],
        results: ["checks", "status"],
        delivery: STRUCTURED,
        ui: "ui://abc/setup-doctor",
      },
      {
        name: "describe_score",
        visibility: "public",
        required: [],
        optional: ["musicxml", "musicxml_path"],
        results: [],
        delivery: TEXT,
        alternatives: [SCORE_ALTERNATIVE],
      },
    ],
  },
  "pitch-mcp": {
    server: "pitch-mcp",
    pythonPackage: "pitch_mcp",
    uiNamespace: "pitch",
    purpose: "Live and recorded singing against a score part.",
    tools: [
      {
        name: "analyze_recording",
        visibility: "public",
        required: ["audio_path"],
        optional: ["musicxml", "musicxml_path", "part", "part_id", "measures", "octave_shift"],
        results: [
          "accuracy_histogram",
          "avg_accuracy_cents",
          "highlights",
          "measures_covered",
          "note_accuracy",
          "part_id",
          "part_name",
        ],
        optionalResults: ["octave_shift"],
        delivery: STRUCTURED,
        alternatives: [PART_ALTERNATIVE, SCORE_ALTERNATIVE],
      },
      {
        name: "load_score",
        visibility: "public",
        required: [],
        optional: ["musicxml", "musicxml_path", "part", "part_id", "measures", "octave_shift"],
        results: ["duration_seconds", "measure_count", "part_id", "part_name", "session_id", "tempo_bpm"],
        delivery: STRUCTURED,
        ui: "ui://pitch/practice-coach",
        alternatives: [PART_ALTERNATIVE, SCORE_ALTERNATIVE],
      },
      {
        name: "start_practice",
        visibility: "public",
        required: ["part"],
        optional: ["musicxml", "musicxml_path", "tempo_bpm", "measures", "octave_shift"],
        results: ["duration_seconds", "measure_count", "part_id", "part_name", "session_id", "tempo_bpm"],
        delivery: STRUCTURED,
        ui: "ui://pitch/practice-coach",
        alternatives: [SCORE_ALTERNATIVE],
      },
      {
        name: "describe_score",
        visibility: "public",
        required: [],
        optional: ["musicxml", "musicxml_path"],
        results: [],
        delivery: TEXT,
        alternatives: [SCORE_ALTERNATIVE],
      },
      {
        name: "start_monitoring",
        visibility: "public",
        required: ["session_id"],
        optional: ["tempo_bpm", "source"],
        results: [],
        delivery: TEXT,
        enums: { source: ["server_mic", "pushed"] },
      },
      {
        name: "push_audio_chunk",
        visibility: "app",
        required: ["session_id", "pcm_b64", "sample_rate"],
        optional: [],
        results: ["accuracy_cents", "beat", "expected_note", "measure", "session_id", "status", "sung_pitch_hz"],
        delivery: STRUCTURED,
        ui: "ui://pitch/practice-coach",
      },
      {
        name: "get_current_position",
        visibility: "public",
        required: ["session_id"],
        optional: [],
        results: ["accuracy_cents", "beat", "expected_note", "measure", "session_id", "status", "sung_pitch_hz"],
        optionalResults: ["octave_shift"],
        delivery: STRUCTURED,
      },
      {
        name: "stop_monitoring",
        visibility: "public",
        required: ["session_id"],
        optional: [],
        results: ["session_id", "summary", "timed_out"],
        delivery: STRUCTURED,
      },
      { name: "list_sessions", visibility: "public", required: [], optional: [], results: [], delivery: TEXT },
      {
        name: "get_score_for_session",
        visibility: "app",
        required: ["session_id"],
        optional: [],
        results: ["musicxml", "session_id"],
        delivery: STRUCTURED,
        ui: "ui://pitch/practice-coach",
      },
      { name: "list_capabilities", visibility: "public", required: [], optional: [], results: [], delivery: TEXT },
      {
        name: "health_check",
        visibility: "public",
        required: [],
        optional: [],
        results: ["checks", "status"],
        delivery: STRUCTURED,
        ui: "ui://pitch/setup-doctor",
      },
    ],
  },
  "comparer-mcp": {
    server: "comparer-mcp",
    pythonPackage: "comparer_mcp",
    uiNamespace: "comparer",
    purpose: "Structured differences between two MusicXML scores.",
    tools: [
      {
        name: "compare_scores",
        visibility: "public",
        required: [],
        optional: ["reference_xml", "reference_path", "target_xml", "target_path", "detail", "parts", "measures", "options"],
        results: ["changes", "count", "detail", "diff_id", "part_diffs", "report", "similarity_score", "summary", "total_changes", "truncated", "warnings"],
        // Which keys come back depends on `detail`; the summary level has only detail, diff_id, similarity_score and summary.
        optionalResults: ["changes", "count", "part_diffs", "report", "total_changes", "truncated", "warnings"],
        delivery: STRUCTURED,
        enums: { detail: ["summary", "changes", "report", "full"] },
        ui: "ui://comparer/diff-viewer",
        alternatives: COMPARISON_ALTERNATIVES,
      },
      {
        name: "compare_musicxml",
        visibility: "public",
        required: [],
        optional: ["reference_xml", "reference_path", "target_xml", "target_path", "options"],
        results: ["part_diffs", "similarity_score", "summary"],
        optionalResults: ["warnings"],
        delivery: STRUCTURED,
        deprecated: true,
        alternatives: COMPARISON_ALTERNATIVES,
      },
      {
        name: "compare_musicxml_files",
        visibility: "public",
        required: ["reference_path", "target_path"],
        optional: ["options"],
        results: ["part_diffs", "similarity_score", "summary"],
        optionalResults: ["warnings"],
        delivery: STRUCTURED,
        deprecated: true,
      },
      {
        name: "quick_similarity",
        visibility: "public",
        required: [],
        optional: ["reference_xml", "reference_path", "target_xml", "target_path", "options"],
        results: [],
        delivery: TEXT,
        deprecated: true,
        alternatives: COMPARISON_ALTERNATIVES,
      },
      {
        name: "list_changes",
        visibility: "public",
        required: [],
        optional: ["reference_xml", "reference_path", "target_xml", "target_path", "part", "measures", "measure_range", "options"],
        results: [],
        delivery: TEXT,
        deprecated: true,
        alternatives: COMPARISON_ALTERNATIVES,
      },
      {
        name: "generate_comparison_report",
        visibility: "public",
        required: [],
        optional: ["reference_xml", "reference_path", "target_xml", "target_path", "options"],
        results: ["report", "similarity_score"],
        delivery: STRUCTURED,
        deprecated: true,
        alternatives: COMPARISON_ALTERNATIVES,
      },
      {
        name: "export_annotated_musicxml",
        visibility: "public",
        required: [],
        optional: ["reference_xml", "reference_path", "target_xml", "target_path", "options", "return"],
        results: [],
        delivery: SCORE,
        enums: { return: ["auto", "path", "inline"] },
        alternatives: COMPARISON_ALTERNATIVES,
      },
      {
        name: "get_diff_scores",
        visibility: "app",
        required: ["diff_id"],
        optional: [],
        results: ["diff_id", "legend", "reference_musicxml", "target_musicxml"],
        delivery: STRUCTURED,
        ui: "ui://comparer/diff-viewer",
      },
      {
        name: "get_diff_changes",
        visibility: "app",
        required: ["diff_id"],
        optional: [],
        results: ["changes", "count", "detail", "diff_id", "similarity_score", "summary", "total_changes", "truncated", "warnings"],
        optionalResults: ["warnings"],
        delivery: STRUCTURED,
        ui: "ui://comparer/diff-viewer",
      },
      {
        name: "export_diff_scores",
        visibility: "app",
        required: ["diff_id"],
        optional: [],
        results: ["legend", "reference_annotated_musicxml_path", "similarity_score", "target_annotated_musicxml_path"],
        delivery: FILE,
        ui: "ui://comparer/diff-viewer",
      },
      { name: "list_capabilities", visibility: "public", required: [], optional: [], results: [], delivery: TEXT },
      {
        name: "health_check",
        visibility: "public",
        required: [],
        optional: [],
        results: ["checks", "status"],
        delivery: STRUCTURED,
        ui: "ui://comparer/setup-doctor",
      },
      {
        name: "describe_score",
        visibility: "public",
        required: [],
        optional: ["musicxml", "musicxml_path"],
        results: [],
        delivery: TEXT,
        alternatives: [SCORE_ALTERNATIVE],
      },
    ],
  },
};

/** The named tool of a server, or undefined when the server does not list it. */
export function findTool(server: ServerId, name: string): ToolContract | undefined {
  return SERVER_INVENTORY[server].tools.find((tool) => tool.name === name);
}

const PATH_INPUT = /(^|_)path$/;

/** Inputs that may carry a local path: "*_path" names plus the tool's declared path-or-data inputs. */
export function pathInputs(tool: ToolContract): string[] {
  return [...tool.required, ...tool.optional].filter((input) => PATH_INPUT.test(input) || tool.pathInputs?.includes(input));
}

/** True when the tool cannot run without a local path, so a browser host cannot call it. */
export function requiresPath(tool: ToolContract): boolean {
  return tool.required.some((input) => PATH_INPUT.test(input));
}
