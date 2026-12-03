import { describe, expect, it } from "vitest";
import { libraryPickerChoices } from "./libraryPicker.ts";
import { assistantPresentation } from "./a11y.ts";

const ref = (id: string, label: string | undefined, version = 1) =>
  ({ id, label, version }) as Parameters<typeof libraryPickerChoices>[0][number];

describe("libraryPickerChoices", () => {
  it("lists library scores with their version and marks the active one", () => {
    const choices = libraryPickerChoices([ref("a", "Ave verum", 3), ref("b", undefined)], [], "b");
    expect(choices.library).toEqual([
      { value: "a", label: "Ave verum (version 3)" },
      { value: "b", label: "Untitled score (version 1)" },
    ]);
    expect(choices.selected).toBe("b");
    expect(choices.recent).toEqual([]);
  });

  it("has no selection when the active score is not listed", () => {
    expect(libraryPickerChoices([ref("a", "A")], [], "zzz").selected).toBe("");
    expect(libraryPickerChoices([ref("a", "A")], [], null).selected).toBe("");
  });

  it("lists recent scores separately", () => {
    const choices = libraryPickerChoices([], [ref("r", "Recent", 2)], "r");
    expect(choices.recent).toEqual([{ value: "r", label: "Recent (version 2)" }]);
    expect(choices.selected).toBe("r");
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
