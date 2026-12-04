import assert from "node:assert/strict";
import test from "node:test";
import { loadCoachView } from "./load-coach-view.mjs";
import { applyAction, initialState, migrateState } from "./state.mjs";

test("all Phase 2 workflow modes are valid", () => {
  const modes = [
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

// COACH-17: the library is the rail with its one "Add scores" button, not a workflow.
test("a host asking for the old library mode opens Practice", () => {
  const state = applyAction(structuredClone(initialState), "set_mode", { mode: "library" });
  assert.equal(state.mode, "practice");
  assert.equal(migrateState({ ...structuredClone(initialState), mode: "library" }).mode, "practice");
});

// COACH-11, T12: Kratt is opened on purpose, never by a stored preference.
test("Kratt starts closed, and a resume closes it and ends an unfinished take", () => {
  assert.equal(initialState.chatOpen, false);
  let state = applyAction(structuredClone(initialState), "set_chat_open", { open: true });
  state = applyAction(state, "start_take");
  state = applyAction(state, "resume");
  assert.equal(state.chatOpen, false);
  assert.equal(state.coach.phase, "idle");
  assert.equal(migrateState({ ...structuredClone(initialState), chatOpen: true }).chatOpen, false);
});

test("a stored state from before the Coach redesign loads with Kratt closed and an idle Coach", () => {
  const stored = { ...structuredClone(initialState), chatOpen: true, coach: { listening: true, accuracy: 86, deviation: 8 } };
  const state = migrateState(stored);
  assert.deepEqual(state.coach, { phase: "idle", lastTake: null });
  assert.equal(state.chatOpen, false);
});

// COACH-08, -09: idle, listening and report; "Try again" starts the next take from the report.
test("a take moves the Coach from idle to listening to report and keeps what was sung", () => {
  let state = applyAction(structuredClone(initialState), "set_mode", { mode: "coach" });
  assert.equal(state.coach.phase, "idle");
  assert.throws(() => applyAction(state, "stop_take"), /Start a take/);
  state = applyAction(state, "start_take");
  assert.equal(state.coach.phase, "listening");
  assert.throws(() => applyAction(state, "start_take"), /already/);
  state = applyAction(state, "stop_take");
  assert.equal(state.coach.phase, "report");
  assert.deepEqual(state.coach.lastTake, { score: "ave-verum", voice: "Alto", loop: [17, 24] });
  state = applyAction(state, "start_take");
  assert.equal(state.coach.phase, "listening");
});

test("each Coach phase names one primary action", async () => {
  const view = await loadCoachView();
  let state = applyAction(structuredClone(initialState), "set_mode", { mode: "coach" });
  const primary = (current) => {
    const take = current.coach.lastTake;
    const findings = current.coach.phase === "report"
      ? view.coachReportView({ scoreId: take.score, part: take.voice, range: take.loop }).workItems.map((item) => item.finding)
      : [];
    return view.primaryAction(current.coach.phase, findings).name;
  };
  assert.equal(primary(state), "Start listening");
  state = applyAction(state, "start_take");
  assert.equal(primary(state), "Stop and see summary");
  state = applyAction(state, "stop_take");
  assert.equal(primary(state), "Loop bar 19");
});

// COACH-10: the Coach has no part of its own; select_voice is the one part store.
test("the Coach reads the one part store and keeps no part picker state of its own", () => {
  let state = applyAction(structuredClone(initialState), "select_voice", { voice: "Tenor" });
  assert.equal(Object.hasOwn(state.coach, "part"), false);
  assert.equal(Object.hasOwn(state.coach, "voice"), false);
  state = applyAction(state, "start_take");
  state = applyAction(state, "stop_take");
  assert.equal(state.coach.lastTake.voice, "Tenor");
  assert.equal(Object.hasOwn(migrateState({ ...structuredClone(initialState), coach: { phase: "idle", lastTake: null, part: "Bass" } }).coach, "part"), false);
});

test("a finding's Loop and Slow open Practice on its bars", () => {
  let state = applyAction(structuredClone(initialState), "coach_finding_action", { bars: [19, 19], slow: false });
  assert.equal(state.mode, "practice");
  assert.deepEqual(state.loop, [19, 19]);
  assert.equal(state.practice.loopEnabled, true);
  assert.equal(state.tempo, initialState.tempo);
  state = applyAction(state, "coach_finding_action", { bars: [19, 20], slow: true });
  assert.deepEqual(state.loop, [19, 20]);
  assert.equal(state.tempo, 65);
});

test("Ask Kratt on a finding opens Kratt with the question in the composer, and sending clears it", () => {
  const question = "How do I fix bar 19 in the Alto part?";
  let state = applyAction(structuredClone(initialState), "ask_kratt", { question });
  assert.equal(state.chatOpen, true);
  assert.equal(state.krattDraft, question);
  state = applyAction(state, "send_message", { message: question });
  assert.equal(state.krattDraft, "");
  assert.throws(() => applyAction(state, "ask_kratt", { question: "" }), /question/);
});

test("Continue opens the score in Practice", () => {
  let state = applyAction(structuredClone(initialState), "set_mode", { mode: "coach" });
  state = applyAction(state, "continue_score", { id: "mu-suda" });
  assert.equal(state.activeScore, "mu-suda");
  assert.equal(state.mode, "practice");
});

test("picking another score leaves the Coach idle", () => {
  let state = applyAction(structuredClone(initialState), "start_take");
  state = applyAction(state, "stop_take");
  state = applyAction(state, "select_score", { id: "koome-kokku" });
  assert.equal(state.coach.phase, "idle");
});
