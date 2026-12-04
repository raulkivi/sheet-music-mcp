import { describe, expect, it } from "vitest";
import { applyDeviceCapabilities } from "./device.ts";

describe("applyDeviceCapabilities", () => {
  it("marks data-touch when the host reports touch input", () => {
    const target = { dataset: {} as Record<string, string | undefined> };
    applyDeviceCapabilities(target, { deviceCapabilities: { touch: true } });
    expect(target.dataset.touch).toBe("true");
  });

  it("removes data-touch when the host reports no touch input", () => {
    const target = { dataset: { touch: "true" } as Record<string, string | undefined> };
    applyDeviceCapabilities(target, { deviceCapabilities: { touch: false } });
    expect(target.dataset).not.toHaveProperty("touch");
  });

  it("removes data-touch when the host sends no device capabilities", () => {
    const target = { dataset: { touch: "true" } as Record<string, string | undefined> };
    applyDeviceCapabilities(target, {});
    expect(target.dataset).not.toHaveProperty("touch");
  });

  it("ignores unknown capability values", () => {
    const target = { dataset: {} as Record<string, string | undefined> };
    applyDeviceCapabilities(target, { deviceCapabilities: { touch: "yes" as never } });
    expect(target.dataset).not.toHaveProperty("touch");
  });

  it("leaves other dataset keys untouched", () => {
    const target = {
      dataset: { theme: "dark", touch: "true" } as Record<string, string | undefined>,
    };
    applyDeviceCapabilities(target, {});
    expect(target.dataset.theme).toBe("dark");
    expect(target.dataset).not.toHaveProperty("touch");
  });
});

function fakeTarget(initial: Record<string, string | undefined> = {}) {
  return { dataset: { ...initial } as Record<string, string | undefined> };
}

describe("applyDeviceCapabilities (host transitions)", () => {
  it("sets data-touch when the host reports touch", () => {
    const t = fakeTarget();
    applyDeviceCapabilities(t, { deviceCapabilities: { touch: true } });
    expect(t.dataset.touch).toBe("true");
  });

  it("removes data-touch when touch is false", () => {
    const t = fakeTarget({ touch: "true" });
    applyDeviceCapabilities(t, { deviceCapabilities: { touch: false } });
    expect("touch" in t.dataset).toBe(false);
  });

  it("removes data-touch when deviceCapabilities is missing", () => {
    const t = fakeTarget({ touch: "true" });
    applyDeviceCapabilities(t, { deviceCapabilities: undefined });
    expect("touch" in t.dataset).toBe(false);
  });

  it("removes data-touch for an empty input", () => {
    const t = fakeTarget({ touch: "true" });
    applyDeviceCapabilities(t, {});
    expect("touch" in t.dataset).toBe(false);
  });

  it("removes the attribute when touch goes from true to false", () => {
    const t = fakeTarget();
    applyDeviceCapabilities(t, { deviceCapabilities: { touch: true } });
    applyDeviceCapabilities(t, { deviceCapabilities: { touch: false } });
    expect("touch" in t.dataset).toBe(false);
  });

  it("leaves other dataset keys alone", () => {
    const t = fakeTarget({ theme: "dark" });
    applyDeviceCapabilities(t, { deviceCapabilities: { touch: true } });
    applyDeviceCapabilities(t, {});
    expect(t.dataset.theme).toBe("dark");
  });
});
