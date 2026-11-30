import { createExtAppsBridge } from "@sheet-music-mcp/ui-kit/host/ExtAppsBridge";
import { mountStudio } from "./mount.ts";
import { UnavailableStudioHost } from "./studio.ts";

const bridge = createExtAppsBridge({
  name: "kannel-rehearsal-studio",
  version: "0.1.0",
});

mountStudio(bridge, new UnavailableStudioHost());
