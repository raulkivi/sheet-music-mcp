import { describe, expect, it } from "vitest";
import { SERVER_IDS } from "@sheet-music-mcp/ui-kit/studio/serverInventory";
import {
  LocalPreferenceStore,
  createInitialState,
  isStudioState,
  migratePersistedPreferences,
  persistedPreferences,
  shownWorkflow,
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

  it("forgets removed library scores everywhere: list, recent scores, resume, active score and counterpart", () => {
    const make = (id: string, version = 1) => ({
      id,
      kind: "score" as const,
      lineage: "lineage-a",
      version,
      mediaType: "application/vnd.recordare.musicxml+xml",
      provenance: { origin: "host" },
      label: "Ave verum",
    });
    const first = make("score-a");
    const second = make("score-b", 2);
    const other = { ...make("score-c"), lineage: "lineage-c" };
    let state = studioReducer(createInitialState(), { type: "library/added", references: [first, second, other] });
    state = studioReducer(state, { type: "score/selected", reference: other });
    state = studioReducer(state, { type: "score/selected", reference: first });
    state = studioReducer(state, { type: "counterpart/selected", reference: second });

    const removed = studioReducer(state, { type: "library/removed", ids: ["score-a", "score-b"] });
    expect(removed.transient.library.scores.map(({ id }) => id)).toEqual(["score-c"]);
    expect(removed.preferences.recentScores.map(({ id }) => id)).toEqual(["score-c"]);
    expect(removed.preferences.resume.map(({ scoreId }) => scoreId)).toEqual(["score-c"]);
    expect(removed.preferences.activeScore).toBeNull();
    expect(removed.preferences.selectedPart).toBeNull();
    expect(removed.transient.library.counterpart).toBeNull();
    expect(removed.transient.liveMessage).toBe("2 scores deleted from the library.");

    // Another score stays active; an unknown id changes nothing but the message.
    const kept = studioReducer(state, { type: "library/removed", ids: ["score-c"] });
    expect(kept.preferences.activeScore).toEqual(first);
    expect(kept.transient.library.counterpart).toEqual(second);
    expect(() => studioReducer(state, { type: "library/removed", ids: [42 as unknown as string] })).toThrow();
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
      schemaVersion: 7,
      preferences: {
        activeWorkflow: "coach",
        assistantOpen: false,
        activeScore: null,
        recentScores: [],
        selectedPart: null,
        selectedBars: null,
        comparisonFilters: [],
        resume: [],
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
      "resume",
      "selectedBars",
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
      schemaVersion: 7,
      preferences: {
        activeWorkflow: "view",
        assistantOpen: true,
        recentScores: [],
        selectedPart: null,
        selectedBars: null,
        comparisonFilters: [],
      },
    });
  });

  describe("score resume", () => {
    const ref = (id: string) => ({
      id,
      kind: "score" as const,
      lineage: `lineage-${id}`,
      version: 1,
      mediaType: "application/vnd.recordare.musicxml+xml",
      provenance: { origin: "host" },
      label: id,
    });
    const outline = (scoreId: string) => ({
      scoreId,
      parts: [
        { id: "P1", name: "Soprano" },
        { id: "P2", name: "Alto" },
      ],
      bars: [1, 8] as [number, number],
    });
    const practiced = () => {
      let state = studioReducer(createInitialState(), { type: "score/selected", reference: ref("a") });
      state = studioReducer(state, { type: "context/outlined", outline: outline("a") });
      state = studioReducer(state, { type: "score/part-selected", part: "P2" });
      state = studioReducer(state, { type: "context/bars-selected", bars: [2, 4] });
      state = studioReducer(state, { type: "practice/tempo-set", tempo: 80 });
      return studioReducer(state, { type: "coach/take-recorded", onPitch: 40 });
    };

    it("records the part, bars, tempo and last take for the active score", () => {
      expect(practiced().preferences.resume).toEqual([
        { scoreId: "a", part: "P2", partName: "Alto", bars: [2, 4], tempo: 80, takeOnPitch: 40 },
      ]);
    });

    it("orders scores by last use and keeps each score's own state", () => {
      let state = practiced();
      state = studioReducer(state, { type: "score/selected", reference: ref("b") });
      state = studioReducer(state, { type: "practice/tempo-set", tempo: 100 });
      expect(state.preferences.resume.map((item) => item.scoreId)).toEqual(["b", "a"]);
      expect(state.preferences.resume[1]).toMatchObject({ part: "P2", tempo: 80, takeOnPitch: 40 });
      expect(state.preferences.resume[0]).toMatchObject({ part: null, bars: null, takeOnPitch: null });
    });

    it("rejects tempo and takes without a score or with impossible values", () => {
      const empty = createInitialState();
      expect(() => studioReducer(empty, { type: "practice/tempo-set", tempo: 80 })).toThrow(
        "Invalid Studio practice tempo.",
      );
      expect(() => studioReducer(empty, { type: "coach/take-recorded", onPitch: 3 })).toThrow(
        "Invalid Studio coach take.",
      );
      for (const tempo of [10, 500, 80.5, Number.NaN]) {
        expect(() => studioReducer(practiced(), { type: "practice/tempo-set", tempo })).toThrow();
      }
      for (const onPitch of [1.5, -1, 101, Number.NaN]) {
        expect(() => studioReducer(practiced(), { type: "coach/take-recorded", onPitch })).toThrow();
      }
    });

    it("clears the part when the part is cleared", () => {
      const state = studioReducer(practiced(), { type: "score/part-selected", part: null });
      expect(state.preferences.resume[0]).toMatchObject({ part: null, partName: null });
    });

    it("persists schema v7 and restores it", () => {
      const saved = persistedPreferences(practiced());
      expect(saved.schemaVersion).toBe(7);
      const restored = migratePersistedPreferences(JSON.parse(JSON.stringify(saved)));
      expect(restored.preferences.resume).toEqual(practiced().preferences.resume);
      const bad = (resume: unknown) => ({ ...saved, preferences: { ...saved.preferences, resume } });
      expect(() => migratePersistedPreferences(bad("nope"))).toThrow();
      expect(() => migratePersistedPreferences(bad([{ scoreId: "a", tempo: 9000 }]))).toThrow();
    });

    it.each([4, 5])("migrates v%i by seeding the active score's part and bars", (version) => {
      const saved = persistedPreferences(practiced());
      const { resume: _drop, ...rest } = saved.preferences;
      const old = migratePersistedPreferences({ ...saved, schemaVersion: version, preferences: rest });
      expect(old.schemaVersion).toBe(7);
      expect(old.preferences.resume).toEqual([
        { scoreId: "a", part: "P2", partName: null, bars: version === 4 ? null : [2, 4], tempo: null, takeOnPitch: null },
      ]);
    });

    it("migrates v6 and drops the old signed take average, which measured something else", () => {
      const saved = persistedPreferences(practiced());
      const v6Resume = saved.preferences.resume.map(({ takeOnPitch: _drop, ...item }) => ({ ...item, takeCents: -12 }));
      const old = migratePersistedPreferences({
        ...saved,
        schemaVersion: 6,
        preferences: { ...saved.preferences, resume: v6Resume },
      });
      expect(old.schemaVersion).toBe(7);
      expect(old.preferences.resume).toEqual([
        { scoreId: "a", part: "P2", partName: "Alto", bars: [2, 4], tempo: 80, takeOnPitch: null },
      ]);
      expect(() =>
        migratePersistedPreferences({
          ...saved,
          schemaVersion: 6,
          preferences: { ...saved.preferences, resume: [{ ...v6Resume[0], takeCents: 1.5 }] },
        }),
      ).toThrow();
    });

    it("migrates v2 and v3 to an empty resume list", () => {
      const v3 = migratePersistedPreferences({
        format: "kannel-rehearsal-studio-preferences",
        schemaVersion: 3,
        preferences: {
          activeWorkflow: "view",
          assistantOpen: true,
          activeScore: null,
          recentScores: [],
          selectedPart: null,
        },
      });
      expect(v3.preferences.resume).toEqual([]);
    });
  });

  describe("context bars", () => {
    const ref = (id: string, lineage = `lineage-${id}`, version = 1) => ({
      id,
      kind: "score" as const,
      lineage,
      version,
      mediaType: "application/vnd.recordare.musicxml+xml",
      provenance: { origin: "host" },
      label: id,
    });
    const outline = (scoreId: string, parts = ["P1", "P2"], bars: [number, number] | null = [1, 4]) => ({
      scoreId,
      parts: parts.map((id) => ({ id, name: `Name ${id}` })),
      bars,
    });
    const active = () => studioReducer(createInitialState(), { type: "score/selected", reference: ref("a") });
    const outlined = () => studioReducer(active(), { type: "context/outlined", outline: outline("a") });

    it("starts with the whole piece and no outline", () => {
      const state = createInitialState();
      expect(state.preferences.selectedBars).toBeNull();
      expect(state.transient.outline).toBeNull();
    });

    it("stores, clamps and rejects bar ranges against the outline", () => {
      const pick = (bars: [number, number] | null) =>
        studioReducer(outlined(), { type: "context/bars-selected", bars });
      const two = pick([2, 3]);
      expect(two.preferences.selectedBars).toEqual([2, 3]);
      expect(two.transient.liveMessage).toBe("Bars 2 to 3 selected.");
      expect(() => pick([3, 2])).toThrow("Invalid Studio bar range.");
      const all = pick([0, 9]);
      expect(all.preferences.selectedBars).toBeNull();
      expect(all.transient.liveMessage).toBe("All bars selected.");
      expect(pick([3, 9]).preferences.selectedBars).toEqual([3, 4]);
      expect(() => pick([7, 9])).toThrow("Invalid Studio bar range.");
      expect(pick([4, 4]).transient.liveMessage).toBe("Bar 4 selected.");
    });

    it("accepts bars before an outline and rejects invalid input", () => {
      const pick = (bars: unknown) =>
        studioReducer(active(), { type: "context/bars-selected", bars: bars as never });
      expect(pick([2, 3]).preferences.selectedBars).toEqual([2, 3]);
      expect(pick(null).preferences.selectedBars).toBeNull();
      expect(() =>
        studioReducer(createInitialState(), { type: "context/bars-selected", bars: [1, 2] }),
      ).toThrow("Invalid Studio bar range.");
      for (const bad of [[1.5, 2], [-1, 2], [1, 10000]]) expect(() => pick(bad)).toThrow("Invalid Studio bar range.");
    });

    it("reconciles an outline with the stored part and bars", () => {
      const base = active();
      expect(studioReducer(base, { type: "context/outlined", outline: outline("other") })).toBe(base);
      expect(
        studioReducer(base, { type: "context/outlined", outline: outline("a", ["P1"]) }).preferences.selectedPart,
      ).toBe("P1");
      const withPart = studioReducer(base, { type: "score/part-selected", part: "P2" });
      expect(
        studioReducer(withPart, { type: "context/outlined", outline: outline("a") }).preferences.selectedPart,
      ).toBe("P2");
      expect(
        studioReducer(withPart, { type: "context/outlined", outline: outline("a", ["P1", "P3"]) }).preferences
          .selectedPart,
      ).toBeNull();
      const bars = (range: [number, number]) =>
        studioReducer(
          studioReducer(base, { type: "context/bars-selected", bars: range }),
          { type: "context/outlined", outline: outline("a") },
        ).preferences.selectedBars;
      expect(bars([3, 9])).toEqual([3, 4]);
      expect(bars([7, 9])).toBeNull();
      expect(bars([1, 4])).toBeNull();
      const kept = studioReducer(
        studioReducer(base, { type: "context/bars-selected", bars: [2, 3] }),
        { type: "context/outlined", outline: outline("a", ["P1", "P2"], null) },
      );
      expect(kept.preferences.selectedBars).toEqual([2, 3]);
    });

    it("keeps bars for the same lineage and clears them for another score", () => {
      const picked = studioReducer(outlined(), { type: "context/bars-selected", bars: [2, 3] });
      const other = studioReducer(picked, { type: "score/selected", reference: ref("b") });
      expect(other.preferences.selectedBars).toBeNull();
      expect(other.transient.outline).toBeNull();
      const newer = studioReducer(picked, { type: "score/selected", reference: ref("a2", "lineage-a", 2) });
      expect(newer.preferences.selectedBars).toEqual([2, 3]);
      expect(newer.transient.outline).toBeNull();
    });

    it("persists schema v5 and migrates v4", () => {
      const picked = studioReducer(outlined(), { type: "context/bars-selected", bars: [2, 3] });
      const saved = persistedPreferences(picked);
      expect(saved.schemaVersion).toBe(7);
      expect(saved.preferences.selectedBars).toEqual([2, 3]);
      expect(migratePersistedPreferences(JSON.parse(JSON.stringify(saved))).preferences.selectedBars).toEqual([2, 3]);
      const { selectedBars: _drop, ...v4Preferences } = saved.preferences;
      const v4 = migratePersistedPreferences({ ...saved, schemaVersion: 4, preferences: v4Preferences });
      expect(v4.schemaVersion).toBe(7);
      expect(v4.preferences.selectedBars).toBeNull();
      expect(v4.preferences.selectedPart).toBe(saved.preferences.selectedPart);
      const withBars = (selectedBars: unknown, activeScore = saved.preferences.activeScore) => ({
        ...saved,
        preferences: { ...saved.preferences, selectedBars, activeScore },
      });
      expect(() => migratePersistedPreferences(withBars([3, 2]))).toThrow();
      expect(() => migratePersistedPreferences(withBars("2-3"))).toThrow();
      expect(() => migratePersistedPreferences(withBars([2, 3], null))).toThrow();
    });

    it("rejects a state whose outline has invalid bars", () => {
      const state = outlined();
      expect(isStudioState(state)).toBe(true);
      expect(
        isStudioState({
          ...state,
          transient: { ...state.transient, outline: { ...state.transient.outline, bars: [4, 1] } },
        }),
      ).toBe(false);
    });
  });
});

describe("shownWorkflow", () => {
  it("shows the removed Library workflow as Practice and every tab as itself", () => {
    expect(shownWorkflow("library")).toBe("practice");
    for (const workflow of ["import", "review", "view", "practice", "coach", "edit", "compare", "export", "setup"] as const) {
      expect(shownWorkflow(workflow)).toBe(workflow);
    }
  });
});
