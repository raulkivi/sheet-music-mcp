import type {
  AssistantProposal,
  Availability,
  CapabilitySnapshot,
} from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import { createAssistantSessionId } from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import {
  isStudioReference,
  leaksLocalPath,
  type StudioReference,
} from "@sheet-music-mcp/ui-kit/studio/references";
import { SERVER_IDS } from "@sheet-music-mcp/ui-kit/studio/serverInventory";
import { readAssistantReply } from "./assistant.ts";
import { barsPhrase, normalizeBars, sameBars, type BarRange } from "./contextBar.ts";
import { updateResume, MAX_RESUME, type ScoreResume } from "./resume.ts";
import { isStudioHealthReport, type StudioHealthReport } from "./setup.ts";

export const STUDIO_WORKFLOWS = [
  "library",
  "import",
  "review",
  "view",
  "practice",
  "coach",
  "edit",
  "compare",
  "export",
  "setup",
] as const;

export type { BarRange };

export type StudioWorkflow = (typeof STUDIO_WORKFLOWS)[number];
export type JobStatus = "queued" | "running" | "succeeded" | "partial" | "failed" | "canceled";

export interface StudioPreferences {
  activeWorkflow: StudioWorkflow;
  assistantOpen: boolean;
  activeScore: StudioReference | null;
  recentScores: readonly StudioReference[];
  selectedPart: string | null;
  /** Printed bar range for the whole Studio; null means the whole piece. */
  selectedBars: BarRange | null;
  comparisonFilters: readonly string[];
  /** Per-score resume data, most recently used first. */
  resume: readonly ScoreResume[];
}

export interface ScoreOutline {
  /** StudioReference.id the outline was read from. */
  scoreId: string;
  parts: readonly { id: string; name: string }[];
  /** Printed range; null when the score has no numeric bar numbers. */
  bars: BarRange | null;
}

export interface StudioJob {
  id: string;
  requestToken: number;
  workflow: StudioWorkflow;
  status: JobStatus;
}

export interface AssistantMessage {
  id: string;
  sessionId: string;
  role: "user" | "assistant";
  text: string;
}

export interface StudioAssistantState {
  sessionId: string;
  status: "idle" | "asking" | "ready" | "review" | "applying" | "applied" | "rejected" | "failed";
  messages: readonly AssistantMessage[];
  proposals: readonly AssistantProposal[];
  activeProposalId: string | null;
  resolvedProposalIds: readonly string[];
  message: string;
}

export interface StudioTransientState {
  connection: "connecting" | "ready" | "unavailable";
  capabilities: CapabilitySnapshot | undefined;
  setup: {
    status: "idle" | "checking" | "complete" | "unavailable";
    reports: readonly StudioHealthReport[];
    message: string;
  };
  jobs: Readonly<Record<string, StudioJob>>;
  library: {
    scores: readonly StudioReference[];
    counterpart: StudioReference | null;
  };
  dialog: "none" | "capabilities" | "assistant";
  liveMessage: string;
  assistant: StudioAssistantState;
  outline: ScoreOutline | null;
}

export interface StudioState {
  preferences: StudioPreferences;
  transient: StudioTransientState;
}

export type StudioAction =
  | { type: "workflow/selected"; workflow: StudioWorkflow }
  | { type: "assistant/toggled" }
  | { type: "assistant/requested"; id: string; text: string }
  | { type: "assistant/replied"; id: string; reply: string; proposals: readonly AssistantProposal[] }
  | { type: "assistant/failed"; message: string }
  | { type: "assistant/previewed"; id: string }
  | { type: "assistant/applying"; id: string }
  | {
      type: "assistant/resolved";
      id: string;
      outcome: "applied" | "rejected" | "failed";
      message: string;
    }
  | { type: "dialog/opened"; dialog: "capabilities" | "assistant" }
  | { type: "dialog/closed" }
  | { type: "host/connected"; capabilities: CapabilitySnapshot }
  | { type: "host/unavailable"; message: string }
  | { type: "setup/checking" }
  | { type: "setup/checked"; reports: readonly StudioHealthReport[] }
  | { type: "library/added"; references: readonly StudioReference[] }
  /** Scores deleted from the host's library: their ids are no longer valid anywhere. */
  | { type: "library/removed"; ids: readonly string[] }
  | { type: "score/selected"; reference: StudioReference }
  | { type: "score/part-selected"; part: string | null }
  | { type: "context/outlined"; outline: ScoreOutline }
  | { type: "context/bars-selected"; bars: BarRange | null }
  | { type: "practice/tempo-set"; tempo: number }
  | { type: "coach/take-recorded"; onPitch: number }
  | { type: "counterpart/selected"; reference: StudioReference | null }
  | { type: "comparison/filter-toggled"; category: string }
  | { type: "comparison/filters-reconciled"; filters: readonly string[] }
  | { type: "job/started"; id: string; requestToken: number; workflow: StudioWorkflow }
  | { type: "job/progress"; id: string; requestToken: number; status: "queued" | "running" }
  | {
      type: "job/result";
      id: string;
      requestToken: number;
      outcome: "succeeded" | "partial" | "failed";
    }
  | { type: "job/canceled"; id: string; requestToken: number };

export type PreferenceLoadOutcome =
  | { status: "loaded"; value: unknown }
  | { status: "empty" }
  | { status: "unavailable" };

export type PreferenceSaveOutcome =
  | { status: "saved" }
  | { status: "unavailable" };

export interface PreferenceStore {
  load(): PreferenceLoadOutcome | Promise<PreferenceLoadOutcome>;
  save(state: StudioState): PreferenceSaveOutcome | Promise<PreferenceSaveOutcome>;
}

export interface PersistedPreferences {
  format: "kannel-rehearsal-studio-preferences";
  schemaVersion: 7;
  preferences: StudioPreferences;
}

const PREFERENCE_FORMAT = "kannel-rehearsal-studio-preferences";
const PREFERENCE_SCHEMA_VERSION = 7;
const MIN_TEMPO = 25;
const MAX_TEMPO = 400;
const MAX_TAKE_PERCENT = 100;
const MAX_RECENT_SCORES = 6;
const WORKFLOW_SET = new Set<string>(STUDIO_WORKFLOWS);
const JOB_STATUSES = new Set<JobStatus>([
  "queued",
  "running",
  "succeeded",
  "partial",
  "failed",
  "canceled",
]);
const CONNECTION_STATUSES = new Set<StudioTransientState["connection"]>([
  "connecting",
  "ready",
  "unavailable",
]);
const DIALOGS = new Set<StudioTransientState["dialog"]>(["none", "capabilities", "assistant"]);
const ASSISTANT_STATUSES = new Set<StudioAssistantState["status"]>([
  "idle",
  "asking",
  "ready",
  "review",
  "applying",
  "applied",
  "rejected",
  "failed",
]);
const MAX_ASSISTANT_MESSAGES = 12;
const MAX_RESOLVED_PROPOSALS = 32;
const JOB_PROGRESS = new Set<Extract<StudioAction, { type: "job/progress" }>["status"]>([
  "queued",
  "running",
]);
const JOB_OUTCOMES = new Set<Extract<StudioAction, { type: "job/result" }>["outcome"]>([
  "succeeded",
  "partial",
  "failed",
]);
const AVAILABILITY = new Set<Availability>([
  "reachable",
  "unreachable",
  "not_configured",
]);

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function enumMember<T extends string>(members: ReadonlySet<T>, value: unknown): value is T {
  return typeof value === "string" && members.has(value as T);
}

export function isStudioWorkflow(value: unknown): value is StudioWorkflow {
  return typeof value === "string" && WORKFLOW_SET.has(value);
}

const MAX_BAR = 9999;
const MAX_OUTLINE_PARTS = 64;

function validBarRange(value: unknown): value is BarRange {
  return (
    Array.isArray(value) &&
    value.length === 2 &&
    Number.isSafeInteger(value[0]) &&
    Number.isSafeInteger(value[1]) &&
    value[0] >= 0 &&
    value[0] <= value[1] &&
    value[1] <= MAX_BAR
  );
}

function validOutline(value: unknown): value is ScoreOutline {
  return (
    record(value) &&
    typeof value.scoreId === "string" &&
    Array.isArray(value.parts) &&
    value.parts.length <= MAX_OUTLINE_PARTS &&
    value.parts.every(
      (part) =>
        record(part) &&
        typeof part.id === "string" &&
        part.id.length > 0 &&
        part.id.length <= 200 &&
        typeof part.name === "string" &&
        part.name.length > 0 &&
        part.name.length <= 200,
    ) &&
    (value.bars === null || validBarRange(value.bars))
  );
}

function validResume(value: unknown): value is ScoreResume {
  return (
    record(value) &&
    typeof value.scoreId === "string" &&
    value.scoreId.length > 0 &&
    value.scoreId.length <= 200 &&
    (value.part === null ||
      (typeof value.part === "string" && value.part.length > 0 && value.part.length <= 200)) &&
    (value.partName === null ||
      (typeof value.partName === "string" && value.partName.length > 0 && value.partName.length <= 200)) &&
    (value.bars === null || validBarRange(value.bars)) &&
    (value.tempo === null || validTempo(value.tempo)) &&
    (value.takeOnPitch === null || validTakeOnPitch(value.takeOnPitch))
  );
}

function validTempo(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= MIN_TEMPO && (value as number) <= MAX_TEMPO;
}

function validTakeOnPitch(value: unknown): value is number {
  return Number.isInteger(value) && (value as number) >= 0 && (value as number) <= MAX_TAKE_PERCENT;
}

/** v6 kept a signed take average in cents; it measured something else, so it is dropped. */
const V6_MAX_TAKE_CENTS = 1200;

function v6Resume(value: unknown): unknown {
  if (!record(value) || !("takeCents" in value)) return value;
  const { takeCents, ...rest } = value;
  if (takeCents !== null && !(Number.isInteger(takeCents) && Math.abs(takeCents as number) <= V6_MAX_TAKE_CENTS)) {
    return value;
  }
  return { ...rest, takeOnPitch: null };
}

/** Part and bars a pre-v6 preference file remembered, carried over as the active score's resume entry. */
function seededResume(old: object): ScoreResume[] {
  const { activeScore: score, selectedPart, selectedBars } = old as Record<string, unknown>;
  if (!validScoreReference(score)) return [];
  const part = typeof selectedPart === "string" ? selectedPart : null;
  const bars = validBarRange(selectedBars) ? selectedBars : null;
  return [{ scoreId: score.id, part, partName: null, bars, tempo: null, takeOnPitch: null }];
}

function validPreferences(value: unknown): value is StudioPreferences {
  return (
    record(value) &&
    isStudioWorkflow(value.activeWorkflow) &&
    typeof value.assistantOpen === "boolean" &&
    (value.activeScore === null || validScoreReference(value.activeScore)) &&
    Array.isArray(value.recentScores) &&
    value.recentScores.length <= MAX_RECENT_SCORES &&
    value.recentScores.every(validScoreReference) &&
    (value.selectedPart === null ||
      (typeof value.selectedPart === "string" &&
        value.selectedPart.length > 0 &&
        value.selectedPart.length <= 200)) &&
    (value.activeScore !== null || value.selectedPart === null) &&
    (value.selectedBars === null || validBarRange(value.selectedBars)) &&
    (value.activeScore !== null || value.selectedBars === null)
    && Array.isArray(value.comparisonFilters)
    && value.comparisonFilters.length <= 24
    && value.comparisonFilters.every(
      (category) =>
        typeof category === "string" &&
        category.length > 0 &&
        category.length <= 80,
    )
    && Array.isArray(value.resume)
    && value.resume.length <= MAX_RESUME
    && value.resume.every(validResume)
  );
}

function validScoreReference(value: unknown): value is StudioReference {
  return (
    isStudioReference(value) &&
    value.kind === "score" &&
    (value.label === undefined || !leaksLocalPath(value.label))
  );
}

function validJob(value: unknown): value is StudioJob {
  return (
    record(value) &&
    typeof value.id === "string" &&
    value.id.length > 0 &&
    Number.isSafeInteger(value.requestToken) &&
    (value.requestToken as number) > 0 &&
    isStudioWorkflow(value.workflow) &&
    enumMember(JOB_STATUSES, value.status)
  );
}

function validCapabilitySnapshot(value: unknown): value is CapabilitySnapshot {
  if (
    !record(value) ||
    !record(value.servers) ||
    typeof value.observedAt !== "string" ||
    !Number.isFinite(Date.parse(value.observedAt)) ||
    !enumMember(AVAILABILITY, value.assistant)
  ) {
    return false;
  }
  const servers = value.servers as Record<string, unknown>;
  const keys = Object.keys(servers);
  if (
    keys.length !== SERVER_IDS.length ||
    !SERVER_IDS.every((id) => Object.hasOwn(servers, id))
  ) {
    return false;
  }
  return SERVER_IDS.every((id) => {
    const status = servers[id];
    return (
      record(status) &&
      status.server === id &&
      enumMember(AVAILABILITY, status.availability) &&
      Array.isArray(status.tools) &&
      status.tools.every((tool) => typeof tool === "string") &&
      (status.features === undefined ||
        (Array.isArray(status.features) &&
          status.features.every((feature) => typeof feature === "string"))) &&
      (status.readiness === undefined ||
        ["ready", "degraded", "not_ready", "unavailable"].includes(
          String(status.readiness),
        ))
    );
  });
}

function validAssistantMessage(value: unknown, sessionId: string): value is AssistantMessage {
  return record(value) &&
    typeof value.id === "string" &&
    value.id.length > 0 &&
    value.id.length <= 128 &&
    value.sessionId === sessionId &&
    (value.role === "user" || value.role === "assistant") &&
    typeof value.text === "string" &&
    value.text.length > 0 &&
    value.text.length <= 8_000 &&
    !leaksLocalPath(value.text);
}

function validAssistantProposal(value: unknown): value is AssistantProposal {
  return readAssistantReply({ reply: "Assistant proposal.", proposals: [value] }).ok;
}

function validAssistantState(value: unknown): value is StudioAssistantState {
  if (!record(value) ||
      typeof value.sessionId !== "string" ||
      value.sessionId.length === 0 ||
      value.sessionId.length > 96 ||
      !enumMember(ASSISTANT_STATUSES, value.status) ||
      !Array.isArray(value.messages) ||
      value.messages.length > MAX_ASSISTANT_MESSAGES ||
      !value.messages.every((message) => validAssistantMessage(message, value.sessionId as string)) ||
      !Array.isArray(value.proposals) ||
      value.proposals.length > 3 ||
      !value.proposals.every(validAssistantProposal) ||
      !Array.isArray(value.resolvedProposalIds) ||
      value.resolvedProposalIds.length > MAX_RESOLVED_PROPOSALS ||
      !value.resolvedProposalIds.every((id) =>
        typeof id === "string" && id.length > 0 && id.length <= 128
      ) ||
      new Set(value.resolvedProposalIds).size !== value.resolvedProposalIds.length ||
      typeof value.message !== "string" ||
      value.message.length > 500) {
    return false;
  }
  return (
    (value.activeProposalId === null ||
      (typeof value.activeProposalId === "string" &&
        value.proposals.some((proposal) =>
          record(proposal) && proposal.id === value.activeProposalId
        ))) &&
    value.proposals.every((proposal) =>
      record(proposal) && proposal.sessionId === value.sessionId
    )
  );
}

function validTransient(value: unknown): value is StudioTransientState {
  if (!record(value)) return false;
  if (
    !enumMember(CONNECTION_STATUSES, value.connection) ||
    !record(value.setup) ||
    typeof value.setup.status !== "string" ||
    !["idle", "checking", "complete", "unavailable"].includes(value.setup.status) ||
    !Array.isArray(value.setup.reports) ||
    !value.setup.reports.every(isStudioHealthReport) ||
    typeof value.setup.message !== "string" ||
    value.setup.message.length > 500 ||
    !record(value.jobs) ||
    Object.entries(value.jobs).some(([id, job]) => !validJob(job) || job.id !== id) ||
    !record(value.library) ||
    !Array.isArray(value.library.scores) ||
    !value.library.scores.every(validScoreReference) ||
    (value.library.counterpart !== null && !validScoreReference(value.library.counterpart)) ||
    !enumMember(DIALOGS, value.dialog) ||
    typeof value.liveMessage !== "string" ||
    value.liveMessage.length > 500 ||
    !validAssistantState(value.assistant) ||
    (value.outline !== null && !validOutline(value.outline))
  ) {
    return false;
  }
  if (value.connection === "ready") return validCapabilitySnapshot(value.capabilities);
  return value.capabilities === undefined;
}

export function isStudioState(value: unknown): value is StudioState {
  return (
    record(value) &&
    validPreferences(value.preferences) &&
    validTransient(value.transient) &&
    (
      value.preferences.activeScore === null ||
      value.transient.library.counterpart === null ||
      value.preferences.activeScore.id !== value.transient.library.counterpart.id
    )
  );
}

export function assertStudioState(value: unknown): asserts value is StudioState {
  if (!isStudioState(value)) throw new Error("Invalid Studio state.");
}

export function createInitialState(
  preferences: Partial<StudioPreferences> = {},
): StudioState {
  return {
    preferences: {
      activeWorkflow: preferences.activeWorkflow ?? "practice",
      assistantOpen: preferences.assistantOpen ?? true,
      activeScore: preferences.activeScore ?? null,
      recentScores: preferences.recentScores ?? [],
      selectedPart: preferences.selectedPart ?? null,
      selectedBars: preferences.selectedBars ?? null,
      comparisonFilters: preferences.comparisonFilters ?? [],
      resume: preferences.resume ?? [],
    },
    transient: {
      connection: "connecting",
      capabilities: undefined,
      setup: {
        status: "idle",
        reports: [],
        message: "Checking each configured server.",
      },
      jobs: {},
      library: {
        scores: uniqueScores([
          ...(preferences.recentScores ?? []),
          ...(preferences.activeScore == null ? [] : [preferences.activeScore]),
        ]),
        counterpart: null,
      },
      dialog: "none",
      liveMessage: "Connecting to Studio.",
      assistant: {
        sessionId: createAssistantSessionId(),
        status: "idle",
        messages: [],
        proposals: [],
        activeProposalId: null,
        resolvedProposalIds: [],
        message: "No assistant action is running.",
      },
      outline: null,
    },
  };
}

function uniqueScores(references: readonly StudioReference[]): StudioReference[] {
  const byId = new Map(references.map((reference) => [reference.id, reference]));
  return [...byId.values()];
}

function settled(status: JobStatus): boolean {
  return status === "succeeded" ||
    status === "partial" ||
    status === "failed" ||
    status === "canceled";
}

function currentJob(
  jobs: Readonly<Record<string, StudioJob>>,
  id: unknown,
  requestToken: unknown,
): StudioJob {
  if (typeof id !== "string" || !id || !Number.isSafeInteger(requestToken) || (requestToken as number) <= 0) {
    throw new Error("Invalid Studio job identity.");
  }
  const job = jobs[id];
  if (!job) throw new Error(`A late Studio job result was rejected: ${id}.`);
  if (job.requestToken !== requestToken) throw new Error(`A stale Studio job result was rejected: ${id}.`);
  if (settled(job.status)) throw new Error(`A Studio job result was rejected because ${id} is already settled.`);
  return job;
}

export function studioReducer(state: StudioState, action: StudioAction): StudioState {
  assertStudioState(state);
  if (!record(action) || typeof action.type !== "string") {
    throw new Error("Unknown Studio action.");
  }

  let next: StudioState;
  switch (action.type) {
    case "workflow/selected":
      if (!isStudioWorkflow(action.workflow)) throw new Error("Choose a valid Studio workflow.");
      next = {
        ...state,
        preferences: { ...state.preferences, activeWorkflow: action.workflow },
        transient: { ...state.transient, liveMessage: `${workflowLabel(action.workflow)} workflow selected.` },
      };
      break;
    case "assistant/toggled":
      next = {
        ...state,
        preferences: { ...state.preferences, assistantOpen: !state.preferences.assistantOpen },
        transient: {
          ...state.transient,
          liveMessage: state.preferences.assistantOpen ? "Kratt assistant hidden." : "Kratt assistant shown.",
        },
      };
      break;
    case "assistant/requested": {
      if (
        typeof action.id !== "string" ||
        action.id.length === 0 ||
        action.id.length > 128 ||
        typeof action.text !== "string" ||
        action.text.trim() === "" ||
        action.text.length > 4_000 ||
        leaksLocalPath(action.text)
      ) {
        throw new Error("Invalid assistant request.");
      }
      const assistant = state.transient.assistant;
      next = {
        ...state,
        transient: {
          ...state.transient,
          assistant: {
            ...assistant,
            status: "asking",
            messages: [
              ...assistant.messages,
              {
                id: action.id,
                sessionId: assistant.sessionId,
                role: "user" as const,
                text: action.text,
              },
            ].slice(-MAX_ASSISTANT_MESSAGES),
            proposals: [],
            activeProposalId: null,
            message: "Asking Kratt…",
          },
          liveMessage: "Asking Kratt.",
        },
      };
      break;
    }
    case "assistant/replied": {
      if (
        typeof action.id !== "string" ||
        action.id.length === 0 ||
        action.id.length > 128 ||
        typeof action.reply !== "string" ||
        action.reply.length === 0 ||
        action.reply.length > 8_000 ||
        !Array.isArray(action.proposals) ||
        action.proposals.length > 3 ||
        !action.proposals.every(validAssistantProposal)
      ) {
        throw new Error("Invalid assistant reply.");
      }
      const assistant = state.transient.assistant;
      if (assistant.status !== "asking") {
        throw new Error("A stale assistant reply was rejected.");
      }
      next = {
        ...state,
        transient: {
          ...state.transient,
          assistant: {
            ...assistant,
            status: "ready",
            messages: [
              ...assistant.messages,
              {
                id: action.id,
                sessionId: assistant.sessionId,
                role: "assistant" as const,
                text: action.reply,
              },
            ].slice(-MAX_ASSISTANT_MESSAGES),
            proposals: [...action.proposals],
            activeProposalId: null,
            message:
              action.proposals.length === 0
                ? "Kratt replied without a proposed action."
                : `${action.proposals.length} proposal${action.proposals.length === 1 ? "" : "s"} ready for review.`,
          },
          liveMessage: "Kratt replied.",
        },
      };
      break;
    }
    case "assistant/failed": {
      if (
        typeof action.message !== "string" ||
        action.message.length === 0 ||
        action.message.length > 500
      ) {
        throw new Error("Invalid assistant failure.");
      }
      next = {
        ...state,
        transient: {
          ...state.transient,
          assistant: {
            ...state.transient.assistant,
            status: "failed",
            proposals: [],
            activeProposalId: null,
            message: action.message,
          },
          liveMessage: action.message,
        },
      };
      break;
    }
    case "assistant/previewed": {
      const assistant = state.transient.assistant;
      if (
        typeof action.id !== "string" ||
        !assistant.proposals.some((proposal) => proposal.id === action.id) ||
        assistant.resolvedProposalIds.includes(action.id)
      ) {
        throw new Error("Unknown or settled assistant proposal.");
      }
      next = {
        ...state,
        transient: {
          ...state.transient,
          dialog: "assistant",
          assistant: {
            ...assistant,
            status: "review",
            activeProposalId: action.id,
            message: "Review the exact proposed changes before confirming.",
          },
          liveMessage: "Assistant proposal opened for confirmation.",
        },
      };
      break;
    }
    case "assistant/applying": {
      const assistant = state.transient.assistant;
      if (assistant.activeProposalId !== action.id) {
        throw new Error("The assistant proposal being applied is not active.");
      }
      next = {
        ...state,
        transient: {
          ...state.transient,
          assistant: {
            ...assistant,
            status: "applying",
            message: "Applying the confirmed assistant proposal…",
          },
          liveMessage: "Applying the confirmed assistant proposal.",
        },
      };
      break;
    }
    case "assistant/resolved": {
      const assistant = state.transient.assistant;
      if (
        typeof action.id !== "string" ||
        action.id.length === 0 ||
        !["applied", "rejected", "failed"].includes(action.outcome) ||
        typeof action.message !== "string" ||
        action.message.length > 500
      ) {
        throw new Error("Invalid assistant resolution.");
      }
      if (assistant.resolvedProposalIds.includes(action.id)) {
        throw new Error(`Assistant proposal ${action.id} is already settled.`);
      }
      next = {
        ...state,
        transient: {
          ...state.transient,
          dialog: "none",
          assistant: {
            ...assistant,
            status: action.outcome,
            activeProposalId: null,
            resolvedProposalIds: [
              ...assistant.resolvedProposalIds,
              action.id,
            ].slice(-MAX_RESOLVED_PROPOSALS),
            message: action.message,
          },
          liveMessage: action.message,
        },
      };
      break;
    }
    case "dialog/opened":
      if (action.dialog !== "capabilities" && action.dialog !== "assistant") {
        throw new Error("Invalid Studio dialog.");
      }
      next = { ...state, transient: { ...state.transient, dialog: action.dialog } };
      break;
    case "dialog/closed":
      next = { ...state, transient: { ...state.transient, dialog: "none" } };
      break;
    case "host/connected":
      if (!validCapabilitySnapshot(action.capabilities)) {
        throw new Error("Invalid Studio capability snapshot.");
      }
      next = {
        ...state,
        transient: {
          ...state.transient,
          connection: "ready",
          capabilities: action.capabilities,
          liveMessage: "Studio capabilities discovered.",
        },
      };
      break;
    case "host/unavailable":
      if (typeof action.message !== "string" || action.message.length > 500) {
        throw new Error("Invalid Studio host message.");
      }
      next = {
        ...state,
        transient: {
          ...state.transient,
          connection: "unavailable",
          capabilities: undefined,
          setup: {
            status: "unavailable",
            reports: [],
            message: action.message,
          },
          liveMessage: action.message,
        },
      };
      break;
    case "setup/checking":
      next = {
        ...state,
        transient: {
          ...state.transient,
          setup: {
            status: "checking",
            reports: state.transient.setup.reports,
            message: "Checking each configured server.",
          },
          liveMessage: "Checking Studio setup.",
        },
      };
      break;
    case "setup/checked":
      if (
        !Array.isArray(action.reports) ||
        action.reports.length !== SERVER_IDS.length ||
        !SERVER_IDS.every((server) =>
          action.reports.filter((report) => report.server === server).length === 1
        )
      ) {
        throw new Error("Invalid Studio setup reports.");
      }
      next = {
        ...state,
        transient: {
          ...state.transient,
          setup: {
            status: "complete",
            reports: action.reports,
            message: "All configured servers were checked independently.",
          },
          liveMessage: "Studio setup checked.",
        },
      };
      break;
    case "library/added": {
      if (
        !Array.isArray(action.references) ||
        !action.references.every(validScoreReference)
      ) {
        throw new Error("Invalid score library reference.");
      }
      const scores = uniqueScores([
        ...state.transient.library.scores,
        ...action.references,
      ]);
      next = {
        ...state,
        transient: {
          ...state.transient,
          library: { ...state.transient.library, scores },
          liveMessage:
            action.references.length === 0
              ? "No score was added to the library."
              : `${action.references.length} score${action.references.length === 1 ? "" : "s"} added to the library.`,
        },
      };
      break;
    }
    case "library/removed": {
      if (
        !Array.isArray(action.ids) ||
        action.ids.length > 1000 ||
        !action.ids.every((id) => typeof id === "string" && id.length > 0 && id.length <= 200)
      ) {
        throw new Error("Invalid removed score ids.");
      }
      const removed = new Set(action.ids);
      const active = state.preferences.activeScore;
      const activeRemoved = active !== null && removed.has(active.id);
      const counterpart = state.transient.library.counterpart;
      next = {
        ...state,
        preferences: {
          ...state.preferences,
          activeScore: activeRemoved ? null : active,
          selectedPart: activeRemoved ? null : state.preferences.selectedPart,
          selectedBars: activeRemoved ? null : state.preferences.selectedBars,
          recentScores: state.preferences.recentScores.filter(({ id }) => !removed.has(id)),
          resume: state.preferences.resume.filter(({ scoreId }) => !removed.has(scoreId)),
        },
        transient: {
          ...state.transient,
          outline: activeRemoved ? null : state.transient.outline,
          library: {
            scores: state.transient.library.scores.filter(({ id }) => !removed.has(id)),
            counterpart: counterpart !== null && removed.has(counterpart.id) ? null : counterpart,
          },
          liveMessage: `${action.ids.length} score${action.ids.length === 1 ? "" : "s"} deleted from the library.`,
        },
      };
      break;
    }
    case "score/selected": {
      if (!validScoreReference(action.reference)) {
        throw new Error("Invalid Studio score reference.");
      }
      const sameScore =
        state.preferences.activeScore?.id === action.reference.id ||
        state.preferences.activeScore?.lineage === action.reference.lineage;
      const recentScores = [
        action.reference,
        ...state.preferences.recentScores.filter(
          (reference) => reference.id !== action.reference.id,
        ),
      ].slice(0, MAX_RECENT_SCORES);
      next = {
        ...state,
        preferences: {
          ...state.preferences,
          activeScore: action.reference,
          recentScores,
          selectedPart: sameScore ? state.preferences.selectedPart : null,
          selectedBars: sameScore ? state.preferences.selectedBars : null,
          resume: updateResume(state.preferences.resume, action.reference.id, {}),
        },
        transient: {
          ...state.transient,
          outline:
            state.transient.outline?.scoreId === action.reference.id ? state.transient.outline : null,
          library: {
            ...state.transient.library,
            scores: uniqueScores([
              ...state.transient.library.scores,
              action.reference,
            ]),
            counterpart:
              state.transient.library.counterpart?.id === action.reference.id
                ? null
                : state.transient.library.counterpart,
          },
          liveMessage: `${action.reference.label ?? "Score"} selected.`,
        },
      };
      break;
    }
    case "score/part-selected": {
      if (
        (action.part !== null &&
          (typeof action.part !== "string" ||
            action.part.length === 0 ||
            action.part.length > 200)) ||
        state.preferences.activeScore === null
      ) {
        throw new Error("Invalid Studio score part.");
      }
      const { outline } = state.transient;
      const partName =
        action.part === null || outline?.scoreId !== state.preferences.activeScore.id
          ? null
          : outline.parts.find(({ id }) => id === action.part)?.name ?? null;
      next = {
        ...state,
        preferences: {
          ...state.preferences,
          selectedPart: action.part,
          resume: updateResume(state.preferences.resume, state.preferences.activeScore.id, {
            part: action.part,
            partName,
          }),
        },
        transient: {
          ...state.transient,
          liveMessage:
            action.part === null
              ? "All score parts selected."
              : `Score part ${action.part} selected.`,
        },
      };
      break;
    }
    case "context/outlined": {
      const { outline } = action;
      if (!validOutline(outline)) throw new Error("Invalid Studio score outline.");
      if (outline.scoreId !== state.preferences.activeScore?.id) return state;
      const { selectedPart, selectedBars } = state.preferences;
      let part = selectedPart;
      if (outline.parts.length === 1) part = outline.parts[0]!.id;
      else if (part !== null && !outline.parts.some(({ id }) => id === part)) part = null;
      let bars = selectedBars;
      if (outline.bars !== null) {
        const normalized = normalizeBars(selectedBars, outline.bars);
        bars = normalized.ok ? normalized.bars : null;
      }
      // The resume entry only follows what the outline changed, so opening a score from the
      // library does not wipe the part and bars it remembers for "Continue".
      const entry = state.preferences.resume.find(({ scoreId }) => scoreId === outline.scoreId);
      const resumePart = part !== selectedPart ? part : entry?.part ?? null;
      next = {
        ...state,
        preferences: {
          ...state.preferences,
          selectedPart: part,
          selectedBars: bars,
          resume: updateResume(state.preferences.resume, outline.scoreId, {
            ...(part !== selectedPart ? { part } : {}),
            ...(sameBars(bars, selectedBars) ? {} : { bars }),
            partName:
              resumePart === null ? null : outline.parts.find(({ id }) => id === resumePart)?.name ?? null,
          }),
        },
        transient: { ...state.transient, outline },
      };
      break;
    }
    case "context/bars-selected": {
      if (
        state.preferences.activeScore === null ||
        (action.bars !== null && !validBarRange(action.bars))
      ) {
        throw new Error("Invalid Studio bar range.");
      }
      const { outline } = state.transient;
      const current = outline?.scoreId === state.preferences.activeScore.id ? outline : null;
      const normalized = normalizeBars(action.bars, current?.bars ?? null);
      if (!normalized.ok) throw new Error("Invalid Studio bar range.");
      next = {
        ...state,
        preferences: {
          ...state.preferences,
          selectedBars: normalized.bars,
          resume: updateResume(state.preferences.resume, state.preferences.activeScore.id, {
            bars: normalized.bars,
          }),
        },
        transient: {
          ...state.transient,
          liveMessage:
            normalized.bars === null
              ? "All bars selected."
              : `${barsPhrase(normalized.bars).replace(/^./, (c) => c.toUpperCase())} selected.`,
        },
      };
      break;
    }
    case "practice/tempo-set": {
      if (state.preferences.activeScore === null || !validTempo(action.tempo)) {
        throw new Error("Invalid Studio practice tempo.");
      }
      next = {
        ...state,
        preferences: {
          ...state.preferences,
          resume: updateResume(state.preferences.resume, state.preferences.activeScore.id, {
            tempo: action.tempo,
          }),
        },
      };
      break;
    }
    case "coach/take-recorded": {
      if (state.preferences.activeScore === null || !validTakeOnPitch(action.onPitch)) {
        throw new Error("Invalid Studio coach take.");
      }
      next = {
        ...state,
        preferences: {
          ...state.preferences,
          resume: updateResume(state.preferences.resume, state.preferences.activeScore.id, {
            takeOnPitch: action.onPitch,
          }),
        },
      };
      break;
    }
    case "counterpart/selected": {
      if (
        action.reference !== null &&
        !validScoreReference(action.reference)
      ) {
        throw new Error("Invalid comparison score reference.");
      }
      if (
        action.reference !== null &&
        action.reference.id === state.preferences.activeScore?.id
      ) {
        throw new Error("The comparison score must differ from the active score.");
      }
      next = {
        ...state,
        transient: {
          ...state.transient,
          library: {
            ...state.transient.library,
            counterpart: action.reference,
          },
          liveMessage:
            action.reference === null
              ? "Comparison score cleared."
              : `${action.reference.label ?? "Comparison score"} selected.`,
        },
      };
      break;
    }
    case "comparison/filter-toggled": {
      if (
        typeof action.category !== "string" ||
        action.category.length === 0 ||
        action.category.length > 80
      ) {
        throw new Error("Invalid comparison filter.");
      }
      const selected = new Set(state.preferences.comparisonFilters);
      if (!selected.delete(action.category)) selected.add(action.category);
      next = {
        ...state,
        preferences: {
          ...state.preferences,
          comparisonFilters: [...selected],
        },
        transient: {
          ...state.transient,
          liveMessage: `${action.category.replaceAll("_", " ").toLowerCase()} filter toggled.`,
        },
      };
      break;
    }
    case "comparison/filters-reconciled": {
      if (
        !Array.isArray(action.filters) ||
        action.filters.length > 24 ||
        !action.filters.every(
          (category) =>
            typeof category === "string" &&
            category.length > 0 &&
            category.length <= 80,
        )
      ) {
        throw new Error("Invalid comparison filters.");
      }
      const filters = [...new Set(action.filters)];
      next = {
        ...state,
        preferences: {
          ...state.preferences,
          comparisonFilters: filters,
        },
        transient: {
          ...state.transient,
          liveMessage: "Comparison filters updated for the current result.",
        },
      };
      break;
    }
    case "job/started": {
      if (
        typeof action.id !== "string" ||
        !action.id ||
        !Number.isSafeInteger(action.requestToken) ||
        action.requestToken <= 0 ||
        !isStudioWorkflow(action.workflow)
      ) {
        throw new Error("Invalid Studio job.");
      }
      if (state.transient.jobs[action.id]) throw new Error(`Studio job ${action.id} already exists.`);
      const job: StudioJob = {
        id: action.id,
        requestToken: action.requestToken,
        workflow: action.workflow,
        status: "queued",
      };
      next = {
        ...state,
        transient: {
          ...state.transient,
          jobs: { ...state.transient.jobs, [job.id]: job },
          liveMessage: `${workflowLabel(job.workflow)} job queued.`,
        },
      };
      break;
    }
    case "job/progress": {
      const job = currentJob(state.transient.jobs, action.id, action.requestToken);
      if (!enumMember(JOB_PROGRESS, action.status)) {
        throw new Error("Invalid Studio job progress.");
      }
      const updated = { ...job, status: action.status };
      next = {
        ...state,
        transient: {
          ...state.transient,
          jobs: { ...state.transient.jobs, [job.id]: updated },
          liveMessage: `${workflowLabel(job.workflow)} job ${action.status}.`,
        },
      };
      break;
    }
    case "job/result": {
      const job = currentJob(state.transient.jobs, action.id, action.requestToken);
      if (!enumMember(JOB_OUTCOMES, action.outcome)) {
        throw new Error("Invalid Studio job outcome.");
      }
      const updated = { ...job, status: action.outcome };
      next = {
        ...state,
        transient: {
          ...state.transient,
          jobs: { ...state.transient.jobs, [job.id]: updated },
          liveMessage: `${workflowLabel(job.workflow)} job ${action.outcome}.`,
        },
      };
      break;
    }
    case "job/canceled": {
      const job = currentJob(state.transient.jobs, action.id, action.requestToken);
      const updated = { ...job, status: "canceled" as const };
      next = {
        ...state,
        transient: {
          ...state.transient,
          jobs: { ...state.transient.jobs, [job.id]: updated },
          liveMessage: `${workflowLabel(job.workflow)} job canceled.`,
        },
      };
      break;
    }
    default:
      throw new Error(`Unknown Studio action: ${(action as { type: string }).type}`);
  }

  assertStudioState(next);
  return next;
}

const LEGACY_SCHEMA_VERSIONS = new Set<unknown>([2, 3, 4, 5, 6]);

function envelope(preferences: StudioPreferences): PersistedPreferences {
  return { format: PREFERENCE_FORMAT, schemaVersion: PREFERENCE_SCHEMA_VERSION, preferences };
}

export function migratePersistedPreferences(value: unknown): PersistedPreferences {
  if (!record(value)) throw new Error("Unsupported Studio preferences schema.");
  if (
    "schemaVersion" in value &&
    !LEGACY_SCHEMA_VERSIONS.has(value.schemaVersion) &&
    value.schemaVersion !== PREFERENCE_SCHEMA_VERSION
  ) {
    throw new Error("Unsupported Studio preferences schema.");
  }
  if (value.format === "kannel-rehearsal-studio" && value.version === 1) {
    if (!isStudioWorkflow(value.mode) || typeof value.chatOpen !== "boolean") {
      throw new Error("Invalid Studio preferences.");
    }
    return envelope({
      activeWorkflow: value.mode,
      assistantOpen: value.chatOpen,
      activeScore: null,
      recentScores: [],
      selectedPart: null,
      selectedBars: null,
      comparisonFilters: [],
      resume: [],
    });
  }
  if (
    value.format !== PREFERENCE_FORMAT ||
    (!LEGACY_SCHEMA_VERSIONS.has(value.schemaVersion) &&
      value.schemaVersion !== PREFERENCE_SCHEMA_VERSION)
  ) {
    throw new Error("Invalid Studio preferences.");
  }
  if (value.schemaVersion === 2) {
    const old = value.preferences;
    if (
      !record(old) ||
      !isStudioWorkflow(old.activeWorkflow) ||
      typeof old.assistantOpen !== "boolean"
    ) {
      throw new Error("Invalid Studio preferences.");
    }
    return envelope({
      activeWorkflow: old.activeWorkflow,
      assistantOpen: old.assistantOpen,
      activeScore: null,
      recentScores: [],
      selectedPart: null,
      selectedBars: null,
      comparisonFilters: [],
      resume: [],
    });
  }
  if (value.schemaVersion === 3) {
    const old = value.preferences;
    if (
      !record(old) ||
      !isStudioWorkflow(old.activeWorkflow) ||
      typeof old.assistantOpen !== "boolean" ||
      (old.activeScore !== null && !validScoreReference(old.activeScore)) ||
      !Array.isArray(old.recentScores) ||
      old.recentScores.length > MAX_RECENT_SCORES ||
      !old.recentScores.every(validScoreReference) ||
      (old.selectedPart !== null &&
        (typeof old.selectedPart !== "string" ||
          old.selectedPart.length === 0 ||
          old.selectedPart.length > 200))
    ) {
      throw new Error("Invalid Studio preferences.");
    }
    return envelope({
      activeWorkflow: old.activeWorkflow,
      assistantOpen: old.assistantOpen,
      activeScore: old.activeScore,
      recentScores: [...old.recentScores],
      selectedPart: old.selectedPart,
      selectedBars: null,
      comparisonFilters: [],
      resume: seededResume({ ...old, selectedBars: null }),
    });
  }
  if (value.schemaVersion === 4 || value.schemaVersion === 5) {
    const old = value.preferences;
    if (!record(old)) throw new Error("Invalid Studio preferences.");
    const upgraded = {
      ...old,
      selectedBars: value.schemaVersion === 4 ? null : old.selectedBars,
      resume: [],
    };
    // Validate before seeding so a malformed part or bar range is rejected, not carried over.
    if (!validPreferences(upgraded)) throw new Error("Invalid Studio preferences.");
    return envelope({
      activeWorkflow: upgraded.activeWorkflow,
      assistantOpen: upgraded.assistantOpen,
      activeScore: upgraded.activeScore,
      recentScores: [...upgraded.recentScores],
      selectedPart: upgraded.selectedPart,
      selectedBars: upgraded.selectedBars === null ? null : [...upgraded.selectedBars],
      comparisonFilters: [...upgraded.comparisonFilters],
      resume: seededResume(upgraded),
    });
  }
  if (value.schemaVersion === 6) {
    const old = value.preferences;
    if (!record(old) || !Array.isArray(old.resume)) throw new Error("Invalid Studio preferences.");
    return migratePersistedPreferences({
      ...value,
      schemaVersion: PREFERENCE_SCHEMA_VERSION,
      preferences: { ...old, resume: old.resume.map(v6Resume) },
    });
  }
  if (!validPreferences(value.preferences)) {
    throw new Error("Invalid Studio preferences.");
  }
  return envelope({
    activeWorkflow: value.preferences.activeWorkflow,
    assistantOpen: value.preferences.assistantOpen,
    activeScore: value.preferences.activeScore,
    recentScores: [...value.preferences.recentScores],
    selectedPart: value.preferences.selectedPart,
    selectedBars: value.preferences.selectedBars === null ? null : [...value.preferences.selectedBars],
    comparisonFilters: [...value.preferences.comparisonFilters],
    resume: value.preferences.resume.map((item) => ({
      ...item,
      bars: item.bars === null ? null : [...item.bars],
    })),
  });
}

export function persistedPreferences(state: StudioState): PersistedPreferences {
  assertStudioState(state);
  return {
    format: PREFERENCE_FORMAT,
    schemaVersion: PREFERENCE_SCHEMA_VERSION,
    preferences: {
      activeWorkflow: state.preferences.activeWorkflow,
      assistantOpen: state.preferences.assistantOpen,
      activeScore: state.preferences.activeScore,
      recentScores: [...state.preferences.recentScores],
      selectedPart: state.preferences.selectedPart,
      selectedBars: state.preferences.selectedBars === null ? null : [...state.preferences.selectedBars],
      comparisonFilters: [...state.preferences.comparisonFilters],
      resume: state.preferences.resume.map((item) => ({
        ...item,
        bars: item.bars === null ? null : [...item.bars],
      })),
    },
  };
}

export class LocalPreferenceStore implements PreferenceStore {
  constructor(
    private readonly storage: Pick<Storage, "getItem" | "setItem">,
    private readonly key = "kannel-rehearsal-studio.preferences",
  ) {}

  load(): PreferenceLoadOutcome {
    let stored: string | null;
    try {
      stored = this.storage.getItem(this.key);
    } catch {
      return { status: "unavailable" };
    }
    return stored === null
      ? { status: "empty" }
      : { status: "loaded", value: JSON.parse(stored) };
  }

  save(state: StudioState): PreferenceSaveOutcome {
    const stored = JSON.stringify(persistedPreferences(state));
    try {
      this.storage.setItem(this.key, stored);
      return { status: "saved" };
    } catch {
      return { status: "unavailable" };
    }
  }
}

/**
 * "library" stays a valid stored or requested value (old preferences, hosts asking for it) but has
 * no tab any more: the library rail and the Scores dropdown are the library navigation.
 */
export function shownWorkflow(workflow: StudioWorkflow): Exclude<StudioWorkflow, "library"> {
  return workflow === "library" ? "practice" : workflow;
}

export function workflowLabel(workflow: StudioWorkflow): string {
  return `${workflow.slice(0, 1).toUpperCase()}${workflow.slice(1)}`;
}
