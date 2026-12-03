import { describe, expect, it } from "vitest";
import { MAX_RESUME, hasResume, resumeSummary, updateResume, type ScoreResume } from "./resume.ts";

const entry = (patch: Partial<ScoreResume> = {}): ScoreResume => ({
  scoreId: "a",
  part: null,
  partName: null,
  bars: null,
  tempo: null,
  takeCents: null,
  ...patch,
});

describe("updateResume", () => {
  it("creates an entry at the front and keeps unrelated fields on update", () => {
    const first = updateResume([], "a", { part: "P2", partName: "Alto" });
    expect(first).toEqual([entry({ part: "P2", partName: "Alto" })]);
    const second = updateResume(first, "b", { tempo: 80 });
    expect(second.map((item) => item.scoreId)).toEqual(["b", "a"]);
    const third = updateResume(second, "a", { takeCents: -12 });
    expect(third.map((item) => item.scoreId)).toEqual(["a", "b"]);
    expect(third[0]).toEqual(entry({ part: "P2", partName: "Alto", takeCents: -12 }));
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
    for (const patch of [{ part: "P1" }, { bars: [1, 2] as [number, number] }, { tempo: 80 }, { takeCents: 0 }]) {
      expect(hasResume(entry(patch))).toBe(true);
    }
  });
});

describe("resumeSummary", () => {
  it("joins the part, tempo and last take average", () => {
    expect(resumeSummary(entry({ partName: "Alto", tempo: 80, takeCents: -12 }))).toBe(
      "Alto · 80 % · last take −12 cents",
    );
  });

  it("omits what is missing and signs positive and zero averages", () => {
    expect(resumeSummary(undefined)).toBe("");
    expect(resumeSummary(entry())).toBe("");
    expect(resumeSummary(entry({ tempo: 100 }))).toBe("100 %");
    expect(resumeSummary(entry({ takeCents: 7 }))).toBe("last take +7 cents");
    expect(resumeSummary(entry({ takeCents: 0 }))).toBe("last take 0 cents");
    expect(resumeSummary(entry({ takeCents: -1 }))).toBe("last take −1 cent");
  });
});
