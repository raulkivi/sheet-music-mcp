// What each visible Phase 2 Studio control does: stays in the host, calls existing server tools,
// asks the assistant, or is explicitly unsupported with a recorded gap. ui/test/studio-contracts.test.ts
// keeps the controls in step with the Phase 2 mock-up.

import type { AssistantRequest, CapabilitySnapshot, StudioHost } from "./StudioHost.ts";
import { findTool, type ServerId } from "./serverInventory.ts";

/** Every Studio action: the mock-up reducer's actions plus the controls it handles in place. */
export const STUDIO_ACTION_IDS = [
  "set_mode",
  "set_library_open",
  "select_score",
  "continue_score",
  "resume",
  "select_voice",
  "set_chat_open",
  "set_theme",
  "toggle_fullscreen",
  "toggle_suggestion",
  "fill_prompt",
  "skip_to_content",
  "set_viewport",
  "open_profile",
  "set_playing",
  "restart_playback",
  "set_progress",
  "set_loop",
  "toggle_loop",
  "toggle_count_in",
  "set_mix_mode",
  "set_tempo",
  "set_score_page",
  "set_zoom",
  "save_score",
  "set_import_source",
  "browse_import",
  "run_import",
  "locate",
  "set_issue",
  "resolve_issue",
  "accept_recognition",
  "rerun_recognition",
  "open_report",
  "prepare_export",
  "download_export",
  "toggle_coaching",
  "start_take",
  "stop_take",
  "toggle_cents_help",
  "coach_finding_action",
  "ask_kratt",
  "pick_mark",
  "dismiss_persistence_notice",
  "validate_edit",
  "set_editor_view",
  "reject_edit",
  "apply_edit",
  "toggle_hunk",
  "toggle_diff_filter",
  "select_diff",
  "set_setup_scenario",
  "fix_setup",
  "run_setup",
  "apply_suggestion",
  "send_message",
  "ask_revise",
  "explain",
] as const;
export type StudioActionId = (typeof STUDIO_ACTION_IDS)[number];

export function isStudioActionId(value: string): value is StudioActionId {
  return (STUDIO_ACTION_IDS as readonly string[]).includes(value);
}

/** The known gaps between the Phase 2 Studio and the existing servers. */
export const GAP_IDS = ["prototype-preview", "setup-repair", "accounts"] as const;
export type GapId = (typeof GAP_IDS)[number];

/**
 * "phase2-required": the Studio ships with a weaker fallback until a server adds the proposed tools.
 * "degraded": the control stays visible and says why it cannot run. "follow-up": out of Phase 2.
 */
export type GapClassification = "phase2-required" | "degraded" | "follow-up";

/** A tool a server would have to add to close a gap; a proposal, not an existing tool. */
export interface ProposedTool {
  server: ServerId;
  name: string;
  required: readonly string[];
  optional?: readonly string[];
  results?: readonly string[];
}

export interface CapabilityGap {
  classification: GapClassification;
  reason: { code: string; message: string };
  proposal?: readonly ProposedTool[];
}

export const CAPABILITY_GAPS: Readonly<Record<GapId, CapabilityGap>> = {
  "prototype-preview": {
    classification: "degraded",
    reason: {
      code: "PROTOTYPE_ONLY",
      message: "This switch previews mock-up states. The Studio follows the real panel size and the real setup checks.",
    },
  },
  "setup-repair": {
    classification: "follow-up",
    reason: {
      code: "NO_REPAIR_TOOL",
      message: "health_check reports what is missing, but no server can install or repair itself. Follow the check's fix steps.",
    },
  },
  accounts: {
    classification: "follow-up",
    reason: {
      code: "NO_ACCOUNT_MODEL",
      message: "The Studio has no user accounts or profiles; it runs as the editor's user and keeps nothing per person.",
    },
  },
};

/** One tool call of a server-backed action, in the order the Studio makes them. */
export interface ToolStep {
  server: ServerId;
  tool: string;
}

/** An optional server feature an outcome needs, such as the Audiveris engine. */
export interface FeatureRequirement {
  server: ServerId;
  feature: string;
}

/** The StudioHost methods a host action may call besides invoke and ask. */
export type HostMethod = Extract<keyof StudioHost, "discover" | "read" | "deliver" | "importFiles">;

/** Studio state only, or the named StudioHost method; never a server tool. */
export type HostActionOutcome = { kind: "host"; uses?: HostMethod };
/** Calls existing server tools; the gaps name known limits of the result. */
export type ToolActionOutcome = {
  kind: "tool";
  steps: readonly ToolStep[];
  requires?: readonly FeatureRequirement[];
  gaps?: readonly GapId[];
};
export type ActionStep = HostActionOutcome | ToolActionOutcome;

export type ActionOutcome =
  | ActionStep
  /** One ordered workflow spanning local/server preparation and a later host operation. */
  | { kind: "compound"; steps: readonly ActionStep[] }
  /** A StudioHost.ask request of the given kind. */
  | { kind: "assistant"; request: AssistantRequest["kind"] }
  /** Visible but unavailable, for the gap's reason. */
  | { kind: "unsupported"; gap: GapId };

/** One outcome, or one per variant when the outcome depends on a choice such as the export format. */
export type ActionContract = ActionOutcome | { variants: Readonly<Record<string, ActionOutcome>> };

const HOST: ActionOutcome = { kind: "host" };
const IMPORT_FILES: ActionOutcome = { kind: "host", uses: "importFiles" };
const DELIVER: HostActionOutcome = { kind: "host", uses: "deliver" };
const unsupported = (gap: GapId): ActionOutcome => ({ kind: "unsupported", gap });
const tools = (server: ServerId, ...names: string[]): ToolStep[] => names.map((tool) => ({ server, tool }));

/** A practice track: synthesize once per settings change, then read the audio in chunks. */
const PRACTICE_TRACK: ActionOutcome = { kind: "tool", steps: tools("synth-mcp", "synthesize", "read_audio_chunk") };
const RECOGNIZE: ToolStep[] = tools(
  "omr-mcp",
  "start_recognition",
  "get_recognition_job",
  "get_recognized_score",
);

/** Page images and PDF handouts start the same job; PDF needs omr-mcp's optional `pdf` feature. */
const PDF_IMPORT: ActionOutcome = {
  kind: "tool",
  steps: [...RECOGNIZE, ...tools("omr-mcp", "get_source_preview")],
  requires: [{ server: "omr-mcp", feature: "pdf" }],
};

export const PHASE2_ACTIONS: Readonly<Record<StudioActionId, ActionContract>> = {
  set_mode: HOST,
  set_library_open: HOST,
  select_score: HOST,
  // Studio.continueScore: restores the remembered part, bars and speed, then opens Practice.
  continue_score: HOST,
  // A page (re)opening: Kratt closed, a running take ended. The Studio starts from its stored preferences.
  resume: HOST,
  select_voice: PRACTICE_TRACK,
  set_chat_open: HOST,
  set_theme: HOST,
  toggle_fullscreen: HOST,
  toggle_suggestion: HOST,
  fill_prompt: HOST,
  skip_to_content: HOST,
  set_viewport: unsupported("prototype-preview"),
  open_profile: unsupported("accounts"),
  set_playing: {
    variants: {
      prepared: HOST,
      unprepared: PRACTICE_TRACK,
    },
  },
  restart_playback: HOST,
  set_progress: HOST,
  set_loop: HOST,
  toggle_loop: HOST,
  toggle_count_in: PRACTICE_TRACK,
  set_mix_mode: PRACTICE_TRACK,
  set_tempo: HOST,
  set_score_page: HOST,
  set_zoom: HOST,
  save_score: { kind: "compound", steps: [{ kind: "tool", steps: tools("render-mcp", "render_page_svg") }, DELIVER] },
  set_import_source: {
    variants: {
      photo: HOST,
      pdf: PDF_IMPORT,
      musicxml: HOST,
    },
  },
  browse_import: IMPORT_FILES,
  run_import: {
    variants: {
      photo: { kind: "tool", steps: [...RECOGNIZE, ...tools("omr-mcp", "get_source_preview")] },
      pdf: PDF_IMPORT,
      musicxml: IMPORT_FILES,
    },
  },
  locate: HOST,
  set_issue: HOST,
  resolve_issue: HOST,
  accept_recognition: { kind: "tool", steps: tools("omr-mcp", "get_recognized_score") },
  rerun_recognition: {
    variants: {
      oemer: { kind: "tool", steps: RECOGNIZE },
      audiveris: {
        kind: "tool",
        steps: RECOGNIZE,
        requires: [{ server: "omr-mcp", feature: "engine:audiveris" }],
      },
    },
  },
  open_report: { kind: "tool", steps: tools("comparer-mcp", "compare_scores") },
  prepare_export: {
    variants: {
      pdf: { kind: "tool", steps: tools("render-mcp", "get_pdf", "read_pdf_chunk") },
      musicxml: HOST,
      // get_diff_scores returns both annotated scores inline; export_diff_scores would return paths.
      annotated: { kind: "tool", steps: tools("comparer-mcp", "compare_scores", "get_diff_scores") },
      audio: PRACTICE_TRACK,
    },
  },
  download_export: { kind: "host", uses: "deliver" },
  toggle_coaching: {
    variants: {
      start_practice: { kind: "tool", steps: tools("pitch-mcp", "start_practice") },
      start_monitoring: { kind: "tool", steps: tools("pitch-mcp", "start_monitoring") },
      push_audio_chunk: { kind: "tool", steps: tools("pitch-mcp", "push_audio_chunk") },
      get_current_position: { kind: "tool", steps: tools("pitch-mcp", "get_current_position") },
      stop_monitoring: { kind: "tool", steps: tools("pitch-mcp", "stop_monitoring") },
    },
  },
  // The Canvas's one Coach button: start a take (the Studio's capability key is toggle_coaching).
  start_take: {
    variants: {
      start_practice: { kind: "tool", steps: tools("pitch-mcp", "start_practice") },
      start_monitoring: { kind: "tool", steps: tools("pitch-mcp", "start_monitoring") },
      push_audio_chunk: { kind: "tool", steps: tools("pitch-mcp", "push_audio_chunk") },
      get_current_position: { kind: "tool", steps: tools("pitch-mcp", "get_current_position") },
    },
  },
  stop_take: { kind: "tool", steps: tools("pitch-mcp", "stop_monitoring") },
  toggle_cents_help: HOST,
  // A finding's Loop or Slow: Practice on its bars, slowed for Slow.
  coach_finding_action: HOST,
  // Opens Kratt with a suggested question in its composer; the singer sends it.
  ask_kratt: HOST,
  // A note picked on the score selects its finding and says what was sung (coachScoreSync).
  pick_mark: HOST,
  dismiss_persistence_notice: HOST,
  validate_edit: { kind: "tool", steps: tools("musicxml-abc-mcp", "validate_abc") },
  set_editor_view: HOST,
  reject_edit: HOST,
  apply_edit: {
    kind: "tool",
    steps: tools(
      "musicxml-abc-mcp",
      "musicxml_to_abc",
      "validate_abc",
      "apply_abc_edit",
    ),
  },
  toggle_hunk: HOST,
  toggle_diff_filter: HOST,
  select_diff: HOST,
  set_setup_scenario: unsupported("prototype-preview"),
  fix_setup: unsupported("setup-repair"),
  run_setup: { kind: "host", uses: "discover" },
  apply_suggestion: HOST,
  send_message: { kind: "assistant", request: "chat" },
  ask_revise: { kind: "assistant", request: "revise" },
  explain: { kind: "assistant", request: "explain" },
};

/** A visible control and the action it runs; `variant` fixes the variant a control always uses. */
export interface ControlBinding {
  action: StudioActionId;
  variant?: string;
  /** The control performs delivery itself after its action prepares an artifact. */
  deliver?: boolean;
}

/**
 * Every interactive control in the Phase 2 mock-up: its data-action, "#id" for form fields,
 * "[data-prompt]" for suggested prompts and "key:..." for keyboard shortcuts.
 */
export const PHASE2_CONTROLS: Readonly<Record<string, ControlBinding>> = {
  accept: { action: "accept_recognition" },
  apply: { action: "apply_suggestion" },
  "apply-edit": { action: "apply_edit" },
  "ask-revise": { action: "ask_revise" },
  "browse-import": { action: "browse_import" },
  "chat-close": { action: "set_chat_open" },
  "chat-toggle": { action: "set_chat_open" },
  "cents-help": { action: "toggle_cents_help" },
  "coach-start": { action: "start_take" },
  "coach-stop": { action: "stop_take" },
  "continue-score": { action: "continue_score" },
  "dismiss-persistence": { action: "dismiss_persistence_notice" },
  "ask-kratt": { action: "ask_kratt" },
  "finding-action": { action: "coach_finding_action" },
  "pick-mark": { action: "pick_mark" },
  "diff-filter": { action: "toggle_diff_filter" },
  "download-export": { action: "download_export" },
  "editor-view": { action: "set_editor_view" },
  explain: { action: "explain" },
  "fix-setup": { action: "fix_setup" },
  fullscreen: { action: "toggle_fullscreen" },
  "import-source": { action: "set_import_source" },
  "library-close": { action: "set_library_open" },
  "library-toggle": { action: "set_library_open" },
  locate: { action: "locate" },
  "mix-mode": { action: "set_mix_mode" },
  mode: { action: "set_mode" },
  play: { action: "set_playing" },
  "prepare-export": { action: "prepare_export" },
  "recognition-engine": { action: "rerun_recognition" },
  "reject-edit": { action: "reject_edit" },
  report: { action: "open_report" },
  rerun: { action: "rerun_recognition" },
  "resolve-issue": { action: "resolve_issue" },
  restart: { action: "restart_playback" },
  "run-import": { action: "run_import" },
  "run-setup": { action: "run_setup" },
  "save-recognized": { action: "prepare_export", variant: "musicxml", deliver: true },
  "save-score": { action: "save_score" },
  "score-page": { action: "set_score_page" },
  seek: { action: "set_progress" },
  "select-diff": { action: "select_diff" },
  "select-score": { action: "select_score" },
  "setup-scenario": { action: "set_setup_scenario" },
  "tempo-preset": { action: "set_tempo" },
  theme: { action: "set_theme" },
  "toggle-count-in": { action: "toggle_count_in" },
  "toggle-hunk": { action: "toggle_hunk" },
  "toggle-loop": { action: "toggle_loop" },
  "toggle-suggestion": { action: "toggle_suggestion" },
  "validate-edit": { action: "validate_edit" },
  viewport: { action: "set_viewport" },
  voice: { action: "select_voice" },
  zoom: { action: "set_zoom" },
  "#tempo": { action: "set_tempo" },
  "#loop-start": { action: "set_loop" },
  "#loop-end": { action: "set_loop" },
  "#chat-form": { action: "send_message" },
  "[data-prompt]": { action: "fill_prompt" },
  profile: { action: "open_profile" },
  "skip-link": { action: "skip_to_content" },
  "key:mode-tabs": { action: "set_mode" },
  "key:space": { action: "set_playing" },
  "key:l": { action: "toggle_loop" },
  "key:escape": { action: "set_library_open" },
};

/** The outcome of an action, or undefined for an unknown action or a missing or unknown variant. */
export function outcomeOf(action: string, variant?: string): ActionOutcome | undefined {
  if (!isStudioActionId(action)) return undefined;
  const contract = PHASE2_ACTIONS[action];
  if (!("variants" in contract)) return contract;
  return variant === undefined ? undefined : contract.variants[variant];
}

/**
 * The outcomes a control can lead to: the one for its fixed or given variant (matched
 * case-insensitively), every variant's when the choice comes from elsewhere, none for an
 * unknown control.
 */
export function controlOutcomes(control: string, value?: string): ActionOutcome[] {
  const binding = PHASE2_CONTROLS[control];
  if (binding === undefined) return [];
  const contract = PHASE2_ACTIONS[binding.action];
  let prepared: ActionOutcome[];
  if (!("variants" in contract)) {
    prepared = [contract];
  } else {
    const variant = binding.variant ?? value?.toLowerCase();
    prepared =
      variant === undefined
        ? Object.values(contract.variants)
        : [contract.variants[variant]].filter((outcome): outcome is ActionOutcome => outcome !== undefined);
  }
  if (binding.deliver !== true) return prepared;
  return prepared.map((outcome) => appendDelivery(outcome));
}

function appendDelivery(outcome: ActionOutcome): ActionOutcome {
  if (outcome.kind === "compound") return { kind: "compound", steps: [...outcome.steps, DELIVER] };
  if (outcome.kind === "host" || outcome.kind === "tool") return { kind: "compound", steps: [outcome, DELIVER] };
  return outcome;
}

export interface CapabilityReason {
  code: string;
  message: string;
  gap?: GapId;
  server?: ServerId;
  tool?: string;
}

/**
 * Whether an action can run against a discovery snapshot. "unknown" means discovery has not
 * answered yet; a supported tool action lists the gaps that limit it.
 */
export type CapabilityResolution =
  | { capability: "supported"; gaps?: readonly GapId[] }
  | { capability: "unknown" }
  | { capability: "unsupported"; reason: CapabilityReason };

const UNKNOWN: CapabilityResolution = { capability: "unknown" };

function rejected(reason: CapabilityReason): CapabilityResolution {
  return { capability: "unsupported", reason };
}

function resolveTools(outcome: ToolActionOutcome, snapshot: CapabilitySnapshot): CapabilityResolution {
  for (const { server, tool } of outcome.steps) {
    const status = snapshot.servers[server];
    if (status.availability !== "reachable") {
      return rejected({ code: "SERVER_UNAVAILABLE", message: `${server} is ${status.availability.replace("_", " ")}.`, server });
    }
    if (status.readiness === "not_ready" || status.readiness === "unavailable") {
      return rejected({
        code: "SERVER_UNAVAILABLE",
        message: `${server} health is ${status.readiness.replace("_", " ")}.`,
        server,
      });
    }
    if (!status.tools.includes(tool) || findTool(server, tool) === undefined) {
      return rejected({ code: "TOOL_UNAVAILABLE", message: `${server} does not list ${tool}.`, server, tool });
    }
  }
  for (const { server, feature } of outcome.requires ?? []) {
    const features = snapshot.servers[server].features;
    if (features === undefined) return UNKNOWN;
    if (!features.includes(feature)) {
      return rejected({ code: "FEATURE_UNAVAILABLE", message: `${server} does not report ${feature}.`, server });
    }
  }
  return outcome.gaps === undefined || outcome.gaps.length === 0 ? { capability: "supported" } : { capability: "supported", gaps: outcome.gaps };
}

function resolveCompound(
  outcome: Extract<ActionOutcome, { kind: "compound" }>,
  snapshot?: CapabilitySnapshot,
): CapabilityResolution {
  const gaps = new Set<GapId>();
  for (const step of outcome.steps) {
    if (step.kind === "host") continue;
    if (snapshot === undefined) return UNKNOWN;
    const resolution = resolveTools(step, snapshot);
    if (resolution.capability !== "supported") return resolution;
    for (const gap of resolution.gaps ?? []) gaps.add(gap);
  }
  return gaps.size === 0 ? { capability: "supported" } : { capability: "supported", gaps: [...gaps] };
}

/** Resolves an action, and its variant when it has variants, against what discovery found. */
export function resolveCapability(action: StudioActionId, variant?: string, snapshot?: CapabilitySnapshot): CapabilityResolution {
  const contract = PHASE2_ACTIONS[action];
  const outcome = "variants" in contract ? (variant === undefined ? undefined : contract.variants[variant.toLowerCase()]) : contract;
  if (outcome === undefined) {
    const variants = "variants" in contract ? Object.keys(contract.variants).join(", ") : "";
    return rejected({ code: "UNKNOWN_VARIANT", message: `${action} needs one of: ${variants}.` });
  }
  switch (outcome.kind) {
    case "host":
      return { capability: "supported" };
    case "unsupported":
      return rejected({ ...CAPABILITY_GAPS[outcome.gap].reason, gap: outcome.gap });
    case "assistant":
      if (snapshot === undefined) return UNKNOWN;
      return snapshot.assistant === "reachable"
        ? { capability: "supported" }
        : rejected({ code: "ASSISTANT_UNAVAILABLE", message: `The assistant is ${snapshot.assistant.replace("_", " ")}.` });
    case "tool":
      return snapshot === undefined ? UNKNOWN : resolveTools(outcome, snapshot);
    case "compound":
      return resolveCompound(outcome, snapshot);
  }
}
