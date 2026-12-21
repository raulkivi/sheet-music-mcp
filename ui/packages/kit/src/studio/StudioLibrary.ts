// The Studio library: scores a host keeps between runs (the local Studio host, ui/packages/
// studio-host/src/library.ts). An optional port beside StudioHost: a host that keeps nothing
// between runs does not implement it, and the page then shows no library list. The page never
// learns where the library lives; it sees opaque references, labels, versions and dates only.

import { isStudioReference, type StudioReference } from "./references.ts";
import type { RequestOptions, StudioError } from "./StudioHost.ts";

/** One kept score. */
export interface LibraryItem {
  reference: StudioReference;
  /** ISO time the score was kept. */
  createdAt: string;
  sizeBytes: number;
}

/**
 * Why a run that would keep scores keeps nothing: "in_use" when another Studio on this computer
 * holds the library. A run with no library at all gives no reason.
 */
export const LIBRARY_UNAVAILABLE_REASONS = ["in_use"] as const;
export type LibraryUnavailableReason = (typeof LIBRARY_UNAVAILABLE_REASONS)[number];

/** The library's contents, or that this run keeps nothing (`available: false`, maybe with why). */
export type LibraryListing =
  | {
      ok: true;
      available: true;
      /** Newest first. */
      items: readonly LibraryItem[];
      usedBytes: number;
      capBytes: number;
      /** True when a further score may not fit: the free room is below the largest score. */
      full: boolean;
    }
  | { ok: true; available: false; reason?: LibraryUnavailableReason }
  | { ok: false; error: StudioError };

export interface LibraryDeleteRequest {
  reference: StudioReference;
  /** Also every other version of the score's lineage. */
  wholeLineage?: boolean;
}

export type LibraryDeleteOutcome = { ok: true; removed: readonly string[] } | { ok: false; error: StudioError };

export interface StudioLibrary {
  listLibrary(options?: RequestOptions): Promise<LibraryListing>;
  deleteFromLibrary(request: LibraryDeleteRequest, options?: RequestOptions): Promise<LibraryDeleteOutcome>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0;
}

/** True for a well-formed kept score as the host lists it. */
export function isLibraryItem(value: unknown): value is LibraryItem {
  return (
    isRecord(value) &&
    isStudioReference(value.reference) &&
    value.reference.kind === "score" &&
    typeof value.createdAt === "string" &&
    !Number.isNaN(Date.parse(value.createdAt)) &&
    isCount(value.sizeBytes)
  );
}

/** True for a successful listing of either form. */
export function isLibraryListing(value: unknown): value is Extract<LibraryListing, { ok: true }> {
  if (!isRecord(value) || value.ok !== true) return false;
  if (value.available === false) {
    return value.reason === undefined || (LIBRARY_UNAVAILABLE_REASONS as readonly unknown[]).includes(value.reason);
  }
  return (
    value.available === true &&
    Array.isArray(value.items) &&
    value.items.every(isLibraryItem) &&
    isCount(value.usedBytes) &&
    isCount(value.capBytes) &&
    typeof value.full === "boolean"
  );
}

