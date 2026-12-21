// The local Studio host's core: implements the page's StudioHost port over the server pool and
// the reference store (ui/docs/rehearsal-studio-host-design.md). Phase 3 carries discovery,
// invoke for the allow-listed tools (with refs and parent), read and deliver of references, and
// the page's upload of scores. Phase 4 adds Practice (synth-mcp's audio, copied like a PDF) and the
// Coach, whose pitch-mcp sessions belong to one live socket each (openLiveScope, coachSessions.ts).
// The assistant settles as not configured. With a library (library.ts), the scores the page
// uploads, accepts from an edit or from a recognition are also kept between runs, under the same
// reference ids; listLibrary and deleteFromLibrary carry the page's Library list.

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
import type { LibraryDeleteOutcome, LibraryDeleteRequest, LibraryListing, LibraryUnavailableReason, StudioLibrary } from "@sheet-music-mcp/ui-kit/studio/StudioLibrary";
import { SERVER_IDS, type ServerId } from "@sheet-music-mcp/ui-kit/studio/serverInventory";
import { isAllowedTool } from "./allowlist.ts";
import { copyArtifact, DEFAULT_MAX_ARTIFACT_BYTES } from "./artifactCopy.ts";
import { CallLimiter, CallRefused, type CallLimits } from "./callLimiter.ts";
import { StopRetries, type StopOutcome, type StopTimers } from "./coachStopRetry.ts";
import { checkCoachCall, CoachScope, CoachSessionCap, LISTING_TOOL, needsScope, OPENING_TOOL, type Admission } from "./coachSessions.ts";
import { MAX_ARGS_BYTES, planCall, type CallPlan } from "./callPlan.ts";
import { stdioConnector, type Connector, type ServerConnection, type StdioConnectorOptions, type ToolCallResult } from "./connection.ts";
import { launchSpec, type HostConfig } from "./launchConfig.ts";
import { keepAll } from "./keepScores.ts";
import type { ScoreLibrary } from "./library.ts";
import { ServerPool } from "./pool.ts";
import { publicMessage } from "./publicMessage.ts";
import { ReferenceStore } from "./referenceStore.ts";
import { sizeText } from "./sizeText.ts";
import { resultData, resultError, textData } from "./toolResults.ts";
import {
  endedStatus,
  namesJob,
  needsRecognitionScope,
  pageStatus,
  RECOGNITION_LIMITS,
  RecognitionCap,
  RecognitionScope,
  STARTING_TOOL,
  TERMINAL_STATES,
  type RecognitionJob,
} from "./recognitionJobs.ts";
import { droppedResults, idResult, keepsInLibrary, keepsScoreText, scoreFields, scoreInText } from "./toolRules.ts";
import { checkScoreText, DEFAULT_MAX_UPLOAD_BYTES, prepareUpload, sourceMediaType, uploadLabel, type StudioUploads, type UploadedFile } from "./uploads.ts";

export { DEFAULT_MAX_UPLOAD_BYTES, MAX_ARGS_BYTES, type StudioUploads, type UploadedFile };

const NO_ASSISTANT = "No assistant is configured for this Studio.";
const PAGE_PICKS_FILES = "The Studio page picks files itself and uploads them to the host.";
const NOT_ISSUED = "This reference was not issued by this Studio host. Import the file again.";
const READINESS: ReadonlySet<string> = new Set(["ready", "degraded", "not_ready"]);
const TEXT_KINDS: ReadonlySet<ReferenceKind> = new Set(["score", "svg", "comparison"]);
/** The reference kind of an artifact's media type. */
const ARTIFACT_KINDS: Readonly<Record<string, ReferenceKind>> = { "application/pdf": "pdf", "audio/wav": "audio" };

const NOT_A_SCORE = studioError("PROCESSING_FAILED", "The server's answer did not carry a MusicXML score the Studio host could keep.");

function failed(error: StudioError): InvokeOutcome {
  return { ok: false, state: "failed", error };
}

const CANCELED_ERROR = studioError("CANCELED", "The request was canceled.");
const CANCELED: InvokeOutcome = { ok: false, state: "canceled", error: CANCELED_ERROR };

function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

const COACH_SERVER: ServerId = "pitch-mcp";
const RECOGNITION_SERVER: ServerId = "omr-mcp";
const RECOGNITION_LIVE_ONLY = "Recognition runs on the Studio page's live connection only.";
const JOB_NOT_FOUND = studioError(
  "RESOURCE_NOT_FOUND",
  "This recognition is not known on this page's connection; it ends when the page is closed or reloaded.",
  "Recognize the pages again.",
);
const JOB_DISCARDED = studioError("CANCELED", "This recognition was canceled; its result is discarded.");
const NOT_CANCELED_YET = studioError("SERVER_UNAVAILABLE", "The recognition could not be canceled yet.", "Try again in a moment.");
const NOT_A_PREVIEW = studioError("PROCESSING_FAILED", "The page preview could not be read as an image.");
/** Health rows of omr-mcp that name an optional feature, and the feature each one turns on. */
const OMR_FEATURE_ROWS: ReadonlyArray<{ row: string; feature: string }> = [
  { row: "Audiveris (optional)", feature: "engine:audiveris" },
  { row: "PDF pages (optional)", feature: "pdf" },
];
const LIVE_ONLY = "The Coach runs on the Studio page's live connection only.";
const PREVIOUS_NOT_STOPPED = studioError(
  "SERVER_UNAVAILABLE",
  "The previous Coach session could not be stopped yet.",
  "Try again in a moment, or reload the page.",
);

/** One live socket's view of the host: its calls, and the Coach session it holds. */
export interface LiveScope {
  invoke(call: ToolCall, options?: InvokeOptions): Promise<InvokeOutcome>;
  /** Ends the scope and stops its Coach session, if one is open. */
  close(): Promise<void>;
}

/** A host that gives each live socket its own scope (the local Studio host does). */
export interface LiveScopes {
  openLiveScope(): LiveScope;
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
  /** Recognition bounds: how long one job may run, and how many run at once host-wide. */
  recognition?: { maxJobMs?: number; maxLive?: number };
  /** Scores kept between runs; none are kept without one. The host closes it when it stops. */
  library?: ScoreLibrary;
  /** Why this run has no library although the launch named one; the page says so. */
  libraryUnavailable?: LibraryUnavailableReason;
  /** How a stop that failed after a socket closed is retried (coachStopRetry.ts); tests inject timers. */
  coachStopRetry?: { timers?: StopTimers; delaysMs?: readonly number[]; log?: (line: string) => void };
}

const STORAGE_FULL = studioError(
  "FILE_TOO_LARGE",
  "The Studio host's storage for this run is full.",
  "Stop the Studio host and start it again; scores and exports of this run are removed when it stops.",
);

const NOT_IN_LIBRARY = studioError("RESOURCE_NOT_FOUND", "This score is not in the Studio library.");
const NOT_KEPT = studioError("UNKNOWN_ERROR", "The score could not be saved in the Studio library.", "Try again; if it keeps failing, restart the Studio.");
const NOT_DELETED = studioError("UNKNOWN_ERROR", "The score could not be deleted from the Studio library.", "Try again; if it keeps failing, restart the Studio.");

function libraryFull(library: ScoreLibrary): StudioError {
  return studioError(
    "FILE_TOO_LARGE",
    `The Studio library is full (${sizeText(library.capBytes)}), so this score cannot be kept.`,
    "Delete scores you no longer need from the Library list, then try again.",
  );
}

export class LocalStudioHost implements StudioHost, StudioUploads, StudioLibrary, LiveScopes {
  readonly #pool: ServerPool;
  readonly #store: ReferenceStore;
  readonly #clock: () => Date;
  readonly #limiter: CallLimiter;
  readonly #maxArtifactBytes: number;
  readonly #maxUploadBytes: number;
  /** References already issued for a server result (scores, previews), so asking again stores nothing twice. */
  readonly #issuedProducts = new Map<string, StudioReference[]>();
  /** Live Coach sessions across every socket (MAX_LIVE_COACH_SESSIONS). */
  readonly #coachCap = new CoachSessionCap();
  /** Running recognitions across every socket (MAX_LIVE_RECOGNITIONS). */
  readonly #recognitionCap: RecognitionCap;
  readonly #maxJobMs: number;
  readonly #library: ScoreLibrary | undefined;
  readonly #libraryUnavailable: LibraryUnavailableReason | undefined;
  /** Retries of the stops that failed after a socket closed. */
  readonly #stopRetries: StopRetries;
  /** The pitch-mcp process each open session lives in, and whether that process has exited. */
  readonly #homes = new Map<string, { connection: ServerConnection; exited: boolean }>();
  /** The scope that owes each session's stop, so a retry can free its place. */
  readonly #owners = new Map<string, CoachScope>();

  constructor(options: LocalStudioHostOptions) {
    this.#pool = options.pool;
    this.#store = options.store;
    this.#clock = options.clock ?? (() => new Date());
    this.#limiter = options.limiter ?? new CallLimiter();
    this.#maxArtifactBytes = options.maxArtifactBytes ?? DEFAULT_MAX_ARTIFACT_BYTES;
    this.#maxUploadBytes = options.maxUploadBytes ?? DEFAULT_MAX_UPLOAD_BYTES;
    this.#recognitionCap = new RecognitionCap(options.recognition?.maxLive);
    this.#maxJobMs = options.recognition?.maxJobMs ?? RECOGNITION_LIMITS.maxJobMs;
    this.#library = options.library;
    this.#libraryUnavailable = options.library === undefined ? options.libraryUnavailable : undefined;
    const retry = options.coachStopRetry;
    this.#stopRetries = new StopRetries({
      ...(retry?.timers === undefined ? {} : { timers: retry.timers }),
      ...(retry?.delaysMs === undefined ? {} : { delaysMs: retry.delaysMs }),
      onSettled: (session) => this.#settleStop(session),
      onExhausted: () => (retry?.log ?? console.warn)("A Coach session could not be stopped; pitch-mcp ends it when it has been idle for a while."),
    });
    const library = options.library;
    if (library !== undefined) {
      // Kept scores keep their ids: references the page held in an earlier run work again.
      for (const record of library.records()) {
        this.#store.adopt(record.reference, record.size, () => library.read(record.reference.id));
      }
    }
  }

  /** Undefined when the library (if any) has room for these scores; otherwise why not. */
  #libraryRefuses(sizes: readonly number[]): StudioError | undefined {
    const library = this.#library;
    if (library === undefined) return undefined;
    const total = sizes.reduce((sum, size) => sum + size, 0);
    return sizes.every((size) => size <= library.maxItemBytes) && library.hasRoomFor(total) ? undefined : libraryFull(library);
  }

  /**
   * Keeps new score references in the library. When one cannot be kept, every one of them is
   * forgotten again and the reason returned, so a score is either kept or refused.
   */
  #keep(references: readonly StudioReference[], contents: readonly Uint8Array[]): StudioError | undefined {
    const library = this.#library;
    if (library === undefined) return undefined;
    const outcome = keepAll(library, references, contents, this.#clock(), (id) => this.#store.forget(id));
    if (outcome === "kept") return undefined;
    return outcome === "full" ? libraryFull(library) : NOT_KEPT;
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
    const health = await this.#health(acquired.connection);
    if (server !== RECOGNITION_SERVER || health.checks === undefined) return { ...status, readiness: health.readiness };
    return { ...status, readiness: health.readiness, features: omrFeatures(health.checks) };
  }

  async #health(connection: ServerConnection): Promise<{ readiness: ServerReadiness; checks?: unknown[] }> {
    try {
      const result = await this.#call(connection, "health_check", {});
      const data = resultData(result);
      if (resultError(result, data) !== undefined) return { readiness: "unavailable" };
      if (typeof data?.status !== "string" || !READINESS.has(data.status)) return { readiness: "unavailable" };
      return { readiness: data.status as ServerReadiness, ...(Array.isArray(data.checks) ? { checks: data.checks } : {}) };
    } catch {
      return { readiness: "unavailable" };
    }
  }

  invoke(call: ToolCall, options?: InvokeOptions): Promise<InvokeOutcome> {
    return this.#invoke(call, options, undefined);
  }

  /** A live socket's scope: its calls may use the one Coach session and the recognitions it opens. */
  openLiveScope(): LiveScope {
    const coach = new CoachScope({ cap: this.#coachCap });
    const recognition: RecognitionScope = new RecognitionScope({
      cap: this.#recognitionCap,
      maxJobMs: this.#maxJobMs,
      onTimeout: (job) => void this.#cancelJob(job.serverId, recognition, job.id),
    });
    const scopes = { coach, recognition };
    return {
      invoke: (call, options) => this.#invoke(call, options, scopes),
      close: async () => {
        await Promise.all([
          ...coach.close().map((session) => this.#stopAfterClose(session, coach)),
          ...recognition.close().map((job) => this.#cancelJob(job.serverId)),
        ]);
      },
    };
  }

  /**
   * Cancels a recognition on omr-mcp and tells the scope once omr-mcp confirmed it (any answer
   * that is not an error, or an unknown job: it is gone). True when confirmed.
   */
  async #cancelJob(serverId: string, scope?: RecognitionScope, jobId?: string): Promise<boolean> {
    const acquired = await this.#pool.acquire(RECOGNITION_SERVER);
    if (acquired.availability !== "reachable") return false;
    try {
      const result = await this.#call(acquired.connection, "cancel_recognition", { job_id: serverId });
      const error = resultError(result, resultData(result));
      if (error !== undefined && error.code !== "INVALID_PARAMETER" && error.code !== "RESOURCE_NOT_FOUND") return false;
    } catch {
      return false;
    }
    if (scope !== undefined && jobId !== undefined) scope.confirmed(jobId);
    return true;
  }

  /**
   * Stops a pitch-mcp session and tells the scope once the server confirmed it (a stop answered,
   * or SESSION_NOT_FOUND: the session is gone). True when confirmed. A stop that fails leaves the
   * session owed; #stopAfterClose retries it when its socket has closed.
   */
  async #stopSession(sessionId: string, scope?: CoachScope): Promise<boolean> {
    const outcome = await this.#stopOnce(sessionId);
    if (outcome === "failed") return false;
    this.#homes.delete(sessionId);
    scope?.stopped(sessionId);
    return true;
  }

  /** One stop call. "gone" when the process the session lived in has exited: nothing is left to stop. */
  async #stopOnce(sessionId: string): Promise<StopOutcome> {
    const home = this.#homes.get(sessionId);
    const acquired = await this.#pool.acquire(COACH_SERVER);
    if (acquired.availability !== "reachable") return home?.exited === true ? "gone" : "failed";
    if (home !== undefined && (home.exited || acquired.connection !== home.connection)) return "gone";
    try {
      const result = await this.#call(acquired.connection, "stop_monitoring", { session_id: sessionId });
      const error = resultError(result, resultData(result));
      if (error !== undefined && error.code !== "SESSION_NOT_FOUND") return "failed";
    } catch {
      return "failed";
    }
    return "confirmed";
  }

  /**
   * The stop of a session whose socket closed: tried now, and while it keeps failing retried with
   * backoff (coachStopRetry.ts). The scope keeps the host-wide place until the stop is confirmed,
   * the process is gone or the retries ran out.
   */
  async #stopAfterClose(sessionId: string, scope: CoachScope): Promise<void> {
    this.#owners.set(sessionId, scope);
    const outcome = await this.#stopOnce(sessionId);
    if (outcome !== "failed") return this.#settleStop(sessionId);
    this.#stopRetries.schedule(sessionId, () => this.#stopOnce(sessionId));
  }

  /** Forgets a session whose stop is over, whatever the outcome, and frees its place. */
  #settleStop(sessionId: string): void {
    this.#homes.delete(sessionId);
    const scope = this.#owners.get(sessionId);
    this.#owners.delete(sessionId);
    scope?.stopped(sessionId);
  }

  /** Remembers which pitch-mcp process holds a session, to tell later whether it is still there. */
  #rememberHome(sessionId: string, connection: ServerConnection): void {
    const home = { connection, exited: false };
    this.#homes.set(sessionId, home);
    void connection.closed.then(() => {
      home.exited = true;
    });
  }

  async #invoke(
    call: ToolCall,
    options: InvokeOptions | undefined,
    scopes: { coach: CoachScope; recognition: RecognitionScope } | undefined,
  ): Promise<InvokeOutcome> {
    const signal = options?.signal;
    if (isAborted(signal)) return CANCELED;
    const plan = planCall(call, this.#store);
    if (!plan.ok) return failed(plan.error);

    const tool = plan.tool.name;
    if (plan.server === RECOGNITION_SERVER && needsRecognitionScope(tool)) {
      if (scopes === undefined) return failed(studioError("FEATURE_UNAVAILABLE", RECOGNITION_LIVE_ONLY));
      try {
        return await this.#recognition(plan, scopes.recognition, signal);
      } catch (error) {
        if (isAborted(signal) || (error instanceof CallRefused && error.reason === "aborted")) return CANCELED;
        return failed(studioError("SERVER_UNAVAILABLE", publicMessage(error instanceof Error ? error.message : `${plan.server} did not answer.`)));
      }
    }
    const scope = scopes?.coach;
    const coach = plan.server === COACH_SERVER;
    let admission: Admission | undefined;
    if (coach) {
      const refused = checkCoachCall(tool, plan.args);
      if (refused !== undefined) return failed(refused);
      if (needsScope(tool) && scope === undefined) return failed(studioError("FEATURE_UNAVAILABLE", LIVE_ONLY));
      admission = scope?.admit(tool, plan.args);
      if (admission !== undefined && !admission.ok) {
        return admission.error.code === "CANCELED" ? CANCELED : failed(admission.error);
      }
    }
    try {
      const acquired = await this.#pool.acquire(plan.server);
      if (acquired.availability !== "reachable") {
        return failed(studioError("SERVER_UNAVAILABLE", `${plan.server} is ${acquired.availability.replace("_", " ")}.`));
      }
      const owed = admission?.ok === true ? (admission.owed ?? []) : [];
      if (owed.length > 0) {
        await Promise.all(owed.map((session) => this.#stopSession(session, scope)));
        if (scope?.owes() === true) return failed(PREVIOUS_NOT_STOPPED);
      }
      // A session opens on the server whether or not the page still waits, so the call that
      // opens one runs to its end; a session nobody waits for is stopped below.
      const opening = coach && tool === OPENING_TOOL;
      const result = await this.#call(acquired.connection, tool, plan.args, opening ? undefined : signal);
      // A summary in the structured content, the score in the text block: the host reads both.
      const data = scoreInText(plan.server, tool) ? { ...textData(result), ...resultData(result) } : resultData(result);
      const error = resultError(result, data);
      if (error !== undefined) return failed(error);
      // Only a stop the server confirmed is forgotten; otherwise closing the socket stops it.
      if (coach && tool === "stop_monitoring") {
        this.#homes.delete(plan.args.session_id as string);
        scope?.stopped(plan.args.session_id as string);
      }
      if (opening && scope !== undefined && typeof data?.session_id === "string") {
        // A session nobody waits for is stopped; until the stop is confirmed the scope keeps it,
        // so closing the socket stops it. After the close, the host stops it here only.
        this.#rememberHome(data.session_id, acquired.connection);
        if (!scope.opened(data.session_id)) {
          await this.#stopAfterClose(data.session_id, scope);
          return CANCELED;
        }
        if (isAborted(signal)) {
          await this.#stopSession(data.session_id, scope);
          return CANCELED;
        }
      }
      const shown = coach && tool === LISTING_TOOL && scope !== undefined ? scope.ownListing(data ?? {}) : (data ?? {});
      const settled = await this.#products(plan, acquired.connection, shown, signal);
      return isAborted(signal) ? CANCELED : settled;
    } catch (error) {
      if (isAborted(signal) || (error instanceof CallRefused && error.reason === "aborted")) return CANCELED;
      return failed(
        studioError("SERVER_UNAVAILABLE", publicMessage(error instanceof Error ? error.message : `${plan.server} did not answer.`)),
      );
    } finally {
      if (admission?.ok === true) admission.release();
    }
  }

  /** omr-mcp's job tools, for the jobs of one live socket (recognitionJobs.ts). */
  async #recognition(plan: CallPlan, scope: RecognitionScope, signal: AbortSignal | undefined): Promise<InvokeOutcome> {
    const tool = plan.tool.name;
    if (tool === STARTING_TOOL) return this.#startRecognition(plan, scope, signal);
    const job = namesJob(tool) ? scope.job(plan.args.job_id) : undefined;
    if (job === undefined) return failed(JOB_NOT_FOUND);
    const acquired = await this.#pool.acquire(RECOGNITION_SERVER);
    if (acquired.availability !== "reachable") {
      return failed(studioError("SERVER_UNAVAILABLE", `${RECOGNITION_SERVER} is ${acquired.availability.replace("_", " ")}.`));
    }
    if (tool === "cancel_recognition") {
      const canceled = scope.cancel(job.id) ?? job;
      if (canceled.state === "ended") {
        if (scope.owes(job.id) && !(await this.#cancelJob(job.serverId, scope, job.id))) return failed(NOT_CANCELED_YET);
        return { ok: true, state: "succeeded", data: endedStatus(canceled), references: [] };
      }
    } else if (job.state === "ended") {
      return tool === "get_recognition_job" ? { ok: true, state: "succeeded", data: endedStatus(job), references: [] } : failed(JOB_DISCARDED);
    }
    const args = { ...plan.args, job_id: job.serverId };
    if (tool === "get_source_preview") return this.#preview(plan, scope, job, acquired.connection, args, signal);

    const result = await this.#call(acquired.connection, tool, args, signal);
    // A job the host ended while the call ran: whatever omr-mcp answered is discarded.
    const now = scope.job(job.id);
    if (now === undefined || now.state === "ended") {
      return tool === "get_recognition_job" && now !== undefined ? { ok: true, state: "succeeded", data: endedStatus(now), references: [] } : failed(JOB_DISCARDED);
    }
    const data = resultData(result);
    const error = resultError(result, data);
    if (error !== undefined) return failed(error);
    if (tool === "get_recognized_score") {
      const source = job.sources[0];
      const product = { ...plan, args, artifacts: [], ...(source === undefined ? {} : { source }) };
      const settled = this.#scoreProducts(product, data ?? {}, ["musicxml"], `${RECOGNITION_SERVER}/score/${job.id}`, signal);
      return settled.ok ? { ...settled, data: { job_id: job.id } } : settled;
    }
    const status = pageStatus(job, data ?? {});
    if (typeof data?.state === "string" && TERMINAL_STATES.has(data.state)) scope.finished(job.id);
    return { ok: true, state: "succeeded", data: status, references: [] };
  }

  /**
   * start_recognition runs to its end even when the page stops waiting, because omr-mcp starts
   * the job either way; a job nobody waits for is canceled at once.
   */
  async #startRecognition(plan: CallPlan, scope: RecognitionScope, signal: AbortSignal | undefined): Promise<InvokeOutcome> {
    const admission = scope.reserve();
    if (!admission.ok) return admission.error.code === "CANCELED" ? CANCELED : failed(admission.error);
    let serverId: string | undefined;
    let state: unknown;
    try {
      const acquired = await this.#pool.acquire(RECOGNITION_SERVER);
      if (acquired.availability !== "reachable") {
        return failed(studioError("SERVER_UNAVAILABLE", `${RECOGNITION_SERVER} is ${acquired.availability.replace("_", " ")}.`));
      }
      const result = await this.#call(acquired.connection, STARTING_TOOL, plan.args);
      const data = resultData(result);
      const error = resultError(result, data);
      if (error !== undefined) return failed(error);
      if (typeof data?.job_id !== "string") return failed(studioError("PROCESSING_FAILED", "omr-mcp did not start a recognition job."));
      serverId = data.job_id;
      state = data.state;
    } finally {
      if (serverId === undefined) admission.release();
    }
    const job = scope.started(serverId, plan.inputs);
    if (job === undefined) {
      await this.#cancelJob(serverId);
      return CANCELED;
    }
    if (isAborted(signal)) {
      scope.cancel(job.id);
      await this.#cancelJob(serverId, scope, job.id);
      return CANCELED;
    }
    return { ok: true, state: "succeeded", data: { job_id: job.id, state: state === "running" ? "running" : "queued" }, references: [] };
  }

  /** A page preview of a recognition: the host reads it whole and hands the page an image reference. */
  async #preview(
    plan: CallPlan,
    scope: RecognitionScope,
    job: RecognitionJob,
    connection: ServerConnection,
    args: Record<string, unknown>,
    signal: AbortSignal | undefined,
  ): Promise<InvokeOutcome> {
    const page = typeof args.page === "number" ? args.page : 1;
    const data = { job_id: job.id, page };
    const cacheKey = `${RECOGNITION_SERVER}/preview/${job.id}/${page}`;
    const cached = this.#issuedProducts.get(cacheKey);
    if (cached !== undefined) return { ok: true, state: "succeeded", data, references: [...cached] };
    const copied = await copyArtifact({
      readChunk: (chunk) => this.#call(connection, plan.tool.name, { job_id: job.serverId, page, offset: chunk.offset, length: chunk.length }, signal),
      idKey: "job_id",
      artifactId: job.serverId,
      maxBytes: RECOGNITION_LIMITS.maxPreviewBytes,
    });
    if (isAborted(signal)) return CANCELED;
    const now = scope.job(job.id);
    if (now === undefined || now.state === "ended") return failed(JOB_DISCARDED);
    if (!copied.ok) return failed(copied.error);
    const mediaType = sourceMediaType(copied.bytes);
    if (mediaType !== "image/jpeg" && mediaType !== "image/png") return failed(NOT_A_PREVIEW);
    if (!this.#store.hasRoomFor(copied.bytes.length)) return failed(STORAGE_FULL);
    const reference = this.#store.add({
      kind: "source-image",
      mediaType,
      bytes: copied.bytes,
      provenance: { origin: RECOGNITION_SERVER, tool: plan.tool.name },
      ...(job.sources[0]?.label === undefined ? {} : { label: job.sources[0].label }),
    });
    this.#issuedProducts.set(cacheKey, [reference]);
    return { ok: true, state: "succeeded", data, references: [reference] };
  }

  /**
   * The outcome of a call that succeeded. An artifact the tool produced is copied into the store
   * and its server id replaced by the new reference's id; other results pass as they are.
   */
  async #products(plan: CallPlan, connection: ServerConnection, answered: Record<string, unknown>, signal?: AbortSignal): Promise<InvokeOutcome> {
    const data = { ...answered };
    for (const key of droppedResults(plan.server, plan.tool.name)) delete data[key];
    const fields = scoreFields(plan.server, plan.tool.name);
    if (fields.length > 0) {
      const cacheKey = plan.artifacts[0] === undefined ? undefined : `${plan.server}/${plan.tool.name}/${plan.artifacts[0].referenceId}`;
      return this.#scoreProducts(plan, data, fields, cacheKey, signal);
    }
    const idProduct = idResult(plan.server, plan.tool.name);
    if (idProduct !== undefined) return this.#idProduct(plan, data, idProduct.idKey, idProduct.kind, signal);
    const delivery = plan.tool.delivery;
    if (delivery.kind !== "artifact" || !Object.hasOwn(data, delivery.idKey)) {
      // A result that names the artifact it was asked about gets the page's id back.
      const named = { ...data };
      for (const { input, referenceId, serverId } of plan.artifacts) if (named[input] === serverId) named[input] = referenceId;
      return { ok: true, state: "succeeded", data: named, references: [] };
    }
    const artifactId = data[delivery.idKey];
    const kind = ARTIFACT_KINDS[delivery.mediaType];
    if (typeof artifactId !== "string" || kind === undefined || !isAllowedTool(plan.server, delivery.chunkTool)) {
      return failed(studioError("PROCESSING_FAILED", "The server's result could not be read."));
    }
    if (typeof data.byte_length === "number" && !this.#store.hasRoomFor(data.byte_length)) return failed(STORAGE_FULL);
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
    if (!this.#store.hasRoomFor(copied.bytes.length)) return failed(STORAGE_FULL);
    const label = plan.source?.label ?? plan.parent?.label;
    const reference = this.#store.add({
      kind,
      mediaType: REFERENCE_MEDIA_TYPES[kind],
      bytes: copied.bytes,
      provenance: { origin: plan.server, tool: plan.tool.name, ...(plan.parent === undefined ? {} : { parent: plan.parent.id }) },
      artifact: { server: plan.server, id: artifactId },
      ...(label === undefined ? {} : { label }),
      ...(plan.parent === undefined ? {} : { continues: plan.parent }),
    });
    return { ok: true, state: "succeeded", data: { ...data, [delivery.idKey]: reference.id }, references: [reference] };
  }

  #staleParent(plan: CallPlan): InvokeOutcome | undefined {
    if (plan.parent === undefined || !this.#store.isStale(plan.parent)) return undefined;
    return failed(studioError("STALE_REFERENCE", `Version ${plan.parent.version} of ${plan.parent.label ?? plan.parent.kind} has been superseded.`, "Reload the latest version and try again."));
  }

  /**
   * Scores a server answered as text (an accepted edit, a recognized score, annotated comparison
   * scores) become score references. Each must be MusicXML within the upload bound; a result that
   * names a file instead is refused. A product of a call with a parent continues its lineage.
   * With a cache key, asking again for the same result answers the references issued before.
   * Used by #products and by the recognition jobs.
   */
  #scoreProducts(plan: CallPlan, data: Record<string, unknown>, fields: readonly string[], cacheKey: string | undefined, signal?: AbortSignal): InvokeOutcome {
    if (isAborted(signal)) return CANCELED;
    const shown = { ...data };
    for (const { input, referenceId, serverId } of plan.artifacts) if (shown[input] === serverId) shown[input] = referenceId;
    if (!keepsScoreText(plan.server, plan.tool.name)) for (const field of fields) delete shown[field];
    const cached = cacheKey === undefined ? undefined : this.#issuedProducts.get(cacheKey);
    if (cached !== undefined) return { ok: true, state: "succeeded", data: shown, references: [...cached] };
    if (Object.keys(data).some((key) => key.endsWith("_path"))) return failed(NOT_A_SCORE);
    const texts: Buffer[] = [];
    for (const field of fields) {
      const text = data[field];
      if (typeof text !== "string") return failed(NOT_A_SCORE);
      const bytes = Buffer.from(text, "utf8");
      if (bytes.length > this.#maxUploadBytes || checkScoreText(bytes) !== undefined) return failed(NOT_A_SCORE);
      texts.push(bytes);
    }
    const stale = this.#staleParent(plan);
    if (stale !== undefined) return stale;
    if (!this.#store.hasRoomFor(texts.reduce((sum, bytes) => sum + bytes.length, 0))) return failed(STORAGE_FULL);
    const kept = keepsInLibrary(plan.server, plan.tool.name);
    const full = kept ? this.#libraryRefuses(texts.map((bytes) => bytes.length)) : undefined;
    if (full !== undefined) return failed(full);
    const derivedFrom = plan.parent?.id ?? plan.artifacts[0]?.referenceId;
    const label = fields.length === 1 ? (plan.parent?.label ?? plan.source?.label) : undefined;
    const references = texts.map((bytes) =>
      this.#store.add({
        kind: "score",
        mediaType: REFERENCE_MEDIA_TYPES.score,
        bytes,
        provenance: { origin: plan.server, tool: plan.tool.name, ...(derivedFrom === undefined ? {} : { parent: derivedFrom }) },
        ...(label === undefined ? {} : { label }),
        ...(plan.parent === undefined ? {} : { continues: plan.parent }),
      }),
    );
    const notKept = kept ? this.#keep(references, texts) : undefined;
    if (notKept !== undefined) return failed(notKept);
    if (cacheKey !== undefined) this.#issuedProducts.set(cacheKey, references);
    return { ok: true, state: "succeeded", data: shown, references };
  }

  /** A server id that names a stored result (comparer-mcp's diff_id) becomes a reference holding the result. */
  #idProduct(plan: CallPlan, data: Record<string, unknown>, idKey: string, kind: ReferenceKind, signal?: AbortSignal): InvokeOutcome {
    if (isAborted(signal)) return CANCELED;
    const stale = this.#staleParent(plan);
    if (stale !== undefined) return stale;
    // comparer-mcp names no diff_id when its Diff Viewer page is not packaged (a source checkout
    // without copy-assets): the comparison is then data only, with no annotated scores to fetch.
    if (!Object.hasOwn(data, idKey)) return { ok: true, state: "succeeded", data, references: [] };
    const serverId = data[idKey];
    if (typeof serverId !== "string") return failed(studioError("PROCESSING_FAILED", "The server's result could not be read."));
    const { [idKey]: _dropped, ...kept } = data;
    const bytes = Buffer.from(JSON.stringify(kept), "utf8");
    if (!this.#store.hasRoomFor(bytes.length)) return failed(STORAGE_FULL);
    const reference = this.#store.add({
      kind,
      mediaType: REFERENCE_MEDIA_TYPES[kind],
      bytes,
      provenance: { origin: plan.server, tool: plan.tool.name, ...(plan.parent === undefined ? {} : { parent: plan.parent.id }) },
      artifact: { server: plan.server, id: serverId },
    });
    return { ok: true, state: "succeeded", data: { ...kept, [idKey]: reference.id }, references: [reference] };
  }

  async read(reference: StudioReference, options?: RequestOptions): Promise<ReadOutcome> {
    if (isAborted(options?.signal)) return { ok: false, error: CANCELED_ERROR };
    const issued = this.#store.find(reference);
    if (issued === undefined) return { ok: false, error: studioError("RESOURCE_NOT_FOUND", NOT_ISSUED) };
    let bytes: Buffer;
    try {
      bytes = this.#store.content(issued);
    } catch {
      // A kept score whose file is gone or changed since the host started.
      return { ok: false, error: studioError("RESOURCE_NOT_FOUND", NOT_ISSUED) };
    }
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
    // A compressed MusicXML score is unpacked here; only the score inside it is kept.
    const prepared = prepareUpload(file.kind, file.bytes, this.#maxUploadBytes);
    if (!prepared.ok) return { ok: false, error: prepared.error };
    const bytes = prepared.bytes;
    if (!this.#store.hasRoomFor(bytes.length)) return { ok: false, error: STORAGE_FULL };
    const kept = file.kind === "score";
    const full = kept ? this.#libraryRefuses([bytes.length]) : undefined;
    if (full !== undefined) return { ok: false, error: full };
    const kind = file.kind as ReferenceKind;
    const label = uploadLabel(file.name);
    const reference = this.#store.add({
      kind,
      mediaType: kind === "source-image" ? (sourceMediaType(bytes) ?? REFERENCE_MEDIA_TYPES[kind]) : REFERENCE_MEDIA_TYPES[kind],
      bytes,
      provenance: { origin: "host" },
      ...(label === undefined ? {} : { label }),
    });
    const notKept = kept ? this.#keep([reference], [bytes]) : undefined;
    if (notKept !== undefined) return { ok: false, error: notKept };
    return { ok: true, references: [reference] };
  }

  /**
   * The kept scores, newest first; `available: false` when this run keeps nothing, with the reason
   * when the launch named a library this run could not use. Never a path, pid or lock detail.
   */
  async listLibrary(options?: RequestOptions): Promise<LibraryListing> {
    if (isAborted(options?.signal)) return { ok: false, error: CANCELED_ERROR };
    const library = this.#library;
    if (library === undefined) {
      const reason = this.#libraryUnavailable;
      return reason === undefined ? { ok: true, available: false } : { ok: true, available: false, reason };
    }
    const items = library
      .records()
      .filter((record) => this.#store.find(record.reference) !== undefined)
      .map((record) => ({ reference: { ...record.reference, provenance: { ...record.reference.provenance } }, createdAt: record.created, sizeBytes: record.size }))
      .reverse();
    const usedBytes = library.usedBytes();
    return { ok: true, available: true, items, usedBytes, capBytes: library.capBytes, full: library.capBytes - usedBytes < library.maxItemBytes };
  }

  /** Deletes a kept score, or its whole lineage; the deleted references are not found any more. */
  async deleteFromLibrary(request: LibraryDeleteRequest, options?: RequestOptions): Promise<LibraryDeleteOutcome> {
    if (isAborted(options?.signal)) return { ok: false, error: CANCELED_ERROR };
    const library = this.#library;
    const issued = this.#store.find(typeof request === "object" && request !== null ? request.reference : undefined);
    if (library === undefined || issued === undefined || !library.has(issued.id)) return { ok: false, error: NOT_IN_LIBRARY };
    let removed: string[];
    try {
      removed = library.remove(issued.id, request.wholeLineage === true);
    } catch {
      return { ok: false, error: NOT_DELETED };
    }
    for (const id of removed) this.#store.forget(id);
    // A recognized score asked for again must not answer a deleted reference.
    for (const [key, references] of this.#issuedProducts) {
      if (references.some((reference) => removed.includes(reference.id))) this.#issuedProducts.delete(key);
    }
    return { ok: true, removed };
  }

  async ask(_request: AssistantRequest, _options?: RequestOptions): Promise<AssistantOutcome> {
    return { ok: false, error: studioError("ASSISTANT_UNAVAILABLE", NO_ASSISTANT) };
  }

  /** Stops every server child and closes the library, which releases its folder's lock. */
  async stop(): Promise<void> {
    this.#stopRetries.cancel();
    try {
      await this.#pool.stop();
    } finally {
      this.#library?.close();
    }
  }
}

/** omr-mcp's optional features whose health rows are ok, in a fixed order. */
function omrFeatures(checks: readonly unknown[]): string[] {
  const ok = new Set<string>();
  for (const check of checks) {
    if (typeof check === "object" && check !== null && (check as { status?: unknown }).status === "ok") {
      const name = (check as { name?: unknown }).name;
      if (typeof name === "string") ok.add(name);
    }
  }
  return OMR_FEATURE_ROWS.filter(({ row }) => ok.has(row)).map(({ feature }) => feature);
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
  /** Scores kept between runs; none are kept without one. The host closes it when it stops. */
  library?: ScoreLibrary;
  /** Why this run has no library although the launch named one. */
  libraryUnavailable?: LibraryUnavailableReason;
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
    ...(options.library === undefined ? {} : { library: options.library }),
    ...(options.libraryUnavailable === undefined ? {} : { libraryUnavailable: options.libraryUnavailable }),
  });
}
