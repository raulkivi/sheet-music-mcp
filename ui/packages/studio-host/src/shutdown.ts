// Stops the server children when the host process is asked to end, so no server is left running.

export type StopSignal = "SIGINT" | "SIGTERM";

/** The slice of `process` this module needs; tests pass an EventEmitter. */
export interface SignalSource {
  on(signal: StopSignal, listener: () => void): unknown;
  removeListener(signal: StopSignal, listener: () => void): unknown;
}

const EXIT_CODES: Readonly<Record<StopSignal, number>> = { SIGINT: 130, SIGTERM: 143 };

/**
 * On SIGINT or SIGTERM, runs `stop` once and then `exit` with the conventional status (1 when
 * stopping failed). Repeated signals while stopping are ignored: stop itself escalates to SIGKILL.
 * Returns a function that removes the handlers.
 */
export function stopOnSignals(source: SignalSource, stop: () => Promise<void>, exit: (code: number) => void): () => void {
  let stopping = false;
  const handlers = new Map<StopSignal, () => void>();
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    const handler = () => {
      if (stopping) return;
      stopping = true;
      stop().then(
        () => exit(EXIT_CODES[signal]),
        () => exit(1),
      );
    };
    handlers.set(signal, handler);
    source.on(signal, handler);
  }
  return () => {
    for (const [signal, handler] of handlers) source.removeListener(signal, handler);
  };
}
