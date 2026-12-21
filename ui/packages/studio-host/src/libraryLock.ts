// The Studio library's lock: one host at a time keeps scores in a library folder (library.ts).
// Two hosts over one folder could lose each other's index changes, and the sweep on open could
// remove a score the other host has written but not yet indexed. The first host takes the lock;
// a second host runs without a library.
//
// - The lock is LIBRARY_LOCK in the library folder, created exclusively (O_CREAT|O_EXCL|
//   O_NOFOLLOW, mode 0600) and holding small JSON: the host's pid, a random instance id, the
//   start time and the computer's host name. A lock path that is a link, a folder or another user's file is never touched; the
//   library is then not used.
// - A pid means something only on the computer (and pid namespace) that wrote it. A lock naming
//   another host name is held, whatever its pid: a library folder shared between computers or
//   containers is never taken over automatically. A version-1 lock without a host name (written
//   before locks named one) is checked by its pid, as before. The host name is an optional field
//   of version 1, not a new version: an older Studio still reads a new lock as a lock (and does
//   not take a live one over after the grace), and a newer Studio reads an older one.
// - A lock is stale when its pid is not a running process (signal 0; "not permitted" counts as
//   running), or when its content is not a lock and it is older than a short grace (a host may be
//   between creating and writing it). A stale lock is moved aside under a unique name, checked to
//   be the same stale content, removed, and the lock is created again exclusively. A lock moved
//   aside that turns out to be another host's fresh lock is put back.
// - After writing, the host reads the lock again and goes on only when it names its own instance
//   id; otherwise another host won and this one runs without a library.
// - Release removes the lock only while it names this instance. A crash leaves a stale lock.
// - Limits: two computers or containers with the same host name over one folder are told apart
//   by pid only, as before. A check before a write and the write itself are two steps, as in any
//   advisory lock, so the per-write check is best effort. A pid reused by an unrelated process makes a stale lock look held; that only stops the
//   next host from keeping scores (remove the lock file when no Studio runs). Network file systems
//   may not honor exclusive create, and Windows has no O_NOFOLLOW (an lstat check stands in).

import { randomBytes } from "node:crypto";
import { closeSync, constants, fstatSync, fsyncSync, linkSync, lstatSync, openSync, readSync, renameSync, unlinkSync, writeSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";

/** The lock file's name in the library folder. */
export const LIBRARY_LOCK = "library.lock";
/** Why a lock was not taken: another host holds it, or the lock path is not a plain file. */
export type LockRefusal = "in_use" | "unusable";

const LOCK_FORMAT = "sheet-music-studio-library-lock";
const LOCK_VERSION = 1;
const INSTANCE = /^[0-9a-f]{32}$/;
const MAX_LOCK_BYTES = 1024;
/** A host name the lock holds: 1 to 255 plain visible ASCII characters (no space). */
const HOST_NAME = /^[\x21-\x7e]{1,255}$/;
/** A lock whose content is not a lock yet is younger than this may still be being written. */
const WRITE_GRACE_MS = 5_000;
const NO_FOLLOW = constants.O_NOFOLLOW ?? 0;

export interface LockOptions {
  /** This host's pid; the process's own by default. */
  pid?: number;
  /** This host's instance id (32 hex digits); random by default. */
  instanceId?: string;
  now?: () => Date;
  /** Whether a pid is a running process; processIsRunning by default. */
  isRunning?: (pid: number) => boolean;
  /** The current user's id; the process's own on POSIX. */
  uid?: number;
  /** This computer's host name; os.hostname() by default. Left out of the lock when it is not plain. */
  hostName?: string;
  /** Tests only: runs right after this host wrote its lock, before it reads it back. */
  afterWrite?: () => void;
}

/** True when `pid` is a running process. A process that may not be signaled is running. */
export function processIsRunning(pid: number, signal: (pid: number, code: 0) => unknown = (target, code) => process.kill(target, code)): boolean {
  try {
    signal(pid, 0);
    return true;
  } catch (error) {
    return (error as { code?: unknown }).code === "EPERM";
  }
}

interface LockContent {
  pid: number;
  instance: string;
  /** The host name of the computer that wrote the lock; absent in a lock that names none. */
  host?: string;
}

function parsed(bytes: Buffer): LockContent | undefined {
  let value: unknown;
  try {
    value = JSON.parse(bytes.toString("utf8"));
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const { format, version, pid, instance, started } = record;
  if (format !== LOCK_FORMAT || version !== LOCK_VERSION) return undefined;
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid < 1) return undefined;
  if (typeof instance !== "string" || !INSTANCE.test(instance)) return undefined;
  if (typeof started !== "string" || Number.isNaN(Date.parse(started))) return undefined;
  if (!Object.hasOwn(record, "host")) return { pid, instance };
  const host = record.host;
  if (typeof host !== "string" || !HOST_NAME.test(host)) return undefined;
  return { pid, instance, host };
}

type Found =
  | { kind: "missing" }
  | { kind: "unusable" }
  | { kind: "lock"; bytes: Buffer; mtimeMs: number };

/** What is at `path`, read without following a link. */
function inspect(path: string, uid: number | undefined): Found {
  let stat;
  try {
    stat = lstatSync(path);
  } catch (error) {
    return (error as { code?: unknown }).code === "ENOENT" ? { kind: "missing" } : { kind: "unusable" };
  }
  if (stat.isSymbolicLink() || !stat.isFile() || (uid !== undefined && stat.uid !== uid)) return { kind: "unusable" };
  let fd: number;
  try {
    fd = openSync(path, constants.O_RDONLY | NO_FOLLOW);
  } catch (error) {
    return (error as { code?: unknown }).code === "ENOENT" ? { kind: "missing" } : { kind: "unusable" };
  }
  try {
    const opened = fstatSync(fd);
    if (!opened.isFile()) return { kind: "unusable" };
    const bytes = Buffer.alloc(Math.min(opened.size, MAX_LOCK_BYTES + 1));
    let read = 0;
    while (read < bytes.length) {
      const count = readSync(fd, bytes, read, bytes.length - read, read);
      if (count === 0) break;
      read += count;
    }
    return { kind: "lock", bytes: bytes.subarray(0, read), mtimeMs: opened.mtimeMs };
  } finally {
    closeSync(fd);
  }
}

/** Creates `path` exclusively with `bytes`; false when something is already there. */
function createExclusive(path: string, bytes: Uint8Array): boolean {
  let fd: number;
  try {
    fd = openSync(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | NO_FOLLOW, 0o600);
  } catch (error) {
    if ((error as { code?: unknown }).code === "EEXIST") return false;
    throw error;
  }
  try {
    let written = 0;
    while (written < bytes.length) written += writeSync(fd, bytes, written, bytes.length - written);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  return true;
}

export class LibraryLock {
  readonly #path: string;
  readonly #instance: string;
  readonly #uid: number | undefined;
  #released = false;

  private constructor(path: string, instance: string, uid: number | undefined) {
    this.#path = path;
    this.#instance = instance;
    this.#uid = uid;
  }

  /**
   * Takes the lock of the library in `folder`, which the caller has already checked (a real,
   * private folder of this user). Never throws: a problem is a refusal.
   */
  static acquire(folder: string, options: LockOptions = {}): { lock: LibraryLock } | { refused: LockRefusal } {
    const path = join(folder, LIBRARY_LOCK);
    const instance = options.instanceId ?? randomBytes(16).toString("hex");
    const uid = options.uid ?? process.getuid?.();
    const isRunning = options.isRunning ?? ((pid: number) => processIsRunning(pid));
    const now = options.now ?? (() => new Date());
    let host: string | undefined;
    try {
      const name = options.hostName ?? hostname();
      if (HOST_NAME.test(name)) host = name;
    } catch {
      // No host name: the lock names none and is checked by its pid, as before.
    }
    const body = Buffer.from(
      JSON.stringify({ format: LOCK_FORMAT, version: LOCK_VERSION, pid: options.pid ?? process.pid, instance, started: now().toISOString(), ...(host === undefined ? {} : { host }) }),
      "utf8",
    );
    try {
      // One try, and one more after a stale lock was moved aside.
      for (let attempt = 0; attempt < 2; attempt += 1) {
        if (createExclusive(path, body)) {
          options.afterWrite?.();
          const lock = new LibraryLock(path, instance, uid);
          // Another host replacing a stale lock at the same moment may have won.
          return lock.holds() ? { lock } : { refused: "in_use" };
        }
        const found = inspect(path, uid);
        if (found.kind === "unusable") return { refused: "unusable" };
        if (found.kind === "missing") continue;
        const content = parsed(found.bytes);
        // A lock another computer wrote is held: its pid says nothing here.
        const stale =
          content === undefined
            ? now().getTime() - found.mtimeMs > WRITE_GRACE_MS
            : (content.host === undefined || content.host === host) && !isRunning(content.pid);
        if (!stale || !LibraryLock.#moveAside(folder, path, found.bytes, uid)) return { refused: "in_use" };
      }
    } catch {
      return { refused: "unusable" };
    }
    return { refused: "in_use" };
  }

  /**
   * Moves a stale lock aside and removes it; true when it was still the stale lock. A lock that
   * changed in the meantime is another host's: it is put back, and false is returned.
   */
  static #moveAside(folder: string, path: string, stale: Buffer, uid: number | undefined): boolean {
    const aside = join(folder, `.library-lock-${randomBytes(16).toString("hex")}.stale`);
    try {
      renameSync(path, aside);
    } catch {
      // Gone already (another host removed it), or not ours to move: try the create again.
      return true;
    }
    const moved = inspect(aside, uid);
    if (moved.kind === "lock" && moved.bytes.equals(stale)) {
      unlinkSync(aside);
      return true;
    }
    try {
      linkSync(aside, path);
    } catch {
      // The name is taken again: that host holds the lock now.
    }
    unlinkSync(aside);
    return false;
  }

  /** True while the lock file still names this instance. */
  holds(): boolean {
    if (this.#released) return false;
    const found = inspect(this.#path, this.#uid);
    return found.kind === "lock" && parsed(found.bytes)?.instance === this.#instance;
  }

  /** Removes the lock when it still names this instance. Never throws; a second call does nothing. */
  release(): void {
    if (this.#released) return;
    try {
      if (this.holds()) unlinkSync(this.#path);
    } catch {
      // Left behind: the next host finds it stale.
    }
    this.#released = true;
  }
}
