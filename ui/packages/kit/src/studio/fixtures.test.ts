import { describe, expect, it } from "vitest";
import { PHASE2_ACTIONS, STUDIO_ACTION_IDS, outcomeOf, type ActionOutcome } from "./capabilityMap.ts";
import { ASSISTANT_FIXTURES, FIXTURE_SET_VERSION, STUDIO_FIXTURES, fixtureFor } from "./fixtures.ts";
import { leaksLocalPath } from "./references.ts";
import { findTool } from "./serverInventory.ts";
import { FakeStudioHost } from "./FakeStudioHost.ts";

function stepTools(): string[] {
  const outcomes: ActionOutcome[] = STUDIO_ACTION_IDS.flatMap((action) => {
    const contract = PHASE2_ACTIONS[action];
    return "variants" in contract ? Object.values(contract.variants) : [contract];
  });
  return [...new Set(outcomes.flatMap((outcome) => (outcome.kind === "tool" ? outcome.steps.map((step) => `${step.server}/${step.tool}`) : [])))].sort();
}

describe("Studio fixtures", () => {
  it("version every fixture id with the fixture set", () => {
    for (const fixture of STUDIO_FIXTURES) {
      expect(fixture.id).toBe(`${fixture.server}/${fixture.tool}@${FIXTURE_SET_VERSION}`);
    }
    expect(new Set(STUDIO_FIXTURES.map((fixture) => fixture.id)).size).toBe(STUDIO_FIXTURES.length);
  });

  it("cover every tool the capability map calls", () => {
    for (const key of stepTools()) {
      const [server, tool] = key.split("/") as [Parameters<typeof fixtureFor>[0], string];
      expect(fixtureFor(server, tool), key).toBeDefined();
    }
  });

  it("match the structured results the inventory records", () => {
    for (const fixture of STUDIO_FIXTURES) {
      const tool = findTool(fixture.server, fixture.tool);
      expect(tool, fixture.id).toBeDefined();
      if (tool && tool.results.length > 0) expect(Object.keys(fixture.data).sort(), fixture.id).toEqual([...tool.results].sort());
    }
  });

  it("matches the nested OMR, preview and synth result schemas", () => {
    const recognition = fixtureFor("omr-mcp", "recognize_sheets");
    const pages = recognition?.data.pages;
    expect(pages).toEqual([
      { index: 1, staves_detected: 4, measures: 16, has_preview: true },
      { index: 2, staves_detected: 4, measures: 16, has_preview: true },
      { index: 3, staves_detected: 4, measures: 14, has_preview: true },
    ]);

    const preview = fixtureFor("omr-mcp", "get_source_preview");
    expect(preview?.data.page).toBe(1);
    const previewContent = preview?.produces?.[0]?.content;
    expect(previewContent?.encoding === "base64" && previewContent.base64).toMatch(/^\/9j\//);
    if (previewContent?.encoding === "base64") {
      expect(Buffer.from(previewContent.base64, "base64").byteLength).toBe(preview?.data.byte_length);
    }

    const synth = fixtureFor("synth-mcp", "synthesize");
    expect(synth?.data.parts).toEqual([
      { id: "P1", name: "Soprano", included: true, gain: 1 },
      { id: "P2", name: "Alto", included: true, gain: 1 },
      { id: "P3", name: "Tenor", included: true, gain: 1 },
      { id: "P4", name: "Bass", included: true, gain: 1 },
    ]);
    for (const part of synth?.data.parts as readonly Record<string, unknown>[]) {
      expect(Object.keys(part).sort()).toEqual(["gain", "id", "included", "name"]);
    }
  });

  it("mints the server preview as JPEG", async () => {
    const host = new FakeStudioHost();
    const outcome = await host.invoke({ server: "omr-mcp", tool: "get_source_preview", args: { job_id: "job-1", page: 1 } });
    expect(outcome.ok && outcome.references[0]?.mediaType).toBe("image/jpeg");
  });

  it("never contain a local path", () => {
    for (const fixture of STUDIO_FIXTURES) expect(leaksLocalPath(fixture), fixture.id).toBe(false);
    expect(leaksLocalPath(ASSISTANT_FIXTURES)).toBe(false);
  });

  it("propose only actions the capability map knows", () => {
    for (const reply of Object.values(ASSISTANT_FIXTURES)) {
      for (const proposal of reply.proposals) {
        for (const step of proposal.actions) expect(
          outcomeOf(step.action, "variant" in step ? step.variant : undefined),
          `${proposal.id} → ${step.action}`,
        ).toBeDefined();
      }
    }
  });

  it("are frozen so a test cannot change them for the next one", () => {
    const fixture = fixtureFor("synth-mcp", "synthesize");
    expect(Object.isFrozen(fixture)).toBe(true);
    expect(Object.isFrozen(fixture?.data)).toBe(true);
  });
});
