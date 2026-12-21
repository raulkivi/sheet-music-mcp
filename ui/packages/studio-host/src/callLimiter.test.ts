import { describe, expect, it } from "vitest";
import { CallLimiter, CallRefused } from "./callLimiter.ts";

function deferred(): { promise: Promise<string>; resolve: (value: string) => void } {
  let resolve!: (value: string) => void;
  const promise = new Promise<string>((done) => (resolve = done));
  return { promise, resolve };
}

describe("CallLimiter", () => {
  it("runs at most maxConcurrent tasks at once and starts a queued one when a slot frees", async () => {
    const limiter = new CallLimiter({ maxConcurrent: 2, maxQueued: 10, timeoutMs: 10_000 });
    const gates = [deferred(), deferred(), deferred()];
    const started: number[] = [];
    const runs = gates.map((gate, index) =>
      limiter.run(async () => {
        started.push(index);
        return gate.promise;
      }),
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(started).toEqual([0, 1]);
    gates[0]!.resolve("a");
    await expect(runs[0]).resolves.toBe("a");
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(started).toEqual([0, 1, 2]);
    gates[1]!.resolve("b");
    gates[2]!.resolve("c");
    await expect(Promise.all(runs)).resolves.toEqual(["a", "b", "c"]);
  });

  it("refuses a task when the queue is full", async () => {
    const limiter = new CallLimiter({ maxConcurrent: 1, maxQueued: 1, timeoutMs: 10_000 });
    const gate = deferred();
    const running = limiter.run(() => gate.promise);
    const queued = limiter.run(async () => "queued");
    const refused = await limiter.run(async () => "never").catch((error: unknown) => error);
    expect(refused).toBeInstanceOf(CallRefused);
    expect((refused as CallRefused).reason).toBe("busy");
    gate.resolve("done");
    await expect(running).resolves.toBe("done");
    await expect(queued).resolves.toBe("queued");
  });

  it("gives every task a timeout and aborts its signal when it runs out", async () => {
    const limiter = new CallLimiter({ maxConcurrent: 1, maxQueued: 1, timeoutMs: 30 });
    let seen: AbortSignal | undefined;
    const error = await limiter
      .run((signal) => {
        seen = signal;
        return new Promise<string>(() => {});
      })
      .catch((e: unknown) => e);
    expect(error).toBeInstanceOf(CallRefused);
    expect((error as CallRefused).reason).toBe("timeout");
    expect(seen?.aborted).toBe(true);
    // The slot is free again.
    await expect(limiter.run(async () => "next")).resolves.toBe("next");
  });

  it("drops a queued task whose caller aborts, and aborts a running one", async () => {
    const limiter = new CallLimiter({ maxConcurrent: 1, maxQueued: 5, timeoutMs: 10_000 });
    const gate = deferred();
    const running = limiter.run(() => gate.promise);
    const controller = new AbortController();
    let ran = false;
    const queued = limiter.run(async () => {
      ran = true;
      return "x";
    }, controller.signal);
    controller.abort();
    expect(await queued.catch((e: unknown) => (e as CallRefused).reason)).toBe("aborted");
    gate.resolve("ok");
    await running;
    expect(ran).toBe(false);

    const inner = new AbortController();
    let innerSignal: AbortSignal | undefined;
    const pending = limiter.run((signal) => {
      innerSignal = signal;
      return new Promise<string>(() => {});
    }, inner.signal);
    inner.abort();
    expect(await pending.catch((e: unknown) => (e as CallRefused).reason)).toBe("aborted");
    expect(innerSignal?.aborted).toBe(true);
  });
});
