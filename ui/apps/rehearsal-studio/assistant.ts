import { formatPercent } from "@sheet-music-mcp/ui-kit/format";
import {
  resolveCapability,
  type CapabilityReason,
  type StudioActionId,
} from "@sheet-music-mcp/ui-kit/studio/capabilityMap";
import type {
  AssistantCapabilityRequirement,
  AssistantProposal,
  CapabilitySnapshot,
  ProposedAction,
} from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import {
  isStudioReference,
  leaksLocalPath,
  type StudioReference,
} from "@sheet-music-mcp/ui-kit/studio/references";

const SESSION_ID = /^[A-Za-z0-9][A-Za-z0-9:_-]{0,95}$/;
const PROPOSAL_ID = /^[A-Za-z0-9][A-Za-z0-9:._-]{0,127}$/;
const MAX_REPLY = 8_000;
const MAX_TEXT = 4_000;
const MAX_ABC = 65_536;
const MAX_PROPOSALS = 3;
const MAX_ACTIONS = 8;
const MAX_EVIDENCE = 8;
const MAX_CAPABILITIES = 16;
const MAX_CONTEXT = 1_024;
const MAX_TTL_MS = 24 * 60 * 60 * 1_000;

const ACTIONS = [
  "set_playing",
  "set_tempo",
  "set_loop",
  "select_voice",
  "apply_edit",
  "prepare_export",
  "download_export",
] as const;
const EXPORT_FORMATS = ["pdf", "musicxml", "annotated", "audio"] as const;
const PLAY_VARIANTS = ["prepared", "unprepared"] as const;
const REQUIREMENT_VARIANTS = [...PLAY_VARIANTS, ...EXPORT_FORMATS] as const;

type AssistantFailureCode =
  | "MALFORMED_PROPOSAL"
  | "UNKNOWN_ACTION"
  | "EXPIRED_PROPOSAL"
  | "SESSION_MISMATCH"
  | "STALE_CONTEXT"
  | "SCORE_MISMATCH"
  | "UNKNOWN_REFERENCE"
  | "UNKNOWN_PART"
  | "INVALID_ACTION"
  | "CAPABILITY_UNKNOWN"
  | "CAPABILITY_UNAVAILABLE";

export type AssistantReadResult =
  | { ok: true; reply: string; proposals: readonly AssistantProposal[] }
  | { ok: false; code: AssistantFailureCode; message: string };

export interface AssistantValidationContext {
  activeScore: StudioReference | null;
  counterpart: StudioReference | undefined;
  capabilities: CapabilitySnapshot | undefined;
  contextVersion: string;
  sessionId: string;
  evidence: readonly StudioReference[];
  partIds: readonly string[];
  practicePrepared: boolean;
  now: number;
}

export type AssistantValidation =
  | { ok: true }
  | {
      ok: false;
      code: AssistantFailureCode;
      message: string;
      reason?: CapabilityReason;
    };

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function exactKeys(
  value: Record<string, unknown>,
  required: readonly string[],
  optional: readonly string[] = [],
): boolean {
  const keys = Object.keys(value);
  return required.every((key) => Object.hasOwn(value, key)) &&
    keys.every((key) => required.includes(key) || optional.includes(key));
}

function text(value: unknown, max: number): value is string {
  return typeof value === "string" &&
    value.length > 0 &&
    value.length <= max &&
    !leaksLocalPath(value);
}

function sameReference(left: StudioReference, right: StudioReference): boolean {
  return left.id === right.id &&
    left.lineage === right.lineage &&
    left.version === right.version &&
    left.kind === right.kind;
}

function malformed(message: string): AssistantReadResult {
  return { ok: false, code: "MALFORMED_PROPOSAL", message };
}

function unknownAction(action: unknown): AssistantReadResult {
  return {
    ok: false,
    code: "UNKNOWN_ACTION",
    message: `The assistant proposed unknown action ${String(action)}.`,
  };
}

function readAction(value: unknown): ProposedAction | AssistantReadResult {
  if (!record(value) || typeof value.action !== "string") {
    return malformed("A proposed action must be an object.");
  }
  if (!(ACTIONS as readonly string[]).includes(value.action)) return unknownAction(value.action);
  const common = ["action", "params"];
  switch (value.action) {
    case "set_playing":
      if (
        !exactKeys(value, [...common, "variant"]) ||
        !(PLAY_VARIANTS as readonly string[]).includes(String(value.variant)) ||
        !record(value.params) ||
        !exactKeys(value.params, ["playing"]) ||
        typeof value.params.playing !== "boolean"
      ) {
        return malformed("The set_playing action has an invalid shape.");
      }
      return {
        action: "set_playing",
        variant: value.variant as "prepared" | "unprepared",
        params: { playing: value.params.playing },
      };
    case "set_tempo":
      if (
        !exactKeys(value, common) ||
        !record(value.params) ||
        !exactKeys(value.params, ["factor"]) ||
        typeof value.params.factor !== "number" ||
        !Number.isFinite(value.params.factor) ||
        value.params.factor < 0.25 ||
        value.params.factor > 4
      ) {
        return malformed("The set_tempo action needs a finite factor from 0.25 to 4.");
      }
      return { action: "set_tempo", params: { factor: value.params.factor } };
    case "set_loop":
      if (
        !exactKeys(value, common) ||
        !record(value.params) ||
        !exactKeys(value.params, ["enabled"]) ||
        typeof value.params.enabled !== "boolean"
      ) {
        return malformed("The set_loop action needs an enabled boolean.");
      }
      return { action: "set_loop", params: { enabled: value.params.enabled } };
    case "select_voice":
      if (
        !exactKeys(value, common) ||
        !record(value.params) ||
        !exactKeys(value.params, ["part"]) ||
        !text(value.params.part, 200)
      ) {
        return malformed("The select_voice action needs a bounded score part id.");
      }
      return { action: "select_voice", params: { part: value.params.part } };
    case "apply_edit":
      if (
        !exactKeys(value, common) ||
        !record(value.params) ||
        !exactKeys(value.params, ["part", "measures", "abc"]) ||
        !text(value.params.part, 200) ||
        !Array.isArray(value.params.measures) ||
        value.params.measures.length !== 2 ||
        !value.params.measures.every((bar) => Number.isSafeInteger(bar) && (bar as number) >= 0) ||
        (value.params.measures[0] as number) > (value.params.measures[1] as number) ||
        typeof value.params.abc !== "string" ||
        value.params.abc.length === 0 ||
        value.params.abc.length > MAX_ABC ||
        leaksLocalPath(value.params.abc)
      ) {
        return malformed("The apply_edit action needs a valid part, inclusive bar range and bounded ABC.");
      }
      return {
        action: "apply_edit",
        params: {
          part: value.params.part,
          measures: [
            value.params.measures[0] as number,
            value.params.measures[1] as number,
          ],
          abc: value.params.abc,
        },
      };
    case "prepare_export":
      if (
        !exactKeys(value, [...common, "variant"]) ||
        !(EXPORT_FORMATS as readonly string[]).includes(String(value.variant)) ||
        !record(value.params) ||
        !exactKeys(value.params, [])
      ) {
        return malformed("The prepare_export action needs a known format.");
      }
      return {
        action: "prepare_export",
        variant: value.variant as (typeof EXPORT_FORMATS)[number],
        params: {},
      };
    case "download_export":
      if (
        !exactKeys(value, common) ||
        !record(value.params) ||
        !exactKeys(value.params, [])
      ) {
        return malformed("The download_export action does not accept parameters.");
      }
      return { action: "download_export", params: {} };
    default:
      return unknownAction(value.action);
  }
}

function readRequirement(value: unknown): AssistantCapabilityRequirement | AssistantReadResult {
  if (!record(value) || !exactKeys(value, ["action"], ["variant"]) ||
      typeof value.action !== "string" ||
      !(ACTIONS as readonly string[]).includes(value.action)) {
    return typeof value === "object" && value !== null && "action" in value
      ? unknownAction((value as Record<string, unknown>).action)
      : malformed("A required capability must name a known action.");
  }
  if (
    value.variant !== undefined &&
    (
      typeof value.variant !== "string" ||
      !(REQUIREMENT_VARIANTS as readonly string[]).includes(value.variant as never)
    )
  ) {
    return malformed("A required capability has an unknown variant.");
  }
  return {
    action: value.action as AssistantCapabilityRequirement["action"],
    ...(value.variant === undefined
      ? {}
      : { variant: value.variant as AssistantCapabilityRequirement["variant"] }),
  };
}

function readProposal(value: unknown): AssistantProposal | AssistantReadResult {
  if (!record(value) || !exactKeys(value, [
    "schemaVersion",
    "id",
    "sessionId",
    "contextVersion",
    "score",
    "title",
    "explanation",
    "evidence",
    "actions",
    "requiredCapabilities",
    "expiresAt",
  ])) {
    return malformed("A proposal contains missing or unknown fields.");
  }
  if (
    value.schemaVersion !== 1 ||
    typeof value.id !== "string" ||
    !PROPOSAL_ID.test(value.id) ||
    typeof value.sessionId !== "string" ||
    !SESSION_ID.test(value.sessionId) ||
    typeof value.contextVersion !== "string" ||
    value.contextVersion.length === 0 ||
    value.contextVersion.length > MAX_CONTEXT ||
    !isStudioReference(value.score) ||
    value.score.kind !== "score" ||
    leaksLocalPath(value.score) ||
    !text(value.title, 160) ||
    !text(value.explanation, 2_000) ||
    typeof value.expiresAt !== "string" ||
    !Number.isFinite(Date.parse(value.expiresAt)) ||
    !Array.isArray(value.evidence) ||
    value.evidence.length === 0 ||
    value.evidence.length > MAX_EVIDENCE ||
    !value.evidence.every(isStudioReference) ||
    value.evidence.some(leaksLocalPath) ||
    !Array.isArray(value.actions) ||
    value.actions.length === 0 ||
    value.actions.length > MAX_ACTIONS ||
    !Array.isArray(value.requiredCapabilities) ||
    value.requiredCapabilities.length === 0 ||
    value.requiredCapabilities.length > MAX_CAPABILITIES
  ) {
    return malformed("A proposal contains an invalid identity, reference, text or collection.");
  }
  const actions: ProposedAction[] = [];
  for (const candidate of value.actions) {
    const action = readAction(candidate);
    if ("ok" in action) return action;
    actions.push(action);
  }
  const requirements: AssistantCapabilityRequirement[] = [];
  for (const candidate of value.requiredCapabilities) {
    const requirement = readRequirement(candidate);
    if ("ok" in requirement) return requirement;
    requirements.push(requirement);
  }
  return {
    schemaVersion: 1,
    id: value.id,
    sessionId: value.sessionId,
    contextVersion: value.contextVersion,
    score: value.score,
    title: value.title,
    explanation: value.explanation,
    evidence: value.evidence,
    actions,
    requiredCapabilities: requirements,
    expiresAt: value.expiresAt,
  };
}

/** Runtime parser for the untrusted result crossing StudioHost.ask. */
export function readAssistantReply(value: unknown): AssistantReadResult {
  if (
    !record(value) ||
    !exactKeys(value, ["reply", "proposals"]) ||
    !text(value.reply, MAX_REPLY) ||
    !Array.isArray(value.proposals) ||
    value.proposals.length > MAX_PROPOSALS
  ) {
    return malformed("The assistant returned a malformed reply.");
  }
  const proposals: AssistantProposal[] = [];
  const ids = new Set<string>();
  for (const candidate of value.proposals) {
    const proposal = readProposal(candidate);
    if ("ok" in proposal) return proposal;
    if (ids.has(proposal.id)) return malformed("The assistant repeated a proposal id in one reply.");
    ids.add(proposal.id);
    proposals.push(proposal);
  }
  return { ok: true, reply: value.reply, proposals };
}

function requirementFor(action: ProposedAction): AssistantCapabilityRequirement {
  return {
    action: action.action,
    ...("variant" in action ? { variant: action.variant } : {}),
  };
}

function sameRequirements(
  left: readonly AssistantCapabilityRequirement[],
  right: readonly AssistantCapabilityRequirement[],
): boolean {
  return left.length === right.length &&
    left.every((item, index) =>
      item.action === right[index]?.action &&
      item.variant === right[index]?.variant
    );
}

function failure(code: AssistantFailureCode, message: string, reason?: CapabilityReason): AssistantValidation {
  return { ok: false, code, message, ...(reason === undefined ? {} : { reason }) };
}

/** Validates the proposal against the exact current score/context and discovers every action. */
export function validateAssistantProposal(
  proposal: AssistantProposal,
  context: AssistantValidationContext,
): AssistantValidation {
  if (proposal.sessionId !== context.sessionId) {
    return failure("SESSION_MISMATCH", "This proposal belongs to another assistant session.");
  }
  if (proposal.contextVersion !== context.contextVersion) {
    return failure("STALE_CONTEXT", "The Studio settings changed after this proposal was created.");
  }
  if (
    context.activeScore === null ||
    !sameReference(proposal.score, context.activeScore)
  ) {
    return failure("SCORE_MISMATCH", "This proposal targets a different score or score version.");
  }
  const expires = Date.parse(proposal.expiresAt);
  if (expires <= context.now || expires - context.now > MAX_TTL_MS) {
    return failure("EXPIRED_PROPOSAL", "This proposal is expired or has an invalid lifetime.");
  }
  if (
    !proposal.evidence.some((reference) => sameReference(reference, context.activeScore!)) ||
    proposal.evidence.some((reference) =>
      !context.evidence.some((known) => sameReference(reference, known))
    )
  ) {
    return failure("UNKNOWN_REFERENCE", "The proposal cites evidence outside the active Studio context.");
  }
  const expectedRequirements = proposal.actions.map(requirementFor);
  if (!sameRequirements(proposal.requiredCapabilities, expectedRequirements)) {
    return failure(
      "INVALID_ACTION",
      "The proposal's required capabilities do not exactly match its actions.",
    );
  }
  const downloadCount = proposal.actions.filter(
    (action) => action.action === "download_export",
  ).length;
  if (downloadCount > 1) {
    return failure("INVALID_ACTION", "A proposal may download an export only once.");
  }
  for (const [index, action] of proposal.actions.entries()) {
    if (action.action === "set_playing" &&
        action.variant !== (context.practicePrepared ? "prepared" : "unprepared")) {
      return failure("STALE_CONTEXT", "Playback availability changed after this proposal was created.");
    }
    if (
      (action.action === "select_voice" || action.action === "apply_edit") &&
      !context.partIds.includes(action.params.part)
    ) {
      return failure("UNKNOWN_PART", `The proposal names unknown score part ${action.params.part}.`);
    }
    if (action.action === "apply_edit" && index !== proposal.actions.length - 1) {
      return failure(
        "INVALID_ACTION",
        "Applying an edit must be the final action because it creates a new score version.",
      );
    }
    if (
      action.action === "prepare_export" &&
      action.variant === "annotated" &&
      context.counterpart === undefined
    ) {
      return failure("INVALID_ACTION", "Annotated export needs an active comparison score.");
    }
    if (action.action === "download_export") {
      if (
        index === 0 ||
        proposal.actions[index - 1]?.action !== "prepare_export"
      ) {
        return failure(
          "INVALID_ACTION",
          "A download action must immediately follow its prepare action.",
        );
      }
      if (index !== proposal.actions.length - 1) {
        return failure(
          "INVALID_ACTION",
          "Downloading an export must be the final proposal action.",
        );
      }
    }
    const resolution = resolveCapability(
      action.action as StudioActionId,
      "variant" in action ? action.variant : undefined,
      context.capabilities,
    );
    if (resolution.capability === "unknown") {
      return failure("CAPABILITY_UNKNOWN", `Capability discovery is incomplete for ${action.action}.`);
    }
    if (resolution.capability === "unsupported") {
      return failure(
        "CAPABILITY_UNAVAILABLE",
        resolution.reason.message,
        resolution.reason,
      );
    }
  }
  return { ok: true };
}

/** Human-readable, lossless-enough preview used by the confirmation dialog. */
export function describeAssistantAction(action: ProposedAction): string {
  switch (action.action) {
    case "set_playing":
      return action.params.playing ? "Start playback." : "Pause playback.";
    case "set_tempo":
      return `Set practice tempo to ${formatPercent(action.params.factor * 100)}.`;
    case "set_loop":
      return action.params.enabled ? "Turn the practice loop on." : "Turn the practice loop off.";
    case "select_voice":
      return `Select score part ${action.params.part} and prepare a new practice track.`;
    case "apply_edit":
      return `Apply these ABC changes to ${action.params.part}, bars ` +
        `${action.params.measures[0]}–${action.params.measures[1]}:\n${action.params.abc}`;
    case "prepare_export":
      return `Prepare a ${action.variant === "musicxml" ? "MusicXML" :
        action.variant === "pdf" ? "score-PDF" :
          action.variant === "annotated" ? "annotated-comparison" : "practice-audio"} export.`;
    case "download_export":
      return "Offer the prepared export to the user for download.";
  }
}

export function isAssistantSessionId(value: string): boolean {
  return SESSION_ID.test(value);
}

export function assistantHistoryText(text: string): boolean {
  return typeof text === "string" && text.length <= MAX_TEXT;
}
