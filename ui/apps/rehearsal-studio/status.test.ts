import { describe, expect, it } from "vitest";
import { connectionStatusText } from "./status.ts";

describe("connectionStatusText", () => {
  it("keeps the idle sentence before any operation", () => {
    expect(connectionStatusText(6, null)).toBe("6 servers ready. No workflow operation has run.");
  });
  it("reports recognition warnings with the right plural", () => {
    expect(connectionStatusText(6, { kind: "recognition", warnings: 2 })).toBe(
      "6 servers ready. Recognition finished with 2 warnings.",
    );
    expect(connectionStatusText(6, { kind: "recognition", warnings: 1 })).toBe(
      "6 servers ready. Recognition finished with 1 warning.",
    );
    expect(connectionStatusText(6, { kind: "recognition", warnings: 0 })).toBe(
      "6 servers ready. Recognition finished.",
    );
  });
  it("reports export readiness and failure", () => {
    expect(connectionStatusText(6, { kind: "export", ok: true, format: "pdf" })).toBe(
      "6 servers ready. Export ready: PDF.",
    );
    expect(connectionStatusText(6, { kind: "export", ok: true, format: "musicxml" })).toBe(
      "6 servers ready. Export ready: MusicXML.",
    );
    expect(connectionStatusText(6, { kind: "export", ok: false, reason: "No score." })).toBe(
      "6 servers ready. Export failed: No score.",
    );
  });
  it("reports comparison outcome", () => {
    expect(connectionStatusText(6, { kind: "comparison", ok: true })).toBe(
      "6 servers ready. Comparison finished.",
    );
    expect(connectionStatusText(5, { kind: "comparison", ok: false, reason: "Version 1 has been superseded" })).toBe(
      "5 servers ready. Comparison failed: Version 1 has been superseded.",
    );
  });
});
