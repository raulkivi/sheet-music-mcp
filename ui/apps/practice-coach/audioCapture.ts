export type MicrophoneSource = "server" | "browser";

export interface AudioChunk {
  pcmB64: string;
  sampleRate: number;
}

export interface BrowserAudioCapture {
  supported(): boolean;
  start(
    onChunk: (chunk: AudioChunk) => void,
    onInterrupted?: () => void,
  ): Promise<void>;
  stop(): Promise<void>;
}

export type AudioCaptureErrorCode = "unsupported" | "permission" | "device" | "capture";

export class AudioCaptureError extends Error {
  constructor(public readonly code: AudioCaptureErrorCode, message: string) {
    super(message);
    this.name = "AudioCaptureError";
  }
}

const OUTPUT_RATE = 16_000;
const CHUNK_MS = 100;
const PROCESSOR_NAME = "practice-coach-pcm";

const PROCESSOR_SOURCE = `
class PracticeCoachPcmProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.output = new Float32Array(${Math.round(OUTPUT_RATE * CHUNK_MS / 1000)});
    this.written = 0;
    this.accumulator = 0;
  }

  process(inputs) {
    const input = inputs[0]?.[0];
    if (!input?.length) return true;
    for (const sample of input) {
      this.accumulator += ${OUTPUT_RATE};
      if (this.accumulator >= sampleRate) {
        this.accumulator -= sampleRate;
        this.output[this.written++] = sample;
        if (this.written === this.output.length) {
          this.port.postMessage(this.output);
          this.output = new Float32Array(this.output.length);
          this.written = 0;
        }
      }
    }
    return true;
  }
}
registerProcessor("${PROCESSOR_NAME}", PracticeCoachPcmProcessor);
`;

export function floatPcmBase64(samples: Float32Array): string {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < samples.length; i++) {
    const sample = Math.max(-1, Math.min(1, samples[i] ?? 0));
    view.setInt16(i * 2, Math.round(sample < 0 ? sample * 32768 : sample * 32767), true);
  }
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, Math.min(offset + 8192, bytes.length)));
  }
  return btoa(binary);
}

export class AudioWorkletCapture implements BrowserAudioCapture {
  private context: AudioContext | undefined;
  private stream: MediaStream | undefined;
  private worklet: AudioWorkletNode | undefined;
  private source: MediaStreamAudioSourceNode | undefined;
  private muted: GainNode | undefined;
  private moduleUrl: string | undefined;
  private onInterrupted: (() => void) | undefined;

  supported(): boolean {
    return typeof AudioContext !== "undefined"
      && typeof AudioWorkletNode !== "undefined"
      && typeof navigator.mediaDevices?.getUserMedia === "function";
  }

  async start(
    onChunk: (chunk: AudioChunk) => void,
    onInterrupted?: () => void,
  ): Promise<void> {
    if (!this.supported()) {
      throw new AudioCaptureError("unsupported", "This browser cannot capture microphone audio with an AudioWorklet.");
    }
    await this.stop();
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
      });
    } catch (error) {
      throw captureFailure(error);
    }

    let context: AudioContext | undefined;
    try {
      context = new AudioContext({ latencyHint: "interactive" });
      await context.resume();
      this.moduleUrl = URL.createObjectURL(new Blob([PROCESSOR_SOURCE], { type: "text/javascript" }));
      await context.audioWorklet.addModule(this.moduleUrl);
      const worklet = new AudioWorkletNode(context, PROCESSOR_NAME, {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
      });
      const source = context.createMediaStreamSource(stream);
      const muted = context.createGain();
      muted.gain.value = 0;
      worklet.port.onmessage = (event: MessageEvent<Float32Array>) => {
        if (event.data instanceof Float32Array) {
          onChunk({ pcmB64: floatPcmBase64(event.data), sampleRate: OUTPUT_RATE });
        }
      };
      source.connect(worklet);
      worklet.connect(muted);
      muted.connect(context.destination);
      this.onInterrupted = onInterrupted;
      const interrupted = () => {
        const callback = this.onInterrupted;
        this.onInterrupted = undefined;
        callback?.();
      };
      for (const track of stream.getTracks()) {
        track.addEventListener("ended", interrupted, { once: true });
      }
      context.addEventListener("statechange", () => {
        const state = context?.state as string | undefined;
        if (state === "interrupted" || state === "closed") interrupted();
      });
      this.context = context;
      this.stream = stream;
      this.worklet = worklet;
      this.source = source;
      this.muted = muted;
    } catch (error) {
      stream.getTracks().forEach((track) => track.stop());
      await context?.close().catch(() => {});
      this.revokeModule();
      console.error("Practice Coach could not initialize browser microphone capture.", error);
      throw captureFailure(error);
    }
  }

  async stop(): Promise<void> {
    this.onInterrupted = undefined;
    this.worklet?.port.close();
    this.worklet?.disconnect();
    this.source?.disconnect();
    this.muted?.disconnect();
    this.stream?.getTracks().forEach((track) => track.stop());
    await this.context?.close().catch(() => {});
    this.context = undefined;
    this.stream = undefined;
    this.worklet = undefined;
    this.source = undefined;
    this.muted = undefined;
    this.revokeModule();
  }

  private revokeModule(): void {
    if (this.moduleUrl !== undefined) URL.revokeObjectURL(this.moduleUrl);
    this.moduleUrl = undefined;
  }
}

function captureFailure(error: unknown): AudioCaptureError {
  if (error instanceof AudioCaptureError) return error;
  const name = error instanceof DOMException ? error.name : "";
  if (name === "NotAllowedError" || name === "SecurityError") {
    return new AudioCaptureError("permission", "Microphone permission was not granted.");
  }
  if (name === "NotFoundError" || name === "NotReadableError" || name === "OverconstrainedError") {
    return new AudioCaptureError("device", "The browser microphone could not be opened.");
  }
  return new AudioCaptureError("capture", "The browser microphone could not start.");
}
