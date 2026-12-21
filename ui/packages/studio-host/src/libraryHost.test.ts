// The Studio library through the local host: scores kept between runs (library.ts). Two hosts over
// the same library folder stand in for a stop and a restart.

import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { StudioReference } from "@sheet-music-mcp/ui-kit/studio/references";
import type { ServerId } from "@sheet-music-mcp/ui-kit/studio/serverInventory";
import type { ServerConnection, ToolCallResult } from "./connection.ts";
import { LocalStudioHost } from "./host.ts";
import { ScoreLibrary } from "./library.ts";
import { LIBRARY_LOCK, type LockOptions } from "./libraryLock.ts";
import { ServerPool } from "./pool.ts";
import { ReferenceStore } from "./referenceStore.ts";

const SCORE = '<?xml version="1.0"?><score-partwise version="4.0"><part-list/></score-partwise>';
const EDITED = '<?xml version="1.0"?><score-partwise version="4.0"><part-list/><!-- edited --></score-partwise>';
const WAV = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(100, 1)]);
const ABC = "X:1\nK:C\nC D E F|]\n";

const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

function temporary(prefix: string): string {
  const folder = mkdtempSync(join(tmpdir(), prefix));
  folders.push(folder);
  return folder;
}

type Answer = (args: Record<string, unknown>) => ToolCallResult;

const ANSWERS: Partial<Record<ServerId, Record<string, Answer>>> = {
  "musicxml-abc-mcp": {
    apply_abc_edit: () => ({ content: [{ type: "text", text: JSON.stringify({ musicxml: EDITED, part: "P1" }) }], structuredContent: { part: "P1", delivery: "inline" } }),
  },
  "synth-mcp": {
    synthesize: () => ({ structuredContent: { audio_id: "server-audio-1", byte_length: WAV.length } }),
    read_audio_chunk: (args) => ({
      structuredContent: { artifact_id: args.audio_id, offset: 0, length: WAV.length, byte_length: WAV.length, eof: true, data_b64: WAV.toString("base64") },
    }),
  },
  "render-mcp": {
    render_page_svg: (args) => ({ structuredContent: { svg: "<svg/>", page: 1, page_count: 1, seen: args.musicxml } }),
  },
};

function connection(server: ServerId): ServerConnection {
  const answers = ANSWERS[server] ?? {};
  return {
    pid: undefined,
    closed: new Promise(() => {}),
    listTools: async () => ["health_check", ...Object.keys(answers)],
    callTool: async (name, args) => {
      const answer = answers[name];
      if (answer === undefined) throw new Error(`no answer for ${name}`);
      return answer(args);
    },
    close: async () => {},
  };
}

/** One run of the host: its own run folder, and the library folder when one is given. */
function run(libraryFolder: string | undefined, maxTotalBytes?: number, lock?: LockOptions): { host: LocalStudioHost; runFolder: string; store: ReferenceStore } {
  const runFolder = temporary("studio-library-run-");
  const store = ReferenceStore.create(runFolder);
  // Each server's launch names it, so the stub connection answers as that server.
  const pool = new ServerPool({ resolve: (id) => ({ command: id, args: [], env: {} }), connect: async (spec) => connection(spec.command as ServerId) });
  const opened = libraryFolder === undefined ? undefined : ScoreLibrary.open(libraryFolder, { maxItemBytes: 16 * 1024 * 1024, ...(maxTotalBytes === undefined ? {} : { maxTotalBytes }), ...(lock === undefined ? {} : { lock }) });
  const host = new LocalStudioHost({
    pool,
    store,
    ...(opened?.library === undefined ? {} : { library: opened.library }),
    ...(opened?.unavailable === "in_use" ? { libraryUnavailable: "in_use" as const } : {}),
  });
  return { host, runFolder, store };
}

async function upload(host: LocalStudioHost, name = "Ave verum.musicxml", text = SCORE): Promise<StudioReference> {
  const outcome = await host.importUpload({ kind: "score", name, bytes: Buffer.from(text) });
  if (!outcome.ok) throw new Error(outcome.error.error);
  return outcome.references[0]!;
}

async function edit(host: LocalStudioHost, score: StudioReference): Promise<StudioReference> {
  const outcome = await host.invoke({ server: "musicxml-abc-mcp", tool: "apply_abc_edit", args: { part: "P1", measures: [1, 1], abc: ABC }, refs: { musicxml: score }, parent: score });
  if (!outcome.ok) throw new Error(outcome.error.error);
  return outcome.references[0]!;
}

async function listed(host: LocalStudioHost) {
  const listing = await host.listLibrary();
  if (!listing.ok || !listing.available) throw new Error("no library");
  return listing;
}

describe("the Studio library through the local host", () => {
  it("finds uploaded and edited scores again in a new run over the same library, under the same ids", async () => {
    const library = temporary("studio-library-");
    const first = run(library);
    const score = await upload(first.host);
    const edited = await edit(first.host, score);
    await first.host.stop();

    const second = run(library);
    const listing = await listed(second.host);
    expect(listing.items.map((item) => item.reference)).toEqual([edited, score]);
    expect(listing.items[0]).toMatchObject({ sizeBytes: EDITED.length, createdAt: expect.stringMatching(/^\d{4}-\d\d-\d\dT/) });
    expect(listing).toMatchObject({ usedBytes: SCORE.length + EDITED.length, capBytes: 2 * 1024 * 1024 * 1024, full: false });
    expect(await second.host.read(score)).toMatchObject({ ok: true, content: { encoding: "text", text: SCORE } });
    // A kept score works as any reference: View renders it, and the older version stays stale.
    const rendered = await second.host.invoke({ server: "render-mcp", tool: "render_page_svg", refs: { musicxml: edited }, args: { page: 1, width_px: 800, zoom: 1 } });
    expect(rendered).toMatchObject({
      ok: true,
      data: { seen: EDITED },
    });
    expect(await second.host.invoke({ server: "musicxml-abc-mcp", tool: "apply_abc_edit", args: { part: "P1", measures: [1, 1], abc: ABC }, refs: { musicxml: score }, parent: score })).toMatchObject({
      ok: false,
      error: { code: "STALE_REFERENCE" },
    });
    // Nothing of the library folder or the run folder reaches the page.
    const shown = JSON.stringify(listing);
    expect(shown).not.toContain(library);
    expect(shown).not.toContain(second.runFolder);
    expect(shown).not.toMatch(/[0-9a-f]{32}\.musicxml|index\.json/);
  });

  it("keeps scores only: audio, PDFs and previews are never kept", async () => {
    const library = temporary("studio-library-");
    const first = run(library);
    const score = await upload(first.host);
    const audio = await first.host.invoke({ server: "synth-mcp", tool: "synthesize", refs: { musicxml: score } });
    expect(audio).toMatchObject({ ok: true, references: [{ kind: "audio" }] });
    expect(await first.host.importUpload({ kind: "pdf", name: "a.pdf", bytes: Buffer.from("%PDF-1.7\n%%EOF\n") })).toMatchObject({ ok: true });
    await first.host.stop();
    const listing = await listed(run(library).host);
    expect(listing.items.map((item) => item.reference.kind)).toEqual(["score"]);
    expect(readdirSync(library).filter((name) => name.endsWith(".musicxml"))).toHaveLength(1);
  });

  it("keeps nothing over a library locked on another computer, and never names that computer", async () => {
    const library = temporary("studio-library-");
    const lockText = JSON.stringify({ format: "sheet-music-studio-library-lock", version: 1, pid: 2 ** 22 + 12_345, instance: "5".repeat(32), started: "2026-12-21T10:00:00.000Z", host: "rehearsal-room-pc" });
    writeFileSync(join(library, LIBRARY_LOCK), lockText, { mode: 0o600 });
    const here = run(library, undefined, { hostName: "choir-laptop", isRunning: () => false });
    const listing = await here.host.listLibrary();
    expect(listing).toEqual({ ok: true, available: false, reason: "in_use" });
    expect(JSON.stringify(listing)).not.toContain("rehearsal-room-pc");
    expect(JSON.stringify(listing)).not.toContain("choir-laptop");
    await here.host.stop();
    expect(readFileSync(join(library, LIBRARY_LOCK), "utf8")).toBe(lockText);
  });

  it("keeps nothing in a second host over a library another host holds, and says it is in use", async () => {
    const library = temporary("studio-library-");
    const first = run(library);
    const kept = await upload(first.host);
    const before = readdirSync(library).sort();
    const second = run(library);
    const listing = await second.host.listLibrary();
    expect(listing).toEqual({ ok: true, available: false, reason: "in_use" });
    // The second host works, but keeps nothing and says nothing of the folder or the lock.
    expect(await second.host.read(await upload(second.host, "Kyrie.musicxml"))).toMatchObject({ ok: true });
    expect(readdirSync(library).sort()).toEqual(before);
    expect(JSON.stringify(listing)).not.toMatch(/pid|instance|library\.lock/);
    expect(JSON.stringify(listing)).not.toContain(library);
    await second.host.stop();
    await first.host.stop();

    // Once the first host stopped, a new host gets the library and finds its score.
    const third = run(library);
    expect((await listed(third.host)).items.map((item) => item.reference.id)).toEqual([kept.id]);
    await third.host.stop();
  });

  it("answers that nothing is kept when the library is off", async () => {
    const { host } = run(undefined);
    await upload(host);
    expect(await host.listLibrary()).toEqual({ ok: true, available: false });
    expect(await host.deleteFromLibrary({ reference: await upload(host) })).toMatchObject({ ok: false, error: { code: "RESOURCE_NOT_FOUND" } });
  });

  it("deletes one version and keeps the others; a deleted or forged id is then not found", async () => {
    const library = temporary("studio-library-");
    const { host } = run(library);
    const score = await upload(host);
    const edited = await edit(host, score);
    const other = await upload(host, "Kyrie.musicxml");
    expect(await host.deleteFromLibrary({ reference: edited })).toEqual({ ok: true, removed: [edited.id] });
    expect(await host.read(edited)).toMatchObject({ ok: false, error: { code: "RESOURCE_NOT_FOUND" } });
    expect(await host.read(score)).toMatchObject({ ok: true });
    expect(await host.deleteFromLibrary({ reference: edited })).toMatchObject({ ok: false, error: { code: "RESOURCE_NOT_FOUND" } });
    for (const forged of [{ ...score, id: `ref-${"0".repeat(32)}` }, { ...score, version: 9 }, { ...score, kind: "audio" }, "ref-x", null]) {
      expect(await host.deleteFromLibrary({ reference: forged as StudioReference }), JSON.stringify(forged)).toMatchObject({ ok: false, error: { code: "RESOURCE_NOT_FOUND" } });
    }
    // With the newer version gone, the older one may be edited again.
    expect(await edit(host, score)).toMatchObject({ lineage: score.lineage, version: 2 });
    await host.stop();
    const again = run(library);
    expect((await listed(again.host)).items.map((item) => item.reference.label)).toEqual(["Ave verum", "Kyrie", "Ave verum"]);
    expect(await again.host.read(edited)).toMatchObject({ ok: false, error: { code: "RESOURCE_NOT_FOUND" } });
    expect(other.lineage).not.toBe(score.lineage);
  });

  it("deletes a whole lineage when asked", async () => {
    const library = temporary("studio-library-");
    const { host } = run(library);
    const score = await upload(host);
    const edited = await edit(host, score);
    const other = await upload(host, "Kyrie.musicxml");
    const outcome = await host.deleteFromLibrary({ reference: score, wholeLineage: true });
    expect(outcome.ok && [...outcome.removed].sort()).toEqual([score.id, edited.id].sort());
    await host.stop();
    expect((await listed(run(library).host)).items.map((item) => item.reference.id)).toEqual([other.id]);
  });

  it("refuses a new score when the library is full, with a clear message and no path, and keeps nothing of it", async () => {
    const library = temporary("studio-library-");
    const { host, store } = run(library, SCORE.length + 10);
    await upload(host);
    const refused = await host.importUpload({ kind: "score", name: "Kyrie.musicxml", bytes: Buffer.from(SCORE) });
    expect(refused).toMatchObject({ ok: false, error: { code: "FILE_TOO_LARGE", error: expect.stringMatching(/library is full/i), hint: expect.stringMatching(/delete/i) } });
    if (!refused.ok) expect(JSON.stringify(refused)).not.toContain(library);
    expect(readdirSync(store.folder)).toHaveLength(1);
    expect(await listed(host)).toMatchObject({ full: true });
    // An edit's new version is refused the same way.
    const [kept] = (await listed(host)).items;
    expect(await host.invoke({ server: "musicxml-abc-mcp", tool: "apply_abc_edit", args: { part: "P1", measures: [1, 1], abc: ABC }, refs: { musicxml: kept!.reference }, parent: kept!.reference })).toMatchObject({
      ok: false,
      error: { code: "FILE_TOO_LARGE" },
    });
  });

  it("does not offer a kept score whose file was changed behind the host's back", async () => {
    const library = temporary("studio-library-");
    const { host } = run(library);
    await upload(host);
    const file = readdirSync(library).find((name) => name.endsWith(".musicxml"))!;
    rmSync(join(library, file));
    await host.stop();
    const again = run(library);
    expect((await listed(again.host)).items).toEqual([]);
  });
});
