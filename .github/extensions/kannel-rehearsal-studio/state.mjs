import { createHash } from "node:crypto";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";

const FORMAT = "kannel-rehearsal-studio";
const VERSION = 1;
// No "library" mode: the rail and its one "Add scores" button are the library (COACH-17).
const MODES = new Set([
  "import",
  "review",
  "view",
  "practice",
  "coach",
  "edit",
  "compare",
  "export",
  "setup",
]);
const VOICES = new Set(["Soprano", "Alto", "Tenor", "Bass"]);
const MIX_MODES = new Set(["lead", "solo", "mute", "balanced"]);
const SCORES = new Set(["ave-verum", "koome-kokku", "mu-suda"]);
const VIEWPORTS = new Set(["desktop", "mobile"]);
// The three Coach states the shipped Studio tells apart (primaryAction.ts): idle, listening, report.
const COACH_PHASES = new Set(["idle", "listening", "report"]);
// Practice speed a finding's "Slow" asks for (findings.ts SLOW_TEMPO), in percent.
const SLOW_TEMPO = 65;
const extensionDir = path.dirname(fileURLToPath(import.meta.url));
const workspaceRoot = path.resolve(extensionDir, "../../..");
const copilotHome = process.env.COPILOT_HOME?.trim() || path.join(os.homedir(), ".copilot");
const workspaceKey = createHash("sha256").update(workspaceRoot).digest("hex").slice(0, 16);
const dataDir = path.join(copilotHome, "extension-data", "kannel-rehearsal-studio");
const statePath = path.join(dataDir, `${workspaceKey}.json`);

export const initialState = Object.freeze({
  format: FORMAT,
  version: VERSION,
  activeScore: "ave-verum",
  mode: "practice",
  voice: "Alto",
  playing: false,
  tempo: 75,
  loop: [17, 24],
  progress: 0.28,
  score: {
    page: 3,
    pageCount: 5,
    zoom: 92,
    fullscreen: false,
    saved: false,
  },
  practice: {
    count_in: true,
    loopEnabled: true,
    mixMode: "lead",
  },
  viewport: "desktop",
  theme: "light",
  // Kratt is opened on purpose (header button, a finding's Ask Kratt), never by a stored preference.
  chatOpen: false,
  // The question a finding's "Ask Kratt" puts in the composer.
  krattDraft: "",
  applied: false,
  messages: [
    {
      role: "assistant",
      text: "Welcome back, Mari. Ready to work on Ave verum corpus?",
    },
    {
      role: "user",
      text: "Where did I drift in my last Alto take?",
    },
    {
      role: "assistant",
      text: "Bars 19–22 crept 8 to 18 cents sharp on the Alto entrance. I can narrow the loop to bars 19–22 and slow it to 65 % so you can lock the pitch.",
    },
  ],
  import: {
    source: "score-photos",
    jobStatus: "complete",
    progress: 1,
    pageCount: 3,
  },
  recognition: {
    accepted: false,
    engine: "Audiveris",
    selectedIssue: "staff-line",
    issues: [
      { id: "staff-line", bar: 6, severity: "review", title: "Faint staff line", resolved: false },
      { id: "breath-mark", bar: 23, severity: "review", title: "Possible breath mark", resolved: false },
    ],
  },
  // The part is not here: the Coach reads the one part store, `voice` (COACH-10).
  coach: {
    phase: "idle",
    /** What the last take sang: { score, voice, loop }; the report is built from it. */
    lastTake: null,
  },
  editor: {
    applied: false,
    valid: true,
    view: "changes",
    decision: "open",
    hunks: [
      { id: "alto-passage", label: "Simplify Alto rhythm in bars 17–18", selected: true },
      { id: "tenor-entrance", label: "Correct Tenor entrance in bar 31", selected: true },
    ],
  },
  export: {
    selected: "pdf",
    status: "idle",
  },
  compare: {
    filters: {
      Pitch: true,
      Rhythm: true,
      Lyrics: true,
      Dynamics: true,
    },
    selected: "alto-18",
  },
  setup: {
    checked: "Just now",
    scenario: "warning",
    checks: [
      { id: "render", label: "Score rendering", status: "ready", detail: "Verovio available" },
      { id: "synth", label: "Practice audio", status: "ready", detail: "FluidSynth and soundfont available" },
      { id: "omr", label: "Score recognition", status: "check", detail: "Audiveris is not installed; oemer is available but flattens SATB" },
      { id: "pitch", label: "Live pitch coach", status: "ready", detail: "Browser microphone supported" },
      { id: "compare", label: "Score comparison", status: "ready", detail: "MusicXML engine ready" },
    ],
  },
  activity: [
    { label: "Learning track ready", detail: "Today, 20:14", type: "success" },
    { label: "Recognition reviewed", detail: "2 items to confirm", type: "info" },
    { label: "Take 3 analyzed", detail: "Alto · bars 17–24", type: "marker" },
  ],
});

function cloneInitialState() {
  return JSON.parse(JSON.stringify(initialState));
}

function isString(value, max = 1000) {
  return typeof value === "string" && value.length <= max;
}

function isLoop(loop) {
  return (
    Array.isArray(loop) &&
    loop.length === 2 &&
    Number.isInteger(loop[0]) &&
    Number.isInteger(loop[1]) &&
    loop[0] >= 1 &&
    loop[1] >= loop[0]
  );
}

/** A host asking for the old library workflow opens Practice, as the Studio's shownWorkflow does. */
function shownMode(mode) {
  return mode === "library" ? "practice" : mode;
}

export function validateState(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Stored prototype state is not an object.");
  }
  if (value.format !== FORMAT || value.version !== VERSION) {
    throw new Error("Stored prototype state has an unsupported format or version.");
  }
  if (!MODES.has(value.mode) || !VOICES.has(value.voice)) {
    throw new Error("Stored prototype state has an unknown workflow or voice.");
  }
  if (!SCORES.has(value.activeScore)) {
    throw new Error("Stored prototype state has an unknown active score.");
  }
  if (typeof value.playing !== "boolean" || typeof value.applied !== "boolean") {
    throw new Error("Stored prototype state has invalid flags.");
  }
  if (!Number.isInteger(value.tempo) || value.tempo < 40 || value.tempo > 140) {
    throw new Error("Stored prototype state has an invalid tempo.");
  }
  if (!isLoop(value.loop)) {
    throw new Error("Stored prototype state has an invalid loop.");
  }
  if (
    typeof value.progress !== "number" ||
    value.progress < 0 ||
    value.progress > 1 ||
    !VIEWPORTS.has(value.viewport) ||
    !new Set(["light", "dark"]).has(value.theme) ||
    typeof value.chatOpen !== "boolean" ||
    !isString(value.krattDraft, 500)
  ) {
    throw new Error("Stored prototype state has invalid display settings.");
  }
  if (
    !value.score ||
    !Number.isInteger(value.score.page) ||
    !Number.isInteger(value.score.pageCount) ||
    value.score.page < 1 ||
    value.score.page > value.score.pageCount ||
    !Number.isInteger(value.score.zoom) ||
    value.score.zoom < 60 ||
    value.score.zoom > 200
  ) {
    throw new Error("Stored prototype state has invalid score navigation.");
  }
  if (
    !value.practice ||
    typeof value.practice.count_in !== "boolean" ||
    typeof value.practice.loopEnabled !== "boolean" ||
    !MIX_MODES.has(value.practice.mixMode)
  ) {
    throw new Error("Stored prototype state has invalid practice controls.");
  }
  if (
    !Array.isArray(value.messages) ||
    value.messages.length > 40 ||
    value.messages.some(
      (message) =>
        !message ||
        !new Set(["user", "assistant"]).has(message.role) ||
        !isString(message.text, 1000),
    )
  ) {
    throw new Error("Stored prototype state has invalid conversation data.");
  }
  if (!value.import || !new Set(["photo", "pdf", "musicxml", "score-photos"]).has(value.import.source)) {
    throw new Error("Stored prototype state has invalid import settings.");
  }
  if (
    !value.recognition ||
    typeof value.recognition.accepted !== "boolean" ||
    !Array.isArray(value.recognition.issues)
  ) {
    throw new Error("Stored prototype state has invalid recognition data.");
  }
  const take = value.coach?.lastTake;
  if (
    !value.coach ||
    !COACH_PHASES.has(value.coach.phase) ||
    (take !== null && (!take || !SCORES.has(take.score) || !VOICES.has(take.voice) || !isLoop(take.loop))) ||
    (value.coach.phase === "report" && take === null)
  ) {
    throw new Error("Stored prototype state has invalid coach data.");
  }
  if (
    !value.editor ||
    typeof value.editor.applied !== "boolean" ||
    typeof value.editor.valid !== "boolean" ||
    !Array.isArray(value.editor.hunks)
  ) {
    throw new Error("Stored prototype state has invalid editor data.");
  }
  if (!value.export || !new Set(["pdf", "musicxml", "annotated", "audio"]).has(value.export.selected)) {
    throw new Error("Stored prototype state has invalid export settings.");
  }
  if (
    !value.compare ||
    !value.compare.filters ||
    ["Pitch", "Rhythm", "Lyrics", "Dynamics"].some(
      (kind) => typeof value.compare.filters[kind] !== "boolean",
    )
  ) {
    throw new Error("Stored prototype state has invalid compare filters.");
  }
  if (!value.setup || !Array.isArray(value.setup.checks) || !Array.isArray(value.activity)) {
    throw new Error("Stored prototype state has invalid setup or activity data.");
  }
  return value;
}

/** A page (re)opening: Kratt closed, and a take that was running cannot go on. */
export function resumeState(value) {
  const next = structuredClone(value);
  next.chatOpen = false;
  next.krattDraft = "";
  if (next.coach.phase === "listening") next.coach.phase = "idle";
  return next;
}

/** Reads a stored state of any earlier shape, then resumes it. */
export function migrateState(value) {
  // Before the Coach redesign: { listening, accuracy, deviation }; the part lived nowhere else.
  const storedTake = value?.coach?.lastTake ?? null;
  const phase = COACH_PHASES.has(value?.coach?.phase)
    ? value.coach.phase
    : value?.coach?.listening === true ? "listening" : "idle";
  const migrated = {
    ...cloneInitialState(),
    ...value,
    mode: shownMode(value?.mode ?? initialState.mode),
    import: { ...initialState.import, ...value?.import },
    score: { ...initialState.score, ...value?.score },
    practice: { ...initialState.practice, ...value?.practice },
    recognition: {
      ...initialState.recognition,
      ...value?.recognition,
      issues: value?.recognition?.issues ?? initialState.recognition.issues,
    },
    coach: { phase: phase === "report" && storedTake === null ? "idle" : phase, lastTake: storedTake },
    editor: {
      ...initialState.editor,
      ...value?.editor,
      hunks: value?.editor?.hunks ?? initialState.editor.hunks,
    },
    export: { ...initialState.export, ...value?.export },
    compare: {
      ...initialState.compare,
      ...value?.compare,
      filters: { ...initialState.compare.filters, ...value?.compare?.filters },
    },
    setup: {
      ...initialState.setup,
      ...value?.setup,
      checks: value?.setup?.checks ?? initialState.setup.checks,
    },
    activity: value?.activity ?? initialState.activity,
  };
  return validateState(resumeState(migrated));
}

export async function loadState() {
  try {
    const raw = await readFile(statePath, "utf8");
    return migrateState(JSON.parse(raw));
  } catch (error) {
    if (error?.code === "ENOENT") {
      return cloneInitialState();
    }
    throw new Error(`Could not read Kannel prototype state: ${error.message}`);
  }
}

let writeQueue = Promise.resolve();

export async function saveState(state) {
  validateState(state);
  const serialized = `${JSON.stringify(state, null, 2)}\n`;
  const operation = async () => {
    await mkdir(dataDir, { recursive: true });
    const temporaryPath = path.join(dataDir, `${workspaceKey}.${randomUUID()}.tmp`);
    try {
      await writeFile(temporaryPath, serialized, { encoding: "utf8", mode: 0o600 });
      await rename(temporaryPath, statePath);
    } catch (error) {
      await rm(temporaryPath, { force: true });
      throw new Error(`Could not save Kannel prototype state: ${error.message}`);
    }
  };
  writeQueue = writeQueue.then(operation, operation);
  await writeQueue;
  return state;
}

function assistantReply(message) {
  const normalized = message.toLowerCase();
  if (normalized.includes("sharp") || normalized.includes("pitch")) {
    return "In the last take, bars 20–21 drifted about 18 cents sharp. Try the entrance again with a softer consonant and a slightly lower starting note.";
  }
  if (normalized.includes("compare") || normalized.includes("difference")) {
    return "This edition moves the Alto line in bar 18 and removes one breath mark in bar 23. Open Compare to inspect both changes in context.";
  }
  if (normalized.includes("ocr") || normalized.includes("scan") || normalized.includes("recognition")) {
    return "Recognition looks complete. One thin staff line in bar 6 needs confirmation, so I suggest opening Review before accepting the score.";
  }
  if (normalized.includes("slow") || normalized.includes("tempo")) {
    return "I can reduce the tempo without changing pitch. Use the tempo control, or ask me to set an exact percentage.";
  }
  return "I’m ready. I can set up a learning track, explain a difficult passage, review recognition, compare editions, or summarize a practice take.";
}

function selectScore(next, id) {
  // Another score is another Coach session.
  if (next.activeScore !== id) next.coach.phase = "idle";
  next.activeScore = id;
  next.playing = false;
  next.progress = 0;
  next.score.page = 1;
}

function addActivity(next, label, detail, type = "success") {
  next.activity = [{ label, detail, type }, ...next.activity].slice(0, 8);
}

export function applyAction(state, name, input = {}) {
  const next = structuredClone(state);

  switch (name) {
    case "set_mode": {
      const mode = shownMode(input.mode);
      if (!MODES.has(mode)) throw new Error("Choose a valid studio mode.");
      next.mode = mode;
      next.playing = false;
      break;
    }
    case "select_score":
      if (!SCORES.has(input.id)) throw new Error("Choose a valid score.");
      selectScore(next, input.id);
      break;
    case "continue_score":
      if (!SCORES.has(input.id)) throw new Error("Choose a valid score.");
      selectScore(next, input.id);
      next.mode = "practice";
      break;
    case "resume":
      return validateState(resumeState(next));
    case "select_voice":
      if (!VOICES.has(input.voice)) throw new Error("Choose a valid voice.");
      next.voice = input.voice;
      break;
    case "set_mix_mode":
      if (!MIX_MODES.has(input.mixMode)) throw new Error("Choose a valid practice mix mode.");
      next.practice.mixMode = input.mixMode;
      break;
    case "set_progress":
      if (typeof input.progress !== "number" || !Number.isFinite(input.progress) || input.progress < 0 || input.progress > 1) {
        throw new Error("Progress must be between 0 and 1.");
      }
      next.progress = input.progress;
      break;
    case "set_playing":
      if (typeof input.playing !== "boolean") throw new Error("Playing must be true or false.");
      next.playing = input.playing;
      break;
    case "restart_playback":
      next.playing = false;
      next.progress = 0;
      break;
    case "set_score_page": {
      if (input.delta !== -1 && input.delta !== 1) throw new Error("Page change must move back or forward.");
      next.score.page = Math.max(1, Math.min(next.score.pageCount, next.score.page + input.delta));
      break;
    }
    case "set_zoom":
      if (!Number.isInteger(input.delta)) throw new Error("Zoom change must be a whole number.");
      next.score.zoom = Math.max(60, Math.min(200, next.score.zoom + input.delta));
      break;
    case "toggle_fullscreen":
      next.score.fullscreen = !next.score.fullscreen;
      break;
    case "toggle_count_in":
      next.practice.count_in = !next.practice.count_in;
      break;
    case "toggle_loop":
      next.practice.loopEnabled = !next.practice.loopEnabled;
      break;
    case "save_score":
      next.score.saved = true;
      addActivity(next, "Score page saved", `Page ${next.score.page} exported as SVG`, "success");
      break;
    case "set_tempo":
      if (!Number.isInteger(input.tempo) || input.tempo < 40 || input.tempo > 140) {
        throw new Error("Tempo must be a whole number from 40 to 140.");
      }
      next.tempo = input.tempo;
      break;
    case "set_loop":
      if (
        !Array.isArray(input.loop) ||
        input.loop.length !== 2 ||
        input.loop.some((bar) => !Number.isInteger(bar) || bar < 1) ||
        input.loop[0] > input.loop[1]
      ) {
        throw new Error("Loop must contain an ordered pair of positive bar numbers.");
      }
      next.loop = input.loop;
      break;
    case "set_viewport":
      if (!VIEWPORTS.has(input.viewport)) throw new Error("Choose desktop or mobile.");
      next.viewport = input.viewport;
      if (input.viewport === "mobile") next.chatOpen = false;
      break;
    case "set_theme":
      if (!new Set(["light", "dark"]).has(input.theme)) throw new Error("Choose light or dark.");
      next.theme = input.theme;
      break;
    case "set_chat_open":
      if (typeof input.open !== "boolean") throw new Error("Chat visibility must be true or false.");
      next.chatOpen = input.open;
      break;
    case "set_import_source":
      if (!new Set(["photo", "pdf", "musicxml", "score-photos"]).has(input.source)) {
        throw new Error("Choose a valid import source.");
      }
      next.import.source = input.source;
      next.import.jobStatus = "ready";
      next.import.progress = 0;
      break;
    case "run_import":
      next.import.jobStatus = "complete";
      next.import.progress = 1;
      next.import.pageCount = 3;
      next.mode = "review";
      addActivity(next, "Score recognized", "3 pages with 2 review items", "info");
      break;
    case "accept_recognition":
      next.recognition.accepted = true;
      next.recognition.issues = next.recognition.issues.map((issue) => ({ ...issue, resolved: true }));
      next.mode = "practice";
      addActivity(next, "Recognition accepted", "Score moved to Practice");
      break;
    case "rerun_recognition":
      next.recognition.engine = input.engine === "oemer" ? "oemer" : "Audiveris";
      addActivity(next, "Recognition rerun", `Using ${next.recognition.engine}`, "info");
      break;
    case "set_issue":
      if (!next.recognition.issues.some((issue) => issue.id === input.id)) {
        throw new Error("Choose a known recognition issue.");
      }
      next.recognition.selectedIssue = input.id;
      break;
    case "resolve_issue":
      next.recognition.issues = next.recognition.issues.map((issue) =>
        issue.id === input.id ? { ...issue, resolved: !issue.resolved } : issue,
      );
      break;
    case "start_take":
      // From idle, or "Try again" from a report.
      if (next.coach.phase === "listening") throw new Error("A take is already running.");
      next.coach.phase = "listening";
      next.mode = "coach";
      next.playing = false;
      addActivity(next, "Coaching started", "Browser microphone active", "info");
      break;
    case "stop_take":
      if (next.coach.phase !== "listening") throw new Error("Start a take before stopping it.");
      next.coach.phase = "report";
      next.coach.lastTake = { score: next.activeScore, voice: next.voice, loop: [...next.loop] };
      addActivity(next, "Take analyzed", `${next.voice} · bars ${next.loop[0]}–${next.loop[1]}`, "success");
      break;
    case "coach_finding_action":
      // A finding's Loop or Slow: Practice on its bars, slowed for Slow (COACH-08).
      if (!isLoop(input.bars) || typeof input.slow !== "boolean") {
        throw new Error("A finding action needs its bars and whether to slow down.");
      }
      next.mode = "practice";
      next.playing = false;
      next.loop = [...input.bars];
      next.practice.loopEnabled = true;
      if (input.slow) next.tempo = SLOW_TEMPO;
      break;
    case "ask_kratt":
      if (!isString(input.question, 500) || !input.question.trim()) {
        throw new Error("Ask Kratt needs a question of 1 to 500 characters.");
      }
      next.chatOpen = true;
      next.krattDraft = input.question.trim();
      break;
    case "toggle_hunk": {
      const hunk = next.editor.hunks.find((candidate) => candidate.id === input.id);
      if (!hunk) throw new Error("Choose a known edit hunk.");
      hunk.selected = !hunk.selected;
      next.editor.applied = false;
      next.editor.decision = "open";
      break;
    }
    case "set_editor_view":
      if (!new Set(["changes", "full"]).has(input.view)) {
        throw new Error("Choose changes or full text.");
      }
      next.editor.view = input.view;
      break;
    case "reject_edit":
      next.editor.applied = false;
      next.editor.decision = "rejected";
      next.mode = "view";
      addActivity(next, "ABC edit rejected", "The original score remains unchanged", "info");
      break;
    case "apply_edit":
      next.editor.applied = true;
      next.editor.valid = true;
      next.editor.decision = "accepted";
      next.mode = "view";
      addActivity(next, "ABC edit applied", "Selected changes saved as a new version");
      break;
    case "validate_edit":
      next.editor.valid = true;
      addActivity(next, "ABC validated", "No syntax or part-structure errors", "info");
      break;
    case "toggle_diff_filter":
      if (!Object.hasOwn(next.compare.filters, input.kind)) {
        throw new Error("Choose a known comparison kind.");
      }
      next.compare.filters[input.kind] = !next.compare.filters[input.kind];
      break;
    case "select_diff":
      next.compare.selected = input.id;
      break;
    case "prepare_export":
      if (!new Set(["pdf", "musicxml", "annotated", "audio"]).has(input.format)) {
        throw new Error("Choose a valid export format.");
      }
      next.export.selected = input.format;
      next.export.status = "ready";
      next.mode = "export";
      addActivity(
        next,
        {
          pdf: "PDF score ready",
          musicxml: "MusicXML score ready",
          annotated: "Annotated scores ready",
          audio: "Practice audio ready",
        }[input.format],
        "Available to download or share",
      );
      break;
    case "set_setup_scenario": {
      if (!new Set(["ready", "warning", "failure"]).has(input.scenario)) {
        throw new Error("Choose a valid setup scenario.");
      }
      next.setup.scenario = input.scenario;
      next.setup.checked = "Just now";
      next.setup.checks = next.setup.checks.map((check) => {
        if (check.id !== "omr") return { ...check, status: "ready" };
        if (input.scenario === "ready") {
          return { ...check, status: "ready", detail: "Audiveris ready; SATB structure is preserved" };
        }
        if (input.scenario === "failure") {
          return { ...check, status: "must-fix", detail: "OMR is unavailable; install Audiveris or oemer" };
        }
        return { ...check, status: "check", detail: "Audiveris is not installed; oemer is available but flattens SATB" };
      });
      break;
    }
    case "fix_setup":
      next.setup.scenario = "ready";
      next.setup.checked = "Just now";
      next.setup.checks = next.setup.checks.map((check) => ({
        ...check,
        status: "ready",
        detail: check.id === "omr" ? "Audiveris installed; SATB structure is preserved" : check.detail,
      }));
      addActivity(next, "Setup repaired", "All five capabilities ready", "success");
      break;
    case "run_setup":
      next.setup.checked = "Just now";
      addActivity(next, "Setup checked", "Current capability status refreshed", "info");
      break;
    case "apply_suggestion":
      next.mode = "practice";
      next.voice = "Alto";
      next.tempo = 65;
      next.loop = [19, 22];
      next.practice.mixMode = "lead";
      next.practice.loopEnabled = true;
      next.applied = true;
      addActivity(next, "Focused phrase applied", "Alto · speed 65 % · bars 19–22", "success");
      break;
    case "send_message": {
      if (!isString(input.message, 500) || !input.message.trim()) {
        throw new Error("Message must contain 1 to 500 characters.");
      }
      const message = input.message.trim();
      next.messages = [
        ...next.messages,
        { role: "user", text: message },
        { role: "assistant", text: assistantReply(message) },
      ].slice(-40);
      next.chatOpen = true;
      next.krattDraft = "";
      break;
    }
    default:
      throw new Error(`Unknown studio action: ${name}`);
  }

  return validateState(next);
}

export function getStoragePath() {
  return statePath;
}
