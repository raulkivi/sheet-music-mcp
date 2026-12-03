import type { StudioReference } from "@sheet-music-mcp/ui-kit/studio/references";
import { resumeSummary, type ScoreResume } from "./resume.ts";

export interface PickerChoice {
  value: string;
  label: string;
}

export interface LibraryPickerChoices {
  library: PickerChoice[];
  /** The active score's id when the picker lists it, else "" (the placeholder). */
  selected: string;
}

type Listed = Pick<StudioReference, "id" | "label" | "version">;

/** Library order: scores with resume data by last use, then the rest as listed. */
export function orderByUse<T extends Pick<StudioReference, "id">>(
  scores: readonly T[],
  resume: readonly ScoreResume[],
): T[] {
  const rank = (id: string) => {
    const index = resume.findIndex((entry) => entry.scoreId === id);
    return index < 0 ? Number.POSITIVE_INFINITY : index;
  };
  return scores
    .map((score, position) => ({ score, position, rank: rank(score.id) }))
    .sort((left, right) =>
      left.rank === right.rank ? left.position - right.position : left.rank < right.rank ? -1 : 1)
    .map(({ score }) => score);
}

/** "Ave verum (version 3)", followed by what the singer left in it. */
export function scoreTitle(reference: Listed): string {
  return `${reference.label ?? "Untitled score"} (version ${reference.version})`;
}

/** Options for the Scores dropdown that stands in for the library list below 1100 px. */
export function libraryPickerChoices(
  scores: readonly Listed[],
  resume: readonly ScoreResume[],
  activeId: string | null,
): LibraryPickerChoices {
  const library = orderByUse(scores, resume).map((reference) => {
    const summary = resumeSummary(resume.find((entry) => entry.scoreId === reference.id));
    return {
      value: reference.id,
      label: summary === "" ? scoreTitle(reference) : `${scoreTitle(reference)}: ${summary}`,
    };
  });
  const listed = library.some((option) => option.value === activeId);
  return { library, selected: listed && activeId !== null ? activeId : "" };
}
