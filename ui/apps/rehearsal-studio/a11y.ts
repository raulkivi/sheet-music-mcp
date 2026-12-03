const TAB_KEYS = new Set(["ArrowLeft", "ArrowRight", "Home", "End"]);
export type ControlOrientation = "horizontal" | "vertical" | "both";

export function shouldActivateTab(key: string): boolean {
  return TAB_KEYS.has(key);
}

export function nextTabIndex(key: string, current: number, count: number): number | null {
  return nextControlIndex(key, current, count, "horizontal");
}

export function nextControlIndex(
  key: string,
  current: number,
  count: number,
  orientation: ControlOrientation = "both",
): number | null {
  if (count < 1) return null;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  const horizontal = orientation !== "vertical";
  const vertical = orientation !== "horizontal";
  const forward =
    (horizontal && key === "ArrowRight") ||
    (vertical && key === "ArrowDown");
  const backward =
    (horizontal && key === "ArrowLeft") ||
    (vertical && key === "ArrowUp");
  if (!forward && !backward) return null;
  const delta = forward ? 1 : -1;
  return (current + delta + count) % count;
}

export class LiveRegion {
  constructor(private readonly element: HTMLElement) {}

  announce(message: string): void {
    this.element.textContent = message;
  }
}

export class FocusReturn {
  private previous: HTMLElement | null = null;

  capture(element: Element | null = document.activeElement): void {
    this.previous = element instanceof HTMLElement ? element : null;
  }

  restore(): void {
    if (this.previous?.isConnected) this.previous.focus();
    this.previous = null;
  }
}

export class DialogBoundary {
  private readonly returnFocus = new FocusReturn();

  constructor(private readonly dialog: HTMLDialogElement) {
    this.dialog.addEventListener("keydown", (event) => {
      containDialogFocus(this.dialog, event);
    });
  }

  open(): void {
    if (this.dialog.open) return;
    this.returnFocus.capture();
    this.dialog.showModal();
  }

  close(): void {
    if (!this.dialog.open) return;
    this.dialog.close();
    this.returnFocus.restore();
  }
}

/** How Kratt is laid out: beside the workspace, a modal side drawer, or a non-modal bottom sheet. */
export type AssistantPresentation = "docked" | "drawer" | "sheet";

export const DRAWER_MAX_WIDTH = 900;
export const SHEET_MAX_WIDTH = 540;

export function assistantPresentation(width: number): AssistantPresentation {
  if (width <= SHEET_MAX_WIDTH) return "sheet";
  if (width <= DRAWER_MAX_WIDTH) return "drawer";
  return "docked";
}

export class ResponsiveDialogBoundary {
  private readonly returnFocus = new FocusReturn();
  private mode: AssistantPresentation | undefined;

  constructor(
    private readonly dialog: HTMLDialogElement,
    private readonly presentation: () => AssistantPresentation,
    private readonly opener: () => HTMLElement | null,
  ) {
    this.dialog.addEventListener("keydown", (event) => {
      if (this.mode === "drawer") containDialogFocus(this.dialog, event);
    });
  }

  sync(open: boolean): void {
    const mode = this.presentation();
    if (!open) {
      this.close();
      return;
    }
    if (this.dialog.open && this.mode === mode) return;
    if (this.dialog.open) {
      this.dialog.close();
      if (this.restores(this.mode)) this.returnFocus.restore();
    }
    // The sheet is non-modal so the header toggle behind it stays clickable.
    if (this.restores(mode)) this.returnFocus.capture(this.opener());
    if (mode === "drawer") this.dialog.showModal();
    else this.dialog.show();
    this.mode = mode;
  }

  private restores(mode: AssistantPresentation | undefined): boolean {
    return mode === "drawer" || mode === "sheet";
  }

  private close(): void {
    if (!this.dialog.open) return;
    const restore = this.restores(this.mode);
    this.dialog.close();
    this.mode = undefined;
    if (restore) this.returnFocus.restore();
  }
}

export function focusControlGroup(
  root: HTMLElement,
  orientation: ControlOrientation,
  selector = "button:not(:disabled)",
): void {
  root.addEventListener("keydown", (event) => {
    const controls = [...root.querySelectorAll<HTMLButtonElement>(selector)]
      .filter((control) => control.getClientRects().length > 0);
    const active = (event.target as Element).closest<HTMLElement>(selector);
    const current = controls.findIndex((control) => control === active);
    if (current < 0) return;
    const next = nextControlIndex(event.key, current, controls.length, orientation);
    if (next === null) return;
    event.preventDefault();
    controls[next]?.focus();
  });
}

export function focusWorkflowTabs(
  tablist: HTMLElement,
  activate: (tab: HTMLButtonElement) => Promise<void>,
): void {
  tablist.addEventListener("keydown", (event) => {
    const tabs = [...tablist.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    const current = tabs.findIndex((tab) => tab === document.activeElement);
    const next = nextTabIndex(event.key, current, tabs.length);
    if (next === null) return;
    event.preventDefault();
    const target = tabs[next];
    if (!target) return;
    void activate(target).then(() => target.focus());
  });
}

function containDialogFocus(
  dialog: HTMLDialogElement,
  event: KeyboardEvent,
): void {
  if (event.key !== "Tab") return;
  const controls = [
    ...dialog.querySelectorAll<HTMLElement>(
      'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), ' +
      'textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
    ),
  ].filter((control) => control.getClientRects().length > 0);
  if (controls.length === 0) {
    event.preventDefault();
    dialog.focus();
    return;
  }
  const first = controls[0]!;
  const last = controls[controls.length - 1]!;
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}
