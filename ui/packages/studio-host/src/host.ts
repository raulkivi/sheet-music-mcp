// The local Studio host's core: implements the page's StudioHost port over the server pool.
// Phase 1 carries discovery and health_check; the other methods settle with the documented
// unavailable outcomes until their phases land (ui/docs/rehearsal-studio-host-design.md).

import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  studioError,
  type AssistantOutcome,
  type AssistantRequest,
  type CapabilitySnapshot,
  type DeliveryOutcome,
  type DeliveryRequest,
  type ImportOutcome,
  type ImportRequest,
  type InvokeOptions,
  type InvokeOutcome,
  type ReadOutcome,
  type RequestOptions,
  type ServerReadiness,
  type ServerStatus,
  type StudioError,
  type StudioHost,
  type ToolCall,
} from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import type { StudioReference } from "@sheet-music-mcp/ui-kit/studio/references";
import {
  SERVER_ERROR_CODES,
  SERVER_IDS,
  type ServerErrorCode,
  type ServerId,
} from "@sheet-music-mcp/ui-kit/studio/serverInventory";
import { isAllowedTool, isKnownServer, isPageCallable } from "./allowlist.ts";
import { CallLimiter, CallRefused, type CallLimits } from "./callLimiter.ts";
import { stdioConnector, type Connector, type ServerConnection, type StdioConnectorOptions, type ToolCallResult } from "./connection.ts";
import { launchSpec, type HostConfig } from "./launchConfig.ts";
import { ServerPool } from "./pool.ts";
import { publicMessage } from "./publicMessage.ts";

/** The largest `args` object a call may carry, as JSON. */
export const MAX_ARGS_BYTES = 64 * 1024;

const NOT_YET = "This Studio host does not carry this workflow yet.";
const NO_ASSISTANT = "No assistant is configured for this Studio.";
const READINESS: ReadonlySet<string> = new Set(["ready", "degraded", "not_ready"]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** The result's structured content, or the first text block that parses as a JSON object. */
function resultData(result: ToolCallResult): Record<string, unknown> | undefined {
  if (isRecord(result.structuredContent)) return result.structuredContent;
  for (const block of result.content ?? []) {
    if (isRecord(block) && block.type === "text" && typeof block.text === "string") {
      try {
        const parsed: unknown = JSON.parse(block.text);
        if (isRecord(parsed)) return parsed;
      } catch {
        // Not JSON: plain text carries no structured data.
      }
    }
  }
  return undefined;
}

function firstText(result: ToolCallResult): string | undefined {
  for (const block of result.content ?? []) {
    if (isRecord(block) && block.type === "text" && typeof block.text === "string") return block.text;
  }
  return undefined;
}

/** The server's `{error, error_code}` as a StudioError, or undefined for a success. */
function resultError(result: ToolCallResult, data: Record<string, unknown> | undefined): StudioError | undefined {
  const reported = data !== undefined && typeof data.error === "string" && typeof data.error_code === "string";
  if (result.isError !== true && !reported) return undefined;
  const code = SERVER_ERROR_CODES.includes(data?.error_code as ServerErrorCode)
    ? (data?.error_code as ServerErrorCode)
    : "UNKNOWN_ERROR";
  const message = typeof data?.error === "string" ? data.error : (firstText(result) ?? "The server reported an error.");
  return studioError(code, publicMessage(message));
}

function failed(error: StudioError): InvokeOutcome {
  return { ok: false, state: "failed", error };
}

const CANCELED: InvokeOutcome = { ok: false, state: "canceled", error: studioError("CANCELED", "The request was canceled.") };

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

export interface LocalStudioHostOptions {
  pool: ServerPool;
  clock?: () => Date;
  /** Bounds every tool call: how many at once, how many waiting, and how long each may take. */
  limiter?: CallLimiter;
}

export class LocalStudioHost implements StudioHost {
  readonly #pool: ServerPool;
  readonly #clock: () => Date;
  readonly #limiter: CallLimiter;

  constructor(options: LocalStudioHostOptions) {
    this.#pool = options.pool;
    this.#clock = options.clock ?? (() => new Date());
    this.#limiter = options.limiter ?? new CallLimiter();
  }

  /** One tool call through the limiter. Rejects with CallRefused or the call's own error. */
  #call(connection: ServerConnection, tool: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<ToolCallResult> {
    return this.#limiter.run((bounded) => connection.callTool(tool, args, bounded), signal);
  }

  async discover(_options?: RequestOptions): Promise<CapabilitySnapshot> {
    const statuses = await Promise.all(SERVER_IDS.map((server) => this.#status(server)));
    return {
      servers: Object.fromEntries(statuses.map((status) => [status.server, status])) as CapabilitySnapshot["servers"],
      assistant: "not_configured",
      observedAt: this.#clock().toISOString(),
    };
  }

  async #status(server: ServerId): Promise<ServerStatus> {
    const acquired = await this.#pool.acquire(server);
    if (acquired.availability !== "reachable") return { server, availability: acquired.availability, tools: [] };
    let tools: string[];
    try {
      tools = await this.#limiter.run(() => acquired.connection.listTools());
    } catch {
      return { server, availability: "unreachable", tools: [] };
    }
    const status: ServerStatus = { server, availability: "reachable", tools };
    if (!tools.includes("health_check") || !isAllowedTool(server, "health_check")) return status;
    return { ...status, readiness: await this.#readiness(acquired.connection) };
  }

  async #readiness(connection: ServerConnection): Promise<ServerReadiness> {
    try {
      const result = await this.#call(connection, "health_check", {});
      const data = resultData(result);
      if (resultError(result, data) !== undefined) return "unavailable";
      return typeof data?.status === "string" && READINESS.has(data.status) ? (data.status as ServerReadiness) : "unavailable";
    } catch {
      return "unavailable";
    }
  }

  async invoke(call: ToolCall, options?: InvokeOptions): Promise<InvokeOutcome> {
    if (isAborted(options?.signal)) return CANCELED;
    if (typeof call.server !== "string" || typeof call.tool !== "string" || !isKnownServer(call.server)) {
      return failed(studioError("TOOL_UNAVAILABLE", "The Studio host does not know this server."));
    }
    if (!isPageCallable(call.server, call.tool)) {
      return failed(studioError("TOOL_UNAVAILABLE", `The Studio host does not call this tool on ${call.server}.`));
    }
    if (call.refs !== undefined || call.parent !== undefined) {
      return failed(studioError("TOOL_UNAVAILABLE", "This Studio host does not carry score references yet."));
    }
    const args = call.args ?? {};
    if (!isRecord(args)) return failed(studioError("INVALID_INPUT", "Tool arguments must be an object."));
    let size: number;
    try {
      size = Buffer.byteLength(JSON.stringify(args), "utf8");
    } catch {
      return failed(studioError("INVALID_INPUT", "Tool arguments must be plain JSON values."));
    }
    if (size > MAX_ARGS_BYTES) {
      return failed(studioError("FILE_TOO_LARGE", `The request is larger than ${MAX_ARGS_BYTES / 1024} KiB.`));
    }

    const acquired = await this.#pool.acquire(call.server);
    if (acquired.availability !== "reachable") {
      return failed(studioError("SERVER_UNAVAILABLE", `${call.server} is ${acquired.availability.replace("_", " ")}.`));
    }
    let result: ToolCallResult;
    try {
      result = await this.#call(acquired.connection, call.tool, { ...args }, options?.signal);
    } catch (error) {
      if (isAborted(options?.signal) || (error instanceof CallRefused && error.reason === "aborted")) return CANCELED;
      return failed(
        studioError("SERVER_UNAVAILABLE", publicMessage(error instanceof Error ? error.message : `${call.server} did not answer.`)),
      );
    }
    const data = resultData(result);
    const error = resultError(result, data);
    if (error !== undefined) return failed(error);
    return { ok: true, state: "succeeded", data: data ?? {}, references: [] };
  }

  async read(_reference: StudioReference, _options?: RequestOptions): Promise<ReadOutcome> {
    return { ok: false, error: studioError("SERVER_UNAVAILABLE", NOT_YET) };
  }

  async deliver(_request: DeliveryRequest, _options?: RequestOptions): Promise<DeliveryOutcome> {
    return { ok: false, error: studioError("SERVER_UNAVAILABLE", NOT_YET) };
  }

  async importFiles(_request: ImportRequest, _options?: RequestOptions): Promise<ImportOutcome> {
    return { ok: false, error: studioError("SERVER_UNAVAILABLE", NOT_YET) };
  }

  async ask(_request: AssistantRequest, _options?: RequestOptions): Promise<AssistantOutcome> {
    return { ok: false, error: studioError("ASSISTANT_UNAVAILABLE", NO_ASSISTANT) };
  }

  /** Stops every server child. */
  stop(): Promise<void> {
    return this.#pool.stop();
  }
}

export interface CreateStudioHostOptions {
  config: HostConfig;
  /** The run's output folder; each server writes under its own subfolder. */
  outputRoot: string;
  /** The host's environment, of which only a fixed set of variables reaches the servers. */
  env?: Readonly<Record<string, string | undefined>>;
  connect?: Connector;
  connectorOptions?: StdioConnectorOptions;
  fileExists?: (path: string) => boolean;
  clock?: () => Date;
  /** Tool call bounds; DEFAULT_CALL_LIMITS when omitted. */
  callLimits?: CallLimits;
}

/** The production host: launches come from the config through the fixed templates only. */
export function createStudioHost(options: CreateStudioHostOptions): LocalStudioHost {
  const fileExists = options.fileExists ?? existsSync;
  const env = options.env ?? process.env;
  const pool = new ServerPool({
    resolve: (server) => {
      const source = options.config.servers[server];
      if (source === undefined) return undefined;
      if (source.kind === "checkout" && !fileExists(join(source.directory, "pyproject.toml"))) return undefined;
      return launchSpec(server, source, { outputRoot: options.outputRoot, env });
    },
    connect: options.connect ?? stdioConnector(options.connectorOptions),
  });
  return new LocalStudioHost({
    pool,
    limiter: new CallLimiter(options.callLimits),
    ...(options.clock === undefined ? {} : { clock: options.clock }),
  });
}
