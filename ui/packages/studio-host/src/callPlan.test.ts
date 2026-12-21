import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { StudioReference } from "@sheet-music-mcp/ui-kit/studio/references";
import { planCall } from "./callPlan.ts";
import { ReferenceStore } from "./referenceStore.ts";

const SCORE_TYPE = "application/vnd.recordare.musicxml+xml";
const SCORE = '<score-partwise version="4.0"><part-list/></score-partwise>';
const PAGE_ARGS = { page: 1, width_px: 800, zoom: 1 };

let folder: string;
let store: ReferenceStore;
let score: StudioReference;

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "call-plan-test-"));
  store = ReferenceStore.create(folder);
  score = store.add({ kind: "score", mediaType: SCORE_TYPE, bytes: Buffer.from(SCORE), provenance: { origin: "host" }, label: "Ave" });
});

afterEach(() => rmSync(folder, { recursive: true, force: true }));

function code(call: unknown): string | undefined {
  const plan = planCall(call, store);
  return plan.ok ? undefined : plan.error.code;
}

describe("planCall: which tool", () => {
  it("refuses an unknown server, a tool outside the allow-list and a chunk tool with TOOL_UNAVAILABLE", () => {
    expect(code({ server: "evil-mcp", tool: "health_check" })).toBe("TOOL_UNAVAILABLE");
    expect(code({ server: "render-mcp", tool: "render_to_pdf", args: { musicxml: SCORE } })).toBe("TOOL_UNAVAILABLE");
    expect(code({ server: "render-mcp", tool: "read_pdf_chunk", args: { pdf_id: "x", offset: 0, length: 1 } })).toBe("TOOL_UNAVAILABLE");
    expect(code({ server: "render-mcp", tool: "__proto__" })).toBe("TOOL_UNAVAILABLE");
    expect(code("render-mcp")).toBe("TOOL_UNAVAILABLE");
  });
});

describe("planCall: paths (security: servers never see a path from the page)", () => {
  it("refuses a path input by name, in args or refs, with PATH_REJECTED", () => {
    expect(code({ server: "render-mcp", tool: "render_page_svg", args: { ...PAGE_ARGS, musicxml_path: "score.musicxml" } })).toBe("PATH_REJECTED");
    expect(code({ server: "render-mcp", tool: "render_page_svg", args: PAGE_ARGS, refs: { musicxml_path: score } })).toBe("PATH_REJECTED");
    expect(code({ server: "render-mcp", tool: "get_pdf", args: { output_path: "x.pdf" }, refs: { musicxml: score } })).toBe("PATH_REJECTED");
  });

  it("refuses any argument value that names a local file", () => {
    for (const value of ["/home/singer/a.musicxml", "~/a.musicxml", "C:\\scores\\a.musicxml", "file:///tmp/a.musicxml", "\\\\server\\share\\a"]) {
      expect(code({ server: "render-mcp", tool: "render_page_svg", args: { ...PAGE_ARGS, musicxml: value } }), value).toBe("PATH_REJECTED");
    }
  });
});

describe("planCall: inputs", () => {
  it("refuses an input the tool does not have, one given twice and a missing required one", () => {
    expect(code({ server: "render-mcp", tool: "render_page_svg", args: { ...PAGE_ARGS, musicxml: SCORE, shell: "x" } })).toBe("INVALID_PARAMETER");
    expect(code({ server: "render-mcp", tool: "render_page_svg", args: { ...PAGE_ARGS, musicxml: SCORE }, refs: { musicxml: score } })).toBe("INVALID_PARAMETER");
    expect(code({ server: "render-mcp", tool: "render_page_svg", args: { page: 1, width_px: 800 }, refs: { musicxml: score } })).toBe("INVALID_PARAMETER");
    expect(code({ server: "render-mcp", tool: "render_page_svg", args: JSON.parse('{"__proto__": 1, "page": 1}') })).toBe("INVALID_PARAMETER");
  });

  it("refuses arguments that are not a plain object or larger than 64 KiB", () => {
    expect(code({ server: "render-mcp", tool: "health_check", args: [1] })).toBe("INVALID_INPUT");
    expect(code({ server: "render-mcp", tool: "health_check", refs: "x" })).toBe("INVALID_INPUT");
    const big = planCall({ server: "render-mcp", tool: "render_page_svg", args: { ...PAGE_ARGS, musicxml: "x".repeat(70_000) } }, store);
    expect(big).toMatchObject({ ok: false, error: { code: "FILE_TOO_LARGE", error: expect.stringMatching(/64 KiB/) } });
  });
});

describe("planCall: references and parents", () => {
  it("puts a score reference's text where the tool takes the score, past the argument bound", () => {
    const large = store.add({ kind: "score", mediaType: SCORE_TYPE, bytes: Buffer.from(`<score-partwise>${"x".repeat(100_000)}</score-partwise>`), provenance: { origin: "host" } });
    const plan = planCall({ server: "render-mcp", tool: "render_page_svg", args: PAGE_ARGS, refs: { musicxml: large } }, store);
    expect(plan.ok).toBe(true);
    if (!plan.ok) return;
    expect(plan.server).toBe("render-mcp");
    expect(plan.tool.name).toBe("render_page_svg");
    expect(plan.args).toEqual({ ...PAGE_ARGS, musicxml: store.content(large).toString("utf8") });
    expect(plan.source).toEqual(large);
  });

  it("refuses a reference this host did not issue, or one that is not a score, for the score input", () => {
    expect(code({ server: "render-mcp", tool: "get_pdf", refs: { musicxml: { ...score, version: 2 } } })).toBe("RESOURCE_NOT_FOUND");
    expect(code({ server: "render-mcp", tool: "get_pdf", refs: { musicxml: { ...score, id: "ref-forged" } } })).toBe("RESOURCE_NOT_FOUND");
    const pdf = store.add({ kind: "pdf", mediaType: "application/pdf", bytes: Buffer.from("%PDF-"), provenance: { origin: "render-mcp" } });
    expect(code({ server: "render-mcp", tool: "get_pdf", refs: { musicxml: pdf } })).toBe("INVALID_PARAMETER");
    expect(code({ server: "render-mcp", tool: "render_page_svg", args: { page: 1, width_px: 800 }, refs: { musicxml: score, zoom: score } })).toBe("INVALID_PARAMETER");
  });

  it("refuses a parent it did not issue, and an outdated parent with STALE_REFERENCE", () => {
    expect(code({ server: "render-mcp", tool: "get_pdf", parent: { ...score, id: "ref-forged" }, refs: { musicxml: score } })).toBe("RESOURCE_NOT_FOUND");
    expect(planCall({ server: "render-mcp", tool: "get_pdf", parent: score, refs: { musicxml: score } }, store)).toMatchObject({ ok: true, parent: score });
    store.add({ kind: "score", mediaType: SCORE_TYPE, bytes: Buffer.from(SCORE), continues: score, provenance: { origin: "musicxml-abc-mcp", parent: score.id } });
    const stale = planCall({ server: "render-mcp", tool: "get_pdf", parent: score, refs: { musicxml: score } }, store);
    expect(stale).toMatchObject({ ok: false, error: { code: "STALE_REFERENCE", recoverable: true } });
  });
});

describe("planCall: server artifacts (phase 4)", () => {
  it("takes an artifact input only as a reference this host issued for that server's artifact, and sends the server's own id", () => {
    const audio = store.add({
      kind: "audio",
      mediaType: "audio/wav",
      bytes: Buffer.from("RIFF"),
      provenance: { origin: "synth-mcp", tool: "synthesize" },
      artifact: { server: "synth-mcp", id: "server-audio-1" },
    });
    const plan = planCall({ server: "synth-mcp", tool: "get_score_xml", args: { audio_id: audio.id } }, store);
    expect(plan).toMatchObject({ ok: true, args: { audio_id: "server-audio-1" }, artifacts: [{ input: "audio_id", referenceId: audio.id, serverId: "server-audio-1" }] });
  });

  it("refuses a server's own artifact id, another kind of reference and another server's artifact", () => {
    const pdf = store.add({
      kind: "pdf",
      mediaType: "application/pdf",
      bytes: Buffer.from("%PDF"),
      provenance: { origin: "render-mcp", tool: "get_pdf" },
      artifact: { server: "render-mcp", id: "server-pdf-1" },
    });
    for (const audio_id of ["server-audio-1", score.id, pdf.id, "server-pdf-1"]) {
      expect(code({ server: "synth-mcp", tool: "get_score_xml", args: { audio_id } }), audio_id).toBe("RESOURCE_NOT_FOUND");
    }
    expect(code({ server: "synth-mcp", tool: "get_score_xml", args: { audio_id: 7 } })).toBe("INVALID_PARAMETER");
  });
});

describe("planCall: Edit and Compare (phase 5)", () => {
  it("takes both of compare_scores' scores as references, and no reference for an input that takes none", () => {
    const other = store.add({ kind: "score", mediaType: SCORE_TYPE, bytes: Buffer.from(`${SCORE} `), provenance: { origin: "host" } });
    const plan = planCall({ server: "comparer-mcp", tool: "compare_scores", args: { detail: "full" }, refs: { reference_xml: score, target_xml: other } }, store);
    expect(plan).toMatchObject({ ok: true, args: { detail: "full", reference_xml: SCORE, target_xml: `${SCORE} ` }, inputs: [score, other] });
    expect(code({ server: "comparer-mcp", tool: "compare_scores", refs: { reference_xml: score, target_xml: other, detail: score } })).toBe("INVALID_PARAMETER");
    expect(code({ server: "comparer-mcp", tool: "compare_scores", refs: { reference_xml: [score], target_xml: other } })).toBe("RESOURCE_NOT_FOUND");
    expect(code({ server: "comparer-mcp", tool: "compare_scores", args: { reference_path: "a.musicxml" }, refs: { target_xml: other } })).toBe("PATH_REJECTED");
    expect(code({ server: "comparer-mcp", tool: "compare_scores", refs: { reference_path: score, target_xml: other } })).toBe("PATH_REJECTED");
  });

  it("sends apply_abc_edit's score inline, refuses another return mode and the server's abc_id", () => {
    const edit = { part: "P1", measures: [1, 2], abc: "X:1\nK:C\nC|]" };
    expect(planCall({ server: "musicxml-abc-mcp", tool: "apply_abc_edit", args: edit, refs: { musicxml: score } }, store)).toMatchObject({ ok: true, args: { ...edit, return: "inline", musicxml: SCORE } });
    expect(code({ server: "musicxml-abc-mcp", tool: "apply_abc_edit", args: { ...edit, return: "path" }, refs: { musicxml: score } })).toBe("INVALID_PARAMETER");
    expect(code({ server: "musicxml-abc-mcp", tool: "apply_abc_edit", args: { ...edit, abc_id: "abc-1" }, refs: { musicxml: score } })).toBe("INVALID_PARAMETER");
  });

  it("takes a diff_id only as a comparison reference this host issued for comparer-mcp", () => {
    const comparison = store.add({ kind: "comparison", mediaType: "application/json", bytes: Buffer.from("{}"), provenance: { origin: "comparer-mcp" }, artifact: { server: "comparer-mcp", id: "server-diff-1" } });
    expect(planCall({ server: "comparer-mcp", tool: "get_diff_scores", args: { diff_id: comparison.id } }, store)).toMatchObject({ ok: true, args: { diff_id: "server-diff-1" } });
    for (const diff_id of ["server-diff-1", score.id]) expect(code({ server: "comparer-mcp", tool: "get_diff_scores", args: { diff_id } }), diff_id).toBe("RESOURCE_NOT_FOUND");
  });
});
