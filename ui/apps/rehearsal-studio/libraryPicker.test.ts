import { describe, expect, it } from "vitest";
import { libraryPickerChoices, orderByUse } from "./libraryPicker.ts";
import type { ScoreResume } from "./resume.ts";
import { assistantPresentation } from "./a11y.ts";

const ref = (id: string, label: string | undefined, version = 1) =>
  ({ id, label, version }) as Parameters<typeof libraryPickerChoices>[0][number];

const resume = (scoreId: string, patch: Partial<ScoreResume> = {}): ScoreResume => ({
  scoreId,
  part: null,
  partName: null,
  bars: null,
  tempo: null,
  takeOnPitch: null,
  ...patch,
});

describe("libraryPickerChoices", () => {
  it("lists library scores with their version and marks the active one", () => {
    const choices = libraryPickerChoices([ref("a", "Ave verum", 3), ref("b", undefined)], [], "b");
    expect(choices.library).toEqual([
      { value: "a", label: "Ave verum (version 3)" },
      { value: "b", label: "Untitled score (version 1)" },
    ]);
    expect(choices.selected).toBe("b");
  });

  it("has no selection when the active score is not listed", () => {
    expect(libraryPickerChoices([ref("a", "A")], [], "zzz").selected).toBe("");
    expect(libraryPickerChoices([ref("a", "A")], [], null).selected).toBe("");
  });

  it("adds the resume data to each item and orders the library by last use", () => {
    const choices = libraryPickerChoices(
      [ref("a", "Ave verum", 3), ref("b", "Locus iste"), ref("c", "Kyrie")],
      [
        resume("b", { partName: "Alto", tempo: 80, takeOnPitch: 40 }),
        resume("a", { tempo: 100 }),
      ],
      "a",
    );
    expect(choices.library).toEqual([
      { value: "b", label: "Locus iste (version 1): Alto \u00b7 speed 80 % \u00b7 last take 40 % on pitch" },
      { value: "a", label: "Ave verum (version 3): speed 100 %" },
      { value: "c", label: "Kyrie (version 1)" },
    ]);
  });
});

describe("orderByUse", () => {
  it("puts scores with resume data first, most recent first, then the rest in library order", () => {
    const scores = [ref("a", "A"), ref("b", "B"), ref("c", "C")];
    expect(orderByUse(scores, [resume("c"), resume("zzz"), resume("a")]).map((item) => item.id)).toEqual([
      "c",
      "a",
      "b",
    ]);
  });
});

describe("assistantPresentation", () => {
  it("docks above 900 px, drawers to 541 px and sheets at 540 px and below", () => {
    expect(assistantPresentation(1024)).toBe("docked");
    expect(assistantPresentation(901)).toBe("docked");
    expect(assistantPresentation(900)).toBe("drawer");
    expect(assistantPresentation(541)).toBe("drawer");
    expect(assistantPresentation(540)).toBe("sheet");
    expect(assistantPresentation(390)).toBe("sheet");
  });
});
