import { describe, expect, it } from "vitest";
import type { StudioReference } from "@sheet-music-mcp/ui-kit/studio/references";
import {
  comparisonHandoffs,
  editHandoffs,
  recognitionHandoffs,
} from "./handoffs.ts";

function reference(id: string, version: number): StudioReference {
  return {
    id,
    kind: "score",
    lineage: "line-1",
    version,
    mediaType: "application/vnd.recordare.musicxml+xml",
    provenance: { origin: "host" },
  } as unknown as StudioReference;
}

describe("recognitionHandoffs", () => {
  it("offers nothing before a recognition result exists", () => {
    expect(recognitionHandoffs("none")).toEqual([]);
  });

  it("offers Review now once a result is ready", () => {
    expect(recognitionHandoffs("ready")).toEqual([
      { id: "recognition-review", label: "Review now", workflow: "review", payload: {} },
    ]);
  });

  it("offers Practice this score after acceptance", () => {
    expect(recognitionHandoffs("accepted")).toEqual([
      { id: "recognition-practice", label: "Practice this score", workflow: "practice", payload: {} },
    ]);
  });
});

describe("comparisonHandoffs", () => {
  it("names the bar and carries the loop range and part", () => {
    const [handoff] = comparisonHandoffs([{ index: 0, part: "Alto", bar: [12, 12] }]);
    expect(handoff).toEqual({
      id: "compare-0",
      label: "Open bar 12 in Practice",
      workflow: "practice",
      payload: { measures: [12, 12], partName: "Alto" },
    });
  });

  it("uses the bar range when a change spans several bars", () => {
    const [handoff] = comparisonHandoffs([{ index: 3, part: "Bass", bar: [4, 6] }]);
    expect(handoff?.label).toBe("Open bars 4 to 6 in Practice");
    expect(handoff?.payload.measures).toEqual([4, 6]);
  });

  it("leaves the part out when the change names none", () => {
    const [handoff] = comparisonHandoffs([{ index: 0, part: "", bar: [2, 2] }]);
    expect(handoff?.payload).toEqual({ measures: [2, 2] });
  });

  it("returns one hand-off per change in order", () => {
    const list = comparisonHandoffs([
      { index: 0, part: "A", bar: [1, 1] },
      { index: 1, part: "A", bar: [9, 9] },
    ]);
    expect(list.map((item) => item.id)).toEqual(["compare-0", "compare-1"]);
  });
});

describe("editHandoffs", () => {
  it("offers nothing without an accepted edit", () => {
    expect(editHandoffs(undefined)).toEqual([]);
  });

  it("compares the new version with its parent and runs the comparison", () => {
    const parent = reference("score-1", 1);
    const [handoff] = editHandoffs({ parent, created: reference("score-2", 2) });
    expect(handoff).toEqual({
      id: "edit-compare",
      label: "Compare with version 1",
      workflow: "compare",
      payload: { counterpart: parent, compare: true, history: true },
    });
  });
});
