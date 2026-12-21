import { describe, expect, it } from "vitest";
import { HttpStudioHost, STUDIO_WIRE } from "@sheet-music-mcp/ui-kit/studio/HttpStudioHost";
import { localStudioConnection, StandaloneBridge, type StandaloneWindow } from "./localHost.ts";

type Listener = (event: { matches: boolean }) => void;

function fakeWindow(options: { dark?: boolean; coarse?: boolean } = {}) {
  const listeners = new Map<string, Listener[]>();
  const opened: Array<[string, string, string]> = [];
  const media = (query: string) => ({
    matches: query.includes("dark") ? options.dark === true : query.includes("coarse") ? options.coarse === true : false,
    addEventListener: (_type: "change", listener: Listener) => listeners.set(query, [...(listeners.get(query) ?? []), listener]),
  });
  const win: StandaloneWindow = {
    location: { origin: "http://127.0.0.1:4180" },
    matchMedia: media,
    open: (url, target, features) => {
      opened.push([url, target, features]);
      return null;
    },
  };
  const change = (query: string, matches: boolean) => listeners.get(query)?.forEach((listener) => listener({ matches }));
  return { win, opened, change };
}

function documentWith(token: string | undefined) {
  let removed = false;
  return {
    doc: {
      querySelector: (selector: string) =>
        token !== undefined && selector === `meta[name="${STUDIO_WIRE.sessionMeta}"]` ? { content: token, remove: () => (removed = true) } : null,
    },
    removed: () => removed,
  };
}

describe("localStudioConnection", () => {
  it("uses the local host when the page was served with a session token", () => {
    const { doc, removed } = documentWith("abc");
    const connection = localStudioConnection(doc, fakeWindow().win);
    expect(connection?.host).toBeInstanceOf(HttpStudioHost);
    expect(connection?.bridge).toBeInstanceOf(StandaloneBridge);
    expect(removed()).toBe(true);
  });

  it("mounts the Coach with the browser microphone only: the local host never opens the server's", () => {
    expect(localStudioConnection(documentWith("abc").doc, fakeWindow().win)?.options).toMatchObject({ serverMicrophone: false });
  });

  it("offers the host's library list: the same HTTP host, which answers whether this run keeps scores", () => {
    const connection = localStudioConnection(documentWith("abc").doc, fakeWindow().win);
    expect(connection?.options.library).toBe(connection?.host);
  });

  it("gives the host the page's file picker and download for import and export", async () => {
    const picks: string[][] = [];
    const files = { pick: async (accept: readonly string[]) => (picks.push([...accept]), []), save: () => {} };
    const connection = localStudioConnection(documentWith("abc").doc, fakeWindow().win, files);
    expect(await connection?.host.importFiles({ accept: ["score"] })).toMatchObject({ ok: false, error: { code: "CANCELED" } });
    expect(picks).toEqual([["score"]]);
  });

  it("keeps the unavailable host when no token was served (a build opened elsewhere)", () => {
    expect(localStudioConnection(documentWith(undefined).doc, fakeWindow().win)).toBeUndefined();
  });
});

describe("StandaloneBridge", () => {
  it("reports the browser's color scheme and pointer as the host context, and follows changes", async () => {
    const { win, change } = fakeWindow({ dark: true, coarse: true });
    const bridge = new StandaloneBridge(win);
    expect(await bridge.connect()).toMatchObject({
      theme: "dark",
      displayMode: "inline",
      availableDisplayModes: ["inline"],
      platform: "web",
      deviceCapabilities: { touch: true },
    });
    const seen: unknown[] = [];
    bridge.onHostContext((context) => seen.push(context.theme));
    change("(prefers-color-scheme: dark)", false);
    expect(seen).toEqual(["light"]);
  });

  it("opens links in a new tab without a referrer and offers no model or server", async () => {
    const { win, opened } = fakeWindow();
    const bridge = new StandaloneBridge(win);
    await bridge.openLink("https://example.org/docs");
    expect(opened).toEqual([["https://example.org/docs", "_blank", "noopener,noreferrer"]]);
    await expect(bridge.openLink("javascript:alert(1)")).rejects.toThrow();
    await expect(bridge.callTool("health_check", {})).rejects.toThrow();
    await expect(bridge.requestDisplayMode("fullscreen")).resolves.toBe("inline");
    await expect(bridge.sendMessage("x")).resolves.toBeUndefined();
    await expect(bridge.updateModelContext("x")).resolves.toBeUndefined();
  });
});
