import { describe, expect, it } from "vitest";
import { FakeStudioHost } from "@sheet-music-mcp/ui-kit/studio/FakeStudioHost";
import type { ToolInput, ToolResult } from "@sheet-music-mcp/ui-kit/host/HostBridge";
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
