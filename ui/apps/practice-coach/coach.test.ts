import { describe, expect, it, vi } from "vitest";
import { FakeBridge, type FakeScript } from "@sheet-music-mcp/ui-kit/host/FakeBridge";
import type { ToolResult } from "@sheet-music-mcp/ui-kit/host/HostBridge";
import {
  PracticeCoach,
  type CoachScore,
  type CoachUi,
  type Mode,
  type Poller,
  type Reading,
  type ReportView,
  type TipsContext,
  type TipsHandler,
} from "./coach.ts";
import type { BarSummary } from "./history.ts";
import type { MicrophoneSource } from "./audioCapture.ts";
import type { AudioChunk, BrowserAudioCapture } from "./audioCapture.ts";
import { NOTICES, type SessionInfo, type SummaryReport } from "./messages.ts";

const json = (data: unknown): ToolResult => ({ content: [{ type: "text", text: JSON.stringify(data) }] });
const failure = (code: string): ToolResult => ({ isError: true, content: [{ type: "text", text: JSON.stringify({ error: "x", error_code: code }) }] });

const SESSION = { session_id: "s1", part_id: "P2", part_name: "Alto", measure_count: 4, duration_seconds: 16, tempo_bpm: 60 };
const position = (measure: number, beat: number, status: string, cents: number | null) => ({
  structuredContent: { session_id: "s1", measure, beat, expected_note: "A3", sung_pitch_hz: cents === null ? null : 220, accuracy_cents: cents, status },
});
const SUMMARY = {
  session_id: "s1",
  timed_out: false,
  summary: { measures_covered: 2, avg_accuracy_cents: 12, accuracy_histogram: { on_pitch: 3, sharp: 1, flat: 0, uncertain: 1, no_signal: 0 }, highlights: [] },
};

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

class FakeUi implements CoachUi {
  modes: Mode[] = [];
  notices: (string | undefined)[] = [];
  readings: Reading[] = [];
  histories: BarSummary[][] = [];
  sessions: (SessionInfo | undefined)[] = [];
  reports: ReportView[] = [];
  themes: unknown[] = [];
  source: MicrophoneSource = "server";
  applyHostContext(context: unknown) { this.themes.push(context); }
  showMode(mode: Mode) { this.modes.push(mode); }
  showNotice(text: string | undefined) { this.notices.push(text); }
  showSession(session: SessionInfo | undefined) { this.sessions.push(session); }
  showReading(reading: Reading) { this.readings.push(reading); }
  clearReading() { this.readings.push({ cleared: true } as unknown as Reading); }
  showHistory(bars: BarSummary[]) { this.histories.push(bars); }
  showReport(report: ReportView) { this.reports.push(report); }
  microphoneSource() { return this.source; }
  setMicrophoneSource(source: MicrophoneSource) { this.source = source; }
  setBrowserMicrophoneAvailable() {}
  get mode() { return this.modes.at(-1); }
  get notice() { return this.notices.at(-1); }
}

class FakeScore implements CoachScore {
  loaded: string[] = [];
  cursors: [number, number][] = [];
  hidden = 0;
  async load(xml: string) { this.loaded.push(xml); }
  showCursor(measure: number, beat: number) { this.cursors.push([measure, beat]); }
  hideCursor() { this.hidden++; }
}

class FakePoller implements Poller {
  running = false;
  constructor(readonly request: () => Promise<void>) {}
  start() { this.running = true; }
  stop() { this.running = false; }
  onVisibilityChange() {}
}

class FakeCapture implements BrowserAudioCapture {
  available = true;
  starts = 0;
  stops = 0;
  failure: Error | undefined;
  startGate: Promise<void> | undefined;
  onChunk: ((chunk: AudioChunk) => void) | undefined;
  onInterrupted: (() => void) | undefined;
  supported() { return this.available; }
  async start(onChunk: (chunk: AudioChunk) => void, onInterrupted?: () => void) {
    this.starts++;
    if (this.failure) throw this.failure;
    this.onChunk = onChunk;
    this.onInterrupted = onInterrupted;
    await this.startGate;
  }
  async stop() { this.stops++; }
  emit(chunk: AudioChunk = { pcmB64: "AgA=", sampleRate: 16_000 }) { this.onChunk?.(chunk); }
  interrupt() { this.onInterrupted?.(); }
}

interface Harness {
  coach: PracticeCoach;
  bridge: FakeBridge;
  ui: FakeUi;
  score: FakeScore;
  poller: () => FakePoller;
  capture?: FakeCapture;
}

async function open(script: FakeScript & { tips?: TipsHandler; capture?: FakeCapture; serverMicrophone?: boolean }, run = true): Promise<Harness> {
  const bridge = new FakeBridge(script);
  const ui = new FakeUi();
  const score = new FakeScore();
  let poller: FakePoller | undefined;
  const coach = new PracticeCoach(bridge, ui, score, (request) => (poller = new FakePoller(request)), {
    ...(script.tips ? { tips: script.tips } : {}),
    ...(script.capture ? { capture: script.capture } : {}),
    ...(script.serverMicrophone === undefined ? {} : { serverMicrophone: script.serverMicrophone }),
  });
  if (run) {
    await coach.start();
    await bridge.settled();
    await coach.idle();
  }
  return { coach, bridge, ui, score, poller: () => poller!, capture: script.capture };
}

const practiceScript = (
  overrides: Record<
    string,
    ToolResult | ((a: Record<string, unknown>) => ToolResult | Promise<ToolResult>)
  > = {},
): FakeScript => ({
  toolInput: { arguments: { musicxml_path: "/s.mxl", part: "Alto" } },
  toolResult: { structuredContent: SESSION },
  toolAnswers: {
    get_score_for_session: { structuredContent: { session_id: "s1", musicxml: "<score-partwise/>" } },
    list_sessions: json({ sessions: [{ session_id: "s1", part: "Alto", state: "monitoring", idle_seconds: 0 }] }),
    get_current_position: position(1, 1, "on_pitch", 3),
    stop_monitoring: json(SUMMARY),
    start_monitoring: json({ status: "started", session_id: "s1" }),
    start_practice: { structuredContent: SESSION },
    ...overrides,
  },
});

describe("opening", () => {
  it("opens a started practice: shows the session, draws the score, starts polling", async () => {
    const h = await open(practiceScript());
    expect(h.ui.sessions.at(-1)).toMatchObject({ sessionId: "s1", partName: "Alto" });
    expect(h.score.loaded).toEqual(["<score-partwise/>"]);
    expect(h.ui.mode).toBe("listening");
    expect(h.poller().running).toBe(true);
    expect(h.bridge.calls.map((c) => (c.params as { name?: string }).name).filter(Boolean)).toEqual(["get_score_for_session", "list_sessions"]);
  });

  it("is ready, not listening, for a loaded session (microphone still closed)", async () => {
    const h = await open(practiceScript({ list_sessions: json({ sessions: [{ session_id: "s1", state: "loaded" }] }) }));
    expect(h.ui.mode).toBe("ready");
    expect(h.poller()).toBeUndefined();
  });

  it("is ready when list_sessions fails (a session it cannot see is not assumed to listen)", async () => {
    const h = await open(practiceScript({ list_sessions: failure("PROCESSING_FAILED") }));
    expect(h.ui.mode).toBe("ready");
  });

  it("shows the empty state when the call carried no session", async () => {
    const h = await open({ toolInput: { arguments: {} }, toolResult: { content: [] } });
    expect(h.ui.mode).toBe("empty");
    expect(h.ui.notice).toMatch(/No practice session/);
    expect(h.bridge.calls).toEqual([]);
  });

  it("shows the error state with the server's code when start_practice failed", async () => {
    const h = await open({ toolInput: { arguments: { part: "Alto" } }, toolResult: failure("PROCESSING_FAILED") });
    expect(h.ui.mode).toBe("empty");
    expect(h.ui.notice).toMatch(/PROCESSING_FAILED/);
  });

  it("still gives pitch feedback when the score cannot be fetched", async () => {
    const h = await open(practiceScript({ get_score_for_session: failure("SESSION_NOT_FOUND") }));
    expect(h.ui.mode).toBe("listening");
    expect(h.ui.notices).toContain("The score could not be shown. Pitch feedback still works.");
  });

  it("applies the host theme", async () => {
    const h = await open({ ...practiceScript(), context: { theme: "dark" } });
    expect(h.ui.themes[0]).toMatchObject({ theme: "dark" });
  });
});

describe("polling a take", () => {
  it("polls get_current_position, shows each reading and moves the cursor", async () => {
    const answers = [position(1, 1, "on_pitch", 3), position(1, 2, "sharp", 32), position(2, 1, "uncertain", null)];
    let i = 0;
    const h = await open(practiceScript({ get_current_position: () => answers[i++] as ToolResult }));
    for (let n = 0; n < 3; n++) await h.poller().request();
    expect(h.ui.readings.map((r) => [r.status.label, r.measure, r.beat])).toEqual([
      ["On pitch", 1, 1],
      ["Sharp", 1, 2],
      ["Not sure", 2, 1],
    ]);
    expect(h.score.cursors).toEqual([[1, 1], [1, 2], [2, 1]]);
    expect(h.bridge.calls.filter((c) => (c.params as { name?: string }).name === "get_current_position")[0]?.params).toEqual({
      name: "get_current_position",
      arguments: { session_id: "s1" },
    });
  });

  it("gives the meter a needle for graded frames and none for uncertain ones", async () => {
    const answers = [position(1, 1, "flat", -20), position(1, 1, "uncertain", null)];
    let i = 0;
    const h = await open(practiceScript({ get_current_position: () => answers[i++] as ToolResult }));
    await h.poller().request();
    await h.poller().request();
    expect(h.ui.readings.map((r) => r.needle)).toEqual([30, null]);
    expect(h.ui.readings[0]?.text).toBe("\u221220 cents, flat");
  });

  it("keeps a history and shows the last bars", async () => {
    const answers = [position(1, 1, "on_pitch", 0), position(2, 1, "sharp", 40)];
    let i = 0;
    const h = await open(practiceScript({ get_current_position: () => answers[i++] as ToolResult }));
    await h.poller().request();
    await h.poller().request();
    expect(h.ui.histories.at(-1)?.map((b) => [b.measure, b.status])).toEqual([[1, "on_pitch"], [2, "sharp"]]);
  });

  it("when the session closed (idle timeout), stops polling and shows the summary kept", async () => {
    const h = await open(practiceScript({ get_current_position: failure("SESSION_NOT_FOUND"), stop_monitoring: json({ ...SUMMARY, timed_out: true }) }));
    await h.poller().request();
    await h.coach.idle();
    expect(h.poller().running).toBe(false);
    expect(h.ui.mode).toBe("report");
    expect(h.ui.reports.at(-1)?.report.timedOut).toBe(true);
    expect(h.ui.notices).toContain("This practice session has closed. Showing the summary kept when it did.");
  });

  it("shows notes by result from the summary's notes, not the live-frame counts", async () => {
    const notes = [
      { measure: 1, beat: 1, expected: "A3", cents: 3, status: "on_pitch" },
      { measure: 1, beat: 3, expected: "A3", cents: 40, status: "sharp" },
    ];
    const h = await open(practiceScript({
      stop_monitoring: json({ ...SUMMARY, summary: { ...SUMMARY.summary, notes } }),
    }));
    await h.coach.stop();
    expect(h.ui.reports.at(-1)?.report.histogram).toEqual({ on_pitch: 1, sharp: 1, flat: 0, uncertain: 0, no_signal: 0 });
  });

  it("keeps the frame counts when the server sends no notes", async () => {
    const h = await open(practiceScript());
    await h.coach.stop();
    expect(h.ui.reports.at(-1)?.report.histogram).toEqual(SUMMARY.summary.accuracy_histogram);
  });

  it("tells the singer after repeated failures and clears the notice when the server answers again", async () => {
    let fail = true;
    const h = await open(practiceScript({ get_current_position: () => (fail ? failure("PROCESSING_FAILED") : position(1, 1, "on_pitch", 0)) }));
    for (let n = 0; n < 3; n++) await h.poller().request();
    expect(h.ui.notice).toBe("Lost contact with the server. Still trying.");
    fail = false;
    await h.poller().request();
    expect(h.ui.notice).toBeUndefined();
  });

  it("stops with the summary so far when the server's live analysis broke", async () => {
    let state = "monitoring";
    const h = await open(practiceScript({
      get_current_position: () => {
        state = "failed";
        return failure("PROCESSING_FAILED");
      },
      list_sessions: () => json({ sessions: [{ session_id: "s1", part: "Alto", state, idle_seconds: 0 }] }),
    }));
    await h.poller().request();
    await h.coach.idle();
    expect(h.ui.mode).toBe("report");
    expect(h.poller().running).toBe(false);
    expect(h.bridge.calls.some((call) => (call.params as { name?: string }).name === "stop_monitoring")).toBe(true);
    expect(h.ui.notice).toBe(NOTICES.analysisFailed);
  });

  it("treats a thrown call (host gone) as a failure, not a crash", async () => {
    const h = await open(practiceScript());
    h.bridge.callTool = async () => {
      throw new Error("gone");
    };
    for (let n = 0; n < 3; n++) await h.poller().request();
    expect(h.ui.notice).toBe("Lost contact with the server. Still trying.");
  });

  it("drops a position that arrives after the take was stopped", async () => {
    let resolvePosition!: (value: ToolResult) => void;
    const pending = new Promise<ToolResult>((resolve) => {
      resolvePosition = resolve;
    });
    const h = await open(practiceScript());
    const callTool = h.bridge.callTool.bind(h.bridge);
    h.bridge.callTool = async (name, args) =>
      name === "get_current_position" ? pending : callTool(name, args);
    const polling = h.poller().request();
    await h.coach.stop();
    resolvePosition(position(2, 1, "sharp", 35));
    await polling;
    await h.coach.idle();

    expect(h.ui.readings).toEqual([]);
    expect(h.ui.mode).toBe("report");
  });
});

describe("Start and Stop", () => {
  it("Stop calls stop_monitoring and shows the report from its summary and the history", async () => {
    const h = await open(practiceScript());
    await h.poller().request();
    await h.coach.stop();
    expect(h.poller().running).toBe(false);
    expect(h.ui.modes).toContain("stopping");
    expect(h.ui.mode).toBe("report");
    const view = h.ui.reports.at(-1)!;
    expect(view.report).toMatchObject({ measuresCovered: 2, avgCents: 12 });
    expect(view.bars.map((b) => b.measure)).toEqual([1]);
    expect(view.canPracticeAgain).toBe(true);
    expect(view.canAskForTips).toBe(false);
    expect(h.score.hidden).toBeGreaterThan(0);
  });

  it("a failed stop is reported, not swallowed", async () => {
    const h = await open(practiceScript({ stop_monitoring: failure("SESSION_NOT_FOUND") }));
    await h.coach.stop();
    expect(h.ui.notice).toMatch(/SESSION_NOT_FOUND/);
    expect(h.ui.mode).toBe("empty");
  });

  it("suppresses a late stop report after a new generation adopts the same session id", async () => {
    const stopping = deferred<ToolResult>();
    const stopped = vi.fn(async () => {});
    const h = await open({
      ...practiceScript({ stop_monitoring: () => stopping.promise }),
      tips: { ask: async () => {}, stopped },
    });
    await h.poller().request();

    const stop = h.coach.stop();
    await vi.waitFor(() =>
      expect(h.bridge.calls.filter(
        (call) => (call.params as { name?: string }).name === "stop_monitoring",
      )).toHaveLength(1)
    );
    await h.coach.practiceAgain();
    stopping.resolve(json(SUMMARY));
    await stop;

    expect(h.ui.reports).toEqual([]);
    expect(stopped).not.toHaveBeenCalled();
    expect(h.ui.mode).toBe("listening");
    expect(h.ui.sessions.at(-1)?.sessionId).toBe("s1");
  });

  it("suppresses a late stop report after the session was discarded", async () => {
    const stopping = deferred<ToolResult>();
    let stops = 0;
    const stopped = vi.fn(async () => {});
    const h = await open({
      ...practiceScript({
        stop_monitoring: () => ++stops === 1 ? stopping.promise : json(SUMMARY),
      }),
      tips: { ask: async () => {}, stopped },
    });
    const stop = h.coach.stop();
    await vi.waitFor(() =>
      expect(h.bridge.calls.filter(
        (call) => (call.params as { name?: string }).name === "stop_monitoring",
      )).toHaveLength(1)
    );

    await h.coach.discard();
    stopping.resolve(json(SUMMARY));
    await stop;

    expect(h.ui.reports).toEqual([]);
    expect(stopped).not.toHaveBeenCalled();
    expect(h.ui.mode).toBe("empty");
    expect(h.ui.sessions.at(-1)).toBeUndefined();
    expect(h.ui.histories.at(-1)).toEqual([]);
  });

  it("Start opens the microphone of a loaded session and begins polling", async () => {
    const h = await open(practiceScript({ list_sessions: json({ sessions: [{ session_id: "s1", state: "loaded" }] }) }));
    await h.coach.startListening();
    expect(h.bridge.calls.some((c) => (c.params as { name?: string }).name === "start_monitoring")).toBe(true);
    expect(h.ui.mode).toBe("listening");
    expect(h.poller().running).toBe(true);
  });

  it("a failed Start says so and stays ready", async () => {
    const h = await open(practiceScript({ list_sessions: json({ sessions: [] }), start_monitoring: failure("PROCESSING_FAILED") }));
    await h.coach.startListening();
    expect(h.ui.mode).toBe("ready");
    expect(h.ui.notice).toMatch(/PROCESSING_FAILED/);
  });

  it("uses pushed audio for a browser microphone and shows each push's position without polling", async () => {
    const capture = new FakeCapture();
    const h = await open({
      ...practiceScript({
        list_sessions: json({ sessions: [{ session_id: "s1", state: "loaded" }] }),
        push_audio_chunk: position(2, 1, "flat", -18),
      }),
      capture,
    });
    h.ui.source = "browser";
    await h.coach.startListening();
    expect(h.bridge.calls.at(-1)?.params).toEqual({
      name: "start_monitoring",
      arguments: { session_id: "s1", source: "pushed" },
    });
    expect(capture.starts).toBe(1);
    expect(h.ui.mode).toBe("listening");
    expect(h.poller()).toBeUndefined();
    capture.emit();
    await h.coach.idle();
    expect(h.ui.readings.at(-1)).toMatchObject({ statusCode: "flat", cents: -18, measure: 2 });
    expect(h.bridge.calls.some((call) => (call.params as { name?: string }).name === "get_current_position")).toBe(false);
    expect((h.bridge.calls.at(-1)?.params as { name: string }).name).toBe("push_audio_chunk");
  });

  it("falls back to the server microphone when browser permission fails", async () => {
    const capture = new FakeCapture();
    capture.failure = new Error("denied");
    const h = await open({
      ...practiceScript({ list_sessions: json({ sessions: [{ session_id: "s1", state: "loaded" }] }) }),
      capture,
    });

    h.ui.source = "browser";
    await h.coach.startListening();
    expect(h.ui.source).toBe("server");
    expect(h.ui.mode).toBe("listening");
    expect(h.ui.notice).toMatch(/Using the server microphone/);
    expect(h.bridge.calls.filter((call) => (call.params as { name?: string }).name === "start_monitoring").map((call) => call.params)).toEqual([
      { name: "start_monitoring", arguments: { session_id: "s1", source: "pushed" } },
      { name: "start_monitoring", arguments: { session_id: "s1" } },
    ]);
  });

  it("with the server microphone off, a browser failure asks for the browser microphone and never starts the server's", async () => {
    const capture = new FakeCapture();
    capture.failure = new Error("denied");
    const h = await open({
      ...practiceScript({ list_sessions: json({ sessions: [{ session_id: "s1", state: "loaded" }] }) }),
      capture,
      serverMicrophone: false,
    });

    h.ui.source = "browser";
    await h.coach.startListening();
    expect(h.ui.source).toBe("browser");
    expect(h.ui.mode).toBe("ready");
    expect(h.ui.notice).toBe(NOTICES.browserOnly("capture"));
    expect(h.bridge.calls.filter((call) => (call.params as { name?: string }).name === "start_monitoring").map((call) => call.params)).toEqual([
      { name: "start_monitoring", arguments: { session_id: "s1", source: "pushed" } },
    ]);
  });

  it("with the server microphone off, an interrupted browser stream stops listening instead of switching", async () => {
    const capture = new FakeCapture();
    const h = await open({
      ...practiceScript({ list_sessions: json({ sessions: [{ session_id: "s1", state: "loaded" }] }) }),
      capture,
      serverMicrophone: false,
    });
    h.ui.source = "browser";
    await h.coach.startListening();
    capture.interrupt();
    await h.coach.idle();

    expect(h.ui.source).toBe("browser");
    expect(h.ui.mode).toBe("ready");
    expect(h.ui.notice).toBe(NOTICES.browserOnly("capture"));
    expect(h.bridge.calls.filter((call) => (call.params as { name?: string }).name === "start_monitoring")).toHaveLength(1);
  });

  it("with the server microphone off, a server choice still listens through the browser", async () => {
    const capture = new FakeCapture();
    const h = await open({
      ...practiceScript({ list_sessions: json({ sessions: [{ session_id: "s1", state: "loaded" }] }) }),
      capture,
      serverMicrophone: false,
    });
    h.ui.source = "server";
    await h.coach.startListening();
    expect(capture.starts).toBe(1);
    expect(h.ui.mode).toBe("listening");
    expect(h.bridge.calls.filter((call) => (call.params as { name?: string }).name === "start_monitoring").map((call) => call.params)).toEqual([
      { name: "start_monitoring", arguments: { session_id: "s1", source: "pushed" } },
    ]);
  });

  it("does not resume listening when a session is discarded during browser capture startup", async () => {
    const capture = new FakeCapture();
    let releaseGate = () => {};
    capture.startGate = new Promise<void>((resolve) => {
      releaseGate = resolve;
    });
    const h = await open({
      ...practiceScript({
        list_sessions: json({ sessions: [{ session_id: "s1", state: "loaded" }] }),
      }),
      capture,
    });
    h.ui.source = "browser";
    const starting = h.coach.startListening();
    await vi.waitFor(() => expect(capture.starts).toBe(1));
    await h.coach.discard();
    releaseGate();
    await starting;

    expect(capture.starts).toBe(1);
    expect(capture.stops).toBeGreaterThan(0);
    expect(h.ui.mode).toBe("empty");
  });

  it("falls back to server capture when the browser stream is interrupted", async () => {
    const capture = new FakeCapture();
    const h = await open({
      ...practiceScript({
        list_sessions: json({ sessions: [{ session_id: "s1", state: "loaded" }] }),
      }),
      capture,
    });
    h.ui.source = "browser";
    await h.coach.startListening();

    capture.interrupt();
    await h.coach.idle();

    expect(h.ui.source).toBe("server");
    expect(h.ui.mode).toBe("listening");
    expect(h.ui.notice).toMatch(/Using the server microphone/);
    expect(h.poller().running).toBe(true);
  });

  it("does not send browser chunks while the tab is hidden", async () => {
    const capture = new FakeCapture();
    let hidden = false;
    const bridge = new FakeBridge(practiceScript({
      list_sessions: json({ sessions: [{ session_id: "s1", state: "loaded" }] }),
    }));
    const ui = new FakeUi();
    const score = new FakeScore();
    const coach = new PracticeCoach(
      bridge,
      ui,
      score,
      (request) => new FakePoller(request),
      { capture, isHidden: () => hidden },
    );
    await coach.start();
    await bridge.settled();
    await coach.idle();
    ui.source = "browser";
    await coach.startListening();
    hidden = true;
    capture.emit();
    await coach.idle();

    expect(bridge.calls.filter((call) => (call.params as { name?: string }).name === "push_audio_chunk")).toEqual([]);
  });

  it("ends a browser take when a push reports that the session closed", async () => {
    const capture = new FakeCapture();
    const h = await open({
      ...practiceScript({
        list_sessions: json({ sessions: [{ session_id: "s1", state: "loaded" }] }),
        push_audio_chunk: failure("SESSION_NOT_FOUND"),
      }),
      capture,
    });
    h.ui.source = "browser";
    await h.coach.startListening();
    capture.emit();
    await h.coach.idle();
    expect(h.ui.mode).toBe("report");
    expect(h.ui.notice).toBe("This practice session has closed. Showing the summary kept when it did.");
  });

  it("switches a listening session from the server to the browser", async () => {
    const capture = new FakeCapture();
    const h = await open({ ...practiceScript(), capture });
    const serverPoller = h.poller();
    await h.coach.selectMicrophone("browser");
    expect(serverPoller.running).toBe(false);
    expect(capture.starts).toBe(1);
    expect(h.ui.mode).toBe("listening");
    expect((h.bridge.calls.at(-1)?.params as { name: string; arguments: unknown }).arguments).toEqual({
      session_id: "s1",
      source: "pushed",
    });
  });

  it("Practice again re-runs start_practice with the original arguments and opens the new session", async () => {
    const h = await open(practiceScript());
    await h.coach.stop();
    await h.coach.practiceAgain();
    const call = h.bridge.calls.find((c) => (c.params as { name?: string }).name === "start_practice");
    expect(call?.params).toEqual({ name: "start_practice", arguments: { musicxml_path: "/s.mxl", part: "Alto" } });
    expect(h.ui.mode).toBe("listening");
    expect(h.poller().running).toBe(true);
  });

  it("starting again clears the earlier take's history", async () => {
    const h = await open(practiceScript());
    await h.poller().request();
    await h.coach.stop();
    await h.coach.practiceAgain();
    await h.coach.stop();
    expect(h.ui.reports.at(-1)?.bars).toEqual([]);
  });

  it("offers no Practice again when the opening call was not start_practice", async () => {
    const h = await open({ ...practiceScript(), toolInput: { arguments: { session_id: "s1" } }, toolResult: json({ status: "started", session_id: "s1" }) });
    await h.coach.stop();
    expect(h.ui.reports.at(-1)?.canPracticeAgain).toBe(false);
  });
});

describe("the tips seam (T1.5)", () => {
  it("shows no tips button without a handler, and offers one when a handler is given", async () => {
    const asked: string[] = [];
    const tips: TipsHandler = { ask: async (report) => void asked.push(`avg ${report.avgCents}`) };
    const h = await open({ ...practiceScript(), tips });
    await h.coach.stop();
    expect(h.ui.reports.at(-1)?.canAskForTips).toBe(true);
    await h.coach.askForTips();
    expect(asked).toEqual(["avg 12"]);
  });

  it("asking for tips with no handler does nothing", async () => {
    const h = await open(practiceScript());
    await h.coach.stop();
    await h.coach.askForTips();
    expect(h.bridge.calls.some((c) => c.method === "ui/message")).toBe(false);
  });

  it("a handler without ask shows no tips button and Stop still reports to it", async () => {
    const stopped = vi.fn(async () => {});
    const tips: TipsHandler = { stopped };
    const h = await open({ ...practiceScript(), tips });
    await h.coach.stop();
    expect(h.ui.reports.at(-1)?.canAskForTips).toBe(false);
    expect(stopped).toHaveBeenCalledTimes(1);
    await h.coach.askForTips();
  });
});

describe("asking Claude for tips (T1.5)", () => {
  it("tells the handler once when the singer stops, with the part name and the per-bar history", async () => {
    const seen: { report: SummaryReport; context: TipsContext }[] = [];
    const tips: TipsHandler = {
      ask: async () => {},
      stopped: async (report, context) => void seen.push({ report, context }),
    };
    const h = await open({ ...practiceScript(), tips });
    await h.poller().request();
    await h.coach.stop();
    expect(seen).toHaveLength(1);
    expect(seen[0]!.report).toMatchObject({ measuresCovered: 2, avgCents: 12 });
    expect(seen[0]!.context.partName).toBe("Alto");
    expect(seen[0]!.context.bars.map((b) => b.measure)).toEqual([1]);
  });

  it("carries no part name when the session had none", async () => {
    const seen: TipsContext[] = [];
    const tips: TipsHandler = { ask: async () => {}, stopped: async (_r, context) => void seen.push(context) };
    const h = await open({
      ...practiceScript(),
      toolResult: { structuredContent: { session_id: "s1", measure_count: 4 } },
      tips,
    });
    await h.coach.stop();
    expect(seen[0]?.partName).toBeUndefined();
  });

  it("does not tell the handler about a stop that produced no summary", async () => {
    let stopped = 0;
    const tips: TipsHandler = { ask: async () => {}, stopped: async () => void stopped++ };
    const h = await open({ ...practiceScript({ stop_monitoring: failure("SESSION_NOT_FOUND") }), tips });
    await h.coach.stop();
    expect(stopped).toBe(0);
  });

  it("asks once per press, with the report and the stop-time context", async () => {
    const asked: [number | null, string | undefined][] = [];
    const tips: TipsHandler = { ask: async (report, context) => void asked.push([report.avgCents, context.partName]) };
    const h = await open({ ...practiceScript(), tips });
    await h.coach.stop();
    await h.coach.askForTips();
    await h.coach.askForTips();
    expect(asked).toEqual([[12, "Alto"], [12, "Alto"]]);
  });

  it("sends nothing while an ask is still in flight, and lets a later press through", async () => {
    let releaseGate = () => {};
    const gate = new Promise<void>((resolve) => {
      releaseGate = () => resolve();
    });
    let asked = 0;
    const tips: TipsHandler = {
      ask: async () => {
        asked++;
        await gate;
      },
    };
    const h = await open({ ...practiceScript(), tips });
    await h.coach.stop();
    const inFlight = h.coach.askForTips();
    await h.coach.askForTips();
    expect(asked).toBe(1);
    releaseGate();
    await inFlight;
    expect(asked).toBe(1);
    await h.coach.askForTips();
    expect(asked).toBe(2);
  });

  it("says the tips were asked once the send succeeded", async () => {
    const h = await open({ ...practiceScript(), tips: { ask: async () => {} } });
    await h.coach.stop();
    await h.coach.askForTips();
    expect(h.ui.notice).toBe(NOTICES.tipsSent);
  });

  it("says the ask failed when the send throws, and lets a later press try again", async () => {
    let asked = 0;
    const tips: TipsHandler = {
      ask: async () => {
        asked++;
        throw new Error("the host refused the message");
      },
    };
    const h = await open({ ...practiceScript(), tips });
    await h.coach.stop();
    await h.coach.askForTips();
    expect(h.ui.notice).toBe(NOTICES.tipsFailed);
    await h.coach.askForTips();
    expect(asked).toBe(2);
  });

  it("does not ask when the take was re-opened, so a stale report cannot be sent", async () => {
    const asked: string[] = [];
    const tips: TipsHandler = { ask: async (report) => void asked.push(String(report.measuresCovered)) };
    const h = await open({ ...practiceScript(), tips });
    await h.coach.stop();
    await h.coach.practiceAgain();
    await h.coach.askForTips();
    expect(asked).toEqual([]);
  });

  it("shows the report when the handler's stopped() throws", async () => {
    const tips: TipsHandler = {
      ask: async () => {},
      stopped: () => {
        throw new Error("boom");
      },
    };
    const h = await open({ ...practiceScript(), tips });
    await h.coach.stop();
    expect(h.ui.reports).toHaveLength(1);
    expect(h.ui.mode).toBe("report");
  });

  it("shows the report when the handler's stopped() rejects", async () => {
    const tips: TipsHandler = { ask: async () => {}, stopped: async () => Promise.reject(new Error("host gone")) };
    const h = await open({ ...practiceScript(), tips });
    await h.coach.stop();
    expect(h.ui.reports).toHaveLength(1);
    expect(h.ui.mode).toBe("report");
  });
});

describe("visibility", () => {
  it("passes visibility changes to the poller", async () => {
    const h = await open(practiceScript());
    let notified = 0;
    h.poller().onVisibilityChange = () => void notified++;
    h.coach.onVisibilityChange();
    expect(notified).toBe(1);
  });
});

describe("the host closes or cancels the page", () => {
  const stops = (h: Harness) => h.bridge.calls.filter((c) => (c.params as { name?: string }).name === "stop_monitoring");

  it("teardown during listening stops the server session, so the microphone closes (UIP-5)", async () => {
    const h = await open(practiceScript());
    expect(h.ui.mode).toBe("listening");
    await h.bridge.teardown();
    expect(stops(h)).toHaveLength(1);
    expect(stops(h)[0]!.params).toMatchObject({ arguments: { session_id: "s1" } });
    expect(h.poller().running).toBe(false);
  });

  it("teardown also releases the browser microphone", async () => {
    const capture = new FakeCapture();
    const h = await open({ ...practiceScript(), capture });
    const before = capture.stops;
    await h.bridge.teardown();
    expect(capture.stops).toBeGreaterThan(before);
  });

  it("teardown with no session calls nothing", async () => {
    const h = await open({ toolInput: { arguments: {} }, toolResult: { content: [] } });
    await h.bridge.teardown();
    expect(stops(h)).toEqual([]);
  });

  it("a cancel before any session opened leaves the loading state with a notice and calls nothing", async () => {
    const h = await open({ toolInput: { arguments: { part: "Alto" } } });
    h.bridge.cancelTool("user action");
    expect(h.ui.mode).toBe("empty");
    expect(h.ui.notice).toBe(NOTICES.canceled);
    expect(h.bridge.calls).toEqual([]);
  });

  it("a cancel after a session is listening changes nothing", async () => {
    const h = await open(practiceScript());
    const before = h.ui.modes.length;
    h.bridge.cancelTool();
    expect(h.ui.modes.length).toBe(before);
    expect(h.ui.mode).toBe("listening");
  });
});

describe("browser microphone backlog (APP-11)", () => {
  const pushes = (h: Harness) => h.bridge.calls.filter((call) => (call.params as { name?: string }).name === "push_audio_chunk");

  async function slowServer() {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const capture = new FakeCapture();
    const h = await open({
      ...practiceScript({
        list_sessions: json({ sessions: [{ session_id: "s1", state: "loaded" }] }),
        // The first round trip takes as long as the test wants; later ones answer at once.
        push_audio_chunk: async () => {
          await gate;
          return position(2, 1, "flat", -18);
        },
      }),
      capture,
    });
    h.ui.source = "browser";
    await h.coach.startListening();
    return { h, capture, release };
  }

  it("sends what arrived during a slow round trip in a few merged pushes", async () => {
    const { h, capture, release } = await slowServer();
    capture.emit();
    await vi.waitFor(() => expect(pushes(h)).toHaveLength(1));
    for (let i = 0; i < 49; i++) capture.emit();
    release();
    await h.coach.idle();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(pushes(h).length).toBeLessThanOrEqual(3);
    expect(h.ui.readings.at(-1)).toMatchObject({ statusCode: "flat" });
  });

  it("drops the oldest audio past a few seconds of backlog and says so", async () => {
    const { h, capture, release } = await slowServer();
    capture.emit();
    await vi.waitFor(() => expect(pushes(h)).toHaveLength(1));
    const second = { pcmB64: btoa("\0".repeat(32_000)), sampleRate: 16_000 };
    for (let i = 0; i < 10; i++) capture.emit(second);
    expect(h.ui.notice).toBe(NOTICES.audioSkipped);
    release();
    await h.coach.idle();
    await vi.waitFor(() => expect(pushes(h).length).toBeGreaterThan(1));
    expect(pushes(h).length).toBeLessThanOrEqual(5);
  });

    it("Stop does not send the backlog", async () => {
    const { h, capture, release } = await slowServer();
    capture.emit();
    await vi.waitFor(() => expect(pushes(h)).toHaveLength(1));
    for (let i = 0; i < 49; i++) capture.emit();
    const stopped = h.coach.stop();
    release();
    await stopped;
    expect(pushes(h)).toHaveLength(1);
    expect(h.ui.mode).toBe("report");
  });
});

