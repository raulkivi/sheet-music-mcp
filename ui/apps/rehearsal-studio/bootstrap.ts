import type { HostBridge } from "@sheet-music-mcp/ui-kit/host/HostBridge";
import { createExtAppsBridge } from "@sheet-music-mcp/ui-kit/host/ExtAppsBridge";
import type { StudioHost } from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import { mountStudio, type StudioMountOptions } from "./mount.ts";

/** Mounts the Studio; `bridge` defaults to the MCP Apps bridge of an embedding host. */
export function bootstrapStudio(
  createHost: (bridge: HostBridge) => StudioHost,
  bridge?: HostBridge,
  options: StudioMountOptions = {},
): void {
  const resolved =
    bridge ??
    createExtAppsBridge({
      name: "kannel-rehearsal-studio",
      version: "0.1.0",
      displayModes: ["inline", "fullscreen"],
    });
  const host = createHost(resolved);
  mountStudio(resolved, host, options);
}
