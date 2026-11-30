import { describe, expect, it, vi } from "vitest";
import type { ScoreDom } from "../practice-coach/scoreDom.ts";
import type { BrowserAudioCapture } from "../practice-coach/audioCapture.ts";
import { FakeStudioHost } from "@sheet-music-mcp/ui-kit/studio/FakeStudioHost";
import { fixtureFor } from "@sheet-music-mcp/ui-kit/studio/fixtures";
import type { StudioCoachUi } from "./coachUi.ts";
import { StudioCoachAdapter } from "./coach.ts";
import type { StudioPracticeAdapter } from "./practice.ts";

const XML =
  '<score-partwise><part-list><score-part id="P1"><part-name>Alto</part-name></score-part></part-list><part id="P1"/></score-partwise>';

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
}

describe("Studio coach startup", () => {
  it("blocks concurrent starts and cleans a session that arrives after its context is stale", async () => {
    const loading = deferred<NonNullable<ReturnType<typeof fixtureFor>>>();
    const host = new FakeStudioHost({
      answers: {
        "pitch-mcp/load_score": () => loading.promise,
      },
    });
    const scoreA = host.seed("score", "Score A", { encoding: "text", text: XML });
    const scoreB = host.seed("score", "Score B", { encoding: "text", text: XML });
    let controls:
      | { startListening(): Promise<void> }
      | undefined;
    const ui = {
      bind(value: typeof controls) { controls = value ?? undefined; },
      setBrowserMicrophoneAvailable: () => {},
      applyHostContext: () => {},
      showMode: () => {},
      showNotice: () => {},
      showSession: () => {},
      showHistory: () => {},
      showReading: () => {},
      clearReading: () => {},
      showReport: () => {},
      microphoneSource: () => "server",
      setMicrophoneSource: () => {},
      showFindings: () => {},
      showAssistantReply: () => {},
    } as unknown as StudioCoachUi;
    const scoreDom = {
      onResize: () => {},
      containerWidth: () => 800,
      showPage: () => {},
      placeCursor: () => {},
      hideCursor: () => {},
    } as unknown as ScoreDom;
    const capture = {
      supported: () => true,
      start: vi.fn(),
      stop: vi.fn(async () => {}),
    } satisfies BrowserAudioCapture;
    const practice = {
      snapshot: () => undefined,
      modelContext: () => "",
    } as unknown as StudioPracticeAdapter;
    const adapter = new StudioCoachAdapter(
      host,
      ui,
      scoreDom,
      [],
      practice,
      capture,
    );
    await adapter.start();
    await adapter.setContext(scoreA, "P1");

    const first = controls!.startListening();
    await vi.waitFor(() =>
      expect(host.calls.filter((call) => call.target === "pitch-mcp/load_score")).toHaveLength(1)
    );
    const concurrent = controls!.startListening();
    await Promise.resolve();
    await Promise.resolve();
    await adapter.setContext(scoreB, "P1");
    loading.resolve(fixtureFor("pitch-mcp", "load_score")!);
    await first;
    await concurrent;

    const targets = host.calls.filter((call) => call.method === "invoke").map((call) => call.target);
    expect(targets.filter((target) => target === "pitch-mcp/load_score")).toHaveLength(1);
    expect(targets.filter((target) => target === "pitch-mcp/stop_monitoring")).toHaveLength(1);
    expect(targets).not.toContain("pitch-mcp/start_monitoring");
  });

  it("does not let stale startup cleanup clear a newer score context", async () => {
    const drawing = deferred<NonNullable<ReturnType<typeof fixtureFor>>>();
    const host = new FakeStudioHost({
      answers: {
        "pitch-mcp/get_score_for_session": () => drawing.promise,
      },
    });
    const scoreA = host.seed("score", "Score A", { encoding: "text", text: XML });
    const scoreB = host.seed("score", "Score B", { encoding: "text", text: XML });
    let controls: { startListening(): Promise<void> } | undefined;
    const modes: string[] = [];
    const sessions: string[] = [];
    const ui = {
      bind(value: typeof controls) { controls = value ?? undefined; },
      setBrowserMicrophoneAvailable: () => {},
      applyHostContext: () => {},
      showMode: (mode: string) => modes.push(mode),
      showNotice: () => {},
      showSession: (session: { sessionId: string } | undefined) =>
        sessions.push(session?.sessionId ?? "none"),
      showHistory: () => {},
      showReading: () => {},
      clearReading: () => {},
      showReport: () => {},
      microphoneSource: () => "server",
      setMicrophoneSource: () => {},
      showFindings: () => {},
      showAssistantReply: () => {},
    } as unknown as StudioCoachUi;
    const scoreDom = {
      onResize: () => {},
      containerWidth: () => 800,
      showPage: () => {},
      placeCursor: () => {},
      hideCursor: () => {},
    } as unknown as ScoreDom;
    const capture = {
      supported: () => true,
      start: vi.fn(),
      stop: vi.fn(async () => {}),
    } satisfies BrowserAudioCapture;
    const practice = {
      snapshot: () => undefined,
      modelContext: () => "",
    } as unknown as StudioPracticeAdapter;
    const adapter = new StudioCoachAdapter(
      host,
      ui,
      scoreDom,
      [],
      practice,
      capture,
    );
    await adapter.start();
    await adapter.setContext(scoreA, "P1");
    const starting = controls!.startListening();
    await vi.waitFor(() =>
      expect(host.calls.some((call) => call.target === "pitch-mcp/get_score_for_session")).toBe(true)
    );

    await adapter.setContext(scoreB, "P1");
    drawing.resolve(fixtureFor("pitch-mcp", "get_score_for_session")!);
    await starting;

    expect(modes.at(-1)).toBe("ready");
    expect(sessions.at(-1)).toBe("");
    expect(host.calls.filter((call) => call.target === "pitch-mcp/stop_monitoring")).toHaveLength(1);
  });
});
