import { describe, expect, it } from "vitest";
import { FakeStudioHost } from "@sheet-music-mcp/ui-kit/studio/FakeStudioHost";
import type { ToolInput, ToolResult } from "@sheet-music-mcp/ui-kit/host/HostBridge";
import type { StudioReference } from "@sheet-music-mcp/ui-kit/studio/references";
import { studioError, type InvokeOutcome, type ReadOutcome, type ToolCall } from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import { StudioHostBridge } from "./hostBridge.ts";

describe("StudioHostBridge", () => {
  it("resolves score input as an opaque reference for every synthesis call", async () => {
    const host = new FakeStudioHost();
    const score = host.seed("score", "Ave verum", {
      encoding: "text",
      text: "<score-partwise/>",
    });
    const bridge = new StudioHostBridge(host, "synth-mcp");
    bridge.setScore(score);

    await bridge.callTool("synthesize", {
      tempo_factor: 0.75,
      part_gains: { P1: 1 },
    });

    expect(host.calls.filter((call) => call.method === "invoke")).toMatchObject([
      {
        target: "synth-mcp/synthesize",
        refs: { musicxml: score.id },
        args: { tempo_factor: 0.75, part_gains: { P1: 1 } },
      },
    ]);
    expect(JSON.stringify(host.calls)).not.toMatch(/musicxml_path|<score-partwise/);
  });

  it("translates Studio failures into MCP-style tool failures", async () => {
    const host = new FakeStudioHost({
      answers: {
        "pitch-mcp/start_monitoring": {
          failure: {
            code: "PROCESSING_FAILED",
            error: "The microphone stream stopped.",
          },
        },
      },
    });
    const result = await new StudioHostBridge(host, "pitch-mcp").callTool(
      "start_monitoring",
      { session_id: "session-1" },
    );

    expect(result.isError).toBe(true);
    expect(JSON.parse((result.content?.[0] as { text: string }).text)).toEqual({
      error: "The microphone stream stopped.",
      error_code: "PROCESSING_FAILED",
    });
  });

  it("replays opening input and result without calling a second server", async () => {
    const host = new FakeStudioHost();
    const bridge = new StudioHostBridge(host, "pitch-mcp");
    const inputs: ToolInput[] = [];
    const results: ToolResult[] = [];
    bridge.onToolInput((input) => inputs.push(input));
    bridge.onToolResult((result) => results.push(result));

    bridge.open(
      { part: "P2" },
      { structuredContent: { session_id: "session-1" } },
    );

    expect(inputs).toEqual([{ arguments: { part: "P2" } }]);
    expect(results).toEqual([
      { structuredContent: { session_id: "session-1" } },
    ]);
    expect(host.calls).toEqual([]);
  });

  it("keeps the latest player context for assistant requests without changing playback", async () => {
    const host = new FakeStudioHost();
    const bridge = new StudioHostBridge(host, "synth-mcp");

    await bridge.updateModelContext(
      "Practice Player: tempo 75 %, loop on (bars 1 to 4), count-in 1 bar.",
    );

    expect(bridge.modelContext()).toContain("loop on");
    expect(host.calls).toEqual([]);
  });
});

describe("StudioHostBridge with a host that copies the audio (the local Studio host, phase 4)", () => {
  const WAV = new Uint8Array([82, 73, 70, 70, 1, 2, 3, 4, 5, 6]);
  const audio: StudioReference = {
    id: "ref-audio",
    kind: "audio",
    lineage: "ref-audio",
    version: 1,
    mediaType: "audio/wav",
    provenance: { origin: "synth-mcp", tool: "synthesize" },
  };

  function copyingHost(readOk = true) {
    const invoked: ToolCall[] = [];
    let reads = 0;
    const host = new FakeStudioHost();
    host.invoke = async (call: ToolCall): Promise<InvokeOutcome> => {
      invoked.push(call);
      return { ok: true, state: "succeeded", data: { audio_id: audio.id, byte_length: WAV.length }, references: [audio] };
    };
    host.read = async (reference: StudioReference): Promise<ReadOutcome> => {
      reads += 1;
      if (!readOk) return { ok: false, error: studioError("RESOURCE_NOT_FOUND", "Not issued.") };
      return { ok: true, reference, mediaType: "audio/wav", content: { encoding: "base64", base64: btoa(String.fromCharCode(...WAV)) } };
    };
    return { host, invoked, reads: () => reads };
  }

  it("reads the track's chunks through read, never through the server's chunk tool", async () => {
    const { host, invoked, reads } = copyingHost();
    const bridge = new StudioHostBridge(host, "synth-mcp");
    await bridge.callTool("synthesize", {});
    const first = await bridge.callTool("read_audio_chunk", { audio_id: audio.id, offset: 0, length: 4 });
    const second = await bridge.callTool("read_audio_chunk", { audio_id: audio.id, offset: 4, length: 100 });

    expect(first.structuredContent).toEqual({
      artifact_id: audio.id,
      offset: 0,
      length: 4,
      byte_length: WAV.length,
      eof: false,
      data_b64: btoa(String.fromCharCode(...WAV.subarray(0, 4))),
    });
    expect(second.structuredContent).toMatchObject({ offset: 4, length: 6, eof: true, data_b64: btoa(String.fromCharCode(...WAV.subarray(4))) });
    expect(invoked.map((call) => call.tool)).toEqual(["synthesize"]);
    expect(reads()).toBe(1);
  });

  it("answers a failed read as the tool's error envelope", async () => {
    const { host } = copyingHost(false);
    const bridge = new StudioHostBridge(host, "synth-mcp");
    await bridge.callTool("synthesize", {});
    const result = await bridge.callTool("read_audio_chunk", { audio_id: audio.id, offset: 0, length: 4 });
    expect(result.isError).toBe(true);
    expect(JSON.parse((result.content?.[0] as { text: string }).text)).toMatchObject({ error_code: "RESOURCE_NOT_FOUND" });
  });

  it("reads a starting-pitches clip through read, and keeps it apart from the tracks so no track is dropped", async () => {
    const invoked: ToolCall[] = [];
    const read: string[] = [];
    const reference = (id: string, tool: string): StudioReference => ({ ...audio, id, lineage: id, provenance: { origin: "synth-mcp", tool } });
    const host = new FakeStudioHost();
    let made = 0;
    host.invoke = async (call: ToolCall): Promise<InvokeOutcome> => {
      invoked.push(call);
      made += 1;
      const ref = reference(`ref-${call.tool}-${made}`, call.tool);
      return { ok: true, state: "succeeded", data: { text: "S: D5", audio_id: ref.id, byte_length: WAV.length }, references: [ref] };
    };
    host.read = async (ref: StudioReference): Promise<ReadOutcome> => {
      read.push(ref.id);
      return { ok: true, reference: ref, mediaType: "audio/wav", content: { encoding: "base64", base64: btoa(String.fromCharCode(...WAV)) } };
    };
    const bridge = new StudioHostBridge(host, "synth-mcp");
    await bridge.callTool("synthesize", {});
    await bridge.callTool("synthesize", {});
    for (let index = 0; index < 3; index += 1) await bridge.callTool("starting_pitches", {});
    const clip = await bridge.callTool("read_audio_chunk", { audio_id: "ref-starting_pitches-5", offset: 0, length: 100 });
    expect(clip.structuredContent).toMatchObject({ artifact_id: "ref-starting_pitches-5", eof: true });
    for (const id of ["ref-synthesize-1", "ref-synthesize-2"]) {
      expect((await bridge.callTool("read_audio_chunk", { audio_id: id, offset: 0, length: 4 })).structuredContent, id).toMatchObject({ artifact_id: id });
    }
    expect(read).toEqual(["ref-starting_pitches-5", "ref-synthesize-1", "ref-synthesize-2"]);
    expect(invoked.map((call) => call.tool)).toEqual(["synthesize", "synthesize", "starting_pitches", "starting_pitches", "starting_pitches"]);
  });

  it("passes a chunk read for an id the host did not hand out as a reference on to the host, as before", async () => {
    const { host, invoked } = copyingHost();
    const bridge = new StudioHostBridge(host, "synth-mcp");
    await bridge.callTool("read_audio_chunk", { audio_id: "server-audio-1", offset: 0, length: 4 });
    expect(invoked.map((call) => call.tool)).toEqual(["read_audio_chunk"]);
  });
});
