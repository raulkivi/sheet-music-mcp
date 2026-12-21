import { describe, expect, it, vi } from "vitest";
import { FakeStudioHost } from "@sheet-music-mcp/ui-kit/studio/FakeStudioHost";
import { fixtureFor } from "@sheet-music-mcp/ui-kit/studio/fixtures";
import { SERVER_IDS } from "@sheet-music-mcp/ui-kit/studio/serverInventory";
import type { AssistantRequest } from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import type { StudioReference } from "@sheet-music-mcp/ui-kit/studio/references";
import type { PreferenceStore, StudioState } from "./model.ts";
import type {
  StudioComparisonPort,
  StudioEditPort,
} from "./studio.ts";
import type {
  ExportRequest,
  DeliverExportOutcome,
  PrepareExportOutcome,
} from "./export.ts";
import { StudioShell, type StudioUi } from "./studio.ts";

class MemoryPreferences implements PreferenceStore {
  value: unknown = undefined;
  saves = 0;
  unavailable = false;

  load() {
    return this.unavailable
      ? ({ status: "unavailable" } as const)
      : this.value === undefined
        ? ({ status: "empty" } as const)
        : ({ status: "loaded", value: this.value } as const);
  }

  save() {
    this.saves += 1;
    return this.unavailable
      ? ({ status: "unavailable" } as const)
      : ({ status: "saved" } as const);
  }
}

class MemoryUi implements StudioUi {
  state: StudioState | undefined;
  controls: Parameters<StudioUi["bind"]>[0] | undefined;
  errors: string[] = [];
  persistence: string[] = [];
  operations: string[] = [];
  preparations: PrepareExportOutcome[] = [];
  deliveries: DeliverExportOutcome[] = [];
  preparationClears = 0;
  prefilled: string[] = [];

  prefillAssistant(text: string): void {
    this.prefilled.push(text);
  }

  bind(controls: NonNullable<MemoryUi["controls"]>): void {
    this.controls = controls;
  }

  render(state: StudioState): void {
    this.state = state;
  }

  showPreferenceError(message: string): void {
    this.errors.push(message);
  }

  showPersistenceStatus(status: "available" | "unavailable"): void {
    this.persistence.push(status);
  }

  showOperationStatus(message: string): void {
    this.operations.push(message);
  }

  showExportPreparation(outcome: PrepareExportOutcome): void {
    this.preparations.push(outcome);
  }

  showExportDelivery(outcome: DeliverExportOutcome): void {
    this.deliveries.push(outcome);
  }

  clearExportPreparation(): void {
    this.preparationClears += 1;
  }
}

class TrackingEditor implements StudioEditPort {
  resets = 0;

  reset(): void {
    this.resets += 1;
  }

  async load(): Promise<boolean> {
    return true;
  }
  setMode(): void {}
  setLayout(): void {}
  edit(): void {}
  toggleHunk(): void {}
  async acceptSelected() {
    return { ok: false as const, code: "INVALID_PARAMETER", message: "not ready" };
  }
}

class ReconcilingComparison implements StudioComparisonPort {
  set = 0;
  compared: StudioReference[] = [];

  async compare(_reference: StudioReference, counterpart: StudioReference) {
    this.compared.push(counterpart);
    return {
      ok: true as const,
      count: 1,
      identical: false,
      filters: [],
    };
  }

  setFilters() {
    this.set += 1;
  }
  select() {}
  clear() {}
}

class TrackingCoach {
  contexts = 0;
  suspended = 0;

  async setContext(): Promise<void> {
    this.contexts += 1;
  }

  async suspendUnavailable(): Promise<void> {
    this.suspended += 1;
  }
}

class TrackingRecognition {
  accepted: StudioReference | undefined;
  starts = 0;
  canceled = 0;
  restores = 0;

  async restore(): Promise<void> {
    this.restores += 1;
  }
  async choose(): Promise<void> {}
  async start(): Promise<void> {
    this.starts += 1;
  }
  async cancel(): Promise<void> {
    this.canceled += 1;
  }
  async rerun(): Promise<void> {}
  select(): void {}
  confirmWarnings(): void {}
  async accept(): Promise<StudioReference | undefined> {
    return this.accepted;
  }
}

interface TrackingPracticeSnapshot {
  mixer: {
    parts: Array<{
      id: string;
      name: string;
      volume: number;
      muted: boolean;
    }>;
    solo: string[];
  };
  tempo: number;
  loop: boolean;
  measures: [number, number] | undefined;
  countInBars: number;
  timbre: "score" | "piano" | "choir" | "organ";
  playing: boolean;
  position: number;
  partGains: Record<string, number>;
  trackId: string;
  duration: number;
}

class TrackingPractice {
  state = {
    mixer: {
      parts: [] as Array<{
        id: string;
        name: string;
        volume: number;
        muted: boolean;
      }>,
      solo: [] as string[],
    },
    tempo: 1,
    loop: false,
    measures: undefined as [number, number] | undefined,
    countInBars: 0,
    timbre: "score" as "score" | "piano" | "choir" | "organ",
    playing: false,
    position: 0,
    partGains: {} as Record<string, number>,
    trackId: "track-1",
    duration: 10,
  };
  applied: readonly unknown[] = [];
  restores = 0;
  opens = 0;
  private readonly listeners = new Set<() => void>();
  readonly tempoListeners = new Set<(percent: number) => void>();
  restoredTempo: number | undefined;

  onTempoCommit(listener: (percent: number) => void): () => void {
    this.tempoListeners.add(listener);
    return () => this.tempoListeners.delete(listener);
  }
  restoreTempo(percent: number): void {
    this.restoredTempo = percent;
  }

  lastOpen: { part: string | null | undefined; measures: unknown } | undefined;

  async open(
    _reference?: StudioReference,
    part?: string | null,
    measures?: readonly [number, number],
  ): Promise<boolean> {
    this.opens += 1;
    this.lastOpen = { part, measures };
    return true;
  }
  audioOptions(): ExportRequest["audio"] {
    return undefined;
  }
  snapshot(): TrackingPracticeSnapshot | undefined {
    return {
      ...this.state,
      mixer: {
        parts: [...this.state.mixer.parts],
        solo: [...this.state.mixer.solo],
      },
      measures: this.state.measures,
    };
  }
  onContextChange(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  notifyContextChange(): void {
    for (const listener of this.listeners) listener();
  }
  async applyAssistantAction(action: never): Promise<boolean> {
    this.applied = [...this.applied, action];
    const candidate = action as {
      action: string;
      params: { factor?: number; enabled?: boolean; playing?: boolean };
    };
    if (candidate.action === "set_tempo") {
      this.state.tempo = candidate.params.factor ?? this.state.tempo;
    }
    if (candidate.action === "set_loop") {
      this.state.loop = candidate.params.enabled ?? this.state.loop;
    }
    if (candidate.action === "set_playing") {
      this.state.playing = candidate.params.playing ?? this.state.playing;
    }
    return true;
  }
  async restoreAssistantSnapshot(
    snapshot: ReturnType<TrackingPractice["snapshot"]> | undefined,
  ): Promise<void> {
    this.restores += 1;
    if (snapshot === undefined) {
      this.state = {
        mixer: { parts: [], solo: [] },
        tempo: 1,
        loop: false,
        measures: undefined,
        countInBars: 0,
        timbre: "score",
        playing: false,
        position: 0,
        partGains: {},
        trackId: "",
        duration: 0,
      };
    } else {
      this.state = structuredClone(snapshot);
    }
  }
}

class RecordingStudioHost extends FakeStudioHost {
  readonly requests: AssistantRequest[] = [];

  override async ask(request: AssistantRequest) {
    this.requests.push(structuredClone(request));
    return super.ask(request);
  }
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

describe("Studio shell host boundary", () => {
  it("preserves active contexts during an unchanged setup recheck", async () => {
    const host = new FakeStudioHost({
      imports: [{ kind: "score", label: "Ave verum" }],
    });
    const ui = new MemoryUi();
    const practice = new TrackingPractice();
    const coach = new TrackingCoach();
    const shell = new StudioShell(
      host,
      new MemoryPreferences(),
      ui,
      undefined,
      undefined,
      practice,
      coach,
    );
    await shell.start();
    await ui.controls!.importScores();
    await ui.controls!.selectScore(ui.state!.transient.library.scores[0]!.id);
    const opens = practice.opens;
    const contexts = coach.contexts;

    await ui.controls!.checkSetup();

    expect(practice.opens).toBe(opens);
    expect(coach.contexts).toBe(contexts);
  });

  it("reopens only recovered capabilities and suspends unavailable pitch", async () => {
    let pitchReady = true;
    let synthReady = true;
    const host = new FakeStudioHost({
      imports: [{ kind: "score", label: "Ave verum" }],
      answers: {
        "synth-mcp/health_check": () => synthReady
          ? {
              id: "synth-ready",
              server: "synth-mcp",
              tool: "health_check",
              data: { status: "ready", checks: [] },
            }
          : {
              failure: {
                code: "SERVER_UNAVAILABLE" as const,
                error: "Synth is offline.",
              },
            },
        "pitch-mcp/health_check": () => pitchReady
          ? {
              id: "pitch-ready",
              server: "pitch-mcp",
              tool: "health_check",
              data: { status: "ready", checks: [] },
            }
          : {
              failure: {
                code: "SERVER_UNAVAILABLE" as const,
                error: "Pitch is offline.",
              },
            },
      },
    });
    const ui = new MemoryUi();
    const practice = new TrackingPractice();
    const coach = new TrackingCoach();
    const shell = new StudioShell(
      host,
      new MemoryPreferences(),
      ui,
      undefined,
      undefined,
      practice,
      coach,
    );
    await shell.start();
    await ui.controls!.importScores();
    await ui.controls!.selectScore(ui.state!.transient.library.scores[0]!.id);
    const opens = practice.opens;
    const contexts = coach.contexts;

    pitchReady = false;
    synthReady = false;
    await ui.controls!.checkSetup();

    expect(coach.suspended).toBe(1);
    expect(practice.opens).toBe(opens);
    expect(coach.contexts).toBe(contexts);

    pitchReady = true;
    await ui.controls!.checkSetup();

    expect(coach.contexts).toBe(contexts + 1);
    expect(practice.opens).toBe(opens);
  });

  it("uses the deterministic StudioHost seam and discovers without simulating workflow success", async () => {
    const host = new FakeStudioHost();
    const preferences = new MemoryPreferences();
    const ui = new MemoryUi();
    const shell = new StudioShell(host, preferences, ui);

    await shell.start();

    expect(host.calls.map((call) => call.method)).toEqual([
      "discover",
      "invoke",
      "invoke",
      "invoke",
      "invoke",
      "invoke",
      "invoke",
    ]);
    expect(host.calls.slice(1).map((call) => call.target))
      .toEqual(expect.arrayContaining(
        SERVER_IDS.map((server) => `${server}/health_check`),
      ));
    expect(ui.state?.transient.connection).toBe("ready");
    expect(ui.state?.transient.capabilities?.servers).toHaveProperty("render-mcp");
    expect(ui.state?.transient.jobs).toEqual({});
    expect(ui.errors).toEqual([]);
  });

  it("requires confirmation and settles an assistant proposal idempotently", async () => {
    const host = new FakeStudioHost({
      imports: [{ kind: "score", label: "Ave verum" }],
      replies: {
        chat: {
          reply: "Try the phrase more slowly.",
          proposals: [{
            id: "slow-practice",
            title: "Slow practice",
            explanation: "Set the practice tempo to 70%.",
            actions: [{ action: "set_tempo", params: { factor: 0.7 } }],
          }],
        },
      },
    });
    const ui = new MemoryUi();
    const practice = new TrackingPractice();
    await new StudioShell(
      host,
      new MemoryPreferences(),
      ui,
      undefined,
      undefined,
      practice,
    ).start();
    await ui.controls!.importScores();
    await ui.controls!.selectScore(ui.state!.transient.library.scores[0]!.id);

    await ui.controls!.sendAssistantMessage("How should I rehearse this?");
    expect(practice.state.tempo).toBe(1);
    await ui.controls!.reviewAssistantProposal("slow-practice");
    expect(ui.state?.transient.dialog).toBe("assistant");
    expect(practice.state.tempo).toBe(1);

    await ui.controls!.confirmAssistantProposal();
    await ui.controls!.confirmAssistantProposal();

    expect(practice.state.tempo).toBe(0.7);
    expect(practice.applied).toHaveLength(1);
    expect(ui.state?.transient.assistant.resolvedProposalIds).toEqual(["slow-practice"]);
    expect(ui.state?.transient.liveMessage).toContain("successful outcomes");
  });

  it("preserves every prior setting when confirmation is rejected", async () => {
    const host = new FakeStudioHost({
      imports: [{ kind: "score", label: "Ave verum" }],
      replies: {
        chat: {
          reply: "Loop the current range.",
          proposals: [{
            id: "loop-current",
            title: "Loop",
            explanation: "Turn loop on.",
            actions: [{ action: "set_loop", params: { enabled: true } }],
          }],
        },
      },
    });
    const ui = new MemoryUi();
    const practice = new TrackingPractice();
    await new StudioShell(
      host,
      new MemoryPreferences(),
      ui,
      undefined,
      undefined,
      practice,
    ).start();
    await ui.controls!.importScores();
    await ui.controls!.selectScore(ui.state!.transient.library.scores[0]!.id);
    await ui.controls!.sendAssistantMessage("Loop this phrase.");
    await ui.controls!.reviewAssistantProposal("loop-current");

    ui.controls!.rejectAssistantProposal();

    expect(practice.state.loop).toBe(false);
    expect(practice.applied).toEqual([]);
    expect(ui.state?.transient.liveMessage).toContain("No Studio settings were changed");
  });

  it("stops after a partial export failure and rolls local settings back", async () => {
    const host = new FakeStudioHost({
      imports: [{ kind: "score", label: "Ave verum" }],
      replies: {
        chat: {
          reply: "Prepare and download a slower practice track.",
          proposals: [{
            id: "slow-audio-export",
            title: "Export a practice track",
            explanation: "Slow the local tempo, prepare audio and deliver it.",
            actions: [
              { action: "set_tempo", params: { factor: 0.6 } },
              { action: "prepare_export", variant: "audio", params: {} },
              { action: "download_export", params: {} },
            ],
          }],
        },
      },
    });
    host.deliver = async () => ({
      ok: false,
      error: {
        code: "UNKNOWN_ERROR",
        error: "The host canceled download delivery.",
        recoverable: true,
      },
    });
    const ui = new MemoryUi();
    const practice = new TrackingPractice();
    await new StudioShell(
      host,
      new MemoryPreferences(),
      ui,
      undefined,
      undefined,
      practice,
    ).start();
    await ui.controls!.importScores();
    await ui.controls!.selectScore(ui.state!.transient.library.scores[0]!.id);
    await ui.controls!.sendAssistantMessage("Export a slower track.");
    await ui.controls!.reviewAssistantProposal("slow-audio-export");

    await ui.controls!.confirmAssistantProposal();

    expect(practice.state.tempo).toBe(1);
    expect(practice.state.loop).toBe(false);
    expect(practice.applied.map((action) => (action as { action: string }).action))
      .toEqual(["set_tempo"]);
    expect(practice.restores).toBe(1);
    expect(ui.state?.transient.liveMessage).toContain("Proposal partially applied (2 of 3");
    expect(ui.state?.transient.liveMessage).toContain("Earlier local settings were restored");
    expect(ui.state?.transient.assistant.resolvedProposalIds)
      .toContain("slow-audio-export");
  });

  it("publishes an assistant-prepared export as the same UI download", async () => {
    const host = new FakeStudioHost({
      imports: [{ kind: "score", label: "Ave verum" }],
      replies: {
        chat: {
          reply: "Prepare and download the score.",
          proposals: [{
            id: "download-score",
            title: "Download score",
            explanation: "Prepare and offer the current MusicXML.",
            actions: [
              { action: "prepare_export", variant: "musicxml", params: {} },
              { action: "download_export", params: {} },
            ],
          }],
        },
      },
    });
    const ui = new MemoryUi();
    await new StudioShell(host, new MemoryPreferences(), ui).start();
    await ui.controls!.importScores();
    await ui.controls!.selectScore(ui.state!.transient.library.scores[0]!.id);
    await ui.controls!.sendAssistantMessage("Download this score.");
    await ui.controls!.reviewAssistantProposal("download-score");

    await ui.controls!.confirmAssistantProposal();
    await ui.controls!.deliverExport();

    expect(ui.preparations.at(-1)).toMatchObject({
      ok: true,
      format: "musicxml",
    });
    expect(ui.deliveries).toHaveLength(2);
    expect(host.calls.filter((call) => call.method === "deliver")).toHaveLength(2);
  });

  it("restores a prior prepared export when a later proposal fails", async () => {
    const host = new FakeStudioHost({
      imports: [{ kind: "score", label: "Ave verum" }],
      replies: {
        chat: {
          reply: "Try a MusicXML export.",
          proposals: [{
            id: "replace-export",
            title: "Replace export",
            explanation: "Slow the score, prepare MusicXML, and download it.",
            actions: [
              { action: "set_tempo", params: { factor: 0.7 } },
              { action: "prepare_export", variant: "musicxml", params: {} },
              { action: "download_export", params: {} },
            ],
          }],
        },
      },
    });
    const deliver = host.deliver.bind(host);
    host.deliver = vi.fn(async (request, options) =>
      request.reference.kind === "score"
        ? {
            ok: false as const,
            error: {
              code: "UNKNOWN_ERROR" as const,
              error: "The proposal download failed.",
              recoverable: false,
            },
          }
        : deliver(request, options)
    );
    const ui = new MemoryUi();
    const practice = new TrackingPractice();
    await new StudioShell(
      host,
      new MemoryPreferences(),
      ui,
      undefined,
      undefined,
      practice,
    ).start();
    await ui.controls!.importScores();
    await ui.controls!.selectScore(ui.state!.transient.library.scores[0]!.id);
    await ui.controls!.prepareExport("pdf");
    const original = ui.preparations.at(-1);
    expect(original).toMatchObject({ ok: true, format: "pdf" });
    if (original === undefined || !original.ok) return;
    await ui.controls!.sendAssistantMessage("Export this score.");
    await ui.controls!.reviewAssistantProposal("replace-export");

    await ui.controls!.confirmAssistantProposal();
    expect(ui.preparations.at(-1)).toEqual(original);

    await ui.controls!.deliverExport();

    expect(host.calls.filter((call) => call.method === "deliver")).toMatchObject([
      { target: original.references[0]!.id },
    ]);
    expect(ui.deliveries).toHaveLength(2);
    expect(ui.deliveries.at(-1)).toMatchObject({ ok: true });
  });

  it("reports exact rollback failure without claiming restored settings", async () => {
    const host = new FakeStudioHost({
      imports: [{ kind: "score", label: "Ave verum" }],
      replies: {
        chat: {
          reply: "Prepare a slower score.",
          proposals: [{
            id: "rollback-failure",
            title: "Slow score",
            explanation: "Slow the track, then fail delivery.",
            actions: [
              { action: "set_tempo", params: { factor: 0.6 } },
              { action: "prepare_export", variant: "audio", params: {} },
              { action: "download_export", params: {} },
            ],
          }],
        },
      },
    });
    host.deliver = async () => ({
      ok: false,
      error: {
        code: "UNKNOWN_ERROR",
        error: "The host canceled download delivery.",
        recoverable: false,
      },
    });
    class FailingRestorePractice extends TrackingPractice {
      override async restoreAssistantSnapshot(
        snapshot: ReturnType<TrackingPractice["snapshot"]> | undefined,
      ): Promise<void> {
        void snapshot;
        throw new Error("audio position 1.25 seconds could not be restored");
      }
    }
    const ui = new MemoryUi();
    const practice = new FailingRestorePractice();
    practice.state.position = 1.25;
    await new StudioShell(
      host,
      new MemoryPreferences(),
      ui,
      undefined,
      undefined,
      practice,
    ).start();
    await ui.controls!.importScores();
    await ui.controls!.selectScore(ui.state!.transient.library.scores[0]!.id);
    await ui.controls!.sendAssistantMessage("Prepare this track.");
    await ui.controls!.reviewAssistantProposal("rollback-failure");

    await ui.controls!.confirmAssistantProposal();

    expect(ui.state?.transient.liveMessage).toContain(
      "audio position 1.25 seconds could not be restored",
    );
    expect(ui.state?.transient.liveMessage).not.toContain(
      "Earlier local settings were restored",
    );
  });

  it("clears a track created from an unprepared assistant checkpoint", async () => {
    const host = new FakeStudioHost({
      imports: [{ kind: "score", label: "Ave verum" }],
      replies: {
        chat: {
          reply: "Start playback and export it.",
          proposals: [{
            id: "clear-created-track",
            title: "Start and export",
            explanation: "Prepare playback, then export the score.",
            actions: [
              {
                action: "set_playing",
                variant: "unprepared",
                params: { playing: true },
              },
              { action: "prepare_export", variant: "musicxml", params: {} },
              { action: "download_export", params: {} },
            ],
          }],
        },
      },
    });
    host.deliver = async () => ({
      ok: false,
      error: {
        code: "UNKNOWN_ERROR",
        error: "Download failed.",
        recoverable: false,
      },
    });
    class UnpreparedPractice {
      present = false;
      playing = false;
      opens = 0;
      async open(): Promise<boolean> {
        this.opens += 1;
        this.present = this.opens > 1;
        return this.present;
      }
      audioOptions() {
        return undefined;
      }
      snapshot() {
        return this.present
          ? {
              mixer: { parts: [], solo: [] },
              tempo: 1,
              loop: false,
              measures: undefined,
              countInBars: 0,
              timbre: "score" as const,
              playing: this.playing,
              position: 0,
              partGains: {},
              trackId: "created-track",
              duration: 10,
            }
          : undefined;
      }
      async applyAssistantAction(action: never): Promise<boolean> {
        this.playing =
          (action as { params: { playing?: boolean } }).params.playing ?? this.playing;
        return true;
      }
      async restoreAssistantSnapshot(
        snapshot: ReturnType<UnpreparedPractice["snapshot"]> | undefined,
      ): Promise<void> {
        this.present = snapshot !== undefined;
        this.playing = snapshot?.playing ?? false;
      }
    }
    const ui = new MemoryUi();
    const practice = new UnpreparedPractice();
    await new StudioShell(
      host,
      new MemoryPreferences(),
      ui,
      undefined,
      undefined,
      practice,
    ).start();
    await ui.controls!.importScores();
    await ui.controls!.selectScore(ui.state!.transient.library.scores[0]!.id);
    await ui.controls!.sendAssistantMessage("Start and export.");
    await ui.controls!.reviewAssistantProposal("clear-created-track");

    await ui.controls!.confirmAssistantProposal();

    expect(practice.present).toBe(false);
    expect(practice.playing).toBe(false);
    expect(ui.state?.transient.liveMessage).toContain(
      "Earlier local settings were restored",
    );
  });

  it("retains a committed edit when its new practice context cannot open", async () => {
    const host = new FakeStudioHost({
      imports: [{
        kind: "score",
        label: "Ave verum",
        content: {
          encoding: "text",
          text: '<score-partwise version="4.0"><part-list><score-part id="P2"><part-name>Alto</part-name></score-part></part-list><part id="P2"><measure number="1"/></part></score-partwise>',
        },
      }],
      replies: {
        chat: {
          reply: "Correct the phrase.",
          proposals: [{
            id: "edit-open-failure",
            title: "Correct phrase",
            explanation: "Apply the confirmed ABC edit.",
            actions: [{
              action: "apply_edit",
              params: { part: "P2", measures: [2, 2], abc: "A2 B2|" },
            }],
          }],
        },
      },
    });
    const edited = host.seed("score", "Ave verum edited");
    class FailingOpenPractice extends TrackingPractice {
      opened: StudioReference[] = [];
      async open(reference?: StudioReference): Promise<boolean> {
        if (reference === undefined) return true;
        this.opened.push(reference);
        return reference.id !== edited.id;
      }
    }
    class ApplyingEditor extends TrackingEditor {
      async applyAssistantProposal() {
        return {
          ok: true as const,
          reference: edited,
          accepted: 1,
          total: 1,
        };
      }
    }
    const ui = new MemoryUi();
    const practice = new FailingOpenPractice();
    await new StudioShell(
      host,
      new MemoryPreferences(),
      ui,
      undefined,
      undefined,
      practice,
      undefined,
      new ApplyingEditor(),
    ).start();
    await ui.controls!.importScores();
    const original = ui.state!.transient.library.scores[0]!;
    await ui.controls!.selectScore(original.id);
    await ui.controls!.sendAssistantMessage("Correct this phrase.");
    await ui.controls!.reviewAssistantProposal("edit-open-failure");

    await ui.controls!.confirmAssistantProposal();

    expect(ui.state?.preferences.activeScore).toEqual(edited);
    expect(ui.state?.transient.liveMessage).toContain(
      "new practice context could not be opened",
    );
    expect(ui.state?.transient.liveMessage).toContain(
      "was retained and selected",
    );
    expect(ui.state?.transient.liveMessage).toContain(
      `reference ${edited.id}`,
    );
    expect(ui.state?.transient.liveMessage).toContain(
      `version ${edited.version}`,
    );
    expect(ui.state?.transient.liveMessage).toContain(
      "Proposal partially applied (1 of 1 actions completed)",
    );
    expect(ui.state?.transient.liveMessage).not.toContain(
      "Proposal not applied (0 of 1 actions completed)",
    );
    expect(practice.opened).toEqual([original, edited]);
    expect(practice.state.trackId).toBe("");

    await ui.controls!.prepareExport("musicxml");
    expect(ui.preparations.at(-1)).toMatchObject({
      ok: true,
      references: [edited],
    });
    await ui.controls!.deliverExport();
    expect(host.calls.filter((call) => call.method === "deliver").at(-1)).toMatchObject({
      target: edited.id,
      outcome: "succeeded",
    });

    await ui.controls!.sendAssistantMessage("What should I do next with this score?");
    expect(host.calls.filter((call) => call.method === "ask").at(-1)).toMatchObject({
      refs: { score: edited.id },
      outcome: "succeeded",
    });
    expect(host.calls.some((call) => call.code === "STALE_REFERENCE")).toBe(false);
  });

  it.each(["absent", "different"] as const)(
    "reopens the checkpoint practice track when the current track is %s",
    async (currentTrack) => {
      const host = new FakeStudioHost({
        imports: [{ kind: "score", label: "Ave verum" }],
        replies: {
          chat: {
            reply: "Slow the track and download it.",
            proposals: [{
              id: `replace-${currentTrack}-track`,
              title: "Replace track",
              explanation: "Change playback, then fail on an unavailable download.",
              actions: [
                { action: "set_tempo", params: { factor: 0.6 } },
                { action: "prepare_export", variant: "musicxml", params: {} },
                { action: "download_export", params: {} },
              ],
            }],
          },
        },
      });
      host.deliver = async () => ({
        ok: false,
        error: {
          code: "UNKNOWN_ERROR",
          error: "The proposal download failed.",
          recoverable: false,
        },
      });
      class ReplacingTrackPractice extends TrackingPractice {
        present = true;
        override async open(
          reference: StudioReference,
          part: string | null,
        ): Promise<boolean> {
          this.present = true;
          this.state.trackId = "track-1";
          return super.open(reference, part);
        }
        override snapshot() {
          return this.present ? super.snapshot() : undefined;
        }
        override async applyAssistantAction(action: never): Promise<boolean> {
          const applied = await super.applyAssistantAction(action);
          if (currentTrack === "absent") {
            this.present = false;
          } else {
            this.state.trackId = "track-2";
          }
          return applied;
        }
        override async restoreAssistantSnapshot(
          snapshot: ReturnType<TrackingPractice["snapshot"]> | undefined,
        ): Promise<void> {
          this.present = snapshot !== undefined;
          await super.restoreAssistantSnapshot(snapshot);
        }
      }
      const ui = new MemoryUi();
      const practice = new ReplacingTrackPractice();
      await new StudioShell(
        host,
        new MemoryPreferences(),
        ui,
        undefined,
        undefined,
        practice,
      ).start();
      await ui.controls!.importScores();
      await ui.controls!.selectScore(ui.state!.transient.library.scores[0]!.id);
      practice.opens = 0;
      await ui.controls!.sendAssistantMessage("Change this track.");
      await ui.controls!.reviewAssistantProposal(`replace-${currentTrack}-track`);

      await ui.controls!.confirmAssistantProposal();

      expect(practice.applied).toHaveLength(1);
      expect(practice.opens).toBe(1);
      expect(practice.state.trackId).toBe("track-1");
      expect(ui.state?.transient.liveMessage).toContain(
        "Earlier local settings were restored",
      );
    },
  );

  it("persists only preferences when shell controls change", async () => {
    const preferences = new MemoryPreferences();
    const ui = new MemoryUi();
    const shell = new StudioShell(new FakeStudioHost(), preferences, ui);
    await shell.start();

    await ui.controls?.selectWorkflow("view");
    await ui.controls?.toggleAssistant();

    expect(preferences.saves).toBe(2);
    expect(ui.state?.preferences).toMatchObject({
      activeWorkflow: "view",
      assistantOpen: false,
    });
    expect(ui.persistence).toEqual(["available", "available", "available"]);
  });

  it("reports unavailable persistence while retaining in-memory interaction", async () => {
    const preferences = new MemoryPreferences();
    preferences.unavailable = true;
    const ui = new MemoryUi();
    const shell = new StudioShell(new FakeStudioHost(), preferences, ui);

    await shell.start();
    await ui.controls?.selectWorkflow("coach");

    expect(ui.state?.preferences.activeWorkflow).toBe("coach");
    expect(preferences.saves).toBe(1);
    expect(ui.persistence).toEqual(["unavailable", "unavailable"]);
  });

  it("rejects malformed stored arrays and objects before rendering", async () => {
    for (const activeWorkflow of [[], { toString: () => "coach" }]) {
      const preferences = new MemoryPreferences();
      preferences.value = {
        format: "kannel-rehearsal-studio-preferences",
        schemaVersion: 2,
        preferences: { activeWorkflow, assistantOpen: true },
      };
      const ui = new MemoryUi();

      await new StudioShell(new FakeStudioHost(), preferences, ui).start();

      expect(ui.errors).toHaveLength(1);
      expect(ui.state?.preferences.activeWorkflow).toBe("practice");
    }
  });

  it("renders host-unavailable state when discovery supplies malformed availability", async () => {
    const host = new FakeStudioHost();
    const capabilities = await host.discover();
    host.discover = async () =>
      ({
        ...capabilities,
        assistant: ["reachable"],
      }) as never;
    const ui = new MemoryUi();

    await new StudioShell(host, new MemoryPreferences(), ui).start();

    expect(ui.state?.transient.connection).toBe("unavailable");
    expect(ui.state?.transient.capabilities).toBeUndefined();
  });

  it("renders host-unavailable state when discovery supplies an extra malformed server", async () => {
    const host = new FakeStudioHost();
    const capabilities = await host.discover();
    host.discover = async () =>
      ({
        ...capabilities,
        servers: { ...capabilities.servers, "unknown-mcp": null },
      }) as never;
    const ui = new MemoryUi();

    await new StudioShell(host, new MemoryPreferences(), ui).start();

    expect(ui.state?.transient.connection).toBe("unavailable");
    expect(ui.state?.transient.capabilities).toBeUndefined();
  });

  it("imports only opaque score references and preserves selection across workflows", async () => {
    const host = new FakeStudioHost({
      imports: [
        {
          kind: "score",
          label: "Ave verum",
          content: { encoding: "text", text: "<score-partwise/>" },
        },
      ],
    });
    const preferences = new MemoryPreferences();
    const ui = new MemoryUi();
    const shell = new StudioShell(host, preferences, ui);
    await shell.start();

    await ui.controls?.importScores();
    const imported = ui.state?.transient.library.scores[0]!;
    await ui.controls?.selectScore(imported.id);
    await ui.controls?.selectPart("P2");
    await ui.controls?.selectWorkflow("view");
    await ui.controls?.selectWorkflow("export");

    expect(host.calls.filter((call) => call.method === "importFiles")).toHaveLength(1);
    expect(ui.state?.preferences).toMatchObject({
      activeScore: imported,
      selectedPart: "P2",
      activeWorkflow: "export",
    });
    expect(ui.state?.preferences.recentScores).toEqual([imported]);
  });

  it("lists kept scores, opens one and forgets deleted ones, saving the preferences", async () => {
    const host = new FakeStudioHost({
      imports: [
        { kind: "score", label: "Ave verum" },
        { kind: "score", label: "Locus iste" },
      ],
    });
    const preferences = new MemoryPreferences();
    const ui = new MemoryUi();
    const editor = new TrackingEditor();
    const shell = new StudioShell(host, preferences, ui, undefined, undefined, undefined, undefined, editor);
    await shell.start();
    const imported = await host.importFiles({ accept: ["score"], multiple: true });
    if (!imported.ok) throw new Error("import failed");
    const [first, second] = imported.references;

    shell.addKeptScores([first!, second!]);
    expect(ui.state!.transient.library.scores.map(({ id }) => id)).toEqual([first!.id, second!.id]);
    expect(ui.state!.preferences.activeScore).toBeNull();

    await shell.openKeptScore(second!);
    expect(ui.state!.preferences.activeScore).toEqual(second);
    const saves = preferences.saves;
    const resets = editor.resets;

    await shell.forgetScores([second!.id]);
    expect(ui.state!.transient.library.scores.map(({ id }) => id)).toEqual([first!.id]);
    expect(ui.state!.preferences.activeScore).toBeNull();
    expect(ui.state!.preferences.recentScores).toEqual([]);
    expect(preferences.saves).toBeGreaterThan(saves);
    expect(editor.resets).toBeGreaterThan(resets);
  });

  it("prepares and delivers audio through the Task 5 synthesis adapter", async () => {
    const host = new FakeStudioHost({
      imports: [{ kind: "score", label: "Ave verum" }],
    });
    const ui = new MemoryUi();
    const shell = new StudioShell(host, new MemoryPreferences(), ui);
    await shell.start();
    await ui.controls?.importScores();
    await ui.controls?.selectScore(ui.state!.transient.library.scores[0]!.id);

    await ui.controls?.prepareExport("audio");
    await ui.controls?.deliverExport();

    expect(ui.preparations.at(-1)).toMatchObject({
      ok: true,
      format: "audio",
    });
    expect(host.calls
      .filter((call) => call.method === "invoke" && !call.target.endsWith("/health_check"))
      .map((call) => call.target)).toEqual([
      "synth-mcp/synthesize",
    ]);
    expect(host.calls.filter((call) => call.method === "deliver")).toHaveLength(1);
  });

  it("prepares and delivers a selected MusicXML reference with no path", async () => {
    const host = new FakeStudioHost({
      imports: [{ kind: "score", label: "Ave verum" }],
    });
    const ui = new MemoryUi();
    await new StudioShell(host, new MemoryPreferences(), ui).start();
    await ui.controls?.importScores();
    await ui.controls?.selectScore(ui.state!.transient.library.scores[0]!.id);

    await ui.controls?.prepareExport("musicxml");
    await ui.controls?.deliverExport();

    expect(ui.preparations.at(-1)).toMatchObject({ ok: true, format: "musicxml" });
    expect(ui.deliveries.at(-1)).toMatchObject({ ok: true, state: "succeeded" });
    expect(host.calls.filter((call) => call.method === "deliver")).toHaveLength(1);
    expect(JSON.stringify(host.calls)).not.toMatch(/musicxml_path|\/home\//);
  });

  it("opens Practice only after recognition explicitly returns an accepted score", async () => {
    const host = new FakeStudioHost();
    const recognized = host.seed("score", "Recognized score");
    const recognition = new TrackingRecognition();
    const ui = new MemoryUi();
    const practiceOpen = vi.fn(async () => true);
    const shell = new StudioShell(
      host,
      new MemoryPreferences(),
      ui,
      undefined,
      undefined,
      { open: practiceOpen, audioOptions: () => undefined },
      undefined,
      undefined,
      undefined,
      recognition,
    );
    await shell.start();

    await ui.controls?.acceptRecognition();
    expect(ui.state?.preferences.activeScore).toBeNull();
    expect(practiceOpen).not.toHaveBeenCalled();

    recognition.accepted = recognized;
    await ui.controls?.acceptRecognition();

    expect(ui.state?.preferences.activeScore).toEqual(recognized);
    expect(ui.state?.preferences.activeWorkflow).toBe("practice");
    expect(practiceOpen).toHaveBeenCalledWith(recognized, null);
  });

  it("does not publish Practice when an acceptance finishes after a rerun", async () => {
    const host = new FakeStudioHost();
    const recognized = host.seed("score", "Recognized score");
    const recognition = new TrackingRecognition();
    const accepted = deferred<StudioReference | undefined>();
    recognition.accept = vi.fn(() => accepted.promise);
    const ui = new MemoryUi();
    const practiceOpen = vi.fn(async () => true);
    await new StudioShell(
      host,
      new MemoryPreferences(),
      ui,
      undefined,
      undefined,
      { open: practiceOpen, audioOptions: () => undefined },
      undefined,
      undefined,
      undefined,
      recognition,
    ).start();

    const accepting = ui.controls!.acceptRecognition();
    await Promise.resolve();
    await ui.controls!.rerunRecognition();
    accepted.resolve(recognized);
    await accepting;

    expect(ui.state?.preferences.activeScore).toBeNull();
    expect(practiceOpen).not.toHaveBeenCalled();
  });

  it.each(["score", "mode"] as const)(
    "does not publish recognition after the %s changes",
    async (change) => {
      const host = new FakeStudioHost({
        imports: [
          { kind: "score", label: "Score A" },
          { kind: "score", label: "Score B" },
        ],
      });
      const recognized = host.seed("score", "Recognized score");
      const recognition = new TrackingRecognition();
      const accepted = deferred<StudioReference | undefined>();
      recognition.accept = vi.fn(() => accepted.promise);
      const ui = new MemoryUi();
      const practiceOpen = vi.fn(async () => true);
      await new StudioShell(
        host,
        new MemoryPreferences(),
        ui,
        undefined,
        undefined,
        { open: practiceOpen, audioOptions: () => undefined },
        undefined,
        undefined,
        undefined,
        recognition,
      ).start();
      await ui.controls!.importScores();
      const [scoreA, scoreB] = ui.state!.transient.library.scores;
      await ui.controls!.selectScore(scoreA!.id);
      practiceOpen.mockClear();

      const accepting = ui.controls!.acceptRecognition();
      await Promise.resolve();
      if (change === "score") {
        await ui.controls!.selectScore(scoreB!.id);
      } else {
        await ui.controls!.selectWorkflow("view");
      }
      accepted.resolve(recognized);
      await accepting;

      expect(ui.state?.preferences.activeScore?.id).toBe(
        change === "score" ? scoreB!.id : scoreA!.id,
      );
      expect(ui.state?.preferences.activeWorkflow).toBe(
        change === "mode" ? "view" : "practice",
      );
      expect(practiceOpen).not.toHaveBeenCalledWith(recognized, null);
    },
  );

  it.each(["score", "part", "counterpart", "format"] as const)(
    "discards a late export completion after the %s changes",
    async (change) => {
      const pending = deferred<NonNullable<ReturnType<typeof fixtureFor>>>();
      const host = new FakeStudioHost({
        imports: [
          { kind: "score", label: "Score A" },
          { kind: "score", label: "Score B" },
        ],
        answers: {
          "render-mcp/get_pdf": () => pending.promise,
        },
      });
      const ui = new MemoryUi();
      await new StudioShell(host, new MemoryPreferences(), ui).start();
      await ui.controls?.importScores();
      const [scoreA, scoreB] = ui.state!.transient.library.scores;
      await ui.controls?.selectScore(scoreA!.id);

      const preparing = ui.controls!.prepareExport("pdf");
      await Promise.resolve();
      if (change === "score") await ui.controls!.selectScore(scoreB!.id);
      if (change === "part") await ui.controls!.selectPart("P1");
      if (change === "counterpart") await ui.controls!.selectCounterpart(scoreB!.id);
      if (change === "format") ui.controls!.selectExportFormat("musicxml");

      pending.resolve(fixtureFor("render-mcp", "get_pdf")!);
      await preparing;
      await ui.controls!.deliverExport();

      expect(ui.preparations).toEqual([]);
      expect(ui.deliveries).toEqual([]);
      expect(host.calls.filter((call) => call.method === "deliver")).toEqual([]);
      expect(ui.operations.at(-1)).toContain("No export is ready");
    },
  );

  it("keeps only the newest preparation when requests race", async () => {
    const pending = deferred<NonNullable<ReturnType<typeof fixtureFor>>>();
    const host = new FakeStudioHost({
      imports: [{ kind: "score", label: "Score A" }],
      answers: {
        "render-mcp/get_pdf": () => pending.promise,
      },
    });
    const ui = new MemoryUi();
    await new StudioShell(host, new MemoryPreferences(), ui).start();
    await ui.controls?.importScores();
    const score = ui.state!.transient.library.scores[0]!;
    await ui.controls?.selectScore(score.id);

    const first = ui.controls!.prepareExport("pdf");
    await Promise.resolve();
    await ui.controls!.prepareExport("musicxml");
    pending.resolve(fixtureFor("render-mcp", "get_pdf")!);
    await first;
    await ui.controls!.deliverExport();

    expect(ui.preparations).toHaveLength(1);
    expect(ui.preparations[0]).toMatchObject({ ok: true, format: "musicxml" });
    expect(host.calls.filter((call) => call.method === "deliver").map((call) => call.target)).toEqual([
      score.id,
    ]);
  });

  it("clears prepared export when a practice context change supersedes it", async () => {
    const host = new FakeStudioHost({
      imports: [{ kind: "score", label: "Ave verum" }],
    });
    const ui = new MemoryUi();
    const practice = new TrackingPractice();
    await new StudioShell(
      host,
      new MemoryPreferences(),
      ui,
      undefined,
      undefined,
      practice,
    ).start();
    await ui.controls!.importScores();
    await ui.controls!.selectScore(ui.state!.transient.library.scores[0]!.id);
    await ui.controls!.prepareExport("musicxml");

    practice.state.tempo = 0.8;
    practice.notifyContextChange();
    await ui.controls!.deliverExport();

    expect(ui.operations.at(-1)).toContain("No export is ready");
    expect(host.calls.filter((call) => call.method === "deliver")).toEqual([]);
  });

  it("versions every action-relevant Studio context component", async () => {
    const host = new RecordingStudioHost({
      imports: [{ kind: "score", label: "Ave verum" }],
    });
    const ui = new MemoryUi();
    const practice = new TrackingPractice();
    let evidenceSummary = "Coach has no finding yet.";
    let editorContext = { revision: 1, status: "idle" };
    let comparisonContext = { status: "idle", selected: undefined as number | undefined };
    class ContextEditor extends TrackingEditor {
      assistantContext(): unknown {
        return editorContext;
      }
    }
    const editor = new ContextEditor();
    const comparison: StudioComparisonPort & { assistantContext(): unknown } = {
      compare: async () => ({
        ok: true as const,
        count: 0,
        identical: true,
        filters: [],
      }),
      setFilters() {},
      select() {},
      clear() {},
      assistantEvidence: () => ({
        summary: evidenceSummary,
        references: ui.state?.preferences.activeScore === null ||
            ui.state?.preferences.activeScore === undefined
          ? []
          : [ui.state.preferences.activeScore],
      }),
      assistantContext: () => comparisonContext,
    };
    await new StudioShell(
      host,
      new MemoryPreferences(),
      ui,
      undefined,
      undefined,
      practice,
      comparison,
      editor,
      comparison,
    ).start();
    await ui.controls!.importScores();
    await ui.controls!.selectScore(ui.state!.transient.library.scores[0]!.id);

    const ask = async () => {
      await ui.controls!.sendAssistantMessage("Read the current context.");
      return host.requests.at(-1)!.contextVersion;
    };
    let previous = await ask();
    practice.state.position = 3.5;
    expect(await ask()).toBe(previous);
    const mutations: Array<[string, () => void | Promise<void>]> = [
      ["mixer and gains", () => {
        practice.state.mixer.parts = [{
          id: "P1",
          name: "Soprano",
          volume: 1.4,
          muted: false,
        }];
        practice.state.partGains = { P1: 1.4 };
      }],
      ["playing", () => { practice.state.playing = true; }],
      ["track identity", () => { practice.state.trackId = "track-2"; }],
      ["tempo", () => { practice.state.tempo = 0.65; }],
      ["loop", () => { practice.state.loop = true; }],
      ["count-in", () => { practice.state.countInBars = 2; }],
      ["timbre", () => { practice.state.timbre = "choir"; }],
      ["measures", () => { practice.state.measures = [3, 4]; }],
      ["evidence generation", () => {
        evidenceSummary = "Soprano, bar 3: sharp 18 cents, 90% confidence";
      }],
      ["edit context", () => {
        editorContext = { revision: 2, status: "ready" };
      }],
      ["comparison context", () => {
        comparisonContext = { status: "ready", selected: 1 };
      }],
      ["export format", () => ui.controls!.selectExportFormat("musicxml")],
      ["prepared export", () => ui.controls!.prepareExport("musicxml")],
      ["selected part", () => ui.controls!.selectPart("P2")],
    ];
    for (const [label, mutate] of mutations) {
      await mutate();
      const current = await ask();
      expect(current, label).not.toBe(previous);
      previous = current;
    }
  });

  it("keeps a playing proposal valid while playback position advances", async () => {
    const host = new FakeStudioHost({
      imports: [{ kind: "score", label: "Ave verum" }],
      replies: {
        chat: {
          reply: "Start playback.",
          proposals: [{
            id: "start-playing",
            title: "Start playback",
            explanation: "Play the prepared practice track.",
            actions: [{
              action: "set_playing",
              variant: "prepared",
              params: { playing: true },
            }],
          }],
        },
      },
    });
    const ui = new MemoryUi();
    const practice = new TrackingPractice();
    await new StudioShell(
      host,
      new MemoryPreferences(),
      ui,
      undefined,
      undefined,
      practice,
    ).start();
    await ui.controls!.importScores();
    await ui.controls!.selectScore(ui.state!.transient.library.scores[0]!.id);
    await ui.controls!.sendAssistantMessage("Start playback.");
    await ui.controls!.reviewAssistantProposal("start-playing");

    practice.state.position = 4.25;
    await ui.controls!.confirmAssistantProposal();

    expect(practice.state.playing).toBe(true);
    expect(ui.state?.transient.liveMessage).toContain("successful outcomes");
    expect(ui.state?.transient.assistant.resolvedProposalIds).toContain("start-playing");
  });

  it("does not open a score in later workflow adapters after a newer score wins", async () => {
    const viewer = deferred<boolean>();
    const host = new FakeStudioHost({
      imports: [
        { kind: "score", label: "Score A" },
        { kind: "score", label: "Score B" },
      ],
    });
    const ui = new MemoryUi();
    let pendingId = "";
    const scoreOpen = vi.fn((reference: StudioReference) =>
      reference.id === pendingId ? viewer.promise : Promise.resolve(true)
    );
    const score = {
      open: scoreOpen,
      setPartFilter: () => true,
      next: () => {},
      prev: () => {},
      zoomIn: () => {},
      zoomOut: () => {},
      resize: () => {},
      filteredMusicXml: () => undefined,
    };
    const practiceOpen = vi.fn(
      (_reference: StudioReference, _part: string | null) => Promise.resolve(true),
    );
    const practice = { open: practiceOpen, audioOptions: () => undefined };
    const coachContext = vi.fn(
      (_reference: StudioReference, _part: string | null) => Promise.resolve(),
    );
    await new StudioShell(
      host,
      new MemoryPreferences(),
      ui,
      score,
      undefined,
      practice,
      { setContext: coachContext },
    ).start();
    await ui.controls?.importScores();
    const [scoreA, scoreB] = ui.state!.transient.library.scores;
    pendingId = scoreA!.id;

    const oldSelection = ui.controls!.selectScore(scoreA!.id);
    await vi.waitFor(() => expect(scoreOpen).toHaveBeenCalledTimes(1));
    await ui.controls!.selectScore(scoreB!.id);
    viewer.resolve(true);
    await oldSelection;

    expect(practiceOpen).toHaveBeenCalledTimes(1);
    expect(practiceOpen.mock.calls[0]?.[0].id).toBe(scoreB!.id);
    expect(coachContext).toHaveBeenCalledTimes(1);
    expect(coachContext.mock.calls[0]?.[0].id).toBe(scoreB!.id);
  });

  it("does not send a stale part to the coach after its practice open finishes late", async () => {
    const oldPart = deferred<boolean>();
    const host = new FakeStudioHost({
      imports: [{ kind: "score", label: "Score A" }],
    });
    const ui = new MemoryUi();
    const score = {
      open: vi.fn(() => Promise.resolve(true)),
      setPartFilter: () => true,
      next: () => {},
      prev: () => {},
      zoomIn: () => {},
      zoomOut: () => {},
      resize: () => {},
      filteredMusicXml: () => undefined,
    };
    const practiceOpen = vi.fn(
      (_reference: StudioReference, part: string | null) =>
        part === "P1" ? oldPart.promise : Promise.resolve(true),
    );
    const coachContext = vi.fn(
      (_reference: StudioReference, _part: string | null) => Promise.resolve(),
    );
    await new StudioShell(
      host,
      new MemoryPreferences(),
      ui,
      score,
      undefined,
      { open: practiceOpen, audioOptions: () => undefined },
      { setContext: coachContext },
    ).start();
    await ui.controls?.importScores();
    await ui.controls?.selectScore(ui.state!.transient.library.scores[0]!.id);
    coachContext.mockClear();

    const stale = ui.controls!.selectPart("P1");
    await vi.waitFor(() => expect(practiceOpen).toHaveBeenCalledTimes(2));
    await ui.controls!.selectPart("P2");
    oldPart.resolve(true);
    await stale;

    expect(coachContext).toHaveBeenCalledTimes(1);
    expect(coachContext.mock.calls[0]?.[1]).toBe("P2");
  });

  it.each(["score", "practice"] as const)(
    "does not let a restored score overwrite a newer selection after %s opens",
    async (blocked) => {
      const restored = deferred<boolean>();
      const host = new FakeStudioHost();
      const scoreA = host.seed("score", "Score A");
      const scoreB = host.seed("score", "Score B");
      const preferences = new MemoryPreferences();
      preferences.value = {
        format: "kannel-rehearsal-studio-preferences",
        schemaVersion: 3,
        preferences: {
          activeWorkflow: "practice",
          assistantOpen: true,
          activeScore: scoreA,
          recentScores: [scoreA, scoreB],
          selectedPart: "P1",
        },
      };
      const ui = new MemoryUi();
      const scoreOpen = vi.fn((reference: StudioReference) =>
        blocked === "score" && reference.id === scoreA.id
          ? restored.promise
          : Promise.resolve(true)
      );
      const practiceOpen = vi.fn(
        (reference: StudioReference, _part: string | null) =>
          blocked === "practice" && reference.id === scoreA.id
            ? restored.promise
            : Promise.resolve(true),
      );
      const coachContext = vi.fn(
        (_reference: StudioReference, _part: string | null) => Promise.resolve(),
      );
      const starting = new StudioShell(
        host,
        preferences,
        ui,
        {
          open: scoreOpen,
          setPartFilter: () => true,
          next: () => {},
          prev: () => {},
          zoomIn: () => {},
          zoomOut: () => {},
          resize: () => {},
          filteredMusicXml: () => undefined,
        },
        undefined,
        { open: practiceOpen, audioOptions: () => undefined },
        { setContext: coachContext },
      ).start();
      await vi.waitFor(() => {
        const blockedOpen = blocked === "score" ? scoreOpen : practiceOpen;
        expect(blockedOpen).toHaveBeenCalledWith(scoreA, "P1");
      });

      await ui.controls!.selectScore(scoreB.id);
      restored.resolve(true);
      await starting;

      expect(practiceOpen.mock.calls.map((call) => call[0].id)).toEqual(
        blocked === "score" ? [scoreB.id] : [scoreA.id, scoreB.id],
      );
      expect(coachContext).toHaveBeenCalledTimes(1);
      expect(coachContext).toHaveBeenCalledWith(scoreB, null);
      expect(ui.state?.preferences.activeScore).toEqual(scoreB);
    },
  );

  it("resets editor state whenever the active score changes", async () => {
    const host = new FakeStudioHost({
      imports: [
        { kind: "score", label: "Score A" },
        { kind: "score", label: "Score B" },
      ],
    });
    const ui = new MemoryUi();
    const editor = new TrackingEditor();
    await new StudioShell(
      host,
      new MemoryPreferences(),
      ui,
      undefined,
      undefined,
      undefined,
      undefined,
      editor,
    ).start();
    await ui.controls!.importScores();
    const [first, second] = ui.state!.transient.library.scores;

    await ui.controls!.selectScore(first!.id);
    await ui.controls!.selectScore(second!.id);

    expect(editor.resets).toBe(2);
  });

  it("persists comparison filters reconciled against a new result", async () => {
    const host = new FakeStudioHost({
      imports: [
        { kind: "score", label: "Score A" },
        { kind: "score", label: "Score B" },
      ],
    });
    const preferences = new MemoryPreferences();
    const ui = new MemoryUi();
    const comparison = new ReconcilingComparison();
    const shell = new StudioShell(
      host,
      preferences,
      ui,
      undefined,
      undefined,
      undefined,
      comparison,
    );
    await shell.start({ comparisonFilters: ["DELETION"] });
    await ui.controls!.importScores();
    const [reference, counterpart] = ui.state!.transient.library.scores;
    await ui.controls!.selectScore(reference!.id);
    await ui.controls!.selectCounterpart(counterpart!.id);

    await ui.controls!.runComparison();

    expect(ui.state?.preferences.comparisonFilters).toEqual([]);
    expect(preferences.saves).toBe(2);
  });

  it("opens Practice at a bar range and resolves the part name to the active part", async () => {
    const host = new FakeStudioHost({ imports: [{ kind: "score", label: "Score A" }] });
    const ui = new MemoryUi();
    const practice = new TrackingPractice();
    const score = {
      open: async () => true,
      setPartFilter: () => true,
      next() {},
      prev() {},
      zoomIn() {},
      zoomOut() {},
      resize() {},
      filteredMusicXml: () => undefined,
      partIdForName: (name: string) => (name === "Alto" ? "P2" : undefined),
    };
    await new StudioShell(host, new MemoryPreferences(), ui, score, undefined, practice).start();
    await ui.controls!.importScores();
    await ui.controls!.selectScore(ui.state!.transient.library.scores[0]!.id);

    await ui.controls!.selectWorkflow("practice", { measures: [3, 4], partName: "Alto" });

    expect(ui.state?.preferences.activeWorkflow).toBe("practice");
    expect(ui.state?.preferences.selectedPart).toBe("P2");
    expect(practice.lastOpen).toEqual({ part: "P2", measures: [3, 4] });
  });

  it("keeps the active part when the hand-off names an unknown part", async () => {
    const host = new FakeStudioHost({ imports: [{ kind: "score", label: "Score A" }] });
    const ui = new MemoryUi();
    const practice = new TrackingPractice();
    await new StudioShell(host, new MemoryPreferences(), ui, undefined, undefined, practice).start();
    await ui.controls!.importScores();
    await ui.controls!.selectScore(ui.state!.transient.library.scores[0]!.id);

    await ui.controls!.selectWorkflow("practice", { measures: [2, 2], partName: "Nobody" });

    expect(ui.state?.preferences.selectedPart).toBeNull();
    expect(practice.lastOpen).toEqual({ part: null, measures: [2, 2] });
  });

  it("opens Compare with the given counterpart and runs the comparison", async () => {
    const host = new FakeStudioHost({
      imports: [{ kind: "score", label: "Score A" }, { kind: "score", label: "Score B" }],
    });
    const ui = new MemoryUi();
    const comparison = new ReconcilingComparison();
    await new StudioShell(
      host, new MemoryPreferences(), ui, undefined, undefined, undefined, comparison,
    ).start();
    await ui.controls!.importScores();
    const [first, second] = ui.state!.transient.library.scores;
    await ui.controls!.selectScore(second!.id);

    await ui.controls!.selectWorkflow("compare", { counterpart: first, compare: true });

    expect(ui.state?.preferences.activeWorkflow).toBe("compare");
    expect(ui.state?.transient.library.counterpart?.id).toBe(first!.id);
    expect(comparison.compared.map((item) => item.id)).toEqual([first!.id]);
  });
});

describe("Studio context (part and bars)", () => {
  const PARTS = [
    { id: "P1", name: "Soprano" },
    { id: "P2", name: "Alto" },
  ];

  function scorePort(outline: { parts: { id: string; name: string }[]; bars: [number, number] | null }) {
    return {
      open: async () => true,
      setPartFilter: () => true,
      next() {},
      prev() {},
      zoomIn() {},
      zoomOut() {},
      resize() {},
      filteredMusicXml: () => undefined,
      partIdForName: (name: string) => PARTS.find((part) => part.name === name)?.id,
      outline: () => outline,
    };
  }

  class ContextCoach {
    calls: Array<{ part: string | null; measures: readonly [number, number] | undefined }> = [];
    async setContext(_reference: StudioReference, part: string | null, measures?: readonly [number, number]) {
      this.calls.push({ part, measures });
    }
  }

  async function started(
    options: {
      parts?: typeof PARTS;
      bars?: [number, number] | null;
      stored?: unknown;
      exports?: ConstructorParameters<typeof StudioShell>[4];
      practice?: TrackingPractice;
    } = {},
  ) {
    const host = new FakeStudioHost({ imports: [{ kind: "score", label: "Ave verum" }] });
    const ui = new MemoryUi();
    const preferences = new MemoryPreferences();
    preferences.value = options.stored;
    const practice = options.practice ?? new TrackingPractice();
    const coach = new ContextCoach();
    const editor = new TrackingEditor();
    const load = vi.spyOn(editor, "load");
    const shell = new StudioShell(
      host,
      preferences,
      ui,
      scorePort({ parts: options.parts ?? PARTS, bars: options.bars === undefined ? [1, 4] : options.bars }),
      options.exports,
      practice,
      coach,
      editor,
    );
    await shell.start();
    await ui.controls!.importScores();
    await ui.controls!.selectScore(ui.state!.transient.library.scores[0]!.id);
    return { ui, practice, coach, load, preferences, host, shell };
  }

  it("selectBars reopens practice and coach once and rejects bars outside the score", async () => {
    const { ui, practice, coach } = await started();
    await ui.controls!.selectBars([2, 3]);
    expect(practice.lastOpen).toEqual({ part: null, measures: [2, 3] });
    expect(coach.calls.at(-1)).toEqual({ part: null, measures: [2, 3] });
    expect(ui.state?.preferences.selectedBars).toEqual([2, 3]);

    const opens = practice.opens;
    await ui.controls!.selectBars([2, 3]);
    expect(practice.opens).toBe(opens);

    await ui.controls!.selectBars([9, 12]);
    expect(practice.opens).toBe(opens);
    expect(ui.operations.at(-1)).toBe("Bars 9 to 12 are not in this score. It has bars 1 to 4.");
  });

  it("remembers the tempo and take per score and Continue restores part, bars and tempo", async () => {
    const { ui, practice } = await started();
    const id = ui.state!.preferences.activeScore!.id;
    await ui.controls!.selectPart("P2");
    await ui.controls!.selectBars([2, 3]);
    for (const listener of practice.tempoListeners) listener(80);
    expect(ui.state?.preferences.resume).toEqual([
      { scoreId: id, part: "P2", partName: "Alto", bars: [2, 3], tempo: 80, takeOnPitch: null },
    ]);

    await ui.controls!.selectWorkflow("library");
    expect(practice.restoredTempo).toBeUndefined();

    await ui.controls!.continueScore(id);

    expect(ui.state?.preferences).toMatchObject({
      activeWorkflow: "practice",
      selectedPart: "P2",
      selectedBars: [2, 3],
    });
    expect(practice.lastOpen).toEqual({ part: "P2", measures: [2, 3] });
    expect(practice.restoredTempo).toBe(80);
  });

  it("Continue opens a score that is not active yet", async () => {
    const { ui, practice } = await started();
    const id = ui.state!.preferences.activeScore!.id;
    await ui.controls!.selectPart("P2");
    for (const listener of practice.tempoListeners) listener(70);
    await ui.controls!.importScores();
    const other = ui.state!.transient.library.scores.find((score) => score.id !== id)!;
    await ui.controls!.selectScore(other.id);
    expect(ui.state?.preferences.selectedPart).toBeNull();

    await ui.controls!.continueScore(id);

    expect(ui.state?.preferences.activeScore?.id).toBe(id);
    expect(ui.state?.preferences.selectedPart).toBe("P2");
    expect(practice.restoredTempo).toBe(70);
  });

  it("askKratt opens a closed assistant once and offers the question", async () => {
    const { ui, shell } = await started({ stored: undefined });
    expect(ui.state!.preferences.assistantOpen).toBe(true);
    await ui.controls!.toggleAssistant();
    expect(ui.state!.preferences.assistantOpen).toBe(false);

    await shell.askKratt("How do I fix bar 3?");
    expect(ui.state!.preferences.assistantOpen).toBe(true);
    await shell.askKratt("Again?");
    expect(ui.state!.preferences.assistantOpen).toBe(true);
    expect(ui.prefilled).toEqual(["How do I fix bar 3?", "Again?"]);
  });

  it("a hand-off sets the part and bars before opening the workflow", async () => {
    const { ui, practice } = await started();
    await ui.controls!.selectWorkflow("practice", { measures: [4, 4], partName: "Alto" });
    expect(ui.state?.preferences).toMatchObject({ activeWorkflow: "practice", selectedPart: "P2", selectedBars: [4, 4] });
    expect(practice.lastOpen).toEqual({ part: "P2", measures: [4, 4] });
  });

  it("loadEdit needs a part and falls back to the score's bar range", async () => {
    const { ui, load } = await started();
    await ui.controls!.loadEdit();
    expect(load).not.toHaveBeenCalled();
    expect(ui.operations.at(-1)).toBe("Choose your part above to load ABC.");

    await ui.controls!.selectPart("P2");
    await ui.controls!.loadEdit();
    expect(load).toHaveBeenCalledWith(expect.anything(), "P2", [1, 4]);

    await ui.controls!.selectBars([2, 3]);
    await ui.controls!.loadEdit();
    expect(load).toHaveBeenLastCalledWith(expect.anything(), "P2", [2, 3]);
  });

  it("loadEdit explains a score without bar numbers", async () => {
    const { ui, load } = await started({ bars: null });
    await ui.controls!.selectPart("P2");
    await ui.controls!.loadEdit();
    expect(load).not.toHaveBeenCalled();
    expect(ui.operations.at(-1)).toBe("This score has no bar numbers to load.");
  });

  it("selects the only part of a single-part score", async () => {
    const { ui, practice, coach } = await started({ parts: [PARTS[0]!] });
    expect(ui.state?.preferences.selectedPart).toBe("P1");
    expect(practice.lastOpen?.part).toBe("P1");
    expect(coach.calls.at(-1)?.part).toBe("P1");
  });

  it("exports practice audio over the context bars", async () => {
    const captured: Array<{ audio?: { measures: unknown } }> = [];
    const exports = {
      invalidate() {},
      prepare: async (request: { audio?: { measures: unknown } }) => {
        captured.push(request);
        return { ok: false, state: "failed", error: { code: "X", error: "stub", recoverable: false } };
      },
    } as unknown as ConstructorParameters<typeof StudioShell>[4];
    class AudioPractice extends TrackingPractice {
      override audioOptions() {
        return {
          tempo: 1, partGains: {}, countInBars: 0, timbre: "score" as const, loop: false,
          measures: undefined as [number, number] | undefined,
        };
      }
    }
    const { ui } = await started({ exports, practice: new AudioPractice() });
    await ui.controls!.selectBars([2, 3]);
    await ui.controls!.prepareExport("audio");
    expect(captured.at(-1)?.audio?.measures).toEqual([2, 3]);
  });

  it("restores the checkpoint bars when an assistant action fails", async () => {
    const host = new FakeStudioHost({
      imports: [{ kind: "score", label: "Ave verum" }],
      replies: {
        chat: {
          reply: "Prepare a slower score.",
          proposals: [{
            id: "bars-rollback",
            title: "Slow score",
            explanation: "Slow the track, then fail delivery.",
            actions: [
              { action: "set_tempo", params: { factor: 0.6 } },
              { action: "prepare_export", variant: "audio", params: {} },
              { action: "download_export", params: {} },
            ],
          }],
        },
      },
    });
    host.deliver = async () => ({
      ok: false,
      error: { code: "UNKNOWN_ERROR", error: "The host canceled download delivery.", recoverable: false },
    });
    const ui = new MemoryUi();
    class BarMovingPractice extends TrackingPractice {
      override async applyAssistantAction(action: never): Promise<boolean> {
        await ui.controls!.selectBars([2, 3]);
        return super.applyAssistantAction(action);
      }
    }
    const practice = new BarMovingPractice();
    const coach = new ContextCoach();
    await new StudioShell(host, new MemoryPreferences(), ui, scorePort({ parts: PARTS, bars: [1, 4] }), undefined, practice, coach).start();
    await ui.controls!.importScores();
    await ui.controls!.selectScore(ui.state!.transient.library.scores[0]!.id);
    await ui.controls!.sendAssistantMessage("Prepare this track.");
    await ui.controls!.reviewAssistantProposal("bars-rollback");
    await ui.controls!.confirmAssistantProposal();

    expect(ui.state?.preferences.selectedBars).toBeNull();
    expect(practice.lastOpen?.measures).toBeUndefined();
    expect(coach.calls.at(-1)?.measures).toBeUndefined();
  });

  it("reopens practice with the stored bars", async () => {
    const host = new FakeStudioHost({ imports: [{ kind: "score", label: "Ave verum" }] });
    const reference = host.seed("score", "Ave verum");
    const practice = new TrackingPractice();
    const preferences = new MemoryPreferences();
    preferences.value = {
      format: "kannel-rehearsal-studio-preferences",
      schemaVersion: 5,
      preferences: {
        activeWorkflow: "practice",
        assistantOpen: true,
        activeScore: reference,
        recentScores: [reference],
        selectedPart: "P2",
        selectedBars: [2, 3],
        comparisonFilters: [],
      },
    };
    const ui = new MemoryUi();
    await new StudioShell(host, preferences, ui, scorePort({ parts: PARTS, bars: [1, 4] }), undefined, practice).start();
    expect(practice.lastOpen).toEqual({ part: "P2", measures: [2, 3] });
  });
});
