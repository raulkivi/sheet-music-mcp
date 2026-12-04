import { describe, expect, it } from "vitest";
import { MAX_RESUME, hasResume, resumeSummary, updateResume, type ScoreResume } from "./resume.ts";

const entry = (patch: Partial<ScoreResume> = {}): ScoreResume => ({
  scoreId: "a",
  part: null,
  partName: null,
  bars: null,
  tempo: null,
  takeOnPitch: null,
  ...patch,
});

describe("updateResume", () => {
  it("creates an entry at the front and keeps unrelated fields on update", () => {
    const first = updateResume([], "a", { part: "P2", partName: "Alto" });
    expect(first).toEqual([entry({ part: "P2", partName: "Alto" })]);
    const second = updateResume(first, "b", { tempo: 80 });
    expect(second.map((item) => item.scoreId)).toEqual(["b", "a"]);
    const third = updateResume(second, "a", { takeOnPitch: 80 });
    expect(third.map((item) => item.scoreId)).toEqual(["a", "b"]);
    expect(third[0]).toEqual(entry({ part: "P2", partName: "Alto", takeOnPitch: 80 }));
  });

  it("does not mutate its input and drops the least recent entry past the cap", () => {
    const list = Array.from({ length: MAX_RESUME }, (_, index) => entry({ scoreId: `s${index}` }));
    const frozen = Object.freeze([...list]);
    const next = updateResume(frozen, "new", { tempo: 90 });
    expect(next).toHaveLength(MAX_RESUME);
    expect(next[0]!.scoreId).toBe("new");
    expect(next.some((item) => item.scoreId === `s${MAX_RESUME - 1}`)).toBe(false);
  });
});

describe("hasResume", () => {
  it("is true once any field is remembered", () => {
    expect(hasResume(undefined)).toBe(false);
    expect(hasResume(entry())).toBe(false);
    for (const patch of [{ part: "P1" }, { bars: [1, 2] as [number, number] }, { tempo: 80 }, { takeOnPitch: 0 }]) {
      expect(hasResume(entry(patch))).toBe(true);
    }
  });
});

describe("resumeSummary", () => {
  it("joins the part, tempo and the last take's share of notes on pitch", () => {
    expect(resumeSummary(entry({ partName: "Alto", tempo: 80, takeOnPitch: 40 }))).toBe(
      "Alto · speed 80 % · last take 40 % on pitch",
    );
  });

  it("omits what is missing and keeps a take with no note on pitch", () => {
    expect(resumeSummary(undefined)).toBe("");
    expect(resumeSummary(entry())).toBe("");
    expect(resumeSummary(entry({ tempo: 100 }))).toBe("speed 100 %");
    expect(resumeSummary(entry({ takeOnPitch: 0 }))).toBe("last take 0 % on pitch");
    expect(resumeSummary(entry({ takeOnPitch: 100 }))).toBe("last take 100 % on pitch");
  });
});
