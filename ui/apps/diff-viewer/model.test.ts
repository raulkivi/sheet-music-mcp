import { describe, expect, it } from "vitest";
import {
  describeChange,
  kindsPresent,
  measureTarget,
  readDiff,
  selectionSummary,
  summaryLine,
  visibleChanges,
  type Change,
} from "./model.ts";

const note = (pitch: string) => ({ pitch, duration: 1, is_rest: false });

function change(over: Partial<Change> = {}): Change {
  return {
    operation: "PITCH_CHANGE",
    measure_number: 19,
    beat: 1,
    voice: 1,
    part_name: "Soprano",
    reference: note("E4"),
    target: note("A4"),
    interval_error: 5,
    ...over,
  };
}

const SUMMARY = { notes_identical: 380 };

describe("readDiff", () => {
  it("reads similarity, summary, changes, report and the id of the scores", () => {
    const result = readDiff({
      detail: "full",
      similarity_score: 0.984,
      summary: SUMMARY,
      changes: [change()],
      report: "Overall similarity: 98%",
      diff_id: "abc",
    });
    expect(result).toEqual({
      ok: true,
      diff: {
        similarity: 0.984,
        summary: SUMMARY,
        changes: [change()],
        report: "Overall similarity: 98%",
        diffId: "abc",
        warnings: [],
      },
    });
  });

  it("leaves out what the detail level did not return", () => {
    const result = readDiff({ detail: "summary", similarity_score: 1, summary: SUMMARY });
    expect(result).toEqual({ ok: true, diff: { similarity: 1, summary: SUMMARY, warnings: [] } });
  });

  it("sorts changes by measure, then part order of arrival, then beat", () => {
    const late = change({ measure_number: 20 });
    const early = change({ measure_number: 3, beat: 2 });
    const earlier = change({ measure_number: 3, beat: 1 });
    const result = readDiff({ similarity_score: 0.5, summary: SUMMARY, changes: [late, early, earlier] });
    expect(result.ok && result.diff.changes).toEqual([earlier, early, late]);
  });

  it.each([undefined, null, "x", {}, { similarity_score: "1", summary: {} }, { similarity_score: 1 }])(
    "rejects %j",
    (data) => {
      expect(readDiff(data as never)).toEqual({ ok: false });
    },
  );

  it("drops changes that lack a measure or an operation", () => {
    const result = readDiff({
      similarity_score: 0.5,
      summary: SUMMARY,
      changes: [change(), { operation: "PITCH_CHANGE" }, "x", null],
    });
    expect(result.ok && result.diff.changes).toEqual([change()]);
  });
});

describe("kindsPresent", () => {
  it("lists only the operations that occur, with counts, known kinds first", () => {
    const changes = [
      change({ operation: "DELETION" }),
      change({ operation: "PITCH_CHANGE" }),
      change({ operation: "DELETION" }),
    ];
    expect(kindsPresent(changes)).toEqual([
      { kind: "PITCH_CHANGE", label: "Pitch changed", count: 1 },
      { kind: "DELETION", label: "Removed", count: 2 },
    ]);
  });

  it("labels an operation the viewer does not know from its name", () => {
    expect(kindsPresent([change({ operation: "TRANSPOSITION_SHIFT" })])).toEqual([
      { kind: "TRANSPOSITION_SHIFT", label: "Transposition shift", count: 1 },
    ]);
  });

  it("is empty for no changes", () => {
    expect(kindsPresent([])).toEqual([]);
  });
});

describe("visibleChanges", () => {
  const all = [change({ operation: "PITCH_CHANGE" }), change({ operation: "DELETION", measure_number: 4 })];

  it("shows everything while no kind is selected", () => {
    expect(visibleChanges(all, new Set())).toEqual(all);
  });

  it("shows only the selected kinds", () => {
    expect(visibleChanges(all, new Set(["DELETION"]))).toEqual([all[1]]);
  });
});

describe("describeChange", () => {
  it("says what the pitch was and became", () => {
    expect(describeChange(change())).toBe("Soprano, bar 19, beat 1: E4 to A4 (pitch changed)");
  });

  it("says a note was removed or added", () => {
    expect(describeChange(change({ operation: "DELETION", target: null }))).toBe(
      "Soprano, bar 19, beat 1: E4 removed",
    );
    expect(describeChange(change({ operation: "INSERTION", reference: null, target: note("G4") }))).toBe(
      "Soprano, bar 19, beat 1: G4 added",
    );
  });

  it("names a rest as a rest", () => {
    expect(
      describeChange(change({ operation: "SUBSTITUTION", reference: { pitch: "rest", duration: 1, is_rest: true } })),
    ).toBe("Soprano, bar 19, beat 1: rest to A4 (replaced)");
  });

  it("rounds a fractional beat", () => {
    expect(describeChange(change({ beat: 2.5 }))).toContain("beat 2.5");
    expect(describeChange(change({ beat: 1.3333333 }))).toContain("beat 1.33");
  });
});

describe("selection", () => {
  it("targets the measure of the change in both scores", () => {
    expect(measureTarget(change({ measure_number: 19 }))).toBe(19);
  });

  it("summarizes the selection for a screen reader", () => {
    expect(selectionSummary(change(), 1, 4)).toBe(
      "Change 2 of 4. Soprano, bar 19, beat 1: E4 to A4 (pitch changed). Both scores show bar 19.",
    );
  });
});

describe("summaryLine", () => {
  it("gives similarity and change count", () => {
    expect(summaryLine(0.984, 4)).toBe("98.4% similar, 4 changes");
    expect(summaryLine(1, 0)).toBe("100% similar, no changes");
    expect(summaryLine(0.5, 1)).toBe("50% similar, 1 change");
  });

  it("does not claim identity when rounding reaches 100", () => {
    expect(summaryLine(0.9996, 1)).toBe("99.9% similar, 1 change");
  });

  it("leaves the change count out when the detail level had no changes", () => {
    expect(summaryLine(0.75, undefined)).toBe("75% similar");
  });
});

describe("the comparer's newer result fields", () => {
  const withNotes = (over: Partial<Change>, ref: Record<string, unknown>, tgt: Record<string, unknown>) =>
    change({ ...over, reference: { ...note("C4"), ...ref } as Change["reference"], target: { ...note("C4"), ...tgt } as Change["target"] });

  it("labels every operation the comparer reports", () => {
    const kinds = ["REST_CHANGE", "LYRIC_CHANGE", "TIE_CHANGE", "ARTICULATION_CHANGE", "SPELLING"];
    const labels = kindsPresent(kinds.map((operation) => change({ operation }))).map((k) => k.label);
    expect(labels).toEqual(["Rest changed", "Lyrics changed", "Tie changed", "Articulation changed", "Spelled differently"]);
  });

  it("says what a notation change changed, not the same pitch twice", () => {
    expect(describeChange(withNotes({ operation: "LYRIC_CHANGE" }, { lyrics: "Ky" }, { lyrics: "Ki" }))).toBe(
      'Soprano, bar 19, beat 1: C4 lyrics "Ky" to "Ki"',
    );
    expect(describeChange(withNotes({ operation: "TIE_CHANGE" }, { tie: "start" }, { tie: null }))).toBe(
      "Soprano, bar 19, beat 1: C4 tie start to none",
    );
    expect(
      describeChange(withNotes({ operation: "ARTICULATION_CHANGE" }, { articulations: ["staccato"] }, { articulations: [] })),
    ).toBe("Soprano, bar 19, beat 1: C4 articulation staccato to none");
    expect(describeChange(withNotes({ operation: "SPELLING" }, { pitch: "C#4" }, { pitch: "Db4" }))).toBe(
      "Soprano, bar 19, beat 1: C#4 to Db4 (spelled differently)",
    );
  });

  it("names every notation difference of one note", () => {
    const both = withNotes({ operation: "LYRIC_CHANGE", attribute_changes: ["LYRIC_CHANGE", "TIE_CHANGE"] }, { lyrics: "a" }, { lyrics: "o" });
    expect(describeChange(both)).toBe('Soprano, bar 19, beat 1: C4 lyrics "a" to "o" (also tie changed)');
  });

  it("uses the printed bar label and names a different target bar", () => {
    expect(describeChange(change({ measure_number: 12, measure_label: "12a" }))).toContain("bar 12a,");
    expect(describeChange(change({ measure_number: 12, target_measure_number: 13, target_measure_label: "13" }))).toContain(
      "bar 12 (bar 13 in the other score),",
    );
  });

  it("reads total_changes, truncated and warnings", () => {
    const read = readDiff({
      similarity_score: 0.5,
      summary: {},
      changes: [change()],
      count: 1,
      total_changes: 900,
      truncated: true,
      warnings: ["Showing the first 1 of 900 changes."],
    });
    expect(read.ok && read.diff).toMatchObject({ totalChanges: 900, truncated: true, warnings: ["Showing the first 1 of 900 changes."] });
  });

  it("says a cut list is cut", () => {
    expect(summaryLine(0.5, 500, 1200)).toBe("50% similar, 500 of 1200 changes shown");
    expect(summaryLine(0.5, 3, 3)).toBe("50% similar, 3 changes");
  });
});
