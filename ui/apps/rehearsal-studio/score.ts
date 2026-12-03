import type { StudioHost, StudioError } from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import type { StudioReference } from "@sheet-music-mcp/ui-kit/studio/references";
import { openScore } from "@sheet-music-mcp/ui-kit/score/openScore";
import { clampPage, stepZoom } from "@sheet-music-mcp/ui-kit/score/paging";
import { filterParts, listParts, measureRange, type ScorePart } from "@sheet-music-mcp/ui-kit/score/parts";
import {
  RendererUnavailable,
  ScoreLoadError,
  type RendererEngine,
  type RendererFactory,
  type RenderedPage,
  type ScoreRenderer,
} from "@sheet-music-mcp/ui-kit/score/ScoreRenderer";

export interface StudioScoreUi {
  showScorePage(svg: string, page: number, pageCount: number): void;
  showScoreNotice(text: string): void;
  showScoreZoom(factor: number): void;
  showScoreEngine(engine: RendererEngine): void;
  showScoreParts(parts: { id: string; name: string }[], selected: string | null): void;
  showScoreStatus(text: string): void;
  scoreContainerWidth(): number;
}

export const SCORE_VIEW_NOTICES = {
  noScore: "Choose a score from the Studio library to view it.",
  unreadable: "The viewer could not read this score.",
  engineBlocked:
    "The viewer could not start a notation engine in this host. No score was rendered.",
  pageFailed: "The viewer could not render this page.",
} as const;

const DEFAULT_CONTAINER_WIDTH = 1000;
const PAGE_SVG_TOOL = "render_page_svg";

class PageOutOfRange extends Error {}

function unavailable(error: unknown): Error {
  if (error instanceof ScoreLoadError || error instanceof RendererUnavailable) return error;
  const reason = error instanceof Error ? error.message : String(error);
  return new RendererUnavailable(`${PAGE_SVG_TOOL} is unavailable: ${reason}`);
}

/** Adapts render-mcp's page tool to the same ScoreRenderer seam used by Verovio. */
export class StudioServerScoreRenderer implements ScoreRenderer {
  readonly engine = "server" as const;
  private xml: string | undefined;
  private width = DEFAULT_CONTAINER_WIDTH;
  private factor = 1;
  private pageCount: number | undefined;
  private last: { key: string; page: RenderedPage } | undefined;

  constructor(private readonly host: StudioHost) {}

  async load(xml: string): Promise<void> {
    this.xml = xml;
    this.pageCount = undefined;
    this.last = undefined;
    await this.page(1);
  }

  layout(containerWidth: number): void {
    const width = Math.round(containerWidth);
    if (width > 0 && width !== this.width) {
      this.width = width;
      this.pageCount = undefined;
      this.last = undefined;
    }
  }

  zoom(factor: number): void {
    if (factor > 0 && factor !== this.factor) {
      this.factor = factor;
      this.pageCount = undefined;
      this.last = undefined;
    }
  }

  get zoomFactor(): number {
    return this.factor;
  }

  async page(page: number): Promise<RenderedPage> {
    const wanted = clampPage(page, this.pageCount ?? Number.MAX_SAFE_INTEGER);
    try {
      return await this.fetch(wanted);
    } catch (error) {
      if (!(error instanceof PageOutOfRange) || wanted === 1) throw unavailable(error);
      const first = await this.fetch(1);
      return first.pageCount === 1
        ? first
        : this.fetch(clampPage(page, first.pageCount));
    }
  }

  private async fetch(page: number): Promise<RenderedPage> {
    if (this.xml === undefined) throw new Error("Studio server renderer has no score.");
    const key = `${page}|${this.width}|${this.factor}`;
    if (this.last?.key === key) return this.last.page;

    let outcome;
    try {
      outcome = await this.host.invoke({
        server: "render-mcp",
        tool: PAGE_SVG_TOOL,
        args: {
          musicxml: this.xml,
          page,
          width_px: this.width,
          zoom: this.factor,
        },
      });
    } catch (error) {
      throw unavailable(error);
    }
    if (!outcome.ok) {
      if (outcome.error.code === "INVALID_INPUT") {
        throw new ScoreLoadError(outcome.error.error);
      }
      if (outcome.error.code === "INVALID_PARAMETER" && page > 1) {
        throw new PageOutOfRange(outcome.error.error);
      }
      throw new RendererUnavailable(`${PAGE_SVG_TOOL} failed (${outcome.error.code}).`);
    }

    const data = outcome.data;
    if (
      typeof data.svg !== "string" ||
      typeof data.page !== "number" ||
      typeof data.page_count !== "number"
    ) {
      throw new RendererUnavailable(`${PAGE_SVG_TOOL} returned no page.`);
    }
    const rendered = {
      svg: data.svg,
      page: data.page,
      pageCount: data.page_count,
    };
    this.pageCount = rendered.pageCount;
    this.last = { key, page: rendered };
    return rendered;
  }
}

/**
 * Reuses the Score Viewer's renderer, paging, zoom and part-filter modules without embedding its
 * page. The Studio remains responsible for opaque references and workflow navigation.
 */
export class StudioScoreController {
  private renderer: ScoreRenderer | undefined;
  private sourceXml: string | undefined;
  private shownXml: string | undefined;
  private parts: readonly ScorePart[] = [];
  private part: string | null = null;
  private page = 1;
  private width = 0;
  private renderRequest = 0;
  private openRequest = 0;
  private work: Promise<void> = Promise.resolve();
  private reference: StudioReference | undefined;
  private openAbort: AbortController | undefined;

  constructor(
    private readonly host: StudioHost,
    private readonly renderers: readonly RendererFactory[],
    private readonly ui: StudioScoreUi,
  ) {}

  async idle(): Promise<void> {
    let settled: Promise<void>;
    do {
      settled = this.work;
      await settled;
    } while (settled !== this.work);
  }

  async open(reference: StudioReference, selectedPart: string | null = null): Promise<boolean> {
    const request = ++this.openRequest;
    const renderRequest = ++this.renderRequest;
    this.openAbort?.abort();
    const abort = new AbortController();
    this.openAbort = abort;
    if (this.reference !== undefined && this.reference.id !== reference.id) {
      this.invalidateScore();
    } else {
      this.renderer = undefined;
    }
    let read;
    try {
      read = await this.host.read(reference, { signal: abort.signal });
    } catch (error) {
      if (request !== this.openRequest) return false;
      this.openAbort = undefined;
      this.ui.showScoreNotice(this.hostFailure(error, "The Studio host could not read this score."));
      return false;
    }
    if (request !== this.openRequest || abort.signal.aborted) return false;
    if (!read.ok) {
      this.openAbort = undefined;
      this.ui.showScoreNotice(this.hostFailure(read.error, "The Studio host could not read this score."));
      return false;
    }
    if (
      read.reference.kind !== "score" ||
      read.content.encoding !== "text" ||
      !read.content.text.trim()
    ) {
      this.openAbort = undefined;
      this.ui.showScoreNotice(SCORE_VIEW_NOTICES.unreadable);
      return false;
    }

    const parts = listParts(read.content.text);
    const part = selectedPart !== null && parts.some((item) => item.id === selectedPart)
      ? selectedPart
      : null;
    const shownXml = filterParts(
      read.content.text,
      part === null ? [] : [part],
    );
    const width = Math.round(this.ui.scoreContainerWidth());
    let renderer: ScoreRenderer;
    try {
      renderer = await openScore(shownXml, width, this.renderers, { signal: abort.signal });
    } catch (error) {
      if (request !== this.openRequest || abort.signal.aborted) return false;
      this.openAbort = undefined;
      this.ui.showScoreNotice(
        error instanceof ScoreLoadError
          ? SCORE_VIEW_NOTICES.unreadable
          : SCORE_VIEW_NOTICES.engineBlocked,
      );
      return false;
    }
    if (
      request !== this.openRequest ||
      abort.signal.aborted ||
      renderRequest !== this.renderRequest
    ) return false;

    this.openAbort = undefined;
    this.reference = read.reference;
    this.sourceXml = read.content.text;
    this.shownXml = shownXml;
    this.parts = parts;
    this.part = part;
    this.width = width;
    this.renderer = renderer;
    this.page = 1;
    this.ui.showScoreEngine(renderer.engine);
    this.ui.showScoreZoom(renderer.zoomFactor);
    this.showParts();
    this.render();
    return true;
  }

  next(): void {
    if (!this.renderer) return;
    this.page += 1;
    this.render();
  }

  prev(): void {
    if (!this.renderer) return;
    this.page -= 1;
    this.render();
  }

  zoomIn(): void {
    this.setZoom(+1);
  }

  zoomOut(): void {
    this.setZoom(-1);
  }

  resize(width: number): void {
    if (!this.renderer || width <= 0 || Math.round(width) === this.width) return;
    this.width = Math.round(width);
    this.renderer.layout(this.width);
    this.render();
  }

  /** Parts and printed bar range of the opened score; undefined until an open succeeds. */
  outline(): { parts: { id: string; name: string }[]; bars: [number, number] | null } | undefined {
    if (this.sourceXml === undefined) return undefined;
    return {
      parts: this.parts.slice(0, 64).map(({ id, name }) => ({ id, name })),
      bars: measureRange(this.sourceXml) ?? null,
    };
  }

  partIdForName(name: string): string | undefined {
    return this.parts.find((part) => part.name === name)?.id;
  }

  setPartFilter(id: string | null): boolean {
    const renderer = this.renderer;
    if (!renderer || this.sourceXml === undefined) return false;
    if (id !== null && !this.parts.some((part) => part.id === id)) return false;
    this.part = id;
    this.shownXml = filterParts(this.sourceXml, id === null ? [] : [id]);
    const xml = this.shownXml;
    const request = ++this.renderRequest;
    this.enqueue(async () => {
      if (request !== this.renderRequest || renderer !== this.renderer) return;
      try {
        await renderer.load(xml);
      } catch {
        if (request !== this.renderRequest || renderer !== this.renderer) return;
        this.ui.showScoreNotice(SCORE_VIEW_NOTICES.unreadable);
        return;
      }
      if (request === this.renderRequest && renderer === this.renderer) {
        await this.draw(renderer, request);
      }
    });
    this.showParts();
    this.ui.showScoreStatus(
      id === null ? "Showing all parts." : `Showing ${this.nameOf(id)} only.`,
    );
    return true;
  }

  selectedPart(): string | null {
    return this.part;
  }

  activeReference(): StudioReference | undefined {
    return this.reference;
  }

  /** Inline MusicXML for a selected part only; full-score exports keep using the opaque ref. */
  filteredMusicXml(reference: StudioReference | undefined): string | undefined {
    return reference !== undefined &&
      this.reference?.id === reference.id &&
      this.part !== null
      ? this.shownXml
      : undefined;
  }

  private setZoom(direction: 1 | -1): void {
    if (!this.renderer) return;
    this.renderer.zoom(stepZoom(this.renderer.zoomFactor, direction));
    this.ui.showScoreZoom(this.renderer.zoomFactor);
    this.render();
  }

  private render(): void {
    const renderer = this.renderer;
    if (renderer === undefined) return;
    const request = ++this.renderRequest;
    this.enqueue(() => this.draw(renderer, request));
  }

  private async draw(renderer: ScoreRenderer, request: number): Promise<void> {
    if (request !== this.renderRequest || renderer !== this.renderer) return;
    try {
      const shown = await renderer.page(this.page);
      if (request !== this.renderRequest || renderer !== this.renderer) return;
      this.page = shown.page;
      this.ui.showScorePage(shown.svg, shown.page, shown.pageCount);
    } catch {
      if (request !== this.renderRequest || renderer !== this.renderer) return;
      this.ui.showScoreNotice(SCORE_VIEW_NOTICES.pageFailed);
    }
  }

  private showParts(): void {
    this.ui.showScoreParts(
      this.parts.length > 1 ? this.parts.map(({ id, name }) => ({ id, name })) : [],
      this.part,
    );
  }

  private invalidateScore(): void {
    this.renderer = undefined;
    this.sourceXml = undefined;
    this.shownXml = undefined;
    this.reference = undefined;
    this.parts = [];
    this.part = null;
    this.showParts();
  }

  private nameOf(id: string): string {
    return this.parts.find((part) => part.id === id)?.name ?? id;
  }

  private hostFailure(error: StudioError | unknown, fallback: string): string {
    if (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      "error" in error &&
      typeof error.code === "string" &&
      typeof error.error === "string"
    ) {
      return `${error.error} (${error.code}).`;
    }
    return `${fallback}${error instanceof Error ? ` ${error.message}` : ""}`;
  }

  private enqueue(task: () => Promise<void>): void {
    this.work = this.work.then(task).catch(() => {});
  }
}
