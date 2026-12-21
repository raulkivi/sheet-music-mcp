// What the host does for particular tools beyond the generic call plan (phase 5: Edit, Compare and
// Import). Every rule is data keyed by a fixed "<server>/<tool>" name; nothing here is looked up and
// then called.
//
// - Reference inputs: the inputs whose content the host supplies from references. Every tool's
//   `musicxml` takes a score; comparer-mcp's compare_scores takes both scores; omr-mcp's
//   start_recognition takes a list of page images and PDFs, sent to the server as data URLs.
// - Inline scores: tools that hand back a score through deliver_score write a file and answer its
//   path unless asked for `return: "inline"`. The host always sends "inline" and refuses any other
//   mode, so these servers never write a file for the page. The score text in the answer becomes a
//   score reference (scoreFields); a result that names a file instead is refused.
// - Server ids: an export's abc_id is dropped from musicxml_to_abc's result and refused as an
//   input; comparer-mcp's diff_id is replaced by a comparison reference and taken back only as one.

import type { ReferenceKind } from "@sheet-music-mcp/ui-kit/studio/references";
import type { ServerId } from "@sheet-music-mcp/ui-kit/studio/serverInventory";

/** An input whose content comes from references: the kinds it takes, and whether a list. */
export interface ReferenceInput {
  kinds: readonly ReferenceKind[];
  list: boolean;
}

const SCORE_INPUT: ReferenceInput = Object.freeze({ kinds: Object.freeze(["score"] as ReferenceKind[]), list: false });
const PAGE_SOURCES: ReferenceInput = Object.freeze({ kinds: Object.freeze(["source-image", "pdf"] as ReferenceKind[]), list: true });

/** The most page images and PDFs one recognition takes. */
export const MAX_RECOGNITION_SOURCES = 20;

const REFERENCE_INPUTS: ReadonlyMap<string, Readonly<Record<string, ReferenceInput>>> = new Map<string, Readonly<Record<string, ReferenceInput>>>([
  ["comparer-mcp/compare_scores", { reference_xml: SCORE_INPUT, target_xml: SCORE_INPUT }],
  ["omr-mcp/start_recognition", { images: PAGE_SOURCES }],
]);

/** How the input takes references, or undefined when it takes none. */
export function referenceInput(server: ServerId, tool: string, input: string): ReferenceInput | undefined {
  if (input === "musicxml") return SCORE_INPUT;
  const inputs = REFERENCE_INPUTS.get(`${server}/${tool}`);
  return inputs !== undefined && Object.hasOwn(inputs, input) ? inputs[input] : undefined;
}

/** Tools whose answer carries scores as text: the result fields that hold them, in order. */
const SCORE_FIELDS: ReadonlyMap<string, readonly string[]> = new Map([
  ["musicxml-abc-mcp/apply_abc_edit", ["musicxml"]],
  ["omr-mcp/get_recognized_score", ["musicxml"]],
  ["comparer-mcp/get_diff_scores", ["reference_musicxml", "target_musicxml"]],
]);

/** The result fields whose score text becomes a score reference; empty for other tools. */
export function scoreFields(server: ServerId, tool: string): readonly string[] {
  return SCORE_FIELDS.get(`${server}/${tool}`) ?? [];
}

/**
 * Tools whose structured content is only a summary: the delivered score is in the first text
 * block's JSON, which the host reads too (musicxml-abc-mcp's apply_abc_edit).
 */
const SCORE_IN_TEXT: ReadonlySet<string> = new Set(["musicxml-abc-mcp/apply_abc_edit"]);

/** True when the score of this tool's result is in its text block, not its structured content. */
export function scoreInText(server: ServerId, tool: string): boolean {
  return SCORE_IN_TEXT.has(`${server}/${tool}`);
}

/**
 * Tools whose score results the Studio library keeps between runs (library.ts): an accepted edit
 * and a recognized score. The annotated scores of a comparison are made again when needed.
 */
const KEPT_SCORES: ReadonlySet<string> = new Set(["musicxml-abc-mcp/apply_abc_edit", "omr-mcp/get_recognized_score"]);

/** True when the library keeps this tool's score results. */
export function keepsInLibrary(server: ServerId, tool: string): boolean {
  return KEPT_SCORES.has(`${server}/${tool}`);
}

/** Score fields the page still receives as text besides the references (the comparison panes). */
const SCORE_TEXT_KEPT: ReadonlySet<string> = new Set(["comparer-mcp/get_diff_scores"]);

/** True when the page also receives the score text, not only its reference. */
export function keepsScoreText(server: ServerId, tool: string): boolean {
  return SCORE_TEXT_KEPT.has(`${server}/${tool}`);
}

/** Tools with a `return` mode, which the host always sets to "inline". */
const INLINE_RETURN: ReadonlySet<string> = new Set(["musicxml-abc-mcp/apply_abc_edit"]);

/** True when the host sends `return: "inline"` for this tool and refuses any other mode. */
export function forcesInlineReturn(server: ServerId, tool: string): boolean {
  return INLINE_RETURN.has(`${server}/${tool}`);
}

/** Inputs the page may not name: a server's own id of something the page never saw. */
const REFUSED_INPUTS: ReadonlyMap<string, readonly string[]> = new Map([
  ["musicxml-abc-mcp/apply_abc_edit", ["abc_id"]],
]);

export function refusedInputs(server: ServerId, tool: string): readonly string[] {
  return REFUSED_INPUTS.get(`${server}/${tool}`) ?? [];
}

/** Result keys the page never receives. */
const DROPPED_RESULTS: ReadonlyMap<string, readonly string[]> = new Map([
  ["musicxml-abc-mcp/musicxml_to_abc", ["abc_id"]],
]);

export function droppedResults(server: ServerId, tool: string): readonly string[] {
  return DROPPED_RESULTS.get(`${server}/${tool}`) ?? [];
}

/** A server id in a result that becomes a reference holding the result, and the kind of it. */
const ID_RESULTS: ReadonlyMap<string, { idKey: string; kind: ReferenceKind }> = new Map([
  ["comparer-mcp/compare_scores", { idKey: "diff_id", kind: "comparison" as ReferenceKind }],
]);

export function idResult(server: ServerId, tool: string): { idKey: string; kind: ReferenceKind } | undefined {
  return ID_RESULTS.get(`${server}/${tool}`);
}

/** Inputs that take a server id the page holds as a reference (besides artifact ids). */
const ID_INPUTS: Readonly<Record<ServerId, readonly string[]>> = Object.freeze({
  "omr-mcp": [],
  "render-mcp": [],
  "synth-mcp": [],
  "musicxml-abc-mcp": [],
  "pitch-mcp": [],
  "comparer-mcp": ["diff_id"],
});

export function idInputs(server: ServerId): readonly string[] {
  return ID_INPUTS[server];
}
