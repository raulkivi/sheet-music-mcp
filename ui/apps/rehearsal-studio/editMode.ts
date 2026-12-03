export type EditMode = "review" | "full";

export function editModeAfterLoad(): EditMode {
  return "full";
}

export function canReviewHunks(loaded: string, current: string): boolean {
  return loaded !== current;
}
