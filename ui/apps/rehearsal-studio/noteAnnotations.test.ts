import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import type { SummaryNote } from "../practice-coach/messages.ts";
import { classifyCents, COACH_POLICY } from "./coachPolicy.ts";
import { barResults } from "./findings.ts";
import { noteAnnotations, noteReadout, partLayout, shadedBars, sungPhrase } from "./noteAnnotations.ts";

const SATB = readFileSync(new URL("../../test/fixtures/satb-4bars.musicxml", import.meta.url), "utf8");
const ALTO = partLayout(SATB, "P2");

const note = (measure: number, beat: number, cents: number | null, status?: string, expected = "B3"): SummaryNote => ({
  measure,
  beat,
  expected,
  cents,
  status: status ?? (cents === null ? "no_signal" : Math.abs(cents) <= 25 ? "on_pitch" : cents > 0 ? "sharp" : "flat"),
});

// The mock host's steady take (pitch-backend.ts), with the silent note pitch-mcp would leave out.
const STEADY = [
  note(1, 1, 4, undefined, "A3"),
  note(1, 3, -6, undefined, "A3"),
  note(2, 1, 32),
  note(2, 3, 70),
  note(3, 1, -30, undefined, "C4"),
  note(3, 3, null, "uncertain", "C4"),
  note(4, 1, null, "no_signal", "D4"),
];

describe("partLayout", () => {
  it("lists the part's bars and its notes with their onsets in beats", () => {
    expect(ALTO.bars).toEqual([1, 2, 3, 4]);
    expect(ALTO.notes).toEqual([
      { measure: 1, onset: 1, end: 5, index: 0 },
      { measure: 2, onset: 1, end: 5, index: 0 },
      { measure: 3, onset: 1, end: 5, index: 0 },
      { measure: 4, onset: 1, end: 5, index: 0 },
    ]);
  });

  it("counts drawn notes only: rests take time, chord notes share an onset, grace notes take none", () => {
    const xml = `<score-partwise><part id="P1">
      <measure number="1"><attributes><divisions>2</divisions><time><beats>3</beats><beat-type>4</beat-type></time></attributes>
        <note><pitch><step>A</step><octave>4</octave></pitch><duration>2</duration></note>
        <note><rest/><duration>2</duration></note>
        <note><grace/><pitch><step>C</step><octave>5</octave></pitch></note>
        <note><pitch><step>B</step><octave>4</octave></pitch><duration>1</duration></note>
        <note><chord/><pitch><step>D</step><octave>5</octave></pitch><duration>1</duration></note>
        <note><pitch><step>C</step><octave>5</octave></pitch><duration>1</duration></note>
      </measure></part></score-partwise>`;
    expect(partLayout(xml, "P1").notes).toEqual([
      { measure: 1, onset: 1, end: 2, index: 0 },
      { measure: 1, onset: 3, end: 3, index: 1 },
      { measure: 1, onset: 3, end: 3.5, index: 2 },
      { measure: 1, onset: 3, end: 3.5, index: 3 },
      { measure: 1, onset: 3.5, end: 4, index: 4 },
    ]);
  });

  it("counts a compound meter in dotted quarters, as music21 does", () => {
    const xml = `<score-partwise><part id="P1">
      <measure number="1"><attributes><divisions>2</divisions><time><beats>6</beats><beat-type>8</beat-type></time></attributes>
        <note><pitch><step>A</step><octave>4</octave></pitch><duration>3</duration></note>
        <note><pitch><step>B</step><octave>4</octave></pitch><duration>3</duration></note>
      </measure></part></score-partwise>`;
    expect(partLayout(xml, "P1").notes.map((n) => n.onset)).toEqual([1, 2]);
  });

  it("is empty for a part the score does not have", () => {
    expect(partLayout(SATB, "P9")).toEqual({ bars: [], notes: [] });
  });
});

describe("noteAnnotations", () => {
  it("marks every graded note and every not-sure note, and nothing for a note never heard", () => {
    const marks = noteAnnotations({ notes: STEADY }, ALTO, COACH_POLICY);
    expect(marks.map((m) => [m.id, m.result])).toEqual([
      ["m1b1", "on_pitch"],
      ["m1b3", "on_pitch"],
      ["m2b1", "sharp"],
      ["m2b3", "wrong_note"],
      ["m3b1", "flat"],
      ["m3b3", "uncertain"],
    ]);
  });

  it("labels each result in words and shows cents above notes that were off", () => {
    const marks = noteAnnotations({ notes: STEADY }, ALTO, COACH_POLICY);
    expect(marks.map((m) => [m.label, m.centsLabel])).toEqual([
      ["Bar 1 beat 1: on pitch, +4 cents", null],
      ["Bar 1 beat 3: on pitch, −6 cents", null],
      ["Bar 2 beat 1: sharp, +32 cents", "+32"],
      ["Bar 2 beat 3: possibly wrong note, +70 cents", "+70"],
      ["Bar 3 beat 1: flat, −30 cents", "−30"],
      ["Bar 3 beat 3: not sure, not graded", null],
    ]);
  });

  it("grades at the policy's boundaries, as the bar results do", () => {
    for (const [cents, result] of [
      [25, "on_pitch"],
      [26, "sharp"],
      [49, "sharp"],
      [50, "wrong_note"],
      [51, "wrong_note"],
      [-49, "flat"],
      [-50, "wrong_note"],
    ] as const) {
      const [mark] = noteAnnotations({ notes: [note(2, 1, cents)] }, ALTO, COACH_POLICY);
      expect(mark?.result).toBe(result);
      expect(mark?.result).toBe(classifyCents(cents, COACH_POLICY));
      const [bar] = barResults({ notes: [note(2, 1, cents)], bars: [] }, COACH_POLICY);
      expect(bar?.result).toBe(result);
    }
  });

  it("follows an injected policy", () => {
    const strict = { ...COACH_POLICY, onPitchCents: 10, wrongNoteCents: 30 };
    const marks = noteAnnotations({ notes: [note(1, 1, 12), note(2, 1, 32)] }, ALTO, strict);
    expect(marks.map((m) => m.result)).toEqual(["sharp", "wrong_note"]);
  });

  it("puts a mark on the sounding note's head when the beat is its onset, else at the beat's place", () => {
    const marks = noteAnnotations({ notes: STEADY }, ALTO, COACH_POLICY);
    const at = (id: string) => marks.find((m) => m.id === id)!;
    expect(at("m1b1")).toMatchObject({ noteIndex: 0, onNote: true });
    expect(at("m1b3")).toMatchObject({ noteIndex: 0, onNote: false });
  });

  it("lets the worst result of the marks on one note color its head", () => {
    const marks = noteAnnotations({ notes: STEADY }, ALTO, COACH_POLICY);
    const colors = marks.filter((m) => m.colorsNote).map((m) => m.id);
    expect(colors).toEqual(["m1b3", "m2b3", "m3b1"]);
  });

  it("places marks by beat alone when the part's notes are unknown", () => {
    const marks = noteAnnotations({ notes: [note(2, 3, 70)] }, undefined, COACH_POLICY);
    expect(marks[0]).toMatchObject({ noteIndex: null, onNote: false, colorsNote: false, result: "wrong_note" });
  });

  it("finds no note for a beat that falls on a rest", () => {
    const layout = { bars: [1], notes: [{ measure: 1, onset: 1, end: 2, index: 0 }] };
    const [mark] = noteAnnotations({ notes: [note(1, 3, 4)] }, layout, COACH_POLICY);
    expect(mark).toMatchObject({ noteIndex: null, onNote: false, colorsNote: false });
  });

  it("keeps ids unique when two notes share a bar and beat", () => {
    const marks = noteAnnotations({ notes: [note(2, 1, 4), note(2, 1, 40)] }, ALTO, COACH_POLICY);
    expect(marks.map((m) => m.id)).toEqual(["m2b1", "m2b1-2"]);
  });

  it("has nothing to mark for a server that sends no per-note results", () => {
    expect(noteAnnotations({}, ALTO, COACH_POLICY)).toEqual([]);
  });
});

describe("shadedBars", () => {
  it("shades every bar of the score that has no graded note", () => {
    expect(shadedBars([1, 2, 3, 4], [1, 3])).toEqual([2, 4]);
    expect(shadedBars([1, 2], [])).toEqual([1, 2]);
  });
});

describe("readouts", () => {
  it("adds what was sung to the bar, beat and expected note", () => {
    const marks = noteAnnotations({ notes: STEADY }, ALTO, COACH_POLICY);
    expect(noteReadout(marks[3]!)).toBe("Bar 2 · beat 3 · expected B3 · sung +70 cents, about C4 (possibly wrong note)");
    expect(noteReadout(marks[0]!)).toBe("Bar 1 · beat 1 · expected A3 · sung +4 cents (on pitch)");
    expect(noteReadout(marks[5]!)).toBe("Bar 3 · beat 3 · expected C4 · sung, not sure (not graded)");
  });

  it("says what is being sung right now", () => {
    expect(sungPhrase(12, "sharp")).toBe("sung +12 cents");
    expect(sungPhrase(null, "uncertain")).toBe("sung, not sure");
    expect(sungPhrase(null, "no_signal")).toBe("nothing heard");
  });
});
