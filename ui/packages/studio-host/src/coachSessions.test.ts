import { describe, expect, it } from "vitest";
import { checkCoachCall, checkPush, COACH_LIMITS, CoachScope, CoachSessionCap, MAX_LIVE_COACH_SESSIONS, pushSeconds } from "./coachSessions.ts";

/** Base64 of `bytes` bytes of 16-bit PCM silence. */
function pcm(bytes: number): string {
  return Buffer.alloc(bytes).toString("base64");
}

const RATE = 16_000;
const TENTH = pcm(3_200); // 100 ms at 16 kHz

describe("checkCoachCall (every call to pitch-mcp)", () => {
  it("refuses start_monitoring unless the source is the pushed browser audio: the server microphone stays off", () => {
    expect(checkCoachCall("start_monitoring", { session_id: "s1", source: "pushed" })).toBeUndefined();
    for (const args of [{ session_id: "s1" }, { session_id: "s1", source: "server_mic" }, { session_id: "s1", source: "PUSHED" }]) {
      expect(checkCoachCall("start_monitoring", args), JSON.stringify(args)).toMatchObject({ code: "FEATURE_UNAVAILABLE" });
    }
  });

  it("checks a push's shape before it is forwarded", () => {
    expect(checkCoachCall("push_audio_chunk", { session_id: "s1", pcm_b64: TENTH, sample_rate: RATE })).toBeUndefined();
    expect(checkCoachCall("push_audio_chunk", { session_id: "s1", pcm_b64: "AAA", sample_rate: RATE })).toMatchObject({ code: "INVALID_INPUT" });
  });

  it("passes other tools", () => {
    expect(checkCoachCall("stop_monitoring", { session_id: "s1" })).toBeUndefined();
    expect(checkCoachCall("load_score", { part: "P1" })).toBeUndefined();
  });
});

describe("checkPush", () => {
  it("takes 16-bit mono PCM at 8 to 48 kHz, at most 1.25 s per push", () => {
    expect(checkPush({ pcm_b64: TENTH, sample_rate: RATE })).toBeUndefined();
    expect(checkPush({ pcm_b64: pcm(2), sample_rate: 8_000 })).toBeUndefined();
    expect(checkPush({ pcm_b64: pcm(Math.floor(RATE * 1.25) * 2), sample_rate: RATE })).toBeUndefined();
    expect(pushSeconds({ pcm_b64: TENTH, sample_rate: RATE })).toBeCloseTo(0.1, 6);
  });

  it("refuses a push that is not that shape", () => {
    const refusals: Array<Record<string, unknown>> = [
      { pcm_b64: pcm(Math.floor(RATE * 1.25) * 2 + 2), sample_rate: RATE },
      { pcm_b64: "", sample_rate: RATE },
      { pcm_b64: pcm(3), sample_rate: RATE },
      { pcm_b64: "AAAA====", sample_rate: RATE },
      { pcm_b64: "AA-_", sample_rate: RATE },
      { pcm_b64: "AAA", sample_rate: RATE },
      { pcm_b64: " AAAA", sample_rate: RATE },
      { pcm_b64: 12, sample_rate: RATE },
      { pcm_b64: TENTH, sample_rate: 7_999 },
      { pcm_b64: TENTH, sample_rate: 48_001 },
      { pcm_b64: TENTH, sample_rate: 16_000.5 },
      { pcm_b64: TENTH, sample_rate: "16000" },
    ];
    for (const args of refusals) expect(checkPush(args), JSON.stringify(args).slice(0, 80)).toMatchObject({ code: "INVALID_INPUT" });
  });
});

describe("CoachScope (one live socket)", () => {
  function scope(now = { t: 0 }) {
    return { scope: new CoachScope({ now: () => now.t }), now };
  }
  const push = (session = "s1") => ({ session_id: session, pcm_b64: TENTH, sample_rate: RATE });

  it("admits session tools only for the session this socket opened", () => {
    const { scope: live } = scope();
    expect(live.admit("start_monitoring", { session_id: "s1", source: "pushed" })).toMatchObject({ ok: false, error: { code: "SESSION_NOT_FOUND" } });
    expect(live.opened("s1")).toBe(true);
    for (const tool of ["start_monitoring", "push_audio_chunk", "stop_monitoring", "get_score_for_session"]) {
      const args = tool === "push_audio_chunk" ? push() : { session_id: "s1" };
      const admitted = live.admit(tool, args);
      expect(admitted.ok, tool).toBe(true);
      if (admitted.ok) admitted.release();
      const other = tool === "push_audio_chunk" ? push("s2") : { session_id: "s2" };
      expect(live.admit(tool, other), tool).toMatchObject({ ok: false, error: { code: "SESSION_NOT_FOUND" } });
    }
  });

  it("holds one session at a time: opening a new one hands back the old one to stop", () => {
    const { scope: live } = scope();
    const first = live.admit("load_score", {});
    expect(first).toMatchObject({ ok: true, owed: [] });
    expect(live.admit("load_score", {})).toMatchObject({ ok: false, error: { code: "SERVER_UNAVAILABLE" } });
    if (first.ok) first.release();
    live.opened("s1");
    const second = live.admit("load_score", {});
    expect(second).toMatchObject({ ok: true, owed: ["s1"] });
    if (second.ok) second.release();
    expect(live.admit("stop_monitoring", { session_id: "s1" })).toMatchObject({ ok: false, error: { code: "SESSION_NOT_FOUND" } });
  });

  it("keeps a replaced session it still owes a stop until the server confirms the stop", () => {
    const { scope: live } = scope();
    live.opened("s1");
    const second = live.admit("load_score", {});
    expect(second).toMatchObject({ ok: true, owed: ["s1"] });
    expect(live.owes()).toBe(true);
    if (second.ok) second.release();
    // The stop never arrived: the next opening is handed s1 again, and so is the close.
    const third = live.admit("load_score", {});
    expect(third).toMatchObject({ ok: true, owed: ["s1"] });
    if (third.ok) third.release();
    live.opened("s2");
    expect(live.close()).toEqual(["s1", "s2"]);
  });

  it("forgets an owed session once its stop is confirmed", () => {
    const { scope: live } = scope();
    live.opened("s1");
    const second = live.admit("load_score", {});
    if (second.ok) second.release();
    live.stopped("s1");
    expect(live.owes()).toBe(false);
    expect(live.close()).toEqual([]);
  });

  it("forgets a session once it is stopped", () => {
    const { scope: live } = scope();
    live.opened("s1");
    live.stopped("s1");
    expect(live.admit("push_audio_chunk", push())).toMatchObject({ ok: false, error: { code: "SESSION_NOT_FOUND" } });
  });

  it("lets one push run at a time", () => {
    const { scope: live } = scope();
    live.opened("s1");
    const running = live.admit("push_audio_chunk", push());
    expect(running.ok).toBe(true);
    expect(live.admit("push_audio_chunk", push())).toMatchObject({ ok: false, error: { code: "SERVER_UNAVAILABLE" } });
    if (running.ok) running.release();
    expect(live.admit("push_audio_chunk", push()).ok).toBe(true);
  });

  it(`bounds the push rate to ${COACH_LIMITS.maxPushesPerSecond} per second`, () => {
    const { scope: live, now } = scope();
    live.opened("s1");
    for (let index = 0; index < COACH_LIMITS.maxPushesPerSecond; index += 1) {
      now.t = index * 10;
      const admitted = live.admit("push_audio_chunk", push());
      expect(admitted.ok, `push ${index}`).toBe(true);
      if (admitted.ok) admitted.release();
    }
    now.t = 900;
    expect(live.admit("push_audio_chunk", push())).toMatchObject({ ok: false, error: { code: "SERVER_UNAVAILABLE" } });
    now.t = 1_001;
    expect(live.admit("push_audio_chunk", push()).ok).toBe(true);
  });

  it("bounds the audio pushed into one session, and starts again with the next session", () => {
    const { scope: live, now } = scope();
    const second = pcm(RATE * 2);
    live.opened("s1");
    const pushes = Math.floor(COACH_LIMITS.maxTakeSeconds);
    for (let index = 0; index < pushes; index += 1) {
      now.t += 1_000;
      const admitted = live.admit("push_audio_chunk", { session_id: "s1", pcm_b64: second, sample_rate: RATE });
      expect(admitted.ok, `second ${index}`).toBe(true);
      if (admitted.ok) admitted.release();
    }
    now.t += 1_000;
    expect(live.admit("push_audio_chunk", { session_id: "s1", pcm_b64: second, sample_rate: RATE })).toMatchObject({
      ok: false,
      error: { code: "INVALID_INPUT" },
    });
    const opening = live.admit("load_score", {});
    if (opening.ok) opening.release();
    live.opened("s2");
    expect(live.admit("push_audio_chunk", { session_id: "s2", pcm_b64: second, sample_rate: RATE }).ok).toBe(true);
  });

  it("keeps only its own session in a session listing", () => {
    const { scope: live } = scope();
    live.opened("s1");
    const listing = { idle_timeout_minutes: 10, sessions: [{ session_id: "s0", state: "monitoring" }, { session_id: "s1", state: "loaded" }] };
    expect(live.ownListing(listing)).toEqual({ idle_timeout_minutes: 10, sessions: [{ session_id: "s1", state: "loaded" }] });
    expect(live.ownListing({ sessions: "x" })).toEqual({ sessions: [] });
  });

  it("hands back its session when it closes, and refuses a session opened after that", () => {
    const { scope: live } = scope();
    live.opened("s1");
    expect(live.close()).toEqual(["s1"]);
    expect(live.close()).toEqual([]);
    expect(live.opened("s2")).toBe(false);
    expect(live.admit("load_score", {})).toMatchObject({ ok: false, error: { code: "CANCELED" } });
  });

  it("keeps owing the sessions it handed back at the close until each stop is confirmed", () => {
    const cap = new CoachSessionCap(1);
    const live = new CoachScope({ cap });
    const opening = live.admit("load_score", {});
    live.opened("s1");
    if (opening.ok) opening.release();
    expect(live.close()).toEqual(["s1"]);
    expect(live.owes()).toBe(true);
    expect(cap.inUse).toBe(1);
    expect(new CoachScope({ cap }).admit("load_score", {})).toMatchObject({ ok: false });
    live.stopped("s1");
    expect(live.owes()).toBe(false);
    expect(cap.inUse).toBe(0);
    expect(new CoachScope({ cap }).admit("load_score", {}).ok).toBe(true);
  });

  it("owes a session that opens after the close until its stop is confirmed", () => {
    const cap = new CoachSessionCap(1);
    const live = new CoachScope({ cap });
    const opening = live.admit("load_score", {});
    expect(live.close()).toEqual([]);
    expect(live.opened("late")).toBe(false);
    if (opening.ok) opening.release();
    expect(cap.inUse).toBe(1);
    live.stopped("late");
    expect(cap.inUse).toBe(0);
  });
});

describe("CoachSessionCap (live Coach sessions across sockets)", () => {
  it(`admits at most ${MAX_LIVE_COACH_SESSIONS} sockets with a Coach session, and frees a place when one stops or closes`, () => {
    const cap = new CoachSessionCap();
    const scopes = Array.from({ length: MAX_LIVE_COACH_SESSIONS + 1 }, () => new CoachScope({ cap }));
    scopes.slice(0, MAX_LIVE_COACH_SESSIONS).forEach((live, index) => {
      const opening = live.admit("load_score", {});
      expect(opening.ok, `socket ${index}`).toBe(true);
      // As in the host: the session is recorded before the opening call is released.
      live.opened(`s${index}`);
      if (opening.ok) opening.release();
    });
    expect(cap.inUse).toBe(MAX_LIVE_COACH_SESSIONS);
    const last = scopes[MAX_LIVE_COACH_SESSIONS]!;
    expect(last.admit("load_score", {})).toMatchObject({
      ok: false,
      error: { code: "SERVER_UNAVAILABLE", error: expect.stringMatching(/at most 4 Coach sessions/) },
    });
    // A socket that already holds a session may replace it without a second place.
    const replacing = scopes[0]!.admit("load_score", {});
    expect(replacing.ok).toBe(true);
    if (replacing.ok) replacing.release();
    expect(cap.inUse).toBe(MAX_LIVE_COACH_SESSIONS);
    // A confirmed stop that leaves a socket with nothing open frees its place.
    scopes[0]!.stopped("s0");
    expect(cap.inUse).toBe(MAX_LIVE_COACH_SESSIONS - 1);
    const admitted = last.admit("load_score", {});
    expect(admitted.ok).toBe(true);
    last.opened("s4");
    if (admitted.ok) admitted.release();
    expect(cap.inUse).toBe(MAX_LIVE_COACH_SESSIONS);
    // So does closing the socket, once the stop of its session is confirmed.
    expect(scopes[1]!.close()).toEqual(["s1"]);
    expect(cap.inUse).toBe(MAX_LIVE_COACH_SESSIONS);
    scopes[1]!.stopped("s1");
    expect(cap.inUse).toBe(MAX_LIVE_COACH_SESSIONS - 1);
  });

  it("frees the place of an opening that failed", () => {
    const cap = new CoachSessionCap(1);
    const first = new CoachScope({ cap });
    const opening = first.admit("load_score", {});
    if (opening.ok) opening.release();
    expect(cap.inUse).toBe(0);
    expect(new CoachScope({ cap }).admit("load_score", {}).ok).toBe(true);
  });
});
