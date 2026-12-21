// The DOM of the "Library" list (hostLibrary.ts): a <details> in the workspace heading, hidden
// unless the host keeps scores between runs, or showing only a notice when another Studio holds
// the library. Text is set with textContent only.

import type { KeptScoresControls, KeptScoresShown, KeptScoresView } from "./hostLibrary.ts";

function required<T extends Element>(doc: Document, selector: string): T {
  const element = doc.querySelector<T>(selector);
  if (element === null) throw new Error(`The Studio page is missing ${selector}.`);
  return element;
}

export class KeptScoresDom implements KeptScoresView {
  readonly #doc: Document;
  readonly #root: HTMLDetailsElement;
  readonly #count: HTMLElement;
  readonly #usage: HTMLElement;
  readonly #full: HTMLElement;
  readonly #empty: HTMLElement;
  readonly #list: HTMLUListElement;
  readonly #status: HTMLElement;
  readonly #intro: HTMLElement;
  readonly #notice: HTMLElement;
  #controls: KeptScoresControls | undefined;

  constructor(doc: Document) {
    this.#doc = doc;
    this.#root = required(doc, "#kept-scores");
    this.#count = required(doc, "#kept-scores-count");
    this.#usage = required(doc, "#kept-scores-usage");
    this.#full = required(doc, "#kept-scores-full");
    this.#empty = required(doc, "#kept-scores-empty");
    this.#list = required(doc, "#kept-scores-list");
    this.#status = required(doc, "#kept-scores-status");
    this.#intro = required(doc, "#kept-scores-intro");
    this.#notice = required(doc, "#kept-scores-notice");
  }

  /** Shows the list's parts, or only the notice. */
  #listShown(shown: boolean): void {
    for (const part of [this.#intro, this.#usage, this.#list]) part.hidden = !shown;
    this.#notice.hidden = shown;
    if (shown) this.#notice.textContent = "";
  }

  bind(controls: KeptScoresControls): void {
    this.#controls = controls;
    // Scores kept since the page opened (uploads, edits) show up when the list is opened.
    this.#root.addEventListener("toggle", () => {
      if (this.#root.open) void controls.refresh();
    });
  }

  #button(text: string, label: string, action: () => Promise<void>): HTMLButtonElement {
    const button = this.#doc.createElement("button");
    button.type = "button";
    button.textContent = text;
    button.setAttribute("aria-label", label);
    button.addEventListener("click", () => void action());
    return button;
  }

  show(shown: KeptScoresShown): void {
    const controls = this.#controls;
    this.#root.hidden = false;
    this.#listShown(true);
    this.#count.textContent = `(${shown.rows.length})`;
    this.#usage.textContent = shown.usage;
    this.#full.hidden = !shown.full;
    this.#full.textContent = shown.full ? shown.fullMessage : "";
    this.#empty.hidden = shown.rows.length > 0;
    const items = shown.rows.map((row) => {
      const item = this.#doc.createElement("li");
      item.className = "kept-score";
      item.dataset.reference = row.id;
      const title = this.#doc.createElement("span");
      title.className = "kept-score-title";
      title.textContent = row.title;
      const date = this.#doc.createElement("span");
      date.className = "kept-score-date";
      date.textContent = row.date;
      const actions = this.#doc.createElement("span");
      actions.className = "kept-score-actions";
      if (controls !== undefined) {
        actions.append(
          this.#button("Open", `Open ${row.title}`, () => controls.open(row.id)),
          this.#button("Delete", `Delete ${row.title}`, () => controls.remove(row.id, false)),
        );
        if (row.lineageSize > 1) {
          actions.append(this.#button("Delete all versions", `Delete all versions of ${row.title}`, () => controls.remove(row.id, true)));
        }
      }
      item.append(title, date, actions);
      return item;
    });
    this.#list.replaceChildren(...items);
  }

  hide(): void {
    this.#root.hidden = true;
  }

  notKept(notice: string): void {
    this.#root.hidden = false;
    this.#listShown(false);
    this.#count.textContent = "(not kept this run)";
    this.#full.hidden = true;
    this.#empty.hidden = true;
    this.#list.replaceChildren();
    this.#notice.textContent = notice;
  }

  status(message: string): void {
    this.#status.textContent = message;
  }
}
