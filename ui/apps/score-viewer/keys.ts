// Which page turn a key press asks for (APP-13). Pure, so it is unit-testable without a DOM: the
// arrow and Page keys turn the page unless a form control has them (a select moves its choice,
// a field its caret) or a modifier is held.

export interface KeyPress {
  key: string;
  target: { tagName?: string; isContentEditable?: boolean } | null;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
}

const FORM_CONTROLS = new Set(["INPUT", "SELECT", "TEXTAREA"]);

export function pageTurn(event: KeyPress): "next" | "prev" | undefined {
  if (event.altKey || event.ctrlKey || event.metaKey) return undefined;
  const target = event.target;
  if (target && (FORM_CONTROLS.has(target.tagName ?? "") || target.isContentEditable === true)) return undefined;
  if (event.key === "ArrowRight" || event.key === "PageDown") return "next";
  if (event.key === "ArrowLeft" || event.key === "PageUp") return "prev";
  return undefined;
}
