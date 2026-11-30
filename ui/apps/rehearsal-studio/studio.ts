import type {
  ProposedAction,
  StudioHost,
} from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import { listParts } from "@sheet-music-mcp/ui-kit/score/parts";
import { resolveCapability } from "@sheet-music-mcp/ui-kit/studio/capabilityMap";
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
import {
  readAssistantReply,
  validateAssistantProposal,
  type AssistantValidationContext,
} from "./assistant.ts";
import type {
  StudioPracticeSnapshot,
} from "./practice.ts";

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
    sendAssistantMessage(text: string): Promise<void>;
    reviewAssistantProposal(id: string): Promise<void>;
    rejectAssistantProposal(): void;
    confirmAssistantProposal(): Promise<void>;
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
  snapshot?(): StudioPracticeSnapshot | undefined;
  applyAssistantAction?(
    action: Extract<ProposedAction, {
      action: "set_playing" | "set_tempo" | "set_loop"
    }>,
  ): Promise<boolean>;
  restoreAssistantSnapshot?(snapshot: StudioPracticeSnapshot): Promise<void>;
}

export interface StudioCoachPort {
  setContext(reference: StudioReference, selectedPart: string | null): Promise<void>;
  assistantEvidence?(): StudioAssistantEvidence;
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
  assistantEvidence?(): StudioAssistantEvidence;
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
  private exportRequest = 0;
  private exportAbort: AbortController | undefined;
  private contextRequest = 0;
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
        ? "Assistant capabilities are still being discovered."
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
    let proposalExport: PreparedExport | undefined;
    let outcome: { ok: boolean; state?: "partial"; message: string } = {
      ok: false,
      message: "The confirmed proposal could not be applied.",
    };
    try {
      outcome = { ok: true, message: "" };
      for (const action of proposal.actions) {
        const actionOutcome = await this.applyAssistantAction(action, proposalExport);
        if ("prepared" in actionOutcome && actionOutcome.prepared !== undefined) {
          proposalExport = actionOutcome.prepared;
        }
        if (!actionOutcome.ok) {
          outcome = {
            ok: false,
            state: actionOutcome.partial || applied > 0 ? "partial" : undefined,
            message: actionOutcome.message,
          };
          break;
        }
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
    const rollback = await this.rollbackAssistant(checkpoint);
    const prefix = outcome.state === "partial"
      ? `Proposal partially applied (${applied} of ${proposal.actions.length} actions completed).`
      : `Proposal not applied (${applied} of ${proposal.actions.length} actions completed).`;
    const message = [
      prefix,
      outcome.message,
      rollback
        ? "Earlier local settings were restored."
        : "Some earlier local settings could not be restored; the host reported no rollback guarantee.",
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
    prepared: PreparedExport | undefined,
  ): Promise<{
    ok: boolean;
    partial?: boolean;
    message: string;
    prepared?: PreparedExport;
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
          const opened = await this.practice?.open(
            active,
            this.state.preferences.selectedPart,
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
        const opened = await this.practice?.open(active, action.params.part);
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
        await this.coach?.setContext(active, action.params.part);
        await this.savePreferences();
        return { ok: true, message: "" };
      }
      case "apply_edit": {
        const editor = this.editor;
        if (editor?.applyAssistantProposal === undefined) {
          return { ok: false, message: "The edit adapter is unavailable in this Studio host." };
        }
        const edit = await editor.applyAssistantProposal(active, action.params);
        if (!edit.ok) return { ok: false, message: edit.message };
        await this.publishAssistantScore(edit.reference);
        return { ok: true, message: "" };
      }
      case "prepare_export": {
        const result = await this.exports.prepare({
          format: action.variant,
          score: active,
          counterpart: this.state.transient.library.counterpart ?? undefined,
          filteredMusicXml: this.score?.filteredMusicXml(active),
          capabilities: this.state.transient.capabilities,
          audio: this.practice?.audioOptions(),
        });
        this.ui.showExportPreparation(result);
        return result.ok
          ? { ok: true, message: "", prepared: result }
          : { ok: false, message: result.error.error };
      }
      case "download_export": {
        if (prepared === undefined) {
          return { ok: false, message: "No prepared export belongs to this proposal." };
        }
        const delivered = await this.exports.deliver(prepared);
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
    if (request === this.contextRequest) {
      await this.openContext(
        request,
        reference,
        this.state.preferences.selectedPart,
        true,
      );
    }
  }

  private assistantCheckpoint(): {
    selectedPart: string | null;
    activeScore: StudioReference | null;
    practice: StudioPracticeSnapshot | undefined;
  } {
    return {
      selectedPart: this.state.preferences.selectedPart,
      activeScore: this.state.preferences.activeScore,
      practice: this.practice?.snapshot?.(),
    };
  }

  private async rollbackAssistant(
    checkpoint: ReturnType<StudioShell["assistantCheckpoint"]>,
  ): Promise<boolean> {
    let restored = true;
    const active = this.state.preferences.activeScore;
    if (
      checkpoint.activeScore !== null &&
      sameReference(checkpoint.activeScore, active)
    ) {
      if (this.state.preferences.selectedPart !== checkpoint.selectedPart) {
        const opened = await this.practice?.open(
          checkpoint.activeScore,
          checkpoint.selectedPart,
        );
        const pane = this.score?.setPartFilter(checkpoint.selectedPart) ?? true;
        if (opened !== true || !pane) restored = false;
        this.state = studioReducer(this.state, {
          type: "score/part-selected",
          part: checkpoint.selectedPart,
        });
        await this.coach?.setContext(checkpoint.activeScore, checkpoint.selectedPart);
        await this.savePreferences();
      }
    } else {
      restored = false;
    }
    if (
      checkpoint.practice !== undefined &&
      this.practice?.restoreAssistantSnapshot !== undefined
    ) {
      try {
        await this.practice.restoreAssistantSnapshot(checkpoint.practice);
      } catch {
        restored = false;
      }
    }
    this.ui.render(this.state);
    return restored;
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
    return JSON.stringify({
      score: score === null
        ? null
        : [score.id, score.lineage, score.version],
      part: this.state.preferences.selectedPart,
      counterpart: counterpart === null
        ? null
        : [counterpart.id, counterpart.lineage, counterpart.version],
      practice: practice === undefined
        ? null
        : [
            practice.tempo,
            practice.loop,
            practice.playing,
            practice.measures ?? null,
          ],
    });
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

function sameReference(
  left: StudioReference,
  right: StudioReference | null,
): boolean {
  return right !== null &&
    left.id === right.id &&
    left.lineage === right.lineage &&
    left.version === right.version;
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
