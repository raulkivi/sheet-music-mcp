import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { FakeStudioHost } from "@sheet-music-mcp/ui-kit/studio/FakeStudioHost";
import type { StudioFixture } from "@sheet-music-mcp/ui-kit/studio/fixtures";
import { StudioEditor, type StudioEditUi, type StudioEditView } from "./edit.ts";
import { canReviewHunks, editModeAfterLoad } from "./editMode.ts";

const SCORE = readFileSync(
  new URL("../../test/fixtures/satb-4bars.musicxml", import.meta.url),
  "utf8",
);
const ORIGINAL = ["X:1", "T:Alto", "M:4/4", "L:1/4", "K:D", "A4 |", "B4 |", "c4 |", "d4 |"].join("\n");

function fixture(tool: string, data: Record<string, unknown>): StudioFixture {
  return { id: `test/musicxml-abc-mcp/${tool}`, server: "musicxml-abc-mcp", tool, data };
}

function setup() {
  const host = new FakeStudioHost({
    answers: {
      "musicxml-abc-mcp/musicxml_to_abc": fixture("musicxml_to_abc", {
        abc: ORIGINAL, parts_included: ["P2"], warnings: [],
      }),
      "musicxml-abc-mcp/validate_abc": fixture("validate_abc", {
        valid: true, errors: [], warnings: [],
      }),
    },
  });
  const parent = host.seed("score", "Ave verum", { encoding: "text", text: SCORE });
  const ui = new (class implements StudioEditUi {
    view: StudioEditView | undefined;
    renderEdit(view: StudioEditView): void { this.view = view; }
  })();
  return { editor: new StudioEditor(host, ui), parent, ui };
}

describe("edit mode state machine", () => {
  it("opens in full text mode after a load", () => {
    expect(editModeAfterLoad()).toBe("full");
  });

  it("allows hunk review only when the text differs from the loaded version", () => {
    expect(canReviewHunks("A4 |", "A4 |")).toBe(false);
    expect(canReviewHunks("A4 |", "G4 |")).toBe(true);
    expect(canReviewHunks("", "")).toBe(false);
  });
});

describe("Studio editor first state", () => {
  it("shows the loaded ABC in full text mode with hunk review disabled", async () => {
    vi.useFakeTimers();
    const { editor, parent, ui } = setup();
    await editor.load(parent, "P2", [1, 4]);
    expect(ui.view).toMatchObject({ mode: "full", text: ORIGINAL, canReview: false });
    vi.useRealTimers();
  });

  it("enables review on change and disables it when the text returns", async () => {
    vi.useFakeTimers();
    const { editor, parent, ui } = setup();
    await editor.load(parent, "P2", [1, 4]);
    editor.edit(ORIGINAL.replace("B4", "G4"));
    expect(ui.view?.canReview).toBe(true);
    editor.edit(ORIGINAL);
    expect(ui.view?.canReview).toBe(false);
    vi.useRealTimers();
  });

  it("ignores a switch to review while nothing changed, then honors it", async () => {
    vi.useFakeTimers();
    const { editor, parent, ui } = setup();
    await editor.load(parent, "P2", [1, 4]);
    editor.setMode("review");
    expect(ui.view?.mode).toBe("full");
    editor.edit(ORIGINAL.replace("B4", "G4"));
    editor.setMode("review");
    expect(ui.view?.mode).toBe("review");
    expect(ui.view?.total).toBe(1);
    vi.useRealTimers();
  });

  it("returns to full text mode on each new load", async () => {
    vi.useFakeTimers();
    const { editor, parent, ui } = setup();
    await editor.load(parent, "P2", [1, 4]);
    editor.edit(ORIGINAL.replace("B4", "G4"));
    editor.setMode("review");
    await editor.load(parent, "P2", [1, 4]);
    expect(ui.view?.mode).toBe("full");
    vi.useRealTimers();
  });
});
