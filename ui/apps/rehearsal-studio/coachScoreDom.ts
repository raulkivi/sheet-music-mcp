// The Studio Coach's score with the take drawn on it (COACH-07): the active part's staves in gold
// and the others softened, a shape and a cents label over each note sung, the bars nobody graded
// shaded, the bars of a picked finding ringed. Knows Verovio's markup (g.measure, g.staff, g.note)
// and index.html. Marks go inside the page's own SVG, placed from its attributes, so they scale
// with the page and need no layout pass; every page either renderer draws carries that markup. A
// page without it (no bars) still gets the list of marked notes, the keyboard and screen-reader
// equivalent of the marks.

import { ScoreDom } from "../practice-coach/scoreDom.ts";
import type { PageMarks, ScoreMark, StageMarksUi } from "../practice-coach/scoreAnnotator.ts";
import { cursorFraction } from "../practice-coach/scoreMap.ts";
import {
  labelLevel,
  labelSpan,
  MARK_SHAPES,
  markX,
  shapePath,
  staffBox,
  useOrigin,
  type PlacedLabel,
  type StaffBox,
} from "./markGeometry.ts";

const SVG_NS = "http://www.w3.org/2000/svg";

/** Sizes in staff spaces: the mark's half width, its height above the staff, the label's size. */
const MARK_RADIUS = 0.55;
const MARK_LIFT = 1.4;
const LABEL_LIFT = 2.5;
const LABEL_SIZE = 1.7;
/** On a small page (a phone) marks are sized as if a staff space were at least this many pixels. */
const MIN_SPACE_PX = 6;
const MAX_GROWTH = 2;

export class CoachScoreDom extends ScoreDom implements StageMarksUi {
  private readonly marksBox: HTMLDetailsElement;
  private readonly marksSummary: HTMLElement;
  private readonly marksList: HTMLElement;
  private listed: readonly ScoreMark[] = [];
  private listener: (id: string) => void = () => {};

  constructor(
    private readonly doc: Document,
    prefix = "",
  ) {
    super(doc, prefix);
    const byId = <T extends HTMLElement>(id: string): T => {
      const found = doc.getElementById(`${prefix}${id}`);
      if (!found) throw new Error(`index.html is missing #${prefix}${id}`);
      return found as T;
    };
    this.marksBox = byId<HTMLDetailsElement>("marks");
    this.marksSummary = byId("marks-summary");
    this.marksList = byId("marks-list");
    const pick = (event: Event) => {
      const mark = (event.target as Element | null)?.closest?.("[data-mark-id]");
      const id = mark?.getAttribute("data-mark-id");
      if (id) this.listener(id);
    };
    this.score.addEventListener("click", pick);
    this.marksList.addEventListener("click", pick);
  }

  onMarkSelected(listener: (id: string) => void): void {
    this.listener = listener;
  }

  drawMarks(state: PageMarks): void {
    this.drawList(state);
    const svg = this.score.querySelector("svg");
    if (!svg) return;
    for (const old of svg.querySelectorAll(".coach-layer, .coach-shade")) old.remove();
    for (const staff of svg.querySelectorAll("g.staff.my-part, g.staff.dimmed")) staff.classList.remove("my-part", "dimmed");
    for (const note of svg.querySelectorAll("g.note[data-result]")) note.removeAttribute("data-result");
    const measures = [...svg.querySelectorAll<SVGGElement>("g.measure")];
    const layer = this.svg("g", { class: "coach-layer" });
    const focusLayer = this.svg("g", { class: "coach-focus-layer" });
    layer.append(focusLayer);
    const bright = new Set(state.bright);
    const dimmed = new Set(state.dimmed);
    const shaded = new Set(state.shaded);
    const minSpace = MIN_SPACE_PX * (unitsPerPixel(svg) ?? 0);
    const labels: PlacedLabel[] = [];
    let focusRect: SVGElement | undefined;
    measures.forEach((measure, index) => {
      const bar = state.bars[index];
      const staves = [...measure.querySelectorAll<SVGGElement>(":scope > g.staff")];
      staves.forEach((staff, staffIndex) => {
        if (bright.has(staffIndex)) staff.classList.add("my-part");
        else if (dimmed.has(staffIndex)) staff.classList.add("dimmed");
      });
      const boxes = staves.map((staff) => staffBox([...staff.querySelectorAll(":scope > path")].map((line) => line.getAttribute("d") ?? "")));
      const whole = barBox(boxes);
      if (bar === undefined || whole === undefined) return;
      if (shaded.has(bar)) {
        measure.prepend(this.svg("rect", { class: "coach-shade", "data-measure": String(bar), ...rectOf(whole) }));
      }
      if (state.focus !== null && state.focus[0] <= bar && bar <= state.focus[1]) {
        const ring = this.svg("rect", { class: "coach-focus", "data-measure": String(bar), ...rectOf(whole) });
        focusLayer.append(ring);
        focusRect ??= ring;
      }
      const mine = staves.filter((_staff, staffIndex) => bright.size === 0 || bright.has(staffIndex));
      const box = boxes[staves.indexOf(mine[0] as SVGGElement)] ?? boxes[0];
      if (box === undefined) return;
      const notes = mine.flatMap((staff) => [...staff.querySelectorAll<SVGGElement>("g.note")]);
      for (const mark of state.marks) {
        if (mark.measure !== bar) continue;
        layer.append(this.mark(mark, {
          box,
          notes,
          beatsPerMeasure: state.beatsPerMeasure,
          selected: mark.id === state.selected,
          // Never so large that the marks climb past the staff above.
          unit: Math.min(Math.max(box.space, minSpace), MAX_GROWTH * box.space),
          labels,
        }));
      }
    });
    const margin = measures[0]?.closest(".page-margin") ?? measures[0]?.parentElement?.parentElement;
    margin?.append(layer);
    if (state.scroll && focusRect) focusRect.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  private mark(
    mark: ScoreMark,
    where: {
      box: StaffBox;
      notes: SVGGElement[];
      beatsPerMeasure: number;
      selected: boolean;
      unit: number;
      /** Cents labels already placed on this page, so the next one can step up instead of overlapping. */
      labels: PlacedLabel[];
    },
  ): SVGElement {
    const { box, notes, beatsPerMeasure, selected, unit: space } = where;
    const head = (note: SVGGElement | undefined) => {
      const use = note?.querySelector(".notehead use") ?? note?.querySelector("use");
      return use ? useOrigin({ x: use.getAttribute("x"), y: use.getAttribute("y"), transform: use.getAttribute("transform") }) : undefined;
    };
    const note = mark.noteIndex === null ? undefined : notes[mark.noteIndex];
    if (note && mark.colorsNote) note.setAttribute("data-result", mark.result);
    const origin = head(note);
    const x = markX({
      box,
      head: origin?.x,
      first: head(notes[0])?.x,
      fraction: cursorFraction(mark.beat, beatsPerMeasure),
      onNote: mark.onNote,
    });
    const top = Math.min(box.top, (origin?.y ?? box.top) - box.space);
    const y = top - MARK_LIFT * space;
    const r = MARK_RADIUS * space;
    const shape = MARK_SHAPES[mark.result].name;
    const group = this.svg("g", {
      class: selected ? "coach-mark selected" : "coach-mark",
      "data-mark-id": mark.id,
      "data-result": mark.result,
      "data-shape": shape,
      "data-measure": String(mark.measure),
    });
    const title = this.svg("title", {});
    title.textContent = mark.label;
    group.append(title);
    // A hit area wider than the shape, so a finger can pick it.
    group.append(this.svg("rect", {
      class: "coach-mark-hit",
      x: String(x - 1.3 * space),
      y: String(y - (mark.centsLabel === null ? 1.3 : 2.8) * space),
      width: String(2.6 * space),
      height: String((mark.centsLabel === null ? 2.6 : 4.1) * space),
    }));
    if (selected) group.append(this.svg("circle", { class: "coach-mark-ring", cx: String(x), cy: String(y), r: String(r * 1.9) }));
    group.append(this.svg("path", { class: `coach-mark-shape shape-${shape}`, d: shapePath(mark.result, x, y, r) }));
    if (shape === "question") group.append(this.text("?", x, y + r * 0.55, LABEL_SIZE * space * 0.75, "coach-mark-q"));
    if (mark.centsLabel !== null) {
      const size = LABEL_SIZE * space;
      const span = labelSpan(mark.centsLabel, x, size, Math.round(box.top));
      const level = labelLevel(where.labels, span);
      where.labels.push({ ...span, level });
      const lift = (LABEL_LIFT - MARK_LIFT) * space + r + level * size;
      group.append(this.text(mark.centsLabel, x, y - lift, size, "coach-mark-cents"));
    }
    return group;
  }

  /** The marks as a list of buttons: what the keyboard and a screen reader use. */
  private drawList(state: PageMarks): void {
    this.marksBox.hidden = state.marks.length === 0;
    if (state.marks !== this.listed) {
      this.listed = state.marks;
      this.marksSummary.textContent = `Marked notes (${state.marks.length})`;
      this.marksList.replaceChildren(...state.marks.map((mark) => {
        const item = this.doc.createElement("li");
        const button = this.doc.createElement("button");
        button.type = "button";
        button.className = "coach-mark-item";
        button.dataset.markId = mark.id;
        button.dataset.result = mark.result;
        const icon = this.svg("svg", { class: "coach-mark-icon", viewBox: "0 0 20 20", "aria-hidden": "true", focusable: "false" });
        icon.append(this.svg("path", { class: `coach-mark-shape shape-${MARK_SHAPES[mark.result].name}`, d: shapePath(mark.result, 10, 10, 7) }));
        if (mark.result === "uncertain") icon.append(this.text("?", 10, 14, 11, "coach-mark-q"));
        const label = this.doc.createElement("span");
        label.textContent = mark.label;
        button.append(icon, label);
        item.append(button);
        return item;
      }));
    }
    for (const button of this.marksList.querySelectorAll<HTMLElement>("[data-mark-id]")) {
      if (button.dataset.markId === state.selected) button.setAttribute("aria-current", "true");
      else button.removeAttribute("aria-current");
    }
  }

  private text(content: string, x: number, y: number, size: number, className: string): SVGTextElement {
    const text = this.svg("text", {
      class: className,
      x: String(x),
      y: String(y),
      "font-size": String(size),
      "text-anchor": "middle",
    }) as SVGTextElement;
    text.textContent = content;
    return text;
  }

  private svg(tag: string, attributes: Record<string, string>): SVGElement {
    const element = this.doc.createElementNS(SVG_NS, tag) as SVGElement;
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
    return element;
  }
}

/** SVG units per CSS pixel of the page as drawn (its width attribute while the page is hidden). */
function unitsPerPixel(svg: SVGSVGElement): number | undefined {
  const viewBox = (svg.querySelector("svg[viewBox]") ?? svg).getAttribute("viewBox")?.split(/[\s,]+/).map(Number);
  const width = svg.getBoundingClientRect().width || parseFloat(svg.getAttribute("width") ?? "");
  const units = viewBox?.[2];
  return units !== undefined && units > 0 && width > 0 ? units / width : undefined;
}

/** All of a bar's staves, with a staff space of room above and below. */
function barBox(boxes: readonly (StaffBox | undefined)[]): StaffBox | undefined {
  const known = boxes.filter((box): box is StaffBox => box !== undefined);
  const first = known[0];
  const last = known.at(-1);
  if (first === undefined || last === undefined) return undefined;
  return { left: first.left, right: first.right, top: first.top - first.space, bottom: last.bottom + last.space, space: first.space };
}

const rectOf = (box: StaffBox): Record<string, string> => ({
  x: String(box.left),
  y: String(box.top),
  width: String(box.right - box.left),
  height: String(box.bottom - box.top),
});
