// The server results the pages read, as the servers' own tests record them (UIP-2). Python writes
// test/fixtures/contracts/<server>/<tool>.json from the real tool (see check_ui_contract in
// sheet-music-mcp-core); this file reads them. Neither side imports the other.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import type { ToolResult } from "@sheet-music-mcp/ui-kit/host/HostBridge";
import { readSession, readPosition, readSummary, readScoreXml, readSessionState } from "../apps/practice-coach/messages.ts";
import { readDiff } from "../apps/diff-viewer/model.ts";
import { readConversion, readStoredAbc } from "../apps/abc-workbench/messages.ts";
import { SERVER_IDS, SERVER_INVENTORY, type ServerId, type ToolContract } from "@sheet-music-mcp/ui-kit/studio/serverInventory";

const root = fileURLToPath(new URL("./fixtures/contracts", import.meta.url));

interface Fixture {
  server: ServerId;
  tool: ToolContract;
  /** The file's name without .json: the tool, or the tool plus a variant ("compare_scores_full"). */
  name: string;
  result: ToolResult;
}

function loadFixtures(): Fixture[] {
  const found: Fixture[] = [];
  for (const server of SERVER_IDS) {
    const dir = join(root, server);
    if (!existsSync(dir)) continue;
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".json")).sort()) {
      const name = file.slice(0, -".json".length);
      const tool = [...SERVER_INVENTORY[server].tools].sort((a, b) => b.name.length - a.name.length).find((t) => name === t.name || name.startsWith(`${t.name}_`));
      if (!tool) throw new Error(`${server}/${file} names no tool of the inventory`);
      found.push({ server, tool, name, result: JSON.parse(readFileSync(join(dir, file), "utf8")) as ToolResult });
    }
  }
  return found;
}

const fixtures = loadFixtures();
const fixtureOf = (server: ServerId, name: string): ToolResult => {
  const found = fixtures.find((f) => f.server === server && f.name === name);
  if (!found) throw new Error(`no fixture ${server}/${name}`);
  return found.result;
};

// Linked tools with no fixture yet, each with the reason. The list may only shrink.
const NOT_RECORDED: Record<string, string> = {
  "omr-mcp/recognize_sheet": "needs an OMR engine",
  "omr-mcp/recognize_sheets": "needs an OMR engine",
  "omr-mcp/get_recognized_score": "needs a recognition job from an OMR engine",
  "omr-mcp/get_source_preview": "needs a recognition job from an OMR engine",
  "render-mcp/get_pdf": "artifact read; id and bytes vary per run",
  "render-mcp/read_pdf_chunk": "artifact read; id and bytes vary per run",
  "synth-mcp/synthesize": "needs a synthesizer",
  "synth-mcp/read_audio_chunk": "needs a synthesizer",
  "synth-mcp/get_score_xml": "needs a synthesis result",
  "pitch-mcp/push_audio_chunk": "needs an open pushed session with audio",
  "comparer-mcp/export_diff_scores": "writes timestamped files; its paths vary per run",
};

describe("the fixtures against the server inventory", () => {
  it("has a fixture, or a stated reason, for every tool a page is linked to (health_check has its own reports)", () => {
    const linked = SERVER_IDS.flatMap((server) =>
      SERVER_INVENTORY[server].tools.filter((t) => t.ui && t.name !== "health_check").map((t) => `${server}/${t.name}`),
    );
    const recorded = new Set(fixtures.map((f) => `${f.server}/${f.tool.name}`));
    const missing = linked.filter((id) => !recorded.has(id) && !(id in NOT_RECORDED));
    expect(missing).toEqual([]);
    expect(Object.keys(NOT_RECORDED).filter((id) => recorded.has(id)), "recorded now: remove from NOT_RECORDED").toEqual([]);
    expect(Object.keys(NOT_RECORDED).filter((id) => !linked.includes(id)), "not a linked tool").toEqual([]);
  });

  // Result fields the servers added that serverInventory.ts does not list yet: comparer-mcp 0.4.0
  // (new operations and fields) and pitch-mcp's `octave_shift`. The Studio and MCP Apps work
  // updates the inventory. Until then these fixtures must differ from it; once the inventory is
  // updated the entry fails and is removed.
  const LAGGING_INVENTORY = new Set([
    ...["compare_musicxml", "compare_musicxml_files", "compare_scores_changes", "compare_scores_full", "compare_scores_summary"].map((n) => `comparer-mcp/${n}`),
    ...["analyze_recording", "get_current_position"].map((n) => `pitch-mcp/${n}`),
  ]);

  function drift(fixture: Fixture): { unlisted: string[]; lacking: string[] } {
    const keys = Object.keys(fixture.result.structuredContent ?? {}).sort();
    const optional = new Set(fixture.tool.optionalResults ?? []);
    const allowed = new Set([...fixture.tool.results, ...optional]);
    return {
      unlisted: keys.filter((k) => !allowed.has(k)),
      lacking: fixture.tool.results.filter((k) => !optional.has(k) && !keys.includes(k)),
    };
  }

  it.each(fixtures.map((f) => [`${f.server}/${f.name}`, f] as const))("%s: structuredContent has the keys the inventory lists", (id, fixture) => {
    const { unlisted, lacking } = drift(fixture);
    if (LAGGING_INVENTORY.has(id)) {
      expect(unlisted.length + lacking.length, "the inventory now matches: remove it from LAGGING_INVENTORY").toBeGreaterThan(0);
      return;
    }
    expect(unlisted, "keys the inventory does not list").toEqual([]);
    expect(lacking, "listed keys the result lacks").toEqual([]);
  });
});

// What each page does with the real result of the tools it is linked to. A known gap is written as
// a failing expectation (it.fails) naming the plan item; fixing the page makes it fail loudly so
// the marker is removed.
describe("the Practice Coach reads the real results", () => {
  it.each(["load_score", "start_practice"])("%s opens a session with its part and bars", (tool) => {
    const read = readSession({}, fixtureOf("pitch-mcp", tool));
    expect(read).toMatchObject({ kind: "session", session: { partName: "Soprano", measureCount: 6 } });
  });

  it("get_current_position gives a position", () => {
    expect(readPosition(fixtureOf("pitch-mcp", "get_current_position"))).toMatchObject({ kind: "position" });
  });

  it("stop_monitoring gives a summary", () => {
    expect(readSummary(fixtureOf("pitch-mcp", "stop_monitoring"))).toMatchObject({ kind: "summary" });
  });

  it("get_score_for_session gives the score", () => {
    expect(readScoreXml(fixtureOf("pitch-mcp", "get_score_for_session"))).toContain("<score-partwise");
  });

  it("list_sessions tells the state of the session", () => {
    // list_sessions has no structured result; the page reads the JSON text, where ids are <id-n>.
    const listing = fixtureOf("pitch-mcp", "list_sessions");
    expect(readSessionState(listing, "<id-1>")).toBe("loaded");
    expect(readSessionState(listing, "<id-2>")).toBe("monitoring");
  });

  // APP-5: analyze_recording is linked to the coach but returns no session and no summary object.
  it.fails("analyze_recording opens the coach on something (APP-5)", () => {
    const result = fixtureOf("pitch-mcp", "analyze_recording");
    expect(readSession({}, result).kind).toBe("session");
  });
});

describe("the Diff Viewer reads the real results", () => {
  it.each(["compare_scores_changes", "compare_scores_full"])("%s is a diff with its changes and id", (name) => {
    const read = readDiff(fixtureOf("comparer-mcp", name).structuredContent);
    expect(read.ok).toBe(true);
    if (read.ok) {
      expect(read.diff.changes?.length).toBeGreaterThan(0);
      expect(read.diff.diffId).toBeTruthy();
    }
  });

  it("compare_scores at summary level is a diff without a change list", () => {
    const read = readDiff(fixtureOf("comparer-mcp", "compare_scores_summary").structuredContent);
    expect(read.ok).toBe(true);
  });

  // APP-5: the deprecated tools return no `changes` and no `diff_id`, so the viewer has nothing to list or show.
  it.fails.each(["compare_musicxml", "compare_musicxml_files"])("%s gives the viewer changes and a diff id (APP-5)", (name) => {
    const read = readDiff(fixtureOf("comparer-mcp", name).structuredContent);
    expect(read.ok && read.diff.changes && read.diff.diffId).toBeTruthy();
  });

  it("get_diff_scores gives both annotated scores and the legend", () => {
    const data = fixtureOf("comparer-mcp", "get_diff_scores").structuredContent!;
    expect(typeof data.reference_musicxml).toBe("string");
    expect(typeof data.target_musicxml).toBe("string");
    expect(Object.keys(data.legend as object).length).toBeGreaterThan(0);
  });
});

describe("the ABC Workbench reads the real results", () => {
  it.each(["musicxml_to_abc", "get_abc"])("%s gives the stored ABC", (tool) => {
    expect(readStoredAbc(fixtureOf("musicxml-abc-mcp", tool))).toMatchObject({ abcId: expect.any(String), abc: expect.stringContaining("K:") });
  });

  it("abc_to_musicxml gives an inline conversion", () => {
    expect(readConversion(fixtureOf("musicxml-abc-mcp", "abc_to_musicxml")).kind).toBe("inline");
  });
});
