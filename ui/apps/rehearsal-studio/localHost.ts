// The Studio page served by the local Studio host (ui/packages/studio-host): a plain browser tab,
// not an MCP App. The host puts this run's session token in the document; with it the page talks
// to the host through HttpStudioHost, and StandaloneBridge stands in for the MCP Apps host bridge
// (theme and pointer from the browser, links in a new tab, no model and no server of its own).
// Without a token (the same build opened anywhere else) the page keeps UnavailableStudioHost.

import type { DisplayMode, HostBridge, HostContext, Size, ToolInput, ToolResult, Unsubscribe } from "@sheet-music-mcp/ui-kit/host/HostBridge";
import { HttpStudioHost, takeSessionToken, type StudioFiles } from "@sheet-music-mcp/ui-kit/studio/HttpStudioHost";
import type { StudioHost } from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import type { StudioMountOptions } from "./mount.ts";

interface MediaQuery {
  readonly matches: boolean;
  addEventListener(type: "change", listener: (event: { matches: boolean }) => void): void;
}

/** The parts of `window` the standalone page uses. */
export interface StandaloneWindow {
  location: { origin: string };
  matchMedia(query: string): MediaQuery;
  open(url: string, target: string, features: string): unknown;
}

const DARK = "(prefers-color-scheme: dark)";
const COARSE = "(pointer: coarse)";

export class StandaloneBridge implements HostBridge {
  readonly #win: StandaloneWindow;
  readonly #contextListeners: Array<(context: HostContext) => void> = [];

  constructor(win: StandaloneWindow) {
    this.#win = win;
  }

  #context(dark: boolean): HostContext {
    return {
      theme: dark ? "dark" : "light",
      displayMode: "inline",
      availableDisplayModes: ["inline"],
      platform: "web",
      deviceCapabilities: { touch: this.#win.matchMedia(COARSE).matches },
    };
  }

  async connect(): Promise<HostContext> {
    const scheme = this.#win.matchMedia(DARK);
    scheme.addEventListener("change", (event) => {
      for (const listener of this.#contextListeners) listener(this.#context(event.matches));
    });
    return this.#context(scheme.matches);
  }

  onHostContext(listener: (context: HostContext) => void): Unsubscribe {
    this.#contextListeners.push(listener);
    return () => {
      const index = this.#contextListeners.indexOf(listener);
      if (index >= 0) this.#contextListeners.splice(index, 1);
    };
  }

  // A page served by the local Studio host is never closed or canceled by a host.
  onToolCancelled(): Unsubscribe {
    return () => {};
  }

  onTeardown(): Unsubscribe {
    return () => {};
  }

  onToolInput(_listener: (input: ToolInput) => void): Unsubscribe {
    return () => {};
  }

  onToolResult(_listener: (result: ToolResult) => void): Unsubscribe {
    return () => {};
  }

  async callTool(_name: string, _args: Record<string, unknown>): Promise<ToolResult> {
    throw new Error("The Studio page calls servers through the Studio host only.");
  }

  /** No chat model in the local Studio; nothing to send. */
  async sendMessage(_text: string): Promise<void> {}

  async updateModelContext(_text: string): Promise<void> {}

  async openLink(url: string): Promise<void> {
    const protocol = new URL(url).protocol;
    if (protocol !== "https:" && protocol !== "http:") throw new Error("Only web links can be opened.");
    this.#win.open(url, "_blank", "noopener,noreferrer");
  }

  notifySize(_size: Size): void {}

  async requestDisplayMode(_mode: DisplayMode): Promise<DisplayMode> {
    return "inline";
  }
}

/**
 * The local host's connection when the page was served by it, otherwise undefined. `files` is the
 * browser's picker and download (browserFiles.ts), which import and export need.
 */
export function localStudioConnection(
  doc: Parameters<typeof takeSessionToken>[0],
  win: StandaloneWindow,
  files?: StudioFiles,
): { host: StudioHost; bridge: HostBridge; options: StudioMountOptions } | undefined {
  const token = takeSessionToken(doc);
  if (token === undefined) return undefined;
  const host = new HttpStudioHost({ origin: win.location.origin, token, ...(files === undefined ? {} : { files }) });
  return {
    host,
    bridge: new StandaloneBridge(win),
    // The local host never opens pitch-mcp's server microphone from a page request. Its library
    // route says whether this run keeps scores between runs; the list stays hidden when not.
    options: { serverMicrophone: false, library: host },
  };
}
