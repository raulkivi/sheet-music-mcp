import { describe, expect, it, vi } from "vitest";
import { COACH_STOP_RETRY, StopRetries, type StopAttempt } from "./coachStopRetry.ts";
import { manualTimers } from "./testing.ts";

function retries(attempt: StopAttempt, done = vi.fn(), exhausted = vi.fn()) {
  const manual = manualTimers();
  const retrying = new StopRetries({ timers: manual.timers, onSettled: done, onExhausted: exhausted });
  return { retrying, done, exhausted, ...manual, attempt };
}

describe("StopRetries", () => {
  it("names bounded constants: at most five retries within a minute", () => {
    expect(COACH_STOP_RETRY.delaysMs.length).toBeLessThanOrEqual(5);
    expect(COACH_STOP_RETRY.delaysMs.reduce((sum, ms) => sum + ms, 0)).toBeLessThanOrEqual(60_000);
  });

  it("retries a failed stop after each delay and settles once it is confirmed", async () => {
    const outcomes = ["failed", "failed", "confirmed"] as const;
    let calls = 0;
    const attempt = vi.fn<StopAttempt>(async () => outcomes[calls++]!);
    const { retrying, done, exhausted, advance } = retries(attempt);
    retrying.schedule("s1", attempt);
    expect(attempt).not.toHaveBeenCalled();
    await advance(COACH_STOP_RETRY.delaysMs[0]! - 1);
    expect(attempt).not.toHaveBeenCalled();
    await advance(1);
    expect(attempt).toHaveBeenCalledTimes(1);
    expect(done).not.toHaveBeenCalled();
    await advance(COACH_STOP_RETRY.delaysMs[1]!);
    await advance(COACH_STOP_RETRY.delaysMs[2]!);
    expect(attempt).toHaveBeenCalledTimes(3);
    expect(done).toHaveBeenCalledExactlyOnceWith("s1");
    expect(exhausted).not.toHaveBeenCalled();
  });

  it("treats a session that is gone as done, without further attempts", async () => {
    const attempt = vi.fn<StopAttempt>(async () => "gone");
    const { retrying, done, exhausted, advance, pending } = retries(attempt);
    retrying.schedule("s1", attempt);
    await advance(60_000);
    expect(attempt).toHaveBeenCalledTimes(1);
    expect(done).toHaveBeenCalledExactlyOnceWith("s1");
    expect(exhausted).not.toHaveBeenCalled();
    expect(pending()).toBe(0);
  });

  it("gives up after the last delay, settles the session and reports it once", async () => {
    const attempt = vi.fn<StopAttempt>(async () => "failed");
    const { retrying, done, exhausted, advance, pending } = retries(attempt);
    retrying.schedule("s1", attempt);
    await advance(120_000);
    expect(attempt).toHaveBeenCalledTimes(COACH_STOP_RETRY.delaysMs.length);
    expect(done).toHaveBeenCalledExactlyOnceWith("s1");
    expect(exhausted).toHaveBeenCalledTimes(1);
    expect(pending()).toBe(0);
  });

  it("treats an attempt that throws as failed", async () => {
    const attempt = vi.fn<StopAttempt>(async () => {
      throw new Error("boom");
    });
    const { retrying, done, exhausted, advance } = retries(attempt);
    retrying.schedule("s1", attempt);
    await advance(120_000);
    expect(done).toHaveBeenCalledTimes(1);
    expect(exhausted).toHaveBeenCalledTimes(1);
  });

  it("cancel clears every timer, ignores an attempt in flight and accepts nothing more", async () => {
    let finish: ((outcome: "failed") => void) | undefined;
    const slow = vi.fn<StopAttempt>(() => new Promise((resolve) => (finish = resolve)));
    const other = vi.fn<StopAttempt>(async () => "failed");
    const { retrying, done, exhausted, advance, pending } = retries(slow);
    retrying.schedule("s1", slow);
    retrying.schedule("s2", other);
    await advance(COACH_STOP_RETRY.delaysMs[0]!);
    expect(slow).toHaveBeenCalledTimes(1);
    retrying.cancel();
    finish!("failed");
    await advance(120_000);
    expect(pending()).toBe(0);
    expect(slow).toHaveBeenCalledTimes(1);
    expect(done).not.toHaveBeenCalled();
    expect(exhausted).not.toHaveBeenCalled();
    retrying.schedule("s3", other);
    expect(pending()).toBe(0);
  });

  it("does not schedule the same session twice", async () => {
    const attempt = vi.fn<StopAttempt>(async () => "confirmed");
    const { retrying, advance } = retries(attempt);
    retrying.schedule("s1", attempt);
    retrying.schedule("s1", attempt);
    await advance(60_000);
    expect(attempt).toHaveBeenCalledTimes(1);
  });
});

describe("the default timers", () => {
  it("do not keep the process alive", () => {
    const retrying = new StopRetries({ onSettled: () => {}, onExhausted: () => {} });
    const unref = vi.spyOn(globalThis, "setTimeout");
    retrying.schedule("s1", async () => "failed");
    const timer = unref.mock.results.at(-1)!.value as NodeJS.Timeout;
    expect(timer.hasRef()).toBe(false);
    retrying.cancel();
    unref.mockRestore();
  });
});
