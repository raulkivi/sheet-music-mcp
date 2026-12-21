// The "Kept scores" list of the page served by the local Studio host: the scores its library
// keeps between runs (ui/packages/studio-host/src/library.ts). The list shows label, version and
// date with Open and Delete; the page never learns where the library lives. Kept scores are also
// added to the page's own score list, so the usual pickers open them too.

import type { StudioReference } from "@sheet-music-mcp/ui-kit/studio/references";
import type { LibraryItem, StudioLibrary } from "@sheet-music-mcp/ui-kit/studio/StudioLibrary";
import { scoreTitle } from "./libraryPicker.ts";

export interface KeptScoreRow {
  id: string;
  /** "Ave verum (version 2)". */
  title: string;
  /** Local "YYYY-MM-DD HH:MM" the score was kept. */
  date: string;
  /** How many kept versions share this score's lineage; above 1 the view offers deleting all. */
  lineageSize: number;
}

export interface KeptScoresShown {
  rows: readonly KeptScoreRow[];
  /** "3 MiB of 2 GiB used." */
  usage: string;
  full: boolean;
  fullMessage: string;
}

export interface KeptScoresControls {
  refresh(): Promise<void>;
  open(id: string): Promise<void>;
  remove(id: string, wholeLineage: boolean): Promise<void>;
}

export interface KeptScoresView {
  bind(controls: KeptScoresControls): void;
  show(shown: KeptScoresShown): void;
  /** This run keeps nothing: no list at all. */
  hide(): void;
  /** The launch named a library this run cannot use: no list, only this notice. */
  notKept(notice: string): void;
  status(message: string): void;
}

/** What the list needs from the Studio shell (studio.ts). */
export interface KeptScoresShell {
  addKeptScores(references: readonly StudioReference[]): void;
  openKeptScore(reference: StudioReference): Promise<void>;
  forgetScores(ids: readonly string[]): Promise<void>;
}

const UNREADABLE = "The Studio library could not be read. Try again.";
const UNREACHABLE = "The Studio library could not be changed. Try again.";
/** Shown when another Studio on this computer holds the library (the host's reason "in_use"). */
export const IN_USE_NOTICE =
  "Another Studio on this computer is using the library, so scores from this session are not kept. To keep scores, close the other Studio and start this one again.";

/** A size as the list shows it. */
export function byteText(bytes: number): string {
  const gib = 1024 * 1024 * 1024;
  if (bytes >= gib) return `${Math.round((bytes / gib) * 10) / 10} GiB`;
  if (bytes >= 1024 * 1024) return `${Math.floor(bytes / (1024 * 1024))} MiB`;
  if (bytes >= 1024) return `${Math.floor(bytes / 1024)} KiB`;
  return `${bytes} bytes`;
}

/** A kept time in the computer's own time zone, "YYYY-MM-DD HH:MM"; "" when it is not a time. */
export function keptDate(iso: string): string {
  const time = new Date(iso);
  if (Number.isNaN(time.getTime())) return "";
  const two = (value: number) => String(value).padStart(2, "0");
  return `${time.getFullYear()}-${two(time.getMonth() + 1)}-${two(time.getDate())} ${two(time.getHours())}:${two(time.getMinutes())}`;
}

export class KeptScores {
  readonly #library: StudioLibrary;
  readonly #view: KeptScoresView;
  readonly #shell: KeptScoresShell;
  readonly #confirm: (question: string) => boolean;
  #items: readonly LibraryItem[] = [];

  constructor(library: StudioLibrary, view: KeptScoresView, shell: KeptScoresShell, confirm: (question: string) => boolean) {
    this.#library = library;
    this.#view = view;
    this.#shell = shell;
    this.#confirm = confirm;
  }

  /** Binds the view and lists the library once; kept scores join the page's score list. */
  async start(): Promise<void> {
    this.#view.bind({
      refresh: async () => {
        await this.refresh();
      },
      open: (id) => this.open(id),
      remove: (id, wholeLineage) => this.remove(id, wholeLineage),
    });
    if (await this.refresh()) this.#shell.addKeptScores(this.#items.map(({ reference }) => reference));
  }

  /** Lists the library again; false when it could not be read or keeps nothing. */
  async refresh(): Promise<boolean> {
    let listing;
    try {
      listing = await this.#library.listLibrary();
    } catch {
      this.#view.status(UNREADABLE);
      return false;
    }
    if (!listing.ok) {
      this.#view.status(listing.error.error);
      return false;
    }
    if (!listing.available) {
      if (listing.reason === "in_use") this.#view.notKept(IN_USE_NOTICE);
      else this.#view.hide();
      return false;
    }
    this.#items = listing.items;
    const lineages = new Map<string, number>();
    for (const { reference } of listing.items) lineages.set(reference.lineage, (lineages.get(reference.lineage) ?? 0) + 1);
    this.#view.show({
      rows: listing.items.map(({ reference, createdAt }) => ({
        id: reference.id,
        title: scoreTitle(reference),
        date: keptDate(createdAt),
        lineageSize: lineages.get(reference.lineage) ?? 1,
      })),
      usage: `${byteText(listing.usedBytes)} of ${byteText(listing.capBytes)} used.`,
      full: listing.full,
      fullMessage: `The Studio library is full (${byteText(listing.capBytes)}), so new scores cannot be kept. Delete scores you no longer need.`,
    });
    return true;
  }

  async open(id: string): Promise<void> {
    const item = this.#items.find(({ reference }) => reference.id === id);
    if (item === undefined) {
      this.#view.status("That score is no longer in the library.");
      return;
    }
    await this.#shell.openKeptScore(item.reference);
  }

  async remove(id: string, wholeLineage: boolean): Promise<void> {
    const item = this.#items.find(({ reference }) => reference.id === id);
    if (item === undefined) {
      this.#view.status("That score is no longer in the library.");
      return;
    }
    const versions = this.#items.filter(({ reference }) => reference.lineage === item.reference.lineage).length;
    const question = wholeLineage
      ? `Delete all ${versions} versions of "${item.reference.label ?? "Untitled score"}" from the library? This cannot be undone.`
      : `Delete "${scoreTitle(item.reference)}" from the library? This cannot be undone.`;
    if (!this.#confirm(question)) return;
    let outcome;
    try {
      outcome = await this.#library.deleteFromLibrary({ reference: item.reference, wholeLineage });
    } catch {
      this.#view.status(UNREACHABLE);
      return;
    }
    if (!outcome.ok) {
      this.#view.status(outcome.error.error);
      await this.refresh();
      return;
    }
    await this.#shell.forgetScores(outcome.removed);
    await this.refresh();
    this.#view.status(`Deleted ${outcome.removed.length} score${outcome.removed.length === 1 ? "" : "s"} from the library.`);
  }
}
