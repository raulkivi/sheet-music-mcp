import { describe, expect, it } from "vitest";
import { MixerDrawer, PHONE_QUERY } from "./drawer.ts";

class FakeDetails {
  open = true;
  private listeners = new Map<string, () => void>();
  addEventListener(type: string, listener: () => void) {
    this.listeners.set(type, listener);
  }
  toggle(open: boolean) {
    this.open = open;
    this.listeners.get("toggle")?.();
  }
}

class FakeQuery {
  matches: boolean;
  private listener: (() => void) | undefined;
  constructor(matches: boolean) {
    this.matches = matches;
  }
  addEventListener(_type: string, listener: () => void) {
    this.listener = listener;
  }
  set(matches: boolean) {
    this.matches = matches;
    this.listener?.();
  }
}

function drawer(phone: boolean) {
  const details = new FakeDetails();
  const query = new FakeQuery(phone);
  new MixerDrawer(details as unknown as HTMLDetailsElement, query as unknown as MediaQueryList);
  return { details, query };
}

describe("MixerDrawer", () => {
  it("queries the phone width of the Studio layout", () => {
    expect(PHONE_QUERY).toBe("(max-width: 540px)");
  });

  it("is open on wide layouts and closed on phones by default", () => {
    expect(drawer(false).details.open).toBe(true);
    expect(drawer(true).details.open).toBe(false);
  });

  it("follows the width until the user toggles it", () => {
    const { details, query } = drawer(false);
    query.set(true);
    expect(details.open).toBe(false);
    query.set(false);
    expect(details.open).toBe(true);
  });

  it("keeps the user's choice across width changes", () => {
    const { details, query } = drawer(true);
    details.toggle(true);
    query.set(false);
    query.set(true);
    expect(details.open).toBe(true);
  });

  it("keeps a closed drawer closed when the width grows", () => {
    const { details, query } = drawer(false);
    details.toggle(false);
    query.set(true);
    query.set(false);
    expect(details.open).toBe(false);
  });
});
