// A page declares the server renderer as a capability of its own server: the factory refuses to
// start where that server has no render_page_svg, so openScore passes on and no failed call is
// made. serverRenderer.test.ts ties the list to the server inventory, which the contract test
// ties to the Python sources.

import type { HostBridge } from "../host/HostBridge.ts";
import { RendererUnavailable, type RendererFactory } from "./ScoreRenderer.ts";
import { PAGE_SVG_TOOL, ServerScoreRenderer } from "./ServerScoreRenderer.ts";

/** Servers whose tool list has the app-only render_page_svg. */
export const SERVERS_WITH_PAGE_RENDERER: readonly string[] = ["render-mcp"];

/** The server renderer for a page served by `server` (an id of the server inventory). */
export function serverRendererFactory(bridge: HostBridge, server: string): RendererFactory {
  return async () => {
    if (!SERVERS_WITH_PAGE_RENDERER.includes(server)) {
      throw new RendererUnavailable(`${server} has no ${PAGE_SVG_TOOL} tool.`);
    }
    return new ServerScoreRenderer(bridge);
  };
}
