// The local Studio host's core: implements the page's StudioHost port over the server pool and
// the reference store (ui/docs/rehearsal-studio-host-design.md). Phase 3 carries discovery,
// invoke for the allow-listed tools (with refs and parent), read and deliver of references, and
// the page's upload of scores. The assistant settles as not configured.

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
import { deliveryName, REFERENCE_MEDIA_TYPES, type ReferenceKind, type StudioReference } from "@sheet-music-mcp/ui-kit/studio/references";
import { SERVER_IDS, type ServerId } from "@sheet-music-mcp/ui-kit/studio/serverInventory";
import { isAllowedTool } from "./allowlist.ts";
import { copyArtifact, DEFAULT_MAX_ARTIFACT_BYTES } from "./artifactCopy.ts";
import { CallLimiter, CallRefused, type CallLimits } from "./callLimiter.ts";
import { MAX_ARGS_BYTES, planCall, type CallPlan } from "./callPlan.ts";
import { stdioConnector, type Connector, type ServerConnection, type StdioConnectorOptions, type ToolCallResult } from "./connection.ts";
import { launchSpec, type HostConfig } from "./launchConfig.ts";
import { ServerPool } from "./pool.ts";
import { publicMessage } from "./publicMessage.ts";
import { ReferenceStore } from "./referenceStore.ts";
import { resultData, resultError } from "./toolResults.ts";
import { checkUpload, uploadLabel } from "./uploads.ts";

export { MAX_ARGS_BYTES };

/** The largest file the page may upload: a 16 MiB score (docs/conventions.md). */
export const DEFAULT_MAX_UPLOAD_BYTES = 16 * 1024 * 1024;

const NO_ASSISTANT = "No assistant is configured for this Studio.";
const PAGE_PICKS_FILES = "The Studio page picks files itself and uploads them to the host.";
const NOT_ISSUED = "This reference was not issued by this Studio host. Import the file again.";
const READINESS: ReadonlySet<string> = new Set(["ready", "degraded", "not_ready"]);
const TEXT_KINDS: ReadonlySet<ReferenceKind> = new Set(["score", "svg", "comparison"]);
/** The reference kind of an artifact's media type. */
const ARTIFACT_KINDS: Readonly<Record<string, ReferenceKind>> = { "application/pdf": "pdf", "audio/wav": "audio" };

function failed(error: StudioError): InvokeOutcome {
  return { ok: false, state: "failed", error };
}

const CANCELED_ERROR = studioError("CANCELED", "The request was canceled.");
const CANCELED: InvokeOutcome = { ok: false, state: "canceled", error: CANCELED_ERROR };

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

/** One file the page uploaded: the kind it asked for, its name (a label only) and its bytes. */
export interface UploadedFile {
  kind: string;
  name: string;
  bytes: Uint8Array;
}

/** The host side of the page's upload, which the HTTP layer calls with the request's body. */
export interface StudioUploads {
  importUpload(file: UploadedFile, options?: RequestOptions): Promise<ImportOutcome>;
}

export interface LocalStudioHostOptions {
  pool: ServerPool;
  /** Where references and their content are kept: a folder inside this run's folder. */
  store: ReferenceStore;
  clock?: () => Date;
  /** Bounds every tool call: how many at once, how many waiting, and how long each may take. */
  limiter?: CallLimiter;
  /** The largest server artifact copied into the store. */
  maxArtifactBytes?: number;
  /** The largest uploaded file. */
  maxUploadBytes?: number;
}

export class LocalStudioHost implements StudioHost, StudioUploads {
  readonly #pool: ServerPool;
  readonly #store: ReferenceStore;
  readonly #clock: () => Date;
  readonly #limiter: CallLimiter;
  readonly #maxArtifactBytes: number;
  readonly #maxUploadBytes: number;

  constructor(options: LocalStudioHostOptions) {
    this.#pool = options.pool;
    this.#store = options.store;
    this.#clock = options.clock ?? (() => new Date());
    this.#limiter = options.limiter ?? new CallLimiter();
    this.#maxArtifactBytes = options.maxArtifactBytes ?? DEFAULT_MAX_ARTIFACT_BYTES;
    this.#maxUploadBytes = options.maxUploadBytes ?? DEFAULT_MAX_UPLOAD_BYTES;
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
    const signal = options?.signal;
    if (isAborted(signal)) return CANCELED;
    const plan = planCall(call, this.#store);
    if (!plan.ok) return failed(plan.error);

    const acquired = await this.#pool.acquire(plan.server);
    if (acquired.availability !== "reachable") {
      return failed(studioError("SERVER_UNAVAILABLE", `${plan.server} is ${acquired.availability.replace("_", " ")}.`));
    }
    try {
      const result = await this.#call(acquired.connection, plan.tool.name, plan.args, signal);
      const data = resultData(result);
      const error = resultError(result, data);
      if (error !== undefined) return failed(error);
      const settled = await this.#products(plan, acquired.connection, data ?? {}, signal);
      return isAborted(signal) ? CANCELED : settled;
    } catch (error) {
      if (isAborted(signal) || (error instanceof CallRefused && error.reason === "aborted")) return CANCELED;
      return failed(
        studioError("SERVER_UNAVAILABLE", publicMessage(error instanceof Error ? error.message : `${plan.server} did not answer.`)),
      );
    }
  }

  /**
   * The outcome of a call that succeeded. An artifact the tool produced is copied into the store
   * and its server id replaced by the new reference's id; other results pass as they are.
   */
  async #products(plan: CallPlan, connection: ServerConnection, data: Record<string, unknown>, signal?: AbortSignal): Promise<InvokeOutcome> {
    const delivery = plan.tool.delivery;
    if (delivery.kind !== "artifact" || !Object.hasOwn(data, delivery.idKey)) {
      return { ok: true, state: "succeeded", data, references: [] };
    }
    const artifactId = data[delivery.idKey];
    const kind = ARTIFACT_KINDS[delivery.mediaType];
    if (typeof artifactId !== "string" || kind === undefined || !isAllowedTool(plan.server, delivery.chunkTool)) {
      return failed(studioError("PROCESSING_FAILED", "The server's result could not be read."));
    }
    const copied = await copyArtifact({
      readChunk: (args) => this.#call(connection, delivery.chunkTool, args, signal),
      idKey: delivery.idKey,
      artifactId,
      ...(typeof data.byte_length === "number" ? { declaredBytes: data.byte_length } : {}),
      maxBytes: this.#maxArtifactBytes,
    });
    if (!copied.ok) return failed(copied.error);
    if (isAborted(signal)) return CANCELED;
    // A newer version may have appeared while the call ran.
    if (plan.parent !== undefined && this.#store.isStale(plan.parent)) {
      return failed(studioError("STALE_REFERENCE", `Version ${plan.parent.version} of ${plan.parent.label ?? plan.parent.kind} has been superseded.`, "Reload the latest version and try again."));
    }
    const label = plan.source?.label ?? plan.parent?.label;
    const reference = this.#store.add({
      kind,
      mediaType: REFERENCE_MEDIA_TYPES[kind],
      bytes: copied.bytes,
      provenance: { origin: plan.server, tool: plan.tool.name, ...(plan.parent === undefined ? {} : { parent: plan.parent.id }) },
      ...(label === undefined ? {} : { label }),
      ...(plan.parent === undefined ? {} : { continues: plan.parent }),
    });
    return { ok: true, state: "succeeded", data: { ...data, [delivery.idKey]: reference.id }, references: [reference] };
  }

  async read(reference: StudioReference, options?: RequestOptions): Promise<ReadOutcome> {
    if (isAborted(options?.signal)) return { ok: false, error: CANCELED_ERROR };
    const issued = this.#store.find(reference);
    if (issued === undefined) return { ok: false, error: studioError("RESOURCE_NOT_FOUND", NOT_ISSUED) };
    const bytes = this.#store.content(issued);
    return {
      ok: true,
      reference: issued,
      mediaType: issued.mediaType,
      content: TEXT_KINDS.has(issued.kind) ? { encoding: "text", text: bytes.toString("utf8") } : { encoding: "base64", base64: bytes.toString("base64") },
    };
  }

  /** Names the file; the page offers it as a browser download. The host writes nothing. */
  async deliver(request: DeliveryRequest, options?: RequestOptions): Promise<DeliveryOutcome> {
    if (isAborted(options?.signal)) return { ok: false, error: CANCELED_ERROR };
    const issued = this.#store.find(request?.reference);
    if (issued === undefined) return { ok: false, error: studioError("RESOURCE_NOT_FOUND", NOT_ISSUED) };
    const requested = typeof request.name === "string" && request.name.length <= 255 ? request.name : undefined;
    return { ok: true, receipt: { referenceId: issued.id, name: deliveryName(issued, requested), mediaType: issued.mediaType } };
  }

  /** There is no picker in the host: the page picks files and uploads them (importUpload). */
  async importFiles(_request: ImportRequest, _options?: RequestOptions): Promise<ImportOutcome> {
    return { ok: false, error: studioError("FEATURE_UNAVAILABLE", PAGE_PICKS_FILES) };
  }

  async importUpload(file: UploadedFile, options?: RequestOptions): Promise<ImportOutcome> {
    if (isAborted(options?.signal)) return { ok: false, error: CANCELED_ERROR };
    if (file.bytes.length > this.#maxUploadBytes) {
      return { ok: false, error: studioError("FILE_TOO_LARGE", `The file is larger than ${sizeText(this.#maxUploadBytes)}.`) };
    }
    const refused = checkUpload(file.kind, file.bytes);
    if (refused !== undefined) return { ok: false, error: refused };
    const kind = file.kind as ReferenceKind;
    const label = uploadLabel(file.name);
    const reference = this.#store.add({
      kind,
      mediaType: REFERENCE_MEDIA_TYPES[kind],
      bytes: file.bytes,
      provenance: { origin: "host" },
      ...(label === undefined ? {} : { label }),
    });
    return { ok: true, references: [reference] };
  }

  async ask(_request: AssistantRequest, _options?: RequestOptions): Promise<AssistantOutcome> {
    return { ok: false, error: studioError("ASSISTANT_UNAVAILABLE", NO_ASSISTANT) };
  }

  /** Stops every server child. */
  stop(): Promise<void> {
    return this.#pool.stop();
  }
}

/** "16 MiB" or "1 KiB": the bound as the page shows it. */
export function sizeText(bytes: number): string {
  return bytes >= 1024 * 1024 ? `${Math.floor(bytes / (1024 * 1024))} MiB` : `${Math.floor(bytes / 1024)} KiB`;
}

export interface CreateStudioHostOptions {
  config: HostConfig;
  /** The run's output folder; each server writes under its own subfolder. */
  outputRoot: string;
  /** The host's own reference store, inside the run folder. */
  store: ReferenceStore;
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
    store: options.store,
    limiter: new CallLimiter(options.callLimits),
    ...(options.clock === undefined ? {} : { clock: options.clock }),
  });
}
