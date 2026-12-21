// The one port between the Rehearsal Studio and everything outside it: server discovery, tool
// calls, reference content, file import and delivery, and assistant requests. A Studio controller
// depends on this interface only; the VS Code extension and FakeStudioHost implement it.

import type { ReferenceKind, StudioReference } from "./references.ts";
import type { ServerErrorCode, ServerId } from "./serverInventory.ts";

/** Whether a server or the assistant can be used right now. */
export type Availability = "reachable" | "unreachable" | "not_configured";
export type ServerReadiness = "ready" | "degraded" | "not_ready" | "unavailable";

/** What discovery observed for one server. */
export interface ServerStatus {
  server: ServerId;
  availability: Availability;
  /** Last health report, when the Studio has checked this server. */
  readiness?: ServerReadiness;
  /** Tool names the server listed. A reachable server can still lack a workflow's tools. */
  tools: readonly string[];
  /** Optional engine features, such as "engine:audiveris"; undefined when not reported yet. */
  features?: readonly string[];
}

/** One discovery pass. The Studio resolves each visible action against it. */
export interface CapabilitySnapshot {
  servers: Readonly<Record<ServerId, ServerStatus>>;
  assistant: Availability;
  /** ISO 8601 time of the observation. */
  observedAt: string;
}

/** Errors the host adds to the servers' `{error, error_code}` codes. */
export const HOST_ERROR_CODES = [
  "CANCELED",
  "SERVER_UNAVAILABLE",
  "TOOL_UNAVAILABLE",
  "FEATURE_UNAVAILABLE",
  "STALE_REFERENCE",
  "PATH_REJECTED",
  "ASSISTANT_UNAVAILABLE",
  /** The host refused the request itself: no or a wrong session token, or a foreign address. */
  "UNAUTHORIZED",
  "UNKNOWN_ERROR",
] as const;
export type HostErrorCode = (typeof HOST_ERROR_CODES)[number];
export type StudioErrorCode = ServerErrorCode | HostErrorCode;

/** A failure the Studio can show: the server's message or the host's, its code and a next step. */
export interface StudioError {
  error: string;
  code: StudioErrorCode;
  hint?: string;
  /** True when retrying the same request later can succeed without the user changing anything. */
  recoverable: boolean;
}

const RECOVERABLE: ReadonlySet<StudioErrorCode> = new Set<StudioErrorCode>([
  "CANCELED",
  "SERVER_UNAVAILABLE",
  "STALE_REFERENCE",
  "PROCESSING_FAILED",
  "ASSISTANT_UNAVAILABLE",
]);

/** Builds a StudioError whose recoverability follows from its code. */
export function studioError(code: StudioErrorCode, error: string, hint?: string): StudioError {
  return { error, code, ...(hint === undefined ? {} : { hint }), recoverable: RECOVERABLE.has(code) };
}

/** Where a long call stands. Servers report progress only for some tools. */
export interface ProgressEvent {
  state: "queued" | "running";
  progress?: number;
  total?: number;
  message?: string;
}

/**
 * Cancellation and progress for one host request. On abort the host stops waiting and discards a
 * late result. Durable server jobs additionally call their explicit cancel tool so underlying
 * work is canceled or publication-blocked, as omr-mcp does for recognition.
 */
export interface RequestOptions {
  signal?: AbortSignal;
}

export interface InvokeOptions extends RequestOptions {
  onProgress?: (event: ProgressEvent) => void;
}

/**
 * One tool call. `args` holds plain values; `refs` names inputs whose content the host supplies
 * from a reference (a score's MusicXML as "musicxml"), so no path or artifact id reaches the Studio.
 * An input that takes several files, such as the page images of a recognition, takes a list.
 */
export interface ToolCall {
  server: ServerId;
  tool: string;
  args?: Readonly<Record<string, unknown>>;
  refs?: Readonly<Record<string, StudioReference | readonly StudioReference[]>>;
  /**
   * The edition this call derives from. A product of the same kind continues its lineage at the
   * next version; the call fails with STALE_REFERENCE when a newer version already exists.
   */
  parent?: StudioReference;
}

/**
 * How a call settled. "partial" is a success with warnings worth showing, such as a recognition
 * with unreadable pages. The data holds the structured result with artifact ids and paths replaced
 * by the references.
 */
export type InvokeOutcome =
  | { ok: true; state: "succeeded" | "partial"; data: Readonly<Record<string, unknown>>; references: readonly StudioReference[] }
  | { ok: false; state: "failed" | "canceled"; error: StudioError };

export type ReferenceContent = { encoding: "text"; text: string } | { encoding: "base64"; base64: string };

export type ReadOutcome =
  | { ok: true; reference: StudioReference; mediaType: string; content: ReferenceContent }
  | { ok: false; error: StudioError };

export interface DeliveryRequest {
  reference: StudioReference;
  /** Suggested file name; the host keeps only its base name. */
  name?: string;
}

export type DeliveryOutcome =
  | { ok: true; receipt: { referenceId: string; name: string; mediaType: string } }
  | { ok: false; error: StudioError };

export interface ImportRequest {
  accept: readonly ReferenceKind[];
  multiple?: boolean;
}

export type ImportOutcome = { ok: true; references: readonly StudioReference[] } | { ok: false; error: StudioError };

/** One capability the assistant says its proposal needs. The Studio verifies it independently. */
export interface AssistantCapabilityRequirement {
  action:
    | "set_playing"
    | "set_tempo"
    | "set_loop"
    | "select_voice"
    | "apply_edit"
    | "prepare_export"
    | "download_export";
  variant?: "prepared" | "unprepared" | "pdf" | "musicxml" | "annotated" | "audio";
}

/** The only actions an assistant proposal may contain. There is deliberately no server or tool field. */
export type ProposedAction =
  | {
      action: "set_playing";
      variant: "prepared" | "unprepared";
      params: { playing: boolean };
    }
  | {
      action: "set_tempo";
      params: { factor: number };
    }
  | {
      action: "set_loop";
      params: { enabled: boolean };
    }
  | {
      action: "select_voice";
      params: { part: string };
    }
  | {
      action: "apply_edit";
      params: { part: string; measures: [number, number]; abc: string };
    }
  | {
      action: "prepare_export";
      variant: "pdf" | "musicxml" | "annotated" | "audio";
      params: Record<string, never>;
    }
  | {
      action: "download_export";
      params: Record<string, never>;
    };

/** A bounded, context-bound proposal. It is evidence and intent, never proof of an applied action. */
export interface AssistantProposal {
  schemaVersion: 1;
  id: string;
  sessionId: string;
  contextVersion: string;
  score: StudioReference;
  title: string;
  explanation: string;
  evidence: readonly StudioReference[];
  actions: readonly ProposedAction[];
  requiredCapabilities: readonly AssistantCapabilityRequirement[];
  /** ISO 8601 expiration. The Studio rejects an expired proposal even if the host omits TTL policy. */
  expiresAt: string;
}

export interface AssistantHistoryMessage {
  id: string;
  sessionId: string;
  role: "user" | "assistant";
  text: string;
}

let assistantSessionSequence = 0;

/** Generates a bounded opaque id for one page-lifetime assistant conversation. */
export function createAssistantSessionId(prefix = "studio"): string {
  const random = globalThis.crypto?.randomUUID?.();
  const suffix = random ?? `${Date.now().toString(36)}-${++assistantSessionSequence}`;
  return `${prefix}-${suffix}`.slice(0, 96);
}

export interface AssistantRequest {
  kind: "chat" | "explain" | "revise";
  text: string;
  /** One bounded Studio session; proposals from another session are invalid. */
  sessionId: string;
  /** An exact snapshot token for score, part, practice, evidence, edit, comparison and export context. */
  contextVersion: string;
  /** Bounded prior turns, newest last. The Studio retains at most twelve messages. */
  history: readonly AssistantHistoryMessage[];
  /** The score and evidence the request is about, as references only. */
  context: { score?: StudioReference; evidence?: readonly StudioReference[] };
}

export type AssistantOutcome =
  | { ok: true; reply: string; proposals: readonly AssistantProposal[] }
  | { ok: false; error: StudioError };

/**
 * The Studio's host. Every method settles with an outcome instead of throwing. No method opens a
 * ui:// resource or nests another app page: the Studio draws its own panes from the data.
 */
export interface StudioHost {
  /** Which servers, tools, features and assistant are usable now. */
  discover(options?: RequestOptions): Promise<CapabilitySnapshot>;
  /** Calls one tool on one existing server. */
  invoke(call: ToolCall, options?: InvokeOptions): Promise<InvokeOutcome>;
  /** The content behind a reference: MusicXML or SVG text, or base64 audio, PDF and images. */
  read(reference: StudioReference, options?: RequestOptions): Promise<ReadOutcome>;
  /** Offers a reference to the user as a file, any version of it. */
  deliver(request: DeliveryRequest, options?: RequestOptions): Promise<DeliveryOutcome>;
  /** Lets the user pick files; a dismissed picker settles as CANCELED. */
  importFiles(request: ImportRequest, options?: RequestOptions): Promise<ImportOutcome>;
  /** Asks the configured assistant; proposals are applied only by the user. */
  ask(request: AssistantRequest, options?: RequestOptions): Promise<AssistantOutcome>;
}
