// Browser-microphone audio waiting for push_audio_chunk (APP-11). A round trip can take longer
// than a chunk, so chunks that arrive meanwhile are merged into one push instead of queuing one
// call each; past a limit the oldest audio is dropped. Pure: no DOM, no host.

import type { AudioChunk } from "./audioCapture.ts";

export interface PushQueueLimits {
  /** pitch-mcp rejects a push above 1.25 s of 16-bit mono PCM; stay under it. */
  maxPushBytes: number;
  /** Audio older than this much waiting audio is dropped. */
  maxWaitingBytes: number;
}

interface Waiting<K> {
  key: K;
  sampleRate: number;
  bytes: Uint8Array;
}

/** About one second of 16-bit mono PCM at the given rate. */
export function limitsFor(sampleRate: number): PushQueueLimits {
  const second = sampleRate * 2;
  return { maxPushBytes: second, maxWaitingBytes: 4 * second };
}

export class PushQueue<K = string> {
  private items: Waiting<K>[] = [];
  private waitingBytes = 0;

  constructor(private readonly limits: PushQueueLimits | ((sampleRate: number) => PushQueueLimits) = limitsFor) {}

  get length(): number {
    return this.items.length;
  }

  /** Queues a chunk for `key` (one listening session); true when older audio had to be dropped. */
  add(key: K, chunk: AudioChunk): boolean {
    const bytes = decode(chunk.pcmB64);
    this.items.push({ key, sampleRate: chunk.sampleRate, bytes });
    this.waitingBytes += bytes.length;
    let dropped = false;
    const { maxWaitingBytes } = this.limitsOf(chunk.sampleRate);
    while (this.waitingBytes > maxWaitingBytes && this.items.length > 1) {
      this.waitingBytes -= this.items.shift()!.bytes.length;
      dropped = true;
    }
    return dropped;
  }

  /** The next push: the oldest chunk merged with the ones after it of the same key and rate. */
  take(): { key: K; chunk: AudioChunk } | undefined {
    const first = this.items.shift();
    if (!first) return undefined;
    const { maxPushBytes } = this.limitsOf(first.sampleRate);
    const parts = [first.bytes];
    let size = first.bytes.length;
    while (this.items.length > 0) {
      const next = this.items[0]!;
      if (next.key !== first.key || next.sampleRate !== first.sampleRate || size + next.bytes.length > maxPushBytes) break;
      this.items.shift();
      parts.push(next.bytes);
      size += next.bytes.length;
    }
    this.waitingBytes -= size;
    return { key: first.key, chunk: { pcmB64: encode(concat(parts, size)), sampleRate: first.sampleRate } };
  }

  clear(): void {
    this.items = [];
    this.waitingBytes = 0;
  }

  private limitsOf(sampleRate: number): PushQueueLimits {
    return typeof this.limits === "function" ? this.limits(sampleRate) : this.limits;
  }
}

function decode(b64: string): Uint8Array {
  const text = atob(b64);
  const bytes = new Uint8Array(text.length);
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i);
  return bytes;
}

function concat(parts: Uint8Array[], size: number): Uint8Array {
  if (parts.length === 1) return parts[0]!;
  const out = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}

function encode(bytes: Uint8Array): string {
  let text = "";
  const STEP = 0x8000;
  for (let i = 0; i < bytes.length; i += STEP) text += String.fromCharCode(...bytes.subarray(i, i + STEP));
  return btoa(text);
}
