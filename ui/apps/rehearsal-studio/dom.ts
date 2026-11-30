import type { HostContext } from "@sheet-music-mcp/ui-kit/host/HostBridge";
import type { RendererEngine } from "@sheet-music-mcp/ui-kit/score/ScoreRenderer";
import type { StudioReference } from "@sheet-music-mcp/ui-kit/studio/references";
import { applyTheme } from "@sheet-music-mcp/ui-kit/theme";
import { DialogBoundary, focusWorkflowTabs, LiveRegion } from "./a11y.ts";
import type {
  DeliverExportOutcome,
  PrepareExportOutcome,
} from "./export.ts";
import type { StudioState, StudioWorkflow } from "./model.ts";
import { isStudioWorkflow, workflowLabel } from "./model.ts";
import type { StudioScoreUi } from "./score.ts";
import type { StudioUi } from "./studio.ts";

function required<T extends HTMLElement>(root: ParentNode, selector: string): T {
  const element = root.querySelector<T>(selector);
  if (!element) throw new Error(`Studio index is missing ${selector}.`);
  return element;
}

const WORKFLOW_SUMMARIES: Readonly<Record<StudioWorkflow, string>> = {
  library: "Build a versioned library of scores and recent work.",
  import: "Choose source files through the host and track recognition jobs.",
  review: "Review warnings before a recognized score is accepted.",
  view: "Read and navigate an opaque score reference.",
  practice: "Set a local mix, tempo, count-in and loop.",
  coach: "Capture a take and inspect position and pitch findings.",
  edit: "Preview typed edits and create a new score version.",
  compare: "Compare score editions with linked, filtered findings.",
  export: "Coordinate delivery of supported score artifacts.",
  setup: "Separate server availability from workflow capability.",
};

export class StudioDom implements StudioUi, StudioScoreUi {
  private readonly tablist: HTMLElement;
  private readonly tabs: readonly HTMLButtonElement[];
  private readonly panels: readonly HTMLElement[];
  private readonly assistant: HTMLElement;
  private readonly assistantToggle: HTMLButtonElement;
  private readonly capabilitiesButton: HTMLButtonElement;
  private readonly capabilitiesDialog: HTMLDialogElement;
  private readonly dialogBoundary: DialogBoundary;
  private readonly live: LiveRegion;
  private readonly connection: HTMLElement;
  private readonly title: HTMLElement;
  private readonly summary: HTMLElement;
  private readonly capabilitiesSummary: HTMLElement;
  private readonly capabilitiesList: HTMLElement;
  private readonly preferenceError: HTMLElement;
  private readonly persistenceStatus: HTMLElement;
  private readonly persistenceLive: LiveRegion;
  private readonly activeScore: HTMLElement;
  private readonly addScores: HTMLButtonElement;
  private readonly libraryEmpty: HTMLElement;
  private readonly libraryScores: HTMLElement;
  private readonly recentBlock: HTMLElement;
  private readonly recentScores: HTMLElement;
  private readonly scorePage: HTMLElement;
  private readonly scoreNotice: HTMLElement;
  private readonly scorePageLabel: HTMLElement;
  private readonly scoreZoomLabel: HTMLElement;
  private readonly scoreEngine: HTMLElement;
  private readonly scorePart: HTMLSelectElement;
  private readonly scoreStatus: HTMLElement;
  private readonly previousScorePage: HTMLButtonElement;
  private readonly nextScorePage: HTMLButtonElement;
  private readonly exportFormat: HTMLSelectElement;
  private readonly exportCounterpartLabel: HTMLElement;
  private readonly exportCounterpart: HTMLSelectElement;
  private readonly prepareExport: HTMLButtonElement;
  private readonly deliverExport: HTMLButtonElement;
  private readonly exportStatus: HTMLElement;
  private readonly operationStatus: HTMLElement;
  private controls:
    | Parameters<StudioUi["bind"]>[0]
    | undefined;

  constructor(private readonly doc: Document) {
    this.tablist = required(doc, "#workflow-tabs");
    this.tabs = [...doc.querySelectorAll<HTMLButtonElement>('[role="tab"][data-workflow]')];
    this.panels = [...doc.querySelectorAll<HTMLElement>('[role="tabpanel"][data-workflow]')];
    this.assistant = required(doc, "#studio-assistant");
    this.assistantToggle = required(doc, "#assistant-toggle");
    this.capabilitiesButton = required(doc, "#capabilities-button");
    this.capabilitiesDialog = required(doc, "#capabilities-dialog");
    this.dialogBoundary = new DialogBoundary(this.capabilitiesDialog);
    this.live = new LiveRegion(required(doc, "#studio-status"));
    this.connection = required(doc, "#connection-status");
    this.title = required(doc, "#studio-title");
    this.summary = required(doc, "#workspace-summary");
    this.capabilitiesSummary = required(doc, "#capabilities-summary");
    this.capabilitiesList = required(doc, "#capabilities-list");
    this.preferenceError = required(doc, "#preference-error");
    this.persistenceStatus = required(doc, "#persistence-status");
    this.persistenceLive = new LiveRegion(this.persistenceStatus);
    this.activeScore = required(doc, "#active-score");
    this.addScores = required(doc, "#add-scores");
    this.libraryEmpty = required(doc, "#library-empty");
    this.libraryScores = required(doc, "#library-scores");
    this.recentBlock = required(doc, "#recent-block");
    this.recentScores = required(doc, "#recent-scores");
    this.scorePage = required(doc, "#score-page");
    this.scoreNotice = required(doc, "#score-notice");
    this.scorePageLabel = required(doc, "#score-page-label");
    this.scoreZoomLabel = required(doc, "#score-zoom-label");
    this.scoreEngine = required(doc, "#score-engine");
    this.scorePart = required(doc, "#score-part");
    this.scoreStatus = required(doc, "#score-status");
    this.previousScorePage = required(doc, "#score-previous");
    this.nextScorePage = required(doc, "#score-next");
    this.exportFormat = required(doc, "#export-format");
    this.exportCounterpartLabel = required(doc, "#export-counterpart-label");
    this.exportCounterpart = required(doc, "#export-counterpart");
    this.prepareExport = required(doc, "#prepare-export");
    this.deliverExport = required(doc, "#deliver-export");
    this.exportStatus = required(doc, "#export-status");
    this.operationStatus = required(doc, "#operation-status");
  }

  bind(controls: Parameters<StudioUi["bind"]>[0]): void {
    this.controls = controls;
    for (const tab of this.tabs) {
      tab.addEventListener("click", () => {
        const workflow = tab.dataset.workflow;
        if (isStudioWorkflow(workflow)) void controls.selectWorkflow(workflow);
      });
    }
    focusWorkflowTabs(this.tablist, async (tab) => {
      const workflow = tab.dataset.workflow;
      if (isStudioWorkflow(workflow)) await controls.selectWorkflow(workflow);
    });
    this.assistantToggle.addEventListener("click", () => void controls.toggleAssistant());
    this.capabilitiesButton.addEventListener("click", () => controls.openCapabilities());
    required<HTMLButtonElement>(this.doc, "#capabilities-close").addEventListener(
      "click",
      () => controls.closeCapabilities(),
    );
    this.capabilitiesDialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      controls.closeCapabilities();
    });
    this.addScores.addEventListener("click", () => void controls.importScores());
    const selectFromList = (event: Event) => {
      const button = (event.target as Element).closest<HTMLButtonElement>(
        "[data-score-id]",
      );
      if (button?.dataset.scoreId) void controls.selectScore(button.dataset.scoreId);
    };
    this.libraryScores.addEventListener("click", selectFromList);
    this.recentScores.addEventListener("click", selectFromList);
    this.scorePart.addEventListener("change", () => {
      void controls.selectPart(this.scorePart.value || null);
    });
    this.previousScorePage.addEventListener("click", controls.previousScorePage);
    this.nextScorePage.addEventListener("click", controls.nextScorePage);
    required<HTMLButtonElement>(this.doc, "#score-zoom-out").addEventListener(
      "click",
      controls.zoomOut,
    );
    required<HTMLButtonElement>(this.doc, "#score-zoom-in").addEventListener(
      "click",
      controls.zoomIn,
    );
    this.exportCounterpart.addEventListener("change", () => {
      void controls.selectCounterpart(this.exportCounterpart.value || null);
    });
    this.exportFormat.addEventListener("change", () => {
      this.exportCounterpartLabel.hidden = this.exportFormat.value !== "annotated";
      controls.selectExportFormat(this.exportFormat.value);
    });
    this.prepareExport.addEventListener("click", () => {
      this.deliverExport.disabled = true;
      void controls.prepareExport(this.exportFormat.value);
    });
    this.deliverExport.addEventListener("click", () => {
      void controls.deliverExport();
    });
    let frame = 0;
    new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => controls.resizeScore(this.scoreContainerWidth()));
    }).observe(this.scorePage);
  }

  render(state: StudioState): void {
    for (const tab of this.tabs) {
      const selected = tab.dataset.workflow === state.preferences.activeWorkflow;
      tab.setAttribute("aria-selected", String(selected));
      tab.tabIndex = selected ? 0 : -1;
    }
    for (const panel of this.panels) {
      panel.hidden = panel.dataset.workflow !== state.preferences.activeWorkflow;
    }

    this.title.textContent = workflowLabel(state.preferences.activeWorkflow);
    this.summary.textContent = WORKFLOW_SUMMARIES[state.preferences.activeWorkflow];
    this.assistant.hidden = !state.preferences.assistantOpen;
    this.assistantToggle.textContent = state.preferences.assistantOpen
      ? "Hide assistant"
      : "Show assistant";
    this.assistantToggle.setAttribute("aria-expanded", String(state.preferences.assistantOpen));
    this.renderLibrary(state);
    this.renderExportContext(state);
    this.renderConnection(state);
    this.live.announce(state.transient.liveMessage);

    if (state.transient.dialog === "capabilities") this.dialogBoundary.open();
    else this.dialogBoundary.close();
  }

  showPreferenceError(message: string): void {
    this.preferenceError.textContent = `Stored preferences were ignored: ${message}`;
    this.preferenceError.hidden = false;
    this.live.announce(this.preferenceError.textContent);
  }

  showPersistenceStatus(status: "available" | "unavailable"): void {
    if (status === "available") {
      this.persistenceStatus.textContent = "";
      this.persistenceStatus.hidden = true;
      return;
    }
    this.persistenceStatus.hidden = false;
    this.persistenceLive.announce(
      "Preference persistence is unavailable in this host. Studio changes last only for this page.",
    );
  }

  showOperationStatus(message: string): void {
    this.operationStatus.textContent = message;
    this.operationStatus.hidden = false;
    this.live.announce(message);
  }

  clearExportPreparation(): void {
    this.deliverExport.disabled = true;
    this.exportStatus.textContent = "No export prepared.";
  }

  showExportPreparation(outcome: PrepareExportOutcome): void {
    if (outcome.ok) {
      this.deliverExport.disabled = false;
      const count = outcome.references.length;
      this.exportStatus.textContent =
        `${workflowLabel("export")} ready: ${count} artifact${count === 1 ? "" : "s"}.`;
      return;
    }
    this.deliverExport.disabled = true;
    this.exportStatus.textContent = [
      outcome.error.error,
      outcome.error.hint,
    ].filter(Boolean).join(" ");
  }

  showExportDelivery(outcome: DeliverExportOutcome): void {
    if (outcome.ok) {
      this.exportStatus.textContent =
        `Download offered: ${outcome.receipts.map((receipt) => receipt.name).join(", ")}.`;
      return;
    }
    this.exportStatus.textContent = [
      outcome.error.error,
      outcome.error.hint,
    ].filter(Boolean).join(" ");
  }

  showScorePage(svg: string, page: number, pageCount: number): void {
    this.scorePage.innerHTML = svg;
    this.scorePage.hidden = false;
    this.scoreNotice.hidden = true;
    this.scorePageLabel.textContent = `Page ${page} / ${pageCount}`;
    this.previousScorePage.disabled = page <= 1;
    this.nextScorePage.disabled = page >= pageCount;
  }

  showScoreNotice(text: string): void {
    this.scoreNotice.textContent = text;
    this.scoreNotice.hidden = false;
    this.scorePage.hidden = true;
    this.scorePageLabel.textContent = "No page";
    this.previousScorePage.disabled = true;
    this.nextScorePage.disabled = true;
  }

  showScoreZoom(factor: number): void {
    this.scoreZoomLabel.textContent = `${Math.round(factor * 100)}%`;
  }

  showScoreEngine(engine: RendererEngine): void {
    this.scoreEngine.dataset.engine = engine;
    this.scoreEngine.textContent = engine === "wasm"
      ? "Notation rendered in this Studio pane (Verovio WebAssembly)."
      : "Notation rendered by render-mcp.";
    this.scoreEngine.hidden = false;
  }

  showScoreParts(
    parts: { id: string; name: string }[],
    selected: string | null,
  ): void {
    this.scorePart.replaceChildren(
      new Option("All parts", ""),
      ...parts.map((part) => new Option(part.name, part.id)),
    );
    this.scorePart.value = selected ?? "";
    this.scorePart.disabled = parts.length === 0;
  }

  showScoreStatus(text: string): void {
    this.scoreStatus.textContent = text;
  }

  scoreContainerWidth(): number {
    return Math.max(0, this.scorePage.clientWidth);
  }

  applyHostContext(context: HostContext): void {
    applyTheme(this.doc.documentElement, context);
  }

  private renderLibrary(state: StudioState): void {
    const { activeScore, recentScores } = state.preferences;
    const scores = state.transient.library.scores;
    this.activeScore.textContent = activeScore === null
      ? "No score selected."
      : `Active score: ${activeScore.label ?? "Untitled"} (version ${activeScore.version})`;
    this.addScores.disabled = state.transient.connection !== "ready";
    this.libraryEmpty.hidden = scores.length > 0;
    this.libraryScores.replaceChildren(
      ...scores.map((reference) => this.scoreItem(reference, reference.id === activeScore?.id)),
    );
    this.recentBlock.hidden = recentScores.length === 0;
    this.recentScores.replaceChildren(
      ...recentScores.map((reference) =>
        this.scoreItem(reference, reference.id === activeScore?.id),
      ),
    );
  }

  private scoreItem(reference: StudioReference, selected: boolean): HTMLLIElement {
    const item = this.doc.createElement("li");
    const button = this.doc.createElement("button");
    button.type = "button";
    button.dataset.scoreId = reference.id;
    button.setAttribute("aria-pressed", String(selected));
    const name = this.doc.createElement("strong");
    name.textContent = reference.label ?? "Untitled score";
    const version = this.doc.createElement("span");
    version.textContent = `Version ${reference.version}`;
    button.append(name, version);
    item.append(button);
    return item;
  }

  private renderExportContext(state: StudioState): void {
    const { activeScore } = state.preferences;
    const choices = state.transient.library.scores.filter(
      (reference) => reference.id !== activeScore?.id,
    );
    this.exportCounterpart.replaceChildren(
      new Option("Choose a comparison score", ""),
      ...choices.map(
        (reference) =>
          new Option(reference.label ?? `Score ${reference.id}`, reference.id),
      ),
    );
    this.exportCounterpart.value =
      state.transient.library.counterpart?.id ?? "";
    this.exportCounterpartLabel.hidden = this.exportFormat.value !== "annotated";
    this.prepareExport.disabled = false;
  }

  private renderConnection(state: StudioState): void {
    const { capabilities, connection } = state.transient;
    if (connection === "ready" && capabilities) {
      const count = Object.keys(capabilities.servers).length;
      this.connection.textContent = `${count} servers discovered. No workflow operation has run.`;
      this.capabilitiesSummary.textContent =
        "Configured server availability was discovered through StudioHost.";
      this.capabilitiesList.replaceChildren(
        ...Object.values(capabilities.servers).map((server) => {
          const item = this.doc.createElement("li");
          const name = this.doc.createElement("strong");
          const availability = this.doc.createElement("span");
          name.textContent = server.server;
          availability.textContent = server.availability.replaceAll("_", " ");
          item.append(name, availability);
          return item;
        }),
      );
      return;
    }
    if (connection === "unavailable") {
      this.connection.textContent = "Studio host unavailable. No workflow operation has run.";
      this.capabilitiesSummary.textContent =
        "No StudioHost is connected in this shell build. Workflow actions are not available.";
      this.capabilitiesList.replaceChildren();
      return;
    }
    this.connection.textContent = "Connecting to the Studio host…";
  }
}
