import { describe, expect, it } from "vitest";
import { COACH_POLICY, classifyCents, isTentative, type CoachPolicy } from "./coachPolicy.ts";

describe("COACH_POLICY", () => {
  it("holds the decided thresholds together", () => {
    expect(COACH_POLICY).toEqual({ onPitchCents: 25, wrongNoteCents: 50, minEvidenceNotes: 2 });
  });
});

describe("classifyCents", () => {
  it.each([
    [0, "on_pitch"],
    [25, "on_pitch"],
    [-25, "on_pitch"],
    [26, "sharp"],
    [-26, "flat"],
    [49, "sharp"],
    [-49, "flat"],
    [50, "wrong_note"],
    [-50, "wrong_note"],
    [51, "wrong_note"],
    [-51, "wrong_note"],
  ] as const)("%i cents is %s", (cents, result) => {
    expect(classifyCents(cents, COACH_POLICY)).toBe(result);
  });

  it("reads its thresholds from the injected policy", () => {
    const strict: CoachPolicy = { onPitchCents: 10, wrongNoteCents: 40, minEvidenceNotes: 3 };
    expect(classifyCents(20, strict)).toBe("sharp");
    expect(classifyCents(45, strict)).toBe("wrong_note");
  });
});

describe("isTentative", () => {
  it("marks evidence below the minimum as tentative", () => {
    expect(isTentative(0, COACH_POLICY)).toBe(true);
    expect(isTentative(1, COACH_POLICY)).toBe(true);
    expect(isTentative(2, COACH_POLICY)).toBe(false);
    expect(isTentative(2, { ...COACH_POLICY, minEvidenceNotes: 3 })).toBe(true);
  });
});
