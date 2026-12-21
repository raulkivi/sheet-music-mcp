// Retries of a Coach session's stop after its socket closed (host.ts). When the stop call fails
// (pitch-mcp busy or restarting), nothing else would try again before pitch-mcp's own idle reaper
// ends the session ten minutes later. The retries are bounded, run without any page, never keep
// the process alive, and stop at once when the host does.

/** How the host retries: one retry after each delay, then it gives up (about 31 s in all). */
export const COACH_STOP_RETRY = Object.freeze({
  delaysMs: Object.freeze([1_000, 2_000, 4_000, 8_000, 16_000]) as readonly number[],
});

/** "confirmed": pitch-mcp stopped it or does not know it; "gone": its server process ended. */
export type StopOutcome = "confirmed" | "gone" | "failed";
export type StopAttempt = () => Promise<StopOutcome>;

export interface StopTimers {
  set(run: () => void, ms: number): unknown;
  clear(handle: unknown): void;
}

/** Real timers that do not hold the process open. */
const REAL_TIMERS: StopTimers = {
  set: (run, ms) => {
    const timer = setTimeout(run, ms);
    timer.unref();
    return timer;
  },
  clear: (handle) => clearTimeout(handle as NodeJS.Timeout),
};

export interface StopRetriesOptions {
  timers?: StopTimers;
  delaysMs?: readonly number[];
  /** A session whose stop is confirmed, whose process is gone, or whose retries ran out. */
  onSettled: (sessionId: string) => void;
  /** Called once per session whose retries ran out, after onSettled. */
  onExhausted: () => void;
}

export class StopRetries {
  readonly #timers: StopTimers;
  readonly #delays: readonly number[];
  readonly #onSettled: StopRetriesOptions["onSettled"];
  readonly #onExhausted: StopRetriesOptions["onExhausted"];
  readonly #timersByHandle = new Map<string, unknown>();
  #canceled = false;

  constructor(options: StopRetriesOptions) {
    this.#timers = options.timers ?? REAL_TIMERS;
    this.#delays = options.delaysMs ?? COACH_STOP_RETRY.delaysMs;
    this.#onSettled = options.onSettled;
    this.#onExhausted = options.onExhausted;
  }

  /** Retries `attempt` for a session whose first stop failed. Nothing happens after cancel(). */
  schedule(sessionId: string, attempt: StopAttempt): void {
    if (this.#canceled || this.#timersByHandle.has(sessionId)) return;
    this.#wait(sessionId, attempt, 0);
  }

  /** Clears every timer and ignores attempts in flight: the host is stopping. */
  cancel(): void {
    this.#canceled = true;
    for (const handle of this.#timersByHandle.values()) this.#timers.clear(handle);
    this.#timersByHandle.clear();
  }

  #wait(sessionId: string, attempt: StopAttempt, index: number): void {
    const handle = this.#timers.set(() => void this.#run(sessionId, attempt, index), this.#delays[index]!);
    this.#timersByHandle.set(sessionId, handle);
  }

  async #run(sessionId: string, attempt: StopAttempt, index: number): Promise<void> {
    this.#timersByHandle.delete(sessionId);
    if (this.#canceled) return;
    let outcome: StopOutcome;
    try {
      outcome = await attempt();
    } catch {
      outcome = "failed";
    }
    if (this.#canceled) return;
    if (outcome !== "failed") return this.#onSettled(sessionId);
    if (index + 1 < this.#delays.length) return this.#wait(sessionId, attempt, index + 1);
    this.#onSettled(sessionId);
    this.#onExhausted();
  }
}
