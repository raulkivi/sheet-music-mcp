import type { StudioReference } from "@sheet-music-mcp/ui-kit/studio/references";
import type { StudioWorkflow } from "./model.ts";

/** What the target workflow needs on top of being selected. */
export interface HandoffPayload {
  /** Practice loop range, printed bar numbers. */
  measures?: readonly [number, number];
  /** Part name as the comparer reports it; resolved to a part id by the shell. */
  partName?: string;
  /** Practice tempo as a factor of the score tempo, applied once Practice shows the bars. */
  tempo?: number;
  counterpart?: StudioReference;
  /** Run the comparison once the counterpart is set. */
  compare?: boolean;
  /** The counterpart is an older edition of the active score; the host would call it stale. */
  history?: boolean;
}

export interface Handoff {
  id: string;
  /** Visible text and accessible name; names the target. */
  label: string;
  workflow: StudioWorkflow;
  payload: HandoffPayload;
}

export type RecognitionPhase = "none" | "ready" | "accepted";

export function recognitionHandoffs(phase: RecognitionPhase): Handoff[] {
  switch (phase) {
    case "ready":
      return [{ id: "recognition-review", label: "Review now", workflow: "review", payload: {} }];
    case "accepted":
      return [{
        id: "recognition-practice",
        label: "Practice this score",
        workflow: "practice",
        payload: {},
      }];
    default:
      return [];
  }
}

export function comparisonHandoffs(
  differences: readonly { index: number; part: string; bar: readonly [number, number] }[],
): Handoff[] {
  return differences.map(({ index, part, bar }) => ({
    id: `compare-${index}`,
    label: bar[0] === bar[1]
      ? `Open bar ${bar[0]} in Practice`
      : `Open bars ${bar[0]} to ${bar[1]} in Practice`,
    workflow: "practice",
    payload: { measures: [bar[0], bar[1]], ...(part === "" ? {} : { partName: part }) },
  }));
}

export interface AcceptedEdit {
  parent: StudioReference;
  created: StudioReference;
}

export function editHandoffs(edit: AcceptedEdit | undefined): Handoff[] {
  if (edit === undefined) return [];
  return [{
    id: "edit-compare",
    label: `Compare with version ${edit.parent.version}`,
    workflow: "compare",
    payload: { counterpart: edit.parent, compare: true, history: true },
  }];
}
