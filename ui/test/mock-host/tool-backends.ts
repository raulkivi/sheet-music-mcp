// Who answers the view's tools/call (the `server` query parameter). One interface, three
// implementations: placeholder pages (fast, no Python), none, and the real render-mcp through the
// Node relay that the Playwright fixture exposes as window.mcpHostRelay.

import type { CallToolResult } from "@modelcontextprotocol/client";
import { HEALTH_REPORTS, HEALTH_TOOL } from "./scenarios.ts";
import { createPdfMock, PDF_TOOLS } from "./pdf-mock.ts";
import { createSynthMock, SYNTH_TOOLS } from "./synth-mock.ts";
import { SCORE_XML_TOOL, scoreXmlTools } from "./score-xml-mock.ts";

export interface ToolCall {
  name: string;
  arguments?: Record<string, unknown>;
}

export interface ToolBackend {
  callTool(call: ToolCall): Promise<CallToolResult>;
}

export type Relay = (method: string, params: unknown) => Promise<unknown>;

/** A JSON-RPC error the bridge sends back as such (code -32602, as the old mock did). */
export class NoSuchTool extends Error {
  readonly code = -32602;
  constructor(name: string) {
    super(`mock host has no fixture for tool ${name}`);
  }
}

// Stand-in for render-mcp's render_page_svg: a five-page score of labelled placeholder pages,
// answered in the server's contract (structuredContent {svg, page, page_count}, error envelope).
const PLACEHOLDER_PAGES = 5;

export function toolError(error: string, code: string, hint?: string): CallToolResult {
  const envelope = hint ? { error, error_code: code, hint } : { error, error_code: code };
  return { isError: true, content: [{ type: "text", text: JSON.stringify(envelope) }] };
}

function placeholderPage(args: Record<string, unknown>): CallToolResult {
  if (typeof args.musicxml !== "string" || !args.musicxml.includes("<score-partwise")) {
    return toolError("Not a MusicXML score", "INVALID_INPUT");
  }
  const textFont = args.text_font ?? "embedded";
  if (textFont !== "embedded" && textFont !== "system") {
    return toolError(`text_font must be "embedded" or "system", got ${JSON.stringify(textFont)}.`, "INVALID_PARAMETER");
  }
  const page = Number(args.page);
  if (page > PLACEHOLDER_PAGES) {
    return toolError(`Page ${page} is out of range.`, "INVALID_PARAMETER", `This score has pages 1–${PLACEHOLDER_PAGES} at this width and zoom.`);
  }
  const w = Number(args.width_px);
  const h = Math.round(w * 1.414);
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}px" height="${h}px" viewBox="0 0 ${w} ${h}" ` +
    `data-server-page="${page}" data-zoom="${args.zoom}" data-text-font="${textFont}"><text x="24" y="48" font-size="24">` +
    `Server page ${page}</text></svg>`;
  return {
    content: [{ type: "text", text: `Page ${page} of ${PLACEHOLDER_PAGES} rendered as SVG.` }],
    structuredContent: { svg, page, page_count: PLACEHOLDER_PAGES },
  };
}

// synth-mcp's tools too (Practice Player); the audio store lives as long as the host page.
const synth = createSynthMock();
const pdf = createPdfMock();
const scores = scoreXmlTools();

export const placeholderTools: ToolBackend = {
  async callTool(call) {
    if (call.name === "render_page_svg") return placeholderPage(call.arguments ?? {});
    // Check again: the problems are fixed by the time the user asks again.
    if (call.name === HEALTH_TOOL) {
      return { content: [{ type: "text", text: "Health report" }], structuredContent: { ...HEALTH_REPORTS.ready, checks: [...HEALTH_REPORTS.ready.checks] } };
    }
    if (PDF_TOOLS.has(call.name)) return pdf.callTool(call);
    // render-mcp and synth-mcp both have get_score_xml: render's takes a score_id, synth's an audio_id.
    if (call.name === SCORE_XML_TOOL && call.arguments?.score_id !== undefined) return scores.callTool(call);
    if (SYNTH_TOOLS.has(call.name)) return synth.callTool(call);
    throw new NoSuchTool(call.name);
  },
};

export const noTools: ToolBackend = {
  async callTool(call) {
    throw new NoSuchTool(call.name);
  },
};

/** Asks each backend in turn; the first that has the tool answers. */
export function composeTools(...backends: ToolBackend[]): ToolBackend {
  return {
    async callTool(call) {
      for (const backend of backends) {
        try {
          return await backend.callTool(call);
        } catch (error) {
          if (!(error instanceof NoSuchTool)) throw error;
        }
      }
      throw new NoSuchTool(call.name);
    },
  };
}

export function relayedTools(relay: Relay): ToolBackend {
  return {
    async callTool(call) {
      return (await relay("tools/call", call)) as CallToolResult;
    },
  };
}
