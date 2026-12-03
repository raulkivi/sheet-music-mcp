import type { StudioReference } from "@sheet-music-mcp/ui-kit/studio/references";

export interface PickerChoice {
  value: string;
  label: string;
}

export interface LibraryPickerChoices {
  library: PickerChoice[];
  recent: PickerChoice[];
  /** The active score's id when the picker lists it, else "" (the placeholder). */
  selected: string;
}

type Listed = Pick<StudioReference, "id" | "label" | "version">;

function choice(reference: Listed): PickerChoice {
  return {
    value: reference.id,
    label: `${reference.label ?? "Untitled score"} (version ${reference.version})`,
  };
}

/** Options for the Scores dropdown that stands in for the library list below 1100 px. */
export function libraryPickerChoices(
  scores: readonly Listed[],
  recent: readonly Listed[],
  activeId: string | null,
): LibraryPickerChoices {
  const library = scores.map(choice);
  const recents = recent.map(choice);
  const listed = [...library, ...recents].some((option) => option.value === activeId);
  return { library, recent: recents, selected: listed && activeId !== null ? activeId : "" };
}
