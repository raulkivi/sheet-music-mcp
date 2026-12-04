import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

const BOARDS = resolve(__dirname, "../../../docs/design/interactive");
const PRESENTER = resolve(__dirname, "../../../pitch-mcp/src/pitch_mcp/presenter.py");

const boardHtml = readFileSync(resolve(BOARDS, "PracticeCoach.dc.html"), "utf8");
const fixture = JSON.parse(readFileSync(resolve(BOARDS, "fixtures/practice-coach.json"), "utf8")) as Record<string, any>;

/** The `"required": [...]` names of one schema in presenter.py (a Python dict, read as text). */
function required(name: string, nested = false): string[] {
  const source = readFileSync(PRESENTER, "utf8");
  const start = source.indexOf(`${name} = {`);
  if (start < 0) throw new Error(`${name} not found in presenter.py`);
  const block = source.slice(start, source.indexOf("\n}\n", start));
  const lists = [...block.matchAll(/"required":\s*\[([^\]]*)\]/g)].map((m) => [...m[1]!.matchAll(/"([^"]+)"/g)].map((q) => q[1]!));
  // Lists appear innermost first in the text only by position; the last one closes the outer object.
  return nested ? lists[lists.length - 2]! : lists[lists.length - 1]!;
}

describe("PracticeCoach board fixture", () => {
  it("is the same JSON in the board's #fixture block and in the fixture file", () => {
    const match = boardHtml.match(/<script type="application\/json" id="fixture">([\s\S]*?)<\/script>/);
    expect(match).not.toBeNull();
    expect(JSON.parse(match![1]!)).toEqual(fixture);
  });

  it("reads the required keys from presenter.py", () => {
    // Guards the parser: if presenter.py is restructured these explicit lists tell us.
    expect(required("SESSION_OUTPUT_SCHEMA")).toEqual(["session_id", "part_id", "part_name", "measure_count", "duration_seconds", "tempo_bpm"]);
    expect(required("POSITION_OUTPUT_SCHEMA")).toEqual(["session_id", "measure", "beat", "expected_note", "sung_pitch_hz", "accuracy_cents", "status"]);
    expect(required("STOP_OUTPUT_SCHEMA")).toEqual(["session_id", "timed_out", "summary"]);
  });

  it("carries every required session field", () => {
    for (const key of required("SESSION_OUTPUT_SCHEMA")) expect(fixture.session).toHaveProperty(key);
  });

  it("has frames shaped like get_current_position, with a status the server can send", () => {
    const statuses = ["on_pitch", "sharp", "flat", "uncertain", "no_signal"];
    expect(fixture.frames.length).toBeGreaterThan(0);
    for (const frame of fixture.frames) {
      for (const key of required("POSITION_OUTPUT_SCHEMA")) expect(frame).toHaveProperty(key);
      expect(statuses).toContain(frame.status);
      expect(frame.session_id).toBe(fixture.session.session_id);
    }
  });

  it("has a stop_monitoring result with the summary keys and per-note results", () => {
    const stop = fixture.stop;
    for (const key of required("STOP_OUTPUT_SCHEMA")) expect(stop).toHaveProperty(key);
    for (const key of required("STOP_OUTPUT_SCHEMA", true)) expect(stop.summary).toHaveProperty(key);
    expect(stop.session_id).toBe(fixture.session.session_id);
    for (const note of stop.summary.notes) {
      expect(Object.keys(note).sort()).toEqual(["beat", "cents", "expected", "measure", "status"]);
    }
    for (const run of stop.summary.highlights) {
      expect(Object.keys(run).sort()).toEqual(["avg_cents", "direction", "measures", "notes", "pitch", "text"]);
    }
  });

  it("keeps the summary consistent with its notes", () => {
    const { notes, accuracy_histogram: histogram, avg_accuracy_cents: avg } = fixture.stop.summary;
    const counts: Record<string, number> = {};
    for (const note of notes) counts[note.status] = (counts[note.status] ?? 0) + 1;
    expect({ on_pitch: 0, sharp: 0, flat: 0, uncertain: 0, no_signal: 0, ...counts }).toEqual(histogram);
    const graded = notes.filter((n: any) => n.cents !== null).map((n: any) => Math.abs(n.cents));
    expect(avg).toBe(Math.round(graded.reduce((a: number, b: number) => a + b, 0) / graded.length));
    // The server grades |cents| <= 25 as on pitch.
    for (const note of notes) {
      if (note.cents !== null) expect(note.status).toBe(Math.abs(note.cents) <= 25 ? "on_pitch" : note.cents > 0 ? "sharp" : "flat");
    }
  });
});
