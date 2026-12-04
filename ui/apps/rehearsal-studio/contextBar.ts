import type { ScoreOutline, StudioState } from "./model.ts";

/** Printed bar numbers, first to last inclusive. */
export type BarRange = readonly [first: number, last: number];

export type NormalizedBars = { ok: true; bars: BarRange | null } | { ok: false };

export type BarsInput =
  | { ok: true; bars: BarRange | null }
  | { ok: false; field: "first" | "last"; message: string };

export interface ContextBarView {
  score: { text: string; state: "none" | "active" };
  part: {
    mode: "none" | "single" | "choice";
    options: readonly { value: string; label: string }[];
    value: string;
    name: string;
  };
  bars: { text: string; enabled: boolean; first?: number; last?: number; min?: number; max?: number };
}

export function barsText(bars: BarRange | null | undefined): string {
  if (!bars) return "All bars";
  return bars[0] === bars[1] ? `Bar ${bars[0]}` : `Bars ${bars[0]}–${bars[1]}`;
}

export function barsPhrase(bars: BarRange | null | undefined): string {
  if (!bars) return "all bars";
  return bars[0] === bars[1] ? `bar ${bars[0]}` : `bars ${bars[0]} to ${bars[1]}`;
}

export function sameBars(a: BarRange | null | undefined, b: BarRange | null | undefined): boolean {
  if (!a || !b) return !a && !b;
  return a[0] === b[0] && a[1] === b[1];
}

/** Clamps `bars` to the score's range; the full range becomes null, a disjoint range is not ok. */
export function normalizeBars(bars: BarRange | null, scoreBars: BarRange | null): NormalizedBars {
  if (bars === null || scoreBars === null) return { ok: true, bars };
  const [lo, hi] = scoreBars;
  const first = Math.max(bars[0], lo);
  const last = Math.min(bars[1], hi);
  if (first > last) return { ok: false };
  return { ok: true, bars: first === lo && last === hi ? null : [first, last] };
}

export function parseBarsInput(firstText: string, lastText: string, scoreBars: BarRange | null): BarsInput {
  const fields = [
    ["first", firstText.trim()],
    ["last", lastText.trim()],
  ] as const;
  for (const [field, text] of fields) {
    if (text === "") return { ok: false, field, message: "Enter a first and a last bar." };
  }
  for (const [field, text] of fields) {
    if (!/^\d{1,4}$/.test(text)) return { ok: false, field, message: "Bar numbers are whole numbers." };
  }
  const a = Number(fields[0][1]);
  const b = Number(fields[1][1]);
  const range: BarRange = a <= b ? [a, b] : [b, a];
  const normalized = normalizeBars(range, scoreBars);
  if (!normalized.ok) {
    return {
      ok: false,
      field: "first",
      message: `This score has bars ${scoreBars![0]} to ${scoreBars![1]}.`,
    };
  }
  return normalized;
}

function currentOutline(state: StudioState): ScoreOutline | null {
  const { outline } = state.transient;
  const active = state.preferences.activeScore;
  return outline !== null && active !== null && outline.scoreId === active.id ? outline : null;
}

/**
 * The Coach panel's read-only part text. It echoes the single part choice made
 * in the header, so the two views can never disagree.
 */
export function coachPartText(part: ContextBarView["part"]): string {
  if (part.mode === "none") return "";
  if (part.mode === "single") return part.name;
  if (part.value === "") return "Choose your part in the header";
  return part.options.find(({ value }) => value === part.value)?.label ?? "";
}

export function contextBarView(state: StudioState): ContextBarView {
  const active = state.preferences.activeScore;
  const outline = currentOutline(state);
  const selectedBars = state.preferences.selectedBars;
  const parts = outline?.parts ?? [];
  const mode = parts.length === 0 ? "none" : parts.length === 1 ? "single" : "choice";
  const selectedPart = state.preferences.selectedPart;
  const bars: ContextBarView["bars"] = { text: barsText(selectedBars), enabled: false };
  if (outline?.bars) {
    const shown = selectedBars ?? outline.bars;
    Object.assign(bars, {
      enabled: true,
      first: shown[0],
      last: shown[1],
      min: outline.bars[0],
      max: outline.bars[1],
    });
  }
  return {
    score: active
      ? { text: `${active.label ?? "Untitled"} (version ${active.version})`, state: "active" }
      : { text: "No score selected.", state: "none" },
    part: {
      mode,
      options: mode === "choice" ? [{ value: "", label: "All parts" }, ...parts.map(({ id, name }) => ({ value: id, label: name }))] : [],
      value: selectedPart ?? "",
      name: mode === "single" ? parts[0]!.name : "",
    },
    bars,
  };
}

/** Caption under the Edit panel's Load ABC button. */
export function editSourceText(partName: string | null, bars: BarRange | null, scoreBars: BarRange | null): string {
  if (partName === null) return "Choose your part above to load ABC.";
  const effective = bars ?? scoreBars;
  if (effective === null) return "This score has no bar numbers to load.";
  return `Loads ${partName}, ${barsPhrase(effective)}.`;
}

export function exportRangeNote(format: string, bars: BarRange | null): string | undefined {
  if (bars === null) return undefined;
  if (format === "audio") return `Practice audio covers ${barsPhrase(bars)}.`;
  return `Score exports contain every bar; ${barsPhrase(bars)} apply to practice audio only.`;
}
