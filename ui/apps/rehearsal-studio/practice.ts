import type { HostContext } from "@sheet-music-mcp/ui-kit/host/HostBridge";
import type { StudioHost } from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import type { ProposedAction } from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import type { StudioReference } from "@sheet-music-mcp/ui-kit/studio/references";
import type { Controls as PlayerControls } from "../practice-player/dom.ts";
import { effectiveGains } from "../practice-player/mixer.ts";
import {
  PracticePlayer,
  type PlayerSnapshot,
} from "../practice-player/player.ts";
import type {
  AudioPort,
  FrameClock,
  PlayerUi,
} from "../practice-player/ports.ts";
import type { ScoreEngine } from "../practice-player/follower.ts";
import type { Timbre } from "../practice-player/track.ts";
import { StudioHostBridge } from "./hostBridge.ts";

export type StudioPracticeSnapshot = PlayerSnapshot;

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
  private readonly contextListeners = new Set<() => void>();
  private readonly tempoListeners = new Set<(percent: number) => void>();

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
      togglePlay: async () => {
        await this.player.togglePlay();
        this.contextChanged();
      },
      restart: () => {
        this.player.restart();
        this.contextChanged();
      },
      seek: (seconds) => {
        this.player.seek(seconds);
        this.contextChanged();
      },
      setTempo: (factor) => {
        this.player.setTempo(factor);
        this.contextChanged();
      },
      commitTempo: () => {
        this.player.commitTempo();
        this.tempoCommitted();
      },
      toggleLoop: () => {
        this.player.toggleLoop();
        this.contextChanged();
      },
      toggleCountIn: () => {
        this.player.toggleCountIn();
        this.contextChanged();
      },
      setTimbre: (timbre) => {
        this.player.setTimbre(timbre);
        this.contextChanged();
      },
      toggleMute: (id) => {
        this.player.toggleMute(id);
        this.contextChanged();
      },
      toggleSolo: (id) => {
        this.player.toggleSolo(id);
        this.contextChanged();
      },
      setVolume: (id, volume) => {
        this.player.setVolume(id, volume);
        this.contextChanged();
      },
      applyPreset: (preset, focus) => {
        this.player.applyPreset(preset, focus);
        this.contextChanged();
      },
      startingPitches: () => this.player.startingPitches(),
      resize: (width) => this.player.resize(width),
    });
    await this.player.start();
  }

  async idle(): Promise<void> {
    await this.player.idle();
  }

  async open(
    score: StudioReference,
    selectedPart: string | null,
    measures?: readonly [number, number],
  ): Promise<boolean> {
    const request = ++this.request;
    this.abort?.abort();
    const abort = new AbortController();
    this.abort = abort;
    this.bridge.setScore(score);
    const args: Record<string, unknown> = {
      repeat: 1,
      count_in_bars: 1,
      ...(measures === undefined ? {} : { measures: [...measures] }),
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
    if (selectedPart !== null) this.player.showFocus(selectedPart);
    const opened = this.player.lastOpenSucceeded() && this.player.stateSnapshot() !== undefined;
    this.contextChanged();
    return opened;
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

  setTempo(factor: number): void {
    this.player.setTempo(factor);
    this.player.commitTempo();
    this.tempoCommitted();
    this.contextChanged();
  }

  snapshot(): StudioPracticeSnapshot | undefined {
    return this.player.stateSnapshot();
  }

  onContextChange(listener: () => void): () => void {
    this.contextListeners.add(listener);
    return () => this.contextListeners.delete(listener);
  }

  /** Called with the speed in percent each time the singer or Kratt settles on a new one. */
  onTempoCommit(listener: (percent: number) => void): () => void {
    this.tempoListeners.add(listener);
    return () => this.tempoListeners.delete(listener);
  }

  /** Puts a remembered speed back; it is not a new choice, so listeners are not told. */
  restoreTempo(percent: number): void {
    this.player.setTempo(percent / 100);
    this.player.commitTempo();
    this.contextChanged();
  }

  async applyAssistantAction(
    action: Extract<ProposedAction, {
      action: "set_playing" | "set_tempo" | "set_loop"
    }>,
  ): Promise<boolean> {
    try {
      switch (action.action) {
        case "set_playing":
          return await this.player.setPlaying(action.params.playing);
        case "set_tempo":
          this.player.setTempo(action.params.factor);
          this.player.commitTempo();
          this.tempoCommitted();
          return true;
        case "set_loop":
          this.player.setLoop(action.params.enabled);
          return true;
      }
    } finally {
      this.contextChanged();
    }
  }

  async restoreAssistantSnapshot(
    snapshot: StudioPracticeSnapshot | undefined,
  ): Promise<void> {
    try {
      await this.player.restoreAssistantSnapshot(snapshot);
    } finally {
      this.contextChanged();
    }
  }

  modelContext(): string {
    return this.bridge.modelContext();
  }

  private tempoCommitted(): void {
    const tempo = this.player.stateSnapshot()?.tempo;
    if (tempo === undefined) return;
    const percent = Math.round(tempo * 100);
    for (const listener of this.tempoListeners) listener(percent);
  }

  private contextChanged(): void {
    for (const listener of this.contextListeners) listener();
  }
}
