import { createExtAppsBridge } from "@sheet-music-mcp/ui-kit/host/ExtAppsBridge";
import { ScoreView } from "@sheet-music-mcp/ui-kit/score/ScoreView";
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
const shell = new StudioShell(host, preferences, ui, score);

bridge.onHostContext((context) => ui.applyHostContext(context));
void bridge.connect().then((context) => ui.applyHostContext(context));

const requested = new URLSearchParams(window.location.search).get("mode");
const preferred: Partial<StudioPreferences> =
  requested && isStudioWorkflow(requested) ? { activeWorkflow: requested } : {};

void shell.start(preferred).catch((error: unknown) => {
  ui.showPreferenceError(
    error instanceof Error ? error.message : "The Studio shell could not start.",
  );
  console.error(error);
});
