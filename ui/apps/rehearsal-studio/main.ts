import { createExtAppsBridge } from "@sheet-music-mcp/ui-kit/host/ExtAppsBridge";
import { StudioDom } from "./dom.ts";
import {
  isStudioWorkflow,
  LocalPreferenceStore,
  type StudioPreferences,
} from "./model.ts";
import { StudioShell, UnavailableStudioHost } from "./studio.ts";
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
const shell = new StudioShell(new UnavailableStudioHost(), preferences, ui);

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
