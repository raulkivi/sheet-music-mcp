// What the host accepts from the page's upload: the kinds it imports, a content check per kind,
// and the label it keeps from the file's name. The name is only ever a label: the reference store
// chooses every file name, so nothing here is used as a path.

import { leaksLocalPath, type ReferenceKind } from "@sheet-music-mcp/ui-kit/studio/references";
import { studioError, type ImportOutcome, type RequestOptions, type StudioError } from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import { isZip, unpackMxl } from "./mxl.ts";

/** The largest file the page may upload: a 16 MiB score (docs/conventions.md). */
export const DEFAULT_MAX_UPLOAD_BYTES = 16 * 1024 * 1024;

/** One file the page uploaded: the kind it asked for, its name (a label only) and its bytes. */
export interface UploadedFile {
  kind: string;
  name: string;
  bytes: Uint8Array;
}

/** The host side of the page's upload, which the HTTP layer calls with the request's body. */
export interface StudioUploads {
  importUpload(file: UploadedFile, options?: RequestOptions): Promise<ImportOutcome>;
}

/** The kinds the upload takes: MusicXML scores (phase 3), and page images and PDFs to recognize (phase 5). */
export const UPLOAD_KINDS: readonly ReferenceKind[] = Object.freeze(["score", "source-image", "pdf"]);

const MAX_LABEL_CHARS = 100;
// Control characters and invisible formatting (bidirectional overrides, zero-width marks).
const HIDDEN = /[\u0000-\u001f\u007f-\u009f\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g;
const SCORE_EXTENSIONS = [".musicxml", ".xml", ".mxl"];
const SPACE = " \t\r\n";

/** The label for an uploaded file's name, or undefined when nothing usable is left. */
export function uploadLabel(name: string): string | undefined {
  const base = name.split(/[\\/]/).pop() ?? "";
  let label = base.replace(HIDDEN, "");
  const lower = label.toLowerCase();
  const extension = SCORE_EXTENSIONS.find((candidate) => lower.endsWith(candidate));
  if (extension !== undefined) label = label.slice(0, label.length - extension.length);
  label = Array.from(label.trim()).slice(0, MAX_LABEL_CHARS).join("").trim();
  if (label === "" || label === "." || label === ".." || leaksLocalPath(label)) return undefined;
  return label;
}

function unsupported(message: string): StudioError {
  return studioError("UNSUPPORTED_FORMAT", message);
}

function skipSpace(text: string, at: number): number {
  let index = at;
  while (index < text.length && SPACE.includes(text.charAt(index))) index += 1;
  return index;
}

// The only document type a score may carry: none of its own declarations (no internal subset) and
// either no external type or one of the MusicXML public types at its musicxml.org address or as a
// plain file name. Servers refuse the rest as well;
// the host does not hand them such a file in the first place.
const SAFE_DOCTYPE =
  /^<!DOCTYPE[ \t\r\n]+score-(?:partwise|timewise)(?:[ \t\r\n]+PUBLIC[ \t\r\n]+"-\/\/Recordare\/\/DTD MusicXML [0-9A-Za-z. ]*\/\/EN"[ \t\r\n]+"(?:https?:\/\/www\.musicxml\.org\/dtds\/)?[0-9A-Za-z_-]+\.dtd")?[ \t\r\n]*>$/;

/**
 * Index of the first element's `<`, past the XML declaration, processing instructions, comments
 * and at most one safe doctype; -1 when one never ends or the doctype is not a safe one.
 */
function rootStart(text: string): number {
  let at = skipSpace(text, 0);
  let doctypes = 0;
  for (;;) {
    let close: string;
    if (text.startsWith("<?", at)) close = "?>";
    else if (text.startsWith("<!--", at)) close = "-->";
    else if (text.startsWith("<!", at)) close = ">";
    else return at;
    const end = text.indexOf(close, at + 2);
    if (end < 0) return -1;
    if (close === ">") {
      doctypes += 1;
      if (doctypes > 1 || !SAFE_DOCTYPE.test(text.slice(at, end + 1))) return -1;
    }
    at = skipSpace(text, end + close.length);
  }
}

function isScoreRoot(text: string, at: number): boolean {
  for (const root of ["<score-partwise", "<score-timewise"]) {
    if (!text.startsWith(root, at)) continue;
    const next = text.charAt(at + root.length);
    return next !== "" && (next === ">" || next === "/" || SPACE.includes(next));
  }
  return false;
}

function checkScore(bytes: Uint8Array): StudioError | undefined {
  if (isZip(bytes)) {
    // An archive is unpacked once, by prepareUpload; the score inside it must be MusicXML text.
    return unsupported("The file is a compressed archive, not MusicXML text.");
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    return unsupported("The file is not UTF-8 text, so it is not a MusicXML score.");
  }
  if (text.includes("\u0000")) return unsupported("The file is not a MusicXML score.");
  const at = rootStart(text);
  if (at < 0 || !isScoreRoot(text, at)) return unsupported("The file is not a MusicXML score (score-partwise or score-timewise).");
  return undefined;
}

/** Undefined when the text is a MusicXML score the host keeps; otherwise why not. */
export function checkScoreText(bytes: Uint8Array): StudioError | undefined {
  return checkScore(bytes);
}

// The page formats omr-mcp reads, told by their first bytes only. Nothing else is taken: not SVG
// or HTML (which a browser would run), nor other image formats.
const SOURCE_MAGIC: ReadonlyArray<{ mediaType: string; magic: readonly number[] }> = [
  { mediaType: "image/png", magic: [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a] },
  { mediaType: "image/jpeg", magic: [0xff, 0xd8, 0xff] },
  { mediaType: "application/pdf", magic: [0x25, 0x50, 0x44, 0x46, 0x2d] },
];

/** The media type of a page image or PDF by its first bytes, or undefined for anything else. */
export function sourceMediaType(bytes: Uint8Array): string | undefined {
  return SOURCE_MAGIC.find(({ magic }) => bytes.length > magic.length && magic.every((byte, index) => bytes[index] === byte))?.mediaType;
}

/** The data URL omr-mcp takes for a page image or PDF, or undefined for anything else. */
export function dataUrl(bytes: Uint8Array): string | undefined {
  const mediaType = sourceMediaType(bytes);
  return mediaType === undefined ? undefined : `data:${mediaType};base64,${Buffer.from(bytes).toString("base64")}`;
}

/**
 * The bytes the host keeps for an upload of this kind, or why none. A score that is compressed
 * MusicXML (.mxl, told by its first bytes) is unpacked here, at most `maxScoreBytes` once inflated,
 * and only the contained score is kept; it then passes the same checks as a plain score.
 */
export function prepareUpload(kind: string, bytes: Uint8Array, maxScoreBytes: number): { ok: true; bytes: Uint8Array } | { ok: false; error: StudioError } {
  let kept = bytes;
  if (kind === "score" && isZip(bytes)) {
    const unpacked = unpackMxl(bytes, maxScoreBytes);
    if (!unpacked.ok) return unpacked;
    kept = unpacked.score;
  }
  const refused = checkUpload(kind, kept);
  return refused === undefined ? { ok: true, bytes: kept } : { ok: false, error: refused };
}

/** Undefined when the bytes may be imported as this kind; otherwise why not. */
export function checkUpload(kind: string, bytes: Uint8Array): StudioError | undefined {
  if (kind === "score") return checkScore(bytes);
  const mediaType = sourceMediaType(bytes);
  if (kind === "source-image") {
    return mediaType === "image/png" || mediaType === "image/jpeg" ? undefined : unsupported("The file is not a PNG or JPEG image.");
  }
  if (kind === "pdf") return mediaType === "application/pdf" ? undefined : unsupported("The file is not a PDF.");
  return unsupported("This Studio host imports MusicXML scores, PNG or JPEG page images and PDFs only.");
}
