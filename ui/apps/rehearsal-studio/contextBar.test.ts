import { describe, expect, it } from "vitest";
import {
  barsPhrase,
  barsText,
  coachPartText,
  contextBarView,
  editSourceText,
  exportRangeNote,
  normalizeBars,
  parseBarsInput,
  sameBars,
} from "./contextBar.ts";
import { createInitialState, type ScoreOutline, type StudioState } from "./model.ts";

const REF = {
  id: "s1",
  kind: "score" as const,
  lineage: "l1",
  version: 2,
  mediaType: "application/vnd.recordare.musicxml+xml",
  provenance: { origin: "host" },
  label: "Ave verum current",
};
const PARTS = [
  { id: "P1", name: "Soprano" },
  { id: "P2", name: "Alto" },
];

function stateWith(
  patch: { selectedPart?: string | null; selectedBars?: readonly [number, number] | null; outline?: ScoreOutline | null; active?: boolean },
): StudioState {
  const base = createInitialState();
  return {
    preferences: {
      ...base.preferences,
      activeScore: patch.active === false ? null : REF,
      selectedPart: patch.selectedPart ?? null,
      selectedBars: patch.selectedBars ?? null,
    },
    transient: { ...base.transient, outline: patch.outline ?? null },
  };
}

describe("bars wording", () => {
  it("names the visible and spoken forms", () => {
    expect(barsText(null)).toBe("All bars");
    expect(barsText([4, 4])).toBe("Bar 4");
    expect(barsText([2, 4])).toBe("Bars 2–4");
    expect(barsPhrase(null)).toBe("all bars");
    expect(barsPhrase([4, 4])).toBe("bar 4");
    expect(barsPhrase([2, 4])).toBe("bars 2 to 4");
  });

  it("compares ranges", () => {
    expect(sameBars(null, undefined)).toBe(true);
    expect(sameBars([1, 2], [1, 2])).toBe(true);
    expect(sameBars([1, 2], [1, 3])).toBe(false);
    expect(sameBars([1, 2], null)).toBe(false);
  });
});

describe("normalizeBars", () => {
  it("clamps to the score range", () => {
    expect(normalizeBars([3, 9], [1, 4])).toEqual({ ok: true, bars: [3, 4] });
    expect(normalizeBars([0, 3], [1, 4])).toEqual({ ok: true, bars: [1, 3] });
  });
  it("turns the full range into null", () => {
    expect(normalizeBars([0, 9], [1, 4])).toEqual({ ok: true, bars: null });
    expect(normalizeBars([1, 4], [1, 4])).toEqual({ ok: true, bars: null });
  });
  it("rejects a disjoint range", () => {
    expect(normalizeBars([7, 9], [1, 4])).toEqual({ ok: false });
  });
  it("passes null bars and an unknown score range through", () => {
    expect(normalizeBars(null, [1, 4])).toEqual({ ok: true, bars: null });
    expect(normalizeBars([2, 3], null)).toEqual({ ok: true, bars: [2, 3] });
  });
});

describe("parseBarsInput", () => {
  it("parses and swaps", () => {
    expect(parseBarsInput("2", "3", [1, 4])).toEqual({ ok: true, bars: [2, 3] });
    expect(parseBarsInput(" 3 ", "2", [1, 4])).toEqual({ ok: true, bars: [2, 3] });
  });
  it("names the failing field", () => {
    expect(parseBarsInput("", "3", [1, 4])).toEqual({ ok: false, field: "first", message: "Enter a first and a last bar." });
    expect(parseBarsInput("2.5", "3", [1, 4])).toEqual({ ok: false, field: "first", message: "Bar numbers are whole numbers." });
    expect(parseBarsInput("2", "x", [1, 4])).toMatchObject({ ok: false, field: "last" });
    expect(parseBarsInput("7", "9", [1, 4])).toMatchObject({ ok: false, message: "This score has bars 1 to 4." });
  });
  it("returns null for the whole range", () => {
    expect(parseBarsInput("1", "4", [1, 4])).toEqual({ ok: true, bars: null });
  });
});

describe("contextBarView", () => {
  it("is empty without a score", () => {
    const view = contextBarView(stateWith({ active: false }));
    expect(view.score).toEqual({ text: "No score selected.", state: "none" });
    expect(view.part.mode).toBe("none");
    expect(view.bars).toMatchObject({ text: "All bars", enabled: false });
  });
  it("ignores a stale outline", () => {
    const view = contextBarView(stateWith({ outline: { scoreId: "other", parts: PARTS, bars: [1, 4] } }));
    expect(view.part.mode).toBe("none");
    expect(view.bars.enabled).toBe(false);
  });
  it("shows a single part by name", () => {
    const view = contextBarView(stateWith({ selectedPart: "P1", outline: { scoreId: "s1", parts: [PARTS[0]!], bars: [1, 4] } }));
    expect(view.score).toEqual({ text: "Ave verum current (version 2)", state: "active" });
    expect(view.part).toMatchObject({ mode: "single", name: "Soprano" });
  });
  it("offers a choice of parts", () => {
    const view = contextBarView(stateWith({ selectedPart: "P2", outline: { scoreId: "s1", parts: PARTS, bars: [1, 4] } }));
    expect(view.part.mode).toBe("choice");
    expect(view.part.options[0]).toEqual({ value: "", label: "All parts" });
    expect(view.part.value).toBe("P2");
  });
  it("defaults the editor values to the outline", () => {
    const view = contextBarView(stateWith({ outline: { scoreId: "s1", parts: PARTS, bars: [1, 4] } }));
    expect(view.bars).toEqual({ text: "All bars", enabled: true, first: 1, last: 4, min: 1, max: 4 });
    const chosen = contextBarView(stateWith({ selectedBars: [2, 3], outline: { scoreId: "s1", parts: PARTS, bars: [1, 4] } }));
    expect(chosen.bars).toMatchObject({ text: "Bars 2–3", first: 2, last: 3 });
  });
});

describe("coachPartText", () => {
  const options = [
    { value: "", label: "All parts" },
    { value: "P1", label: "Soprano" },
    { value: "P2", label: "Alto" },
  ];

  it("names the chosen option in choice mode", () => {
    expect(coachPartText({ mode: "choice", options, value: "P2", name: "" })).toBe("Alto");
  });

  it("points at the header when nothing is chosen", () => {
    expect(coachPartText({ mode: "choice", options, value: "", name: "" })).toBe("Choose your part in the header");
  });

  it("shows the part name in single mode", () => {
    expect(coachPartText({ mode: "single", options: [], value: "", name: "Soprano" })).toBe("Soprano");
  });

  it("is empty in none mode", () => {
    expect(coachPartText({ mode: "none", options: [], value: "", name: "" })).toBe("");
  });

  it("is empty when a choice value matches no option", () => {
    expect(coachPartText({ mode: "choice", options, value: "P9", name: "" })).toBe("");
  });
});

describe("copy", () => {
  it("captions the edit source", () => {
    expect(editSourceText("Alto", [2, 3], [1, 4])).toBe("Loads Alto, bars 2 to 3.");
    expect(editSourceText("Alto", [4, 4], [1, 4])).toBe("Loads Alto, bar 4.");
    expect(editSourceText("Alto", null, [1, 4])).toBe("Loads Alto, bars 1 to 4.");
    expect(editSourceText(null, null, [1, 4])).toBe("Choose your part above to load ABC.");
    expect(editSourceText("Alto", null, null)).toBe("This score has no bar numbers to load.");
  });
  it("notes the export range", () => {
    expect(exportRangeNote("audio", null)).toBeUndefined();
    expect(exportRangeNote("audio", [2, 3])).toBe("Practice audio covers bars 2 to 3.");
    for (const format of ["pdf", "musicxml", "annotated"]) {
      expect(exportRangeNote(format, [2, 3])).toBe("Score exports contain every bar; bars 2 to 3 apply to practice audio only.");
    }
  });
});
