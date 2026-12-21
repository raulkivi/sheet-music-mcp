// The Studio page's side of the local Studio host (ui/packages/studio-host): StudioHost over the
// host's loopback HTTP API and its live WebSocket. The page reads the per-run session token once
// from the document the host served (takeSessionToken). The token travels in a request header on
// HTTP and as a WebSocket subprotocol, never in a URL. Every method settles with an outcome; a
// network failure, a refused session or a malformed answer is an outcome too, never a throw.

import { SERVER_ERROR_CODES, SERVER_IDS } from "./serverInventory.ts";
import type { StudioReference } from "./references.ts";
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

export interface HttpStudioHostOptions {
  /** The host's origin, the page's own: `http://127.0.0.1:<port>`. */
  origin: string;
  /** This run's session token, from takeSessionToken. */
  token: string;
  fetch?: typeof fetch;
  WebSocket?: LiveSocketConstructor;
}

const OPEN = 1;
const UNREACHABLE = "The Studio host is not reachable. Check that it is still running.";
const SESSION_ENDED = "The Studio session has ended. Open the address the Studio host printed when it started.";
const MALFORMED = "The Studio host sent an answer the page could not read.";
const KNOWN_CODES: ReadonlySet<string> = new Set([...SERVER_ERROR_CODES, ...HOST_ERROR_CODES]);
const CANCELED_ERROR = studioError("CANCELED", "The request was canceled.");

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

export class HttpStudioHost implements StudioHost {
  readonly #origin: string;
  readonly #token: string;
  readonly #fetch: typeof fetch;
  readonly #WebSocket: LiveSocketConstructor;
  readonly #pending = new Map<string, Pending>();
  #socket: LiveSocket | undefined;
  #opening: Promise<LiveSocket | undefined> | undefined;
  #sequence = 0;

  constructor(options: HttpStudioHostOptions) {
    this.#origin = options.origin;
    this.#token = options.token;
    this.#fetch = options.fetch ?? ((input, init) => globalThis.fetch(input, init));
    this.#WebSocket = options.WebSocket ?? (globalThis.WebSocket as unknown as LiveSocketConstructor);
  }

  async discover(options?: RequestOptions): Promise<CapabilitySnapshot> {
    const result = await this.#post(STUDIO_WIRE.paths.discover, {}, options?.signal);
    return result.ok && isSnapshot(result.body) ? result.body : unreachableSnapshot();
  }

  async read(reference: StudioReference, options?: RequestOptions): Promise<ReadOutcome> {
    return this.#outcome<ReadOutcome>(STUDIO_WIRE.paths.read, { reference }, options?.signal, "SERVER_UNAVAILABLE");
  }

  async deliver(request: DeliveryRequest, options?: RequestOptions): Promise<DeliveryOutcome> {
    return this.#outcome<DeliveryOutcome>(STUDIO_WIRE.paths.deliver, { request }, options?.signal, "SERVER_UNAVAILABLE");
  }

  async importFiles(request: ImportRequest, options?: RequestOptions): Promise<ImportOutcome> {
    return this.#outcome<ImportOutcome>(STUDIO_WIRE.paths.importFiles, { request }, options?.signal, "SERVER_UNAVAILABLE");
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
        // A close event follows.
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

  async #post(path: string, body: Record<string, unknown>, signal: AbortSignal | undefined): Promise<PostResult> {
    if (isAborted(signal)) return { ok: false, error: CANCELED_ERROR };
    let response: Response;
    try {
      response = await this.#fetch(new URL(path, this.#origin).href, {
        method: "POST",
        headers: { "content-type": "application/json", [STUDIO_WIRE.tokenHeader]: this.#token },
        body: JSON.stringify(body),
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
