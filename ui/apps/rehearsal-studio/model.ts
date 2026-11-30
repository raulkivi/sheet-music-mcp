import type {
  Availability,
  CapabilitySnapshot,
} from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import { SERVER_IDS } from "@sheet-music-mcp/ui-kit/studio/serverInventory";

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

export type StudioWorkflow = (typeof STUDIO_WORKFLOWS)[number];
export type JobStatus = "queued" | "running" | "succeeded" | "partial" | "failed" | "canceled";

export interface StudioPreferences {
  activeWorkflow: StudioWorkflow;
  assistantOpen: boolean;
}

export interface StudioJob {
  id: string;
  requestToken: number;
  workflow: StudioWorkflow;
  status: JobStatus;
}

export interface StudioTransientState {
  connection: "connecting" | "ready" | "unavailable";
  capabilities: CapabilitySnapshot | undefined;
  jobs: Readonly<Record<string, StudioJob>>;
  dialog: "none" | "capabilities";
  liveMessage: string;
}

export interface StudioState {
  preferences: StudioPreferences;
  transient: StudioTransientState;
}

export type StudioAction =
  | { type: "workflow/selected"; workflow: StudioWorkflow }
  | { type: "assistant/toggled" }
  | { type: "dialog/opened"; dialog: "capabilities" }
  | { type: "dialog/closed" }
  | { type: "host/connected"; capabilities: CapabilitySnapshot }
  | { type: "host/unavailable"; message: string }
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
  schemaVersion: 2;
  preferences: StudioPreferences;
}

const PREFERENCE_FORMAT = "kannel-rehearsal-studio-preferences";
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
const DIALOGS = new Set<StudioTransientState["dialog"]>(["none", "capabilities"]);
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

function validPreferences(value: unknown): value is StudioPreferences {
  return (
    record(value) &&
    isStudioWorkflow(value.activeWorkflow) &&
    typeof value.assistantOpen === "boolean"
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
          status.features.every((feature) => typeof feature === "string")))
    );
  });
}

function validTransient(value: unknown): value is StudioTransientState {
  if (!record(value)) return false;
  if (
    !enumMember(CONNECTION_STATUSES, value.connection) ||
    !record(value.jobs) ||
    Object.entries(value.jobs).some(([id, job]) => !validJob(job) || job.id !== id) ||
    !enumMember(DIALOGS, value.dialog) ||
    typeof value.liveMessage !== "string" ||
    value.liveMessage.length > 500
  ) {
    return false;
  }
  if (value.connection === "ready") return validCapabilitySnapshot(value.capabilities);
  return value.capabilities === undefined;
}

export function isStudioState(value: unknown): value is StudioState {
  return record(value) && validPreferences(value.preferences) && validTransient(value.transient);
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
    },
    transient: {
      connection: "connecting",
      capabilities: undefined,
      jobs: {},
      dialog: "none",
      liveMessage: "Connecting to the Studio host.",
    },
  };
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
    case "dialog/opened":
      if (action.dialog !== "capabilities") throw new Error("Invalid Studio dialog.");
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
          liveMessage: action.message,
        },
      };
      break;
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

export function migratePersistedPreferences(value: unknown): PersistedPreferences {
  if (!record(value)) throw new Error("Unsupported Studio preferences schema.");
  if ("schemaVersion" in value && value.schemaVersion !== 2) {
    throw new Error("Unsupported Studio preferences schema.");
  }
  if (value.format === "kannel-rehearsal-studio" && value.version === 1) {
    if (!isStudioWorkflow(value.mode) || typeof value.chatOpen !== "boolean") {
      throw new Error("Invalid Studio preferences.");
    }
    const preferences: StudioPreferences = {
      activeWorkflow: value.mode,
      assistantOpen: value.chatOpen,
    };
    return { format: PREFERENCE_FORMAT, schemaVersion: 2, preferences };
  }
  if (value.format !== PREFERENCE_FORMAT || value.schemaVersion !== 2 || !validPreferences(value.preferences)) {
    throw new Error("Invalid Studio preferences.");
  }
  return {
    format: PREFERENCE_FORMAT,
    schemaVersion: 2,
    preferences: {
      activeWorkflow: value.preferences.activeWorkflow,
      assistantOpen: value.preferences.assistantOpen,
    },
  };
}

export function persistedPreferences(state: StudioState): PersistedPreferences {
  assertStudioState(state);
  return {
    format: PREFERENCE_FORMAT,
    schemaVersion: 2,
    preferences: {
      activeWorkflow: state.preferences.activeWorkflow,
      assistantOpen: state.preferences.assistantOpen,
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

export function workflowLabel(workflow: StudioWorkflow): string {
  return `${workflow.slice(0, 1).toUpperCase()}${workflow.slice(1)}`;
}
