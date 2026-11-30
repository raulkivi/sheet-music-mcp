import { readFileSync } from "node:fs";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FakeStudioHost } from "@sheet-music-mcp/ui-kit/studio/FakeStudioHost";
import {
  fixtureFor,
  type StudioFixture,
} from "@sheet-music-mcp/ui-kit/studio/fixtures";
import { StudioEditor, type StudioEditUi, type StudioEditView } from "./edit.ts";

const SCORE = readFileSync(
  new URL("../../test/fixtures/satb-4bars.musicxml", import.meta.url),
  "utf8",
);
const ORIGINAL = [
  "X:1",
  "T:Alto",
  "M:4/4",
  "L:1/4",
  "K:D",
  "A4 |",
  "B4 |",
  "c4 |",
  "d4 |",
].join("\n");
const PROPOSED = ORIGINAL.replace("B4", "G4").replace("d4", "e4");

class MemoryEditUi implements StudioEditUi {
  view: StudioEditView | undefined;
  renderEdit(view: StudioEditView): void {
    this.view = view;
  }
}

function fixture(
  tool: "musicxml_to_abc" | "validate_abc",
  data: Record<string, unknown>,
): StudioFixture {
  return {
    id: `test/musicxml-abc-mcp/${tool}`,
    server: "musicxml-abc-mcp",
    tool,
    data,
  };
}

function setup(
  valid = true,
  apply?: () => Promise<StudioFixture>,
) {
  const host = new FakeStudioHost({
    answers: {
      "musicxml-abc-mcp/musicxml_to_abc": fixture("musicxml_to_abc", {
        abc: ORIGINAL,
        parts_included: ["P2"],
        warnings: [],
      }),
      "musicxml-abc-mcp/validate_abc": fixture("validate_abc", {
        valid,
        errors: valid ? [] : ['Line 7: unexpected "?"'],
        warnings: [],
      }),
      ...(apply === undefined
        ? {}
        : { "musicxml-abc-mcp/apply_abc_edit": apply }),
    },
  });
  const parent = host.seed(
    "score",
    "Ave verum",
    { encoding: "text", text: SCORE },
  );
  const ui = new MemoryEditUi();
  return { editor: new StudioEditor(host, ui), host, parent, ui };
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((next) => {
    resolve = next;
  });
  return { promise, resolve };
}

afterEach(() => vi.useRealTimers());

describe("Studio score editor", () => {
  it("reuses hunk review and validates a partial acceptance through opaque references", async () => {
    vi.useFakeTimers();
    const { editor, host, parent, ui } = setup();
    await editor.load(parent, "P2", [1, 4]);

    editor.edit(PROPOSED);
    await vi.runAllTimersAsync();
    editor.toggleHunk(0);
    await vi.runAllTimersAsync();
    const outcome = await editor.acceptSelected(parent);

    expect(outcome.ok).toBe(true);
    expect(ui.view).toMatchObject({ canAccept: true });
    const call = host.calls.find((item) => item.target.endsWith("/apply_abc_edit"));
    expect(call).toMatchObject({
      refs: { musicxml: parent.id },
      args: {
        part: "P2",
        measures: [1, 4],
        abc: ORIGINAL.replace("d4", "e4"),
        return: "inline",
      },
    });
    expect(JSON.stringify(call)).not.toMatch(/musicxml_path|\/home\//);
    expect(outcome.ok && outcome.reference).toMatchObject({
      kind: "score",
      lineage: parent.lineage,
      version: 2,
      provenance: { parent: parent.id },
    });
    expect(host.reference(parent.id)).toEqual(parent);
  });

  it("blocks invalid edits before applying them", async () => {
    vi.useFakeTimers();
    const { editor, host, parent, ui } = setup(false);
    await editor.load(parent, "P2", [1, 4]);

    editor.setMode("full");
    editor.edit(`${PROPOSED}\n?`);
    await vi.runAllTimersAsync();
    const outcome = await editor.acceptSelected(parent);

    expect(outcome.ok).toBe(false);
    expect(ui.view).toMatchObject({
      mode: "full",
      validation: { status: "invalid" },
      canAccept: false,
    });
    expect(host.calls.some((item) => item.target.endsWith("/apply_abc_edit"))).toBe(false);
  });

  it("validates an exact assistant ABC proposal before creating a version", async () => {
    const { editor, host, parent, ui } = setup();

    const outcome = await editor.applyAssistantProposal(parent, {
      part: "P2",
      measures: [1, 4],
      abc: PROPOSED,
    });

    expect(outcome.ok).toBe(true);
    expect(ui.view).toMatchObject({ status: "accepted" });
    expect(host.calls.find((call) =>
      call.target.endsWith("/apply_abc_edit")
    )).toMatchObject({
      refs: { musicxml: parent.id },
      args: { part: "P2", measures: [1, 4], abc: PROPOSED, return: "inline" },
    });
  });

  it("restores the previous editor when an assistant edit is invalid", async () => {
    vi.useFakeTimers();
    const { editor, host, parent, ui } = setup(false);
    await editor.load(parent, "P2", [1, 4]);
    editor.edit(ORIGINAL);
    await vi.runAllTimersAsync();
    const before = ui.view;

    const outcome = await editor.applyAssistantProposal(parent, {
      part: "P2",
      measures: [1, 4],
      abc: `${PROPOSED}\n?`,
    });

    expect(outcome).toMatchObject({ ok: false, code: "INVALID_PARAMETER" });
    expect(ui.view).toEqual(before);
    expect(host.calls.some((call) =>
      call.target.endsWith("/apply_abc_edit")
    )).toBe(false);
  });

  it("rejects a stale parent without publishing a second version", async () => {
    vi.useFakeTimers();
    const { editor, host, parent } = setup();
    await editor.load(parent, "P2", [1, 4]);
    editor.edit(PROPOSED);
    await vi.runAllTimersAsync();
    expect((await editor.acceptSelected(parent)).ok).toBe(true);

    const staleEditor = new StudioEditor(host, new MemoryEditUi());
    await staleEditor.load(parent, "P2", [1, 4]);
    staleEditor.edit(PROPOSED);
    await vi.runAllTimersAsync();
    const outcome = await staleEditor.acceptSelected(parent);

    expect(outcome).toMatchObject({ ok: false, code: "STALE_REFERENCE" });
    expect(host.references().filter((reference) => reference.lineage === parent.lineage))
      .toHaveLength(2);
  });

  it("validates the exact merged text that full-text mode will accept", async () => {
    vi.useFakeTimers();
    const { editor, host, parent } = setup();
    await editor.load(parent, "P2", [1, 4]);

    editor.setMode("full");
    editor.edit(PROPOSED);
    await vi.runAllTimersAsync();
    editor.toggleHunk(0);
    await vi.runAllTimersAsync();
    const outcome = await editor.acceptSelected(parent);

    const validations = host.calls
      .filter((call) => call.target.endsWith("/validate_abc"))
      .map((call) => call.args?.abc);
    const merged = ORIGINAL.replace("d4", "e4");
    expect(validations.at(-1)).toBe(merged);
    expect(outcome.ok).toBe(true);
    expect(
      host.calls.find((call) => call.target.endsWith("/apply_abc_edit"))?.args?.abc,
    ).toBe(merged);
  });

  it("rejects acceptance when the active reference differs from the edit source", async () => {
    vi.useFakeTimers();
    const { editor, host, parent } = setup();
    const other = host.seed("score", "Other", { encoding: "text", text: SCORE });
    await editor.load(parent, "P2", [1, 4]);
    editor.edit(PROPOSED);
    await vi.runAllTimersAsync();

    const outcome = await editor.acceptSelected(other);

    expect(outcome).toMatchObject({ ok: false, code: "STALE_REFERENCE" });
    expect(host.calls.some((call) => call.target.endsWith("/apply_abc_edit"))).toBe(false);
  });

  it("invalidates the editor when an active score is cleared", async () => {
    vi.useFakeTimers();
    const { editor, parent, ui } = setup();
    await editor.load(parent, "P2", [1, 4]);
    editor.edit(PROPOSED);
    await vi.runAllTimersAsync();

    editor.reset();
    expect(ui.view).toMatchObject({
      text: "",
      status: "idle",
      canAccept: false,
    });
    const outcome = await editor.acceptSelected(parent);
    expect(outcome).toMatchObject({ ok: false, code: "INVALID_PARAMETER" });
  });

  it.each(["text", "hunk"] as const)(
    "cancels a pending acceptance when a newer %s edit is made",
    async (kind) => {
      vi.useFakeTimers();
      const pending = deferred<StudioFixture>();
      const { editor, host, parent, ui } = setup(true, () => pending.promise);
      await editor.load(parent, "P2", [1, 4]);
      editor.setMode("full");
      editor.edit(PROPOSED);
      await vi.runAllTimersAsync();

      const accepting = editor.acceptSelected(parent);
      await Promise.resolve();
      expect(ui.view).toMatchObject({
        status: "working",
        canAccept: false,
      });
      if (kind === "text") {
        editor.edit(PROPOSED.replace("G4", "F4"));
      } else {
        editor.toggleHunk(0);
      }
      expect(ui.view).toMatchObject({
        status: "ready",
        validation: { status: "pending" },
        canAccept: false,
      });

      pending.resolve(fixtureFor(
        "musicxml-abc-mcp",
        "apply_abc_edit",
      )!);
      const outcome = await accepting;

      expect(outcome).toMatchObject({ ok: false, code: "CANCELED" });
      expect(ui.view?.status).toBe("ready");
      expect(host.calls.find((call) =>
        call.target.endsWith("/apply_abc_edit")
      )).toMatchObject({ outcome: "canceled" });
      expect(host.references()).toEqual([parent]);
    },
  );

  it("rejects a late accepted result when the host ignores cancellation", async () => {
    vi.useFakeTimers();
    const pending = deferred<StudioFixture>();
    const { editor, host, parent, ui } = setup(true, () => pending.promise);
    const invoke = host.invoke.bind(host);
    host.invoke = (request, options = {}) =>
      invoke(
        request,
        request.tool === "apply_abc_edit" ? {} : options,
      );
    await editor.load(parent, "P2", [1, 4]);
    editor.edit(PROPOSED);
    await vi.runAllTimersAsync();

    const accepting = editor.acceptSelected(parent);
    await Promise.resolve();
    editor.edit(PROPOSED.replace("G4", "F4"));
    pending.resolve(fixtureFor(
      "musicxml-abc-mcp",
      "apply_abc_edit",
    )!);
    const outcome = await accepting;

    expect(outcome).toMatchObject({ ok: false, code: "CANCELED" });
    expect(ui.view?.status).toBe("ready");
    expect(host.calls.find((call) =>
      call.target.endsWith("/apply_abc_edit")
    )).toMatchObject({ outcome: "succeeded" });
    expect(host.references()).toHaveLength(2);
  });
});
