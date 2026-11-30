import { describe, expect, it, vi } from "vitest";
import { FakeStudioHost } from "@sheet-music-mcp/ui-kit/studio/FakeStudioHost";
import { fixtureFor } from "@sheet-music-mcp/ui-kit/studio/fixtures";
import type { StudioReference } from "@sheet-music-mcp/ui-kit/studio/references";
import type { PreferenceStore, StudioState } from "./model.ts";
import type {
  StudioComparisonPort,
  StudioEditPort,
} from "./studio.ts";
import type {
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

  async compare() {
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

class TrackingPractice {
  state = {
    mixer: { parts: [], solo: [] },
    tempo: 1,
    loop: false,
    measures: undefined,
    countInBars: 0,
    timbre: "score" as const,
    playing: false,
  };
  applied: readonly unknown[] = [];
  restores = 0;

  async open(): Promise<boolean> {
    return true;
  }
  audioOptions() {
    return undefined;
  }
  snapshot() {
    return {
      ...this.state,
      mixer: {
        parts: [...this.state.mixer.parts],
        solo: [...this.state.mixer.solo],
      },
      measures: this.state.measures,
    };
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
  async restoreAssistantSnapshot(snapshot: ReturnType<TrackingPractice["snapshot"]>): Promise<void> {
    this.restores += 1;
    this.state.tempo = snapshot.tempo;
    this.state.loop = snapshot.loop;
    this.state.playing = snapshot.playing;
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
  it("uses the deterministic StudioHost seam and discovers without simulating workflow success", async () => {
    const host = new FakeStudioHost();
    const preferences = new MemoryPreferences();
    const ui = new MemoryUi();
    const shell = new StudioShell(host, preferences, ui);

    await shell.start();

    expect(host.calls.map((call) => call.method)).toEqual(["discover"]);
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
            explanation: "Slow the local tempo, prepare audio, deliver it, then enable loop.",
            actions: [
              { action: "set_tempo", params: { factor: 0.6 } },
              { action: "prepare_export", variant: "audio", params: {} },
              { action: "download_export", params: {} },
              { action: "set_loop", params: { enabled: true } },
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
    expect(ui.state?.transient.liveMessage).toContain("Proposal partially applied (2 of 4");
    expect(ui.state?.transient.liveMessage).toContain("Earlier local settings were restored");
    expect(ui.state?.transient.assistant.resolvedProposalIds)
      .toContain("slow-audio-export");
  });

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
    expect(host.calls.filter((call) => call.method === "invoke").map((call) => call.target)).toEqual([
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
});
