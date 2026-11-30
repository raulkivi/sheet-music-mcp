import type { StudioHost } from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import type { StudioReference } from "@sheet-music-mcp/ui-kit/studio/references";
import {
  StudioExportCoordinator,
  type DeliverExportOutcome,
  type PreparedExport,
  type PrepareExportOutcome,
} from "./export.ts";
import type {
  PreferenceStore,
  JobStatus,
  StudioAction,
  StudioPreferences,
  StudioState,
} from "./model.ts";
import {
  createInitialState,
  migratePersistedPreferences,
  studioReducer,
} from "./model.ts";
import type {
  StudioEditMode,
  StudioEditOutcome,
} from "./edit.ts";
import type { ComparisonOutcome } from "./comparison.ts";
import type { Layout } from "../abc-workbench/review.ts";

export interface StudioUi {
  bind(controls: {
    selectWorkflow(workflow: StudioPreferences["activeWorkflow"]): Promise<void>;
    toggleAssistant(): Promise<void>;
    openCapabilities(): void;
    closeCapabilities(): void;
    importScores(): Promise<void>;
    selectScore(id: string): Promise<void>;
    selectCounterpart(id: string | null): Promise<void>;
    selectPart(id: string | null): Promise<void>;
    nextScorePage(): void;
    previousScorePage(): void;
    zoomIn(): void;
    zoomOut(): void;
    resizeScore(width: number): void;
    selectExportFormat(format: string): void;
    prepareExport(format: string): Promise<void>;
    deliverExport(): Promise<void>;
    loadEdit(part: string, start: number, end: number): Promise<void>;
    setEditMode(mode: StudioEditMode): void;
    setEditLayout(layout: Layout): void;
    editText(text: string): void;
    toggleEditHunk(id: number): void;
    acceptEdit(): Promise<void>;
    runComparison(): Promise<void>;
    toggleComparisonFilter(category: string): Promise<void>;
    selectComparison(index: number): void;
    browseRecognition(): Promise<void>;
    startRecognition(): Promise<void>;
    cancelRecognition(): Promise<void>;
    rerunRecognition(): Promise<void>;
    selectRecognitionIssue(index: number): void;
    confirmRecognitionWarnings(confirmed: boolean): void;
    acceptRecognition(): Promise<void>;
  }): void;
  render(state: StudioState): void;
  showPreferenceError(message: string): void;
  showPersistenceStatus(status: "available" | "unavailable"): void;
  showOperationStatus(message: string): void;
  clearExportPreparation(): void;
  showExportPreparation(outcome: PrepareExportOutcome): void;
  showExportDelivery(outcome: DeliverExportOutcome): void;
}

export interface StudioScorePort {
  open(reference: StudioReference, selectedPart?: string | null): Promise<boolean>;
  setPartFilter(id: string | null): boolean;
  next(): void;
  prev(): void;
  zoomIn(): void;
  zoomOut(): void;
  resize(width: number): void;
  filteredMusicXml(reference: StudioReference | undefined): string | undefined;
}

export interface StudioPracticePort {
  open(reference: StudioReference, selectedPart: string | null): Promise<boolean>;
  audioOptions(): import("./export.ts").ExportRequest["audio"];
}

export interface StudioCoachPort {
  setContext(reference: StudioReference, selectedPart: string | null): Promise<void>;
}

export interface StudioEditPort {
  reset(message?: string): void;
  load(parent: StudioReference, part: string, measures: [number, number]): Promise<boolean>;
  setMode(mode: StudioEditMode): void;
  setLayout(layout: Layout): void;
  edit(text: string): void;
  toggleHunk(id: number): void;
  acceptSelected(active: StudioReference): Promise<StudioEditOutcome>;
}

export interface StudioComparisonPort {
  compare(
    reference: StudioReference,
    counterpart: StudioReference,
    filters: readonly string[],
  ): Promise<ComparisonOutcome>;
  setFilters(filters: readonly string[]): void;
  select(index: number): void;
  clear(): void;
}

export interface StudioRecognitionPort {
  restore(): Promise<void>;
  choose(): Promise<void>;
  start(): Promise<void>;
  cancel(): Promise<void>;
  rerun(): Promise<void>;
  select(index: number): void;
  confirmWarnings(confirmed: boolean): void;
  accept(): Promise<StudioReference | undefined>;
}

export class StudioShell {
  private state = createInitialState();
  private preparedExport: PreparedExport | undefined;
  private exportRequest = 0;
  private exportAbort: AbortController | undefined;
  private contextRequest = 0;
  private workflowRequest = 0;
  private recognitionJobToken = 0;
  private recognitionRequest = 0;
  private readonly exports: StudioExportCoordinator;
  private readonly practice: StudioPracticePort | undefined;
  private readonly coach: StudioCoachPort | undefined;
  private readonly editor: StudioEditPort | undefined;
  private readonly comparison: StudioComparisonPort | undefined;
  private readonly recognition: StudioRecognitionPort | undefined;

  constructor(
    private readonly host: StudioHost,
    private readonly preferences: PreferenceStore,
    private readonly ui: StudioUi,
    private readonly score?: StudioScorePort,
    exports?: StudioExportCoordinator,
    practiceOrEditor?: StudioPracticePort | StudioEditPort,
    coachOrComparison?: StudioCoachPort | StudioComparisonPort,
    editor?: StudioEditPort,
    comparison?: StudioComparisonPort,
    recognition?: StudioRecognitionPort,
  ) {
    this.exports = exports ?? new StudioExportCoordinator(host);
    this.practice = practiceOrEditor !== undefined && "open" in practiceOrEditor
      ? practiceOrEditor
      : undefined;
    this.editor = editor ?? (practiceOrEditor !== undefined && "acceptSelected" in practiceOrEditor
      ? practiceOrEditor
      : undefined);
    this.coach = coachOrComparison !== undefined && "setContext" in coachOrComparison
      ? coachOrComparison
      : undefined;
    this.comparison = comparison ??
      (coachOrComparison !== undefined && "compare" in coachOrComparison
        ? coachOrComparison
        : undefined);
    this.recognition = recognition;
  }

  async start(preferred: Partial<StudioPreferences> = {}): Promise<void> {
    const request = this.contextRequest;
    this.ui.bind({
      selectWorkflow: (workflow) => this.change("workflow/selected", { workflow }),
      toggleAssistant: () => this.change("assistant/toggled", {}),
      openCapabilities: () => {
        this.state = studioReducer(this.state, {
          type: "dialog/opened",
          dialog: "capabilities",
        });
        this.ui.render(this.state);
      },
      closeCapabilities: () => {
        this.state = studioReducer(this.state, { type: "dialog/closed" });
        this.ui.render(this.state);
      },
      importScores: () => this.importScores(),
      selectScore: (id) => this.selectScore(id),
      selectCounterpart: (id) => this.selectCounterpart(id),
      selectPart: (id) => this.selectPart(id),
      nextScorePage: () => this.score?.next(),
      previousScorePage: () => this.score?.prev(),
      zoomIn: () => this.score?.zoomIn(),
      zoomOut: () => this.score?.zoomOut(),
      resizeScore: (width) => this.score?.resize(width),
      selectExportFormat: () => this.invalidateExportPreparation(),
      prepareExport: (format) => this.prepareExport(format),
      deliverExport: () => this.deliverExport(),
      loadEdit: (part, start, end) => this.loadEdit(part, start, end),
      setEditMode: (mode) => this.editor?.setMode(mode),
      setEditLayout: (layout) => this.editor?.setLayout(layout),
      editText: (text) => this.editor?.edit(text),
      toggleEditHunk: (id) => this.editor?.toggleHunk(id),
      acceptEdit: () => this.acceptEdit(),
      runComparison: () => this.runComparison(),
      toggleComparisonFilter: (category) => this.toggleComparisonFilter(category),
      selectComparison: (index) => this.comparison?.select(index),
      browseRecognition: () => this.recognitionAction(() => this.recognition?.choose()),
      startRecognition: () => this.recognitionAction(() => this.recognition?.start()),
      cancelRecognition: () => this.recognitionAction(() => this.recognition?.cancel()),
      rerunRecognition: () => this.recognitionAction(() => this.recognition?.rerun()),
      selectRecognitionIssue: (index) => this.recognition?.select(index),
      confirmRecognitionWarnings: (confirmed) => this.recognition?.confirmWarnings(confirmed),
      acceptRecognition: () => this.acceptRecognition(),
    });

    try {
      const loaded = await this.preferences.load();
      this.ui.showPersistenceStatus(
        loaded.status === "unavailable" ? "unavailable" : "available",
      );
      const migrated =
        loaded.status === "loaded"
          ? migratePersistedPreferences(loaded.value)
          : undefined;
      if (request === this.contextRequest) {
        this.state = createInitialState({ ...migrated?.preferences, ...preferred });
      }

    } catch (error) {
      if (request === this.contextRequest) {
        this.state = createInitialState(preferred);
      }
      this.ui.showPreferenceError(error instanceof Error ? error.message : "Stored Studio preferences are invalid.");
    }
    this.ui.render(this.state);
    this.comparison?.setFilters(this.state.preferences.comparisonFilters);
    if (this.recognition) void this.recognition.restore();

    try {
      const capabilities = await this.host.discover();
      this.state = studioReducer(this.state, { type: "host/connected", capabilities });
    } catch {
      this.state = studioReducer(this.state, {
        type: "host/unavailable",
        message: "Studio host is not connected. No workflow operation has run.",
      });
    }
    this.ui.render(this.state);
    if (request !== this.contextRequest) return;
    const active = this.state.preferences.activeScore;
    if (active !== null && this.score) {
      await this.openContext(
        request,
        active,
        this.state.preferences.selectedPart,
        true,
      );
    }
  }

  recognitionState(jobId: string, status: JobStatus): void {
    const current = this.state.transient.jobs[jobId];
    if (current === undefined) {
      const requestToken = ++this.recognitionJobToken;
      this.state = studioReducer(this.state, {
        type: "job/started",
        id: jobId,
        requestToken,
        workflow: "import",
      });
    }
    const job = this.state.transient.jobs[jobId]!;
    if (job.status === status) {
      this.ui.render(this.state);
      return;
    }
    if (["succeeded", "partial", "failed", "canceled"].includes(job.status)) return;
    if (status === "queued" || status === "running") {
      this.state = studioReducer(this.state, {
        type: "job/progress",
        id: jobId,
        requestToken: job.requestToken,
        status,
      });
    } else if (status === "canceled") {
      this.state = studioReducer(this.state, {
        type: "job/canceled",
        id: jobId,
        requestToken: job.requestToken,
      });
    } else {
      this.state = studioReducer(this.state, {
        type: "job/result",
        id: jobId,
        requestToken: job.requestToken,
        outcome: status,
      });
    }
    this.ui.render(this.state);
  }

  private async importScores(): Promise<void> {
    let outcome;
    try {
      outcome = await this.host.importFiles({
        accept: ["score"],
        multiple: true,
      });
    } catch (error) {
      this.ui.showOperationStatus(
        error instanceof Error ? error.message : "The score picker could not be opened.",
      );
      return;
    }
    if (!outcome.ok) {
      this.ui.showOperationStatus(`${outcome.error.error} (${outcome.error.code}).`);
      return;
    }
    this.state = studioReducer(this.state, {
      type: "library/added",
      references: outcome.references,
    });
    this.ui.render(this.state);
  }

  private async selectScore(id: string): Promise<void> {
    const reference = this.libraryReference(id);
    if (reference === undefined) {
      this.ui.showOperationStatus("That score reference is no longer in the Studio library.");
      return;
    }
    const request = ++this.contextRequest;
    this.invalidateExportPreparation();
    this.comparison?.clear();
    this.editor?.reset();
    this.state = studioReducer(this.state, {
      type: "score/selected",
      reference,
    });
    this.ui.render(this.state);
    const selectedPart = this.state.preferences.selectedPart;
    await this.savePreferences();
    if (request !== this.contextRequest) return;
    await this.openContext(request, reference, selectedPart, true);
  }

  private async selectCounterpart(id: string | null): Promise<void> {
    if (id === null) {
      this.state = studioReducer(this.state, {
        type: "counterpart/selected",
        reference: null,
      });
      this.invalidateExportPreparation();
      this.comparison?.clear();
      this.ui.render(this.state);
      return;
    }
    const reference = this.libraryReference(id);
    if (reference === undefined) {
      this.ui.showOperationStatus("That comparison score is no longer in the Studio library.");
      return;
    }
    this.invalidateExportPreparation();
    this.comparison?.clear();
    this.state = studioReducer(this.state, {
      type: "counterpart/selected",
      reference,
    });
    this.ui.render(this.state);
  }

  private async selectPart(id: string | null): Promise<void> {
    if (this.state.preferences.activeScore === null) {
      this.ui.showOperationStatus("Choose a score before choosing a part.");
      return;
    }
    if (this.score && !this.score.setPartFilter(id)) {
      this.ui.showOperationStatus("That part is not available in the selected score.");
      return;
    }
    const request = ++this.contextRequest;
    this.invalidateExportPreparation();
    this.state = studioReducer(this.state, {
      type: "score/part-selected",
      part: id,
    });
    this.ui.render(this.state);
    await this.savePreferences();
    if (request !== this.contextRequest) return;
    const score = this.state.preferences.activeScore;
    if (score !== null) {
      await this.openContext(request, score, id, false);
    }
  }

  private async openContext(
    request: number,
    reference: StudioReference,
    selectedPart: string | null,
    openScore: boolean,
  ): Promise<void> {
    if (request !== this.contextRequest) return;
    if (openScore && this.score) {
      await this.score.open(reference, selectedPart);
      if (request !== this.contextRequest) return;
    }
    if (request !== this.contextRequest) return;
    if (this.practice) {
      await this.practice.open(reference, selectedPart);
      if (request !== this.contextRequest) return;
    }
    if (request !== this.contextRequest) return;
    if (this.coach) {
      await this.coach.setContext(reference, selectedPart);
      if (request !== this.contextRequest) return;
    }
  }

  private libraryReference(id: string): StudioReference | undefined {
    return this.state.transient.library.scores.find((reference) => reference.id === id) ??
      this.state.preferences.recentScores.find((reference) => reference.id === id);
  }

  private async loadEdit(part: string, start: number, end: number): Promise<void> {
    const parent = this.state.preferences.activeScore;
    if (parent === null || this.editor === undefined) {
      this.ui.showOperationStatus("Choose a score before loading an ABC edit.");
      return;
    }
    await this.editor.load(parent, part, [start, end]);
  }

  private async acceptEdit(): Promise<void> {
    const active = this.state.preferences.activeScore;
    if (this.editor === undefined || active === null) {
      this.ui.showOperationStatus("The edit adapter is unavailable in this Studio host.");
      return;
    }
    const outcome = await this.editor.acceptSelected(active);
    if (!outcome.ok) return;
    if (this.state.preferences.activeScore?.id !== active.id) return;
    this.editor.reset(
      `Accepted ${outcome.accepted} of ${outcome.total} hunks and created version ${outcome.reference.version}.`,
    );
    const request = ++this.contextRequest;
    this.invalidateExportPreparation();
    this.comparison?.clear();
    this.state = studioReducer(this.state, {
      type: "library/added",
      references: [outcome.reference],
    });
    this.state = studioReducer(this.state, {
      type: "score/selected",
      reference: outcome.reference,
    });
    this.ui.render(this.state);
    await this.savePreferences();
    if (request !== this.contextRequest) return;
    await this.openContext(
      request,
      outcome.reference,
      this.state.preferences.selectedPart,
      true,
    );
  }

  private async acceptRecognition(): Promise<void> {
    const recognitionRequest = ++this.recognitionRequest;
    const contextRequest = this.contextRequest;
    const workflowRequest = this.workflowRequest;
    const reference = await this.recognition?.accept();
    if (
      reference === undefined ||
      recognitionRequest !== this.recognitionRequest ||
      contextRequest !== this.contextRequest ||
      workflowRequest !== this.workflowRequest
    ) return;
    const request = ++this.contextRequest;
    this.invalidateExportPreparation();
    this.comparison?.clear();
    this.editor?.reset();
    this.state = studioReducer(this.state, {
      type: "library/added",
      references: [reference],
    });
    this.state = studioReducer(this.state, {
      type: "score/selected",
      reference,
    });
    this.state = studioReducer(this.state, {
      type: "workflow/selected",
      workflow: "practice",
    });
    this.ui.render(this.state);
    await this.savePreferences();
    if (request !== this.contextRequest) return;
    await this.openContext(
      request,
      reference,
      this.state.preferences.selectedPart,
      true,
    );
  }

  private async recognitionAction(action: () => Promise<void> | undefined): Promise<void> {
    ++this.recognitionRequest;
    await action();
  }

  private async runComparison(): Promise<void> {
    const reference = this.state.preferences.activeScore;
    const counterpart = this.state.transient.library.counterpart;
    if (reference === null || counterpart === null || this.comparison === undefined) {
      this.ui.showOperationStatus("Choose two score editions before comparing.");
      return;
    }
    const outcome = await this.comparison.compare(
      reference,
      counterpart,
      this.state.preferences.comparisonFilters,
    );
    if (!outcome.ok || sameItems(
      outcome.filters,
      this.state.preferences.comparisonFilters,
    )) return;
    this.state = studioReducer(this.state, {
      type: "comparison/filters-reconciled",
      filters: outcome.filters,
    });
    this.comparison.setFilters(outcome.filters);
    this.ui.render(this.state);
    await this.savePreferences();
  }

  private async toggleComparisonFilter(category: string): Promise<void> {
    this.state = studioReducer(this.state, {
      type: "comparison/filter-toggled",
      category,
    });
    this.comparison?.setFilters(this.state.preferences.comparisonFilters);
    this.ui.render(this.state);
    await this.savePreferences();
  }

  private async prepareExport(format: string): Promise<void> {
    const request = this.invalidateExportPreparation();
    const signal = this.exportAbort?.signal;
    const score = this.state.preferences.activeScore ?? undefined;
    const outcome = await this.exports.prepare({
      format,
      score,
      counterpart: this.state.transient.library.counterpart ?? undefined,
      filteredMusicXml: this.score?.filteredMusicXml(score),
      capabilities: this.state.transient.capabilities,
      audio: this.practice?.audioOptions(),
    }, { signal });
    if (request !== this.exportRequest) return;
    this.preparedExport = outcome.ok ? outcome : undefined;
    this.ui.showExportPreparation(outcome);
  }

  private async deliverExport(): Promise<void> {
    const prepared = this.preparedExport;
    if (prepared === undefined) {
      this.ui.showOperationStatus("No export is ready to download.");
      return;
    }
    const request = this.exportRequest;
    const signal = this.exportAbort?.signal;
    const outcome = await this.exports.deliver(prepared, { signal });
    if (request !== this.exportRequest) return;
    this.ui.showExportDelivery(outcome);
  }

  private invalidateExportPreparation(): number {
    this.exportAbort?.abort();
    this.exportAbort = new AbortController();
    this.exports.invalidate();
    this.preparedExport = undefined;
    const request = ++this.exportRequest;
    this.ui.clearExportPreparation();
    return request;
  }

  private async savePreferences(): Promise<void> {
    const outcome = await this.preferences.save(this.state);
    this.ui.showPersistenceStatus(
      outcome.status === "saved" ? "available" : "unavailable",
    );
  }

  private async change(
    type: "workflow/selected",
    payload: Omit<Extract<StudioAction, { type: "workflow/selected" }>, "type">,
  ): Promise<void>;
  private async change(
    type: "assistant/toggled",
    payload: Omit<Extract<StudioAction, { type: "assistant/toggled" }>, "type">,
  ): Promise<void>;
  private async change(
    type: "workflow/selected" | "assistant/toggled",
    payload: Record<string, never> | { workflow: StudioPreferences["activeWorkflow"] },
  ): Promise<void> {
    if (type === "workflow/selected") ++this.workflowRequest;
    this.state = studioReducer(
      this.state,
      { type, ...payload } as StudioAction,
    );
    this.ui.render(this.state);
    await this.savePreferences();
  }
}

function sameItems(
  left: readonly string[],
  right: readonly string[],
): boolean {
  return left.length === right.length &&
    left.every((item, index) => item === right[index]);
}

const unavailable = async (): Promise<never> => {
  throw new Error("Studio workflows are not connected to a host in this shell build.");
};

export class UnavailableStudioHost implements StudioHost {
  discover(): Promise<never> {
    return unavailable();
  }

  invoke(): Promise<never> {
    return unavailable();
  }

  read(): Promise<never> {
    return unavailable();
  }

  deliver(): Promise<never> {
    return unavailable();
  }

  importFiles(): Promise<never> {
    return unavailable();
  }

  ask(): Promise<never> {
    return unavailable();
  }
}
