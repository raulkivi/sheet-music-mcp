// The two score panes: Verovio draws every page of each annotated score in its own scrolling
// pane; the selected bar is marked and scrolled into view in both. The only file of this app that
// touches Verovio. The diff colors are already in the MusicXML (Verovio draws noteheads in them).

import { ScoreView } from "@sheet-music-mcp/ui-kit/score/ScoreView";
import { measureIndex } from "./messages.ts";
import type { ScorePanes } from "./viewer.ts";

const SVG_NS = "http://www.w3.org/2000/svg";
const MIN_WIDTH = 200;

class Pane {
  private view: ScoreView | undefined;
  private xml = "";
  private width = 0;

  constructor(private readonly body: HTMLElement) {}

  async load(xml: string, signal?: AbortSignal): Promise<boolean> {
    const view = this.view ?? await ScoreView.create();
    if (signal?.aborted) return false;
    this.xml = xml;
    this.view = view;
    this.width = this.innerWidth();
    this.view.layout(this.width);
    this.view.load(xml);
    this.draw();
    return true;
  }

  /** Re-flows when the pane's width changed; true if it redrew. */
  relayout(): boolean {
    const width = this.innerWidth();
    if (!this.view || !this.xml || Math.abs(width - this.width) < 2) return false;
    this.width = width;
    this.view.layout(width);
    this.draw();
    return true;
  }

  showMeasure(measure: number): void {
    this.showRange(measure, measure);
  }

  showRange(start: number, end: number): void {
    this.clearSelection();
    this.drawRange(start, end, "measure-highlight", true);
  }

  /** Quiet marks for every change; the selection draws over them. */
  markRanges(ranges: readonly (readonly [number, number])[]): void {
    this.body.querySelectorAll(".change-mark").forEach((mark) => mark.remove());
    for (const [start, end] of ranges) this.drawRange(start, end, "change-mark", false);
  }

  private drawRange(start: number, end: number, className: string, scroll: boolean): void {
    for (const measure of measureRange(start, end)) {
      const index = measureIndex(this.xml, measure);
      if (index === undefined) continue;
      const target = this.body.querySelectorAll<SVGGElement>("g.measure")[index];
      if (!target?.parentNode) continue;
      const box = target.getBBox();
      const mark = document.createElementNS(SVG_NS, "rect");
      mark.setAttribute("class", className);
      mark.setAttribute("x", String(box.x));
      mark.setAttribute("y", String(box.y));
      mark.setAttribute("width", String(box.width));
      mark.setAttribute("height", String(box.height));
      target.parentNode.insertBefore(mark, target);
      if (scroll && measure === start) this.scrollTo(mark);
    }
  }

  clearSelection(): void {
    this.body.querySelectorAll(".measure-highlight").forEach((mark) => mark.remove());
  }

  clear(): void {
    this.xml = "";
    this.view = undefined;
    this.body.replaceChildren();
  }

  private draw(): void {
    const view = this.view!;
    const pages: string[] = [];
    for (let page = 1; page <= view.pageCount; page++) pages.push(view.svg(page));
    // Verovio escapes score text, and markup assigned through innerHTML never runs scripts.
    this.body.innerHTML = pages.join("");
  }

  private innerWidth(): number {
    const style = getComputedStyle(this.body);
    const padding = parseFloat(style.paddingLeft) + parseFloat(style.paddingRight);
    return Math.max(MIN_WIDTH, this.body.clientWidth - padding);
  }

  // Instant, never smooth: nothing to switch off for prefers-reduced-motion.
  private scrollTo(mark: Element): void {
    const box = mark.getBoundingClientRect();
    const host = this.body.getBoundingClientRect();
    this.body.scrollTop += box.top - host.top - (host.height - box.height) / 2;
    this.body.scrollLeft += box.left - host.left - (host.width - box.width) / 2;
  }
}

export class VerovioPanes implements ScorePanes {
  private readonly reference: Pane;
  private readonly target: Pane;
  private range: [number, number] | undefined;
  private marks: readonly (readonly [number, number])[] = [];

  constructor(
    private readonly referenceBody: HTMLElement,
    private readonly targetBody: HTMLElement,
    private readonly root: HTMLElement,
  ) {
    this.reference = new Pane(referenceBody);
    this.target = new Pane(targetBody);
    let frame = 0;
    new ResizeObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => this.relayout());
    }).observe(referenceBody);
  }

  async load(
    reference: string,
    target: string,
    legend: Record<string, string>,
    signal?: AbortSignal,
  ): Promise<void> {
    for (const [kind, color] of Object.entries(legend)) {
      if (/^[A-Z_]+$/.test(kind) && /^#[0-9a-fA-F]{6}$/.test(color)) this.root.style.setProperty(`--kind-${kind}`, color);
    }
    if (!await this.reference.load(reference, signal)) return;
    if (signal?.aborted || !await this.target.load(target, signal)) return;
    performance.mark("diff-first-scores");
    this.markChanges(this.marks);
    if (this.range !== undefined) this.showRange(...this.range);
  }

  showMeasure(measure: number): void {
    this.showRange(measure, measure);
  }

  showRange(start: number, end: number): void {
    this.range = [start, end];
    this.reference.showRange(start, end);
    this.target.showRange(start, end);
  }

  markChanges(ranges: readonly (readonly [number, number])[]): void {
    this.marks = ranges;
    this.reference.markRanges(ranges);
    this.target.markRanges(ranges);
  }

  clearSelection(): void {
    this.range = undefined;
    this.reference.clearSelection();
    this.target.clearSelection();
  }

  clear(): void {
    this.range = undefined;
    this.marks = [];
    this.reference.clear();
    this.target.clear();
  }

  private relayout(): void {
    const redrew = [this.reference.relayout(), this.target.relayout()].some(Boolean);
    if (!redrew) return;
    this.markChanges(this.marks);
    if (this.range !== undefined) this.showRange(...this.range);
  }
}

function measureRange(start: number, end: number): number[] {
  const last = Math.max(start, end);
  return Array.from({ length: Math.max(0, last - start + 1) }, (_, index) => start + index);
}
