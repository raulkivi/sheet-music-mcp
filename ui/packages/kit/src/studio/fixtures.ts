// Versioned answers for FakeStudioHost: one per tool the capability map calls, shaped like the
// server's structured result, plus the content each answer turns into references. Bump
// FIXTURE_SET_VERSION when a fixture changes shape so recorded calls name the set they ran against.

import type { ProposedAction, ReferenceContent } from "./StudioHost.ts";
import type { ReferenceKind } from "./references.ts";
import type { ServerId } from "./serverInventory.ts";

export const FIXTURE_SET_VERSION = 3;

/** Content an answer hands back; the host turns each product into a reference. */
export interface FixtureProduct {
  kind: ReferenceKind;
  content: ReferenceContent;
  label?: string;
  mediaType?: string;
}

/**
 * One tool's answer. `data` mirrors the structured result (text-only tools put their text under
 * "text"); a "partial" state is a success with warnings worth showing.
 */
export interface StudioFixture {
  id: string;
  server: ServerId;
  tool: string;
  state?: "succeeded" | "partial";
  data: Readonly<Record<string, unknown>>;
  produces?: readonly FixtureProduct[];
}

/** The assistant's reply to one kind of request. */
export interface AssistantProposalFixture {
  id: string;
  title: string;
  explanation: string;
  actions: readonly ProposedAction[];
}

export interface AssistantFixture {
  reply: string;
  proposals: readonly AssistantProposalFixture[];
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const nested of Object.values(value)) deepFreeze(nested);
    Object.freeze(value);
  }
  return value;
}

const text = (body: string): ReferenceContent => ({ encoding: "text", text: body });
const base64 = (body: string): ReferenceContent => ({ encoding: "base64", base64: body });

const MUSICXML = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<score-partwise version="4.0">',
  '<work><work-title>Ave verum corpus</work-title></work>',
  '<part-list><score-part id="P1"><part-name>Alto</part-name></score-part></part-list>',
  '<part id="P1"><measure number="1"><attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>',
  "<note><pitch><step>F</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note>",
  "</measure></part>",
  "</score-partwise>",
].join("");
const EDITED_MUSICXML = MUSICXML.replace("<step>F</step>", "<step>D</step>");
const SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 1131"><title>Ave verum corpus, page 1</title></svg>';
const WAV_B64 = "UklGRiwAAABXQVZFZm10IBAAAAABAAEAIlYAACJWAAABAAgAZGF0YQgAAACAgICAgICAgA==";
const PDF_B64 = "JVBERi0xLjQKJSVFT0YK";
const JPEG_B64 =
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/2wBDAQkJCQwLDBgNDRgyIRwhMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjIyMjL/wAARCAABAAEDASIAAhEBAxEB/8QAHwAAAQUBAQEBAQEAAAAAAAAAAAECAwQFBgcICQoL/8QAtRAAAgEDAwIEAwUFBAQAAAF9AQIDAAQRBRIhMUEGE1FhByJxFDKBkaEII0KxwRVS0fAkM2JyggkKFhcYGRolJicoKSo0NTY3ODk6Q0RFRkdISUpTVFVWV1hZWmNkZWZnaGlqc3R1dnd4eXqDhIWGh4iJipKTlJWWl5iZmqKjpKWmp6ipqrKztLW2t7i5usLDxMXGx8jJytLT1NXW19jZ2uHi4+Tl5ufo6erx8vP09fb3+Pn6/8QAHwEAAwEBAQEBAQEBAQAAAAAAAAECAwQFBgcICQoL/8QAtREAAgECBAQDBAcFBAQAAQJ3AAECAxEEBSExBhJBUQdhcRMiMoEIFEKRobHBCSMzUvAVYnLRChYkNOEl8RcYGRomJygpKjU2Nzg5OkNERUZHSElKU1RVVldYWVpjZGVmZ2hpanN0dXZ3eHl6goOEhYaHiImKkpOUlZaXmJmaoqOkpaanqKmqsrO0tba3uLm6wsPExcbHyMnK0tPU1dbX2Nna4uPk5ebn6Onq8vP09fb3+Pn6/9oADAMBAAIRAxEAPwD3+iiigD//2Q==";

const chunk = (artifactId: string, data: string, bytes: number) => ({
  artifact_id: artifactId,
  byte_length: bytes,
  data_b64: data,
  eof: true,
  length: bytes,
  offset: 0,
});

const position = {
  accuracy_cents: 12,
  beat: 2,
  expected_note: "F4",
  measure: 19,
  session_id: "session-1",
  status: "sharp",
  sung_pitch_hz: 352.4,
};

const comparisonSummary = {
  total_parts_reference: 4,
  total_parts_target: 4,
  parts_matched: 4,
  parts_missing: [],
  parts_extra: [],
  total_measures: 46,
  measures_missing: 0,
  measures_extra: 0,
  total_notes_compared: 412,
  notes_identical: 409,
  notes_pitch_changed: 2,
  notes_duration_changed: 1,
  notes_substituted: 0,
  notes_missing: 0,
  notes_extra: 0,
  key_signature_diffs: 0,
  time_signature_diffs: 0,
};

const note = (pitch: string, midi: number) => ({
  pitch,
  midi,
  duration: 1,
  duration_type: "quarter",
  is_rest: false,
  is_chord: false,
  tie: null,
  lyrics: null,
  articulations: [],
});

const pitchChange = {
  measure_number: 21,
  beat: 1,
  voice: 1,
  operation: "PITCH_CHANGE",
  reference: note("F4", 65),
  target: note("E4", 64),
  interval_error: -1,
  part_name: "Alto",
};

type Answer = Omit<StudioFixture, "id">;

const ANSWERS: readonly Answer[] = [
  {
    server: "omr-mcp",
    tool: "start_recognition",
    data: { job_id: "job-1", state: "queued" },
  },
  {
    server: "omr-mcp",
    tool: "get_recognition_job",
    state: "partial",
    data: {
      job_id: "job-1",
      state: "partial",
      progress: 3,
      total: 3,
      message: "Recognition completed with warnings.",
      metadata: {
        engine: "oemer",
        staves_detected: 1,
        measures: 46,
        processing_time_ms: 41250,
        page_count: 3,
      },
      pages: [
        { index: 1, staves_detected: 1, measures: 16, has_preview: true },
        { index: 2, staves_detected: 1, measures: 16, has_preview: true },
        { index: 3, staves_detected: 1, measures: 14, has_preview: true },
      ],
      warnings: [
        { code: "LOW_CONFIDENCE", severity: "warning", message: "The alto note in bar 21 is unclear.", measure: 21, part: "Alto" },
        { code: "MISSING_LYRICS", severity: "info", message: "No lyrics were read on page 3." },
      ],
    },
  },
  {
    server: "omr-mcp",
    tool: "cancel_recognition",
    data: {
      job_id: "job-1",
      state: "canceled",
      progress: 0,
      total: 3,
      message: "Recognition canceled; its result cannot be published.",
    },
  },
  {
    server: "omr-mcp",
    tool: "recognize_sheets",
    data: {
      job_id: "job-1",
      metadata: { engine: "oemer", staves_detected: 8, measures: 46, processing_time_ms: 41250, page_count: 3 },
      pages: [
        { index: 1, staves_detected: 4, measures: 16, has_preview: true },
        { index: 2, staves_detected: 4, measures: 16, has_preview: true },
        { index: 3, staves_detected: 4, measures: 14, has_preview: true },
      ],
      warnings: [
        { code: "LOW_CONFIDENCE", severity: "warning", message: "The alto note in bar 21 is unclear.", measure: 21, part: "Alto" },
        { code: "MISSING_LYRICS", severity: "info", message: "No lyrics were read on page 3." },
      ],
    },
    produces: [{ kind: "score", content: text(MUSICXML), label: "Ave verum corpus" }],
  },
  {
    server: "omr-mcp",
    tool: "get_recognized_score",
    data: { job_id: "job-1", musicxml: MUSICXML },
    produces: [{ kind: "score", content: text(MUSICXML), label: "Ave verum corpus" }],
  },
  {
    server: "omr-mcp",
    tool: "get_source_preview",
    data: { ...chunk("preview-1", JPEG_B64, 634), job_id: "job-1", page: 1 },
    produces: [{ kind: "source-image", content: base64(JPEG_B64), label: "Page 1", mediaType: "image/jpeg" }],
  },
  {
    server: "render-mcp",
    tool: "render_page_svg",
    data: { page: 1, page_count: 2, svg: SVG },
    produces: [{ kind: "svg", content: text(SVG) }],
  },
  {
    server: "render-mcp",
    tool: "get_pdf",
    data: { backend: "verovio", byte_length: 15, page_count: 2, pdf_id: "pdf-artifact-1" },
    produces: [{ kind: "pdf", content: base64(PDF_B64) }],
  },
  { server: "render-mcp", tool: "read_pdf_chunk", data: chunk("pdf-artifact-1", PDF_B64, 15) },
  {
    server: "synth-mcp",
    tool: "synthesize",
    data: {
      audio_id: "audio-artifact-1",
      byte_length: 52,
      channels: 1,
      count_in_seconds: 0,
      duration_seconds: 92.5,
      parts: [
        { id: "P1", name: "Soprano", included: true, gain: 1 },
        { id: "P2", name: "Alto", included: true, gain: 1 },
        { id: "P3", name: "Tenor", included: true, gain: 1 },
        { id: "P4", name: "Bass", included: true, gain: 1 },
      ],
      sample_rate: 22050,
      tempo_factor: 0.75,
    },
    produces: [{ kind: "audio", content: base64(WAV_B64) }],
  },
  { server: "synth-mcp", tool: "read_audio_chunk", data: chunk("audio-artifact-1", WAV_B64, 52) },
  {
    server: "synth-mcp",
    tool: "get_score_xml",
    data: { audio_id: "audio-artifact-1", musicxml: MUSICXML },
  },
  {
    server: "pitch-mcp",
    tool: "load_score",
    data: { duration_seconds: 92.5, measure_count: 46, part_id: "P2", part_name: "Alto", session_id: "session-1", tempo_bpm: 72 },
  },
  {
    server: "pitch-mcp",
    tool: "start_practice",
    data: { duration_seconds: 92.5, measure_count: 46, part_id: "P2", part_name: "Alto", session_id: "session-1", tempo_bpm: 72 },
  },
  { server: "pitch-mcp", tool: "start_monitoring", data: { text: "Monitoring session-1 at 72 BPM from pushed audio." } },
  { server: "pitch-mcp", tool: "push_audio_chunk", data: position },
  { server: "pitch-mcp", tool: "get_current_position", data: position },
  {
    server: "pitch-mcp",
    tool: "get_score_for_session",
    data: { musicxml: MUSICXML, session_id: "session-1" },
  },
  {
    server: "pitch-mcp",
    tool: "list_sessions",
    data: {
      idle_timeout_minutes: 10,
      sessions: [{ idle_seconds: 0, part: "Alto", session_id: "session-1", state: "loaded" }],
    },
  },
  {
    server: "pitch-mcp",
    tool: "stop_monitoring",
    data: {
      session_id: "session-1",
      summary: {
        accuracy_histogram: { flat: 2, no_signal: 0, on_pitch: 31, sharp: 5, uncertain: 0 },
        avg_accuracy_cents: 12,
        highlights: [{ measure_start: 19, measure_end: 20, text: "sharp on F4 in m.19-20 (+32 cents avg)" }],
        measures_covered: 46,
      },
      timed_out: false,
    },
  },
  {
    server: "musicxml-abc-mcp",
    tool: "musicxml_to_abc",
    data: {
      abc: "X:1\nK:C\nL:1/4\nA B c d|\n",
      abc_id: "abc-fixture-1",
      applies_to_score: true,
      parts_included: ["P2"],
      warnings: [],
    },
  },
  { server: "musicxml-abc-mcp", tool: "validate_abc", data: { errors: [], valid: true, warnings: [] } },
  {
    server: "musicxml-abc-mcp",
    tool: "apply_abc_edit",
    data: { delivery: "inline", measures: [3, 4], measures_replaced: 2, musicxml_bytes: EDITED_MUSICXML.length, part: "P2", warnings: [] },
    produces: [{ kind: "score", content: text(EDITED_MUSICXML) }],
  },
  {
    server: "comparer-mcp",
    tool: "compare_scores",
    data: {
      changes: [pitchChange],
      count: 1,
      detail: "full",
      diff_id: "diff-1",
      part_diffs: [],
      report: "Alto, bar 21: F4 became E4.",
      similarity_score: 0.993,
      summary: comparisonSummary,
      total_changes: 1,
      truncated: false,
      warnings: [],
    },
    produces: [{ kind: "comparison", content: text(JSON.stringify({ summary: comparisonSummary, changes: [pitchChange] })) }],
  },
  {
    server: "comparer-mcp",
    tool: "get_diff_scores",
    data: {
      diff_id: "diff-1",
      legend: { PITCH_CHANGE: "#FF8800", DURATION_CHANGE: "#2266CC", SUBSTITUTION: "#AA22AA", INSERTION: "#22AA22", DELETION: "#CC2222" },
      reference_musicxml: MUSICXML,
      target_musicxml: EDITED_MUSICXML,
    },
    produces: [
      { kind: "score", content: text(MUSICXML), label: "Reference, annotated" },
      { kind: "score", content: text(EDITED_MUSICXML), label: "Target, annotated" },
    ],
  },
];

/** Every fixture, frozen so no test can change one for the next. */
export const STUDIO_FIXTURES: readonly StudioFixture[] = deepFreeze(
  ANSWERS.map((answer) => ({ id: `${answer.server}/${answer.tool}@${FIXTURE_SET_VERSION}`, ...answer })),
);

/** The fixture for a tool, or undefined when the set has none. */
export function fixtureFor(server: ServerId, tool: string): StudioFixture | undefined {
  return STUDIO_FIXTURES.find((fixture) => fixture.server === server && fixture.tool === tool);
}

/** Assistant replies by request kind; every proposed action resolves through the capability map. */
export const ASSISTANT_FIXTURES: Readonly<Record<"chat" | "explain" | "revise", AssistantFixture>> = deepFreeze({
  chat: {
    reply: "Your last take drifted sharp in bars 19–22. Practice that phrase slowly with the alto line leading.",
    proposals: [
      {
        id: "focus-phrase",
        title: "Focus on bars 19–22",
        explanation: "Select the alto part, slow the practice track and turn its loop on.",
        actions: [
          { action: "select_voice", params: { part: "P2" } },
          { action: "set_tempo", params: { factor: 0.65 } },
          { action: "set_loop", params: { enabled: true } },
        ],
      },
    ],
  },
  explain: {
    reply: "Bar 21 is flagged because the alto note was read as E4 on the photo and as F4 in the edition.",
    proposals: [],
  },
  revise: {
    reply: "This version moves the alto down a third in bars 3–4 so the line stays below the soprano.",
    proposals: [
      {
        id: "alto-bars-3-4",
        title: "Lower the alto in bars 3–4",
        explanation: "Validates the ABC first, then applies it as a new version of the score.",
        actions: [
          { action: "apply_edit", params: { part: "P2", measures: [3, 4], abc: "d2 f2|" } },
        ],
      },
    ],
  },
});
