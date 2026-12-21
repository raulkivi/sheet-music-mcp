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
    return toolResult(outcome);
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
