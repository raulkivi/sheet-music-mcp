// Pure parsing of the render tools' contract and the fixed texts the viewer sends to the host.
// Anything sent to the model is a template filled with server-produced values; nothing from
// the MusicXML (titles, lyrics, credits) ever reaches a message.

import type { ToolResult } from "@sheet-music-mcp/ui-kit/host/HostBridge";
import { errorEnvelope } from "@sheet-music-mcp/ui-kit/host/toolErrors";

export type ScoreInput = { kind: "inline"; xml: string } | { kind: "path" } | { kind: "none" };

export interface SavedFile {
  path?: string;
  error?: string;
}

const MAX_PATH_CHARS = 512;

export function readScoreInput(args: Record<string, unknown>): ScoreInput {
  if (typeof args.musicxml === "string" && args.musicxml.trim() !== "") {
    return { kind: "inline", xml: args.musicxml };
  }
  if (typeof args.musicxml_path === "string" && args.musicxml_path !== "") return { kind: "path" };
  return { kind: "none" };
}

/** What the opening call asked for besides the score: a page, and whether it cut the score. */
export interface Opening {
  /** 1-based page from `render_to_image`'s `page`; 1 when absent or invalid. */
  page: number;
  /** `measures` or `parts` was given: the score to draw is the server's cut, not the input. */
  cut: boolean;
}

export function readOpening(args: Record<string, unknown>): Opening {
  const page = Number.isInteger(args.page) && (args.page as number) >= 1 ? (args.page as number) : 1;
  const cut = (Array.isArray(args.measures) && args.measures.length > 0) || (Array.isArray(args.parts) && args.parts.length > 0);
  return { page, cut };
}

/** The opaque `score_id` render-mcp adds to a successful render (APP-1); undefined otherwise. */
export function readScoreId(result: ToolResult): string | undefined {
  if (errorEnvelope(result)) return undefined;
  const id = result.structuredContent?.score_id;
  return typeof id === "string" && id !== "" ? id : undefined;
}

/** `get_score_xml` → the score as the render drew it; undefined for an error or another shape. */
export function readFetchedScore(result: ToolResult): string | undefined {
  if (errorEnvelope(result)) return undefined;
  const xml = result.structuredContent?.musicxml;
  return typeof xml === "string" && xml.trim() !== "" ? xml : undefined;
}

/** `render_to_pdf` → `pdf_path`; `render_to_image` → `image_path`; errors → `error_code`. */
export function readSavedFile(result: ToolResult): SavedFile {
  const failure = errorEnvelope(result);
  if (failure) return { error: failure.code };
  const data = result.structuredContent ?? {};
  const path = data.pdf_path ?? data.image_path;
  return typeof path === "string" && path !== "" ? { path } : {};
}

/** D6 fallback: asks the model to help open or share the file the render tool saved. */
export function helpMessage(path: string): string {
  const quoted = path.replace(/[\u0000-\u001f\u007f`]/g, "").slice(0, MAX_PATH_CHARS);
  return (
    "I could not download the file from the Score Viewer. Please help me open or share the " +
    `rendered score saved at \`${quoted}\`.`
  );
}

const PART_ID = /^[A-Za-z0-9_.-]{1,32}$/;

/** The part ID only: the part's name is score text and stays out of anything sent to the model. */
export function pageContext(page: number, pageCount: number, highlight: string | null = null): string {
  const base = `Score Viewer: the user is looking at page ${page} of ${pageCount}.`;
  return highlight !== null && PART_ID.test(highlight) ? `${base} Highlighted part ID: ${highlight}.` : base;
}
