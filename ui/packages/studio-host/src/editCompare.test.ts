// Phase 5: Edit (musicxml-abc-mcp) and Compare (comparer-mcp) through the local host. A score a
// server answers inline becomes a score reference (an edit continues its parent's lineage); a
// server's own ids (abc_id, diff_id) never reach the page; the host always asks for inline scores,
// so no server writes a file for the page.

import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { ServerId } from "@sheet-music-mcp/ui-kit/studio/serverInventory";
import type { StudioReference } from "@sheet-music-mcp/ui-kit/studio/references";
import type { ServerConnection, ToolCallResult } from "./connection.ts";
import { LocalStudioHost } from "./host.ts";
import { ServerPool } from "./pool.ts";
import { ReferenceStore } from "./referenceStore.ts";

const SCORE = '<?xml version="1.0"?><score-partwise version="4.0"><part-list/></score-partwise>';
const EDITED = '<?xml version="1.0"?><score-partwise version="4.0"><part-list/><!-- edited --></score-partwise>';
const ANNOTATED_REFERENCE = '<score-partwise version="4.0"><part-list/><!-- reference --></score-partwise>';
const ANNOTATED_TARGET = '<score-partwise version="4.0"><part-list/><!-- target --></score-partwise>';

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

type Answer = (args: Record<string, unknown>) => ToolCallResult | Promise<ToolCallResult>;

function scripted(answers: Record<string, Answer>) {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const connection: ServerConnection = {
    pid: undefined,
    closed: new Promise(() => {}),
    listTools: async () => ["health_check", ...Object.keys(answers)],
    callTool: async (name, args) => {
      calls.push({ name, args });
      const answer = answers[name];
      if (answer === undefined) throw new Error(`no answer for ${name}`);
      return answer(args);
    },
    close: async () => {},
  };
  return { connection, calls };
}

function hostFor(server: ServerId, answers: Record<string, Answer>) {
  const folder = mkdtempSync(join(tmpdir(), "studio-host-phase5-"));
  folders.push(folder);
  const store = ReferenceStore.create(folder);
  const { connection, calls } = scripted(answers);
  const pool = new ServerPool({
    resolve: (id) => (id === server ? { command: "fake", args: [], env: {} } : undefined),
    connect: async () => connection,
  });
  return { host: new LocalStudioHost({ pool, store }), calls, store };
}

async function upload(host: LocalStudioHost, name: string, text = SCORE): Promise<StudioReference> {
  const outcome = await host.importUpload({ kind: "score", name, bytes: Buffer.from(text) });
  if (!outcome.ok) throw new Error(outcome.error.error);
  return outcome.references[0]!;
}

function inline(body: Record<string, unknown>): ToolCallResult {
  return { content: [{ type: "text", text: JSON.stringify(body, null, 2) }] };
}

const ABC = "X:1\nT:Ave\nM:4/4\nL:1/4\nK:C\nC D E F|]\n";

function abcTools(edited = EDITED): Record<string, Answer> {
  return {
    musicxml_to_abc: () => ({
      structuredContent: { abc: ABC, abc_id: "server-abc-9", applies_to_score: true, parts_included: ["P1"], warnings: [] },
    }),
    validate_abc: () => ({ structuredContent: { valid: true, errors: [], warnings: [] } }),
    // As musicxml-abc-mcp answers: the change summary as structured content, and the delivered
    // score (inline text, or a path) only in the text block.
    apply_abc_edit: (args) => {
      const summary = { part: "P1", measures: [1, 2], measures_replaced: 2, warnings: [], musicxml_bytes: edited.length };
      return args.return === "inline"
        ? { ...inline({ musicxml: edited, ...summary }), structuredContent: { ...summary, delivery: "inline" } }
        : { ...inline({ musicxml_path: "/srv/out/scores/abc-edit.musicxml", score_summary: {}, part: "P1" }), structuredContent: { ...summary, delivery: "path" } };
    },
  };
}

describe("Edit (phase 5)", () => {
  it("exports ABC from a score reference and never hands the page the server's abc_id", async () => {
    const { host, calls } = hostFor("musicxml-abc-mcp", abcTools());
    const score = await upload(host, "Ave.musicxml");
    const outcome = await host.invoke({ server: "musicxml-abc-mcp", tool: "musicxml_to_abc", args: { part: "P1", measures: [1, 2] }, refs: { musicxml: score } });
    expect(outcome).toMatchObject({ ok: true, data: { abc: ABC, parts_included: ["P1"] } });
    if (!outcome.ok) return;
    expect(outcome.data).not.toHaveProperty("abc_id");
    expect(calls[0]).toEqual({ name: "musicxml_to_abc", args: { part: "P1", measures: [1, 2], musicxml: SCORE } });
  });

  it("refuses an abc_id input, which would name another export on the server", async () => {
    const { host, calls } = hostFor("musicxml-abc-mcp", abcTools());
    const score = await upload(host, "Ave.musicxml");
    const outcome = await host.invoke({
      server: "musicxml-abc-mcp",
      tool: "apply_abc_edit",
      args: { abc: ABC, abc_id: "server-abc-9", part: "P1", measures: [1, 2], return: "inline" },
      refs: { musicxml: score },
      parent: score,
    });
    expect(outcome).toMatchObject({ ok: false, error: { code: "INVALID_PARAMETER" } });
    expect(calls).toEqual([]);
  });

  it("validates ABC text without calling it a path", async () => {
    const { host } = hostFor("musicxml-abc-mcp", abcTools());
    expect(await host.invoke({ server: "musicxml-abc-mcp", tool: "validate_abc", args: { abc: ABC } })).toMatchObject({ ok: true, data: { valid: true } });
  });

  it("turns an accepted edit into the next version of the parent's lineage, kept in the store, with no score text in the data", async () => {
    const { host, calls, store } = hostFor("musicxml-abc-mcp", abcTools());
    const score = await upload(host, "Ave.musicxml");
    const outcome = await host.invoke({
      server: "musicxml-abc-mcp",
      tool: "apply_abc_edit",
      args: { part: "P1", measures: [1, 2], abc: ABC, return: "inline" },
      refs: { musicxml: score },
      parent: score,
    });
    expect(outcome).toMatchObject({ ok: true, data: { part: "P1", measures_replaced: 2 } });
    if (!outcome.ok) return;
    expect(outcome.data).not.toHaveProperty("musicxml");
    expect(outcome.references).toHaveLength(1);
    const edited = outcome.references[0]!;
    expect(edited).toMatchObject({ kind: "score", lineage: score.lineage, version: 2, label: "Ave", provenance: { origin: "musicxml-abc-mcp", tool: "apply_abc_edit", parent: score.id } });
    expect(await host.read(edited)).toMatchObject({ ok: true, content: { encoding: "text", text: EDITED } });
    expect(store.isStale(score)).toBe(true);
    expect(calls[0]?.args.return).toBe("inline");
    expect(readdirSync(store.folder)).toHaveLength(2);
  });

  it("asks for the score inline even when the page names no return mode, and refuses any other mode", async () => {
    const { host, calls } = hostFor("musicxml-abc-mcp", abcTools());
    const score = await upload(host, "Ave.musicxml");
    const call = (args: Record<string, unknown>) =>
      host.invoke({ server: "musicxml-abc-mcp", tool: "apply_abc_edit", args: { part: "P1", measures: [1, 2], abc: ABC, ...args }, refs: { musicxml: score }, parent: score });
    for (const mode of ["path", "auto", 1]) {
      expect(await call({ return: mode }), String(mode)).toMatchObject({ ok: false, error: { code: "INVALID_PARAMETER" } });
    }
    expect(calls).toEqual([]);
    expect(await call({})).toMatchObject({ ok: true, references: [{ version: 2 }] });
    expect(calls[0]?.args.return).toBe("inline");
  });

  it("refuses a stale parent before the server is called, and an edit whose parent went stale while it ran", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const answers = abcTools();
    const { host, calls } = hostFor("musicxml-abc-mcp", {
      ...answers,
      apply_abc_edit: async (args) => {
        await gate;
        return answers.apply_abc_edit!(args);
      },
    });
    const score = await upload(host, "Ave.musicxml");
    const call = () =>
      host.invoke({ server: "musicxml-abc-mcp", tool: "apply_abc_edit", args: { part: "P1", measures: [1, 2], abc: ABC, return: "inline" }, refs: { musicxml: score }, parent: score });
    const first = call();
    const second = call();
    await new Promise((resolve) => setTimeout(resolve, 10));
    release();
    expect(await first).toMatchObject({ ok: true, references: [{ version: 2 }] });
    expect(await second).toMatchObject({ ok: false, error: { code: "STALE_REFERENCE" } });
    expect(await call()).toMatchObject({ ok: false, error: { code: "STALE_REFERENCE" } });
    expect(calls).toHaveLength(2);
  });

  it("refuses a result that names a file instead of carrying the score, and one whose score is not MusicXML", async () => {
    const { host: pathHost, store: pathStore } = hostFor("musicxml-abc-mcp", {
      apply_abc_edit: () => inline({ musicxml_path: "/srv/out/scores/abc-edit.musicxml", score_summary: {} }),
    });
    const score = await upload(pathHost, "Ave.musicxml");
    const call = { server: "musicxml-abc-mcp" as const, tool: "apply_abc_edit", args: { part: "P1", measures: [1, 2], abc: ABC }, refs: { musicxml: score }, parent: score };
    const outcome = await pathHost.invoke(call);
    expect(outcome).toMatchObject({ ok: false, error: { code: "PROCESSING_FAILED" } });
    expect(JSON.stringify(outcome)).not.toContain("/srv/");
    expect(readdirSync(pathStore.folder)).toHaveLength(1);

    const { host: htmlHost } = hostFor("musicxml-abc-mcp", { apply_abc_edit: () => inline({ musicxml: "<html><body>x</body></html>" }) });
    const other = await upload(htmlHost, "Ave.musicxml");
    expect(await htmlHost.invoke({ ...call, refs: { musicxml: other }, parent: other })).toMatchObject({ ok: false, error: { code: "PROCESSING_FAILED" } });
  });
});

function comparerTools(): Record<string, Answer> {
  return {
    compare_scores: (args) => ({
      structuredContent: {
        detail: args.detail,
        diff_id: "server-diff-4",
        similarity_score: 0.9,
        summary: "1 change",
        changes: [{ part_name: "Soprano", measure_number: 1, operation: "pitch" }],
        count: 1,
        total_changes: 1,
        truncated: false,
      },
    }),
    get_diff_scores: (args) =>
      args.diff_id === "server-diff-4"
        ? { structuredContent: { diff_id: args.diff_id, legend: { pitch: "#c00" }, reference_musicxml: ANNOTATED_REFERENCE, target_musicxml: ANNOTATED_TARGET } }
        : { isError: true, structuredContent: { error: "Unknown diff_id", error_code: "INVALID_PARAMETER" } },
  };
}

describe("Compare (phase 5)", () => {
  async function compared() {
    const setup = hostFor("comparer-mcp", comparerTools());
    const reference = await upload(setup.host, "Ave 1.musicxml");
    const target = await upload(setup.host, "Ave 2.musicxml", EDITED);
    const outcome = await setup.host.invoke({
      server: "comparer-mcp",
      tool: "compare_scores",
      args: { detail: "full" },
      refs: { reference_xml: reference, target_xml: target },
      parent: target,
    });
    return { ...setup, reference, target, outcome };
  }

  it("sends both scores' text, and hands the page a comparison reference in place of the server's diff_id", async () => {
    const { outcome, calls } = await compared();
    expect(calls[0]).toEqual({ name: "compare_scores", args: { detail: "full", reference_xml: SCORE, target_xml: EDITED } });
    expect(outcome).toMatchObject({ ok: true, data: { similarity_score: 0.9, count: 1 }, references: [{ kind: "comparison", mediaType: "application/json" }] });
    if (!outcome.ok) return;
    const comparison = outcome.references[0]!;
    expect(outcome.data.diff_id).toBe(comparison.id);
    expect(JSON.stringify(outcome)).not.toContain("server-diff-4");
  });

  it("answers get_diff_scores for the comparison reference only, with both annotated scores as text and as score references", async () => {
    const { host, outcome, calls } = await compared();
    if (!outcome.ok) throw new Error("compare failed");
    const diffId = outcome.data.diff_id as string;
    const scores = await host.invoke({ server: "comparer-mcp", tool: "get_diff_scores", args: { diff_id: diffId } });
    expect(calls[1]).toEqual({ name: "get_diff_scores", args: { diff_id: "server-diff-4" } });
    expect(scores).toMatchObject({ ok: true, data: { diff_id: diffId, reference_musicxml: ANNOTATED_REFERENCE, target_musicxml: ANNOTATED_TARGET, legend: { pitch: "#c00" } } });
    if (!scores.ok) return;
    expect(scores.references.map((reference) => reference.kind)).toEqual(["score", "score"]);
    expect(await host.read(scores.references[0]!)).toMatchObject({ ok: true, content: { text: ANNOTATED_REFERENCE } });
    expect(await host.read(scores.references[1]!)).toMatchObject({ ok: true, content: { text: ANNOTATED_TARGET } });

    // Asking again returns the same references instead of storing the scores twice.
    const again = await host.invoke({ server: "comparer-mcp", tool: "get_diff_scores", args: { diff_id: diffId } });
    expect(again.ok && again.references.map((reference) => reference.id)).toEqual(scores.references.map((reference) => reference.id));

    for (const diff_id of ["server-diff-4", "ref-forged"]) {
      expect(await host.invoke({ server: "comparer-mcp", tool: "get_diff_scores", args: { diff_id } }), diff_id).toMatchObject({ ok: false, error: { code: "RESOURCE_NOT_FOUND" } });
    }
  });

  it("refuses path inputs, a reference that is not a score, and export_diff_scores, which writes files", async () => {
    const { host, reference, target, outcome, calls } = await compared();
    const before = calls.length;
    expect(await host.invoke({ server: "comparer-mcp", tool: "compare_scores", args: { reference_path: "/tmp/a.musicxml" }, refs: { target_xml: target } })).toMatchObject({ ok: false, error: { code: "PATH_REJECTED" } });
    expect(await host.invoke({ server: "comparer-mcp", tool: "compare_scores", refs: { reference_path: reference, target_xml: target } })).toMatchObject({ ok: false, error: { code: "PATH_REJECTED" } });
    if (outcome.ok) {
      expect(await host.invoke({ server: "comparer-mcp", tool: "compare_scores", refs: { reference_xml: outcome.references[0]!, target_xml: target } })).toMatchObject({ ok: false, error: { code: "INVALID_PARAMETER" } });
      expect(await host.invoke({ server: "comparer-mcp", tool: "export_diff_scores", args: { diff_id: outcome.data.diff_id } })).toMatchObject({ ok: false, error: { code: "TOOL_UNAVAILABLE" } });
    }
    expect(calls.length).toBe(before);
  });

  it("passes on a comparison without a diff_id as data only, as comparer-mcp answers from a checkout without its Diff Viewer page", async () => {
    const tools = comparerTools();
    const full = tools.compare_scores!;
    const { host } = hostFor("comparer-mcp", {
      ...tools,
      compare_scores: async (args) => {
        const answered = await full(args);
        const { diff_id: _dropped, ...rest } = answered.structuredContent as Record<string, unknown>;
        return { structuredContent: rest };
      },
    });
    const reference = await upload(host, "Ave 1.musicxml");
    const target = await upload(host, "Ave 2.musicxml", EDITED);
    const outcome = await host.invoke({ server: "comparer-mcp", tool: "compare_scores", args: { detail: "full" }, refs: { reference_xml: reference, target_xml: target }, parent: target });
    expect(outcome).toMatchObject({ ok: true, data: { similarity_score: 0.9, count: 1 }, references: [] });
    expect(outcome.ok && outcome.data).not.toHaveProperty("diff_id");
  });

  it("refuses a target whose lineage moved on, before the server is called", async () => {
    const { host, reference, target, store, calls } = await compared();
    const before = calls.length;
    store.add({ kind: "score", mediaType: target.mediaType, bytes: Buffer.from(SCORE), continues: target, provenance: { origin: "musicxml-abc-mcp", parent: target.id } });
    expect(await host.invoke({ server: "comparer-mcp", tool: "compare_scores", args: { detail: "full" }, refs: { reference_xml: reference, target_xml: target }, parent: target })).toMatchObject({ ok: false, error: { code: "STALE_REFERENCE" } });
    expect(calls.length).toBe(before);
  });
});
