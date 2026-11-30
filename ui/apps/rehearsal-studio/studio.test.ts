import { describe, expect, it } from "vitest";
import { FakeStudioHost } from "@sheet-music-mcp/ui-kit/studio/FakeStudioHost";
import type { PreferenceStore, StudioState } from "./model.ts";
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
  controls:
    | {
        selectWorkflow(workflow: StudioState["preferences"]["activeWorkflow"]): Promise<void>;
        toggleAssistant(): Promise<void>;
        openCapabilities(): void;
        closeCapabilities(): void;
      }
    | undefined;
  errors: string[] = [];
  persistence: string[] = [];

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
});
