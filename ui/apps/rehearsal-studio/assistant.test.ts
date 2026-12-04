import { describe, expect, it } from "vitest";
import { FakeStudioHost } from "@sheet-music-mcp/ui-kit/studio/FakeStudioHost";
import type {
  AssistantProposal,
  CapabilitySnapshot,
} from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import type { StudioReference } from "@sheet-music-mcp/ui-kit/studio/references";
import {
  describeAssistantAction,
  readAssistantReply,
  validateAssistantProposal,
  type AssistantValidationContext,
} from "./assistant.ts";

const SESSION = "studio-test-session";
const CONTEXT = "studio-context-v1";

async function context(
  score: StudioReference,
  overrides: Partial<AssistantValidationContext> = {},
): Promise<AssistantValidationContext> {
  const host = new FakeStudioHost();
  const capabilities = await host.discover();
  return {
    activeScore: score,
    counterpart: undefined,
    capabilities,
    contextVersion: CONTEXT,
    sessionId: SESSION,
    evidence: [score],
    partIds: ["P1", "P2", "P3", "P4"],
    practicePrepared: true,
    now: Date.parse("2026-11-30T12:00:00.000Z"),
    ...overrides,
  };
}

function proposal(
  score: StudioReference,
  actions: AssistantProposal["actions"] = [
    { action: "set_tempo", params: { factor: 0.8 } },
  ],
): AssistantProposal {
  return {
    schemaVersion: 1,
    id: "proposal-1",
    sessionId: SESSION,
    contextVersion: CONTEXT,
    score,
    title: "Practice more slowly",
    explanation: "Reduce the tempo before rehearsing the phrase.",
    evidence: [score],
    actions,
    requiredCapabilities: actions.map((action) => ({
      action: action.action,
      ...("variant" in action ? { variant: action.variant } : {}),
    })),
    expiresAt: "2026-11-30T12:05:00.000Z",
  };
}

describe("assistant proposal schema", () => {
  it("reads a strict, bounded reply and rejects unknown fields", () => {
    const score = new FakeStudioHost().seed("score", "Ave verum");
    const valid = readAssistantReply({
      reply: "Try this phrase slowly.",
      proposals: [proposal(score)],
    });
    expect(valid.ok).toBe(true);

    const malformed = readAssistantReply({
      reply: "Try this.",
      proposals: [{ ...proposal(score), server: "synth-mcp" }],
    });
    expect(malformed).toMatchObject({ ok: false, code: "MALFORMED_PROPOSAL" });
  });

  it("rejects unknown actions instead of guessing a server operation", () => {
    const score = new FakeStudioHost().seed("score", "Ave verum");
    const malformed = readAssistantReply({
      reply: "Try this.",
      proposals: [{
        ...proposal(score),
        actions: [{ action: "run_shell", params: {} }],
      }],
    });
    expect(malformed).toMatchObject({ ok: false, code: "UNKNOWN_ACTION" });
  });

  it.each([
    { extra: true },
    { params: undefined },
    { params: { target: "desktop" } },
    { variant: "pdf", params: {} },
  ])("rejects a malformed download_export action: %j", (patch) => {
    const score = new FakeStudioHost().seed("score", "Ave verum");
    const candidate = { action: "download_export", params: {}, ...patch };
    const malformed = readAssistantReply({
      reply: "Download this export.",
      proposals: [{
        ...proposal(score),
        actions: [candidate],
      }],
    });

    expect(malformed).toMatchObject({ ok: false, code: "MALFORMED_PROPOSAL" });
  });

  it.each([
    ["expired", { expiresAt: "2026-11-30T11:59:59.000Z" }, "EXPIRED_PROPOSAL"],
    ["wrong session", { sessionId: "another-session" }, "SESSION_MISMATCH"],
    ["wrong context", { contextVersion: "studio-context-v0" }, "STALE_CONTEXT"],
    ["wrong score", { score: { ...new FakeStudioHost().seed("score"), id: "other" } }, "SCORE_MISMATCH"],
  ] as const)("rejects a %s proposal", async (_label, patch, code) => {
    const score = new FakeStudioHost().seed("score", "Ave verum");
    const parsed = readAssistantReply({
      reply: "Try this.",
      proposals: [{ ...proposal(score), ...patch }],
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;

    expect(validateAssistantProposal(parsed.proposals[0]!, await context(score))).toMatchObject({
      ok: false,
      code,
    });
  });

  it("validates every required action against the active capability snapshot", async () => {
    const score = new FakeStudioHost().seed("score", "Ave verum");
    const parsed = readAssistantReply({
      reply: "Export a practice track.",
      proposals: [proposal(score, [{
        action: "prepare_export",
        variant: "audio",
        params: {},
      }])],
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const capabilities = await new FakeStudioHost({
      servers: { "synth-mcp": { availability: "unreachable" } },
    }).discover();

    expect(validateAssistantProposal(parsed.proposals[0]!, await context(score, {
      capabilities,
    }))).toMatchObject({ ok: false, code: "CAPABILITY_UNAVAILABLE" });
  });

  it.each(["musicxml_to_abc", "validate_abc", "apply_abc_edit"] as const)(
    "preflights apply_edit against %s",
    async (missing) => {
      const score = new FakeStudioHost().seed("score", "Ave verum");
      const parsed = readAssistantReply({
        reply: "Correct this phrase.",
        proposals: [proposal(score, [{
          action: "apply_edit",
          params: {
            part: "P2",
            measures: [2, 2],
            abc: "A2 B2|",
          },
        }])],
      });
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;
      const host = new FakeStudioHost();
      const available = (await host.discover()).servers["musicxml-abc-mcp"].tools;
      const capabilities = await new FakeStudioHost({
        servers: {
          "musicxml-abc-mcp": {
            tools: available.filter((tool) => tool !== missing),
          },
        },
      }).discover();

      expect(validateAssistantProposal(
        parsed.proposals[0]!,
        await context(score, { capabilities }),
      )).toMatchObject({
        ok: false,
        code: "CAPABILITY_UNAVAILABLE",
        reason: { code: "TOOL_UNAVAILABLE", tool: missing },
      });
    },
  );

  it("requires exact known evidence and score-local parts", async () => {
    const score = new FakeStudioHost().seed("score", "Ave verum");
    const parsed = readAssistantReply({
      reply: "Select the tenor.",
      proposals: [proposal(score, [{
        action: "select_voice",
        params: { part: "missing-part" },
      }])],
    });
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const other = new FakeStudioHost().seed("score", "Other");

    expect(validateAssistantProposal(parsed.proposals[0]!, await context(score))).toMatchObject({
      ok: false,
      code: "UNKNOWN_PART",
    });
    expect(validateAssistantProposal(proposal(score), await context(score, {
      evidence: [score, other],
    }))).toMatchObject({ ok: true });
  });

  it("requires one download_export after preparation and rejects later actions", async () => {
    const score = new FakeStudioHost().seed("score", "Ave verum");
    const validationContext = await context(score);
    const prepare = {
      action: "prepare_export",
      variant: "pdf",
      params: {},
    } as const;
    const download = { action: "download_export", params: {} } as const;
    const tempo = { action: "set_tempo", params: { factor: 0.8 } } as const;

    expect(validateAssistantProposal(
      proposal(score, [prepare, download]),
      validationContext,
    )).toEqual({ ok: true });
    for (const actions of [
      [download],
      [download, prepare],
      [prepare, tempo, download],
      [prepare, download, tempo],
      [prepare, download, download],
    ]) {
      expect(validateAssistantProposal(
        proposal(score, actions),
        validationContext,
      )).toMatchObject({ ok: false, code: "INVALID_ACTION" });
    }
  });

  it.each(["pdf", "musicxml", "annotated", "audio"] as const)(
    "validates immediate %s preparation before download",
    async (variant) => {
      const score = new FakeStudioHost().seed("score", "Ave verum");
      const counterpart = new FakeStudioHost().seed("score", "Comparison");
      const prepare = {
        action: "prepare_export",
        variant,
        params: {},
      } as const;
      const download = { action: "download_export", params: {} } as const;
      const validationContext = await context(score, { counterpart });

      expect(validateAssistantProposal(
        proposal(score, [prepare, download]),
        validationContext,
      )).toEqual({ ok: true });
      expect(validateAssistantProposal(
        proposal(score, [
          prepare,
          { action: "set_tempo", params: { factor: 0.8 } },
          download,
        ]),
        validationContext,
      )).toMatchObject({ ok: false, code: "INVALID_ACTION" });
    },
  );

  it("describes exact action effects for the confirmation dialog", () => {
    const score = new FakeStudioHost().seed("score", "Ave verum");
    const actions = proposal(score, [
      { action: "set_playing", variant: "prepared", params: { playing: true } },
      { action: "set_tempo", params: { factor: 0.65 } },
      { action: "select_voice", params: { part: "P2" } },
      {
        action: "apply_edit",
        params: { part: "P2", measures: [19, 22], abc: "A2 B2|c2 d2|\n" },
      },
      { action: "prepare_export", variant: "audio", params: {} },
      { action: "download_export", params: {} },
    ]).actions;

    expect(actions.map(describeAssistantAction)).toEqual([
      "Start playback.",
      "Set practice tempo to 65 %.",
      "Select score part P2 and prepare a new practice track.",
      expect.stringContaining("Apply these ABC changes to P2, bars 19–22:"),
      "Prepare a practice-audio export.",
      "Offer the prepared export to the user for download.",
    ]);
  });
});
