// The only host API apps see. Implementations: ExtAppsBridge (MCP Apps hosts), FakeBridge
// (unit tests) and, later, an HTTP bridge for the web PoC.

import type { ThemeName } from "../theme.ts";

export type DisplayMode = "inline" | "fullscreen" | "pip";

export interface HostContext {
  theme?: ThemeName;
  styles?: { variables?: Record<string, string | undefined> };
  displayMode?: DisplayMode;
  availableDisplayModes?: DisplayMode[];
  containerDimensions?: {
    width?: number;
    maxWidth?: number;
    height?: number;
    maxHeight?: number;
  };
  locale?: string;
  platform?: "web" | "desktop" | "mobile";
  /** Mirrored onto data-touch by applyDeviceCapabilities; the host sends it, so the field is typed here. */
  deviceCapabilities?: { touch?: boolean };
}

/** Arguments of the tool call that opened the app (`ui/notifications/tool-input`). */
export interface ToolInput {
  arguments: Record<string, unknown>;
}

/** An MCP `CallToolResult` (`ui/notifications/tool-result`, or a `tools/call` answer). */
export interface ToolResult {
  content?: unknown[];
  structuredContent?: Record<string, unknown>;
  isError?: boolean;
}

export interface Size {
  width?: number;
  height?: number;
}

/** The host canceled the tool call that opened the app (`ui/notifications/tool-cancelled`). */
export interface ToolCancellation {
  reason?: string;
}

export type Unsubscribe = () => void;

export interface HostBridge {
  /** Handshake with the host. Resolves with the initial host context. */
  connect(): Promise<HostContext>;
  onToolInput(listener: (input: ToolInput) => void): Unsubscribe;
  onToolResult(listener: (result: ToolResult) => void): Unsubscribe;
  /** Called with the full, merged context after every host change. */
  onHostContext(listener: (context: HostContext) => void): Unsubscribe;
  /**
   * The host canceled the call that opened the app: no result will come, so the page leaves its
   * loading state. Replays the last cancellation to a late subscriber.
   */
  onToolCancelled(listener: (event: ToolCancellation) => void): Unsubscribe;
  /**
   * The host is closing the page (`ui/resource-teardown`). Release what the page holds, such as
   * a server microphone session; the host waits for the returned promises before it answers.
   */
  onTeardown(cleanup: () => void | Promise<void>): Unsubscribe;
  /** Calls a tool on the app's own server through the host. */
  callTool(name: string, args: Record<string, unknown>): Promise<ToolResult>;
  /** Posts a user chat message. Callers pass fixed templates only, never score text. */
  sendMessage(text: string): Promise<void>;
  /** Replaces what the model knows about the app's state; no follow-up turn. */
  updateModelContext(text: string): Promise<void>;
  /** Asks the host to open a URL in the user's browser; rejects when the host refuses. */
  openLink(url: string): Promise<void>;
  notifySize(size: Size): void;
  /** Resolves with the mode the host actually granted. */
  requestDisplayMode(mode: DisplayMode): Promise<DisplayMode>;
}
