import { formatPercent } from "@sheet-music-mcp/ui-kit/format";
import type {
  DisplayMode,
  HostContext,
} from "@sheet-music-mcp/ui-kit/host/HostBridge";
import type { RendererEngine } from "@sheet-music-mcp/ui-kit/score/ScoreRenderer";
import type { StudioReference } from "@sheet-music-mcp/ui-kit/studio/references";
import {
  resolveCapability,
  type StudioActionId,
} from "@sheet-music-mcp/ui-kit/studio/capabilityMap";
import { applyTheme } from "@sheet-music-mcp/ui-kit/theme";
import { applyDeviceCapabilities } from "@sheet-music-mcp/ui-kit/device";
import {
  DialogBoundary,
  focusControlGroup,
  focusWorkflowTabs,
  LiveRegion,
  ResponsiveDialogBoundary,
  DRAWER_MAX_WIDTH,
  SHEET_MAX_WIDTH,
  assistantPresentation,
} from "./a11y.ts";
import type {
  DeliverExportOutcome,
  PrepareExportOutcome,
} from "./export.ts";
import type { StudioState, StudioWorkflow } from "./model.ts";
import { isStudioWorkflow, shownWorkflow, workflowLabel } from "./model.ts";
import type { StudioScoreUi } from "./score.ts";
import type { StudioUi } from "./studio.ts";
import type {
  StudioEditUi,
  StudioEditView,
} from "./edit.ts";
import type {
  ComparisonUi,
  ComparisonView,
} from "./comparison.ts";
import type {
  RecognitionUi,
  RecognitionView,
} from "./recognition.ts";
import { PDF_MISSING_HINT } from "./pageSources.ts";
import {
  comparisonHandoffs,
  editHandoffs,
  recognitionHandoffs,
  type AcceptedEdit,
  type Handoff,
  type RecognitionPhase,
} from "./handoffs.ts";
import {
  proposalCardModel,
} from "./proposalCard.ts";
import {
  coachPartText,
  contextBarView,
  editSourceText,
  exportRangeNote,
  parseBarsInput,
  type BarRange,
  type ContextBarView,
} from "./contextBar.ts";
import { libraryPickerChoices, orderByUse, type PickerChoice } from "./libraryPicker.ts";
import { hasResume, resumeSummary, type ScoreResume } from "./resume.ts";
import {
  browserClipboard,
  copyText,
} from "../setup-doctor/clipboard.ts";
import {
  viewModel,
  type Row,
} from "../setup-doctor/report.ts";
import {
  setupDiagnosticsText,
  type StudioHealthReport,
} from "./setup.ts";
import {
  CONNECTING_TEXT,
  NOT_CONNECTED_TEXT,
  SERVERS_ATTENTION_TEXT,
  connectionStatus,
  type LastOperation,
} from "./status.ts";
import { setSvg } from "@sheet-music-mcp/ui-kit/score/sanitizeSvg";

function required<T extends HTMLElement>(root: ParentNode, selector: string): T {
  const element = root.querySelector<T>(selector);
  if (!element) throw new Error(`Studio index is missing ${selector}.`);
  return element;
}

const WORKFLOW_SUMMARIES: Readonly<Record<Exclude<StudioWorkflow, "library">, string>> = {
  import: "Choose source files and follow their recognition.",
  review: "Review warnings before a recognized score is accepted.",
  view: "Read and navigate an opaque score reference.",
  practice: "Set a local mix, tempo, count-in and loop.",
  coach: "Capture a take and inspect position and pitch findings.",
  edit: "Preview typed edits and create a new score version.",
  compare: "Compare score editions with linked, filtered findings.",
  export: "Coordinate delivery of supported score artifacts.",
  setup: "Check which servers and features are available.",
};

export class StudioDom implements StudioUi, StudioScoreUi, StudioEditUi, ComparisonUi, RecognitionUi {
  private readonly tablist: HTMLElement;
  private readonly tabs: readonly HTMLButtonElement[];
  private readonly panels: readonly HTMLElement[];
  private readonly assistant: HTMLDialogElement;
  private readonly assistantToggle: HTMLButtonElement;
  private readonly assistantBoundary: ResponsiveDialogBoundary;
  private readonly assistantForm: HTMLFormElement;
  private readonly assistantPrompt: HTMLTextAreaElement;
  private readonly assistantSend: HTMLButtonElement;
  private readonly assistantMessages: HTMLOListElement;
  private readonly assistantProposals: HTMLElement;
  private readonly assistantState: HTMLElement;
  private readonly assistantDialog: HTMLDialogElement;
  private readonly assistantDialogBoundary: DialogBoundary;
  private readonly proposalTitle: HTMLElement;
  private readonly proposalExplanation: HTMLElement;
  private readonly proposalEffects: HTMLOListElement;
  private readonly proposalBasedOn: HTMLElement;
  private readonly proposalSession: HTMLElement;
  private readonly proposalRequirementList: HTMLElement;
  private readonly proposalExpires: HTMLElement;
  private readonly proposalReject: HTMLButtonElement;
  private readonly proposalConfirm: HTMLButtonElement;
  private readonly capabilitiesButton: HTMLButtonElement;
  private readonly live: LiveRegion;
  private readonly connection: HTMLElement;
  private readonly title: HTMLElement;
  private readonly summary: HTMLElement;
  private readonly fullscreen: HTMLButtonElement;
  private readonly preferenceError: HTMLElement;
  private readonly persistenceStatus: HTMLElement;
  private readonly persistenceMessage: HTMLElement;
  private readonly persistenceDismiss: HTMLButtonElement;
  private readonly persistenceLive: LiveRegion;
  /** Set when the user dismisses the banner; in memory only, per page session. */
  private persistenceDismissed = false;
  private readonly activeScore: HTMLElement;
  // The rail and the narrow-screen context bar each hold one; CSS shows the one that fits.
  private readonly addScores: readonly HTMLButtonElement[];
  private readonly libraryEmpty: HTMLElement;
  private readonly libraryScores: HTMLElement;
  private readonly libraryPicker: HTMLSelectElement;
  private readonly libraryContinue: HTMLButtonElement;
  private readonly scorePage: HTMLElement;
  private readonly scoreNotice: HTMLElement;
  private readonly scorePageLabel: HTMLElement;
  private readonly scoreZoomLabel: HTMLElement;
  private readonly scoreEngine: HTMLElement;
  private readonly scorePart: HTMLSelectElement;
  private readonly coachPart: HTMLElement;
  private readonly practiceFocus: HTMLSelectElement;
  private readonly scoreStatus: HTMLElement;
  private readonly previousScorePage: HTMLButtonElement;
  private readonly nextScorePage: HTMLButtonElement;
  private readonly exportFormat: HTMLSelectElement;
  private readonly exportCounterpartLabel: HTMLElement;
  private readonly exportCounterpart: HTMLSelectElement;
  private readonly prepareExport: HTMLButtonElement;
  private readonly deliverExport: HTMLButtonElement;
  private readonly exportStatus: HTMLElement;
  private readonly editSource: HTMLElement;
  private readonly exportRange: HTMLElement;
  private readonly coachPartLabel: HTMLElement;
  private readonly contextPart: HTMLSelectElement;
  private readonly contextPartLabel: HTMLElement;
  private readonly contextPartName: HTMLElement;
  private readonly contextBars: HTMLButtonElement;
  private readonly contextBarsEditor: HTMLFormElement;
  private readonly contextFirstBar: HTMLInputElement;
  private readonly contextLastBar: HTMLInputElement;
  private readonly contextBarsMessage: HTMLElement;
  private contextView: ContextBarView | undefined;
  /** Whether the bars editor is open: DOM state only, never in the reducer. */
  private contextEditorOpen = false;
  private editNeedsPart = true;
  private readonly editLoad: HTMLButtonElement;
  private readonly editModeReview: HTMLButtonElement;
  private readonly editModeFull: HTMLButtonElement;
  private readonly editLayout: HTMLElement;
  private readonly editLayoutChanges: HTMLButtonElement;
  private readonly editLayoutFull: HTMLButtonElement;
  private readonly editReview: HTMLElement;
  private readonly editFull: HTMLElement;
  private readonly editText: HTMLTextAreaElement;
  private readonly editValidation: HTMLElement;
  private readonly editStatus: HTMLElement;
  private readonly editAccept: HTMLButtonElement;
  private readonly compareCounterpart: HTMLSelectElement;
  private readonly compareRun: HTMLButtonElement;
  private readonly compareStatus: HTMLElement;
  private readonly compareOffer: HTMLButtonElement;
  private readonly compareFilters: HTMLElement;
  private readonly compareSummary: HTMLElement;
  private readonly compareDifferences: HTMLOListElement;
  private readonly compareSelection: HTMLElement;
  private readonly operationStatus: HTMLElement;
  private readonly recognitionBrowse: HTMLButtonElement;
  private readonly recognitionStart: HTMLButtonElement;
  private readonly recognitionCancel: HTMLButtonElement;
  private readonly recognitionRerun: HTMLButtonElement;
  private readonly recognitionAccept: HTMLButtonElement;
  private readonly recognitionReviewWarnings: HTMLInputElement;
  private readonly recognitionSources: HTMLElement;
  private readonly recognitionStatus: HTMLElement;
  private readonly recognitionHandoffs: HTMLElement;
  private readonly reviewHandoffs: HTMLElement;
  private readonly editHandoffs: HTMLElement;
  private recognitionPhase: RecognitionPhase = "none";
  private readonly recognitionHeadline: HTMLElement;
  private readonly recognitionAdvice: HTMLElement;
  private readonly recognitionNote: HTMLElement;
  private readonly recognitionIssues: HTMLOListElement;
  private readonly recognitionPhoto: HTMLImageElement;
  private readonly recognitionScore: HTMLElement;
  private readonly setupCheck: HTMLButtonElement;
  private readonly setupCopy: HTMLButtonElement;
  private readonly setupSummary: HTMLElement;
  private readonly setupReports: HTMLElement;
  private readonly setupManualLabel: HTMLElement;
  private readonly setupManual: HTMLTextAreaElement;
  private editRevision = -1;
  private assistantContentKey = "";
  private setupReportsState: readonly StudioHealthReport[] | undefined;
  private renderedState: StudioState | undefined;
  private lastOperation: LastOperation | null = null;
  private practiceBlock: string | undefined;
  private coachBlock: string | undefined;
  private assistantOpen = false;
  private displayMode: DisplayMode = "inline";
  private fullscreenAvailable = false;
  private requestDisplayMode:
    | ((mode: DisplayMode) => Promise<void>)
    | undefined;
  private controls:
    | Parameters<StudioUi["bind"]>[0]
    | undefined;

  constructor(
    private readonly doc: Document,
    private readonly openExternal: (url: string) => Promise<void> = async () => {
      throw new Error("The host cannot open links.");
    },
  ) {
    this.tablist = required(doc, "#workflow-tabs");
    this.tabs = [...doc.querySelectorAll<HTMLButtonElement>('[role="tab"][data-workflow]')];
    this.panels = [...doc.querySelectorAll<HTMLElement>('[role="tabpanel"][data-workflow]')];
    this.assistant = required(doc, "#studio-assistant");
    this.assistantToggle = required(doc, "#assistant-toggle");
    const presentation = () =>
      assistantPresentation(this.doc.defaultView?.innerWidth ?? Number.POSITIVE_INFINITY);
    this.assistantBoundary = new ResponsiveDialogBoundary(
      this.assistant,
      presentation,
      () => this.assistantToggle,
    );
    for (const query of [DRAWER_MAX_WIDTH, SHEET_MAX_WIDTH]) {
      matchMedia(`(max-width: ${query}px)`).addEventListener("change", () => {
        this.assistantBoundary.sync(this.assistantOpen);
      });
    }
    this.assistant.addEventListener("keydown", (event) => {
      // A non-modal dialog gets no native cancel, so the sheet closes on Escape itself.
      if (event.key === "Escape" && presentation() === "sheet") {
        event.preventDefault();
        void this.controls?.toggleAssistant();
      }
    });
    this.assistantForm = required(doc, "#assistant-form");
    this.assistantPrompt = required(doc, "#assistant-prompt");
    this.assistantSend = required(doc, "#assistant-send");
    this.assistantMessages = required(doc, "#assistant-messages");
    this.assistantProposals = required(doc, "#assistant-proposals");
    this.assistantState = required(doc, "#assistant-state");
    this.assistantDialog = required(doc, "#assistant-proposal-dialog");
    this.assistantDialogBoundary = new DialogBoundary(this.assistantDialog);
    this.proposalTitle = required(doc, "#assistant-proposal-title");
    this.proposalExplanation = required(doc, "#assistant-proposal-explanation");
    this.proposalEffects = required(doc, "#assistant-proposal-effects");
    this.proposalBasedOn = required(doc, "#assistant-proposal-based-on");
    this.proposalSession = required(doc, "#assistant-proposal-session");
    this.proposalRequirementList = required(doc, "#assistant-proposal-capabilities");
    this.proposalExpires = required(doc, "#assistant-proposal-expires");
    this.proposalReject = required(doc, "#assistant-proposal-reject");
    this.proposalConfirm = required(doc, "#assistant-proposal-confirm");
    this.capabilitiesButton = required(doc, "#capabilities-button");
    this.live = new LiveRegion(required(doc, "#studio-status"));
    this.connection = required(doc, "#connection-status");
    this.title = required(doc, "#studio-title");
    this.summary = required(doc, "#workspace-summary");
    this.fullscreen = required(doc, "#studio-fullscreen");
    this.preferenceError = required(doc, "#preference-error");
    this.persistenceStatus = required(doc, "#persistence-status");
    this.persistenceMessage = required(doc, "#persistence-message");
    this.persistenceDismiss = required<HTMLButtonElement>(doc, "#persistence-dismiss");
    this.persistenceLive = new LiveRegion(this.persistenceMessage);
    this.persistenceDismiss.addEventListener("click", () => {
      this.persistenceDismissed = true;
      this.persistenceStatus.hidden = true;
    });
    this.activeScore = required(doc, "#active-score");
    this.addScores = [required<HTMLButtonElement>(doc, "#add-scores"), required<HTMLButtonElement>(doc, "#add-scores-bar")];
    this.libraryEmpty = required(doc, "#library-empty");
    this.libraryScores = required(doc, "#library-scores");
    this.libraryPicker = required(doc, "#library-select");
    this.libraryContinue = required(doc, "#library-continue");
    this.scorePage = required(doc, "#score-page");
    this.scoreNotice = required(doc, "#score-notice");
    this.scorePageLabel = required(doc, "#score-page-label");
    this.scoreZoomLabel = required(doc, "#score-zoom-label");
    this.scoreEngine = required(doc, "#score-engine");
    this.scorePart = required(doc, "#score-part");
    this.coachPart = required(doc, "#coach-part");
    this.practiceFocus = required(doc, "#practice-focus");
    this.scoreStatus = required(doc, "#score-status");
    this.previousScorePage = required(doc, "#score-previous");
    this.nextScorePage = required(doc, "#score-next");
    this.exportFormat = required(doc, "#export-format");
    this.exportCounterpartLabel = required(doc, "#export-counterpart-label");
    this.exportCounterpart = required(doc, "#export-counterpart");
    this.prepareExport = required(doc, "#prepare-export");
    this.deliverExport = required(doc, "#deliver-export");
    this.exportStatus = required(doc, "#export-status");
    this.editSource = required(doc, "#edit-source");
    this.exportRange = required(doc, "#export-range");
    this.coachPartLabel = required(doc, "#coach-part-label");
    this.contextPart = required(doc, "#context-part");
    this.contextPartLabel = required(doc, "#context-part-label");
    this.contextPartName = required(doc, "#context-part-name");
    this.contextBars = required(doc, "#context-bars");
    this.contextBarsEditor = required(doc, "#context-bars-editor");
    this.contextFirstBar = required(doc, "#context-first-bar");
    this.contextLastBar = required(doc, "#context-last-bar");
    this.contextBarsMessage = required(doc, "#context-bars-message");
    this.editLoad = required(doc, "#edit-load");
    this.editModeReview = required(doc, "#edit-mode-review");
    this.editModeFull = required(doc, "#edit-mode-full");
    this.editLayout = required(doc, "#edit-layout");
    this.editLayoutChanges = required(doc, "#edit-layout-changes");
    this.editLayoutFull = required(doc, "#edit-layout-full");
    this.editReview = required(doc, "#edit-review");
    this.editFull = required(doc, "#edit-full");
    this.editText = required(doc, "#edit-abc");
    this.editValidation = required(doc, "#edit-validation");
    this.editStatus = required(doc, "#edit-status");
    this.editAccept = required(doc, "#edit-accept");
    this.compareCounterpart = required(doc, "#compare-counterpart");
    this.compareRun = required(doc, "#compare-run");
    this.compareStatus = required(doc, "#compare-status");
    this.compareOffer = required(doc, "#compare-offer");
    this.compareFilters = required(doc, "#compare-filters");
    this.compareSummary = required(doc, "#compare-summary");
    this.compareDifferences = required(doc, "#compare-differences");
    this.compareSelection = required(doc, "#compare-selection");
    this.operationStatus = required(doc, "#operation-status");
    this.recognitionBrowse = required(doc, "#recognition-browse");
    this.recognitionStart = required(doc, "#recognition-start");
    this.recognitionCancel = required(doc, "#recognition-cancel");
    this.recognitionRerun = required(doc, "#recognition-rerun");
    this.recognitionAccept = required(doc, "#recognition-accept");
    this.recognitionReviewWarnings = required(doc, "#recognition-reviewed");
    this.recognitionSources = required(doc, "#recognition-sources");
    this.recognitionStatus = required(doc, "#recognition-status");
    this.recognitionHandoffs = required(doc, "#recognition-handoffs");
    this.reviewHandoffs = required(doc, "#review-handoffs");
    this.editHandoffs = required(doc, "#edit-handoffs");
    this.recognitionHeadline = required(doc, "#recognition-headline");
    this.recognitionAdvice = required(doc, "#recognition-advice");
    this.recognitionNote = required(doc, "#recognition-note");
    this.recognitionIssues = required(doc, "#recognition-issues");
    this.recognitionPhoto = required(doc, "#recognition-photo");
    this.recognitionScore = required(doc, "#recognition-score");
    this.setupCheck = required(doc, "#setup-check");
    this.setupCopy = required(doc, "#setup-copy");
    this.setupSummary = required(doc, "#setup-summary");
    this.setupReports = required(doc, "#setup-reports");
    this.setupManualLabel = required(doc, "#setup-manual-label");
    this.setupManual = required(doc, "#setup-manual");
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
    required<HTMLButtonElement>(this.doc, "#assistant-close").addEventListener(
      "click",
      () => void controls.toggleAssistant(),
    );
    this.assistant.addEventListener("cancel", (event) => {
      event.preventDefault();
      void controls.toggleAssistant();
    });
    this.fullscreen.addEventListener("click", () => {
      const target = this.displayMode === "fullscreen" ? "inline" : "fullscreen";
      void this.requestDisplayMode?.(target);
    });
    focusControlGroup(required(this.doc, "#score-toolbar"), "horizontal");
    focusControlGroup(this.recognitionIssues, "vertical");
    focusControlGroup(this.compareFilters, "horizontal");
    focusControlGroup(this.compareDifferences, "vertical", '[role="option"]');
    focusControlGroup(this.assistantProposals, "vertical");
    focusControlGroup(this.assistantDialog, "horizontal");
    const sendAssistant = () => {
      const text = this.assistantPrompt.value.trim();
      if (text === "") return;
      this.assistantPrompt.value = "";
      void controls.sendAssistantMessage(text);
    };
    this.assistantSend.addEventListener("click", sendAssistant);
    this.assistantForm.addEventListener("submit", (event) => {
      event.preventDefault();
      sendAssistant();
    });
    this.assistantProposals.addEventListener("click", (event) => {
      const button = (event.target as Element).closest<HTMLButtonElement>(
        "[data-proposal-id]",
      );
      if (button?.dataset.proposalId) {
        void controls.reviewAssistantProposal(button.dataset.proposalId);
      }
    });
    this.proposalReject.addEventListener(
      "click",
      controls.rejectAssistantProposal,
    );
    this.proposalConfirm.addEventListener(
      "click",
      () => void controls.confirmAssistantProposal(),
    );
    this.assistantDialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      controls.rejectAssistantProposal();
    });
    this.capabilitiesButton.addEventListener(
      "click",
      () => void controls.selectWorkflow("setup"),
    );
    this.setupCheck.addEventListener("click", () => void controls.checkSetup());
    this.setupCopy.addEventListener("click", () => {
      if (this.setupReportsState !== undefined) {
        void this.copyDiagnostics(this.setupReportsState);
      }
    });
    for (const button of this.addScores) {
      button.addEventListener("click", () => void controls.importScores());
    }
    this.libraryScores.addEventListener("click", (event) => {
      const target = event.target as Element;
      const resume = target.closest<HTMLButtonElement>("[data-continue-id]");
      if (resume?.dataset.continueId) {
        void controls.continueScore(resume.dataset.continueId);
        return;
      }
      const button = target.closest<HTMLButtonElement>("[data-score-id]");
      if (button?.dataset.scoreId) void controls.selectScore(button.dataset.scoreId);
    });
    this.libraryContinue.addEventListener("click", () => {
      if (this.libraryContinue.dataset.scoreId) {
        void controls.continueScore(this.libraryContinue.dataset.scoreId);
      }
    });
    // One active part: every selector writes it through the shell. The Coach
    // panel only displays the chosen part, so it is not a selector here.
    for (const select of [this.scorePart, this.practiceFocus]) {
      select.addEventListener("change", () => {
        void controls.selectPart(select.value || null);
      });
    }
    this.contextPart.addEventListener("change", () => {
      void controls.selectPart(this.contextPart.value || null);
    });
    this.contextBars.addEventListener("click", () => {
      if (this.contextEditorOpen) this.closeBarsEditor();
      else this.openBarsEditor();
    });
    // Hosts sandbox this frame without allow-forms, so a native submit never fires: Apply and
    // Enter run the same handler directly.
    const applyBars = () => {
      const parsed = parseBarsInput(
        this.contextFirstBar.value,
        this.contextLastBar.value,
        this.scoreBarRange(),
      );
      if (!parsed.ok) {
        const field = parsed.field === "first" ? this.contextFirstBar : this.contextLastBar;
        for (const input of [this.contextFirstBar, this.contextLastBar]) {
          input.removeAttribute("aria-invalid");
          input.removeAttribute("aria-describedby");
        }
        field.setAttribute("aria-invalid", "true");
        field.setAttribute("aria-describedby", "context-bars-message");
        this.contextBarsMessage.textContent = parsed.message;
        this.contextBarsMessage.hidden = false;
        field.focus();
        return;
      }
      this.closeBarsEditor();
      void controls.selectBars(parsed.bars);
    };
    required<HTMLButtonElement>(this.doc, "#context-bars-apply").addEventListener("click", applyBars);
    this.contextBarsEditor.addEventListener("submit", (event) => {
      event.preventDefault();
      applyBars();
    });
    for (const input of [this.contextFirstBar, this.contextLastBar]) {
      input.addEventListener("keydown", (event) => {
        if (event.key !== "Enter") return;
        event.preventDefault();
        applyBars();
      });
    }
    required<HTMLButtonElement>(this.doc, "#context-bars-all").addEventListener("click", () => {
      this.closeBarsEditor();
      void controls.selectBars(null);
    });
    required<HTMLButtonElement>(this.doc, "#context-bars-cancel").addEventListener("click", () => {
      this.closeBarsEditor();
    });
    this.contextBarsEditor.addEventListener("keydown", (event) => {
      if (event.key === "Escape") {
        event.preventDefault();
        this.closeBarsEditor();
      }
    });
    this.libraryPicker.addEventListener("change", () => {
      if (this.libraryPicker.value) void controls.selectScore(this.libraryPicker.value);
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
      if (this.renderedState !== undefined) {
        this.renderExportRange(this.renderedState);
        this.renderCapabilities(this.renderedState);
      }
    });
    this.prepareExport.addEventListener("click", () => {
      this.deliverExport.disabled = true;
      void controls.prepareExport(this.exportFormat.value);
    });
    this.deliverExport.addEventListener("click", () => {
      void controls.deliverExport();
    });
    this.editLoad.addEventListener("click", () => {
      void controls.loadEdit();
    });
    this.editModeReview.addEventListener("click", () => controls.setEditMode("review"));
    this.editModeFull.addEventListener("click", () => controls.setEditMode("full"));
    this.editLayoutChanges.addEventListener("click", () => controls.setEditLayout("changes"));
    this.editLayoutFull.addEventListener("click", () => controls.setEditLayout("full"));
    this.editText.addEventListener("input", () => controls.editText(this.editText.value));
    this.editReview.addEventListener("change", (event) => {
      const input = (event.target as HTMLElement).closest<HTMLInputElement>(
        "input[data-hunk]",
      );
      if (input?.dataset.hunk !== undefined) {
        controls.toggleEditHunk(Number(input.dataset.hunk));
      }
    });
    this.editAccept.addEventListener("click", () => void controls.acceptEdit());
    this.compareCounterpart.addEventListener("change", () => {
      void controls.selectCounterpart(this.compareCounterpart.value || null);
    });
    this.compareRun.addEventListener("click", () => void controls.runComparison());
    this.compareOffer.addEventListener("click", () => void controls.compareWithNewer());
    this.compareFilters.addEventListener("click", (event) => {
      const button = (event.target as Element).closest<HTMLButtonElement>(
        "button[data-category]",
      );
      if (button?.dataset.category) {
        void controls.toggleComparisonFilter(button.dataset.category);
      }
    });
    this.compareDifferences.addEventListener("click", (event) => {
      const button = (event.target as Element).closest<HTMLButtonElement>(
        "button[data-difference]",
      );
      if (button?.dataset.difference !== undefined) {
        controls.selectComparison(Number(button.dataset.difference));
      }
    });
    this.recognitionBrowse.addEventListener(
      "click",
      () => void controls.browseRecognition(),
    );
    this.recognitionStart.addEventListener(
      "click",
      () => void controls.startRecognition(),
    );
    this.recognitionCancel.addEventListener(
      "click",
      () => void controls.cancelRecognition(),
    );
    this.recognitionRerun.addEventListener(
      "click",
      () => void controls.rerunRecognition(),
    );
    this.recognitionAccept.addEventListener(
      "click",
      () => void controls.acceptRecognition(),
    );
    this.recognitionReviewWarnings.addEventListener("change", () => {
      controls.confirmRecognitionWarnings(this.recognitionReviewWarnings.checked);
    });
    this.recognitionIssues.addEventListener("click", (event) => {
      const button = (event.target as Element).closest<HTMLButtonElement>(
        "button[data-recognition-issue]",
      );
      if (button?.dataset.recognitionIssue !== undefined) {
        controls.selectRecognitionIssue(Number(button.dataset.recognitionIssue));
      }
    });
    let frame = 0;
    new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => controls.resizeScore(this.scoreContainerWidth()));
    }).observe(this.scorePage);
    new MutationObserver(() => {
      this.applyOperationalBlocks();
    }).observe(this.doc.body, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
      attributeFilter: ["disabled"],
    });
  }

  render(state: StudioState): void {
    this.renderedState = state;
    const workflow = shownWorkflow(state.preferences.activeWorkflow);
    for (const tab of this.tabs) {
      const selected = tab.dataset.workflow === workflow;
      tab.setAttribute("aria-selected", String(selected));
      tab.tabIndex = selected ? 0 : -1;
      // The strip scrolls sideways, so the chosen tab must not sit off-screen.
      if (selected) tab.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    }
    for (const panel of this.panels) {
      panel.hidden = panel.dataset.workflow !== workflow;
    }

    this.title.textContent = workflowLabel(workflow);
    this.summary.textContent = WORKFLOW_SUMMARIES[workflow];
    this.assistantOpen = state.preferences.assistantOpen;
    this.assistantBoundary.sync(this.assistantOpen);
    this.assistant.parentElement?.classList.toggle(
      "assistant-open",
      this.assistantOpen,
    );
    this.assistantToggle.textContent = state.preferences.assistantOpen
      ? "Hide assistant"
      : "Show assistant";
    this.assistantToggle.setAttribute("aria-expanded", String(state.preferences.assistantOpen));
    this.renderLibrary(state);
    this.renderContextBar(state);
    this.renderExportContext(state);
    this.renderExportRange(state);
    this.renderConnection(state);
    this.renderAssistant(state);
    this.renderCapabilities(state);
    this.renderSetup(state);
    this.live.announce(state.transient.liveMessage);

    if (state.transient.dialog === "assistant") this.assistantDialogBoundary.open();
    else this.assistantDialogBoundary.close();
  }

  showPreferenceError(message: string): void {
    this.preferenceError.textContent = `Stored preferences were ignored: ${message}`;
    this.preferenceError.hidden = false;
    this.live.announce(this.preferenceError.textContent);
  }

  showPersistenceStatus(status: "available" | "unavailable"): void {
    if (status === "available") {
      this.persistenceMessage.textContent = "";
      this.persistenceStatus.hidden = true;
      return;
    }
    if (this.persistenceDismissed) return;
    this.persistenceMessage.textContent =
      "Your settings won't be saved after you close this page.";
    this.persistenceStatus.hidden = false;
    this.persistenceLive.announce(this.persistenceMessage.textContent);
  }

  prefillAssistant(text: string): void {
    this.assistantPrompt.value = text;
    this.assistantPrompt.focus();
    this.assistantPrompt.setSelectionRange(text.length, text.length);
  }

  showOperationStatus(message: string): void {
    this.operationStatus.textContent = message;
    this.operationStatus.hidden = false;
    this.live.announce(message);
  }

  showRecognitionSources(sources: readonly StudioReference[]): void {
    this.recognitionSources.textContent = sources.length === 0
      ? "No page images selected."
      : sources.map((source) => source.label ?? "Page image").join(", ");
    this.recognitionStart.disabled = sources.length === 0;
  }

  showRecognitionStatus(status: string): void {
    const active = /\b(queued|running|preparing|recognizing|processed page)\b/i.test(status);
    this.recognitionStatus.textContent = status;
    this.recognitionStatus.dataset.active = String(active);
    this.recognitionCancel.disabled = !active;
    this.recognitionStart.disabled = active || this.recognitionSources.textContent === "No page images selected.";
    this.recognitionRerun.disabled = active;
    if (active) {
      this.recognitionAccept.disabled = true;
      this.recognitionReviewWarnings.disabled = true;
      this.recognitionAccept.dataset.canAccept = "false";
      this.recognitionRerun.dataset.canRun = "false";
      this.recognitionReviewWarnings.checked = false;
      this.recognitionIssues.replaceChildren();
      this.recognitionScore.hidden = true;
      this.recognitionHeadline.textContent = "Recognition in progress.";
    }
    if (active) this.setRecognitionPhase("none");
    this.live.announce(status);
  }

  showRecognitionResult(result: RecognitionView): void {
    const focusedIssue = this.recognitionIssues.contains(this.doc.activeElement)
      ? (this.doc.activeElement as HTMLElement).dataset.recognitionIssue
      : undefined;
    this.recognitionHeadline.textContent = result.headline;
    this.recognitionAdvice.textContent = result.advice ?? "";
    this.recognitionAdvice.hidden = !result.advice;
    this.recognitionNote.textContent = result.note ?? "";
    this.recognitionNote.hidden = !result.note;
    this.recognitionIssues.replaceChildren(
      ...result.issues.map((issue, index) => {
        const item = this.doc.createElement("li");
        const button = this.doc.createElement("button");
        button.type = "button";
        button.dataset.recognitionIssue = String(index);
        button.textContent = `${issue.tag}: ${issue.message}${issue.where ? ` — ${issue.where}` : ""}`;
        if (result.selected === index) button.setAttribute("aria-current", "true");
        item.append(button);
        return item;
      }),
    );
    if (focusedIssue !== undefined) {
      this.recognitionIssues
        .querySelector<HTMLButtonElement>(
          `[data-recognition-issue="${focusedIssue}"]`,
        )
        ?.focus();
    }
    this.recognitionReviewWarnings.disabled =
      result.issues.length === 0 || !result.canRerun;
    this.recognitionReviewWarnings.checked = result.warningsReviewed;
    this.recognitionAccept.disabled = !result.canAccept;
    this.recognitionRerun.disabled = !result.canRerun;
    this.recognitionAccept.dataset.canAccept = String(result.canAccept);
    this.recognitionRerun.dataset.canRun = String(result.canRerun);
    this.recognitionRerun.textContent = `Recognize with ${result.otherEngine === "audiveris" ? "Audiveris" : "oemer"}`;
    this.recognitionScore.hidden = !result.scoreReady;
    this.recordOperation({ kind: "recognition", warnings: result.issues.length });
    if (this.recognitionPhase !== "accepted" || result.scoreReady) {
      this.setRecognitionPhase(result.scoreReady ? "ready" : "none");
    }
  }

  showRecognitionPhoto(photo: string | undefined): void {
    this.recognitionPhoto.hidden = photo === undefined;
    if (photo !== undefined) this.recognitionPhoto.src = photo;
    else this.recognitionPhoto.removeAttribute("src");
  }

  showRecognitionAccepted(): void {
    this.recognitionAccept.disabled = true;
    this.recognitionRerun.disabled = true;
    this.recognitionReviewWarnings.disabled = true;
    this.recognitionAccept.dataset.canAccept = "false";
    this.recognitionRerun.dataset.canRun = "false";
    this.setRecognitionPhase("accepted");
  }

  showAcceptedEdit(edit: AcceptedEdit | undefined): void {
    this.renderHandoffs(this.editHandoffs, editHandoffs(edit));
  }

  private setRecognitionPhase(phase: RecognitionPhase): void {
    this.recognitionPhase = phase;
    const handoffs = recognitionHandoffs(phase);
    this.renderHandoffs(this.recognitionHandoffs, handoffs);
    this.renderHandoffs(
      this.reviewHandoffs,
      handoffs.filter((handoff) => handoff.workflow === "practice"),
    );
  }

  private renderHandoffs(container: HTMLElement, handoffs: readonly Handoff[]): void {
    container.replaceChildren(...handoffs.map((handoff) => this.handoffButton(handoff)));
    container.hidden = handoffs.length === 0;
  }

  private handoffButton(handoff: Handoff): HTMLButtonElement {
    const button = this.doc.createElement("button");
    button.type = "button";
    button.className = "handoff";
    button.dataset.handoff = handoff.id;
    button.textContent = handoff.label;
    button.addEventListener("click", () => {
      void this.controls?.selectWorkflow(handoff.workflow, handoff.payload);
    });
    return button;
  }

  clearExportPreparation(): void {
    this.deliverExport.disabled = true;
    this.exportStatus.textContent = "No export prepared.";
  }

  showExportFormat(format: string): void {
    this.exportFormat.value = format;
    this.exportCounterpartLabel.hidden = format !== "annotated";
    if (this.renderedState !== undefined) this.renderExportRange(this.renderedState);
  }

  showExportPreparation(outcome: PrepareExportOutcome): void {
    if (outcome.ok) {
      this.showExportFormat(outcome.format);
      this.deliverExport.disabled = false;
      const count = outcome.references.length;
      this.exportStatus.textContent =
        `${workflowLabel("export")} ready: ${count} artifact${count === 1 ? "" : "s"}.`;
      this.recordOperation({ kind: "export", ok: true, format: outcome.format });
      return;
    }
    this.recordOperation({ kind: "export", ok: false, reason: outcome.error.error });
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
    setSvg(this.scorePage, svg);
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
    this.scoreZoomLabel.textContent = formatPercent(factor * 100);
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
    applyDeviceCapabilities(this.doc.documentElement, context);
    this.displayMode = context.displayMode ?? this.displayMode;
    this.fullscreenAvailable =
      context.availableDisplayModes?.includes("fullscreen") ??
      this.fullscreenAvailable;
    this.showDisplayMode(this.displayMode);
  }

  showDisplayMode(mode: DisplayMode): void {
    this.displayMode = mode;
    this.fullscreen.hidden = !this.fullscreenAvailable;
    this.fullscreen.textContent =
      this.displayMode === "fullscreen" ? "Exit fullscreen" : "Fullscreen";
    this.fullscreen.setAttribute(
      "aria-pressed",
      String(this.displayMode === "fullscreen"),
    );
  }

  bindDisplayModeRequest(
    request: (mode: DisplayMode) => Promise<void>,
  ): void {
    this.requestDisplayMode = request;
  }

  renderEdit(view: StudioEditView): void {
    this.pressed(this.editModeReview, view.mode === "review");
    this.pressed(this.editModeFull, view.mode === "full");
    this.editModeReview.disabled = !view.canReview;
    this.editModeReview.setAttribute("aria-disabled", String(!view.canReview));
    this.pressed(this.editLayoutChanges, view.layout === "changes");
    this.pressed(this.editLayoutFull, view.layout === "full");
    this.editLayout.hidden = view.mode === "full";
    this.editReview.hidden = view.mode === "full";
    this.editFull.hidden = view.mode !== "full";
    if (this.editRevision !== view.revision) {
      this.editRevision = view.revision;
      this.editText.value = view.text;
    }
    this.editValidation.dataset.status = view.validation.status;
    this.editValidation.textContent = editValidationText(view);
    this.editStatus.textContent = view.message;
    this.editStatus.dataset.status = view.status;
    this.editAccept.disabled = !view.canAccept;
    this.editAccept.dataset.canAccept = String(view.canAccept);
    this.editAccept.textContent = view.status === "working"
      ? "Applying ABC edit…"
      : "Accept selected hunks";
    this.editReview.replaceChildren(
      ...view.rows.map((row) => {
        if (row.kind === "context") {
          const context = this.doc.createElement("pre");
          context.className = "edit-context";
          context.textContent = `${row.line}  ${row.text}`;
          return context;
        }
        const hunk = this.doc.createElement("article");
        hunk.className = "edit-hunk";
        const label = this.doc.createElement("label");
        const input = this.doc.createElement("input");
        input.type = "checkbox";
        input.dataset.hunk = String(row.id);
        input.checked = row.accepted;
        input.setAttribute("aria-label", `Keep change ${row.number} of ${row.total}`);
        label.append(
          input,
          this.doc.createTextNode(
            `Change ${row.number} of ${row.total}, line ${row.firstLine}`,
          ),
        );
        const before = this.doc.createElement("del");
        before.textContent = row.originalLines.join("\n");
        const after = this.doc.createElement("ins");
        after.textContent = row.proposedLines.join("\n");
        const columns = this.doc.createElement("div");
        columns.className = "edit-columns";
        columns.append(before, after);
        hunk.append(label, columns);
        return hunk;
      }),
    );
  }

  renderComparison(view: ComparisonView): void {
    const focusedDifference = this.compareDifferences.contains(this.doc.activeElement)
      ? (this.doc.activeElement as HTMLElement).dataset.difference
      : undefined;
    this.compareStatus.textContent = view.message;
    this.compareStatus.dataset.status = view.status;
    this.compareOffer.hidden = view.offer === undefined;
    this.compareOffer.textContent = view.offer?.label ?? "";
    this.compareSummary.textContent =
      view.similarity === undefined
        ? ""
        : view.identical
          ? `${formatPercent(view.similarity * 100)} similar, identical editions`
          : `${formatPercent(view.similarity * 100)} similar`;
    const selected = new Set(view.filters);
    this.compareFilters.replaceChildren(
      ...view.kinds.map((kind) => {
        const button = this.doc.createElement("button");
        button.type = "button";
        button.dataset.category = kind.kind;
        button.textContent = `${kind.label} (${kind.count})`;
        button.setAttribute("aria-pressed", String(selected.has(kind.kind)));
        return button;
      }),
    );
    this.compareDifferences.replaceChildren(
      ...view.differences.map((difference) => {
        const item = this.doc.createElement("li");
        item.setAttribute("role", "presentation");
        const button = this.doc.createElement("button");
        button.type = "button";
        button.setAttribute("role", "option");
        button.setAttribute("aria-selected", String(difference.index === view.selected));
        button.dataset.difference = String(difference.index);
        button.textContent =
          `${difference.description}. Before: ${difference.before}; ` +
          `after: ${difference.after}.`;
        item.append(button);
        const [handoff] = comparisonHandoffs([difference]);
        if (handoff !== undefined) item.append(this.handoffButton(handoff));
        return item;
      }),
    );
    if (focusedDifference !== undefined) {
      this.compareDifferences
        .querySelector<HTMLButtonElement>(
          `[data-difference="${focusedDifference}"]`,
        )
        ?.focus();
    }
    const current = view.selected === undefined
      ? undefined
      : view.differences[view.selected];
    this.compareSelection.textContent = current === undefined
      ? "Select a change to mark its bar range in both editions."
      : `${current.description}. Bars ${current.bar[0]} through ${current.bar[1]} are marked in both editions.`;
    if (view.status === "ready") {
      this.recordOperation({ kind: "comparison", ok: true });
    } else if (view.status === "failed") {
      this.recordOperation({ kind: "comparison", ok: false, reason: view.message });
    }
  }

  private renderLibrary(state: StudioState): void {
    const { activeScore, resume } = state.preferences;
    const scores = state.transient.library.scores;
    for (const button of this.addScores) button.disabled = state.transient.connection !== "ready";
    this.libraryEmpty.hidden = scores.length > 0;
    this.libraryScores.replaceChildren(
      ...orderByUse(scores, resume).map((reference) =>
        this.scoreItem(
          reference,
          reference.id === activeScore?.id,
          resume.find((entry) => entry.scoreId === reference.id),
        ),
      ),
    );
    this.renderLibraryPicker(scores, resume, activeScore?.id ?? null);
  }

  /** The heading's Score, Part and Bars group; everything it shows comes from `contextBarView`. */
  private renderContextBar(state: StudioState): void {
    const view = contextBarView(state);
    this.contextView = view;
    this.activeScore.textContent = view.score.text;
    this.activeScore.dataset.state = view.score.state;
    const { part } = view;
    this.contextPartLabel.hidden = part.mode !== "choice";
    this.contextPartName.hidden = part.mode !== "single";
    this.contextPartName.replaceChildren();
    if (part.mode === "single") {
      const prefix = this.doc.createElement("span");
      prefix.className = "sr-only";
      prefix.textContent = "Part: ";
      this.contextPartName.append(prefix, part.name);
    }
    this.contextPart.replaceChildren(
      ...(part.mode === "choice"
        ? part.options.map((option) => new Option(option.label, option.value))
        : [new Option("All parts", "")]),
    );
    this.contextPart.value = part.value;
    this.contextPart.disabled = part.mode !== "choice";
    this.coachPartLabel.hidden = part.mode !== "choice";
    this.coachPart.textContent = coachPartText(part);
    this.contextBars.textContent = view.bars.text;
    this.contextBars.disabled = !view.bars.enabled;
    if (!view.bars.enabled && this.contextEditorOpen) this.closeBarsEditor(false);

    const { outline } = state.transient;
    const { selectedPart, selectedBars, activeScore } = state.preferences;
    const current = outline !== null && outline.scoreId === activeScore?.id ? outline : null;
    const partName = selectedPart === null
      ? null
      : current?.parts.find(({ id }) => id === selectedPart)?.name ?? selectedPart;
    this.editSource.textContent = editSourceText(partName, selectedBars, current?.bars ?? null);
    this.editNeedsPart = partName === null;
  }

  private renderExportRange(state: StudioState): void {
    const note = exportRangeNote(this.exportFormat.value, state.preferences.selectedBars);
    this.exportRange.textContent = note ?? "";
    this.exportRange.hidden = note === undefined;
  }

  private scoreBarRange(): BarRange | null {
    const bars = this.contextView?.bars;
    return bars?.min === undefined || bars.max === undefined ? null : [bars.min, bars.max];
  }

  private openBarsEditor(): void {
    const bars = this.contextView?.bars;
    if (bars === undefined || !bars.enabled) return;
    this.contextEditorOpen = true;
    this.contextBars.setAttribute("aria-expanded", "true");
    for (const [input, value] of [
      [this.contextFirstBar, bars.first],
      [this.contextLastBar, bars.last],
    ] as const) {
      input.value = String(value ?? "");
      input.min = String(bars.min ?? "");
      input.max = String(bars.max ?? "");
      input.removeAttribute("aria-invalid");
      input.removeAttribute("aria-describedby");
    }
    this.contextBarsMessage.textContent = "";
    this.contextBarsMessage.hidden = true;
    this.contextBarsEditor.hidden = false;
    this.contextFirstBar.focus();
    this.contextFirstBar.select();
  }

  private closeBarsEditor(returnFocus = true): void {
    this.contextEditorOpen = false;
    this.contextBars.setAttribute("aria-expanded", "false");
    this.contextBarsEditor.hidden = true;
    if (returnFocus) this.contextBars.focus();
  }

  private renderLibraryPicker(
    scores: readonly StudioReference[],
    resume: readonly ScoreResume[],
    activeId: string | null,
  ): void {
    const choices = libraryPickerChoices(scores, resume, activeId);
    const options = (list: readonly PickerChoice[]) =>
      list.map((entry) => new Option(entry.label, entry.value));
    const placeholder = new Option(
      scores.length === 0 ? "No scores yet" : "Choose a score",
      "",
    );
    const children: (HTMLOptionElement | HTMLOptGroupElement)[] = [
      placeholder,
      ...options(choices.library),
    ];
    this.libraryPicker.replaceChildren(...children);
    this.libraryPicker.value = choices.selected;
    this.libraryPicker.disabled = scores.length === 0;
    // The dropdown stands in for the rail, so it carries the rail's Continue for the chosen score.
    const resumable = hasResume(resume.find((entry) => entry.scoreId === activeId));
    this.libraryContinue.hidden = !resumable;
    this.libraryContinue.dataset.scoreId = resumable ? (activeId ?? "") : "";
  }

  private renderCapabilities(state: StudioState): void {
    const importCapability = this.workflowCapability(state, "run_import", "photo");
    const practiceCapability = this.workflowCapability(
      state,
      "set_playing",
      "unprepared",
    );
    const coachCapability = this.workflowCapability(
      state,
      "toggle_coaching",
      "start_monitoring",
    );
    const editCapability = this.workflowCapability(state, "apply_edit");
    const compareCapability = this.workflowCapability(state, "open_report");
    const assistantCapability = this.workflowCapability(state, "send_message");
    const exportCapability = this.workflowCapability(
      state,
      "prepare_export",
      this.exportFormat.value,
    );

    this.capabilityNotice(
      "#import-capability",
      importCapability,
      "Import is unavailable",
    );
    this.pdfNotice(state, importCapability);
    this.capabilityNotice(
      "#practice-capability",
      practiceCapability,
      "Practice playback is unavailable",
    );
    this.capabilityNotice(
      "#coach-capability",
      coachCapability,
      "Coaching is unavailable",
    );
    this.capabilityNotice(
      "#edit-capability",
      editCapability,
      "Editing is unavailable",
    );
    this.capabilityNotice(
      "#compare-capability",
      compareCapability,
      "Comparison is unavailable",
    );
    this.capabilityNotice(
      "#export-capability",
      exportCapability,
      "This export format is unavailable",
    );
    this.recognitionBrowse.disabled = importCapability !== undefined;
    this.recognitionStart.disabled =
      importCapability !== undefined ||
      this.recognitionSources.textContent === "No page images selected.";
    this.recognitionAccept.disabled =
      importCapability !== undefined ||
      this.recognitionAccept.dataset.canAccept !== "true";
    this.recognitionRerun.disabled =
      importCapability !== undefined ||
      this.recognitionRerun.dataset.canRun !== "true";
    this.editLoad.disabled = editCapability !== undefined || this.editNeedsPart;
    this.editAccept.disabled =
      editCapability !== undefined ||
      this.editAccept.dataset.canAccept !== "true";
    this.compareRun.disabled = compareCapability !== undefined;
    const exportBlocked = exportCapability !== undefined;
    this.prepareExport.disabled = exportBlocked;
    if (exportBlocked) this.deliverExport.disabled = true;
    this.assistantSend.disabled =
      assistantCapability !== undefined ||
      ["asking", "applying"].includes(
        state.transient.assistant.status,
      );
    this.assistantPrompt.disabled =
      assistantCapability !== undefined ||
      ["asking", "applying"].includes(
        state.transient.assistant.status,
      );
    this.practiceBlock = practiceCapability;
    this.coachBlock = coachCapability;
    this.applyOperationalBlocks();
  }

  private renderSetup(state: StudioState): void {
    const setup = state.transient.setup;
    this.setupReportsState =
      setup.status === "complete" || setup.status === "unavailable"
        ? setup.reports
        : undefined;
    this.setupCheck.setAttribute(
      "aria-disabled",
      String(setup.status === "checking"),
    );
    this.setupCheck.textContent =
      setup.status === "checking" ? "Checking…" : "Check again";
    this.setupCopy.disabled = this.setupReportsState === undefined;
    this.setupSummary.textContent = setup.message;
    this.setupSummary.dataset.status = setup.status;
    this.setupReports.replaceChildren(
      ...setup.reports.map((entry) => this.healthReportElement(entry)),
    );
  }

  private workflowCapability(
    state: StudioState,
    action: StudioActionId,
    variant?: string,
  ): string | undefined {
    if (state.transient.connection !== "ready") {
      return state.transient.connection === "connecting"
        ? "Studio is still connecting."
        : "Studio is not connected. Open Setup for details.";
    }
    const resolution = resolveCapability(
      action,
      variant,
      state.transient.capabilities,
    );
    return resolution.capability === "unsupported"
      ? resolution.reason.message
      : resolution.capability === "unknown"
        ? "Studio has not reported this feature yet."
        : undefined;
  }

  /** Says why PDF handouts are refused, once the host has reported the features of omr-mcp. */
  private pdfNotice(state: StudioState, importCapability: string | undefined): void {
    const resolution = resolveCapability("run_import", "pdf", state.transient.capabilities);
    const missing =
      importCapability === undefined &&
      resolution.capability === "unsupported" &&
      resolution.reason.code === "FEATURE_UNAVAILABLE";
    const notice = required<HTMLElement>(this.doc, "#import-pdf-capability");
    notice.hidden = !missing;
    notice.textContent = missing ? PDF_MISSING_HINT : "";
  }

  private capabilityNotice(
    selector: string,
    message: string | undefined,
    prefix: string,
  ): void {
    const notice = required<HTMLElement>(this.doc, selector);
    notice.hidden = message === undefined;
    notice.textContent =
      message === undefined ? "" : `${prefix}: ${message}`;
  }

  private applyOperationalBlocks(): void {
    this.disableNewOperations(
      "#panel-practice",
      this.practiceBlock,
      (control) =>
        control.id === "practice-play" &&
        control.textContent?.trim() === "Pause",
    );
    this.disableNewOperations(
      "#panel-coach",
      this.coachBlock,
      (control) =>
        control.id === "coach-stop" &&
        !(control as HTMLButtonElement).disabled,
    );
  }

  private disableNewOperations(
    selector: string,
    reason: string | undefined,
    safe: (control: HTMLInputElement | HTMLButtonElement | HTMLSelectElement) => boolean,
  ): void {
    const controls = required<HTMLElement>(this.doc, selector)
      .querySelectorAll<HTMLInputElement | HTMLButtonElement | HTMLSelectElement>(
        "button, input, select",
      );
    if (reason === undefined) {
      for (const control of controls) {
        if (control.dataset.studioCapabilityBlocked === "true") {
          delete control.dataset.studioCapabilityBlocked;
          control.disabled = false;
        }
      }
      return;
    }
    for (const control of controls) {
      if (safe(control)) continue;
      if (!control.disabled) {
        control.dataset.studioCapabilityBlocked = "true";
        control.disabled = true;
      }
    }
  }

  private healthReportElement(entry: StudioHealthReport): HTMLLIElement {
    const item = this.doc.createElement("li");
    item.className = "setup-report";
    item.dataset.server = entry.server;
    item.dataset.status = entry.readiness;
    const heading = this.doc.createElement("div");
    heading.className = "setup-report-heading";
    const title = this.doc.createElement("h4");
    title.textContent = entry.server;
    const status = this.doc.createElement("span");
    status.className = "pill";
    status.textContent = entry.state === "checked"
      ? entry.report?.status.replaceAll("_", " ") ?? entry.readiness
      : "unavailable";
    heading.append(title, status);
    item.append(heading);

    if (entry.report === undefined) {
      const message = this.doc.createElement("p");
      message.textContent =
        entry.message ?? "The health check could not be run.";
      item.append(message);
      return item;
    }
    const model = viewModel(entry.report);
    const headline = this.doc.createElement("p");
    headline.className = "setup-headline";
    headline.textContent = model.headline;
    item.append(headline);
    if (model.empty) {
      const empty = this.doc.createElement("p");
      empty.className = "muted";
      empty.textContent = "No checks were reported.";
      item.append(empty);
    } else {
      const checks = this.doc.createElement("ul");
      checks.className = "setup-checks";
      checks.append(...model.rows.map((row) => this.healthRowElement(row)));
      item.append(checks);
    }
    return item;
  }

  private healthRowElement(row: Row): HTMLLIElement {
    const item = this.doc.createElement("li");
    item.className = `setup-check ${row.status}`;
    const title = this.doc.createElement("strong");
    title.textContent = `${row.label}: ${row.name}`;
    if (row.version) title.append(` (version ${row.version})`);
    item.append(title);
    if (row.hint) {
      const hint = this.doc.createElement("p");
      hint.textContent = row.hint;
      item.append(hint);
    }
    if (row.fixSnippet) {
      const fix = this.doc.createElement("div");
      fix.className = "setup-fix";
      const command = this.doc.createElement("pre");
      command.textContent = row.fixSnippet;
      const copy = this.doc.createElement("button");
      copy.type = "button";
      copy.textContent = "Copy fix";
      copy.setAttribute("aria-label", `Copy fix for ${row.name}`);
      copy.addEventListener(
        "click",
        () => void this.copyManual(
          row.fixSnippet!,
          `Fix for ${row.name} copied to the clipboard.`,
        ),
      );
      fix.append(command, copy);
      item.append(fix);
    }
    if (row.docUrl) {
      const link = this.doc.createElement("a");
      link.href = row.docUrl;
      link.textContent = "Read the setup notes";
      link.setAttribute("aria-label", `Read the setup notes for ${row.name}`);
      link.addEventListener("click", (event) => {
        event.preventDefault();
        void this.openExternal(row.docUrl!).catch(() => {
          this.live.announce(`The host did not open the link. Address: ${row.docUrl}`);
        });
      });
      item.append(link);
    }
    return item;
  }

  private async copyDiagnostics(
    reports: readonly StudioHealthReport[],
  ): Promise<void> {
    await this.copyManual(
      setupDiagnosticsText(reports),
      "Studio diagnostics copied to the clipboard.",
    );
  }

  private async copyManual(text: string, copied: string): Promise<void> {
    const result = await copyText(text, browserClipboard(this.doc));
    if (result === "copied") {
      this.setupManualLabel.hidden = true;
      this.setupManual.value = "";
      this.live.announce(copied);
      return;
    }
    this.setupManual.value = text;
    this.setupManualLabel.hidden = false;
    this.setupManual.select();
    this.live.announce(
      "Copying is unavailable here. Select the diagnostics below and copy them.",
    );
  }

  private renderAssistant(state: StudioState): void {
    const assistant = state.transient.assistant;
    const key = JSON.stringify({
      messages: assistant.messages.map((message) => message.id),
      proposals: assistant.proposals.map((proposal) => proposal.id),
    });
    if (key !== this.assistantContentKey) {
      this.assistantContentKey = key;
      this.assistantMessages.replaceChildren(
        ...assistant.messages.map((message) => {
          const item = this.doc.createElement("li");
          item.dataset.role = message.role;
          const author = this.doc.createElement("strong");
          author.textContent = message.role === "user" ? "You" : "Kratt";
          const body = this.doc.createElement("p");
          body.textContent = message.text;
          item.append(author, body);
          return item;
        }),
      );
      this.assistantProposals.replaceChildren(
        ...assistant.proposals.map((proposal) => {
          const card = this.doc.createElement("article");
          card.className = "assistant-proposal";
          const title = this.doc.createElement("h3");
          title.textContent = proposal.title;
          const explanation = this.doc.createElement("p");
          explanation.textContent = proposal.explanation;
          const label = this.doc.createElement("span");
          label.dataset.proposalLabel = proposal.id;
          label.textContent = proposalCardModel(proposal, { applied: false }).label;
          const review = this.doc.createElement("button");
          review.type = "button";
          review.dataset.proposalId = proposal.id;
          review.textContent = "Review changes";
          card.append(title, explanation, label, review);
          return card;
        }),
      );
    }
    for (const button of this.assistantProposals.querySelectorAll<HTMLButtonElement>(
      "[data-proposal-id]",
    )) {
      const settled = assistant.resolvedProposalIds.includes(button.dataset.proposalId ?? "");
      button.setAttribute("aria-disabled", String(settled));
      button.textContent = settled ? "Proposal settled" : "Review changes";
    }
    for (const span of this.assistantProposals.querySelectorAll<HTMLSpanElement>(
      "[data-proposal-label]",
    )) {
      const id = span.dataset.proposalLabel ?? "";
      const proposal = assistant.proposals.find((candidate) => candidate.id === id);
      if (proposal === undefined) continue;
      const applied = assistant.resolvedProposalIds.includes(id) &&
        assistant.status === "applied";
      span.textContent = proposalCardModel(proposal, { applied }).label;
    }
    const busy = assistant.status === "asking" || assistant.status === "applying";
    this.assistantSend.disabled = busy;
    this.assistantPrompt.disabled = busy;
    this.assistantState.textContent = assistant.message;
    this.assistantState.dataset.status = assistant.status;

    const proposal = assistant.proposals.find(
      (candidate) => candidate.id === assistant.activeProposalId,
    );
    if (proposal !== undefined) {
      const model = proposalCardModel(proposal, { applied: false });
      this.proposalTitle.textContent = model.title;
      this.proposalExplanation.textContent = proposal.explanation;
      this.proposalEffects.replaceChildren(
        ...model.effects.map((effect) => {
          const item = this.doc.createElement("li");
          item.textContent = effect;
          return item;
        }),
      );
      this.proposalBasedOn.textContent = model.basedOn;
      this.proposalSession.textContent = `Session: ${model.details.sessionId}`;
      this.proposalRequirementList.textContent =
        `Required capabilities: ${model.details.capabilities.join(", ")}`;
      this.proposalExpires.textContent = `Expires ${model.details.expiresText}`;
      const applying = assistant.status === "applying";
      this.proposalReject.disabled = applying;
      this.proposalConfirm.disabled = applying;
      this.proposalConfirm.textContent = applying ? "Applying..." : "Apply";
    }
  }

  private scoreItem(
    reference: StudioReference,
    selected: boolean,
    entry: ScoreResume | undefined,
  ): HTMLLIElement {
    const resume = resumeSummary(entry);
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
    if (resume !== "") {
      const last = this.doc.createElement("span");
      last.className = "score-resume";
      last.textContent = resume;
      button.append(last);
    }
    item.append(button);
    if (hasResume(entry)) {
      const continueButton = this.doc.createElement("button");
      continueButton.type = "button";
      continueButton.className = "score-continue";
      continueButton.dataset.continueId = reference.id;
      continueButton.textContent = "Continue";
      continueButton.setAttribute(
        "aria-label",
        `Continue ${reference.label ?? "Untitled score"} in Practice`,
      );
      item.append(continueButton);
    }
    return item;
  }

  private renderExportContext(state: StudioState): void {
    const { activeScore } = state.preferences;
    const choices = state.transient.library.scores.filter(
      (reference) => reference.id !== activeScore?.id,
    );
    const counterpartOptions = choices.map(
      (reference) =>
        new Option(reference.label ?? `Score ${reference.id}`, reference.id),
    );
    this.exportCounterpart.replaceChildren(
      new Option("Choose a comparison score", ""),
      ...counterpartOptions,
    );
    this.compareCounterpart.replaceChildren(
      new Option("Choose a comparison score", ""),
      ...counterpartOptions.map((option) => new Option(option.text, option.value)),
    );
    this.exportCounterpart.value =
      state.transient.library.counterpart?.id ?? "";
    this.compareCounterpart.value =
      state.transient.library.counterpart?.id ?? "";
    this.exportCounterpartLabel.hidden = this.exportFormat.value !== "annotated";
    this.prepareExport.disabled = false;
  }

  private pressed(button: HTMLButtonElement, on: boolean): void {
    button.setAttribute("aria-pressed", String(on));
  }

  // The header line reports the last workflow operation, so recording one redraws
  // the line but never a whole workflow panel.
  private recordOperation(op: LastOperation): void {
    if (sameOperation(this.lastOperation, op)) return;
    this.lastOperation = op;
    if (this.renderedState !== undefined) this.renderConnection(this.renderedState);
  }

  private renderConnection(state: StudioState): void {
    const { capabilities, connection } = state.transient;
    if (connection === "ready" && capabilities) {
      const unavailable = Object.values(capabilities.servers).filter((server) =>
        server.availability !== "reachable" ||
        server.readiness === "not_ready" ||
        server.readiness === "unavailable"
      ).length;
      if (unavailable === 0) {
        const status = connectionStatus(this.lastOperation);
        this.connection.textContent = status.text;
        this.connection.dataset.tone = status.tone;
        return;
      }
      this.connection.textContent = SERVERS_ATTENTION_TEXT;
      this.connection.dataset.tone = "warning";
      return;
    }

    if (connection === "unavailable") {
      this.connection.textContent = NOT_CONNECTED_TEXT;
      this.connection.dataset.tone = "error";
      return;
    }
    this.connection.textContent = CONNECTING_TEXT;
    this.connection.dataset.tone = "neutral";
  }
}

// Field-by-field comparison: re-rendering an unchanged workflow result must not
// rewrite the connection line.
function operationKey(op: LastOperation): string {
  switch (op.kind) {
    case "recognition":
      return `recognition:${op.warnings}`;
    case "export":
      return op.ok ? `export:${op.format}` : `export-failed:${op.reason}`;
    case "comparison":
      return op.ok ? "comparison-ok" : `comparison-failed:${op.reason}`;
  }
}

function sameOperation(previous: LastOperation | null, next: LastOperation): boolean {
  return previous !== null && operationKey(previous) === operationKey(next);
}

function editValidationText(view: StudioEditView): string {
  switch (view.validation.status) {
    case "idle":
      return "Nothing to check yet";
    case "pending":
      return "Checking the ABC…";
    case "unavailable":
      return view.validation.message;
    case "valid":
      return "Valid ABC";
    case "invalid":
      return view.validation.errors[0] ?? "Invalid ABC";
  }
}
