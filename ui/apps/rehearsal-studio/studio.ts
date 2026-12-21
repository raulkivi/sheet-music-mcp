import type {
  AssistantOutcome,
  AssistantRequest,
  CapabilitySnapshot,
  DeliveryOutcome,
  DeliveryRequest,
  ImportOutcome,
  ImportRequest,
  InvokeOptions,
  InvokeOutcome,
  ProposedAction,
  ReadOutcome,
  RequestOptions,
  ServerStatus,
  StudioHost,
  ToolCall,
} from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import { studioError } from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import { listParts } from "@sheet-music-mcp/ui-kit/score/parts";
import { resolveCapability } from "@sheet-music-mcp/ui-kit/studio/capabilityMap";
import { SERVER_IDS } from "@sheet-music-mcp/ui-kit/studio/serverInventory";
import type { StudioReference } from "@sheet-music-mcp/ui-kit/studio/references";
import {
  StudioExportCoordinator,
  type DeliverExportOutcome,
  type PreparedExport,
  type PrepareExportOutcome,
} from "./export.ts";
import { loadStudioReadiness } from "./setup.ts";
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
import type { AcceptedEdit, HandoffPayload } from "./handoffs.ts";
import type { Layout } from "../abc-workbench/review.ts";
import {
  readAssistantReply,
  validateAssistantProposal,
  type AssistantValidationContext,
} from "./assistant.ts";
import type {
  StudioPracticeSnapshot,
} from "./practice.ts";
import { normalizeBars, sameBars, type BarRange } from "./contextBar.ts";

export interface StudioUi {
  bind(controls: {
    selectWorkflow(
      workflow: StudioPreferences["activeWorkflow"],
      payload?: HandoffPayload,
    ): Promise<void>;
    toggleAssistant(): Promise<void>;
    /** Opens Practice on the score with the part, bars and speed it was last used at. */
    continueScore(id: string): Promise<void>;
    checkSetup(): Promise<void>;
    importScores(): Promise<void>;
    selectScore(id: string): Promise<void>;
    selectCounterpart(id: string | null): Promise<void>;
    selectPart(id: string | null): Promise<void>;
    selectBars(bars: BarRange | null): Promise<void>;
    nextScorePage(): void;
    previousScorePage(): void;
    zoomIn(): void;
    zoomOut(): void;
    resizeScore(width: number): void;
    selectExportFormat(format: string): void;
    prepareExport(format: string): Promise<void>;
    deliverExport(): Promise<void>;
    loadEdit(): Promise<void>;
    setEditMode(mode: StudioEditMode): void;
    setEditLayout(layout: Layout): void;
    editText(text: string): void;
    toggleEditHunk(id: number): void;
    acceptEdit(): Promise<void>;
    runComparison(): Promise<void>;
    compareWithNewer(): Promise<void>;
    toggleComparisonFilter(category: string): Promise<void>;
    selectComparison(index: number): void;
    browseRecognition(): Promise<void>;
    startRecognition(): Promise<void>;
    cancelRecognition(): Promise<void>;
    rerunRecognition(): Promise<void>;
    selectRecognitionIssue(index: number): void;
    confirmRecognitionWarnings(confirmed: boolean): void;
    acceptRecognition(): Promise<void>;
    sendAssistantMessage(text: string): Promise<void>;
    reviewAssistantProposal(id: string): Promise<void>;
    rejectAssistantProposal(): void;
    confirmAssistantProposal(): Promise<void>;
  }): void;
  render(state: StudioState): void;
  showPreferenceError(message: string): void;
  showPersistenceStatus(status: "available" | "unavailable"): void;
  showOperationStatus(message: string): void;
  /** Puts a suggested question in Kratt's composer without sending it. */
  prefillAssistant(text: string): void;
  /** Offers the compare hand-off after an accepted edit; `undefined` withdraws it. */
  showAcceptedEdit?(edit: AcceptedEdit | undefined): void;
  clearExportPreparation(): void;
  showExportFormat?(format: string): void;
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
  /** The id of the part with this display name, when the open score has one. */
  partIdForName?(name: string): string | undefined;
  /** Parts and printed bar range of the open score; undefined until an open succeeds. */
  outline?(): { parts: { id: string; name: string }[]; bars: BarRange | null } | undefined;
}

export interface StudioPracticePort {
  open(
    reference: StudioReference,
    selectedPart: string | null,
    measures?: readonly [number, number],
  ): Promise<boolean>;
  audioOptions(): import("./export.ts").ExportRequest["audio"];
  /** Local playback speed, as a factor of the score tempo. */
  setTempo?(factor: number): void;
  snapshot?(): StudioPracticeSnapshot | undefined;
  onContextChange?(listener: () => void): () => void;
  /** Told the speed in percent whenever the singer or Kratt settles on one. */
  onTempoCommit?(listener: (percent: number) => void): () => void;
  /** Puts a remembered speed back without counting it as a new choice. */
  restoreTempo?(percent: number): void;
  applyAssistantAction?(
    action: Extract<ProposedAction, {
      action: "set_playing" | "set_tempo" | "set_loop"
    }>,
  ): Promise<boolean>;
  restoreAssistantSnapshot?(
    snapshot: StudioPracticeSnapshot | undefined,
  ): Promise<void>;
}

export interface StudioCoachPort {
  setContext(
    reference: StudioReference,
    selectedPart: string | null,
    measures?: readonly [number, number],
  ): Promise<void>;
  suspendUnavailable?(message: string): Promise<void>;
  assistantEvidence?(): StudioAssistantEvidence;
  onContextChange?(listener: () => void): () => void;
  /** Told each finished take's share of notes on pitch, whole percent, when it graded anything. */
  onTake?(listener: (onPitch: number) => void): () => void;
  assistantContext?(): unknown;
}

export interface StudioEditPort {
  reset(message?: string): void;
  load(parent: StudioReference, part: string, measures: [number, number]): Promise<boolean>;
  setMode(mode: StudioEditMode): void;
  setLayout(layout: Layout): void;
  edit(text: string): void;
  toggleHunk(id: number): void;
  acceptSelected(active: StudioReference): Promise<StudioEditOutcome>;
  applyAssistantProposal?(
    active: StudioReference,
    proposed: Extract<ProposedAction, { action: "apply_edit" }>["params"],
  ): Promise<StudioEditOutcome>;
  onContextChange?(listener: () => void): () => void;
  assistantContext?(): unknown;
}

export interface StudioComparisonPort {
  compare(
    reference: StudioReference,
    counterpart: StudioReference,
    filters: readonly string[],
    known?: readonly StudioReference[],
    options?: { history?: boolean },
  ): Promise<ComparisonOutcome>;
  setFilters(filters: readonly string[]): void;
  select(index: number): void;
  clear(): void;
  assistantEvidence?(): StudioAssistantEvidence;
  onContextChange?(listener: () => void): () => void;
  assistantContext?(): unknown;
}

export interface StudioAssistantEvidence {
  summary: string;
  references: readonly StudioReference[];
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
  private preparedExportContextVersion: string | undefined;
  private exportFormat = "pdf";
  private exportRequest = 0;
  private exportAbort: AbortController | undefined;
  private contextRequest = 0;
  private counterpartOffer: StudioReference | undefined;
  private setupRequest = 0;
  private workflowRequest = 0;
  private recognitionJobToken = 0;
  private recognitionRequest = 0;
  private assistantRequest = 0;
  private assistantMessage = 0;
  private assistantApplying = false;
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
    const invalidate = () => this.invalidateExportPreparation();
    this.practice?.onContextChange?.(invalidate);
    this.coach?.onContextChange?.(invalidate);
    this.editor?.onContextChange?.(invalidate);
    this.comparison?.onContextChange?.(invalidate);
    this.practice?.onTempoCommit?.((tempo) => this.remember({ type: "practice/tempo-set", tempo }));
    this.coach?.onTake?.((onPitch) => this.remember({ type: "coach/take-recorded", onPitch }));
  }

  /** Opens Kratt (when closed) with a suggested question in its composer; the singer sends it. */
  async askKratt(text: string): Promise<void> {
    if (!this.state.preferences.assistantOpen) await this.change("assistant/toggled", {});
    this.ui.prefillAssistant(text);
  }

  async start(preferred: Partial<StudioPreferences> = {}): Promise<void> {
    const request = this.contextRequest;
    this.ui.bind({
      selectWorkflow: (workflow, payload) => this.selectWorkflow(workflow, payload),
      toggleAssistant: () => this.change("assistant/toggled", {}),
      continueScore: (id) => this.continueScore(id),
      checkSetup: () => this.checkSetup(),
      importScores: () => this.importScores(),
      selectScore: (id) => this.selectScore(id),
      selectCounterpart: (id) => this.selectCounterpart(id),
      selectPart: (id) => this.selectPart(id),
      selectBars: (bars) => this.selectBars(bars),
      nextScorePage: () => this.score?.next(),
      previousScorePage: () => this.score?.prev(),
      zoomIn: () => this.score?.zoomIn(),
      zoomOut: () => this.score?.zoomOut(),
      resizeScore: (width) => this.score?.resize(width),
      selectExportFormat: (format) => {
        this.exportFormat = format;
        this.invalidateExportPreparation();
      },
      prepareExport: (format) => this.prepareExport(format),
      deliverExport: () => this.deliverExport(),
      loadEdit: () => this.loadEdit(),
      setEditMode: (mode) => this.editor?.setMode(mode),
      setEditLayout: (layout) => this.editor?.setLayout(layout),
      editText: (text) => this.editor?.edit(text),
      toggleEditHunk: (id) => this.editor?.toggleHunk(id),
      acceptEdit: () => this.acceptEdit(),
      runComparison: () => this.runComparison(),
      compareWithNewer: () => this.compareWithNewer(),
      toggleComparisonFilter: (category) => this.toggleComparisonFilter(category),
      selectComparison: (index) => this.comparison?.select(index),
      browseRecognition: () => this.recognitionAction(() => this.recognition?.choose()),
      startRecognition: () => this.recognitionAction(() => this.recognition?.start()),
      cancelRecognition: () => this.recognitionAction(() => this.recognition?.cancel()),
      rerunRecognition: () => this.recognitionAction(() => this.recognition?.rerun()),
      selectRecognitionIssue: (index) => this.recognition?.select(index),
      confirmRecognitionWarnings: (confirmed) => this.recognition?.confirmWarnings(confirmed),
      acceptRecognition: () => this.acceptRecognition(),
      sendAssistantMessage: (text) => this.sendAssistantMessage(text),
      reviewAssistantProposal: (id) => this.reviewAssistantProposal(id),
      rejectAssistantProposal: () => this.rejectAssistantProposal(),
      confirmAssistantProposal: () => this.confirmAssistantProposal(),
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

    await this.checkSetup();
    this.ui.render(this.state);
    if (request !== this.contextRequest) return;
    const active = this.state.preferences.activeScore;
    if (active !== null && this.score) {
      await this.openContext(request, active, true);
    }
  }

  async checkSetup(): Promise<void> {
    if (this.state.transient.setup.status === "checking") return;
    const previousConnection = this.state.transient.connection;
    const previousCapabilities = this.state.transient.capabilities;
    const canRecover = previousConnection !== "connecting";
    this.state = studioReducer(this.state, { type: "setup/checking" });
    this.ui.render(this.state);
    const request = ++this.setupRequest;
    let readiness: Awaited<ReturnType<typeof loadStudioReadiness>>;
    try {
      readiness = await loadStudioReadiness(this.host);
    } catch {
      if (request !== this.setupRequest) return;
      this.state = studioReducer(this.state, {
        type: "host/unavailable",
        message: "Studio is not connected. Open Setup for details.",
      });
      this.ui.render(this.state);
      if (
        this.actionAvailable(
          "toggle_coaching",
          previousCapabilities,
          "start_monitoring",
        )
      ) {
        await this.suspendUnavailableCoach(
          "Studio became unavailable and the active take was stopped.",
        );
      }
      return;
    }
    if (request !== this.setupRequest) return;
    const practiceRecovered =
      canRecover &&
      !this.actionAvailable(
        "set_playing",
        previousCapabilities,
        "unprepared",
      ) &&
      this.actionAvailable(
        "set_playing",
        readiness.capabilities,
        "unprepared",
      );
    const coachRecovered =
      canRecover &&
      !this.actionAvailable(
        "toggle_coaching",
        previousCapabilities,
        "start_monitoring",
      ) &&
      this.actionAvailable(
        "toggle_coaching",
        readiness.capabilities,
        "start_monitoring",
      );
    const coachLost =
      this.actionAvailable(
        "toggle_coaching",
        previousCapabilities,
        "start_monitoring",
      ) &&
      !this.actionAvailable(
        "toggle_coaching",
        readiness.capabilities,
        "start_monitoring",
      );
    try {
      this.state = studioReducer(this.state, {
        type: "host/connected",
        capabilities: readiness.capabilities,
      });
      this.state = studioReducer(this.state, {
        type: "setup/checked",
        reports: readiness.reports,
      });
    } catch {
      this.state = studioReducer(this.state, {
        type: "host/unavailable",
        message: "Studio is not connected. Open Setup for details.",
      });
      this.ui.render(this.state);
      return;
    }
    this.ui.render(this.state);
    if (coachLost) {
      await this.suspendUnavailableCoach(
        "Pitch monitoring became unavailable and the active take was stopped.",
      );
    }
    const active = this.state.preferences.activeScore;
    if (active !== null && practiceRecovered && request === this.setupRequest) {
      try {
        await this.openPractice(active, this.state.preferences.selectedPart, this.contextBars());
      } catch (error) {
        this.ui.showOperationStatus(
          error instanceof Error
            ? error.message
            : "Recovered practice could not be opened.",
        );
      }
    }
    if (
      active !== null &&
      coachRecovered &&
      request === this.setupRequest
    ) {
      try {
        await this.setCoachContext(
          active,
          this.state.preferences.selectedPart,
          this.contextBars(),
        );
      } catch (error) {
        this.ui.showOperationStatus(
          error instanceof Error
            ? error.message
            : "Recovered coaching could not be opened.",
        );
      }
    }
    if (request === this.setupRequest) this.ui.render(this.state);
  }

  private async suspendUnavailableCoach(message: string): Promise<void> {
    try {
      await this.coach?.suspendUnavailable?.(message);
    } catch (error) {
      this.ui.showOperationStatus(
        error instanceof Error
          ? error.message
          : "The active pitch session could not be stopped.",
      );
    }
  }

  private actionAvailable(
    action: Extract<
      Parameters<typeof resolveCapability>[0],
      "set_playing" | "toggle_coaching" | "run_import"
    >,
    capabilities: CapabilitySnapshot | undefined,
    variant: string,
  ): boolean {
    return capabilities !== undefined &&
      resolveCapability(action, variant, capabilities).capability === "supported";
  }

  /** True once discovery reports omr-mcp's `pdf` feature; PDF handouts are refused before that. */
  /** Lists scores the host kept from earlier runs (its library) in the page's score list. */
  addKeptScores(references: readonly StudioReference[]): void {
    if (references.length === 0) return;
    this.state = studioReducer(this.state, { type: "library/added", references });
    this.ui.render(this.state);
  }

  /** Opens a kept score as the active score. */
  async openKeptScore(reference: StudioReference): Promise<void> {
    this.addKeptScores([reference]);
    await this.selectScore(reference.id);
  }

  /** Forgets scores deleted from the host's library; an active one is closed. */
  async forgetScores(ids: readonly string[]): Promise<void> {
    const active = this.state.preferences.activeScore;
    if (active !== null && ids.includes(active.id)) {
      // Later results for the closed score must not land on whatever opens next.
      ++this.contextRequest;
      this.invalidateExportPreparation();
      this.comparison?.clear();
      this.editor?.reset();
      this.ui.showAcceptedEdit?.(undefined);
    }
    this.state = studioReducer(this.state, { type: "library/removed", ids });
    this.ui.render(this.state);
    await this.savePreferences();
  }

  pdfImportSupported(): boolean {
    return this.actionAvailable("run_import", this.state.transient.capabilities, "pdf");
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
    this.ui.showAcceptedEdit?.(undefined);
    this.state = studioReducer(this.state, {
      type: "score/selected",
      reference,
    });
    this.ui.render(this.state);
    await this.savePreferences();
    if (request !== this.contextRequest) return;
    await this.openContext(request, reference, true);
  }

  private async selectCounterpart(id: string | null): Promise<void> {
    this.counterpartOffer = undefined;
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

  async selectWorkflow(
    workflow: StudioPreferences["activeWorkflow"],
    payload: HandoffPayload | undefined,
  ): Promise<void> {
    // The context first, so the workflow opens already showing the hand-off's part and bars.
    if (payload?.measures !== undefined || payload?.partName !== undefined) {
      const named = payload.partName === undefined
        ? undefined
        : this.score?.partIdForName?.(payload.partName);
      await this.setContext({
        ...(named === undefined ? {} : { part: named }),
        ...(payload.measures === undefined ? {} : { bars: payload.measures }),
      });
    }
    if (payload?.tempo !== undefined) this.practice?.setTempo?.(payload.tempo);
    await this.change("workflow/selected", { workflow });
    if (payload === undefined) return;
    if (payload.counterpart !== undefined) await this.selectCounterpart(payload.counterpart.id);
    if (payload.compare === true) await this.runComparison(payload.history === true);
  }

  private async continueScore(id: string): Promise<void> {
    const resume = this.state.preferences.resume.find((entry) => entry.scoreId === id);
    if (this.state.preferences.activeScore?.id !== id) await this.selectScore(id);
    if (this.state.preferences.activeScore?.id !== id) return;
    // A part remembered without its name (an older preference file) is chosen by id instead.
    if (resume?.part != null && resume.partName === null) await this.selectPart(resume.part);
    await this.selectWorkflow("practice", {
      ...(resume?.partName == null ? {} : { partName: resume.partName }),
      ...(resume?.bars == null ? {} : { measures: resume.bars }),
    });
    if (resume?.tempo != null) this.practice?.restoreTempo?.(resume.tempo);
  }

  private remember(
    action: Extract<StudioAction, { type: "practice/tempo-set" | "coach/take-recorded" }>,
  ): void {
    if (this.state.preferences.activeScore === null) return;
    try {
      this.state = studioReducer(this.state, action);
    } catch {
      return;
    }
    this.ui.render(this.state);
    void this.savePreferences();
  }

  private selectPart(id: string | null): Promise<void> {
    return this.setContext({ part: id }).then(() => undefined);
  }

  private selectBars(bars: BarRange | null): Promise<void> {
    return this.setContext({ bars }).then(() => undefined);
  }

  private contextBars(): BarRange | undefined {
    return this.state.preferences.selectedBars ?? undefined;
  }

  private openPractice(
    reference: StudioReference,
    part: string | null,
    measures: BarRange | undefined,
  ): Promise<boolean> | undefined {
    if (this.practice === undefined) return undefined;
    return measures === undefined
      ? this.practice.open(reference, part)
      : this.practice.open(reference, part, measures);
  }

  private setCoachContext(
    reference: StudioReference,
    part: string | null,
    measures: BarRange | undefined,
  ): Promise<void> | undefined {
    if (this.coach === undefined) return undefined;
    return measures === undefined
      ? this.coach.setContext(reference, part)
      : this.coach.setContext(reference, part, measures);
  }

  /** The single write path for the Studio-wide part and bars; false when it changed nothing. */
  private async setContext(change: {
    part?: string | null;
    bars?: BarRange | null;
  }): Promise<boolean> {
    const active = this.state.preferences.activeScore;
    if (active === null) {
      this.ui.showOperationStatus("Choose a score before choosing a part or bars.");
      return false;
    }
    const partChanged = change.part !== undefined && change.part !== this.state.preferences.selectedPart;
    let bars: BarRange | null | undefined;
    if (change.bars !== undefined) {
      const { outline } = this.state.transient;
      const scoreBars = outline?.scoreId === active.id ? outline.bars : null;
      const normalized = normalizeBars(change.bars, scoreBars);
      if (!normalized.ok) {
        this.ui.showOperationStatus(
          `Bars ${change.bars![0]} to ${change.bars![1]} are not in this score. ` +
          `It has bars ${scoreBars![0]} to ${scoreBars![1]}.`,
        );
        return false;
      }
      bars = normalized.bars;
    }
    // Last check: the score pane filter is the only side effect before the reducer runs.
    if (partChanged && this.score && !this.score.setPartFilter(change.part!)) {
      this.ui.showOperationStatus("That part is not available in the selected score.");
      return false;
    }
    const barsChanged = bars !== undefined && !sameBars(bars, this.state.preferences.selectedBars);
    if (!partChanged && !barsChanged) return true;
    const request = ++this.contextRequest;
    this.invalidateExportPreparation();
    if (partChanged) {
      this.state = studioReducer(this.state, { type: "score/part-selected", part: change.part! });
    }
    if (barsChanged) {
      this.state = studioReducer(this.state, { type: "context/bars-selected", bars: bars! });
    }
    this.ui.render(this.state);
    await this.savePreferences();
    if (request !== this.contextRequest) return true;
    await this.openContext(request, active, false);
    return true;
  }

  private async openContext(
    request: number,
    reference: StudioReference,
    openScore: boolean,
  ): Promise<boolean> {
    if (request !== this.contextRequest) return false;
    if (openScore && this.score) {
      const opened = await this.score.open(reference, this.state.preferences.selectedPart);
      if (!opened || request !== this.contextRequest) return false;
      const outline = this.score.outline?.();
      if (outline !== undefined) {
        const before = this.state.preferences;
        this.state = studioReducer(this.state, {
          type: "context/outlined",
          outline: { scoreId: reference.id, ...outline },
        });
        this.ui.render(this.state);
        const after = this.state.preferences;
        if (
          before.selectedPart !== after.selectedPart ||
          !sameBars(before.selectedBars, after.selectedBars)
        ) {
          await this.savePreferences();
          if (request !== this.contextRequest) return false;
        }
      }
    }
    const part = this.state.preferences.selectedPart;
    const measures = this.contextBars();
    const capabilities = this.state.transient.capabilities;
    const practice = resolveCapability(
      "set_playing",
      "unprepared",
      capabilities,
    );
    if (this.practice && practice.capability !== "unsupported") {
      const opened = await this.openPractice(reference, part, measures);
      if (opened !== true || request !== this.contextRequest) return false;
    }
    const coach = resolveCapability(
      "toggle_coaching",
      "start_monitoring",
      capabilities,
    );
    if (this.coach && coach.capability !== "unsupported") {
      await this.setCoachContext(reference, part, measures);
      if (request !== this.contextRequest) return false;
    }
    return true;
  }

  private libraryReference(id: string): StudioReference | undefined {
    return this.state.transient.library.scores.find((reference) => reference.id === id) ??
      this.state.preferences.recentScores.find((reference) => reference.id === id);
  }

  private async loadEdit(): Promise<void> {
    const parent = this.state.preferences.activeScore;
    if (parent === null || this.editor === undefined) {
      this.ui.showOperationStatus("Choose a score before loading an ABC edit.");
      return;
    }
    const { transient } = this.state;
    const part = this.state.preferences.selectedPart;
    if (part === null) {
      this.ui.showOperationStatus("Choose your part above to load ABC.");
      return;
    }
    const { outline } = transient;
    const bars = this.state.preferences.selectedBars ??
      (outline?.scoreId === parent.id ? outline.bars : null);
    if (bars === null) {
      this.ui.showOperationStatus("This score has no bar numbers to load.");
      return;
    }
    await this.editor.load(parent, part, [bars[0], bars[1]]);
  }

  private async acceptEdit(): Promise<void> {
    const active = this.state.preferences.activeScore;
    if (this.editor === undefined || active === null) {
      this.ui.showOperationStatus("Editing is not available right now.");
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
    this.ui.showAcceptedEdit?.({ parent: active, created: outcome.reference });
    await this.savePreferences();
    if (request !== this.contextRequest) return;
    await this.openContext(request, outcome.reference, true);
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
    await this.openContext(request, reference, true);
  }

  private async recognitionAction(action: () => Promise<void> | undefined): Promise<void> {
    ++this.recognitionRequest;
    await action();
  }

  async sendAssistantMessage(text: string): Promise<void> {
    const request = ++this.assistantRequest;
    const clean = text.trim();
    const score = this.state.preferences.activeScore;
    if (score === null) {
      this.ui.showOperationStatus("Choose a score before asking Kratt to propose a change.");
      return;
    }
    const capability = resolveCapability(
      "send_message",
      undefined,
      this.state.transient.capabilities,
    );
    if (capability.capability !== "supported") {
      const message = capability.capability === "unknown"
        ? "Kratt is still getting ready."
        : capability.reason.message;
      this.ui.showOperationStatus(message);
      this.state = studioReducer(this.state, {
        type: "assistant/failed",
        message,
      });
      this.ui.render(this.state);
      return;
    }
    if (clean.length === 0 || clean.length > 4_000) {
      this.ui.showOperationStatus("Write a bounded assistant question before sending.");
      return;
    }

    const history = this.state.transient.assistant.messages.map((message) => ({ ...message }));
    const contextVersion = this.assistantContextVersion();
    const messageId = `${this.state.transient.assistant.sessionId}-user-${++this.assistantMessage}`;
    this.state = studioReducer(this.state, {
      type: "assistant/requested",
      id: messageId,
      text: clean,
    });
    this.ui.render(this.state);
    const evidence = this.assistantEvidence();
    const prompt = [
      clean,
      evidence.summary === "" ? "" : `Current evidence: ${evidence.summary}`,
    ].filter(Boolean).join("\n\n");
    let outcome;
    try {
      outcome = await this.host.ask({
        kind: "chat",
        text: prompt,
        sessionId: this.state.transient.assistant.sessionId,
        contextVersion,
        history,
        context: { score, evidence: evidence.references },
      });
    } catch (error) {
      outcome = {
        ok: false as const,
        error: {
          code: "UNKNOWN_ERROR" as const,
          error: error instanceof Error ? error.message : "The assistant host failed.",
          recoverable: true,
        },
      };
    }
    if (request !== this.assistantRequest) return;
    if (!outcome.ok) {
      const message = `${outcome.error.error} (${outcome.error.code}).`;
      this.state = studioReducer(this.state, { type: "assistant/failed", message });
      this.ui.render(this.state);
      return;
    }
    const parsed = readAssistantReply({ reply: outcome.reply, proposals: outcome.proposals });
    if (!parsed.ok) {
      const message = `Kratt's proposal was rejected: ${parsed.message}`;
      this.state = studioReducer(this.state, { type: "assistant/failed", message });
      this.ui.render(this.state);
      return;
    }
    const validation = await this.assistantValidationContext();
    if (!validation.ok) {
      const message = `Kratt's proposal was rejected: ${validation.message}`;
      this.state = studioReducer(this.state, { type: "assistant/failed", message });
      this.ui.render(this.state);
      return;
    }
    for (const proposal of parsed.proposals) {
      const checked = validateAssistantProposal(proposal, validation.context);
      if (!checked.ok) {
        const message = `Kratt's proposal was rejected: ${checked.message}`;
        this.state = studioReducer(this.state, { type: "assistant/failed", message });
        this.ui.render(this.state);
        return;
      }
    }
    this.state = studioReducer(this.state, {
      type: "assistant/replied",
      id: `${this.state.transient.assistant.sessionId}-assistant-${++this.assistantMessage}`,
      reply: parsed.reply,
      proposals: parsed.proposals,
    });
    this.ui.render(this.state);
  }

  private async reviewAssistantProposal(id: string): Promise<void> {
    const proposal = this.state.transient.assistant.proposals.find(
      (candidate) => candidate.id === id,
    );
    if (
      proposal === undefined ||
      this.state.transient.assistant.resolvedProposalIds.includes(id)
    ) {
      this.ui.showOperationStatus("That proposal has already been settled or is unavailable.");
      return;
    }
    const checked = await this.validAssistantProposal(proposal);
    if (!checked.ok) {
      this.ui.showOperationStatus(checked.message);
      return;
    }
    this.state = studioReducer(this.state, {
      type: "assistant/previewed",
      id,
    });
    this.ui.render(this.state);
  }

  private rejectAssistantProposal(): void {
    const id = this.state.transient.assistant.activeProposalId;
    if (id === null || this.assistantApplying) return;
    this.state = studioReducer(this.state, {
      type: "assistant/resolved",
      id,
      outcome: "rejected",
      message: "Assistant proposal rejected. No Studio settings were changed.",
    });
    this.ui.render(this.state);
  }

  private async confirmAssistantProposal(): Promise<void> {
    const id = this.state.transient.assistant.activeProposalId;
    if (
      id === null ||
      this.assistantApplying ||
      this.state.transient.assistant.resolvedProposalIds.includes(id)
    ) {
      if (id !== null) {
        this.ui.showOperationStatus("That assistant proposal was already applied or rejected.");
      }
      return;
    }
    const proposal = this.state.transient.assistant.proposals.find(
      (candidate) => candidate.id === id,
    );
    if (proposal === undefined) return;
    const checked = await this.validAssistantProposal(proposal);
    if (!checked.ok) {
      this.state = studioReducer(this.state, {
        type: "assistant/resolved",
        id,
        outcome: "failed",
        message: `Proposal not applied: ${checked.message}`,
      });
      this.ui.render(this.state);
      return;
    }

    this.assistantApplying = true;
    this.state = studioReducer(this.state, {
      type: "assistant/applying",
      id,
    });
    this.ui.render(this.state);
    const checkpoint = this.assistantCheckpoint();
    let applied = 0;
    let outcome: {
      ok: boolean;
      state?: "partial";
      message: string;
      committedReference?: StudioReference;
    } = {
      ok: false,
      message: "The confirmed proposal could not be applied.",
    };
    let proposalPreparedExport: PreparedExport | undefined;
    try {
      outcome = { ok: true, message: "" };
      for (const action of proposal.actions) {
        const actionOutcome = await this.applyAssistantAction(
          action,
          proposalPreparedExport,
        );
        if (!actionOutcome.ok) {
          if (actionOutcome.committedReference !== undefined) applied += 1;
          outcome = {
            ok: false,
            state: actionOutcome.partial || applied > 0 ? "partial" : undefined,
            message: actionOutcome.message,
            committedReference: actionOutcome.committedReference,
          };
          break;
        }
        proposalPreparedExport = action.action === "prepare_export"
          ? actionOutcome.prepared
          : undefined;
        applied += 1;
      }
    } catch (error) {
      outcome = {
        ok: false,
        state: applied > 0 ? "partial" : undefined,
        message: error instanceof Error ? error.message : "The assistant action host failed.",
      };
    } finally {
      this.assistantApplying = false;
    }

    if (outcome.ok) {
      this.state = studioReducer(this.state, {
        type: "assistant/resolved",
        id,
        outcome: "applied",
        message:
          `Assistant proposal applied. ${applied} confirmed ` +
          `action${applied === 1 ? "" : "s"} completed with successful outcomes.`,
      });
      this.ui.render(this.state);
      return;
    }
    const rollback = await this.rollbackAssistant(
      checkpoint,
      outcome.committedReference,
    );
    const prefix = outcome.state === "partial"
      ? `Proposal partially applied (${applied} of ${proposal.actions.length} actions completed).`
      : `Proposal not applied (${applied} of ${proposal.actions.length} actions completed).`;
    const message = [
      prefix,
      outcome.message,
      rollback.ok
        ? outcome.committedReference === undefined
          ? "Earlier local settings were restored."
          : `Committed reference ${outcome.committedReference.id}, ` +
            `version ${outcome.committedReference.version}, was retained and selected.`
        : rollback.message,
    ].join(" ");
    this.state = studioReducer(this.state, {
      type: "assistant/resolved",
      id,
      outcome: "failed",
      message,
    });
    this.ui.render(this.state);
  }

  private async applyAssistantAction(
    action: ProposedAction,
    proposalPreparedExport?: PreparedExport,
  ): Promise<{
    ok: boolean;
    partial?: boolean;
    message: string;
    prepared?: PreparedExport;
    committedReference?: StudioReference;
  }> {
    const active = this.state.preferences.activeScore;
    if (active === null) return {
      ok: false,
      message: "The active score disappeared before the confirmed action.",
    };
    switch (action.action) {
      case "set_playing":
      case "set_tempo":
      case "set_loop": {
        if (
          action.action === "set_playing" &&
          action.variant === "unprepared" &&
          this.practice?.snapshot?.() === undefined
        ) {
          const opened = await this.openPractice(
            active,
            this.state.preferences.selectedPart,
            this.contextBars(),
          );
          if (opened !== true) {
            return { ok: false, message: "The host did not prepare the practice track." };
          }
        }
        const applied = await this.practice?.applyAssistantAction?.(action);
        return applied === true
          ? { ok: true, message: "" }
          : { ok: false, message: "The practice adapter rejected the confirmed playback setting." };
      }
      case "select_voice": {
        const opened = await this.openPractice(active, action.params.part, this.contextBars());
        if (opened !== true) {
          return { ok: false, message: "The host did not create the selected practice part." };
        }
        if (this.score && !this.score.setPartFilter(action.params.part)) {
          return { ok: false, message: "The selected part is unavailable in the score pane." };
        }
        this.state = studioReducer(this.state, {
          type: "score/part-selected",
          part: action.params.part,
        });
        this.ui.render(this.state);
        await this.setCoachContext(active, action.params.part, this.contextBars());
        await this.savePreferences();
        return { ok: true, message: "" };
      }
      case "apply_edit": {
        const editor = this.editor;
        if (editor?.applyAssistantProposal === undefined) {
          return { ok: false, message: "Editing is not available right now." };
        }
        const edit = await editor.applyAssistantProposal(active, action.params);
        if (!edit.ok) return { ok: false, message: edit.message };
        try {
          await this.publishAssistantScore(edit.reference);
        } catch (error) {
          const reason = error instanceof Error
            ? error.message
            : "The new score could not be published in Studio.";
          return {
            ok: false,
            partial: true,
            committedReference: edit.reference,
            message:
              `The host created reference ${edit.reference.id}, ` +
              `version ${edit.reference.version}, but local publication failed. ${reason}`,
          };
        }
        return { ok: true, message: "" };
      }
      case "prepare_export": {
        const result = await this.prepareExportOutcome(action.variant);
        return result.ok
          ? { ok: true, message: "", prepared: result }
          : { ok: false, message: result.error.error };
      }
      case "download_export": {
        const current = this.currentPreparedExport();
        if (
          proposalPreparedExport === undefined ||
          current !== proposalPreparedExport
        ) {
          return { ok: false, message: "No prepared export belongs to this proposal." };
        }
        const prepared = proposalPreparedExport;
        const request = this.exportRequest;
        const contextVersion = this.preparedExportContextVersion;
        const delivered = await this.exports.deliver(
          prepared,
          { signal: this.exportAbort?.signal },
        );
        if (
          request !== this.exportRequest ||
          contextVersion !== this.assistantContextVersion()
        ) {
          this.invalidateExportPreparation();
          return {
            ok: false,
            message: "The Studio context changed while the export was being downloaded.",
          };
        }
        this.ui.showExportDelivery(delivered);
        if (delivered.ok) return { ok: true, message: "" };
        return {
          ok: false,
          partial: delivered.state === "partial",
          message: delivered.error.error,
        };
      }
    }
  }

  private async publishAssistantScore(reference: StudioReference): Promise<void> {
    const request = ++this.contextRequest;
    this.invalidateExportPreparation();
    this.comparison?.clear();
    this.editor?.reset(
      `Assistant edit applied through StudioHost and created version ${reference.version}.`,
    );
    this.state = studioReducer(this.state, {
      type: "library/added",
      references: [reference],
    });
    this.state = studioReducer(this.state, {
      type: "score/selected",
      reference,
    });
    this.ui.render(this.state);
    await this.savePreferences();
    if (request !== this.contextRequest) {
      throw new Error(
        "The assistant edit created a score version, but the Studio context changed before it opened.",
      );
    }
    const opened = await this.openContext(request, reference, true);
    if (!opened) {
      throw new Error(
        "The assistant edit created a score version, but the new practice context could not be opened.",
      );
    }
  }

  private assistantCheckpoint(): {
    selectedPart: string | null;
    selectedBars: BarRange | null;
    activeScore: StudioReference | null;
    practice: StudioPracticeSnapshot | undefined;
    preparedExport: PreparedExport | undefined;
    preparedExportContextVersion: string | undefined;
    exportFormat: string;
  } {
    const practice = this.practice?.snapshot?.();
    const preparedExport = this.currentPreparedExport();
    return {
      selectedPart: this.state.preferences.selectedPart,
      selectedBars: this.state.preferences.selectedBars,
      activeScore: this.state.preferences.activeScore,
      practice: practice === undefined ? undefined : structuredClone(practice),
      preparedExport: preparedExport === undefined
        ? undefined
        : structuredClone(preparedExport),
      preparedExportContextVersion: preparedExport === undefined
        ? undefined
        : this.preparedExportContextVersion,
      exportFormat: this.exportFormat,
    };
  }

  private async rollbackAssistant(
    checkpoint: ReturnType<StudioShell["assistantCheckpoint"]>,
    committedReference?: StudioReference,
  ): Promise<{ ok: true } | { ok: false; message: string }> {
    this.invalidateExportPreparation();
    const failures: string[] = [];
    const rollbackCheckpoint = committedReference === undefined
      ? checkpoint
      : {
          ...checkpoint,
          activeScore: committedReference,
          practice: undefined,
          preparedExport: undefined,
          preparedExportContextVersion: undefined,
        };
    const checkpointScore = rollbackCheckpoint.activeScore;
    const currentScore = this.state.preferences.activeScore;
    const currentPractice = this.practice?.snapshot?.();
    const scoreChanged = checkpointScore === null
      ? currentScore !== null
      : !sameReference(checkpointScore, currentScore);
    const trackChanged = rollbackCheckpoint.practice !== undefined &&
      (currentPractice === undefined ||
        rollbackCheckpoint.practice.trackId !== currentPractice.trackId);
    let scoreRestored = checkpointScore !== null &&
      sameReference(checkpointScore, currentScore);
    if (checkpointScore !== null && !scoreRestored) {
      ++this.contextRequest;
      this.state = studioReducer(this.state, {
        type: "library/added",
        references: [checkpointScore],
      });
      this.state = studioReducer(this.state, {
        type: "score/selected",
        reference: checkpointScore,
      });
      try {
        if (this.score) {
          scoreRestored = await this.score.open(
            checkpointScore,
            rollbackCheckpoint.selectedPart,
          );
        } else {
          scoreRestored = true;
        }
      } catch (error) {
        scoreRestored = false;
        failures.push(error instanceof Error
          ? error.message
          : "The original active score could not be reopened.");
      }
      if (!scoreRestored) failures.push("The original active score could not be restored.");
    } else if (checkpointScore === null && currentScore !== null) {
      failures.push("The original empty-score state could not be restored.");
    }

    const partChanged =
      this.state.preferences.selectedPart !== rollbackCheckpoint.selectedPart;
    if (partChanged) {
      const pane = this.score?.setPartFilter(
        rollbackCheckpoint.selectedPart,
      ) ?? true;
      if (!pane) failures.push("The original score part could not be restored in the score pane.");
      this.state = studioReducer(this.state, {
        type: "score/part-selected",
        part: rollbackCheckpoint.selectedPart,
      });
    }

    const barsChanged = !sameBars(
      this.state.preferences.selectedBars,
      rollbackCheckpoint.selectedBars,
    );
    if (barsChanged) {
      try {
        this.state = studioReducer(this.state, {
          type: "context/bars-selected",
          bars: rollbackCheckpoint.selectedBars,
        });
      } catch {
        failures.push("The original bars could not be restored.");
      }
    }
    const checkpointBars = rollbackCheckpoint.selectedBars ?? undefined;

    if (
      checkpointScore !== null &&
      rollbackCheckpoint.practice !== undefined &&
      (scoreChanged || partChanged || barsChanged || trackChanged || !scoreRestored)
    ) {
      try {
        const opened = await this.openPractice(
          checkpointScore,
          rollbackCheckpoint.selectedPart,
          checkpointBars,
        );
        if (opened !== true) failures.push("The original practice track could not be reopened.");
      } catch (error) {
        failures.push(error instanceof Error
          ? error.message
          : "The original practice track could not be reopened.");
      }
    }

    if (checkpointScore !== null && this.coach && (scoreChanged || partChanged || barsChanged)) {
      try {
        await this.setCoachContext(
          checkpointScore,
          rollbackCheckpoint.selectedPart,
          checkpointBars,
        );
      } catch (error) {
        failures.push(error instanceof Error
          ? error.message
          : "The original coaching context could not be restored.");
      }
    }

    if (this.practice?.restoreAssistantSnapshot !== undefined) {
      try {
        await this.practice.restoreAssistantSnapshot(
          rollbackCheckpoint.practice,
        );
        const restored = this.practice.snapshot?.();
        if (
          rollbackCheckpoint.practice !== undefined &&
          !samePracticeSnapshot(rollbackCheckpoint.practice, restored)
        ) {
          failures.push("The practice snapshot did not match after rollback.");
        }
      } catch (error) {
        failures.push(error instanceof Error
          ? error.message
          : "The original practice settings could not be restored.");
      }
    } else if (
      rollbackCheckpoint.practice !== undefined ||
      this.practice?.snapshot?.() !== undefined
    ) {
      failures.push("This Studio practice adapter cannot restore its checkpoint.");
    }

    this.exportFormat = rollbackCheckpoint.exportFormat;
    this.ui.showExportFormat?.(rollbackCheckpoint.exportFormat);
    if (rollbackCheckpoint.preparedExport !== undefined) {
      this.preparedExport = structuredClone(
        rollbackCheckpoint.preparedExport,
      );
      this.preparedExportContextVersion =
        rollbackCheckpoint.preparedExportContextVersion;
      if (
        rollbackCheckpoint.preparedExportContextVersion ===
        this.assistantContextVersion()
      ) {
        this.ui.showExportPreparation(this.preparedExport);
      } else {
        this.invalidateExportPreparation();
        failures.push("The original prepared export no longer matches the restored Studio context.");
      }
    }

    try {
      await this.savePreferences();
    } catch (error) {
      failures.push(error instanceof Error
        ? error.message
        : "The restored Studio preferences could not be saved.");
    }
    this.ui.render(this.state);
    return failures.length === 0
      ? { ok: true }
      : { ok: false, message: `Rollback failed: ${failures.join(" ")}` };
  }

  private async validAssistantProposal(
    proposal: import("@sheet-music-mcp/ui-kit/studio/StudioHost").AssistantProposal,
  ): Promise<{ ok: true } | { ok: false; message: string }> {
    const context = await this.assistantValidationContext();
    if (!context.ok) return context;
    const validation = validateAssistantProposal(proposal, context.context);
    return validation.ok ? { ok: true } : { ok: false, message: validation.message };
  }

  private async assistantValidationContext(): Promise<
    | { ok: true; context: AssistantValidationContext }
    | { ok: false; message: string }
  > {
    const activeScore = this.state.preferences.activeScore;
    if (activeScore === null) {
      return { ok: false, message: "The proposal no longer has an active score." };
    }
    const read = await this.host.read(activeScore);
    if (!read.ok || read.content.encoding !== "text") {
      return {
        ok: false,
        message: read.ok
          ? "The active score does not contain readable MusicXML."
          : read.error.error,
      };
    }
    const evidence = this.assistantEvidence().references;
    return {
      ok: true,
      context: {
        activeScore,
        counterpart: this.state.transient.library.counterpart ?? undefined,
        capabilities: this.state.transient.capabilities,
        contextVersion: this.assistantContextVersion(),
        sessionId: this.state.transient.assistant.sessionId,
        evidence,
        partIds: listParts(read.content.text).map((part) => part.id),
        practicePrepared: this.practice?.snapshot?.() !== undefined,
        now: Date.now(),
      },
    };
  }

  private assistantEvidence(): StudioAssistantEvidence {
    const references = new Map<string, StudioReference>();
    const summaries: string[] = [];
    const active = this.state.preferences.activeScore;
    const counterpart = this.state.transient.library.counterpart;
    if (active !== null) references.set(active.id, active);
    if (counterpart !== null) references.set(counterpart.id, counterpart);
    for (const evidence of [
      this.coach?.assistantEvidence?.(),
      this.comparison?.assistantEvidence?.(),
    ]) {
      if (evidence === undefined) continue;
      if (evidence.summary !== "") summaries.push(evidence.summary);
      for (const reference of evidence.references) {
        references.set(reference.id, reference);
      }
    }
    return {
      summary: [...new Set(summaries)].join("; "),
      references: [...references.values()],
    };
  }

  private assistantContextVersion(): string {
    const score = this.state.preferences.activeScore;
    const counterpart = this.state.transient.library.counterpart;
    const practice = this.practice?.snapshot?.();
    const evidence = this.assistantEvidence();
    const material = {
      schema: 3,
      score: referenceIdentity(score),
      part: this.state.preferences.selectedPart,
      bars: this.state.preferences.selectedBars,
      counterpart: referenceIdentity(counterpart),
      practice: practice === undefined
        ? { present: false }
        : {
            present: true,
            trackId: practice.trackId,
            duration: practice.duration,
            mixer: practice.mixer,
            partGains: practice.partGains,
            tempo: practice.tempo,
            loop: practice.loop,
            measures: practice.measures ?? null,
            countInBars: practice.countInBars,
            timbre: practice.timbre,
            playing: practice.playing,
          },
      evidence: {
        summary: evidence.summary,
        references: evidence.references.map(referenceIdentity),
        generation: fingerprint(JSON.stringify({
          summary: evidence.summary,
          references: evidence.references.map(referenceIdentity),
        })),
      },
      capabilities: capabilityIdentity(this.state.transient.capabilities),
      comparison: {
        filters: this.state.preferences.comparisonFilters,
        context: this.comparison?.assistantContext?.() ?? null,
      },
      edit: this.editor?.assistantContext?.() ?? null,
      export: {
        format: this.exportFormat,
        prepared: this.preparedExport === undefined
          ? null
          : {
              format: this.preparedExport.format,
              references: this.preparedExport.references.map(referenceIdentity),
              names: this.preparedExport.names,
            },
      },
      coach: this.coach?.assistantContext?.() ?? null,
    };
    return `studio-context-v3-${fingerprint(JSON.stringify(material))}`;
  }

  private async compareWithNewer(): Promise<void> {
    const newer = this.counterpartOffer;
    if (newer === undefined) return;
    await this.selectCounterpart(newer.id);
    await this.runComparison();
  }

  private async runComparison(history = false): Promise<void> {
    const reference = this.state.preferences.activeScore;
    const counterpart = this.state.transient.library.counterpart;
    if (reference === null || counterpart === null || this.comparison === undefined) {
      this.ui.showOperationStatus("Choose two score editions before comparing.");
      return;
    }
    this.counterpartOffer = undefined;
    const outcome = await this.comparison.compare(
      reference,
      counterpart,
      this.state.preferences.comparisonFilters,
      this.state.transient.library.scores,
      ...(history ? [{ history }] : []),
    );
    if (!outcome.ok) this.counterpartOffer = outcome.offer;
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
    this.exportFormat = format;
    await this.prepareExportOutcome(format);
  }

  private async prepareExportOutcome(
    format: string,
  ): Promise<PrepareExportOutcome> {
    this.exportFormat = format;
    const request = this.invalidateExportPreparation();
    const contextVersion = this.assistantContextVersion();
    const signal = this.exportAbort?.signal;
    const score = this.state.preferences.activeScore ?? undefined;
    const bars = this.state.preferences.selectedBars;
    const audio = this.practice?.audioOptions();
    const outcome = await this.exports.prepare({
      format,
      score,
      counterpart: this.state.transient.library.counterpart ?? undefined,
      filteredMusicXml: this.score?.filteredMusicXml(score),
      capabilities: this.state.transient.capabilities,
      audio: audio && { ...audio, measures: bars ? [bars[0], bars[1]] : undefined },
    }, { signal });
    if (request !== this.exportRequest) {
      return {
        ok: false,
        state: "failed",
        error: studioError(
          "CANCELED",
          "The export was superseded by a newer Studio context.",
        ),
      };
    }
    if (contextVersion !== this.assistantContextVersion()) {
      this.invalidateExportPreparation();
      const superseded: PrepareExportOutcome = {
        ok: false,
        state: "failed",
        error: studioError(
          "CANCELED",
          "The export context changed while it was being prepared.",
        ),
      };
      this.ui.showExportPreparation(superseded);
      return superseded;
    }
    this.preparedExport = outcome.ok ? outcome : undefined;
    this.preparedExportContextVersion = outcome.ok
      ? this.assistantContextVersion()
      : undefined;
    this.ui.showExportPreparation(outcome);
    return outcome;
  }

  private async deliverExport(): Promise<void> {
    const prepared = this.currentPreparedExport();
    if (prepared === undefined) {
      this.invalidateExportPreparation();
      this.ui.showOperationStatus("No export is ready to download.");
      return;
    }
    const request = this.exportRequest;
    const signal = this.exportAbort?.signal;
    const outcome = await this.exports.deliver(prepared, { signal });
    if (request !== this.exportRequest) return;
    if (this.preparedExportContextVersion !== this.assistantContextVersion()) {
      this.invalidateExportPreparation();
      this.ui.showOperationStatus(
        "No export is ready because the Studio context changed during delivery.",
      );
      return;
    }
    this.ui.showExportDelivery(outcome);
  }

  private currentPreparedExport(): PreparedExport | undefined {
    if (
      this.preparedExport === undefined ||
      this.preparedExportContextVersion !== this.assistantContextVersion()
    ) {
      return undefined;
    }
    return this.preparedExport;
  }

  private invalidateExportPreparation(): number {
    this.exportAbort?.abort();
    this.exportAbort = new AbortController();
    this.exports.invalidate();
    this.preparedExport = undefined;
    this.preparedExportContextVersion = undefined;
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

function sameReference(
  left: StudioReference,
  right: StudioReference | null,
): boolean {
  return right !== null &&
    left.id === right.id &&
    left.lineage === right.lineage &&
    left.version === right.version;
}

function samePracticeSnapshot(
  left: StudioPracticeSnapshot | undefined,
  right: StudioPracticeSnapshot | undefined,
): boolean {
  if (left === undefined || right === undefined) return left === right;
  return JSON.stringify(left.mixer) === JSON.stringify(right.mixer) &&
    left.tempo === right.tempo &&
    left.loop === right.loop &&
    JSON.stringify(left.measures ?? null) === JSON.stringify(right.measures ?? null) &&
    left.countInBars === right.countInBars &&
    left.timbre === right.timbre &&
    left.playing === right.playing &&
    left.duration === right.duration &&
    JSON.stringify(left.partGains) === JSON.stringify(right.partGains) &&
    Math.abs(left.position - right.position) <= 0.25;
}

function referenceIdentity(reference: StudioReference | null): readonly unknown[] | null {
  return reference === null
    ? null
    : [
        reference.id,
        reference.kind,
        reference.lineage,
        reference.version,
        reference.mediaType,
        reference.provenance,
      ];
}

function capabilityIdentity(
  capabilities: CapabilitySnapshot | undefined,
): unknown {
  if (capabilities === undefined) return null;
  return {
    assistant: capabilities.assistant,
    observedAt: capabilities.observedAt,
    servers: Object.fromEntries(
      Object.entries(capabilities.servers).map(([server, status]) => [
        server,
        {
          availability: status.availability,
          tools: [...status.tools],
          features: status.features === undefined ? null : [...status.features],
        },
      ]),
    ),
  };
}

function fingerprint(value: string): string {
  let first = 0x811c9dc5;
  let second = 0x9e3779b9;
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    first = Math.imul(first ^ code, 0x01000193);
    second = Math.imul(second ^ code, 0x85ebca6b);
  }
  return `${(first >>> 0).toString(36)}${(second >>> 0).toString(36)}`;
}

const NOT_CONNECTED = "Studio workflows are not connected to a host in this shell build.";
const NO_ASSISTANT = "No assistant is configured for this Studio.";

/**
 * The host of a build with no cross-server host: every method settles with the documented
 * unavailable outcome instead of throwing, as the StudioHost contract requires (STU-2).
 */
export class UnavailableStudioHost implements StudioHost {
  async discover(_options?: RequestOptions): Promise<CapabilitySnapshot> {
    return {
      servers: Object.fromEntries(
        SERVER_IDS.map((server): [string, ServerStatus] => [
          server,
          { server, availability: "not_configured", tools: [] },
        ]),
      ) as CapabilitySnapshot["servers"],
      assistant: "not_configured",
      observedAt: new Date().toISOString(),
    };
  }

  async invoke(_call: ToolCall, _options?: InvokeOptions): Promise<InvokeOutcome> {
    return { ok: false, state: "failed", error: studioError("SERVER_UNAVAILABLE", NOT_CONNECTED) };
  }

  async read(_reference: StudioReference, _options?: RequestOptions): Promise<ReadOutcome> {
    return { ok: false, error: studioError("SERVER_UNAVAILABLE", NOT_CONNECTED) };
  }

  async deliver(_request: DeliveryRequest, _options?: RequestOptions): Promise<DeliveryOutcome> {
    return { ok: false, error: studioError("SERVER_UNAVAILABLE", NOT_CONNECTED) };
  }

  async importFiles(_request: ImportRequest, _options?: RequestOptions): Promise<ImportOutcome> {
    return { ok: false, error: studioError("SERVER_UNAVAILABLE", NOT_CONNECTED) };
  }

  async ask(_request: AssistantRequest, _options?: RequestOptions): Promise<AssistantOutcome> {
    return { ok: false, error: studioError("ASSISTANT_UNAVAILABLE", NO_ASSISTANT) };
  }
}
