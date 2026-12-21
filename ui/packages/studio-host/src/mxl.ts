// Compressed MusicXML (.mxl): a ZIP archive that holds one score. The host unpacks the score
// itself and keeps only that score; the archive is never passed to a server or kept. This is a
// minimal ZIP reader on node:zlib, for the shapes MusicXML writers produce and nothing more:
//
// - one disk, no ZIP64, at most MAX_MXL_ENTRIES entries, no encryption;
// - stored (0) and deflate (8) entries only;
// - an entry with a data descriptor (flag bit 3) is read with the central directory's sizes and
//   CRC-32, which are checked against the inflated bytes like every other entry's;
// - the score is the first `rootfile` `full-path` of META-INF/container.xml, else the single
//   top-level .musicxml or .xml entry outside META-INF. An entry name is only looked up in the
//   directory, never used as a path, and an archive with a name that climbs (`..`), starts at the
//   root, holds a backslash or NUL is refused as a whole;
// - inflating stops at the declared size, which is at most the score limit, so an archive that
//   inflates to more allocates no more than that; the size and the CRC-32 must then match.
//
// Every refusal has a fixed message: nothing from the archive (names, sizes) reaches the page.

import { inflateRawSync } from "node:zlib";
import { studioError, type StudioError } from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import { sizeText } from "./sizeText.ts";

/** The most entries an archive may list. */
export const MAX_MXL_ENTRIES = 64;
/** The largest META-INF/container.xml read. */
const MAX_CONTAINER_BYTES = 64 * 1024;

const LOCAL_HEADER = 0x04034b50;
const CENTRAL_HEADER = 0x02014b50;
const END_RECORD = 0x06054b50;
const ZIP64_LOCATOR = 0x07064b50;
const END_RECORD_BYTES = 22;
const CENTRAL_HEADER_BYTES = 46;
const LOCAL_HEADER_BYTES = 30;
const MAX_COMMENT_BYTES = 0xffff;
const STORED = 0;
const DEFLATE = 8;
const FLAG_ENCRYPTED = 0x0001;
const FLAG_DATA_DESCRIPTOR = 0x0008;
const FLAG_STRONG_ENCRYPTION = 0x0040;
const CONTAINER_NAME = "META-INF/container.xml";
const META_FOLDER = "META-INF/";
const SCORE_SUFFIXES = [".musicxml", ".xml"];

const NOT_AN_ARCHIVE = "The file is not a compressed MusicXML (.mxl) archive the Studio can read.";
const REFUSED_SHAPE = "This compressed MusicXML archive uses a form the Studio does not read (more than one disk, ZIP64, encryption or an unusual compression).";
const NO_SCORE = "The compressed MusicXML archive does not name one score the Studio can find.";
const DAMAGED = "The compressed MusicXML archive is damaged: a score in it does not match its recorded size or checksum.";
const UNSAFE_NAME = "The compressed MusicXML archive holds an entry name the Studio does not accept.";

function refused(message: string): StudioError {
  return studioError("UNSUPPORTED_FORMAT", message, "Export the score as uncompressed MusicXML and import that file.");
}

/** One entry of the central directory, as the host uses it. */
interface DirectoryEntry {
  name: string;
  method: number;
  flags: number;
  crc: number;
  compressedSize: number;
  size: number;
  localOffset: number;
}

export type MxlOutcome = { ok: true; score: Buffer } | { ok: false; error: StudioError };

/** True when the bytes start like a ZIP archive (`PK\x03\x04`). */
export function isZip(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0x50 && bytes[1] === 0x4b && bytes[2] === 0x03 && bytes[3] === 0x04;
}

const CRC_TABLE: Uint32Array = (() => {
  const table = new Uint32Array(256);
  for (let index = 0; index < 256; index += 1) {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    table[index] = value >>> 0;
  }
  return table;
})();

/** The CRC-32 (IEEE) of the bytes, as ZIP records it. */
export function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff;
  for (let index = 0; index < bytes.length; index += 1) crc = CRC_TABLE[(crc ^ bytes[index]!) & 0xff]! ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

class Refusal extends Error {
  readonly error: StudioError;
  constructor(error: StudioError) {
    super(error.error);
    this.error = error;
  }
}

function fail(message: string): never {
  throw new Refusal(refused(message));
}

/** The end record's offset: the last signature from which the record and its comment end the file. */
function findEndRecord(buffer: Buffer): number {
  const lowest = Math.max(0, buffer.length - END_RECORD_BYTES - MAX_COMMENT_BYTES);
  for (let at = buffer.length - END_RECORD_BYTES; at >= lowest; at -= 1) {
    if (buffer.readUInt32LE(at) !== END_RECORD) continue;
    if (at + END_RECORD_BYTES + buffer.readUInt16LE(at + 20) === buffer.length) return at;
  }
  return fail(NOT_AN_ARCHIVE);
}

/** True for a name that is safe to look up: no climbing, no root, no backslash, no NUL. */
function isSafeName(name: string): boolean {
  if (name === "" || name.startsWith("/") || name.includes("\\") || name.includes("\u0000")) return false;
  return !name.split("/").includes("..");
}

const NAME_DECODER = new TextDecoder("utf-8", { fatal: true });

function readDirectory(buffer: Buffer): { entries: DirectoryEntry[]; directoryStart: number } {
  if (buffer.length < END_RECORD_BYTES) fail(NOT_AN_ARCHIVE);
  const end = findEndRecord(buffer);
  if (end >= 20 && buffer.readUInt32LE(end - 20) === ZIP64_LOCATOR) fail(REFUSED_SHAPE);
  const disk = buffer.readUInt16LE(end + 4);
  const directoryDisk = buffer.readUInt16LE(end + 6);
  const onDisk = buffer.readUInt16LE(end + 8);
  const total = buffer.readUInt16LE(end + 10);
  const directorySize = buffer.readUInt32LE(end + 12);
  const directoryStart = buffer.readUInt32LE(end + 16);
  if (total === 0xffff || directorySize === 0xffffffff || directoryStart === 0xffffffff) fail(REFUSED_SHAPE);
  if (disk !== 0 || directoryDisk !== 0 || onDisk !== total) fail(REFUSED_SHAPE);
  if (total > MAX_MXL_ENTRIES) {
    throw new Refusal(refused(`The compressed MusicXML archive holds more than ${MAX_MXL_ENTRIES} entries.`));
  }
  if (directoryStart + directorySize > end) fail(NOT_AN_ARCHIVE);

  const entries: DirectoryEntry[] = [];
  const names = new Set<string>();
  let at = directoryStart;
  for (let count = 0; count < total; count += 1) {
    if (at + CENTRAL_HEADER_BYTES > directoryStart + directorySize || buffer.readUInt32LE(at) !== CENTRAL_HEADER) fail(NOT_AN_ARCHIVE);
    const flags = buffer.readUInt16LE(at + 8);
    const method = buffer.readUInt16LE(at + 10);
    const crc = buffer.readUInt32LE(at + 16);
    const compressedSize = buffer.readUInt32LE(at + 20);
    const size = buffer.readUInt32LE(at + 24);
    const nameLength = buffer.readUInt16LE(at + 28);
    const extraLength = buffer.readUInt16LE(at + 30);
    const commentLength = buffer.readUInt16LE(at + 32);
    const startDisk = buffer.readUInt16LE(at + 34);
    const localOffset = buffer.readUInt32LE(at + 42);
    const next = at + CENTRAL_HEADER_BYTES + nameLength + extraLength + commentLength;
    if (next > directoryStart + directorySize) fail(NOT_AN_ARCHIVE);
    if (compressedSize === 0xffffffff || size === 0xffffffff || localOffset === 0xffffffff || startDisk !== 0) fail(REFUSED_SHAPE);
    if ((flags & (FLAG_ENCRYPTED | FLAG_STRONG_ENCRYPTION)) !== 0) fail(REFUSED_SHAPE);
    if (method !== STORED && method !== DEFLATE) fail(REFUSED_SHAPE);
    let name: string;
    try {
      name = NAME_DECODER.decode(buffer.subarray(at + CENTRAL_HEADER_BYTES, at + CENTRAL_HEADER_BYTES + nameLength));
    } catch {
      return fail(UNSAFE_NAME);
    }
    if (!isSafeName(name)) fail(UNSAFE_NAME);
    if (names.has(name)) fail(UNSAFE_NAME);
    names.add(name);
    entries.push({ name, method, flags, crc, compressedSize, size, localOffset });
    at = next;
  }
  return { entries, directoryStart };
}

/** The entry's bytes, inflated to at most `cap` bytes and checked against its size and CRC-32. */
function readEntry(buffer: Buffer, entry: DirectoryEntry, directoryStart: number, cap: number): Buffer {
  if (entry.size > cap) {
    throw new Refusal(studioError("FILE_TOO_LARGE", `The score in the compressed MusicXML archive is larger than ${sizeText(cap)}.`));
  }
  const at = entry.localOffset;
  if (at + LOCAL_HEADER_BYTES > directoryStart || buffer.readUInt32LE(at) !== LOCAL_HEADER) fail(NOT_AN_ARCHIVE);
  const flags = buffer.readUInt16LE(at + 6);
  if ((flags & (FLAG_ENCRYPTED | FLAG_STRONG_ENCRYPTION)) !== 0 || buffer.readUInt16LE(at + 8) !== entry.method) fail(REFUSED_SHAPE);
  if ((flags & FLAG_DATA_DESCRIPTOR) !== (entry.flags & FLAG_DATA_DESCRIPTOR)) fail(NOT_AN_ARCHIVE);
  if ((flags & FLAG_DATA_DESCRIPTOR) === 0) {
    // Without a data descriptor the local header repeats what the directory says.
    if (buffer.readUInt32LE(at + 14) !== entry.crc || buffer.readUInt32LE(at + 18) !== entry.compressedSize || buffer.readUInt32LE(at + 22) !== entry.size) {
      fail(DAMAGED);
    }
  }
  const nameLength = buffer.readUInt16LE(at + 26);
  const extraLength = buffer.readUInt16LE(at + 28);
  const nameStart = at + LOCAL_HEADER_BYTES;
  if (nameStart + nameLength > directoryStart) fail(NOT_AN_ARCHIVE);
  if (!buffer.subarray(nameStart, nameStart + nameLength).equals(Buffer.from(entry.name, "utf8"))) fail(NOT_AN_ARCHIVE);
  const dataStart = nameStart + nameLength + extraLength;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > directoryStart) fail(NOT_AN_ARCHIVE);
  const data = buffer.subarray(dataStart, dataEnd);

  let bytes: Buffer;
  if (entry.method === STORED) {
    if (entry.compressedSize !== entry.size) fail(DAMAGED);
    bytes = Buffer.from(data);
  } else {
    try {
      // maxOutputLength stops inflating once the output passes the declared size (at most the cap).
      bytes = inflateRawSync(data, { maxOutputLength: Math.max(1, entry.size) });
    } catch {
      return fail(DAMAGED);
    }
  }
  if (bytes.length !== entry.size || crc32(bytes) !== entry.crc) fail(DAMAGED);
  return bytes;
}

const SPACE = " \t\r\n";

/**
 * The first `rootfile` element's `full-path` in container.xml, by a bounded, linear scan (no
 * general XML parser): comments are skipped, and a value holding `&` or `<` is not taken.
 */
export function firstRootfilePath(text: string): string | undefined {
  let at = 0;
  for (;;) {
    at = text.indexOf("<", at);
    if (at < 0) return undefined;
    if (text.startsWith("<!--", at)) {
      const close = text.indexOf("-->", at + 4);
      if (close < 0) return undefined;
      at = close + 3;
      continue;
    }
    const tag = "<rootfile";
    const after = text.charAt(at + tag.length);
    if (!text.startsWith(tag, at) || !(SPACE.includes(after) || after === "/" || after === ">") || after === "") {
      at += 1;
      continue;
    }
    const close = text.indexOf(">", at);
    if (close < 0) return undefined;
    return attributeValue(text.slice(at + tag.length, close), "full-path");
  }
}

/** The value of one attribute in an element's attribute text, scanning it once. */
function attributeValue(attributes: string, wanted: string): string | undefined {
  let at = 0;
  while (at < attributes.length) {
    while (at < attributes.length && SPACE.includes(attributes.charAt(at))) at += 1;
    const nameStart = at;
    while (at < attributes.length && !SPACE.includes(attributes.charAt(at)) && attributes.charAt(at) !== "=" && attributes.charAt(at) !== "/") at += 1;
    const name = attributes.slice(nameStart, at);
    while (at < attributes.length && SPACE.includes(attributes.charAt(at))) at += 1;
    if (attributes.charAt(at) !== "=") return undefined;
    at += 1;
    while (at < attributes.length && SPACE.includes(attributes.charAt(at))) at += 1;
    const quote = attributes.charAt(at);
    if (quote !== '"' && quote !== "'") return undefined;
    const valueEnd = attributes.indexOf(quote, at + 1);
    if (valueEnd < 0) return undefined;
    const value = attributes.slice(at + 1, valueEnd);
    if (name === wanted) return value.includes("&") || value.includes("<") || value === "" ? undefined : value;
    at = valueEnd + 1;
  }
  return undefined;
}

function isTopLevelScore(name: string): boolean {
  if (name.startsWith(META_FOLDER) || name.includes("/")) return false;
  const lower = name.toLowerCase();
  return SCORE_SUFFIXES.some((suffix) => lower.endsWith(suffix));
}

/** The entry that holds the score: through container.xml, else the single top-level score. */
function scoreEntry(buffer: Buffer, entries: readonly DirectoryEntry[], directoryStart: number): DirectoryEntry {
  const byName = new Map(entries.map((entry) => [entry.name, entry]));
  const container = byName.get(CONTAINER_NAME);
  if (container !== undefined) {
    const bytes = readEntry(buffer, container, directoryStart, MAX_CONTAINER_BYTES);
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch {
      return fail(NO_SCORE);
    }
    const path = firstRootfilePath(text);
    const entry = path === undefined ? undefined : byName.get(path);
    if (entry === undefined) fail(NO_SCORE);
    return entry;
  }
  const candidates = entries.filter((entry) => isTopLevelScore(entry.name));
  if (candidates.length !== 1) fail(NO_SCORE);
  return candidates[0]!;
}

/**
 * The score inside a compressed MusicXML archive, at most `maxScoreBytes` once inflated, or why
 * not. The caller still checks that the bytes are a MusicXML score.
 */
export function unpackMxl(bytes: Uint8Array, maxScoreBytes: number): MxlOutcome {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  try {
    if (!isZip(buffer)) fail(NOT_AN_ARCHIVE);
    const { entries, directoryStart } = readDirectory(buffer);
    const entry = scoreEntry(buffer, entries, directoryStart);
    return { ok: true, score: readEntry(buffer, entry, directoryStart, maxScoreBytes) };
  } catch (error) {
    if (error instanceof Refusal) return { ok: false, error: error.error };
    // A read past the end of a truncated archive, or anything else unexpected: a fixed message.
    return { ok: false, error: refused(NOT_AN_ARCHIVE) };
  }
}
