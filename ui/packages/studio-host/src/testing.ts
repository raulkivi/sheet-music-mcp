// Test helpers shared by the studio-host tests: the fake stdio server script and process checks.
// Not exported from the package entry.

import { fileURLToPath } from "node:url";
import { deflateRawSync } from "node:zlib";
import type { StopTimers } from "./coachStopRetry.ts";
import type { LaunchSpec } from "./launchConfig.ts";
import { crc32 } from "./mxl.ts";

export const FAKE_SERVER = fileURLToPath(new URL("../test-fixtures/fake-mcp-server.mjs", import.meta.url));

export type FakeMode = "ok" | "synth" | "pitch" | "omr" | "abc" | "comparer" | "crash" | "silent" | "stubborn" | "tool-error" | "die-on-call" | "tree" | "polite-tree";

/** Starts the fake MCP server with this Node binary; no Python, no network. */
export function fakeSpec(mode: FakeMode): LaunchSpec {
  return { command: process.execPath, args: [FAKE_SERVER, mode], env: {} };
}

/** True while a process with this id exists. */
export function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Waits until the process is gone, or fails after the deadline. */
export async function waitForExit(pid: number, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (isRunning(pid)) {
    if (Date.now() > deadline) throw new Error(`process ${pid} is still running`);
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
}

/** One entry of a test archive, with every field a test may forge. */
export interface ZipEntry {
  name: string;
  data: Buffer | string;
  method?: number;
  flags?: number;
  /** Overrides of what the directory and the local header declare. */
  crc?: number;
  compressedSize?: number;
  size?: number;
  localName?: string;
  /** The compressed bytes to store instead of compressing `data`. */
  raw?: Buffer;
}

export interface ZipOptions {
  disk?: number;
  entryCount?: number;
  zip64Locator?: boolean;
}

/** A ZIP archive built field by field, so the tests can forge any of them. */
export function zip(entries: ZipEntry[], options: ZipOptions = {}): Buffer {
  const locals: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const data = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data, "utf8");
    const method = entry.method ?? 8;
    const body = entry.raw ?? (method === 8 ? deflateRawSync(data) : data);
    const name = Buffer.from(entry.name, "utf8");
    const localName = Buffer.from(entry.localName ?? entry.name, "utf8");
    const crc = entry.crc ?? crc32(data);
    const compressedSize = entry.compressedSize ?? body.length;
    const size = entry.size ?? data.length;
    const flags = entry.flags ?? 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(flags, 6);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(flags & 8 ? 0 : crc >>> 0, 14);
    local.writeUInt32LE(flags & 8 ? 0 : compressedSize >>> 0, 18);
    local.writeUInt32LE(flags & 8 ? 0 : size >>> 0, 22);
    local.writeUInt16LE(localName.length, 26);
    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(20, 4);
    record.writeUInt16LE(20, 6);
    record.writeUInt16LE(flags, 8);
    record.writeUInt16LE(method, 10);
    record.writeUInt32LE(crc >>> 0, 16);
    record.writeUInt32LE(compressedSize >>> 0, 20);
    record.writeUInt32LE(size >>> 0, 24);
    record.writeUInt16LE(name.length, 28);
    record.writeUInt32LE(offset, 42);
    locals.push(local, localName, body);
    central.push(record, name);
    offset += local.length + localName.length + body.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(options.disk ?? 0, 4);
  end.writeUInt16LE(options.disk ?? 0, 6);
  end.writeUInt16LE(options.entryCount ?? entries.length, 8);
  end.writeUInt16LE(options.entryCount ?? entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  const locator = Buffer.alloc(options.zip64Locator ? 20 : 0);
  if (options.zip64Locator) locator.writeUInt32LE(0x07064b50, 0);
  return Buffer.concat([...locals, directory, locator, end]);
}

/** Timers a test advances by hand; nothing sleeps. */
export function manualTimers() {
  const pending = new Map<number, { at: number; run: () => void }>();
  let clock = 0;
  let next = 0;
  const timers: StopTimers = {
    set: (run, ms) => {
      next += 1;
      pending.set(next, { at: clock + ms, run });
      return next;
    },
    clear: (handle) => void pending.delete(handle as number),
  };
  /** Runs every timer due within `ms`, in order, letting each attempt settle in between. */
  async function advance(ms: number): Promise<void> {
    const until = clock + ms;
    for (;;) {
      const due = [...pending.entries()].filter(([, timer]) => timer.at <= until).sort((a, b) => a[1].at - b[1].at)[0];
      if (due === undefined) break;
      pending.delete(due[0]);
      clock = due[1].at;
      due[1].run();
      for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    }
    clock = until;
  }
  return { timers, advance, pending: () => pending.size };
}
