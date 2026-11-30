import { afterEach, describe, expect, it, vi } from "vitest";
import { AudioWorkletCapture, floatPcmBase64 } from "./audioCapture.ts";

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

describe("AudioWorkletCapture cancellation", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  for (const stage of ["permission", "context", "worklet"] as const) {
    it(`cleans a late stream when stopped during the ${stage} await`, async () => {
      const pending = deferred<unknown>();
      const track = {
        stopped: 0,
        stop() { this.stopped++; },
        addEventListener: vi.fn(),
      };
      const stream = { getTracks: () => [track] };
      let contextCloses = 0;
      let contexts = 0;
      let worklets = 0;
      const audioContext = class {
        state = "running";
        destination = {};
        audioWorklet = {
          addModule: vi.fn(() => {
            worklets++;
            return stage === "worklet" ? pending.promise : Promise.resolve();
          }),
        };
        resume = vi.fn(() => {
          contexts++;
          return stage === "context" ? pending.promise : Promise.resolve();
        });
        close = vi.fn(async () => { contextCloses++; });
        addEventListener = vi.fn();
        createMediaStreamSource = vi.fn(() => ({
          connect: vi.fn(),
          disconnect: vi.fn(),
        }));
        createGain = vi.fn(() => ({
          gain: { value: 1 },
          connect: vi.fn(),
          disconnect: vi.fn(),
        }));
      };
      vi.stubGlobal("AudioContext", audioContext);
      vi.stubGlobal("AudioWorkletNode", class {
        port = { onmessage: undefined, close: vi.fn() };
        connect = vi.fn();
        disconnect = vi.fn();
      });
      vi.stubGlobal("navigator", {
        mediaDevices: {
          getUserMedia: vi.fn(() =>
            stage === "permission" ? pending.promise : Promise.resolve(stream)
          ),
        },
      });
      vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:practice-coach-test");
      vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => {});

      const capture = new AudioWorkletCapture();
      const starting = capture.start(() => {}).catch((error) => error);
      await vi.waitFor(() => {
        if (stage === "permission") {
          expect(navigator.mediaDevices.getUserMedia).toHaveBeenCalled();
        } else if (stage === "context") {
          expect(contexts).toBe(1);
        } else {
          expect(worklets).toBe(1);
        }
      });
      await capture.stop();
      pending.resolve(stage === "permission" ? stream : undefined);
      await starting;

      expect(track.stopped).toBeGreaterThan(0);
      if (stage !== "permission") expect(contextCloses).toBeGreaterThan(0);
    });
  }
});

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}
