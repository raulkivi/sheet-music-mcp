import { describe, expect, it } from "vitest";
import { FakeStudioHost } from "@sheet-music-mcp/ui-kit/studio/FakeStudioHost";
import type { HostContext } from "@sheet-music-mcp/ui-kit/host/HostBridge";
import type { RenderedPage } from "@sheet-music-mcp/ui-kit/score/ScoreRenderer";
import type { Controls } from "../practice-player/dom.ts";
import type { ScoreEngine } from "../practice-player/follower.ts";
import type { PlayheadPoint } from "../practice-player/playhead.ts";
import type {
  AudioPort,
  PlayerPosition,
  PlayerView,
} from "../practice-player/ports.ts";
import {
  StudioPracticeAdapter,
  type StudioPlayerUi,
} from "./practice.ts";

const MUSICXML =
  '<score-partwise version="4.0"><part-list><score-part id="P2"><part-name>Alto</part-name></score-part></part-list><part id="P2"><measure number="1"/></part></score-partwise>';

class FakeUi implements StudioPlayerUi {
  controls: Controls | undefined;
  view: PlayerView | undefined;
  bind(controls: Controls) { this.controls = controls; }
  render(view: PlayerView) { this.view = view; }
  showPosition(_position: PlayerPosition) {}
  announce() {}
  showPage() {}
  showPlayhead(_point: PlayheadPoint | null) {}
  applyHostContext(_context: HostContext) {}
  containerWidth() { return 900; }
  prefersReducedMotion() { return true; }
  playClip() {}
}

class FakeAudio implements AudioPort {
  position = 0;
  private ended: (() => void) | undefined;
  async load() {}
  async play() {}
  pause() {}
  seek(seconds: number) { this.position = seconds; }
  setRate() {}
  onEnded(listener: () => void) { this.ended = listener; }
}

class FakeScore implements ScoreEngine {
  load() {}
  layout() {}
  page(page: number): RenderedPage {
    return { svg: "<svg/>", page, pageCount: 1 };
  }
  timemap() { return []; }
  pageOf() { return 1; }
}

describe("Studio practice adapter", () => {
  it("composes Player through StudioHost and retains local loop state", async () => {
    const host = new FakeStudioHost();
    const score = host.seed("score", "Ave verum", {
      encoding: "text",
      text: MUSICXML,
    });
    const ui = new FakeUi();
    const adapter = new StudioPracticeAdapter(
      host,
      ui,
      new FakeAudio(),
      { request() {} },
      async () => new FakeScore(),
    );
    await adapter.start();
    await adapter.open(score, "P2");
    expect(ui.view?.phase).toBe("ready");

    ui.controls?.toggleLoop();
    ui.controls?.commitTempo();
    await adapter.idle();

    expect(adapter.snapshot()).toMatchObject({
      loop: true,
      tempo: 0.75,
      countInBars: 1,
    });
    expect(adapter.audioOptions()).toMatchObject({
      loop: true,
      tempo: 0.75,
      partGains: { P1: 1, P2: 1, P3: 1, P4: 1 },
    });
    expect(host.calls.filter((call) => call.method === "invoke").map((call) => call.target)).toEqual([
      "synth-mcp/synthesize",
      "synth-mcp/read_audio_chunk",
      "synth-mcp/get_score_xml",
    ]);
    expect(host.calls.find((call) => call.target === "synth-mcp/synthesize")?.refs).toEqual({
      musicxml: score.id,
    });
    expect(adapter.modelContext()).toContain("loop on");
  });

  it("applies and restores exact assistant playback settings", async () => {
    const host = new FakeStudioHost();
    const score = host.seed("score", "Ave verum", {
      encoding: "text",
      text: MUSICXML,
    });
    const adapter = new StudioPracticeAdapter(
      host,
      new FakeUi(),
      new FakeAudio(),
      { request() {} },
      async () => new FakeScore(),
    );
    await adapter.start();
    await adapter.open(score, "P2");
    const before = adapter.snapshot()!;

    expect(await adapter.applyAssistantAction({
      action: "set_tempo",
      params: { factor: 0.65 },
    })).toBe(true);
    await expect(adapter.applyAssistantAction({
      action: "set_loop",
      params: { enabled: true },
    })).resolves.toBe(true);
    expect(adapter.snapshot()).toMatchObject({ tempo: 0.65, loop: true });

    await adapter.restoreAssistantSnapshot(before);

    expect(adapter.snapshot()).toMatchObject({
      tempo: before.tempo,
      loop: before.loop,
      playing: before.playing,
    });
  });
});
