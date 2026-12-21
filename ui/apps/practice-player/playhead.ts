// Playhead position from Verovio's timemap. Pure: entries in, notes and bar out.

/** One row of `renderToTimemap({ includeMeasures: true })`; `tstamp` is milliseconds at score tempo. */
export interface TimemapEntry {
  tstamp: number;
  on?: string[];
  off?: string[];
  measureOn?: string;
}

export interface PlayheadPoint {
  /** Ids of the notes sounding, as drawn (a repeat's second pass maps to the written note). */
  notes: string[];
  /** Id of the drawn bar that contains the time. */
  measure: string | undefined;
  /**
   * Zero-based position of that bar in the written score (its first appearance in the
   * timemap), so a repeated bar has the same position, and label, on every pass.
   */
  bar: number;
}

interface Snapshot extends PlayheadPoint {
  tstamp: number;
}

/**
 * The drawn element of a timemap id. Verovio names the second and later passes of a written
 * repeat "<id>-rend2", "<id>-rend3", ...; the SVG has only "<id>" (APP-3).
 */
export function writtenId(id: string): string {
  return id.replace(/-rend\d+$/, "");
}

export class Playhead {
  private readonly snapshots: Snapshot[] = [];

  constructor(entries: readonly TimemapEntry[]) {
    const sounding = new Set<string>();
    const positions = new Map<string, number>();
    let measure: string | undefined;
    let bar = 0;
    for (const entry of [...entries].sort((a, b) => a.tstamp - b.tstamp)) {
      for (const id of entry.off ?? []) sounding.delete(writtenId(id));
      for (const id of entry.on ?? []) sounding.add(writtenId(id));
      if (entry.measureOn !== undefined) {
        measure = writtenId(entry.measureOn);
        if (!positions.has(measure)) positions.set(measure, positions.size);
        bar = positions.get(measure) as number;
      }
      this.snapshots.push({ tstamp: entry.tstamp, notes: [...sounding], measure, bar });
    }
  }

  get durationMs(): number {
    return this.snapshots.at(-1)?.tstamp ?? 0;
  }

  /** The last entry at or before `ms`; the first one for a time before the music. */
  at(ms: number): PlayheadPoint | undefined {
    if (this.snapshots.length === 0) return undefined;
    let low = 0;
    let high = this.snapshots.length - 1;
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if ((this.snapshots[middle] as Snapshot).tstamp <= ms) low = middle;
      else high = middle - 1;
    }
    const { notes, measure, bar } = this.snapshots[low] as Snapshot;
    return { notes: [...notes], measure, bar };
  }
}

/** Printed bar numbers of the first part, in order: the labels for the playhead's bars. */
export function barNumbers(xml: string): string[] {
  const part = xml.match(/<part\b[^>]*>([\s\S]*?)<\/part>/)?.[1] ?? "";
  return [...part.matchAll(/<measure\b[^>]*\bnumber="([^"]*)"/g)].map((match) => match[1] as string);
}
