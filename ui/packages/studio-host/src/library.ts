// The Studio library: scores kept between runs, in a folder that only launch configuration names
// (cli.ts; no request can set or change it, and the page never sees it). It keeps scores only:
// uploaded, recognized and edited scores with their lineage, version, label and provenance. Audio,
// PDFs, images and previews are never kept; they are made again when needed.
//
// - The folder must be a real directory (not a symbolic link) owned by the current user and not
//   writable by the group or others (POSIX); the host creates it with mode 0700 when it is missing.
// - Each score is one file under a host-chosen random name, created exclusively with mode 0600 and
//   without following a link; it is read the same way, never through a link.
// - index.json records each score's id, lineage, version, label, kind, size, created time, file and
//   provenance. It is written atomically (a new temporary file, then a rename). On load every entry
//   is checked: unknown keys are dropped, ids must have the host's id format, the file must be a
//   regular file in the folder with the recorded size, and its content must pass the score check
//   again. A corrupt or oversized index is ignored with a note; it never stops the host.
// - At most DEFAULT_LIBRARY_CAP_BYTES (2 GiB) together, and one score at most the score limit;
//   both are checked before anything is written. No score is ever removed automatically.
// - A host killed between writing a score file and the index leaves a file the index does not
//   name, or an index temporary. When the library opens, it removes exactly those two kinds of
//   leftover (names in the host's own formats, regular files directly in the folder, never a link
//   or folder), and only when the index was read and parsed, so a damaged index never costs a
//   score. A file named by any entry of the index is kept, even if that entry was left out.
// - One host at a time (libraryLock.ts): the library takes the folder's lock after the folder
//   checks and before it reads the index or sweeps. A host that does not get the lock opens no
//   library, so it never sweeps, writes the index or writes a score there. Every write checks the
//   lock is still this library's; close() releases it. The lock file is not a score: it is never
//   listed, swept, counted or named by the index.

import { randomBytes } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, renameSync, unlinkSync, writeSync, fsyncSync } from "node:fs";
import { join } from "node:path";
import { isStudioReference, REFERENCE_MEDIA_TYPES, type Provenance, type StudioReference } from "@sheet-music-mcp/ui-kit/studio/references";
import { LibraryLock, type LockOptions } from "./libraryLock.ts";
import { checkScoreText } from "./uploads.ts";

/** The most the library keeps, all scores together. */
export const DEFAULT_LIBRARY_CAP_BYTES = 2 * 1024 * 1024 * 1024;
/** The library's index file in its folder. */
export const LIBRARY_INDEX = "index.json";
/** An index larger than this is not read. */
export const MAX_INDEX_BYTES = 16 * 1024 * 1024;

const INDEX_FORMAT = "sheet-music-studio-library";
const INDEX_VERSION = 1;
const ID = /^ref-[0-9a-f]{32}$/;
const FILE = /^[0-9a-f]{32}\.musicxml$/;
const INDEX_TEMPORARY = /^\.index-[0-9a-f]{32}\.tmp$/;
const ORIGIN = /^[a-z][a-z-]{0,39}$/;
const TOOL = /^[a-z][a-z_]{0,63}$/;
const MAX_VERSION = 1_000_000;
const MAX_LABEL_CHARS = 100;
const MAX_CREATED_CHARS = 40;
// O_NOFOLLOW is POSIX only; elsewhere an lstat check before the open stands in for it.
const NO_FOLLOW = constants.O_NOFOLLOW ?? 0;

/** One kept score: its reference, where its content lives and when it was kept. */
export interface LibraryRecord {
  reference: StudioReference;
  /** The host-chosen file name in the library folder; never shown to the page. */
  file: string;
  size: number;
  /** ISO time the score was kept. */
  created: string;
}

export interface LibraryOptions {
  /** The most all kept scores take together. */
  maxTotalBytes?: number;
  /** The largest single score. */
  maxItemBytes: number;
  /** The current user's id; the process's own on POSIX. */
  uid?: number;
  /** Host-chosen file names (tests pass their own). */
  newFileName?: () => string;
  /** How the folder's lock is taken (tests pass their own process checks). */
  lock?: LockOptions;
}

/**
 * Why a run has no library although the launch named one: another host holds the folder's lock,
 * or the lock path is not a plain file. Neither stops the start.
 */
export type LibraryUnavailable = "in_use" | "lock_unusable";

/** What opening a library found: the library, or why there is none; notes are for the console. */
export interface LibraryOpening {
  library?: ScoreLibrary;
  notes: string[];
  unavailable?: LibraryUnavailable;
}

export class LibraryFull extends Error {
  constructor() {
    super("The Studio library is full.");
    this.name = "LibraryFull";
  }
}

function newFileName(): string {
  return `${randomBytes(16).toString("hex")}.musicxml`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isPosix(): boolean {
  return typeof process.getuid === "function";
}

/** Reads a regular file without following a link; undefined when it is not one, or not `size` long. */
function readRegular(path: string, size: number | undefined, maxBytes: number, uid: number | undefined): Buffer | undefined {
  let stat;
  try {
    stat = lstatSync(path);
  } catch {
    return undefined;
  }
  if (!stat.isFile() || stat.isSymbolicLink()) return undefined;
  if (uid !== undefined && stat.uid !== uid) return undefined;
  if (stat.size > maxBytes || (size !== undefined && stat.size !== size)) return undefined;
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | NO_FOLLOW);
  } catch {
    return undefined;
  }
  try {
    const opened = fstatSync(fd);
    if (!opened.isFile() || opened.size !== stat.size || opened.ino !== stat.ino) return undefined;
    const bytes = Buffer.alloc(opened.size);
    let read = 0;
    while (read < bytes.length) {
      const count = readSync(fd, bytes, read, bytes.length - read, read);
      if (count === 0) return undefined;
      read += count;
    }
    return bytes;
  } catch {
    return undefined;
  } finally {
    closeSync(fd);
  }
}

/** Writes a new file exclusively (never over a file or a link that is already there), mode 0600. */
function writeExclusive(path: string, bytes: Uint8Array): void {
  const fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NO_FOLLOW, 0o600);
  try {
    let written = 0;
    while (written < bytes.length) written += writeSync(fd, bytes, written, bytes.length - written);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
}

function validLabel(value: unknown): value is string {
  if (typeof value !== "string" || value === "" || Array.from(value).length > MAX_LABEL_CHARS) return false;
  for (const char of value) {
    const code = char.codePointAt(0)!;
    if (code < 0x20 || (code >= 0x7f && code <= 0x9f)) return false;
  }
  return true;
}

function validProvenance(value: unknown): Provenance | undefined {
  if (!isRecord(value) || typeof value.origin !== "string" || !ORIGIN.test(value.origin)) return undefined;
  const provenance: Provenance = { origin: value.origin };
  if (value.tool !== undefined) {
    if (typeof value.tool !== "string" || !TOOL.test(value.tool)) return undefined;
    provenance.tool = value.tool;
  }
  if (value.parent !== undefined) {
    if (typeof value.parent !== "string" || !ID.test(value.parent)) return undefined;
    provenance.parent = value.parent;
  }
  return provenance;
}

/** One index entry as a record, with unknown keys dropped; undefined when any known key is wrong. */
function indexEntry(value: unknown, maxItemBytes: number): LibraryRecord | undefined {
  if (!isRecord(value)) return undefined;
  const { id, lineage, version, kind, size, created, file, label } = value;
  if (typeof id !== "string" || !ID.test(id) || typeof lineage !== "string" || !ID.test(lineage)) return undefined;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1 || version > MAX_VERSION) return undefined;
  if (kind !== "score" || typeof file !== "string" || !FILE.test(file)) return undefined;
  if (typeof size !== "number" || !Number.isInteger(size) || size < 1 || size > maxItemBytes) return undefined;
  if (typeof created !== "string" || created.length > MAX_CREATED_CHARS || Number.isNaN(Date.parse(created))) return undefined;
  if (label !== undefined && !validLabel(label)) return undefined;
  const provenance = validProvenance(value.provenance);
  if (provenance === undefined) return undefined;
  const reference: StudioReference = {
    id,
    kind: "score",
    lineage,
    version,
    mediaType: REFERENCE_MEDIA_TYPES.score,
    provenance,
    ...(label === undefined ? {} : { label }),
  };
  if (!isStudioReference(reference)) return undefined;
  return { reference, file, size, created: new Date(created).toISOString() };
}

function serialized(record: LibraryRecord): Record<string, unknown> {
  const { reference } = record;
  return {
    id: reference.id,
    lineage: reference.lineage,
    version: reference.version,
    kind: reference.kind,
    ...(reference.label === undefined ? {} : { label: reference.label }),
    size: record.size,
    created: record.created,
    file: record.file,
    provenance: { ...reference.provenance },
  };
}

/** Why `folder` may not hold the library, or undefined when it may. */
function folderProblem(folder: string, uid: number | undefined): string | undefined {
  let stat;
  try {
    stat = lstatSync(folder);
  } catch {
    return "The Studio library folder cannot be read.";
  }
  if (stat.isSymbolicLink() || !stat.isDirectory()) return "The Studio library folder is a link or not a folder, so it is not used.";
  if (isPosix()) {
    if (uid !== undefined && stat.uid !== uid) return "The Studio library folder belongs to another user, so it is not used.";
    if ((stat.mode & 0o022) !== 0) return "The Studio library folder can be changed by other users, so it is not used.";
  }
  return undefined;
}

export class ScoreLibrary {
  readonly #folder: string;
  readonly #maxTotalBytes: number;
  readonly #maxItemBytes: number;
  readonly #uid: number | undefined;
  readonly #newFileName: () => string;
  readonly #lock: LibraryLock;
  #records: LibraryRecord[] = [];
  /** File names the index entries name, or undefined when the index was not read and parsed. */
  #named: Set<string> | undefined;

  private constructor(folder: string, options: LibraryOptions, lock: LibraryLock) {
    this.#folder = folder;
    this.#lock = lock;
    this.#maxTotalBytes = options.maxTotalBytes ?? DEFAULT_LIBRARY_CAP_BYTES;
    this.#maxItemBytes = options.maxItemBytes;
    this.#uid = options.uid ?? process.getuid?.();
    this.#newFileName = options.newFileName ?? newFileName;
  }

  /**
   * Opens the library in `folder`, creating it (mode 0700) when it is missing. Refuses a folder
   * that is a link, not a directory, owned by another user or writable by the group or others:
   * the library is then off for this run, and the notes say why (for the console only). Then takes
   * the folder's lock; when another host holds it, there is no library and `unavailable` says so.
   */
  static open(folder: string, options: LibraryOptions): LibraryOpening {
    try {
      mkdirSync(folder, { recursive: true, mode: 0o700 });
    } catch {
      return { notes: ["The Studio library folder could not be created; scores are not kept after this run."] };
    }
    const uid = options.uid ?? process.getuid?.();
    const refused = folderProblem(folder, uid);
    if (refused !== undefined) return { notes: [`${refused} Scores are not kept after this run.`] };
    const taken = LibraryLock.acquire(folder, { ...(uid === undefined ? {} : { uid }), ...options.lock });
    if ("refused" in taken) {
      if (taken.refused === "in_use") return { notes: [], unavailable: "in_use" };
      return {
        notes: ["The Studio library lock file is a link or not a plain file, so the library is not used. Scores are not kept after this run."],
        unavailable: "lock_unusable",
      };
    }
    const library = new ScoreLibrary(folder, options, taken.lock);
    const notes = library.#load();
    library.#sweep();
    return { library, notes };
  }

  /** Releases the folder's lock; the library keeps nothing more. A second call does nothing. */
  close(): void {
    this.#lock.release();
  }

  /** Throws unless this library may write: the folder is still usable and the lock still its own. */
  #checkWritable(): void {
    if (!this.#lock.holds()) throw new Error("The library lock is not held.");
    if (folderProblem(this.#folder, this.#uid) !== undefined) throw new Error("The library folder is not usable.");
  }

  /** Loads and checks the index; returns notes about what was left out. Never throws. */
  #load(): string[] {
    const path = join(this.#folder, LIBRARY_INDEX);
    try {
      lstatSync(path);
    } catch {
      this.#named = new Set();
      return [];
    }
    const text = readRegular(path, undefined, MAX_INDEX_BYTES, this.#uid);
    if (text === undefined) return ["The Studio library index is not a plain file or is too large; it was ignored."];
    let parsed: unknown;
    try {
      parsed = JSON.parse(text.toString("utf8"));
    } catch {
      return ["The Studio library index could not be read; it was ignored."];
    }
    if (!isRecord(parsed) || parsed.format !== INDEX_FORMAT || parsed.version !== INDEX_VERSION || !Array.isArray(parsed.entries)) {
      return ["The Studio library index has an unknown form; it was ignored."];
    }
    let skipped = 0;
    this.#named = new Set(parsed.entries.flatMap((entry) => (isRecord(entry) && typeof entry.file === "string" ? [entry.file] : [])));
    const ids = new Set<string>();
    const files = new Set<string>();
    let total = 0;
    for (const value of parsed.entries) {
      const record = indexEntry(value, this.#maxItemBytes);
      if (record === undefined || ids.has(record.reference.id) || files.has(record.file) || total + record.size > this.#maxTotalBytes) {
        skipped += 1;
        continue;
      }
      const bytes = readRegular(join(this.#folder, record.file), record.size, this.#maxItemBytes, this.#uid);
      if (bytes === undefined || checkScoreText(bytes) !== undefined) {
        skipped += 1;
        continue;
      }
      ids.add(record.reference.id);
      files.add(record.file);
      total += record.size;
      this.#records.push(record);
    }
    return skipped === 0 ? [] : [`The Studio library left out ${skipped} ${skipped === 1 ? "entry" : "entries"} that could not be checked.`];
  }

  /** Removes the leftovers of an interrupted write (see the header). Never throws. */
  #sweep(): void {
    let names: string[];
    try {
      names = readdirSync(this.#folder);
    } catch {
      return;
    }
    for (const name of names) {
      const temporary = INDEX_TEMPORARY.test(name);
      if (!temporary && !(this.#named !== undefined && FILE.test(name) && !this.#named.has(name))) continue;
      const path = join(this.#folder, name);
      try {
        const stat = lstatSync(path);
        if (!stat.isFile() || stat.isSymbolicLink() || (this.#uid !== undefined && stat.uid !== this.#uid)) continue;
        unlinkSync(path);
      } catch {
        // Left in place; the next start tries again.
      }
    }
  }

  /** The kept scores, in the order they were kept. */
  records(): readonly LibraryRecord[] {
    return [...this.#records];
  }

  has(id: string): boolean {
    return this.#records.some((record) => record.reference.id === id);
  }

  usedBytes(): number {
    return this.#records.reduce((sum, record) => sum + record.size, 0);
  }

  get capBytes(): number {
    return this.#maxTotalBytes;
  }

  get maxItemBytes(): number {
    return this.#maxItemBytes;
  }

  /** True when a score of this size may be kept: within the per-score bound and the total cap. */
  hasRoomFor(bytes: number): boolean {
    return bytes <= this.#maxItemBytes && this.usedBytes() + bytes <= this.#maxTotalBytes;
  }

  /** Keeps a score. Throws LibraryFull when it does not fit, or the write's error; keeps nothing then. */
  add(reference: StudioReference, bytes: Uint8Array, created: Date): LibraryRecord {
    if (reference.kind !== "score" || !ID.test(reference.id) || !ID.test(reference.lineage)) throw new Error("Only scores with host ids are kept.");
    if (!this.hasRoomFor(bytes.length)) throw new LibraryFull();
    this.#checkWritable();
    const file = this.#newFileName();
    if (!FILE.test(file)) throw new Error("The library file name is not one the host chooses.");
    const path = join(this.#folder, file);
    writeExclusive(path, bytes);
    const record: LibraryRecord = { reference: { ...reference, provenance: { ...reference.provenance } }, file, size: bytes.length, created: created.toISOString() };
    this.#records.push(record);
    try {
      this.#writeIndex();
    } catch (error) {
      this.#records.pop();
      try {
        unlinkSync(path);
      } catch {
        // The index error below is the one to report; the next start removes the file.
      }
      throw error;
    }
    return record;
  }

  /** A kept score's content, read without following a link; undefined when it is gone or changed. */
  read(id: string): Buffer | undefined {
    const record = this.#records.find((candidate) => candidate.reference.id === id);
    if (record === undefined) return undefined;
    return readRegular(join(this.#folder, record.file), record.size, this.#maxItemBytes, this.#uid);
  }

  /**
   * Removes a kept score, or every version of its lineage when `wholeLineage`; returns the ids
   * removed. The index is rewritten first, so it never names a file that is gone.
   */
  remove(id: string, wholeLineage = false): string[] {
    const record = this.#records.find((candidate) => candidate.reference.id === id);
    if (record === undefined) return [];
    this.#checkWritable();
    const removed = this.#records.filter((candidate) =>
      wholeLineage ? candidate.reference.lineage === record.reference.lineage : candidate.reference.id === id,
    );
    const kept = this.#records.filter((candidate) => !removed.includes(candidate));
    const before = this.#records;
    this.#records = kept;
    try {
      this.#writeIndex();
    } catch (error) {
      this.#records = before;
      throw error;
    }
    for (const gone of removed) {
      try {
        unlinkSync(join(this.#folder, gone.file));
      } catch {
        // Already gone: the index no longer names it.
      }
    }
    return removed.map((gone) => gone.reference.id);
  }

  /** Writes the index to a new temporary file, then renames it over the index. */
  #writeIndex(): void {
    const body = Buffer.from(JSON.stringify({ format: INDEX_FORMAT, version: INDEX_VERSION, entries: this.#records.map(serialized) }), "utf8");
    if (body.length > MAX_INDEX_BYTES) throw new LibraryFull();
    const temporary = join(this.#folder, `.index-${randomBytes(16).toString("hex")}.tmp`);
    writeExclusive(temporary, body);
    try {
      renameSync(temporary, join(this.#folder, LIBRARY_INDEX));
    } catch (error) {
      try {
        unlinkSync(temporary);
      } catch {
        // Nothing to remove.
      }
      throw error;
    }
  }
}
