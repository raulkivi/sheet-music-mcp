// Keeping a group of new scores in the library as one unit: all are kept, or none is.

import type { StudioReference } from "@sheet-music-mcp/ui-kit/studio/references";

/** The part of the library that keeping scores uses. */
export interface KeepsScores {
  add(reference: StudioReference, bytes: Uint8Array, created: Date): unknown;
  remove(id: string): unknown;
}

/**
 * Keeps each score. When one cannot be kept, the ones kept before it are removed again (a remove
 * that fails is ignored: the failure to report is the one that started the rollback), and every
 * reference is forgotten, so a score is either kept or refused.
 */
export function keepAll(
  library: KeepsScores,
  references: readonly StudioReference[],
  contents: readonly Uint8Array[],
  created: Date,
  forget: (id: string) => void,
): "kept" | "full" | "failed" {
  const kept: string[] = [];
  for (const [index, reference] of references.entries()) {
    try {
      library.add(reference, contents[index]!, created);
      kept.push(reference.id);
    } catch (error) {
      for (const id of kept) {
        try {
          library.remove(id);
        } catch {
          // The next start sweeps what the index no longer names.
        }
      }
      for (const forgotten of references) forget(forgotten.id);
      return error instanceof Error && error.name === "LibraryFull" ? "full" : "failed";
    }
  }
  return "kept";
}
