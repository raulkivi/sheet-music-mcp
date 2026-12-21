import { describe, expect, it } from "vitest";
import type { StudioReference } from "@sheet-music-mcp/ui-kit/studio/references";
import type { LibraryDeleteOutcome, LibraryDeleteRequest, LibraryListing, StudioLibrary } from "@sheet-music-mcp/ui-kit/studio/StudioLibrary";
import { byteText, KeptScores, keptDate, type KeptScoresControls, type KeptScoresView, type KeptScoresShown } from "./hostLibrary.ts";

function score(id: string, lineage: string, version: number, label = "Ave verum"): StudioReference {
  return { id, kind: "score", lineage, version, mediaType: "application/vnd.recordare.musicxml+xml", provenance: { origin: "host" }, label };
}

const A1 = score("ref-a1", "lin-a", 1);
const A2 = score("ref-a2", "lin-a", 2);
const B1 = score("ref-b1", "lin-b", 1, "Locus iste");

class FakeLibrary implements StudioLibrary {
  items = [A2, A1, B1];
  full = false;
  deletes: LibraryDeleteRequest[] = [];
  failList = false;

  async listLibrary(): Promise<LibraryListing> {
    if (this.failList) throw new Error("socket closed at /home/me");
    return {
      ok: true,
      available: true,
      items: this.items.map((reference) => ({ reference, createdAt: "2026-12-21T09:05:00.000Z", sizeBytes: 2048 })),
      usedBytes: 3 * 1024 * 1024,
      capBytes: 2 * 1024 * 1024 * 1024,
      full: this.full,
    };
  }

  async deleteFromLibrary(request: LibraryDeleteRequest): Promise<LibraryDeleteOutcome> {
    this.deletes.push(request);
    const gone = this.items.filter((item) => (request.wholeLineage ? item.lineage === request.reference.lineage : item.id === request.reference.id));
    if (gone.length === 0) return { ok: false, error: { error: "This score is not in the Studio library.", code: "RESOURCE_NOT_FOUND", recoverable: true } };
    this.items = this.items.filter((item) => !gone.includes(item));
    return { ok: true, removed: gone.map(({ id }) => id) };
  }
}

class FakeView implements KeptScoresView {
  controls: KeptScoresControls | undefined;
  shown: KeptScoresShown | undefined;
  hidden = false;
  notices: string[] = [];
  statuses: string[] = [];
  bind(controls: KeptScoresControls): void {
    this.controls = controls;
  }
  show(shown: KeptScoresShown): void {
    this.shown = shown;
  }
  hide(): void {
    this.hidden = true;
  }
  notKept(notice: string): void {
    this.notices.push(notice);
  }
  status(message: string): void {
    this.statuses.push(message);
  }
}

class FakeShell {
  added: string[] = [];
  opened: string[] = [];
  forgotten: string[][] = [];
  addKeptScores(references: readonly StudioReference[]) {
    this.added.push(...references.map(({ id }) => id));
  }
  async openKeptScore(reference: StudioReference) {
    this.opened.push(reference.id);
  }
  async forgetScores(ids: readonly string[]) {
    this.forgotten.push([...ids]);
  }
}

function setup(confirmed = true) {
  const library = new FakeLibrary();
  const view = new FakeView();
  const shell = new FakeShell();
  const questions: string[] = [];
  const kept = new KeptScores(library, view, shell, (question) => (questions.push(question), confirmed));
  return { library, view, shell, kept, questions };
}

describe("KeptScores", () => {
  it("lists kept scores with label, version and date, and adds them to the page's score list", async () => {
    const { view, shell, kept } = setup();
    await kept.start();
    expect(shell.added).toEqual(["ref-a2", "ref-a1", "ref-b1"]);
    expect(view.shown?.rows.map(({ id, title, lineageSize }) => ({ id, title, lineageSize }))).toEqual([
      { id: "ref-a2", title: "Ave verum (version 2)", lineageSize: 2 },
      { id: "ref-a1", title: "Ave verum (version 1)", lineageSize: 2 },
      { id: "ref-b1", title: "Locus iste (version 1)", lineageSize: 1 },
    ]);
    expect(view.shown?.rows[0]!.date).toBe(keptDate("2026-12-21T09:05:00.000Z"));
    expect(view.shown?.usage).toBe("3 MiB of 2 GiB used.");
    expect(view.shown?.full).toBe(false);
    expect(view.hidden).toBe(false);
  });

  it("stays hidden when the host keeps nothing between runs", async () => {
    const { view, shell } = setup();
    const kept = new KeptScores({ listLibrary: async () => ({ ok: true, available: false }), deleteFromLibrary: async () => ({ ok: true, removed: [] }) }, view, shell, () => true);
    await kept.start();
    expect(view.hidden).toBe(true);
    expect(view.notices).toEqual([]);
    expect(view.shown).toBeUndefined();
    expect(shell.added).toEqual([]);
  });

  it("says that another Studio is using the library and this session's scores are not kept", async () => {
    const { view, shell } = setup();
    const kept = new KeptScores(
      { listLibrary: async () => ({ ok: true, available: false, reason: "in_use" }), deleteFromLibrary: async () => ({ ok: true, removed: [] }) },
      view,
      shell,
      () => true,
    );
    await kept.start();
    expect(view.hidden).toBe(false);
    expect(view.shown).toBeUndefined();
    expect(view.notices).toEqual([
      "Another Studio on this computer is using the library, so scores from this session are not kept. To keep scores, close the other Studio and start this one again.",
    ]);
    expect(shell.added).toEqual([]);
  });

  it("says when the library is full", async () => {
    const { library, view, kept } = setup();
    library.full = true;
    await kept.start();
    expect(view.shown?.full).toBe(true);
    expect(view.shown?.fullMessage).toMatch(/full.*Delete scores you no longer need/);
  });

  it("opens a kept score through the shell", async () => {
    const { view, shell, kept } = setup();
    await kept.start();
    await view.controls!.open("ref-a1");
    expect(shell.opened).toEqual(["ref-a1"]);
    await view.controls!.open("ref-unknown");
    expect(shell.opened).toEqual(["ref-a1"]);
    expect(view.statuses.at(-1)).toMatch(/no longer in the library/);
  });

  it("deletes one version after confirming, keeping the other versions", async () => {
    const { library, view, shell, kept, questions } = setup();
    await kept.start();
    await view.controls!.remove("ref-a1", false);
    expect(questions).toEqual(['Delete "Ave verum (version 1)" from the library? This cannot be undone.']);
    expect(library.deletes).toEqual([{ reference: A1, wholeLineage: false }]);
    expect(shell.forgotten).toEqual([["ref-a1"]]);
    expect(view.shown?.rows.map(({ id }) => id)).toEqual(["ref-a2", "ref-b1"]);
    expect(view.statuses.at(-1)).toBe("Deleted 1 score from the library.");
  });

  it("deletes every version of a score when asked", async () => {
    const { library, view, shell, kept, questions } = setup();
    await kept.start();
    await view.controls!.remove("ref-a2", true);
    expect(questions[0]).toBe('Delete all 2 versions of "Ave verum" from the library? This cannot be undone.');
    expect(library.deletes).toEqual([{ reference: A2, wholeLineage: true }]);
    expect(shell.forgotten).toEqual([["ref-a2", "ref-a1"]]);
    expect(view.statuses.at(-1)).toBe("Deleted 2 scores from the library.");
  });

  it("deletes nothing when the singer says no, and shows a host refusal", async () => {
    const { library, view, kept } = setup(false);
    await kept.start();
    await view.controls!.remove("ref-a1", false);
    expect(library.deletes).toEqual([]);

    const yes = setup();
    await yes.kept.start();
    yes.library.items = [];
    await yes.view.controls!.remove("ref-a1", false);
    expect(yes.view.statuses.at(-1)).toBe("This score is not in the Studio library.");
    expect(yes.shell.forgotten).toEqual([]);
  });

  it("shows a fixed message when the host cannot be reached, never the error text", async () => {
    const { library, view, kept } = setup();
    library.failList = true;
    await kept.start();
    expect(view.statuses.at(-1)).toBe("The Studio library could not be read. Try again.");
    expect(view.statuses.join(" ")).not.toContain("/home/me");
  });
});

describe("byteText and keptDate", () => {
  it("formats sizes and local dates", () => {
    expect(byteText(512)).toBe("512 bytes");
    expect(byteText(2048)).toBe("2 KiB");
    expect(byteText(3 * 1024 * 1024 + 5)).toBe("3 MiB");
    expect(byteText(2 * 1024 * 1024 * 1024)).toBe("2 GiB");
    expect(byteText(1536 * 1024 * 1024)).toBe("1.5 GiB");
    expect(keptDate("2026-12-21T09:05:00.000Z")).toMatch(/^2026-12-2[01] \d\d:\d\d$/);
    expect(keptDate("not a date")).toBe("");
  });
});
