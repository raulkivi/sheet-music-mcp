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
  failLoad = false;
  private ended: (() => void) | undefined;
  async load() {
    if (this.failLoad) throw new Error("audio decoder rejected the track");
  }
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
    // The host hands out the track as an audio reference, which the page reads through `read`.
    expect(host.calls.filter((call) => call.method === "invoke" || call.method === "read").map((call) => `${call.method} ${call.target}`)).toEqual([
      "invoke synth-mcp/synthesize",
      expect.stringMatching(/^read /),
      "invoke synth-mcp/get_score_xml",
    ]);
    expect(host.calls.find((call) => call.target === "synth-mcp/synthesize")?.refs).toEqual({
      musicxml: score.id,
    });
    expect(adapter.modelContext()).toContain("loop on");
  });

  it("reports a committed tempo in percent and restores one without reporting it", async () => {
    const host = new FakeStudioHost();
    const score = host.seed("score", "Ave verum", { encoding: "text", text: MUSICXML });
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
    const committed: number[] = [];
    adapter.onTempoCommit((percent) => committed.push(percent));

    ui.controls?.setTempo(0.8);
    expect(committed).toEqual([]);
    ui.controls?.commitTempo();
    expect(committed).toEqual([80]);

    await adapter.applyAssistantAction({ action: "set_tempo", params: { factor: 0.65 } });
    expect(committed).toEqual([80, 65]);

    adapter.setTempo(0.7);
    expect(committed).toEqual([80, 65, 70]);

    adapter.restoreTempo(90);
    expect(adapter.snapshot()?.tempo).toBe(0.9);
    expect(committed).toEqual([80, 65, 70]);
  });

  it("applies and restores exact assistant playback settings", async () => {
    const host = new FakeStudioHost();
    const score = host.seed("score", "Ave verum", {
      encoding: "text",
      text: MUSICXML,
    });
    const ui = new FakeUi();
    const audio = new FakeAudio();
    const adapter = new StudioPracticeAdapter(
      host,
      ui,
      audio,
      { request() {} },
      async () => new FakeScore(),
    );
    await adapter.start();
    await adapter.open(score, "P2");
    ui.controls?.setVolume("P1", 1.4);
    ui.controls?.toggleMute("P2");
    ui.controls?.toggleCountIn();
    ui.controls?.setTimbre("choir");
    ui.controls?.seek(2.75);
    await adapter.idle();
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
      measures: before.measures,
      countInBars: before.countInBars,
      timbre: before.timbre,
      mixer: before.mixer,
      partGains: before.partGains,
      playing: before.playing,
      position: before.position,
    });
  });

  it("does not report open success when synthesis or audio loading fails", async () => {
    const failureHost = new FakeStudioHost({
      answers: {
        "synth-mcp/synthesize": {
          failure: {
            error: "The synthesis worker failed.",
            code: "PROCESSING_FAILED",
          },
        },
      },
    });
    const failedScore = failureHost.seed("score", "Ave verum", {
      encoding: "text",
      text: MUSICXML,
    });
    const failedUi = new FakeUi();
    const failed = new StudioPracticeAdapter(
      failureHost,
      failedUi,
      new FakeAudio(),
      { request() {} },
      async () => new FakeScore(),
    );
    await failed.start();

    await expect(failed.open(failedScore, "P2")).resolves.toBe(false);
    expect(failedUi.view).toMatchObject({ phase: "error" });
    expect(failed.snapshot()).toBeUndefined();

    const audioHost = new FakeStudioHost();
    const audioScore = audioHost.seed("score", "Ave verum", {
      encoding: "text",
      text: MUSICXML,
    });
    const audio = new FakeAudio();
    audio.failLoad = true;
    const audioUi = new FakeUi();
    const audioAdapter = new StudioPracticeAdapter(
      audioHost,
      audioUi,
      audio,
      { request() {} },
      async () => new FakeScore(),
    );
    await audioAdapter.start();

    await expect(audioAdapter.open(audioScore, "P2")).resolves.toBe(false);
    expect(audioUi.view).toMatchObject({ phase: "error" });
    expect(audioAdapter.snapshot()).toBeUndefined();
  });

  it("clears an unprepared checkpoint instead of leaving a later track active", async () => {
    const host = new FakeStudioHost();
    const score = host.seed("score", "Ave verum", {
      encoding: "text",
      text: MUSICXML,
    });
    const audio = new FakeAudio();
    const adapter = new StudioPracticeAdapter(
      host,
      new FakeUi(),
      audio,
      { request() {} },
      async () => new FakeScore(),
    );
    await adapter.start();
    await expect(adapter.open(score, "P2")).resolves.toBe(true);
    audio.seek(4);

    await adapter.restoreAssistantSnapshot(undefined);

    expect(adapter.snapshot()).toBeUndefined();
    expect(audio.position).toBe(0);
  });
});
