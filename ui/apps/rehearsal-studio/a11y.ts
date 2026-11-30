const TAB_KEYS = new Set(["ArrowLeft", "ArrowRight", "Home", "End"]);

export function shouldActivateTab(key: string): boolean {
  return TAB_KEYS.has(key);
}

export function nextTabIndex(key: string, current: number, count: number): number | null {
  if (!shouldActivateTab(key) || count < 1) return null;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  const delta = key === "ArrowRight" ? 1 : -1;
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

  constructor(private readonly dialog: HTMLDialogElement) {}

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
