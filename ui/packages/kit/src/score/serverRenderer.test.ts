import { describe, expect, it } from "vitest";
import { SERVER_INVENTORY, SERVER_IDS } from "../studio/serverInventory.ts";
import { FakeBridge } from "../host/FakeBridge.ts";
import { PAGE_SVG_TOOL, ServerScoreRenderer } from "./ServerScoreRenderer.ts";
import { RendererUnavailable } from "./ScoreRenderer.ts";
import { SERVERS_WITH_PAGE_RENDERER, serverRendererFactory } from "./serverRenderer.ts";

describe("serverRendererFactory", () => {
  it("gives a page on render-mcp the server renderer", async () => {
    const renderer = await serverRendererFactory(new FakeBridge({}), "render-mcp")();
    expect(renderer).toBeInstanceOf(ServerScoreRenderer);
  });

  it("gives a page on a server without render_page_svg no server renderer, so openScore moves on", async () => {
    await expect(serverRendererFactory(new FakeBridge({}), "pitch-mcp")()).rejects.toBeInstanceOf(RendererUnavailable);
  });

  it("names exactly the servers that list render_page_svg", () => {
    const listing = SERVER_IDS.filter((id) => SERVER_INVENTORY[id].tools.some((tool) => tool.name === PAGE_SVG_TOOL));
    expect([...SERVERS_WITH_PAGE_RENDERER].sort()).toEqual([...listing].sort());
  });
});
