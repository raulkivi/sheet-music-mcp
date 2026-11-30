import type { StudioHost } from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import type {
  PreferenceStore,
  StudioAction,
  StudioPreferences,
  StudioState,
} from "./model.ts";
import {
  createInitialState,
  migratePersistedPreferences,
  studioReducer,
} from "./model.ts";

export interface StudioUi {
  bind(controls: {
    selectWorkflow(workflow: StudioPreferences["activeWorkflow"]): Promise<void>;
    toggleAssistant(): Promise<void>;
    openCapabilities(): void;
    closeCapabilities(): void;
  }): void;
  render(state: StudioState): void;
  showPreferenceError(message: string): void;
  showPersistenceStatus(status: "available" | "unavailable"): void;
}

export class StudioShell {
  private state = createInitialState();

  constructor(
    private readonly host: StudioHost,
    private readonly preferences: PreferenceStore,
    private readonly ui: StudioUi,
  ) {}

  async start(preferred: Partial<StudioPreferences> = {}): Promise<void> {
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
      this.state = createInitialState({ ...migrated?.preferences, ...preferred });
    } catch (error) {
      this.state = createInitialState(preferred);
      this.ui.showPreferenceError(error instanceof Error ? error.message : "Stored Studio preferences are invalid.");
    }
    this.ui.render(this.state);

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
    this.state = studioReducer(
      this.state,
      { type, ...payload } as StudioAction,
    );
    this.ui.render(this.state);
    const outcome = await this.preferences.save(this.state);
    this.ui.showPersistenceStatus(
      outcome.status === "saved" ? "available" : "unavailable",
    );
  }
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
