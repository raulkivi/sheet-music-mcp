import { describe, expect, it } from "vitest";
import {
  CONNECTING_TEXT,
  NOT_CONNECTED_TEXT,
  SERVERS_ATTENTION_TEXT,
  connectionStatus,
} from "./status.ts";

describe("connectionStatus", () => {
  it("reports Ready before any operation", () => {
    expect(connectionStatus(null)).toEqual({ text: "Ready", tone: "ok" });
  });
  it("tones recognition by warning count with the right plural", () => {
    expect(connectionStatus({ kind: "recognition", warnings: 0 })).toEqual({
      text: "Recognition finished.",
      tone: "ok",
    });
    expect(connectionStatus({ kind: "recognition", warnings: 1 })).toEqual({
      text: "Recognition finished with 1 warning.",
      tone: "warning",
    });
    expect(connectionStatus({ kind: "recognition", warnings: 2 })).toEqual({
      text: "Recognition finished with 2 warnings.",
      tone: "warning",
    });
  });
  it("reports export readiness and failure", () => {
    expect(connectionStatus({ kind: "export", ok: true, format: "pdf" })).toEqual({
      text: "Export ready: PDF.",
      tone: "ok",
    });
    expect(connectionStatus({ kind: "export", ok: true, format: "musicxml" })).toEqual({
      text: "Export ready: MusicXML.",
      tone: "ok",
    });
    expect(connectionStatus({ kind: "export", ok: false, reason: "No score." })).toEqual({
      text: "Export failed: No score.",
      tone: "error",
    });
  });
  it("reports comparison outcome", () => {
    expect(connectionStatus({ kind: "comparison", ok: true })).toEqual({
      text: "Comparison finished.",
      tone: "ok",
    });
    expect(
      connectionStatus({ kind: "comparison", ok: false, reason: "Version 1 has been superseded" }),
    ).toEqual({
      text: "Comparison failed: Version 1 has been superseded.",
      tone: "error",
    });
  });
  it("exposes the connection banner constants", () => {
    expect(CONNECTING_TEXT).toBe("Connecting to the Studio host…");
    expect(NOT_CONNECTED_TEXT).toBe("Studio is not connected. Open Setup for details.");
    expect(SERVERS_ATTENTION_TEXT).toBe("Some Studio features are unavailable. Open Setup for details.");
  });
});
