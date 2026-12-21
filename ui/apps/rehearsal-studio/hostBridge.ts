import type {
  DisplayMode,
  HostBridge,
  HostContext,
  Size,
  ToolInput,
  ToolResult,
  Unsubscribe,
} from "@sheet-music-mcp/ui-kit/host/HostBridge";
import type { StudioReference } from "@sheet-music-mcp/ui-kit/studio/references";
import type {
  InvokeOptions,
  InvokeOutcome,
  StudioHost,
} from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import { createAssistantSessionId } from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import type { ServerId } from "@sheet-music-mcp/ui-kit/studio/serverInventory";

const SCORE_TOOLS = new Set([
  "synthesize",
  "starting_pitches",
  "load_score",
  "start_practice",
]);

/** The players' chunk tool; the local Studio host reads the track itself and the page uses read. */
const AUDIO_CHUNK_TOOL = "read_audio_chunk";
/** Tracks whose bytes the bridge keeps: the one playing and the one being swapped in. */
const KEPT_TRACKS = 2;
/** The tool whose short clip the bridge keeps apart from the tracks, so asking for it drops no track. */
const CLIP_TOOL = "starting_pitches";
/** Starting-pitches clips the bridge keeps: the latest one. */
const KEPT_CLIPS = 1;

function errorResult(error: string, code: string): ToolResult {
  return { isError: true, content: [{ type: "text", text: JSON.stringify({ error, error_code: code }) }] };
}

function base64Bytes(base64: string): Uint8Array {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function bytesBase64(bytes: Uint8Array): string {
  let binary = "";
  for (let index = 0; index < bytes.length; index += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

function toolResult(outcome: InvokeOutcome): ToolResult {
  if (outcome.ok) return { structuredContent: { ...outcome.data } };
  return {
    isError: true,
    content: [{
      type: "text",
      text: JSON.stringify({
        error: outcome.error.error,
        error_code: outcome.error.code,
        ...(outcome.error.hint === undefined ? {} : { hint: outcome.error.hint }),
      }),
    }],
  };
}

/**
 * Adapts the focused app controllers to the StudioHost contract. Score-bearing calls use refs;
 * all tool traffic still settles through StudioHost rather than an embedded MCP app page.
 */
export class StudioHostBridge implements HostBridge {
  private score: StudioReference | undefined;
  private readonly inputListeners = new Set<(input: ToolInput) => void>();
  private readonly resultListeners = new Set<(result: ToolResult) => void>();
  private readonly contextListeners = new Set<(context: HostContext) => void>();
  private context: HostContext = {};
  private latestContext = "";
  private readonly assistantSession = createAssistantSessionId("adapter");
  /** Audio references the host handed out as a call's audio_id, newest last, with their bytes once read. */
  private readonly tracks = new Map<string, { reference: StudioReference; bytes?: Promise<Uint8Array | ToolResult> }>();
  /** The latest starting-pitches clip the host handed out as an audio reference. */
  private readonly clips = new Map<string, { reference: StudioReference; bytes?: Promise<Uint8Array | ToolResult> }>();

  constructor(
    private readonly host: StudioHost,
    private readonly server: Extract<ServerId, "synth-mcp" | "pitch-mcp">,
  ) {}

  setScore(score: StudioReference | undefined): void {
    this.score = score;
  }

  open(args: Record<string, unknown>, result: ToolResult): void {
    const input = { arguments: args };
    for (const listener of this.inputListeners) listener(input);
    for (const listener of this.resultListeners) listener(result);
  }

  modelContext(): string {
    return this.latestContext;
  }

  async connect(): Promise<HostContext> {
    return this.context;
  }

  // No host closes or cancels an embedded controller: the Studio shell owns its lifetime.
  onToolCancelled(): Unsubscribe {
    return () => {};
  }

  onTeardown(): Unsubscribe {
    return () => {};
  }

  onToolInput(listener: (input: ToolInput) => void): Unsubscribe {
    this.inputListeners.add(listener);
    return () => this.inputListeners.delete(listener);
  }

  onToolResult(listener: (result: ToolResult) => void): Unsubscribe {
    this.resultListeners.add(listener);
    return () => this.resultListeners.delete(listener);
  }

  onHostContext(listener: (context: HostContext) => void): Unsubscribe {
    this.contextListeners.add(listener);
    return () => this.contextListeners.delete(listener);
  }

  applyHostContext(context: HostContext): void {
    this.context = { ...this.context, ...context };
    for (const listener of this.contextListeners) listener(this.context);
  }

  async callTool(
    name: string,
    args: Record<string, unknown>,
    options: InvokeOptions = {},
  ): Promise<ToolResult> {
    const track = name === AUDIO_CHUNK_TOOL && typeof args.audio_id === "string"
      ? (this.tracks.get(args.audio_id) ?? this.clips.get(args.audio_id))
      : undefined;
    if (track !== undefined) return this.readTrackChunk(track, args);
    const scoreInput = SCORE_TOOLS.has(name) && this.score !== undefined;
    const toolArgs = Object.fromEntries(
      Object.entries(args).filter(([key]) =>
        scoreInput ? key !== "musicxml" && key !== "musicxml_path" : true
      ),
    );
    let outcome: InvokeOutcome;
    try {
      outcome = await this.host.invoke({
        server: this.server,
        tool: name,
        ...(Object.keys(toolArgs).length === 0 ? {} : { args: toolArgs }),
        ...(scoreInput
          ? { refs: { musicxml: this.score! }, parent: this.score! }
          : {}),
      }, options);
    } catch (error) {
      return {
        isError: true,
        content: [{
          type: "text",
          text: JSON.stringify({
            error: error instanceof Error ? error.message : "Studio host call failed.",
            error_code: "UNKNOWN_ERROR",
          }),
        }],
      };
    }
    if (outcome.ok) this.keepTracks(outcome, name === CLIP_TOOL ? this.clips : this.tracks, name === CLIP_TOOL ? KEPT_CLIPS : KEPT_TRACKS);
    return toolResult(outcome);
  }

  /**
   * A host that copies the server's audio (the local Studio host) answers with an audio reference
   * as the audio_id; its chunks are then read through `read`, since the page may not call a
   * server's chunk tool there. A host that passes the server's id keeps the chunk tool.
   */
  private keepTracks(
    outcome: Extract<InvokeOutcome, { ok: true }>,
    kept: Map<string, { reference: StudioReference; bytes?: Promise<Uint8Array | ToolResult> }>,
    limit: number,
  ): void {
    const id = outcome.data.audio_id;
    const reference = outcome.references.find((candidate) => candidate.kind === "audio" && candidate.id === id);
    if (reference === undefined) return;
    kept.set(reference.id, { reference });
    while (kept.size > limit) kept.delete(kept.keys().next().value as string);
  }

  private async readTrackChunk(
    track: { reference: StudioReference; bytes?: Promise<Uint8Array | ToolResult> },
    args: Record<string, unknown>,
  ): Promise<ToolResult> {
    track.bytes ??= this.host.read(track.reference).then(
      (read) => {
        if (!read.ok) return errorResult(read.error.error, read.error.code);
        return read.content.encoding === "base64"
          ? base64Bytes(read.content.base64)
          : errorResult("The track could not be read.", "PROCESSING_FAILED");
      },
      () => errorResult("The track could not be read.", "UNKNOWN_ERROR"),
    );
    const bytes = await track.bytes;
    if (!(bytes instanceof Uint8Array)) {
      track.bytes = undefined;
      return bytes;
    }
    const offset = typeof args.offset === "number" && Number.isInteger(args.offset) && args.offset >= 0 ? args.offset : undefined;
    const length = typeof args.length === "number" && Number.isInteger(args.length) && args.length > 0 ? args.length : undefined;
    if (offset === undefined || length === undefined || offset > bytes.length) {
      return errorResult("The chunk is outside the track.", "INVALID_PARAMETER");
    }
    const slice = bytes.subarray(offset, offset + length);
    const data = {
      artifact_id: track.reference.id,
      offset,
      length: slice.length,
      byte_length: bytes.length,
      eof: offset + slice.length >= bytes.length,
      data_b64: bytesBase64(slice),
    };
    return { structuredContent: data };
  }

  async sendMessage(text: string): Promise<void> {
    const outcome = await this.host.ask({
      kind: "chat",
      text,
      sessionId: this.assistantSession,
      contextVersion: this.score === undefined
        ? "no-score"
        : `${this.score.id}:${this.score.version}`,
      history: [],
      context: this.score === undefined ? {} : { score: this.score },
    });
    if (!outcome.ok) throw new Error(outcome.error.error);
  }

  async updateModelContext(text: string): Promise<void> {
    this.latestContext = text;
  }

  async openLink(): Promise<void> {
    throw new Error("The Studio shell does not open links from a focused app adapter.");
  }

  notifySize(_size: Size): void {}

  async requestDisplayMode(mode: DisplayMode): Promise<DisplayMode> {
    return mode;
  }
}
