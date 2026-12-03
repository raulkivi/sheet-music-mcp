import { describe, expect, it } from "vitest";
import { SERVER_IDS } from "@sheet-music-mcp/ui-kit/studio/serverInventory";
import {
  LocalPreferenceStore,
  createInitialState,
  isStudioState,
  migratePersistedPreferences,
  persistedPreferences,
  studioReducer,
} from "./model.ts";

describe("Studio reducer", () => {
  it("rejects unknown actions and invalid states", () => {
    expect(() => studioReducer(createInitialState(), { type: "unknown" } as never)).toThrow(
      "Unknown Studio action",
    );
    expect(() =>
      studioReducer({ ...createInitialState(), preferences: undefined } as never, {
        type: "workflow/selected",
        workflow: "view",
      }),
    ).toThrow("Invalid Studio state");
    expect(() =>
      studioReducer(
        {
          ...createInitialState(),
          transient: {
            ...createInitialState().transient,
            connection: "ready",
            capabilities: {},
          },
        } as never,
        { type: "assistant/toggled" },
      ),
    ).toThrow("Invalid Studio state");
  });

  it("strictly rejects array and object values for enum-like model fields", () => {
    const state = createInitialState();
    for (const malformed of [
      ["ready"],
      { toString: () => "ready" },
    ]) {
      expect(
        isStudioState({
          ...state,
          transient: { ...state.transient, connection: malformed },
        }),
      ).toBe(false);
      expect(
        isStudioState({
          ...state,
          transient: { ...state.transient, dialog: malformed },
        }),
      ).toBe(false);
    }

    const started = studioReducer(state, {
      type: "job/started",
      id: "recognize-1",
      requestToken: 1,
      workflow: "import",
    });
    for (const outcome of [["succeeded"], { toString: () => "succeeded" }]) {
      expect(() =>
        studioReducer(started, {
          type: "job/result",
          id: "recognize-1",
          requestToken: 1,
          outcome,
        } as never),
      ).toThrow("Invalid Studio job outcome");
    }
    for (const dialog of [["capabilities"], { toString: () => "capabilities" }]) {
      expect(() =>
        studioReducer(state, {
          type: "dialog/opened",
          dialog,
        } as never),
      ).toThrow("Invalid Studio dialog");
    }
  });

  it("strictly rejects array and object capability availability values", () => {
    const capabilities = {
      assistant: "reachable",
      observedAt: "2026-11-30T00:00:00.000Z",
      servers: Object.fromEntries(
        SERVER_IDS.map((server) => [
          server,
          { server, availability: "reachable", tools: [] },
        ]),
      ),
    };
    for (const malformed of [["reachable"], { toString: () => "reachable" }]) {
      expect(() =>
        studioReducer(createInitialState(), {
          type: "host/connected",
          capabilities: { ...capabilities, assistant: malformed },
        } as never),
      ).toThrow("Invalid Studio capability snapshot");
      expect(() =>
        studioReducer(createInitialState(), {
          type: "host/connected",
          capabilities: {
            ...capabilities,
            servers: {
              ...capabilities.servers,
              "render-mcp": {
                ...capabilities.servers["render-mcp"],
                availability: malformed,
              },
            },
          },
        } as never),
      ).toThrow("Invalid Studio capability snapshot");
    }
  });

  it("requires exactly the inventoried servers at model and reducer boundaries", () => {
    const capabilities = {
      assistant: "reachable",
      observedAt: "2026-11-30T00:00:00.000Z",
      servers: Object.fromEntries(
        SERVER_IDS.map((server) => [
          server,
          { server, availability: "reachable", tools: [] },
        ]),
      ),
    };
    const readyState = {
      ...createInitialState(),
      transient: {
        ...createInitialState().transient,
        connection: "ready",
      },
    };
    const malformedSnapshots = [
      {
        ...capabilities,
        servers: Object.fromEntries(
          Object.entries(capabilities.servers).filter(
            ([server]) => server !== "render-mcp",
          ),
        ),
      },
      {
        ...capabilities,
        servers: { ...capabilities.servers, "unknown-mcp": null },
      },
    ];

    for (const capabilities of malformedSnapshots) {
      expect(
        isStudioState({
          ...readyState,
          transient: { ...readyState.transient, capabilities },
        } as never),
      ).toBe(false);
      expect(() =>
        studioReducer(createInitialState(), {
          type: "host/connected",
          capabilities,
        } as never),
      ).toThrow("Invalid Studio capability snapshot");
    }
  });

  it("accepts a job result exactly once", () => {
    const started = studioReducer(createInitialState(), {
      type: "job/started",
      id: "recognize-1",
      requestToken: 1,
      workflow: "import",
    });

    const completed = studioReducer(started, {
      type: "job/result",
      id: "recognize-1",
      requestToken: 1,
      outcome: "succeeded",
    });
    expect(completed.transient.jobs["recognize-1"]).toMatchObject({
      status: "succeeded",
      requestToken: 1,
    });
    expect(() =>
      studioReducer(completed, {
        type: "job/result",
        id: "recognize-1",
        requestToken: 1,
        outcome: "succeeded",
      }),
    ).toThrow("already settled");
  });

  it("rejects stale, canceled and unknown late results", () => {
    const first = studioReducer(createInitialState(), {
      type: "job/started",
      id: "recognize-1",
      requestToken: 1,
      workflow: "import",
    });
    const canceled = studioReducer(first, {
      type: "job/canceled",
      id: "recognize-1",
      requestToken: 1,
    });

    expect(() =>
      studioReducer(canceled, {
        type: "job/result",
        id: "recognize-1",
        requestToken: 1,
        outcome: "succeeded",
      }),
    ).toThrow("already settled");
    expect(() =>
      studioReducer(first, {
        type: "job/result",
        id: "recognize-1",
        requestToken: 2,
        outcome: "succeeded",
      }),
    ).toThrow("stale");
    expect(() =>
      studioReducer(first, {
        type: "job/result",
        id: "missing",
        requestToken: 1,
        outcome: "failed",
      }),
    ).toThrow("late");
  });

  it("clears a counterpart when it becomes the active score", () => {
    const scoreA = {
      id: "score-a",
      kind: "score" as const,
      lineage: "lineage-a",
      version: 1,
      mediaType: "application/vnd.recordare.musicxml+xml",
      provenance: { origin: "host" },
    };
    const scoreB = { ...scoreA, id: "score-b", lineage: "lineage-b" };
    let state = studioReducer(createInitialState(), {
      type: "library/added",
      references: [scoreA, scoreB],
    });
    state = studioReducer(state, { type: "score/selected", reference: scoreA });
    state = studioReducer(state, { type: "counterpart/selected", reference: scoreB });

    const next = studioReducer(state, { type: "score/selected", reference: scoreB });

    expect(next.transient.library.counterpart).toBeNull();
    expect(next.preferences.activeScore).toEqual(scoreB);
  });

  it("rejects the active score as a comparison counterpart", () => {
    const score = {
      id: "score-a",
      kind: "score" as const,
      lineage: "lineage-a",
      version: 1,
      mediaType: "application/vnd.recordare.musicxml+xml",
      provenance: { origin: "host" },
    };
    const state = studioReducer(createInitialState(), {
      type: "score/selected",
      reference: score,
    });

    expect(() =>
      studioReducer(state, { type: "counterpart/selected", reference: score }),
    ).toThrow("active score");
  });

  it("bounds assistant messages by session and settles one proposal once", () => {
    let state = createInitialState();
    const sessionId = state.transient.assistant.sessionId;
    for (let index = 0; index < 20; index += 1) {
      state = studioReducer(state, {
        type: "assistant/requested",
        id: `${sessionId}-message-${index}`,
        text: `Question ${index}`,
      });
    }

    expect(state.transient.assistant.messages).toHaveLength(12);
    expect(state.transient.assistant.messages.every((message) =>
      message.sessionId === sessionId
    )).toBe(true);

    const resolved = studioReducer(state, {
      type: "assistant/resolved",
      id: "proposal-1",
      outcome: "applied",
      message: "Proposal applied.",
    });
    expect(resolved.transient.assistant.resolvedProposalIds).toEqual(["proposal-1"]);
    expect(() => studioReducer(resolved, {
      type: "assistant/resolved",
      id: "proposal-1",
      outcome: "applied",
      message: "Proposal applied again.",
    })).toThrow("already settled");
  });
});

describe("Studio persisted preferences", () => {
  it("reports unavailable storage and keeps successful browser persistence explicit", () => {
    const unavailable = new LocalPreferenceStore({
      getItem() {
        throw new DOMException("opaque origin", "SecurityError");
      },
      setItem() {
        throw new DOMException("opaque origin", "SecurityError");
      },
    });
    expect(unavailable.load()).toEqual({ status: "unavailable" });
    expect(unavailable.save(createInitialState())).toEqual({ status: "unavailable" });

    const values = new Map<string, string>();
    const supported = new LocalPreferenceStore({
      getItem: (key) => values.get(key) ?? null,
      setItem: (key, value) => {
        values.set(key, value);
      },
    });
    expect(supported.load()).toEqual({ status: "empty" });
    expect(supported.save(createInitialState({ activeWorkflow: "coach" }))).toEqual({
      status: "saved",
    });
    expect(supported.load()).toEqual({
      status: "loaded",
      value: persistedPreferences(createInitialState({ activeWorkflow: "coach" })),
    });
  });

  it("migrates the prototype schema to shell preferences", () => {
    expect(
      migratePersistedPreferences({
        format: "kannel-rehearsal-studio",
        version: 1,
        mode: "coach",
        chatOpen: false,
        messages: ["must not migrate"],
        audioUrl: "blob:secret",
        microphone: "must not migrate",
        localPath: "/home/user/private.musicxml",
      }),
    ).toEqual({
      format: "kannel-rehearsal-studio-preferences",
      schemaVersion: 4,
      preferences: {
        activeWorkflow: "coach",
        assistantOpen: false,
        activeScore: null,
        recentScores: [],
        selectedPart: null,
        comparisonFilters: [],
      },
    });
  });

  it("rejects unsupported schema versions and unknown workflows", () => {
    expect(() => migratePersistedPreferences({ schemaVersion: 99 })).toThrow(
      "Unsupported Studio preferences schema",
    );
    expect(() =>
      migratePersistedPreferences({
        format: "kannel-rehearsal-studio-preferences",
        schemaVersion: 3,
        preferences: { activeWorkflow: "not-a-workflow", assistantOpen: true },
      }),
    ).toThrow("Invalid Studio preferences");
    expect(() =>
      migratePersistedPreferences({
        format: "kannel-rehearsal-studio",
        version: 1,
        mode: "not-a-workflow",
        chatOpen: true,
      }),
    ).toThrow("Invalid Studio preferences");
  });

  it("serializes preferences without paths, audio, capture, URLs, jobs or runtime state", () => {
    const state = createInitialState({
      activeWorkflow: "practice",
      assistantOpen: true,
    });
    const dirty = {
      ...state,
      transient: {
        ...state.transient,
        objectUrl: "blob:private",
        localPath: "/home/user/score.musicxml",
        microphone: new Uint8Array([1, 2, 3]),
        jobs: {
          active: {
            id: "active",
            requestToken: 1,
            workflow: "coach",
            status: "running",
          },
        },
      },
    };

    const json = JSON.stringify(persistedPreferences(dirty as never));
    for (const forbidden of ["blob:", "/home/", "microphone", "objectUrl", "jobs", "requestToken"]) {
      expect(json).not.toContain(forbidden);
    }
    expect(Object.keys(JSON.parse(json).preferences).sort()).toEqual([
      "activeScore",
      "activeWorkflow",
      "assistantOpen",
      "comparisonFilters",
      "recentScores",
      "selectedPart",
    ]);
  });

  it("owns score-library recency and keeps the selected part across workflow switches", () => {
    const score = {
      id: "score-1",
      kind: "score" as const,
      lineage: "lineage-1",
      version: 1,
      mediaType: "application/vnd.recordare.musicxml+xml",
      provenance: { origin: "host" },
      label: "Ave verum",
    };
    let state = createInitialState();
    state = studioReducer(state, { type: "library/added", references: [score] });
    state = studioReducer(state, { type: "score/selected", reference: score });
    state = studioReducer(state, { type: "score/part-selected", part: "P2" });
    state = studioReducer(state, { type: "workflow/selected", workflow: "practice" });
    state = studioReducer(state, { type: "workflow/selected", workflow: "export" });

    expect(state.transient.library.scores).toEqual([score]);
    expect(state.preferences.activeScore).toEqual(score);
    expect(state.preferences.selectedPart).toBe("P2");
    expect(state.preferences.recentScores).toEqual([score]);
  });

  it("persists the active part with the score and resets it for a different score", () => {
    const make = (id: string) => ({
      id,
      kind: "score" as const,
      lineage: `lineage-${id}`,
      version: 1,
      mediaType: "application/vnd.recordare.musicxml+xml",
      provenance: { origin: "host" },
      label: id,
    });
    const [a, b] = [make("a"), make("b")];
    let state = createInitialState();
    state = studioReducer(state, { type: "score/selected", reference: a });
    state = studioReducer(state, { type: "score/part-selected", part: "P2" });

    const store = new Map<string, string>();
    const storage = {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    };
    new LocalPreferenceStore(storage).save(state);
    const loaded = new LocalPreferenceStore(storage).load();
    if (loaded.status !== "loaded") throw new Error("expected stored preferences");
    const restored = createInitialState(migratePersistedPreferences(loaded.value).preferences);
    expect(restored.preferences.selectedPart).toBe("P2");
    expect(restored.preferences.activeScore).toEqual(a);

    const reselected = studioReducer(restored, { type: "score/selected", reference: a });
    expect(reselected.preferences.selectedPart).toBe("P2");
    const switched = studioReducer(restored, { type: "score/selected", reference: b });
    expect(switched.preferences.selectedPart).toBeNull();
  });

  it("keeps comparison filters across workflow changes and toggles them immutably", () => {
    const state = studioReducer(
      createInitialState({ comparisonFilters: ["PITCH_CHANGE"] }),
      { type: "workflow/selected", workflow: "edit" },
    );
    const filtered = studioReducer(state, {
      type: "comparison/filter-toggled",
      category: "DURATION_CHANGE",
    });

    expect(state.preferences.comparisonFilters).toEqual(["PITCH_CHANGE"]);
    expect(filtered.preferences.comparisonFilters).toEqual([
      "PITCH_CHANGE",
      "DURATION_CHANGE",
    ]);
    expect(
      studioReducer(filtered, {
        type: "comparison/filter-toggled",
        category: "PITCH_CHANGE",
      }).preferences.comparisonFilters,
    ).toEqual(["DURATION_CHANGE"]);
  });

  it("rejects malformed and path-bearing references and bounds recent scores", () => {
    const initial = createInitialState();
    const references = Array.from({ length: 10 }, (_, index) => ({
      id: `opaque-${index}`,
      kind: "score" as const,
      lineage: `lineage-${index}`,
      version: 1,
      mediaType: "application/vnd.recordare.musicxml+xml",
      provenance: { origin: "host" },
      label: `Score ${index}`,
    }));
    let state = initial;
    for (const reference of references) {
      state = studioReducer(state, { type: "score/selected", reference });
    }
    expect(state.preferences.recentScores).toHaveLength(6);
    expect(state.preferences.recentScores[0]?.id).toBe("opaque-9");

    expect(() =>
      studioReducer(initial, {
        type: "library/added",
        references: [{ ...references[0]!, id: "/home/private.musicxml" }],
      }),
    ).toThrow("Invalid score library reference");
    expect(() =>
      studioReducer(initial, {
        type: "score/selected",
        reference: { ...references[0]!, kind: "pdf" },
      } as never),
    ).toThrow("Invalid Studio score reference");
  });

  it("migrates a v2 preference envelope without inventing a library", () => {
    expect(
      migratePersistedPreferences({
        format: "kannel-rehearsal-studio-preferences",
        schemaVersion: 2,
        preferences: { activeWorkflow: "view", assistantOpen: true },
      }),
    ).toMatchObject({
      schemaVersion: 4,
      preferences: {
        activeWorkflow: "view",
        assistantOpen: true,
        recentScores: [],
        selectedPart: null,
        comparisonFilters: [],
      },
    });
  });
});
