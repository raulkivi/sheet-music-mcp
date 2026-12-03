import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FakeStudioHost } from "@sheet-music-mcp/ui-kit/studio/FakeStudioHost";
import { clampPage } from "@sheet-music-mcp/ui-kit/score/paging";
import {
  RendererUnavailable,
  ScoreLoadError,
  type RendererEngine,
  type RendererFactory,
  type ScoreRenderer,
} from "@sheet-music-mcp/ui-kit/score/ScoreRenderer";
import type { StudioReference } from "@sheet-music-mcp/ui-kit/studio/references";
import {
  SCORE_VIEW_NOTICES,
  StudioScoreController,
  type StudioScoreUi,
} from "./score.ts";

const SATB = readFileSync(
  new URL("../../test/fixtures/satb-4bars.musicxml", import.meta.url),
  "utf8",
);

class FakeRenderer implements ScoreRenderer {
  engine: RendererEngine = "wasm";
  pageLabel = "page";
  loaded: string | undefined;
  zoomFactor = 1;
  failLoad = false;
  failPage = false;

  async load(xml: string): Promise<void> {
    if (this.failLoad) throw new ScoreLoadError("Unreadable score.");
    this.loaded = xml;
  }

  layout(): void {}

  zoom(factor: number): void {
    this.zoomFactor = factor;
  }

  async page(page: number) {
    if (this.failPage) throw new RendererUnavailable("Page unavailable.");
    const shown = clampPage(page, 3);
    return {
      svg: `<svg data-renderer="${this.pageLabel}" data-page="${shown}"/>`,
      page: shown,
      pageCount: 3,
    };
  }
}

class MemoryScoreUi implements StudioScoreUi {
  page: { svg: string; page: number; pageCount: number } | undefined;
  notice: string | undefined;
  engine: RendererEngine | undefined;
  zoom = 1;
  parts: { id: string; name: string }[] = [];
  part: string | null = null;
  status: string | undefined;
  width = 800;

  showScorePage(svg: string, page: number, pageCount: number): void {
    this.page = { svg, page, pageCount };
    this.notice = undefined;
  }
  showScoreNotice(text: string): void {
    this.notice = text;
    this.page = undefined;
  }
  showScoreZoom(factor: number): void {
    this.zoom = factor;
  }
  showScoreEngine(engine: RendererEngine): void {
    this.engine = engine;
  }
  showScoreParts(parts: { id: string; name: string }[], selected: string | null): void {
    this.parts = parts;
    this.part = selected;
  }
  showScoreStatus(text: string): void {
    this.status = text;
  }
  scoreContainerWidth(): number {
    return this.width;
  }
}

function setup(
  reference?: StudioReference,
  renderers: readonly RendererFactory[] = [async () => new FakeRenderer()],
) {
  const host = new FakeStudioHost();
  const score = reference ?? host.seed("score", "Choir work", { encoding: "text", text: SATB });
  const ui = new MemoryScoreUi();
  const controller = new StudioScoreController(host, renderers, ui);
  return { host, score, ui, controller };
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((next, fail) => {
    resolve = next;
    reject = fail;
  });
  return { promise, reject, resolve };
}

describe("Studio score viewer controller", () => {
  it("renders an opaque score reference with paging, zoom and part filtering", async () => {
    const renderer = new FakeRenderer();
    const { score, ui, controller } = setup(undefined, [async () => renderer]);

    expect(await controller.open(score)).toBe(true);
    await controller.idle();
    expect(ui.page).toMatchObject({ page: 1, pageCount: 3 });
    expect(ui.parts.map((part) => part.name)).toEqual(["Soprano", "Alto", "Tenor", "Bass"]);

    controller.next();
    controller.zoomIn();
    controller.setPartFilter("P2");
    await controller.idle();

    expect(ui.page).toMatchObject({ page: 2 });
    expect(ui.zoom).toBe(1.25);
    expect(renderer.loaded).toContain('<part id="P2">');
    expect(renderer.loaded).not.toContain('<part id="P1">');
    expect(controller.selectedPart()).toBe("P2");
  });

  it("outlines the opened score for the context bar", async () => {
    const renderer = new FakeRenderer();
    const { score, controller } = setup(undefined, [async () => renderer]);

    expect(controller.outline()).toBeUndefined();
    await controller.open(score);
    expect(controller.outline()).toEqual({
      parts: [
        { id: "P1", name: "Soprano" },
        { id: "P2", name: "Alto" },
        { id: "P3", name: "Tenor" },
        { id: "P4", name: "Bass" },
      ],
      bars: [1, 4],
    });
  });

  it("restores a preserved part when reopening the same score", async () => {
    const renderer = new FakeRenderer();
    const { score, ui, controller } = setup(undefined, [async () => renderer]);

    await controller.open(score, "P3");
    await controller.idle();

    expect(ui.part).toBe("P3");
    expect(renderer.loaded).toContain('<part id="P3">');
    expect(renderer.loaded).not.toContain('<part id="P2">');
  });

  it("falls back to the next renderer without nesting the Score Viewer", async () => {
    const fallback = new FakeRenderer();
    fallback.engine = "server";
    const { score, ui, controller } = setup(undefined, [
      async () => {
        throw new WebAssembly.CompileError("WebAssembly is blocked.");
      },
      async () => fallback,
    ]);

    await controller.open(score);
    await controller.idle();

    expect(ui.engine).toBe("server");
    expect(ui.page?.page).toBe(1);
  });

  it("reports a failed or stale host reference without simulating rendered success", async () => {
    const { host, score, ui, controller } = setup();
    host.read = async () => ({
      ok: false,
      error: {
        code: "STALE_REFERENCE",
        error: "This score version has expired.",
        recoverable: true,
      },
    });

    expect(await controller.open(score)).toBe(false);
    expect(ui.notice).toContain("STALE_REFERENCE");
    expect(ui.page).toBeUndefined();
  });

  it("reports failed rendering and a later failed page", async () => {
    const blocked = setup(undefined, [
      async () => {
        throw new RendererUnavailable("No renderer.");
      },
    ]);
    expect(await blocked.controller.open(blocked.score)).toBe(false);
    expect(blocked.ui.notice).toBe(SCORE_VIEW_NOTICES.engineBlocked);

    const renderer = new FakeRenderer();
    const paged = setup(undefined, [async () => renderer]);
    await paged.controller.open(paged.score);
    await paged.controller.idle();
    renderer.failPage = true;
    paged.controller.next();
    await paged.controller.idle();
    expect(paged.ui.notice).toBe(SCORE_VIEW_NOTICES.pageFailed);
  });

  it("does not let a late renderer install, render or overwrite a newer score", async () => {
    const host = new FakeStudioHost();
    const scoreA = host.seed("score", "Score A", { encoding: "text", text: SATB });
    const scoreB = host.seed("score", "Score B", {
      encoding: "text",
      text: SATB.replaceAll("Soprano", "Cantus"),
    });
    const first = deferred<FakeRenderer>();
    const rendererA = new FakeRenderer();
    rendererA.pageLabel = "A";
    const rendererB = new FakeRenderer();
    rendererB.pageLabel = "B";
    let factoryCalls = 0;
    const ui = new MemoryScoreUi();
    const controller = new StudioScoreController(
      host,
      [async () => (++factoryCalls === 1 ? first.promise : rendererB)],
      ui,
    );

    const openingA = controller.open(scoreA);
    await Promise.resolve();
    await Promise.resolve();
    await expect(controller.open(scoreB)).resolves.toBe(true);
    await controller.idle();
    expect(ui.page?.svg).toContain('data-renderer="B"');

    first.resolve(rendererA);
    await expect(openingA).resolves.toBe(false);
    await controller.idle();
    controller.next();
    await controller.idle();

    expect(controller.activeReference()).toEqual(scoreB);
    expect(rendererA.loaded).toBeUndefined();
    expect(ui.page?.svg).toContain('data-renderer="B"');
  });

  it("does not surface a late renderer error after a newer score rendered", async () => {
    const host = new FakeStudioHost();
    const scoreA = host.seed("score", "Score A", { encoding: "text", text: SATB });
    const scoreB = host.seed("score", "Score B", { encoding: "text", text: SATB });
    const first = deferred<FakeRenderer>();
    const rendererB = new FakeRenderer();
    rendererB.pageLabel = "B";
    let factoryCalls = 0;
    const ui = new MemoryScoreUi();
    const controller = new StudioScoreController(
      host,
      [async () => (++factoryCalls === 1 ? first.promise : rendererB)],
      ui,
    );

    const openingA = controller.open(scoreA);
    await Promise.resolve();
    await Promise.resolve();
    await controller.open(scoreB);
    await controller.idle();
    first.reject(new RendererUnavailable("Late renderer failure."));
    await expect(openingA).resolves.toBe(false);

    expect(ui.notice).toBeUndefined();
    expect(ui.page?.svg).toContain('data-renderer="B"');
  });

  it("does not surface a canceled late host read after a newer score rendered", async () => {
    const host = new FakeStudioHost();
    const scoreA = host.seed("score", "Score A", { encoding: "text", text: SATB });
    const scoreB = host.seed("score", "Score B", { encoding: "text", text: SATB });
    const read = host.read.bind(host);
    const first = deferred<Awaited<ReturnType<typeof host.read>>>();
    host.read = async (reference, options) =>
      reference.id === scoreA.id ? first.promise : read(reference, options);
    const ui = new MemoryScoreUi();
    const controller = new StudioScoreController(
      host,
      [async () => new FakeRenderer()],
      ui,
    );

    const openingA = controller.open(scoreA);
    await Promise.resolve();
    await controller.open(scoreB);
    await controller.idle();
    first.reject(new DOMException("Reading was canceled.", "AbortError"));
    await expect(openingA).resolves.toBe(false);

    expect(ui.notice).toBeUndefined();
    expect(ui.page).toBeDefined();
    expect(controller.activeReference()).toEqual(scoreB);
  });

  it("invalidates filtered XML immediately while a different score opens", async () => {
    const host = new FakeStudioHost();
    const scoreA = host.seed("score", "Score A", { encoding: "text", text: SATB });
    const scoreB = host.seed("score", "Score B", { encoding: "text", text: SATB });
    const read = host.read.bind(host);
    const second = deferred<Awaited<ReturnType<typeof host.read>>>();
    host.read = async (reference, options) =>
      reference.id === scoreB.id ? second.promise : read(reference, options);
    const controller = new StudioScoreController(
      host,
      [async () => new FakeRenderer()],
      new MemoryScoreUi(),
    );

    await controller.open(scoreA, "P2");
    expect(controller.filteredMusicXml(scoreA)).toContain('<part id="P2">');

    const openingB = controller.open(scoreB);
    await Promise.resolve();
    expect(controller.activeReference()).toBeUndefined();
    expect(controller.selectedPart()).toBeNull();
    expect(controller.filteredMusicXml(scoreA)).toBeUndefined();
    expect(controller.filteredMusicXml(scoreB)).toBeUndefined();

    second.resolve(await read(scoreB));
    await expect(openingB).resolves.toBe(true);
    expect(controller.activeReference()).toEqual(scoreB);
    expect(controller.filteredMusicXml(scoreA)).toBeUndefined();
  });

  it("keeps prior score data unavailable when a different score fails to open", async () => {
    const host = new FakeStudioHost();
    const scoreA = host.seed("score", "Score A", { encoding: "text", text: SATB });
    const scoreB = host.seed("score", "Score B", { encoding: "text", text: SATB });
    const read = host.read.bind(host);
    const controller = new StudioScoreController(
      host,
      [async () => new FakeRenderer()],
      new MemoryScoreUi(),
    );
    await controller.open(scoreA, "P3");

    host.read = async (reference, options) =>
      reference.id === scoreB.id
        ? { ok: false, error: { code: "STALE_REFERENCE", error: "Expired.", recoverable: true } }
        : read(reference, options);
    await expect(controller.open(scoreB)).resolves.toBe(false);

    expect(controller.activeReference()).toBeUndefined();
    expect(controller.selectedPart()).toBeNull();
    expect(controller.filteredMusicXml(scoreA)).toBeUndefined();
    expect(controller.filteredMusicXml(scoreB)).toBeUndefined();
  });

  it("does not start a renderer for a late host read success", async () => {
    const host = new FakeStudioHost();
    const scoreA = host.seed("score", "Score A", { encoding: "text", text: SATB });
    const scoreB = host.seed("score", "Score B", { encoding: "text", text: SATB });
    const read = host.read.bind(host);
    const first = deferred<Awaited<ReturnType<typeof host.read>>>();
    host.read = async (reference, options) =>
      reference.id === scoreA.id ? first.promise : read(reference, options);
    const renderer = new FakeRenderer();
    let factories = 0;
    const ui = new MemoryScoreUi();
    const controller = new StudioScoreController(
      host,
      [async () => {
        factories += 1;
        return renderer;
      }],
      ui,
    );

    const openingA = controller.open(scoreA);
    await Promise.resolve();
    await controller.open(scoreB);
    await controller.idle();
    const late = await read(scoreA);
    first.resolve(late);
    await expect(openingA).resolves.toBe(false);

    expect(factories).toBe(1);
    expect(renderer.loaded).toContain("Practice SATB");
    expect(controller.activeReference()).toEqual(scoreB);
    expect(ui.page).toBeDefined();
  });
});
