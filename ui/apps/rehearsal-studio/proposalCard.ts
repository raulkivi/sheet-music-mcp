import { formatPercent } from "@sheet-music-mcp/ui-kit/format";
import type {
  AssistantProposal,
  ProposedAction,
} from "@sheet-music-mcp/ui-kit/studio/StudioHost";

export interface ProposalCardState {
  applied: boolean;
}

export interface ProposalCardModel {
  title: string;
  effects: string[];
  basedOn: string;
  details: { sessionId: string; capabilities: string[]; expiresText: string };
  label: string;
}

export function effectText(action: ProposedAction): string {
  switch (action.action) {
    case "set_playing":
      return action.params.playing ? "Start playback" : "Pause playback";
    case "set_tempo":
      return `Set tempo to ${formatPercent(action.params.factor * 100)}`;
    case "set_loop":
      return action.params.enabled
        ? "Turn the practice loop on"
        : "Turn the practice loop off";
    case "select_voice":
      return `Switch to part ${action.params.part}`;
    case "apply_edit":
      return `Edit part ${action.params.part}, bars ${action.params.measures[0]} to ${action.params.measures[1]}`;
    case "prepare_export":
      return action.variant === "musicxml"
        ? "Prepare a MusicXML export"
        : action.variant === "pdf"
          ? "Prepare a score-PDF export"
          : action.variant === "annotated"
            ? "Prepare an annotated-comparison export"
            : "Prepare a practice-audio export";
    case "download_export":
      return "Offer the prepared export for download";
  }
}

export function proposalCardModel(
  proposal: AssistantProposal,
  state: ProposalCardState,
  locale?: string,
): ProposalCardModel {
  const count = proposal.actions.length;
  const noun = state.applied ? "applied change" : "proposed change";
  return {
    title: proposal.title,
    effects: proposal.actions.map(effectText),
    basedOn:
      "Based on: " + proposal.evidence.map((ref) => ref.label ?? ref.id).join(", "),
    details: {
      sessionId: proposal.sessionId,
      capabilities: proposal.requiredCapabilities.map((requirement) =>
        requirement.variant === undefined
          ? requirement.action
          : `${requirement.action}/${requirement.variant}`,
      ),
      expiresText: new Intl.DateTimeFormat(locale, {
        dateStyle: "medium",
        timeStyle: "short",
      }).format(new Date(proposal.expiresAt)),
    },
    label: `${count} ${noun}${count === 1 ? "" : "s"}`,
  };
}
