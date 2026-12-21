import { describe, expect, it } from "vitest";
import { pageTurn } from "./keys.ts";

const on = (tagName: string, extra: Record<string, unknown> = {}) => ({ tagName, ...extra });

describe("pageTurn (APP-13)", () => {
  it("turns the page with the arrow and page keys on the page itself", () => {
    expect(pageTurn({ key: "ArrowRight", target: on("BODY") })).toBe("next");
    expect(pageTurn({ key: "PageDown", target: on("DIV") })).toBe("next");
    expect(pageTurn({ key: "ArrowLeft", target: on("BUTTON") })).toBe("prev");
    expect(pageTurn({ key: "PageUp", target: null })).toBe("prev");
    expect(pageTurn({ key: "Enter", target: on("BODY") })).toBeUndefined();
  });

  it("leaves the keys to a form control: an arrow key on the part filter does not change the page", () => {
    for (const tag of ["SELECT", "INPUT", "TEXTAREA"]) {
      expect(pageTurn({ key: "ArrowRight", target: on(tag) }), tag).toBeUndefined();
      expect(pageTurn({ key: "PageDown", target: on(tag) }), tag).toBeUndefined();
    }
    expect(pageTurn({ key: "ArrowLeft", target: on("DIV", { isContentEditable: true }) })).toBeUndefined();
  });

  it("leaves a modified key alone", () => {
    expect(pageTurn({ key: "ArrowRight", target: on("BODY"), altKey: true })).toBeUndefined();
    expect(pageTurn({ key: "ArrowLeft", target: on("BODY"), metaKey: true })).toBeUndefined();
  });
});
