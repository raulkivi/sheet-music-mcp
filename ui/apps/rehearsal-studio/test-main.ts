import { createExtAppsBridge } from "@sheet-music-mcp/ui-kit/host/ExtAppsBridge";
import { mountStudio } from "./mount.ts";
import { PlaywrightStudioHost } from "./playwrightHost.ts";

const bridge = createExtAppsBridge({
  name: "kannel-rehearsal-studio-playwright",
  version: "0.1.0",
});

mountStudio(bridge, new PlaywrightStudioHost(bridge));
