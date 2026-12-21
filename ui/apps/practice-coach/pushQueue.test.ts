import { describe, expect, it } from "vitest";
import { PushQueue } from "./pushQueue.ts";

const chunk = (bytes: number[], sampleRate = 16_000) => ({ pcmB64: btoa(String.fromCharCode(...bytes)), sampleRate });
const decoded = (b64: string) => [...atob(b64)].map((c) => c.charCodeAt(0));

describe("PushQueue (APP-11)", () => {
  it("merges waiting chunks of one rate into one push, in order", () => {
    const queue = new PushQueue({ maxPushBytes: 100, maxWaitingBytes: 1000 });
    queue.add("a", chunk([1, 2]));
    queue.add("a", chunk([3, 4]));
    const next = queue.take();
    expect(next?.key).toBe("a");
    expect(decoded(next!.chunk.pcmB64)).toEqual([1, 2, 3, 4]);
    expect(queue.length).toBe(0);
  });

  it("never merges past the push limit, across a rate change or across sessions", () => {
    const queue = new PushQueue({ maxPushBytes: 4, maxWaitingBytes: 1000 });
    queue.add("a", chunk([1, 2]));
    queue.add("a", chunk([3, 4]));
    queue.add("a", chunk([5, 6]));
    queue.add("a", chunk([7, 8], 48_000));
    queue.add("b", chunk([9, 10], 48_000));
    expect(decoded(queue.take()!.chunk.pcmB64)).toEqual([1, 2, 3, 4]);
    expect(decoded(queue.take()!.chunk.pcmB64)).toEqual([5, 6]);
    expect(queue.take()!.chunk.sampleRate).toBe(48_000);
    expect(queue.take()!.key).toBe("b");
    expect(queue.take()).toBeUndefined();
  });

  it("drops the oldest audio past the waiting limit and says so", () => {
    const queue = new PushQueue({ maxPushBytes: 100, maxWaitingBytes: 4 });
    expect(queue.add("a", chunk([1, 2]))).toBe(false);
    expect(queue.add("a", chunk([3, 4]))).toBe(false);
    expect(queue.add("a", chunk([5, 6]))).toBe(true);
    expect(decoded(queue.take()!.chunk.pcmB64)).toEqual([3, 4, 5, 6]);
  });

  it("clear empties it", () => {
    const queue = new PushQueue({ maxPushBytes: 100, maxWaitingBytes: 100 });
    queue.add("a", chunk([1, 2]));
    queue.clear();
    expect(queue.take()).toBeUndefined();
  });
});
