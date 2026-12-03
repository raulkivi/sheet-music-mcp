import { describe, expect, it } from "vitest";
import { FakeStudioHost } from "./FakeStudioHost.ts";
import { fixtureFor, FIXTURE_SET_VERSION, type StudioFixture } from "./fixtures.ts";
import type { InvokeOutcome, ProgressEvent } from "./StudioHost.ts";

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
}

const svgPage = { page: 1, width_px: 800, zoom: 1 };
const edit = { part: "S", measures: "3-4", abc: "d2 f2|" };

function failure(outcome: InvokeOutcome) {
  return outcome.ok ? undefined : outcome.error;
}

describe("FakeStudioHost discovery", () => {
  it("reports every server reachable with its inventory tools by default", async () => {
    const snapshot = await new FakeStudioHost().discover();
    expect(Object.keys(snapshot.servers)).toHaveLength(6);
    expect(snapshot.servers["render-mcp"]).toMatchObject({ availability: "reachable" });
    expect(snapshot.servers["render-mcp"].tools).toContain("render_page_svg");
    expect(snapshot.servers["omr-mcp"].features).toEqual(["engine:oemer", "engine:audiveris", "pdf"]);
    expect(snapshot.assistant).toBe("reachable");
    expect(snapshot.observedAt).toBe("2026-01-01T00:00:00.000Z");
  });

  it("applies scripted availability", async () => {
    const host = new FakeStudioHost({ servers: { "pitch-mcp": { availability: "not_configured", tools: [] } }, assistant: "unreachable" });
    const snapshot = await host.discover();
    expect(snapshot.servers["pitch-mcp"]).toEqual({ server: "pitch-mcp", availability: "not_configured", tools: [], features: [] });
    expect(snapshot.assistant).toBe("unreachable");
    expect(host.calls).toEqual([{ seq: 1, method: "discover", target: "studio", outcome: "succeeded" }]);
  });
});

describe("FakeStudioHost invocation", () => {
  it("returns the versioned fixture and mints opaque references", async () => {
    const host = new FakeStudioHost();
    const score = host.seed("score", "Ave verum");
    const outcome = await host.invoke({ server: "render-mcp", tool: "render_page_svg", args: svgPage, refs: { musicxml: score } });

    expect(outcome).toMatchObject({ ok: true, state: "succeeded", data: fixtureFor("render-mcp", "render_page_svg")?.data });
    const [svg] = outcome.ok ? outcome.references : [];
    expect(svg).toMatchObject({ kind: "svg", version: 1, mediaType: "image/svg+xml", provenance: { origin: "render-mcp", tool: "render_page_svg" } });
    expect(svg?.lineage).toBe(svg?.id);
    expect(host.calls.at(-1)).toEqual({
      seq: 1,
      method: "invoke",
      target: "render-mcp/render_page_svg",
      args: svgPage,
      refs: { musicxml: score.id },
      outcome: "succeeded",
      fixture: `render-mcp/render_page_svg@${FIXTURE_SET_VERSION}`,
    });
  });

  it("replaces an artifact id with the reference that stands for it", async () => {
    const host = new FakeStudioHost();
    const outcome = await host.invoke({ server: "render-mcp", tool: "get_pdf", refs: { musicxml: host.seed("score") } });
    const [pdf] = outcome.ok ? outcome.references : [];
    expect(pdf?.kind).toBe("pdf");
    expect(outcome.ok && outcome.data.pdf_id).toBe(pdf?.id);
  });

  it("replaces read_pdf_chunk artifact ids with the referenced PDF", async () => {
    const host = new FakeStudioHost();
    const rendered = await host.invoke({ server: "render-mcp", tool: "get_pdf", refs: { musicxml: host.seed("score") } });
    const pdf = rendered.ok ? rendered.references[0] : undefined;
    expect(pdf).toBeDefined();

    const outcome = await host.invoke({
      server: "render-mcp",
      tool: "read_pdf_chunk",
      args: { offset: 0, length: 15 },
      refs: { pdf_id: pdf! },
    });

    expect(outcome.ok && outcome.data.artifact_id).toBe(pdf!.id);
    expect(JSON.stringify(outcome)).not.toContain("pdf-artifact-1");
  });

  it("replaces read_audio_chunk artifact ids with the referenced audio", async () => {
    const host = new FakeStudioHost();
    const synthesis = await host.invoke({
      server: "synth-mcp",
      tool: "synthesize",
      refs: { musicxml: host.seed("score") },
    });
    const audio = synthesis.ok ? synthesis.references[0] : undefined;
    expect(audio).toBeDefined();

    const outcome = await host.invoke({
      server: "synth-mcp",
      tool: "read_audio_chunk",
      args: { audio_id: audio!.id, offset: 0, length: 52 },
    });

    expect(outcome.ok && outcome.data.artifact_id).toBe(audio!.id);
    expect(JSON.stringify(outcome)).not.toContain("audio-artifact-1");
  });

  it("replaces get_source_preview artifact ids with the produced source reference", async () => {
    const host = new FakeStudioHost();
    const outcome = await host.invoke({
      server: "omr-mcp",
      tool: "get_source_preview",
      args: { job_id: "job-1", page: 1, offset: 0, length: 634 },
    });
    const preview = outcome.ok ? outcome.references[0] : undefined;

    expect(preview?.kind).toBe("source-image");
    expect(outcome.ok && outcome.data.artifact_id).toBe(preview?.id);
    expect(JSON.stringify(outcome)).not.toContain("preview-1");
  });

  it("continues the parent's lineage with the next version and keeps the source", async () => {
    const host = new FakeStudioHost();
    const source = host.seed("score", "Ave verum");
    const outcome = await host.invoke({ server: "musicxml-abc-mcp", tool: "apply_abc_edit", args: edit, refs: { musicxml: source }, parent: source });

    const [edition] = outcome.ok ? outcome.references : [];
    expect(edition).toMatchObject({ kind: "score", lineage: source.lineage, version: 2, label: "Ave verum", provenance: { parent: source.id } });
    expect(host.reference(source.id)).toEqual(source);
  });

  it("rejects a stale parent before the server is called", async () => {
    const host = new FakeStudioHost();
    const source = host.seed("score");
    await host.invoke({ server: "musicxml-abc-mcp", tool: "apply_abc_edit", args: edit, refs: { musicxml: source }, parent: source });
    const stale = await host.invoke({ server: "musicxml-abc-mcp", tool: "apply_abc_edit", args: edit, refs: { musicxml: source }, parent: source });

    expect(stale).toMatchObject({ ok: false, state: "failed", error: { code: "STALE_REFERENCE", recoverable: true } });
    expect(host.calls.at(-1)).toMatchObject({ outcome: "failed", code: "STALE_REFERENCE" });
    expect(host.calls.at(-1)).not.toHaveProperty("fixture");
  });

  it("discards a late result whose parent was superseded during the call", async () => {
    const gate = deferred<StudioFixture>();
    const fixture = fixtureFor("musicxml-abc-mcp", "apply_abc_edit") as StudioFixture;
    let first = true;
    const host = new FakeStudioHost({
      answers: {
        "musicxml-abc-mcp/apply_abc_edit": () => {
          if (!first) return fixture;
          first = false;
          return gate.promise;
        },
      },
    });
    const source = host.seed("score");
    const slow = host.invoke({ server: "musicxml-abc-mcp", tool: "apply_abc_edit", args: edit, refs: { musicxml: source }, parent: source });
    const fast = await host.invoke({ server: "musicxml-abc-mcp", tool: "apply_abc_edit", args: edit, refs: { musicxml: source }, parent: source });
    gate.resolve(fixture);

    expect(fast.ok).toBe(true);
    expect(failure(await slow)?.code).toBe("STALE_REFERENCE");
    expect(host.references().filter((reference) => reference.lineage === source.lineage).map((reference) => reference.version)).toEqual([1, 2]);
  });

  it("reports scripted progress in order", async () => {
    const events: ProgressEvent[] = [
      { state: "queued" },
      { state: "running", progress: 1, total: 2, message: "Page 1 of 2" },
      { state: "running", progress: 2, total: 2, message: "Page 2 of 2" },
    ];
    const host = new FakeStudioHost({ progress: { "omr-mcp/recognize_sheets": events } });
    const seen: ProgressEvent[] = [];
    const outcome = await host.invoke(
      { server: "omr-mcp", tool: "recognize_sheets", args: { images: ["iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB"], return: "inline" } },
      { onProgress: (event) => seen.push(event) },
    );
    expect(seen).toEqual(events);
    expect(outcome.ok && outcome.references.map((reference) => reference.kind)).toEqual(["score"]);
  });

  it("cancels before calling when the signal is already aborted", async () => {
    let called = false;
    const host = new FakeStudioHost({ answers: { "synth-mcp/synthesize": () => ((called = true), fixtureFor("synth-mcp", "synthesize") as StudioFixture) } });
    const controller = new AbortController();
    controller.abort();
    const outcome = await host.invoke({ server: "synth-mcp", tool: "synthesize", refs: { musicxml: host.seed("score") } }, { signal: controller.signal });

    expect(outcome).toMatchObject({ ok: false, state: "canceled", error: { code: "CANCELED", recoverable: true } });
    expect(called).toBe(false);
  });

  it("stops waiting on cancel and discards the result that arrives later", async () => {
    const gate = deferred<StudioFixture>();
    const host = new FakeStudioHost({ answers: { "synth-mcp/synthesize": () => gate.promise } });
    const score = host.seed("score");
    const controller = new AbortController();
    const pending = host.invoke({ server: "synth-mcp", tool: "synthesize", refs: { musicxml: score } }, { signal: controller.signal });
    await Promise.resolve();
    expect(host.calls.at(-1)?.outcome).toBe("pending");

    controller.abort();
    expect((await pending).state).toBe("canceled");
    gate.resolve(fixtureFor("synth-mcp", "synthesize") as StudioFixture);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(host.references().map((reference) => reference.kind)).toEqual(["score"]);
    expect(host.calls.at(-1)).toMatchObject({ outcome: "canceled", code: "CANCELED" });
  });

  it("can be canceled from a progress callback", async () => {
    const host = new FakeStudioHost({ progress: { "pitch-mcp/start_practice": [{ state: "running" }, { state: "running", progress: 1 }] } });
    const controller = new AbortController();
    const seen: ProgressEvent[] = [];
    const outcome = await host.invoke(
      { server: "pitch-mcp", tool: "start_practice", args: { part: "A" }, refs: { musicxml: host.seed("score") } },
      { signal: controller.signal, onProgress: (event) => (seen.push(event), controller.abort()) },
    );
    expect(seen).toHaveLength(1);
    expect(outcome.state).toBe("canceled");
  });

  it("separates an unavailable server from an unavailable tool", async () => {
    const host = new FakeStudioHost({
      servers: { "comparer-mcp": { availability: "unreachable" }, "render-mcp": { tools: ["render_page_svg"] } },
    });
    const score = host.seed("score");
    const down = await host.invoke({ server: "comparer-mcp", tool: "compare_scores", refs: { reference_xml: score, target_xml: score } });
    const missing = await host.invoke({ server: "render-mcp", tool: "get_pdf", refs: { musicxml: score } });
    const unknown = await host.invoke({ server: "render-mcp", tool: "render_to_epub" });

    expect(failure(down)).toMatchObject({ code: "SERVER_UNAVAILABLE", recoverable: true });
    expect(failure(missing)).toMatchObject({ code: "TOOL_UNAVAILABLE", recoverable: false });
    expect(failure(unknown)?.code).toBe("TOOL_UNAVAILABLE");
  });

  it.each([
    ["a path argument", { server: "synth-mcp", tool: "synthesize", args: { musicxml_path: "scores/a.musicxml" } }],
    ["a path value", { server: "omr-mcp", tool: "recognize_sheets", args: { images: ["/home/singer/page-1.png"] } }],
    ["a tool that writes files", { server: "render-mcp", tool: "render_to_pdf", args: { musicxml: "<score-partwise/>" } }],
    ["a tool that needs a local recording", { server: "pitch-mcp", tool: "analyze_recording", args: { audio_path: "take.wav" } }],
  ] as const)("rejects %s", async (_label, call) => {
    const outcome = await new FakeStudioHost().invoke(call);
    expect(failure(outcome)).toMatchObject({ code: "PATH_REJECTED", recoverable: false });
  });

  it.each([
    ["a relative image path", "recognize_sheet", { image: "../../choir/photo.png" }],
    ["a relative image list path", "recognize_sheets", { images: ["choir/pages/photo.png"] }],
  ] as const)("rejects %s in the declared path-or-data input", async (_label, tool, args) => {
    const outcome = await new FakeStudioHost().invoke({ server: "omr-mcp", tool, args });
    expect(failure(outcome)).toMatchObject({ code: "PATH_REJECTED", recoverable: false });
  });

  it.each([
    ["one inline image", "recognize_sheet", { image: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB", format: "base64" }],
    ["inline image arrays", "recognize_sheets", { images: ["iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB"] }],
    [
      "an inline image data URL",
      "recognize_sheet",
      { image: "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB", format: "base64" },
    ],
  ] as const)("allows %s in the declared path-or-data input", async (_label, tool, args) => {
    const fixture = fixtureFor("omr-mcp", "recognize_sheets") as StudioFixture;
    const outcome = await new FakeStudioHost({ answers: { [`omr-mcp/${tool}`]: fixture } }).invoke({
      server: "omr-mcp",
      tool,
      args,
    });
    expect(outcome.ok).toBe(true);
  });

  it("requires exactly one real schema alternative before invoking a tool", async () => {
    const host = new FakeStudioHost();
    const score = host.seed("score");
    const missing = await host.invoke({ server: "synth-mcp", tool: "synthesize" });
    const both = await host.invoke({
      server: "synth-mcp",
      tool: "synthesize",
      refs: { musicxml: score, musicxml_path: score },
    });

    expect(failure(missing)).toMatchObject({ code: "INVALID_PARAMETER", error: expect.stringContaining("exactly one") });
    expect(failure(both)).toMatchObject({ code: "INVALID_PARAMETER", error: expect.stringContaining("exactly one") });
  });

  it("requires every independent exactly-one group and any-of group", async () => {
    const host = new FakeStudioHost();
    const score = host.seed("score");
    const missingTarget = await host.invoke({
      server: "comparer-mcp",
      tool: "compare_scores",
      refs: { reference_xml: score },
    });
    const missingPart = await host.invoke({
      server: "pitch-mcp",
      tool: "load_score",
      refs: { musicxml: score },
    });

    expect(failure(missingTarget)).toMatchObject({ code: "INVALID_PARAMETER", error: expect.stringContaining("target_xml") });
    expect(failure(missingPart)).toMatchObject({ code: "INVALID_PARAMETER", error: expect.stringContaining("part") });
  });

  it("validates references and required inputs", async () => {
    const host = new FakeStudioHost();
    const score = host.seed("score");
    const foreign = { ...score, id: "ref-99" };
    const wrongInput = await host.invoke({ server: "render-mcp", tool: "get_pdf", refs: { score } });
    const unknown = await host.invoke({ server: "render-mcp", tool: "get_pdf", refs: { musicxml: foreign } });
    const incomplete = await host.invoke({ server: "render-mcp", tool: "render_page_svg", args: { page: 1 }, refs: { musicxml: score } });

    const unexpected = await host.invoke({ server: "render-mcp", tool: "get_pdf", args: { format: "a4" }, refs: { musicxml: score } });

    expect(failure(wrongInput)?.code).toBe("INVALID_PARAMETER");
    expect(failure(unexpected)).toMatchObject({ code: "INVALID_PARAMETER", error: expect.stringContaining("format") });
    expect(failure(unknown)?.code).toBe("RESOURCE_NOT_FOUND");
    expect(failure(incomplete)).toMatchObject({ code: "INVALID_PARAMETER", error: expect.stringContaining("width_px") });
  });

  it("passes on a scripted server failure as a failed job", async () => {
    const host = new FakeStudioHost({
      answers: { "musicxml-abc-mcp/validate_abc": { failure: { error: "Line 2: unexpected bar", code: "INVALID_INPUT", hint: "Check bar 2" } } },
    });
    const outcome = await host.invoke({ server: "musicxml-abc-mcp", tool: "validate_abc", args: { abc: "X:1" } });
    expect(outcome).toEqual({
      ok: false,
      state: "failed",
      error: { error: "Line 2: unexpected bar", code: "INVALID_INPUT", hint: "Check bar 2", recoverable: false },
    });
  });

  it("returns a partial outcome when the fixture says so", async () => {
    const partial: StudioFixture = { ...(fixtureFor("omr-mcp", "recognize_sheets") as StudioFixture), state: "partial" };
    const host = new FakeStudioHost({ answers: { "omr-mcp/recognize_sheets": partial } });
    const outcome = await host.invoke({ server: "omr-mcp", tool: "recognize_sheets", args: { images: ["iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB"] } });
    expect(outcome).toMatchObject({ ok: true, state: "partial" });
  });

  it("fails clearly when a tool has no fixture", async () => {
    const outcome = await new FakeStudioHost().invoke({ server: "synth-mcp", tool: "get_parts", args: { musicxml: "<score-partwise/>" } });
    expect(failure(outcome)).toMatchObject({ code: "UNKNOWN_ERROR", error: expect.stringContaining("synth-mcp/get_parts") });
  });

  it("replays the same script the same way", async () => {
    const run = async () => {
      const host = new FakeStudioHost();
      const score = host.seed("score", "Ave verum");
      await host.invoke({ server: "synth-mcp", tool: "synthesize", args: { tempo_factor: 0.75 }, refs: { musicxml: score } });
      await host.invoke({ server: "render-mcp", tool: "get_pdf", refs: { musicxml: score } });
      return { calls: host.calls, references: host.references() };
    };
    expect(await run()).toEqual(await run());
  });
});

describe("FakeStudioHost content and delivery", () => {
  it("reads the content of a reference without exposing where it lives", async () => {
    const host = new FakeStudioHost();
    const outcome = await host.invoke({ server: "render-mcp", tool: "render_page_svg", args: svgPage, refs: { musicxml: host.seed("score") } });
    const [svg] = outcome.ok ? outcome.references : [];
    const content = svg && (await host.read(svg));
    expect(content).toMatchObject({ ok: true, mediaType: "image/svg+xml", content: { encoding: "text", text: expect.stringContaining("<svg") } });
  });

  it("delivers any version under a safe name", async () => {
    const host = new FakeStudioHost();
    const score = host.seed("score", "Ave verum");
    const receipt = await host.deliver({ reference: score });
    expect(receipt).toEqual({ ok: true, receipt: { referenceId: score.id, name: "Ave verum v1.musicxml", mediaType: score.mediaType } });
    expect(host.calls.at(-1)).toMatchObject({ method: "deliver", target: score.id, outcome: "succeeded" });
  });

  it("refuses to read or deliver a reference it did not issue", async () => {
    const host = new FakeStudioHost();
    const foreign = { ...host.seed("score"), id: "ref-42" };
    expect(await host.deliver({ reference: foreign })).toMatchObject({ ok: false, error: { code: "RESOURCE_NOT_FOUND" } });
    expect(await host.read(foreign)).toMatchObject({ ok: false, error: { code: "RESOURCE_NOT_FOUND" } });
  });

  it("imports scripted files as host references and treats a dismissed picker as canceled", async () => {
    const host = new FakeStudioHost({
      imports: [
        { kind: "source-image", label: "page-1.png" },
        { kind: "score", label: "Ave verum.musicxml" },
      ],
    });
    const images = await host.importFiles({ accept: ["source-image"], multiple: true });
    expect(images.ok && images.references.map((reference) => [reference.kind, reference.label, reference.provenance])).toEqual([
      ["source-image", "page-1.png", { origin: "host" }],
    ]);
    expect(await new FakeStudioHost().importFiles({ accept: ["score"] })).toMatchObject({ ok: false, error: { code: "CANCELED" } });
  });

  it("preserves the real media type of an imported source image", async () => {
    const host = new FakeStudioHost({
      imports: [
        { kind: "source-image", label: "page-1.png", mediaType: "image/png" },
        { kind: "source-image", label: "page-2.webp", content: { encoding: "base64", base64: "UklGRiIAAABXRUJQVlA4" } },
        { kind: "source-image", label: "page-3.unknown" },
      ],
    });
    const imported = await host.importFiles({ accept: ["source-image"], multiple: true });
    expect(imported.ok && imported.references.map((reference) => reference.mediaType)).toEqual([
      "image/png",
      "image/webp",
      "application/octet-stream",
    ]);
    const png = imported.ok ? imported.references[0] : undefined;
    expect(png && (await host.deliver({ reference: png }))).toMatchObject({
      ok: true,
      receipt: { mediaType: "image/png", name: "page-1.png v1.png" },
    });
  });
});

describe("FakeStudioHost assistant", () => {
  it("answers with the versioned assistant fixture", async () => {
    const host = new FakeStudioHost();
    const reply = await host.ask({ kind: "revise", text: "Make the alto line easier in bars 3-4", sessionId: "test-session", contextVersion: "test-context", history: [], context: { score: host.seed("score") } });
    expect(reply.ok && reply.proposals.length).toBeGreaterThan(0);
    expect(host.calls.at(-1)).toMatchObject({ method: "ask", target: "assistant/revise", outcome: "succeeded" });
  });

  it.each([
    ["an unavailable assistant", { assistant: "not_configured" as const }, "Explain bar 6", "ASSISTANT_UNAVAILABLE"],
    ["an empty request", {}, "   ", "INVALID_PARAMETER"],
    ["a local path in the request", {}, "Read /home/singer/notes.txt", "PATH_REJECTED"],
  ])("rejects %s", async (_label, script, text, code) => {
    const reply = await new FakeStudioHost(script).ask({ kind: "chat", text, sessionId: "test-session", contextVersion: "test-context", history: [], context: {} });
    expect(reply).toMatchObject({ ok: false, error: { code } });
  });

  it("can be canceled", async () => {
    const controller = new AbortController();
    controller.abort();
    const reply = await new FakeStudioHost().ask({ kind: "explain", text: "Why is bar 6 flagged?", sessionId: "test-session", contextVersion: "test-context", history: [], context: {} }, { signal: controller.signal });
    expect(reply).toMatchObject({ ok: false, error: { code: "CANCELED" } });
  });
});
