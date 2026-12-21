import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { LIBRARY_LOCK, LibraryLock, processIsRunning } from "./libraryLock.ts";

const POSIX = typeof process.getuid === "function";
const hex = (seed: number) => seed.toString(16).padStart(32, "0");
const DEAD = 2 ** 22 + 12_345;

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function temporary(): string {
  const folder = mkdtempSync(join(tmpdir(), "studio-library-lock-test-"));
  folders.push(folder);
  return folder;
}

/** A version-1 lock; without `host` it is a lock written before locks named their computer. */
function lockText(pid: number, instance: string, host?: unknown): string {
  return JSON.stringify({ format: "sheet-music-studio-library-lock", version: 1, pid, instance, started: "2026-12-21T10:00:00.000Z", ...(host === undefined ? {} : { host }) });
}

/** The lock file's instance id, or undefined when there is none. */
function holder(folder: string): string | undefined {
  const path = join(folder, LIBRARY_LOCK);
  if (!existsSync(path)) return undefined;
  return (JSON.parse(readFileSync(path, "utf8")) as { instance?: string }).instance;
}

/** Ages a file so it is past the grace a lock being written gets. */
function age(path: string): void {
  const old = new Date(Date.now() - 60_000);
  utimesSync(path, old, old);
}

describe("LibraryLock", () => {
  it("takes the lock in a private file holding the pid, an instance id, the start time and the host name", () => {
    const folder = temporary();
    const taken = LibraryLock.acquire(folder, { instanceId: hex(1), hostName: "choir-laptop", now: () => new Date("2026-12-21T10:00:00.000Z") });
    expect(taken).toMatchObject({ lock: expect.any(LibraryLock) });
    const content = JSON.parse(readFileSync(join(folder, LIBRARY_LOCK), "utf8"));
    expect(content).toEqual({ format: "sheet-music-studio-library-lock", version: 1, pid: process.pid, instance: hex(1), started: "2026-12-21T10:00:00.000Z", host: "choir-laptop" });
    if (POSIX) expect(statSync(join(folder, LIBRARY_LOCK)).mode & 0o777).toBe(0o600);
  });

  it("names this computer's host name by default", () => {
    const folder = temporary();
    const taken = LibraryLock.acquire(folder, { instanceId: hex(1) });
    expect(taken).toHaveProperty("lock");
    const content = JSON.parse(readFileSync(join(folder, LIBRARY_LOCK), "utf8")) as { host?: string };
    // A host name the lock cannot hold (see below) is left out.
    if (/^[\x21-\x7e]{1,255}$/.test(hostname())) expect(content.host).toBe(hostname());
  });

  it("never takes over a lock written on another computer, even when its pid is not running here", () => {
    const folder = temporary();
    const path = join(folder, LIBRARY_LOCK);
    writeFileSync(path, lockText(DEAD, hex(5), "rehearsal-room-pc"), { mode: 0o600 });
    age(path);
    const before = readFileSync(path);
    expect(LibraryLock.acquire(folder, { instanceId: hex(1), hostName: "choir-laptop", isRunning: () => false })).toEqual({ refused: "in_use" });
    expect(readFileSync(path).equals(before)).toBe(true);
    expect(readdirSync(folder)).toEqual([LIBRARY_LOCK]);
  });

  it("replaces a stale lock written on this computer, and a version-1 lock that names no computer, by the pid check", () => {
    for (const host of ["choir-laptop", undefined]) {
      const folder = temporary();
      writeFileSync(join(folder, LIBRARY_LOCK), lockText(DEAD, hex(5), host), { mode: 0o600 });
      expect(LibraryLock.acquire(folder, { instanceId: hex(1), hostName: "choir-laptop", isRunning: () => true }), String(host)).toEqual({ refused: "in_use" });
      const taken = LibraryLock.acquire(folder, { instanceId: hex(1), hostName: "choir-laptop", isRunning: (pid) => pid !== DEAD });
      expect(taken, String(host)).toHaveProperty("lock");
      expect(holder(folder)).toBe(hex(1));
    }
  });

  it("counts a lock with a host field that is not a plain, bounded host name as not a lock", () => {
    const folder = temporary();
    const path = join(folder, LIBRARY_LOCK);
    for (const host of [42, null, "", " ", "two words", "tab\there", "line\nbreak", "host-\u00e9", "zero\u200bwidth", "x".repeat(256)]) {
      writeFileSync(path, lockText(process.pid, hex(5), host), { mode: 0o600 });
      // Within the grace it may still be being written; after it, it is replaced.
      expect(LibraryLock.acquire(folder, { instanceId: hex(1), hostName: "choir-laptop", isRunning: () => true }), JSON.stringify(host)).toEqual({ refused: "in_use" });
      age(path);
      const taken = LibraryLock.acquire(folder, { instanceId: hex(1), hostName: "choir-laptop", isRunning: () => true });
      expect(taken, JSON.stringify(host)).toHaveProperty("lock");
      if ("lock" in taken) taken.lock.release();
    }
    writeFileSync(path, lockText(DEAD, hex(5), "x".repeat(255)), { mode: 0o600 });
    expect(LibraryLock.acquire(folder, { instanceId: hex(1), hostName: "choir-laptop", isRunning: () => false })).toEqual({ refused: "in_use" });
  });

  it("leaves out a host name of its own that the lock cannot hold, and still holds its lock", () => {
    for (const hostName of ["", "two words", "host-\u00e9", "x".repeat(256)]) {
      const folder = temporary();
      const taken = LibraryLock.acquire(folder, { instanceId: hex(1), hostName });
      if (!("lock" in taken)) throw new Error(`not taken for ${JSON.stringify(hostName)}`);
      expect(taken.lock.holds()).toBe(true);
      expect(JSON.parse(readFileSync(join(folder, LIBRARY_LOCK), "utf8"))).not.toHaveProperty("host");
      taken.lock.release();
    }
  });

  it("refuses a second lock over the same folder while the first is held", () => {
    const folder = temporary();
    const first = LibraryLock.acquire(folder, { instanceId: hex(1) });
    expect(first).toHaveProperty("lock");
    expect(LibraryLock.acquire(folder, { instanceId: hex(2) })).toEqual({ refused: "in_use" });
    expect(holder(folder)).toBe(hex(1));
  });

  it("treats a lock whose process may be running, or cannot be checked, as held", () => {
    const folder = temporary();
    writeFileSync(join(folder, LIBRARY_LOCK), lockText(DEAD, hex(5)), { mode: 0o600 });
    expect(LibraryLock.acquire(folder, { instanceId: hex(1), isRunning: () => true })).toEqual({ refused: "in_use" });
    expect(holder(folder)).toBe(hex(5));
  });

  it("replaces a stale lock whose process is not running", () => {
    const folder = temporary();
    writeFileSync(join(folder, LIBRARY_LOCK), lockText(DEAD, hex(5)), { mode: 0o600 });
    const taken = LibraryLock.acquire(folder, { instanceId: hex(1), isRunning: (pid) => pid !== DEAD });
    expect(taken).toHaveProperty("lock");
    expect(holder(folder)).toBe(hex(1));
  });

  it("replaces a lock whose content is not a lock, once it is past the grace a lock being written gets", () => {
    const folder = temporary();
    const path = join(folder, LIBRARY_LOCK);
    for (const text of ["", "{ not json", JSON.stringify({ format: "other" }), lockText(0, hex(5)), lockText(42, "not-an-id")]) {
      writeFileSync(path, text, { mode: 0o600 });
      expect(LibraryLock.acquire(folder, { instanceId: hex(1) }), text).toEqual({ refused: "in_use" });
      age(path);
      const taken = LibraryLock.acquire(folder, { instanceId: hex(1) });
      expect(taken, text).toHaveProperty("lock");
      if ("lock" in taken) taken.lock.release();
    }
  });

  it("refuses a lock path that is a link or a folder, and leaves the link's target untouched", () => {
    const folder = temporary();
    const target = join(temporary(), "victim.txt");
    writeFileSync(target, "keep me");
    symlinkSync(target, join(folder, LIBRARY_LOCK));
    expect(LibraryLock.acquire(folder, { instanceId: hex(1) })).toEqual({ refused: "unusable" });
    expect(readFileSync(target, "utf8")).toBe("keep me");
    expect(lstatSync(join(folder, LIBRARY_LOCK)).isSymbolicLink()).toBe(true);

    const other = temporary();
    mkdirSync(join(other, LIBRARY_LOCK));
    expect(LibraryLock.acquire(other, { instanceId: hex(1) })).toEqual({ refused: "unusable" });
    expect(lstatSync(join(other, LIBRARY_LOCK)).isDirectory()).toBe(true);
  });

  it("releases the lock so a later host takes it; a release twice is harmless", () => {
    const folder = temporary();
    const first = LibraryLock.acquire(folder, { instanceId: hex(1) });
    if (!("lock" in first)) throw new Error("not taken");
    first.lock.release();
    expect(existsSync(join(folder, LIBRARY_LOCK))).toBe(false);
    first.lock.release();
    expect(LibraryLock.acquire(folder, { instanceId: hex(2) })).toHaveProperty("lock");
    expect(holder(folder)).toBe(hex(2));
  });

  it("never removes a lock that names another instance, and knows it no longer holds it", () => {
    const folder = temporary();
    const first = LibraryLock.acquire(folder, { instanceId: hex(1) });
    if (!("lock" in first)) throw new Error("not taken");
    expect(first.lock.holds()).toBe(true);
    // The user removed the lock file by hand and another host took the folder.
    writeFileSync(join(folder, ".other"), lockText(process.pid, hex(2)), { mode: 0o600 });
    renameSync(join(folder, ".other"), join(folder, LIBRARY_LOCK));
    expect(first.lock.holds()).toBe(false);
    first.lock.release();
    expect(holder(folder)).toBe(hex(2));
  });

  it("ends a race between two hosts replacing the same stale lock with exactly one holder", () => {
    const folder = temporary();
    writeFileSync(join(folder, LIBRARY_LOCK), lockText(DEAD, hex(5)), { mode: 0o600 });
    const isRunning = (pid: number) => pid !== DEAD;
    // Right after this host wrote its lock, the other host's replacement lands over it.
    const raced = LibraryLock.acquire(folder, {
      instanceId: hex(1),
      isRunning,
      afterWrite: () => {
        writeFileSync(join(folder, ".other"), lockText(process.pid, hex(2)), { mode: 0o600 });
        renameSync(join(folder, ".other"), join(folder, LIBRARY_LOCK));
      },
    });
    expect(raced).toEqual({ refused: "in_use" });
    expect(holder(folder)).toBe(hex(2));
    expect(existsSync(join(folder, ".other"))).toBe(false);
  });

  it("checks a process with signal 0: running, gone, or not ours to signal (counted as running)", () => {
    expect(processIsRunning(process.pid)).toBe(true);
    expect(processIsRunning(DEAD, () => {
      throw Object.assign(new Error("no such process"), { code: "ESRCH" });
    })).toBe(false);
    expect(processIsRunning(1, () => {
      throw Object.assign(new Error("not permitted"), { code: "EPERM" });
    })).toBe(true);
  });
});
