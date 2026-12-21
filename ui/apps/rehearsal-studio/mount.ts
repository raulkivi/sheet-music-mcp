import type { HostBridge } from "@sheet-music-mcp/ui-kit/host/HostBridge";
import { ScoreView } from "@sheet-music-mcp/ui-kit/score/ScoreView";
import type { StudioHost } from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import type { StudioLibrary } from "@sheet-music-mcp/ui-kit/studio/StudioLibrary";
import { VerovioPanes } from "../diff-viewer/panes.ts";
import { VerovioPane as RecognitionPane } from "../recognition-review/score.ts";
import { AudioElementPort } from "../practice-player/audio.ts";
import { MixerDrawer, PHONE_QUERY } from "./drawer.ts";
import { DomUi as PracticeDom } from "../practice-player/dom.ts";
import { StudioCoachAdapter } from "./coach.ts";
import { CoachScoreDom } from "./coachScoreDom.ts";
import { StudioCoachUi } from "./coachUi.ts";
import { StudioComparison } from "./comparison.ts";
import { StudioDom } from "./dom.ts";
import { StudioEditor } from "./edit.ts";
import { KeptScores } from "./hostLibrary.ts";
import { KeptScoresDom } from "./hostLibraryDom.ts";
import {
  isStudioWorkflow,
  LocalPreferenceStore,
  type StudioPreferences,
} from "./model.ts";
import {
  StudioScoreController,
  StudioServerScoreRenderer,
} from "./score.ts";
import { StudioShell } from "./studio.ts";
import { StudioPracticeAdapter } from "./practice.ts";
import {
  SessionRecognitionJobStore,
  StudioRecognition,
} from "./recognition.ts";
import "@sheet-music-mcp/ui-kit/tokens.css";
import "@sheet-music-mcp/ui-kit/chrome.css";
import "./style.css";

/** What the host that serves the page offers beyond the StudioHost contract. */
export interface StudioMountOptions {
  /** False where the host never opens pitch-mcp's server microphone (the local Studio host). */
  serverMicrophone?: boolean;
  /** The host's library of scores kept between runs (the local Studio host). */
  library?: StudioLibrary;
}

export function mountStudio(bridge: HostBridge, host: StudioHost, options: StudioMountOptions = {}): void {
  const ui = new StudioDom(document, (url) => bridge.openLink(url));
  ui.bindDisplayModeRequest(async (mode) => {
    ui.showDisplayMode(await bridge.requestDisplayMode(mode));
  });
  const preferences = new LocalPreferenceStore({
    getItem: (key) => window.localStorage.getItem(key),
    setItem: (key, value) => window.localStorage.setItem(key, value),
  });
  const score = new StudioScoreController(
    host,
    [
      () => ScoreView.create(),
      async () => new StudioServerScoreRenderer(host),
    ],
    ui,
  );
  const drawer = document.querySelector<HTMLDetailsElement>("#practice-drawer");
  if (drawer) new MixerDrawer(drawer, matchMedia(PHONE_QUERY));
  const playerUi = new PracticeDom(document, "practice-");
  const practice = new StudioPracticeAdapter(
    host,
    playerUi,
    new AudioElementPort(playerUi.audioElement),
    { request: (callback) => requestAnimationFrame(callback) },
    async () => ScoreView.create(),
  );
  const coachUi = new StudioCoachUi(document);
  const coachScore = new CoachScoreDom(document, "coach-");
  const coach = new StudioCoachAdapter(
    host,
    coachUi,
    coachScore,
    [
      () => ScoreView.create(),
      async () => new StudioServerScoreRenderer(host),
    ],
    practice,
    undefined,
    options.serverMicrophone === undefined ? {} : { serverMicrophone: options.serverMicrophone },
  );
  const editor = new StudioEditor(host, ui);
  const compareReference = document.querySelector<HTMLElement>("#compare-reference");
  const compareTarget = document.querySelector<HTMLElement>("#compare-target");
  const compareRoot = document.querySelector<HTMLElement>("#panel-compare");
  if (!compareReference || !compareTarget || !compareRoot) {
    throw new Error("Studio comparison panes are missing.");
  }
  const comparison = new StudioComparison(
    host,
    ui,
    new VerovioPanes(compareReference, compareTarget, compareRoot),
  );
  const recognitionScore = document.querySelector<HTMLElement>("#recognition-score");
  if (!recognitionScore) {
    throw new Error("Studio recognition score pane is missing.");
  }
  const recognitionPane = new RecognitionPane(recognitionScore);
  let shell!: StudioShell;
  const recognition = new StudioRecognition(
    host,
    ui,
    () => recognitionPane,
    {
      store: new SessionRecognitionJobStore({
        getItem: (key) => window.sessionStorage.getItem(key),
        setItem: (key, value) => window.sessionStorage.setItem(key, value),
        removeItem: (key) => window.sessionStorage.removeItem(key),
      }),
      pdfSupported: () => shell.pdfImportSupported(),
      onState: (jobId, state) => shell.recognitionState(jobId, state),
    },
  );
  shell = new StudioShell(
    host,
    preferences,
    ui,
    score,
    undefined,
    practice,
    coach,
    editor,
    comparison,
    recognition,
  );

  coachUi.onFindingAction((payload) => void shell.selectWorkflow("practice", payload));
  coachUi.onAskKratt((question) => void shell.askKratt(question));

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
  const preferred: Partial<StudioPreferences> = {
    ...(requested && isStudioWorkflow(requested)
      ? { activeWorkflow: requested }
      : {}),
    // Kratt is opened on purpose (header button, "Ask Kratt"), never by a stored preference.
    assistantOpen: false,
  };

  void Promise.all([
    practice.start(),
    coach.start(),
  ]).then(() => shell.start(preferred)).then(async () => {
    const library = options.library;
    if (library === undefined) return;
    await new KeptScores(library, new KeptScoresDom(document), shell, (question) => window.confirm(question)).start();
  }).catch((error: unknown) => {
    ui.showPreferenceError(
      error instanceof Error ? error.message : "The Studio shell could not start.",
    );
    console.error(error);
  });
}
