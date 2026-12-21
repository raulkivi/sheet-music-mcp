// Bounds the host's tool calls: at most `maxConcurrent` run at once, at most `maxQueued` wait,
// and each one that runs has `timeoutMs` before it is aborted. A page cannot pile up work in the
// servers or hold a call open forever.

export type RefusalReason = "busy" | "timeout" | "aborted";

export class CallRefused extends Error {
  readonly reason: RefusalReason;

  constructor(reason: RefusalReason, message: string) {
    super(message);
    this.name = "CallRefused";
    this.reason = reason;
  }
}

export interface CallLimits {
  maxConcurrent: number;
  maxQueued: number;
  timeoutMs: number;
}

/** Defaults for the Studio host: six servers, a few calls each, two minutes per call. */
export const DEFAULT_CALL_LIMITS: CallLimits = { maxConcurrent: 12, maxQueued: 48, timeoutMs: 120_000 };

export class CallLimiter {
  readonly #limits: CallLimits;
  readonly #waiting: Array<() => void> = [];
  #running = 0;

  constructor(limits: CallLimits = DEFAULT_CALL_LIMITS) {
    this.#limits = limits;
  }

  get timeoutMs(): number {
    return this.#limits.timeoutMs;
  }

  /** Runs `task` with a signal that aborts on timeout or when `signal` aborts. */
  async run<T>(task: (signal: AbortSignal) => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (signal?.aborted === true) throw new CallRefused("aborted", "The request was canceled.");
    // A queued task inherits the slot of the task that finishes, so none is taken in between.
    if (this.#running >= this.#limits.maxConcurrent) await this.#queue(signal);
    else this.#running += 1;
    const controller = new AbortController();
    let settle!: (error: CallRefused) => void;
    const refused = new Promise<never>((_resolve, reject) => (settle = reject));
    refused.catch(() => {});
    const timer = setTimeout(() => {
      settle(new CallRefused("timeout", `The tool did not answer within ${Math.ceil(this.#limits.timeoutMs / 1000)} s.`));
      controller.abort();
    }, this.#limits.timeoutMs);
    const onAbort = () => {
      settle(new CallRefused("aborted", "The request was canceled."));
      controller.abort();
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    try {
      return await Promise.race([task(controller.signal), refused]);
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      const next = this.#waiting.shift();
      if (next !== undefined) next();
      else this.#running -= 1;
    }
  }

  #queue(signal: AbortSignal | undefined): Promise<void> {
    if (this.#waiting.length >= this.#limits.maxQueued) {
      return Promise.reject(new CallRefused("busy", "The Studio host is busy. Try again in a moment."));
    }
    return new Promise((resolve, reject) => {
      const start = () => {
        signal?.removeEventListener("abort", onAbort);
        resolve();
      };
      const onAbort = () => {
        const index = this.#waiting.indexOf(start);
        if (index >= 0) this.#waiting.splice(index, 1);
        reject(new CallRefused("aborted", "The request was canceled."));
      };
      signal?.addEventListener("abort", onAbort, { once: true });
      this.#waiting.push(start);
    });
  }
}
