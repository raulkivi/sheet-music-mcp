import { createExtAppsBridge } from "@sheet-music-mcp/ui-kit/host/ExtAppsBridge";
import { ScoreView } from "@sheet-music-mcp/ui-kit/score/ScoreView";
import { AudioElementPort } from "../practice-player/audio.ts";
import { DomUi as PracticeDom } from "../practice-player/dom.ts";
import { ScoreDom } from "../practice-coach/scoreDom.ts";
import { StudioCoachAdapter } from "./coach.ts";
import { StudioCoachUi } from "./coachUi.ts";
import { StudioDom } from "./dom.ts";
import {
  isStudioWorkflow,
  LocalPreferenceStore,
  type StudioPreferences,
} from "./model.ts";
import {
  StudioScoreController,
  StudioServerScoreRenderer,
} from "./score.ts";
import { StudioShell, UnavailableStudioHost } from "./studio.ts";
import { PlaywrightStudioHost } from "./playwrightHost.ts";
import { StudioPracticeAdapter } from "./practice.ts";
import "./style.css";

const bridge = createExtAppsBridge({
  name: "kannel-rehearsal-studio",
  version: "0.1.0",
});
const ui = new StudioDom(document);
const preferences = new LocalPreferenceStore({
  getItem: (key) => window.localStorage.getItem(key),
  setItem: (key, value) => window.localStorage.setItem(key, value),
});
const host = new URLSearchParams(window.location.search).get("studio") === "seeded"
  ? new PlaywrightStudioHost(bridge)
  : new UnavailableStudioHost();
const score = new StudioScoreController(
  host,
  [
    () => ScoreView.create(),
    async () => new StudioServerScoreRenderer(host),
  ],
  ui,
);
const playerUi = new PracticeDom(document, "practice-");
const practice = new StudioPracticeAdapter(
  host,
  playerUi,
  new AudioElementPort(playerUi.audioElement),
  { request: (callback) => requestAnimationFrame(callback) },
  async () => ScoreView.create(),
);
const coachUi = new StudioCoachUi(document);
const coachScore = new ScoreDom(document, "coach-");
const coach = new StudioCoachAdapter(
  host,
  coachUi,
  coachScore,
  [
    () => ScoreView.create(),
    async () => new StudioServerScoreRenderer(host),
  ],
  practice,
);
const shell = new StudioShell(
  host,
  preferences,
  ui,
  score,
  undefined,
  practice,
  coach,
);

bridge.onHostContext((context) => {
  ui.applyHostContext(context);
  practice.applyHostContext(context);
  coach.applyHostContext(context);
});
void bridge.connect().then((context) => {
  ui.applyHostContext(context);
  practice.applyHostContext(context);
  coach.applyHostContext(context);
});

const requested = new URLSearchParams(window.location.search).get("mode");
const preferred: Partial<StudioPreferences> =
  requested && isStudioWorkflow(requested) ? { activeWorkflow: requested } : {};

void Promise.all([
  practice.start(),
  coach.start(),
]).then(() => shell.start(preferred)).catch((error: unknown) => {
  ui.showPreferenceError(
    error instanceof Error ? error.message : "The Studio shell could not start.",
  );
  console.error(error);
});
