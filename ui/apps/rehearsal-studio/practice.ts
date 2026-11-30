import type { HostContext } from "@sheet-music-mcp/ui-kit/host/HostBridge";
import type { StudioHost } from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import type { ProposedAction } from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import type { StudioReference } from "@sheet-music-mcp/ui-kit/studio/references";
import type { Controls as PlayerControls } from "../practice-player/dom.ts";
import { effectiveGains } from "../practice-player/mixer.ts";
import { PracticePlayer } from "../practice-player/player.ts";
import type {
  AudioPort,
  FrameClock,
  PlayerUi,
} from "../practice-player/ports.ts";
import type { ScoreEngine } from "../practice-player/follower.ts";
import type { PlayerState } from "../practice-player/track.ts";
import type { Timbre } from "../practice-player/track.ts";
import { StudioHostBridge } from "./hostBridge.ts";

export interface StudioPracticeSnapshot extends PlayerState {
  timbre: Timbre;
  playing: boolean;
}

export interface StudioAudioOptions {
  tempo: number;
  partGains: Readonly<Record<string, number>>;
  countInBars: number;
  timbre: Timbre;
  loop: boolean;
  measures: [number, number] | undefined;
}

export interface StudioPlayerUi extends PlayerUi {
  bind(controls: PlayerControls): void;
}

export class StudioPracticeAdapter {
  private readonly bridge: StudioHostBridge;
  private readonly player: PracticePlayer;
  private request = 0;
  private abort: AbortController | undefined;

  constructor(
    host: StudioHost,
    private readonly ui: StudioPlayerUi,
    audio: AudioPort,
    frames: FrameClock,
    openScore: () => Promise<ScoreEngine>,
  ) {
    this.bridge = new StudioHostBridge(host, "synth-mcp");
    this.player = new PracticePlayer(this.bridge, { ui, audio, frames, openScore });
  }

  async start(): Promise<void> {
    this.ui.bind({
      togglePlay: () => this.player.togglePlay(),
      restart: () => this.player.restart(),
      seek: (seconds) => this.player.seek(seconds),
      setTempo: (factor) => this.player.setTempo(factor),
      commitTempo: () => this.player.commitTempo(),
      toggleLoop: () => this.player.toggleLoop(),
      toggleCountIn: () => this.player.toggleCountIn(),
      setTimbre: (timbre) => this.player.setTimbre(timbre),
      toggleMute: (id) => this.player.toggleMute(id),
      toggleSolo: (id) => this.player.toggleSolo(id),
      setVolume: (id, volume) => this.player.setVolume(id, volume),
      applyPreset: (preset, focus) => this.player.applyPreset(preset, focus),
      startingPitches: () => this.player.startingPitches(),
      resize: (width) => this.player.resize(width),
    });
    await this.player.start();
  }

  async idle(): Promise<void> {
    await this.player.idle();
  }

  async open(score: StudioReference, selectedPart: string | null): Promise<boolean> {
    const request = ++this.request;
    this.abort?.abort();
    const abort = new AbortController();
    this.abort = abort;
    this.bridge.setScore(score);
    const args: Record<string, unknown> = {
      repeat: 1,
      count_in_bars: 1,
      ...(selectedPart === null
        ? {}
        : { preset: "learning", focus_part: selectedPart }),
    };
    const result = await this.bridge.callTool("synthesize", args, {
      signal: abort.signal,
    });
    if (request !== this.request || abort.signal.aborted) return false;
    this.bridge.open(args, result);
    await this.player.idle();
    return true;
  }

  applyHostContext(context: HostContext): void {
    this.bridge.applyHostContext(context);
  }

  audioOptions(): StudioAudioOptions | undefined {
    const state = this.player.stateSnapshot();
    if (state === undefined) return undefined;
    return {
      tempo: state.tempo,
      partGains: effectiveGains(state.mixer),
      countInBars: state.countInBars,
      timbre: state.timbre,
      loop: state.loop,
      measures: state.measures,
    };
  }

  snapshot(): StudioPracticeSnapshot | undefined {
    return this.player.stateSnapshot();
  }

  async applyAssistantAction(
    action: Extract<ProposedAction, {
      action: "set_playing" | "set_tempo" | "set_loop"
    }>,
  ): Promise<boolean> {
    switch (action.action) {
      case "set_playing":
        return this.player.setPlaying(action.params.playing);
      case "set_tempo":
        this.player.setTempo(action.params.factor);
        this.player.commitTempo();
        return true;
      case "set_loop":
        this.player.setLoop(action.params.enabled);
        return true;
    }
  }

  async restoreAssistantSnapshot(snapshot: StudioPracticeSnapshot): Promise<void> {
    await this.player.restoreAssistantSnapshot(snapshot);
  }

  modelContext(): string {
    return this.bridge.modelContext();
  }
}
