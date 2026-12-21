// The Coach's rules in the host (phase 4). pitch-mcp keeps live sessions, and the page pushes the
// browser microphone's audio into one of them about ten times a second.
//
// - The server microphone stays off: start_monitoring is forwarded only with `source: "pushed"`,
//   and start_practice (which opens the server microphone) is not on the allow-list at all.
// - A push is checked before it is forwarded: 16-bit mono PCM as canonical base64, 8 to 48 kHz,
//   at most 1.25 s (the same bounds pitch-mcp applies; the 64 KiB argument bound of callPlan.ts
//   applies first, which at 16 kHz allows a full second).
// - Each live socket holds at most one session (CoachScope). Only that socket may use it; one push
//   runs at a time, at most 25 a second, and at most 30 minutes of audio go into one session.
//   Opening a new session stops the previous one, and the session is stopped when the socket
//   closes, so a closed tab leaves nothing running in pitch-mcp. A stop that fails is retried by
//   the host (coachStopRetry.ts), whichever page is still connected.
// - A session is forgotten only once pitch-mcp confirmed its stop. A replaced session whose stop
//   has not been confirmed is no longer usable but stays owed: the next opening retries its stop
//   and opens nothing while it is still owed, and closing the socket hands back every owed session;
//   after the close they stay owed (and hold their place) until the host confirms each stop or
//   gives up on it.
// - Across all live sockets, at most MAX_LIVE_COACH_SESSIONS sockets hold a Coach session at once
//   (CoachSessionCap). A socket holds its place from the moment it asks to open a session until it
//   has nothing open, opening or owed.
// - Pushed audio passes through memory only; the host never writes it anywhere.

import { studioError, type StudioError } from "@sheet-music-mcp/ui-kit/studio/StudioHost";

export const COACH_LIMITS = Object.freeze({
  minSampleRate: 8_000,
  maxSampleRate: 48_000,
  maxChunkSeconds: 1.25,
  maxPushesPerSecond: 25,
  /** The most audio one session takes: a long take, far beyond a rehearsal piece. */
  maxTakeSeconds: 30 * 60,
});

/** pitch-mcp's tools that act on an open session and must name this socket's session. */
const SESSION_TOOLS: ReadonlySet<string> = new Set(["start_monitoring", "push_audio_chunk", "stop_monitoring", "get_score_for_session"]);
/** The tool that opens a session. */
export const OPENING_TOOL = "load_score";
/** The listing of open sessions, which the host narrows to this socket's session. */
export const LISTING_TOOL = "list_sessions";

/** True for the pitch-mcp tools that need a live socket's CoachScope. */
export function needsScope(tool: string): boolean {
  return SESSION_TOOLS.has(tool) || tool === OPENING_TOOL || tool === LISTING_TOOL;
}

const BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;
const NO_SERVER_MICROPHONE = "The local Studio listens through this browser's microphone only.";
const NO_SERVER_MICROPHONE_HINT = "Allow the microphone in the browser and start again.";

function invalid(message: string): StudioError {
  return studioError("INVALID_INPUT", message);
}

function decodedBytes(base64: string): number {
  const padding = base64.endsWith("==") ? 2 : base64.endsWith("=") ? 1 : 0;
  return (base64.length / 4) * 3 - padding;
}

/** Why a push is not 16-bit mono PCM within the bounds, or undefined when it is. */
export function checkPush(args: Record<string, unknown>): StudioError | undefined {
  const rate = args.sample_rate;
  if (typeof rate !== "number" || !Number.isInteger(rate) || rate < COACH_LIMITS.minSampleRate || rate > COACH_LIMITS.maxSampleRate) {
    return invalid(`The sample rate must be a whole number from ${COACH_LIMITS.minSampleRate} to ${COACH_LIMITS.maxSampleRate} Hz.`);
  }
  const pcm = args.pcm_b64;
  if (typeof pcm !== "string" || pcm.length === 0 || !BASE64.test(pcm)) return invalid("The audio must be base64 PCM.");
  const bytes = decodedBytes(pcm);
  if (bytes % 2 !== 0) return invalid("The audio must be 16-bit PCM.");
  if (bytes > Math.floor(rate * COACH_LIMITS.maxChunkSeconds) * 2) {
    return invalid(`One push carries at most ${COACH_LIMITS.maxChunkSeconds} s of audio.`);
  }
  return undefined;
}

/** The seconds of audio in a push that passed checkPush. */
export function pushSeconds(args: Record<string, unknown>): number {
  return decodedBytes(args.pcm_b64 as string) / 2 / (args.sample_rate as number);
}

/** Rules for every pitch-mcp call, with or without a live socket. */
export function checkCoachCall(tool: string, args: Record<string, unknown>): StudioError | undefined {
  if (tool === "start_monitoring" && args.source !== "pushed") {
    return studioError("FEATURE_UNAVAILABLE", NO_SERVER_MICROPHONE, NO_SERVER_MICROPHONE_HINT);
  }
  if (tool === "push_audio_chunk") return checkPush(args);
  return undefined;
}

/**
 * An admitted call. For load_score, `owed` lists the sessions the host must stop (and see the stop
 * confirmed) before it opens a new one.
 */
/**
 * The most live sockets that may hold a Coach session at once, host-wide. The per-socket limits
 * above bound each session; this bounds how many pitch-mcp keeps for this host. One singer needs
 * one; a few allow for a second tab or a reload while the old socket is still closing.
 */
export const MAX_LIVE_COACH_SESSIONS = 4;

/** Host-wide places for live Coach sessions, shared by every socket's CoachScope. */
export class CoachSessionCap {
  readonly #max: number;
  #inUse = 0;

  constructor(max: number = MAX_LIVE_COACH_SESSIONS) {
    this.#max = max;
  }

  get inUse(): number {
    return this.#inUse;
  }

  /** Takes a place; false when every place is taken. */
  take(): boolean {
    if (this.#inUse >= this.#max) return false;
    this.#inUse += 1;
    return true;
  }

  give(): void {
    if (this.#inUse > 0) this.#inUse -= 1;
  }
}

export type Admission = { ok: true; release: () => void; owed?: readonly string[] } | { ok: false; error: StudioError };

export interface CoachScopeOptions {
  /** Milliseconds, for the push rate. */
  now?: () => number;
  /** The host-wide places for live sessions; a scope of its own (one place) when omitted. */
  cap?: CoachSessionCap;
}

const NOT_OPEN = "This Coach session is not open in this page.";
const BUSY = "The Coach is still busy with the last request. Try again in a moment.";
const TOO_FAST = "Audio is arriving faster than the Coach takes it; some was skipped.";
const RELEASED = () => {};
const TOO_MANY = `The Studio host runs at most ${MAX_LIVE_COACH_SESSIONS} Coach sessions at once.`;
const TOO_MANY_HINT = "Stop the Coach in another Studio tab, or close that tab, and try again.";

/** One live socket's Coach session and its push accounting. */
export class CoachScope {
  readonly #now: () => number;
  readonly #cap: CoachSessionCap;
  #holdsPlace = false;
  #session: string | undefined;
  /** Sessions this socket no longer uses whose stop pitch-mcp has not confirmed yet. */
  readonly #owed = new Set<string>();
  #opening = false;
  #pushing = false;
  #pushTimes: number[] = [];
  #pushedSeconds = 0;
  #closed = false;

  constructor(options: CoachScopeOptions = {}) {
    this.#now = options.now ?? (() => performance.now());
    this.#cap = options.cap ?? new CoachSessionCap(1);
  }

  /** Whether `tool` with `args` may run now. Release the admission when the call settles. */
  admit(tool: string, args: Record<string, unknown>): Admission {
    if (this.#closed) return { ok: false, error: studioError("CANCELED", "The page has closed.") };
    if (tool === OPENING_TOOL) {
      if (this.#opening) return { ok: false, error: studioError("SERVER_UNAVAILABLE", BUSY) };
      if (!this.#holdsPlace) {
        if (!this.#cap.take()) return { ok: false, error: studioError("SERVER_UNAVAILABLE", TOO_MANY, TOO_MANY_HINT) };
        this.#holdsPlace = true;
      }
      this.#opening = true;
      if (this.#session !== undefined) this.#owed.add(this.#session);
      this.#forget();
      return {
        ok: true,
        release: () => {
          this.#opening = false;
          this.#settle();
        },
        owed: [...this.#owed],
      };
    }
    if (!SESSION_TOOLS.has(tool)) return { ok: true, release: RELEASED };
    if (this.#session === undefined || args.session_id !== this.#session) {
      return { ok: false, error: studioError("SESSION_NOT_FOUND", NOT_OPEN) };
    }
    if (tool !== "push_audio_chunk") return { ok: true, release: RELEASED };

    if (this.#pushing) return { ok: false, error: studioError("SERVER_UNAVAILABLE", BUSY) };
    const now = this.#now();
    this.#pushTimes = this.#pushTimes.filter((time) => now - time < 1_000);
    if (this.#pushTimes.length >= COACH_LIMITS.maxPushesPerSecond) return { ok: false, error: studioError("SERVER_UNAVAILABLE", TOO_FAST) };
    const seconds = pushSeconds(args);
    if (this.#pushedSeconds + seconds > COACH_LIMITS.maxTakeSeconds) {
      return {
        ok: false,
        error: invalid(`One take holds at most ${COACH_LIMITS.maxTakeSeconds / 60} minutes of audio. Stop and start a new take.`),
      };
    }
    this.#pushTimes.push(now);
    this.#pushedSeconds += seconds;
    this.#pushing = true;
    return {
      ok: true,
      release: () => {
        this.#pushing = false;
      },
    };
  }

  /**
   * Records the session a load_score opened. False when the socket has closed: the scope owes
   * that session a stop, which the host must make (and confirm with stopped()).
   */
  opened(sessionId: string): boolean {
    if (this.#closed) {
      this.#owed.add(sessionId);
      return false;
    }
    this.#forget();
    this.#session = sessionId;
    return true;
  }

  /** Forgets a session whose stop pitch-mcp confirmed. */
  stopped(sessionId: string): void {
    this.#owed.delete(sessionId);
    if (this.#session === sessionId) this.#forget();
    this.#settle();
  }

  /** True while a session this socket replaced still waits for a confirmed stop. */
  owes(): boolean {
    return this.#owed.size > 0;
  }

  /** A list_sessions result with this socket's session only. */
  ownListing(data: Record<string, unknown>): Record<string, unknown> {
    const sessions = Array.isArray(data.sessions) ? data.sessions : [];
    const own = sessions.filter(
      (row: unknown) => this.#session !== undefined && typeof row === "object" && row !== null && (row as { session_id?: unknown }).session_id === this.#session,
    );
    return { ...data, sessions: own };
  }

  /**
   * Ends the scope; returns every session not yet confirmed stopped, which the host must stop.
   * They stay owed, and the scope keeps its host-wide place, until stopped() confirms each one
   * (or the host gives up on it, which it reports the same way).
   */
  close(): string[] {
    if (this.#closed) return [];
    this.#closed = true;
    const sessions = [...this.#owed, ...(this.#session === undefined ? [] : [this.#session])];
    for (const session of sessions) this.#owed.add(session);
    this.#forget();
    this.#settle();
    return sessions;
  }

  /** Gives back the host-wide place once nothing is open, opening or owed. */
  #settle(): void {
    if (!this.#holdsPlace) return;
    if (this.#session !== undefined || this.#opening || this.#owed.size > 0) return;
    this.#holdsPlace = false;
    this.#cap.give();
  }

  #forget(): void {
    this.#session = undefined;
    this.#pushTimes = [];
    this.#pushedSeconds = 0;
  }
}
