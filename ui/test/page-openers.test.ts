// APP-5: a tool linked to a page (its `_meta.ui.resourceUri`, not app-only) opens that page with
// its result, so the page must be able to read that result. This ties each server's links, as
// its Python source declares them, to the opening tools each page's result reader is written for.
// A link to a tool whose result the page cannot show (analyze_recording has no session; the
// deprecated compare aliases have no change list or diff_id) fails here.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { SERVER_IDS, SERVER_INVENTORY } from "@sheet-music-mcp/ui-kit/studio/serverInventory";

const repo = fileURLToPath(new URL("../..", import.meta.url));

/** UiResource constant in the server source -> the tools whose result that page reads. */
const PAGE_OPENERS: Record<string, readonly string[]> = {
  // score-viewer/messages.ts readScoreInput, readSavedFile, readScoreId
  SCORE_VIEWER: ["render_to_pdf", "render_to_image"],
  // practice-player/track.ts: the synthesize contract
  PRACTICE_PLAYER: ["synthesize"],
  // practice-coach/messages.ts readSession: a session_id in the result or the arguments
  PRACTICE_COACH: ["load_score", "start_practice"],
  // diff-viewer/model.ts: compare_scores with summary, changes and diff_id
  DIFF_VIEWER: ["compare_scores"],
  // abc-workbench/messages.ts
  ABC_WORKBENCH: ["abc_to_musicxml", "musicxml_to_abc"],
  // recognition-review/review.ts readReview
  RECOGNITION_REVIEW: ["recognize_sheet", "recognize_sheets"],
  // setup-doctor/report.ts: the core health report
  SETUP_DOCTOR: ["health_check"],
};

/** Tool name -> the UiResource constant its `meta_for(...)` names, for links that open a page. */
function pageLinks(server: (typeof SERVER_IDS)[number]): Record<string, string> {
  const source = readFileSync(join(repo, server, "src", SERVER_INVENTORY[server].pythonPackage, "server.py"), "utf8");
  const blocks = source.split(/^\s+name="([a-z_]+)",?\s*$/m);
  const links: Record<string, string> = {};
  for (let index = 1; index < blocks.length; index += 2) {
    const link = (blocks[index + 1] ?? "").match(/meta=ui_registry\.meta_for\((\w+)(, app_only=True)?\)/);
    if (link && !link[2]) links[blocks[index] as string] = link[1] as string;
  }
  return links;
}

describe("tools linked to a page (APP-5)", () => {
  it.each(SERVER_IDS)("%s links only tools whose result the page reads", (server) => {
    const links = pageLinks(server);
    expect(Object.keys(links).length).toBeGreaterThan(0);
    for (const [tool, page] of Object.entries(links)) {
      expect(PAGE_OPENERS[page], `${server}: ${tool} opens ${page}`).toContain(tool);
    }
  });

  it.each(SERVER_IDS)("%s: the inventory links the same public tools as the server", (server) => {
    const inventoried = SERVER_INVENTORY[server].tools.filter((tool) => tool.visibility !== "app" && tool.ui).map((tool) => tool.name);
    expect(inventoried.sort()).toEqual(Object.keys(pageLinks(server)).sort());
  });
});
