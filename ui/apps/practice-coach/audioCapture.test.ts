import { describe, expect, it } from "vitest";
import { floatPcmBase64 } from "./audioCapture.ts";

function decode(base64: string): number[] {
  const bytes = Uint8Array.from(atob(base64), (character) => character.charCodeAt(0));
  const view = new DataView(bytes.buffer);
  return Array.from({ length: bytes.length / 2 }, (_, index) => view.getInt16(index * 2, true));
}

describe("browser microphone PCM", () => {
  it("encodes mono signed 16-bit little-endian samples", () => {
    expect(decode(floatPcmBase64(new Float32Array([-1, -0.5, 0, 0.5, 1])))).toEqual([
      -32768,
      -16384,
      0,
      16384,
      32767,
    ]);
  });

  it("clamps samples outside the PCM range", () => {
    expect(decode(floatPcmBase64(new Float32Array([-4, 4])))).toEqual([-32768, 32767]);
  });
});
