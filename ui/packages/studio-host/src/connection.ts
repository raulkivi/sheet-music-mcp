// One running server: a child process spoken to over stdio with the official MCP client. The
// rest of the host sees only ServerConnection, so tests can substitute an in-memory fake.

import { Client } from "@modelcontextprotocol/client";
import type { LaunchSpec } from "./launchConfig.ts";
import { ProcessTransport } from "./processTransport.ts";

/** The parts of an MCP tool result the host reads. */
export interface ToolCallResult {
  isError?: boolean;
  structuredContent?: unknown;
  content?: readonly unknown[];
}

export interface ServerConnection {
  /** The child's process id, when there is a real child. */
  readonly pid: number | undefined;
  /** Settles when the child has ended, for whatever reason. */
  readonly closed: Promise<void>;
  listTools(): Promise<string[]>;
  callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<ToolCallResult>;
  /** Ends the child and the processes it started: end of stdin, then SIGTERM, then SIGKILL. */
  close(): Promise<void>;
}

export type LaunchFailure = "not_found" | "failed" | "timeout";

/** A server that did not start. `detail` holds the end of its stderr, for the terminal only. */
export class LaunchError extends Error {
  readonly reason: LaunchFailure;
  readonly detail: string;

  constructor(reason: LaunchFailure, message: string, detail = "") {
    super(message);
    this.name = "LaunchError";
    this.reason = reason;
    this.detail = detail;
  }
}

/** Starts one server. Aborting `signal` while it starts stops the child and rejects. */
export type Connector = (spec: LaunchSpec, signal?: AbortSignal) => Promise<ServerConnection>;

export interface StdioConnectorOptions {
  /** How long a server may take to answer initialize; uvx may download packages first. */
  startTimeoutMs?: number;
  /** The largest single message accepted from a server. */
  maxMessageBytes?: number;
  /** Copy each server's stderr to this stream instead of keeping only its end. */
  serverLogs?: NodeJS.WritableStream;
  /** Called with each child's process id as soon as it is spawned. */
  onSpawn?: (pid: number) => void;
  /** How long each stop step may take before the next, harder one. */
  stopGraceMs?: number;
}

/** Default start budget: a first `uvx` run downloads the server and its dependencies. */
export const DEFAULT_START_TIMEOUT_MS = 180_000;
/** A 16 MiB score as JSON text, with room for escaping. */
export const DEFAULT_MAX_MESSAGE_BYTES = 32 * 1024 * 1024;
/** The MCP Apps extension id and app MIME type a client declares in initialize. */
export const APPS_EXTENSION = "io.modelcontextprotocol/ui";
export const APP_MIME_TYPE = "text/html;profile=mcp-app";
const STDERR_TAIL_CHARS = 4096;
const MAX_TOOLS = 1_000;

function errorCode(error: unknown): string | undefined {
  for (let current = error, depth = 0; current instanceof Error && depth < 4; depth += 1) {
    const code = (current as NodeJS.ErrnoException).code;
    if (typeof code === "string") return code;
    current = current.cause;
  }
  return undefined;
}

/** Starts servers as stdio children: no shell, the spec's command and arguments only. */
export function stdioConnector(options: StdioConnectorOptions = {}): Connector {
  const startTimeoutMs = options.startTimeoutMs ?? DEFAULT_START_TIMEOUT_MS;
  return async (spec, signal) => {
    const transport = new ProcessTransport({
      command: spec.command,
      args: spec.args,
      env: spec.env,
      ...(spec.cwd === undefined ? {} : { cwd: spec.cwd }),
      maxBufferSize: options.maxMessageBytes ?? DEFAULT_MAX_MESSAGE_BYTES,
      ...(options.stopGraceMs === undefined ? {} : { stopGraceMs: options.stopGraceMs }),
    });
    // The pipe exists before start, so nothing early is lost, and it is always drained, so a
    // chatty server never blocks on a full pipe.
    let tail = "";
    if (options.serverLogs !== undefined) transport.stderr.pipe(options.serverLogs, { end: false });
    transport.stderr.on("data", (chunk: Buffer | string) => {
      tail = (tail + chunk.toString()).slice(-STDERR_TAIL_CHARS);
    });
    const start = transport.start.bind(transport);
    transport.start = async () => {
      await start();
      if (transport.pid !== undefined) options.onSpawn?.(transport.pid);
    };

    const client = new Client(
      { name: "sheet-music-studio-host", version: "0.0.0" },
      {
        // The host serves the Studio page, an MCP App, so it declares MCP Apps support; the
        // servers list their app-only tools (render_page_svg, chunk reads) only to such clients.
        capabilities: { extensions: { [APPS_EXTENSION]: { mimeTypes: [APP_MIME_TYPE] } } },
        // One process per server: the legacy handshake needs no probe process.
        versionNegotiation: { mode: "legacy" },
      },
    );
    let markClosed!: () => void;
    const closed = new Promise<void>((resolve) => (markClosed = resolve));
    client.onclose = () => markClosed();

    let timer: NodeJS.Timeout | undefined;
    let onAbort: (() => void) | undefined;
    const interrupted = new Promise<"timeout" | "aborted">((resolve) => {
      timer = setTimeout(() => resolve("timeout"), startTimeoutMs);
      onAbort = () => resolve("aborted");
      if (signal?.aborted === true) onAbort();
      else signal?.addEventListener("abort", onAbort, { once: true });
    });
    try {
      const connecting = client.connect(transport).then(() => "connected" as const);
      connecting.catch(() => {});
      const result = await Promise.race([connecting, interrupted]);
      if (result === "timeout") {
        await transport.close().catch(() => {});
        throw new LaunchError("timeout", `The server did not answer within ${Math.round(startTimeoutMs / 1000)} s.`, tail);
      }
      if (result === "aborted") {
        await transport.close().catch(() => {});
        throw new LaunchError("failed", "The start was stopped.", tail);
      }
    } catch (error) {
      if (error instanceof LaunchError) throw error;
      await transport.close().catch(() => {});
      if (errorCode(error) === "ENOENT") {
        throw new LaunchError("not_found", `The command ${spec.command} was not found.`, tail);
      }
      throw new LaunchError("failed", "The server stopped before it was ready.", tail);
    } finally {
      clearTimeout(timer);
      if (onAbort !== undefined) signal?.removeEventListener("abort", onAbort);
    }

    const pid = transport.pid;
    return {
      pid,
      closed,
      async listTools() {
        const names: string[] = [];
        let cursor: string | undefined;
        do {
          const page = await client.listTools(cursor === undefined ? undefined : { cursor });
          names.push(...page.tools.map((tool) => tool.name));
          cursor = page.nextCursor;
        } while (cursor !== undefined && names.length < MAX_TOOLS);
        return names;
      },
      async callTool(name, args, signal) {
        return (await client.callTool(
          { name, arguments: args },
          signal === undefined ? undefined : { signal },
        )) as ToolCallResult;
      },
      async close() {
        // The transport escalates to SIGKILL for the whole group, so this settles.
        await client.close().catch(() => {});
        await transport.close();
      },
    };
  };
}
