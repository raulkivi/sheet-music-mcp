import type { HostBridge } from "@sheet-music-mcp/ui-kit/host/HostBridge";
import { createExtAppsBridge } from "@sheet-music-mcp/ui-kit/host/ExtAppsBridge";
import type { StudioHost } from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import { mountStudio } from "./mount.ts";

export function bootstrapStudio(createHost: (bridge: HostBridge) => StudioHost): void {
  const bridge = createExtAppsBridge({
    name: "kannel-rehearsal-studio",
    version: "0.1.0",
    displayModes: ["inline", "fullscreen"],
  });
  const host = createHost(bridge);
  mountStudio(bridge, host);
}
