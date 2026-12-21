// The MCP stdio transport for one server child, started so that it can be stopped together with
// every process it starts. A checkout server runs as `uv` with the Python server as its child; a
// signal to `uv` alone can leave the Python server running. On POSIX each child is started as the
// leader of its own process group, and stop signals go to the whole group. No shell is used.

import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { PassThrough } from "node:stream";
import { ReadBuffer, serializeMessage, type JSONRPCMessage, type Transport } from "@modelcontextprotocol/client";

export interface ProcessTransportOptions {
  command: string;
  args: readonly string[];
  /** The child's whole environment; nothing else from the host's environment is added. */
  env: Readonly<Record<string, string>>;
  cwd?: string;
  /** The largest single message accepted from the child. */
  maxBufferSize: number;
  /** How long each stop step (end of stdin, then SIGTERM) may take before the next one. */
  stopGraceMs?: number;
  /** Probes and signals process groups; the system's own by default (tests record the calls). */
  groupSignals?: GroupSignals;
}

export const DEFAULT_STOP_GRACE_MS = 2_000;
const POSIX = process.platform !== "win32";

/** Sends a signal to the process group led by `pid` (POSIX) or to the process tree (Windows). */
export function signalTree(pid: number, signal: "SIGTERM" | "SIGKILL"): void {
  if (POSIX) {
    try {
      process.kill(-pid, signal);
    } catch {
      // ESRCH: the group is already empty.
    }
    return;
  }
  if (signal === "SIGKILL") {
    spawnSync("taskkill", ["/pid", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    return;
  }
  try {
    process.kill(pid, signal);
  } catch {
    // Already gone.
  }
}

/**
 * True while the process group led by `pid` still has a member (POSIX). A group id cannot be
 * given to a new group while the old one has members, so a signal sent right after a true answer
 * reaches the old group's processes. On Windows there are no groups: false.
 */
export function groupHasMembers(pid: number): boolean {
  if (!POSIX) return false;
  try {
    process.kill(-pid, 0);
    return true;
  } catch {
    // ESRCH: no member left. EPERM: the members are not ours to signal.
    return false;
  }
}

export interface GroupSignals {
  hasMembers(pid: number): boolean;
  send(pid: number, signal: "SIGTERM" | "SIGKILL"): void;
}

export const SYSTEM_GROUP_SIGNALS: GroupSignals = { hasMembers: groupHasMembers, send: signalTree };

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms).unref());
}

export class ProcessTransport implements Transport {
  onclose?: () => void;
  onerror?: (error: Error) => void;
  onmessage?: (message: JSONRPCMessage) => void;
  /** The child's stderr; exists before start so nothing early is lost. */
  readonly stderr = new PassThrough();

  readonly #options: ProcessTransportOptions;
  readonly #buffer: ReadBuffer;
  readonly #grace: number;
  readonly #signals: GroupSignals;
  #child: ChildProcess | undefined;
  #exited = false;
  #exit: Promise<void> = Promise.resolve();

  constructor(options: ProcessTransportOptions) {
    this.#options = options;
    this.#buffer = new ReadBuffer({ maxBufferSize: options.maxBufferSize });
    this.#grace = options.stopGraceMs ?? DEFAULT_STOP_GRACE_MS;
    this.#signals = options.groupSignals ?? SYSTEM_GROUP_SIGNALS;
  }

  /** Signals the child's group (POSIX) or tree (Windows), on POSIX only while it has members. */
  #signalGroup(pid: number, signal: "SIGTERM" | "SIGKILL"): void {
    if (POSIX && !this.#signals.hasMembers(pid)) return;
    this.#signals.send(pid, signal);
  }

  get pid(): number | undefined {
    return this.#child?.pid;
  }

  start(): Promise<void> {
    if (this.#child !== undefined) return Promise.reject(new Error("The transport is already started."));
    return new Promise((resolve, reject) => {
      const child = spawn(this.#options.command, [...this.#options.args], {
        env: { ...this.#options.env },
        ...(this.#options.cwd === undefined ? {} : { cwd: this.#options.cwd }),
        stdio: ["pipe", "pipe", "pipe"],
        shell: false,
        windowsHide: true,
        // Its own process group on POSIX, so a stop reaches the processes it starts.
        detached: POSIX,
      });
      this.#child = child;
      let spawned = false;
      this.#exit = new Promise((done) => {
        child.once("exit", () => {
          this.#exited = true;
          // The leader is gone; end whatever it left behind in its group. Only while the group
          // still has members: an empty group's id may already belong to someone else.
          if (child.pid !== undefined) this.#signalGroup(child.pid, "SIGKILL");
          child.stdin?.destroy();
          child.stdout?.destroy();
          child.stderr?.destroy();
          this.#buffer.clear();
          done();
          this.onclose?.();
        });
      });
      child.once("error", (error) => {
        if (!spawned) {
          this.#exited = true;
          reject(error);
        } else {
          this.onerror?.(error);
        }
      });
      child.once("spawn", () => {
        spawned = true;
        resolve();
      });
      child.stdin?.on("error", (error) => this.onerror?.(error));
      child.stdout?.on("error", (error) => this.onerror?.(error));
      child.stderr?.pipe(this.stderr, { end: false });
      child.stdout?.on("data", (chunk: Buffer) => {
        try {
          this.#buffer.append(chunk);
          for (let message = this.#buffer.readMessage(); message !== null; message = this.#buffer.readMessage()) {
            this.onmessage?.(message);
          }
        } catch (error) {
          this.onerror?.(error instanceof Error ? error : new Error(String(error)));
          void this.close();
        }
      });
    });
  }

  send(message: JSONRPCMessage): Promise<void> {
    const stdin = this.#child?.stdin;
    if (stdin == null || this.#exited) return Promise.reject(new Error("The server is not running."));
    return new Promise((resolve) => {
      if (stdin.write(serializeMessage(message))) resolve();
      else stdin.once("drain", () => resolve());
    });
  }

  /** End of stdin, then SIGTERM to the group, then SIGKILL to the group; settles once it is gone. */
  async close(): Promise<void> {
    const child = this.#child;
    if (child === undefined || child.pid === undefined || this.#exited) return;
    const exited = this.#exit.then(() => true);
    try {
      child.stdin?.end();
    } catch {
      // Already closed.
    }
    if (await Promise.race([exited, delay(this.#grace).then(() => false)])) return;
    this.#signalGroup(child.pid, "SIGTERM");
    if (await Promise.race([exited, delay(this.#grace).then(() => false)])) return;
    this.#signalGroup(child.pid, "SIGKILL");
    await this.#exit;
  }
}
