import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createRunFolder, OWNER_FILE, removeStaleRunFolders, RUN_FOLDER_PREFIX } from "./runFolders.ts";

const HOUR = 3_600_000;
const parents: string[] = [];
afterEach(() => {
  for (const parent of parents.splice(0)) rmSync(parent, { recursive: true, force: true });
});

function parent(): string {
  const dir = mkdtempSync(join(tmpdir(), "studio-host-runs-test-"));
  parents.push(dir);
  return dir;
}

/** A run folder as a run killed hard leaves it: owner file of a process that is gone, old. */
function leftover(dir: string, name: string, pid = 999_999_999): string {
  const folder = join(dir, name);
  mkdirSync(join(folder, "render-mcp"), { recursive: true });
  writeFileSync(join(folder, "render-mcp", "page.svg"), "<svg/>");
  writeFileSync(join(folder, OWNER_FILE), String(pid));
  age(folder);
  return folder;
}

function age(path: string): void {
  const old = new Date(Date.now() - 3 * HOUR);
  utimesSync(path, old, old);
}

const isRunning = (pid: number) => pid === process.pid;

describe("createRunFolder", () => {
  it("creates a private folder with the program's prefix and records the running process", () => {
    const dir = parent();
    const folder = createRunFolder(dir);
    expect(folder.startsWith(join(dir, RUN_FOLDER_PREFIX))).toBe(true);
    expect(readFileSync(join(folder, OWNER_FILE), "utf8")).toBe(String(process.pid));
  });
});

describe("removeStaleRunFolders", () => {
  it("removes an old run folder whose run is gone", () => {
    const dir = parent();
    const stale = leftover(dir, `${RUN_FOLDER_PREFIX}abc123`);
    expect(removeStaleRunFolders({ parent: dir, isRunning })).toEqual([stale]);
    expect(existsSync(stale)).toBe(false);
  });

  it("keeps a folder that is young, belongs to a running host, or has another prefix", () => {
    const dir = parent();
    const young = leftover(dir, `${RUN_FOLDER_PREFIX}young`);
    utimesSync(young, new Date(), new Date());
    const live = leftover(dir, `${RUN_FOLDER_PREFIX}live`, process.pid);
    const other = leftover(dir, "someone-else-abc123");
    expect(removeStaleRunFolders({ parent: dir, isRunning })).toEqual([]);
    for (const folder of [young, live, other]) expect(existsSync(folder)).toBe(true);
  });

  it("keeps a folder owned by another user", () => {
    const dir = parent();
    const stale = leftover(dir, `${RUN_FOLDER_PREFIX}theirs`);
    const uid = (process.getuid?.() ?? 0) + 1;
    expect(removeStaleRunFolders({ parent: dir, isRunning, uid })).toEqual([]);
    expect(existsSync(stale)).toBe(true);
  });

  it("never follows a symbolic link, named with the prefix or inside a stale folder", () => {
    const dir = parent();
    const outside = parent();
    writeFileSync(join(outside, "keep.txt"), "keep");
    const link = join(dir, `${RUN_FOLDER_PREFIX}link`);
    symlinkSync(outside, link, "dir");
    const stale = leftover(dir, `${RUN_FOLDER_PREFIX}withlink`);
    symlinkSync(outside, join(stale, "render-mcp", "escape"), "dir");
    age(stale);
    expect(removeStaleRunFolders({ parent: dir, isRunning })).toEqual([stale]);
    expect(existsSync(stale)).toBe(false);
    expect(existsSync(link)).toBe(true);
    expect(readFileSync(join(outside, "keep.txt"), "utf8")).toBe("keep");
  });

  it("does not trust an owner file that is a link", () => {
    const dir = parent();
    const linked = leftover(dir, `${RUN_FOLDER_PREFIX}ownerlink`);
    rmSync(join(linked, OWNER_FILE));
    const pidFile = join(parent(), "pid");
    writeFileSync(pidFile, String(process.pid));
    symlinkSync(pidFile, join(linked, OWNER_FILE));
    age(linked);
    // A linked owner file is not trusted: the folder counts as having no running owner.
    expect(removeStaleRunFolders({ parent: dir, isRunning })).toEqual([linked]);
  });
});
