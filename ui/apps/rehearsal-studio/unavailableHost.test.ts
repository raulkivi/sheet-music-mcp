import { describe, expect, it } from "vitest";
import { SERVER_IDS } from "@sheet-music-mcp/ui-kit/studio/serverInventory";
import { createAssistantSessionId } from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import type { StudioReference } from "@sheet-music-mcp/ui-kit/studio/references";
import { UnavailableStudioHost } from "./studio.ts";

const score: StudioReference = {
  id: "score-1",
  kind: "score",
  lineage: "score-1",
  version: 1,
  mediaType: "application/vnd.recordare.musicxml+xml",
  provenance: { origin: "host" },
};

// STU-2: StudioHost promises that every method settles with an outcome instead of throwing.
describe("UnavailableStudioHost", () => {
  const host = new UnavailableStudioHost();

  it("discovers six servers that are not configured and no assistant", async () => {
    const snapshot = await host.discover();

    expect(Object.keys(snapshot.servers).sort()).toEqual([...SERVER_IDS].sort());
    for (const server of SERVER_IDS) {
      expect(snapshot.servers[server]).toEqual({ server, availability: "not_configured", tools: [] });
    }
    expect(snapshot.assistant).toBe("not_configured");
    expect(Number.isNaN(Date.parse(snapshot.observedAt))).toBe(false);
  });

  it("settles invoke as a failed, recoverable SERVER_UNAVAILABLE outcome", async () => {
    const outcome = await host.invoke({ server: "render-mcp", tool: "render_page_svg" });

    expect(outcome).toMatchObject({
      ok: false,
      state: "failed",
      error: { code: "SERVER_UNAVAILABLE", recoverable: true },
    });
  });

  it("settles read, deliver and importFiles as SERVER_UNAVAILABLE outcomes", async () => {
    const outcomes = await Promise.all([
      host.read(score),
      host.deliver({ reference: score }),
      host.importFiles({ accept: ["score"] }),
    ]);

    for (const outcome of outcomes) {
      expect(outcome).toMatchObject({ ok: false, error: { code: "SERVER_UNAVAILABLE" } });
    }
  });

  it("settles ask as an ASSISTANT_UNAVAILABLE outcome", async () => {
    const outcome = await host.ask({
      kind: "chat",
      text: "Hello",
      sessionId: createAssistantSessionId(),
      contextVersion: "v1",
      history: [],
      context: {},
    });

    expect(outcome).toMatchObject({ ok: false, error: { code: "ASSISTANT_UNAVAILABLE" } });
  });
});
