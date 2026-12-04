import { describe, expect, it } from "vitest";
import type { AssistantProposal, ProposedAction } from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import { effectText, proposalCardModel } from "./proposalCard.ts";

const score = { id: "s1", lineage: "l1", version: "v1", kind: "score", label: "Ave verum" } as const;

function proposal(actions: ProposedAction[], expiresAt = "2026-12-03T14:05:00.000Z"): AssistantProposal {
  return {
    schemaVersion: 1,
    id: "p1",
    sessionId: "3f2c9a1e-0b6d-4c1a-9e57-1d2f3a4b5c6d",
    contextVersion: "ctx",
    score,
    title: "Focus the phrase",
    explanation: "Slow it down.",
    evidence: [score, { id: "r2", lineage: "l2", version: "v1", kind: "report", label: "Coach report" }],
    actions,
    requiredCapabilities: actions.map((a) => ({
      action: a.action,
      ...("variant" in a ? { variant: a.variant } : {}),
    })),
    expiresAt,
  } as unknown as AssistantProposal;
}

const tempo: ProposedAction = { action: "set_tempo", params: { factor: 0.65 } };
const loop: ProposedAction = { action: "set_loop", params: { enabled: true } };

describe("effectText", () => {
  it("describes every action kind in plain words without a trailing period", () => {
    expect(effectText(tempo)).toBe("Set tempo to 65 %");
    expect(effectText(loop)).toBe("Turn the practice loop on");
    expect(effectText({ action: "set_loop", params: { enabled: false } })).toBe("Turn the practice loop off");
    expect(effectText({ action: "set_playing", variant: "prepared", params: { playing: true } })).toBe("Start playback");
    expect(effectText({ action: "set_playing", variant: "prepared", params: { playing: false } })).toBe("Pause playback");
    expect(effectText({ action: "select_voice", params: { part: "P2" } })).toBe("Switch to part P2");
    expect(
      effectText({ action: "apply_edit", params: { part: "P2", measures: [2, 4], abc: "abc" } }),
    ).toBe("Edit part P2, bars 2 to 4");
    expect(effectText({ action: "prepare_export", variant: "musicxml", params: {} })).toBe("Prepare a MusicXML export");
    expect(effectText({ action: "prepare_export", variant: "pdf", params: {} })).toBe("Prepare a score-PDF export");
    expect(effectText({ action: "prepare_export", variant: "annotated", params: {} })).toBe(
      "Prepare an annotated-comparison export",
    );
    expect(effectText({ action: "prepare_export", variant: "audio", params: {} })).toBe("Prepare a practice-audio export");
    expect(effectText({ action: "download_export", params: {} })).toBe("Offer the prepared export for download");
  });
});

describe("proposalCardModel", () => {
  const model = proposalCardModel(proposal([tempo, loop]), { applied: false }, "en-GB");

  it("carries title, one effect line per action and the evidence line", () => {
    expect(model.title).toBe("Focus the phrase");
    expect(model.effects).toEqual(["Set tempo to 65 %", "Turn the practice loop on"]);
    expect(model.basedOn).toBe("Based on: Ave verum, Coach report");
  });

  it("moves session, capabilities and expiry into details", () => {
    expect(model.details.sessionId).toBe("3f2c9a1e-0b6d-4c1a-9e57-1d2f3a4b5c6d");
    expect(model.details.capabilities).toEqual(["set_tempo", "set_loop"]);
    const expected = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short" })
      .format(new Date("2026-12-03T14:05:00.000Z"));
    expect(model.details.expiresText).toBe(expected);
  });

  it("includes the variant in capability names", () => {
    const withVariant = proposalCardModel(
      proposal([{ action: "prepare_export", variant: "pdf", params: {} }]),
      { applied: false },
    );
    expect(withVariant.details.capabilities).toEqual(["prepare_export/pdf"]);
  });

  it("labels the card by state with the right plural", () => {
    expect(model.label).toBe("2 proposed changes");
    expect(proposalCardModel(proposal([tempo, loop]), { applied: true }).label).toBe("2 applied changes");
    expect(proposalCardModel(proposal([tempo]), { applied: false }).label).toBe("1 proposed change");
    expect(proposalCardModel(proposal([tempo]), { applied: true }).label).toBe("1 applied change");
  });
});
