import assert from "node:assert/strict";
import test from "node:test";
import { applyAction, initialState } from "./state.mjs";

test("all Phase 2 workflow modes are valid", () => {
  const modes = [
    "library",
    "import",
    "review",
    "view",
    "practice",
    "coach",
    "edit",
    "compare",
    "export",
    "setup",
  ];

  for (const mode of modes) {
    const state = applyAction(structuredClone(initialState), "set_mode", { mode });
    assert.equal(state.mode, mode);
  }
});

test("recognition can be accepted and continues into practice", () => {
  let state = applyAction(structuredClone(initialState), "set_mode", { mode: "review" });
  state = applyAction(state, "accept_recognition");

  assert.equal(state.recognition.accepted, true);
  assert.equal(state.mode, "practice");
  assert.ok(state.activity.some((entry) => entry.label === "Recognition accepted"));
});

test("editor hunks can be toggled and applied", () => {
  let state = applyAction(structuredClone(initialState), "set_mode", { mode: "edit" });
  state = applyAction(state, "toggle_hunk", { id: "tenor-entrance" });
  state = applyAction(state, "apply_edit");

  assert.equal(state.editor.applied, true);
  assert.equal(state.editor.hunks.find((hunk) => hunk.id === "tenor-entrance").selected, false);
  assert.equal(state.mode, "view");
});

test("an export can be prepared and queued as an activity", () => {
  const state = applyAction(structuredClone(initialState), "prepare_export", {
    format: "pdf",
  });

  assert.equal(state.export.selected, "pdf");
  assert.equal(state.export.status, "ready");
  assert.equal(state.activity[0].label, "PDF score ready");
});

test("editor supports full-text review and rejecting a proposal", () => {
  let state = applyAction(structuredClone(initialState), "set_editor_view", { view: "full" });
  state = applyAction(state, "reject_edit");

  assert.equal(state.editor.view, "full");
  assert.equal(state.editor.decision, "rejected");
  assert.equal(state.editor.applied, false);
});

test("diff filters and setup scenarios change independently", () => {
  let state = applyAction(structuredClone(initialState), "toggle_diff_filter", { kind: "Lyrics" });
  state = applyAction(state, "set_setup_scenario", { scenario: "warning" });

  assert.equal(state.compare.filters.Lyrics, false);
  assert.equal(state.setup.scenario, "warning");
  assert.equal(state.setup.checks.find((check) => check.id === "omr").status, "check");
});

test("score and transport controls keep measurable state", () => {
  let state = applyAction(structuredClone(initialState), "set_score_page", { delta: 1 });
  state = applyAction(state, "set_zoom", { delta: 20 });
  state = applyAction(state, "toggle_loop");
  state = applyAction(state, "restart_playback");

  assert.equal(state.score.page, 4);
  assert.equal(state.score.zoom, 112);
  assert.equal(state.practice.loopEnabled, false);
  assert.equal(state.progress, 0);
});

test("practice mix mode, timeline scrub, and score selection update state", () => {
  let state = applyAction(structuredClone(initialState), "select_score", { id: "koome-kokku" });
  assert.equal(state.activeScore, "koome-kokku");
  assert.equal(state.progress, 0);

  state = applyAction(state, "set_mix_mode", { mixMode: "mute" });
  state = applyAction(state, "set_progress", { progress: 0.65 });

  assert.equal(state.practice.mixMode, "mute");
  assert.equal(state.progress, 0.65);
});

test("Kratt suggestion applies a meaningful delta from initial practice state", () => {
  const before = structuredClone(initialState);
  const after = applyAction(before, "apply_suggestion");

  assert.equal(after.applied, true);
  assert.notDeepEqual(after.loop, before.loop);
  assert.notEqual(after.tempo, before.tempo);
});
