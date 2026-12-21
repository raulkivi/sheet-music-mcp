// The Studio page's side of the local Studio host (ui/packages/studio-host): StudioHost over the
// host's loopback HTTP API and its live WebSocket. The page reads the per-run session token once
// from the document the host served (takeSessionToken). The token travels in a request header on
// HTTP and as a WebSocket subprotocol, never in a URL. Every method settles with an outcome; a
// network failure, a refused session or a malformed answer is an outcome too, never a throw.
// importFiles opens the browser's file picker and uploads each file; deliver offers the
// reference's content as a browser download (StudioFiles, browserFiles.ts in the page).
// listLibrary and deleteFromLibrary carry the optional library port (StudioLibrary.ts): the scores
// the local host keeps between runs.

import { SERVER_ERROR_CODES, SERVER_IDS } from "./serverInventory.ts";
import { isStudioReference, type ReferenceKind, type StudioReference } from "./references.ts";
import { isLibraryListing, type LibraryDeleteOutcome, type LibraryDeleteRequest, type LibraryListing, type StudioLibrary } from "./StudioLibrary.ts";
import {
  HOST_ERROR_CODES,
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
  type ProgressEvent,
  type ReadOutcome,
  type ReferenceContent,
  type RequestOptions,
  type StudioError,
  type StudioErrorCode,
  type StudioHost,
  type ToolCall,
} from "./StudioHost.ts";

/** The wire contract shared with the host process. */
export const STUDIO_WIRE = {
  /** The meta element that carries the session token in the served page. */
  sessionMeta: "sheet-music-studio-session",
  /** The request header that carries the token on HTTP. */
  tokenHeader: "x-studio-token",
  /** The live WebSocket's subprotocol; the token follows as a second one, `token.<token>`. */
  protocol: "sheet-music-studio.v1",
  tokenProtocolPrefix: "token.",
  /** The upload's headers: the reference kind asked for, and the file's name (percent-encoded; a label only). */
  fileKindHeader: "x-studio-file-kind",
  fileNameHeader: "x-studio-file-name",
  paths: {
    discover: "/api/discover",
    read: "/api/read",
    deliver: "/api/deliver",
    /** The upload: one file per request, its bytes as application/octet-stream. */
    importFiles: "/api/import",
    ask: "/api/ask",
    /** The scores kept between runs: list, and delete one or a whole lineage. */
    library: "/api/library",
    libraryDelete: "/api/library/delete",
    live: "/api/live",
  },
} as const;

/** Messages the page sends on the live socket. */
export type LiveClientMessage = { type: "invoke"; id: string; call: ToolCall } | { type: "cancel"; id: string };
/** Messages the host sends on the live socket. */
export type LiveHostMessage =
  | { type: "progress"; id: string; event: ProgressEvent }
  | { type: "outcome"; id: string; outcome: InvokeOutcome };

/** The parts of a browser WebSocket the client uses. */
export interface LiveSocket {
  readonly readyState: number;
  onopen: ((event: never) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onclose: ((event: never) => void) | null;
  onerror: ((event: never) => void) | null;
  send(text: string): void;
  close(): void;
}

export type LiveSocketConstructor = new (url: string, protocols: string[]) => LiveSocket;

/** A file the browser's picker returned; a DOM File is one. */
export interface PickedFile {
  readonly name: string;
  /** The browser's media type for the file, when it knows one. */
  readonly type?: string;
  arrayBuffer(): Promise<ArrayBuffer>;
}

/** The browser's file picker and download, which only the page can open. */
export interface StudioFiles {
  /** Opens the picker for these kinds; resolves with the chosen files, none when dismissed. */
  pick(accept: readonly ReferenceKind[], multiple: boolean): Promise<readonly PickedFile[]>;
  /** Offers the bytes to the user as a downloaded file. */
  save(name: string, mediaType: string, bytes: Uint8Array): void | Promise<void>;
}

export interface HttpStudioHostOptions {
  /** The host's origin, the page's own: `http://127.0.0.1:<port>`. */
  origin: string;
  /** This run's session token, from takeSessionToken. */
  token: string;
  fetch?: typeof fetch;
  WebSocket?: LiveSocketConstructor;
  /** The picker and download; without them importFiles and deliver settle as unavailable. */
  files?: StudioFiles;
}

const OPEN = 1;
const UNREACHABLE = "The Studio host is not reachable. Check that it is still running.";
const SESSION_ENDED = "The Studio session has ended. Open the address the Studio host printed when it started.";
const MALFORMED = "The Studio host sent an answer the page could not read.";
const KNOWN_CODES: ReadonlySet<string> = new Set([...SERVER_ERROR_CODES, ...HOST_ERROR_CODES]);
const CANCELED_ERROR = studioError("CANCELED", "The request was canceled.");
const NO_FILES = "This page cannot open files or offer downloads.";
const DISMISSED = studioError("CANCELED", "The file picker was dismissed.");
const NOT_OFFERED = "The browser did not offer the download.";
const SCORE_NAME = /\.(musicxml|xml|mxl)$/i;
const PDF_NAME = /\.pdf$/i;

/** Read through a function, so a check after an await is not narrowed away. */
function isAborted(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isStudioError(value: unknown): value is StudioError {
  return isRecord(value) && typeof value.error === "string" && typeof value.code === "string" && KNOWN_CODES.has(value.code);
}

/** `{ok: true, ...}` or `{ok: false, error}`: the shape every outcome shares. */
function isOutcome(value: unknown): value is { ok: boolean } {
  if (!isRecord(value) || typeof value.ok !== "boolean") return false;
  return value.ok || isStudioError(value.error);
}

function isInvokeOutcome(value: unknown): value is InvokeOutcome {
  if (!isRecord(value)) return false;
  if (value.ok === true) {
    return (value.state === "succeeded" || value.state === "partial") && isRecord(value.data) && Array.isArray(value.references);
  }
  return value.ok === false && (value.state === "failed" || value.state === "canceled") && isStudioError(value.error);
}

function isSnapshot(value: unknown): value is CapabilitySnapshot {
  if (!isRecord(value) || !isRecord(value.servers) || typeof value.assistant !== "string" || typeof value.observedAt !== "string") {
    return false;
  }
  const servers = value.servers;
  return SERVER_IDS.every((server) => {
    const status = servers[server];
    return isRecord(status) && status.server === server && typeof status.availability === "string" && Array.isArray(status.tools);
  });
}

function unreachableSnapshot(): CapabilitySnapshot {
  return {
    servers: Object.fromEntries(
      SERVER_IDS.map((server) => [server, { server, availability: "unreachable", tools: [] }]),
    ) as unknown as CapabilitySnapshot["servers"],
    assistant: "unreachable",
    observedAt: new Date().toISOString(),
  };
}

/**
 * The reference kind a picked file is uploaded as: a score by its name, a PDF by its name or type
 * when PDFs are asked for, else the first other kind asked for. The host checks the content.
 */
function kindFor(file: PickedFile, accept: readonly ReferenceKind[]): ReferenceKind {
  const name = file.name;
  if (accept.includes("score") && (accept.length === 1 || SCORE_NAME.test(name))) return "score";
  if (accept.includes("pdf") && (PDF_NAME.test(name) || file.type === "application/pdf")) return "pdf";
  return accept.find((kind) => kind !== "score" && kind !== "pdf") ?? accept.find((kind) => kind !== "score") ?? accept[0] ?? "score";
}

/** The bytes of a reference's content. */
function contentBytes(content: ReferenceContent): Uint8Array {
  if (content.encoding === "text") return new TextEncoder().encode(content.text);
  const binary = atob(content.base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/** Reads the session token the host put in the page and removes the element that held it. */
export function takeSessionToken(doc: {
  querySelector(selector: string): { content: string; remove(): void } | null;
}): string | undefined {
  const element = doc.querySelector(`meta[name="${STUDIO_WIRE.sessionMeta}"]`);
  if (element === null) return undefined;
  const token = element.content;
  element.remove();
  return token === "" ? undefined : token;
}

type Fallible = { ok: false; error: StudioError };
type PostResult = { ok: true; body: unknown } | Fallible;

interface Pending {
  socket: LiveSocket;
  settle: (outcome: InvokeOutcome) => void;
  onProgress?: (event: ProgressEvent) => void;
}

export class HttpStudioHost implements StudioHost, StudioLibrary {
  readonly #origin: string;
  readonly #token: string;
  readonly #fetch: typeof fetch;
  readonly #WebSocket: LiveSocketConstructor;
  readonly #files: StudioFiles | undefined;
  readonly #pending = new Map<string, Pending>();
  #socket: LiveSocket | undefined;
  #opening: Promise<LiveSocket | undefined> | undefined;
  #sequence = 0;

  constructor(options: HttpStudioHostOptions) {
    this.#origin = options.origin;
    this.#token = options.token;
    this.#fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.#WebSocket = options.WebSocket ?? (globalThis.WebSocket as unknown as LiveSocketConstructor);
    this.#files = options.files;
  }

  async discover(options?: RequestOptions): Promise<CapabilitySnapshot> {
    const result = await this.#post(STUDIO_WIRE.paths.discover, {}, options?.signal);
    return result.ok && isSnapshot(result.body) ? result.body : unreachableSnapshot();
  }

  async read(reference: StudioReference, options?: RequestOptions): Promise<ReadOutcome> {
    return this.#outcome<ReadOutcome>(STUDIO_WIRE.paths.read, { reference }, options?.signal, "SERVER_UNAVAILABLE");
  }

  /** The host names the file; the page reads the content and offers it as a browser download. */
  async deliver(request: DeliveryRequest, options?: RequestOptions): Promise<DeliveryOutcome> {
    const files = this.#files;
    if (files === undefined) return { ok: false, error: studioError("FEATURE_UNAVAILABLE", NO_FILES) };
    const named = await this.#outcome<DeliveryOutcome>(STUDIO_WIRE.paths.deliver, { request }, options?.signal, "SERVER_UNAVAILABLE");
    if (!named.ok) return named;
    const read = await this.read(request.reference, options);
    if (!read.ok) return read;
    try {
      await files.save(named.receipt.name, named.receipt.mediaType, contentBytes(read.content));
    } catch {
      return { ok: false, error: studioError("UNKNOWN_ERROR", NOT_OFFERED) };
    }
    return named;
  }

  /** Opens the browser's picker, then uploads each chosen file; stops at the first refusal. */
  async importFiles(request: ImportRequest, options?: RequestOptions): Promise<ImportOutcome> {
    const files = this.#files;
    if (files === undefined) return { ok: false, error: studioError("FEATURE_UNAVAILABLE", NO_FILES) };
    if (isAborted(options?.signal)) return { ok: false, error: CANCELED_ERROR };
    const multiple = request.multiple === true;
    let chosen: readonly PickedFile[];
    try {
      chosen = await files.pick(request.accept, multiple);
    } catch {
      return { ok: false, error: studioError("UNKNOWN_ERROR", "The file picker could not be opened.") };
    }
    if (chosen.length === 0) return { ok: false, error: DISMISSED };
    const references: StudioReference[] = [];
    for (const file of multiple ? chosen : chosen.slice(0, 1)) {
      const uploaded = await this.#upload(file, kindFor(file, request.accept), options?.signal);
      if (!uploaded.ok) return uploaded;
      references.push(...uploaded.references);
    }
    return { ok: true, references };
  }

  async #upload(file: PickedFile, kind: ReferenceKind, signal: AbortSignal | undefined): Promise<ImportOutcome> {
    let bytes: Uint8Array;
    try {
      bytes = new Uint8Array(await file.arrayBuffer());
    } catch {
      return { ok: false, error: studioError("UNKNOWN_ERROR", "The file could not be read.") };
    }
    const result = await this.#request(STUDIO_WIRE.paths.importFiles, bytes, {
      "content-type": "application/octet-stream",
      [STUDIO_WIRE.fileKindHeader]: kind,
      [STUDIO_WIRE.fileNameHeader]: encodeURIComponent(file.name),
    }, signal);
    if (!result.ok) return result;
    const body = result.body;
    if (!isOutcome(body)) return { ok: false, error: studioError("SERVER_UNAVAILABLE", MALFORMED) };
    if (!body.ok) return body as ImportOutcome;
    const references = (body as { references?: unknown }).references;
    if (!Array.isArray(references) || !references.every(isStudioReference)) {
      return { ok: false, error: studioError("SERVER_UNAVAILABLE", MALFORMED) };
    }
    return { ok: true, references };
  }

  async listLibrary(options?: RequestOptions): Promise<LibraryListing> {
    const result = await this.#post(STUDIO_WIRE.paths.library, {}, options?.signal);
    if (!result.ok) return result;
    if (isOutcome(result.body) && !result.body.ok) return result.body as LibraryListing;
    return isLibraryListing(result.body) ? result.body : { ok: false, error: studioError("SERVER_UNAVAILABLE", MALFORMED) };
  }

  async deleteFromLibrary(request: LibraryDeleteRequest, options?: RequestOptions): Promise<LibraryDeleteOutcome> {
    const outcome = await this.#outcome<LibraryDeleteOutcome>(STUDIO_WIRE.paths.libraryDelete, { request }, options?.signal, "SERVER_UNAVAILABLE");
    if (!outcome.ok) return outcome;
    const removed = (outcome as { removed?: unknown }).removed;
    return Array.isArray(removed) && removed.every((id) => typeof id === "string")
      ? { ok: true, removed }
      : { ok: false, error: studioError("SERVER_UNAVAILABLE", MALFORMED) };
  }

  async ask(request: AssistantRequest, options?: RequestOptions): Promise<AssistantOutcome> {
    return this.#outcome<AssistantOutcome>(STUDIO_WIRE.paths.ask, { request }, options?.signal, "ASSISTANT_UNAVAILABLE");
  }

  async invoke(call: ToolCall, options?: InvokeOptions): Promise<InvokeOutcome> {
    const signal = options?.signal;
    const canceled: InvokeOutcome = { ok: false, state: "canceled", error: CANCELED_ERROR };
    if (isAborted(signal)) return canceled;
    const socket = await this.#live();
    if (isAborted(signal)) return canceled;
    if (socket === undefined) return { ok: false, state: "failed", error: studioError("SERVER_UNAVAILABLE", UNREACHABLE) };
    this.#sequence += 1;
    const id = `call-${this.#sequence}`;
    return new Promise<InvokeOutcome>((resolve) => {
      const onAbort = () => {
        if (!this.#pending.delete(id)) return;
        this.#send(socket, { type: "cancel", id });
        resolve(canceled);
      };
      this.#pending.set(id, {
        socket,
        settle: (outcome) => {
          signal?.removeEventListener("abort", onAbort);
          resolve(outcome);
        },
        ...(options?.onProgress === undefined ? {} : { onProgress: options.onProgress }),
      });
      signal?.addEventListener("abort", onAbort, { once: true });
      if (!this.#send(socket, { type: "invoke", id, call })) {
        this.#pending.delete(id);
        signal?.removeEventListener("abort", onAbort);
        resolve({ ok: false, state: "failed", error: studioError("SERVER_UNAVAILABLE", UNREACHABLE) });
      }
    });
  }

  #send(socket: LiveSocket, message: LiveClientMessage): boolean {
    try {
      socket.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }

  /** The open live socket, opening one when there is none; undefined when it cannot open. */
  #live(): Promise<LiveSocket | undefined> {
    if (this.#socket !== undefined && this.#socket.readyState === OPEN) return Promise.resolve(this.#socket);
    if (this.#opening !== undefined) return this.#opening;
    const url = new URL(STUDIO_WIRE.paths.live, this.#origin);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    this.#opening = new Promise<LiveSocket | undefined>((resolve) => {
      let socket: LiveSocket;
      try {
        socket = new this.#WebSocket(url.href, [STUDIO_WIRE.protocol, `${STUDIO_WIRE.tokenProtocolPrefix}${this.#token}`]);
      } catch {
        resolve(undefined);
        return;
      }
      socket.onopen = () => {
        this.#socket = socket;
        resolve(socket);
      };
      socket.onerror = () => {
        // A browser sends a close event next. Some runtimes send none when the host refuses the
        // connection, so a socket that never opened is given up here.
        if (this.#socket === socket) return;
        resolve(undefined);
        socket.onerror = null;
        try {
          socket.close();
        } catch {
          // Already closed.
        }
      };
      socket.onclose = () => {
        if (this.#socket === socket) this.#socket = undefined;
        resolve(undefined);
        this.#dropAll(socket);
      };
      socket.onmessage = (event) => this.#receive(event.data);
    }).finally(() => {
      this.#opening = undefined;
    });
    return this.#opening;
  }

  #dropAll(socket: LiveSocket): void {
    for (const [id, pending] of [...this.#pending]) {
      if (pending.socket !== socket) continue;
      this.#pending.delete(id);
      pending.settle({ ok: false, state: "failed", error: studioError("SERVER_UNAVAILABLE", UNREACHABLE) });
    }
  }

  #receive(data: unknown): void {
    if (typeof data !== "string") return;
    let message: unknown;
    try {
      message = JSON.parse(data);
    } catch {
      return;
    }
    if (!isRecord(message) || typeof message.id !== "string") return;
    const pending = this.#pending.get(message.id);
    if (pending === undefined) return;
    if (message.type === "progress") {
      if (isRecord(message.event) && (message.event.state === "queued" || message.event.state === "running")) {
        pending.onProgress?.(message.event as unknown as ProgressEvent);
      }
      return;
    }
    if (message.type !== "outcome") return;
    this.#pending.delete(message.id);
    pending.settle(
      isInvokeOutcome(message.outcome)
        ? message.outcome
        : { ok: false, state: "failed", error: studioError("UNKNOWN_ERROR", MALFORMED) },
    );
  }

  async #outcome<T extends { ok: boolean }>(
    path: string,
    body: Record<string, unknown>,
    signal: AbortSignal | undefined,
    unavailable: StudioErrorCode,
  ): Promise<T> {
    const result = await this.#post(path, body, signal);
    if (!result.ok) {
      const error = result.error.code === "SERVER_UNAVAILABLE" ? studioError(unavailable, result.error.error) : result.error;
      return { ok: false, error } as unknown as T;
    }
    if (isOutcome(result.body)) return result.body as T;
    return { ok: false, error: studioError(unavailable, MALFORMED) } as unknown as T;
  }

  #post(path: string, body: Record<string, unknown>, signal: AbortSignal | undefined): Promise<PostResult> {
    return this.#request(path, JSON.stringify(body), { "content-type": "application/json" }, signal);
  }

  async #request(path: string, body: string | Uint8Array, headers: Record<string, string>, signal: AbortSignal | undefined): Promise<PostResult> {
    if (isAborted(signal)) return { ok: false, error: CANCELED_ERROR };
    let response: Response;
    try {
      response = await this.#fetch(new URL(path, this.#origin).href, {
        method: "POST",
        headers: { ...headers, [STUDIO_WIRE.tokenHeader]: this.#token },
        body: body as BodyInit,
        credentials: "omit",
        cache: "no-store",
        referrerPolicy: "no-referrer",
        ...(signal === undefined ? {} : { signal }),
      });
    } catch {
      if (isAborted(signal)) return { ok: false, error: CANCELED_ERROR };
      return { ok: false, error: studioError("SERVER_UNAVAILABLE", UNREACHABLE) };
    }
    let parsed: unknown;
    try {
      parsed = await response.json();
    } catch {
      parsed = undefined;
    }
    if (response.status === 401) return { ok: false, error: studioError("UNAUTHORIZED", SESSION_ENDED) };
    if (!response.ok) {
      if (!isStudioError(parsed)) return { ok: false, error: studioError("SERVER_UNAVAILABLE", UNREACHABLE) };
      const hint = typeof parsed.hint === "string" ? parsed.hint : undefined;
      return { ok: false, error: studioError(parsed.code, parsed.error, hint) };
    }
    if (parsed === undefined) return { ok: false, error: studioError("SERVER_UNAVAILABLE", MALFORMED) };
    return { ok: true, body: parsed };
  }
}
