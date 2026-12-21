// Stand-in for render-mcp's app-only get_score_xml (APP-1, APP-9): the score a render call drew,
// by the score_id in that call's result. Each id names a fixture; the cut one was written by the
// real render-mcp (engine.prepared_score with measures [5, 8]), so the stand-in cuts nothing
// itself. Runs in the browser: fixtures come from the mock host's /fixtures/.

import type { CallToolResult } from "@modelcontextprotocol/client";
import { NoSuchTool, toolError, type ToolBackend } from "./tool-backends.ts";

export const SCORE_XML_TOOL = "get_score_xml";

/** score_id -> fixture file name. */
export const MOCK_SCORES: Readonly<Record<string, string>> = {
  "mock-score-satb-4bars": "satb-4bars.musicxml",
  "mock-score-satb-long": "satb-long.musicxml",
  "mock-score-satb-long-bars-5-8": "satb-long-bars-5-8.musicxml",
};

export type FixtureReader = (name: string) => Promise<string>;

const fromHost: FixtureReader = async (name) => (await fetch(`/fixtures/${name}`)).text();

export function scoreXmlTools(read: FixtureReader = fromHost): ToolBackend {
  return {
    async callTool(call): Promise<CallToolResult> {
      if (call.name !== SCORE_XML_TOOL) throw new NoSuchTool(call.name);
      const scoreId = call.arguments?.score_id;
      const name = typeof scoreId === "string" ? MOCK_SCORES[scoreId] : undefined;
      if (!name) return toolError("Unknown or expired score_id", "INVALID_PARAMETER", "Render the score again to get a new score_id.");
      const musicxml = await read(name);
      return { content: [{ type: "text", text: "Score fetched for the Score Viewer." }], structuredContent: { score_id: scoreId, musicxml } };
    },
  };
}
