import type { HostContext } from "@sheet-music-mcp/ui-kit/host/HostBridge";
import { applyTheme } from "@sheet-music-mcp/ui-kit/theme";
import { DialogBoundary, focusWorkflowTabs, LiveRegion } from "./a11y.ts";
import type { StudioState, StudioWorkflow } from "./model.ts";
import { isStudioWorkflow, workflowLabel } from "./model.ts";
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

export class StudioDom implements StudioUi {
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

  applyHostContext(context: HostContext): void {
    applyTheme(this.doc.documentElement, context);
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
