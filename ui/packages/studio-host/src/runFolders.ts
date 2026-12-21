// Per-run output folders. Each run writes server output under a new folder in the temporary
// directory and removes it when it stops. A run killed hard (SIGKILL, power loss) cannot, so at
// startup the host removes such leftovers: only folders this program created (its own prefix),
// owned by the current user, older than a safe age, whose recorded run is no longer running.
// Symbolic links are never followed.

import { lstatSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

export const RUN_FOLDER_PREFIX = "sheet-music-studio-";
/** Holds the process id of the run that owns the folder. */
export const OWNER_FILE = "studio-host.pid";
/** A folder younger than this is left alone, whatever its owner file says. */
export const STALE_AFTER_MS = 60 * 60 * 1000;

/** Creates this run's output folder (mode 0700 from mkdtemp) and records the running process. */
export function createRunFolder(parent: string = tmpdir()): string {
  const folder = mkdtempSync(join(parent, RUN_FOLDER_PREFIX));
  writeFileSync(join(folder, OWNER_FILE), String(process.pid), { mode: 0o600 });
  return folder;
}

export interface StaleRunOptions {
  parent?: string;
  /** Only folders owned by this user id; the current user's when the platform has user ids. */
  uid?: number;
  now?: number;
  minAgeMs?: number;
  isRunning?: (pid: number) => boolean;
}

function processRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** The pid in the folder's owner file, when that is a plain file holding a plain number. */
function ownerPid(folder: string): number | undefined {
  const file = join(folder, OWNER_FILE);
  try {
    if (!lstatSync(file).isFile()) return undefined;
    const text = readFileSync(file, "utf8").trim();
    return /^[1-9][0-9]{0,9}$/.test(text) ? Number(text) : undefined;
  } catch {
    return undefined;
  }
}

/** Removes leftover run folders; returns the ones it removed. Never throws. */
export function removeStaleRunFolders(options: StaleRunOptions = {}): string[] {
  const parent = options.parent ?? tmpdir();
  const uid = options.uid ?? process.getuid?.();
  const now = options.now ?? Date.now();
  const minAgeMs = options.minAgeMs ?? STALE_AFTER_MS;
  const isRunning = options.isRunning ?? processRunning;
  let names: string[];
  try {
    names = readdirSync(parent);
  } catch {
    return [];
  }
  const removed: string[] = [];
  for (const name of names) {
    if (!name.startsWith(RUN_FOLDER_PREFIX)) continue;
    const folder = join(parent, name);
    try {
      // lstat: a symbolic link is a link, not the folder it points at.
      const stat = lstatSync(folder);
      if (!stat.isDirectory() || stat.isSymbolicLink()) continue;
      if (uid !== undefined && stat.uid !== uid) continue;
      if (now - stat.mtimeMs < minAgeMs) continue;
      const pid = ownerPid(folder);
      if (pid !== undefined && (pid === process.pid || isRunning(pid))) continue;
      // rm removes links inside the folder as links; it does not follow them.
      rmSync(folder, { recursive: true, force: true });
      removed.push(folder);
    } catch {
      // Gone meanwhile or not ours to remove: leave it.
    }
  }
  return removed;
}
