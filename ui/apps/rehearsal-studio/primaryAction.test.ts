import { describe, expect, it } from "vitest";
import type { StudioFinding } from "./findings.ts";
import { primaryAction, primaryMode } from "./primaryAction.ts";

const finding = (barStart: number, barEnd = barStart, tentative = false): StudioFinding => ({
  id: `P2:${barStart}`,
  part: "P2",
  partName: "Alto",
  barStart,
  barEnd,
  deviationCents: 51,
  status: "sharp",
  result: "wrong_note",
  evidence: { count: tentative ? 1 : 2, unit: "note" },
  tentative,
});

describe("primaryAction", () => {
  it("is Start listening while idle and Stop while listening", () => {
    expect(primaryAction("idle", [])).toEqual({ kind: "start", label: "Start listening", name: "Start listening" });
    expect(primaryAction("listening", [finding(2)])).toEqual({
      kind: "stop",
      label: "Stop and see summary",
      name: "Stop and see summary",
    });
  });

  it("is the top finding's loop in a report with an actionable finding", () => {
    const action = primaryAction("report", [finding(2), finding(3)]);
    expect(action).toMatchObject({ kind: "loop", label: "Loop this bar", name: "Loop bar 2" });
    expect(action.kind === "loop" && action.payload).toEqual({ measures: [2, 2], partName: "Alto" });
  });

  it("names every bar of a multi-bar finding", () => {
    expect(primaryAction("report", [finding(2, 4)])).toMatchObject({ kind: "loop", name: "Loop bars 2 to 4" });
  });

  it("skips tentative findings: they are never the next step", () => {
    expect(primaryAction("report", [finding(1, 1, true), finding(3)])).toMatchObject({ name: "Loop bar 3" });
  });

  it("is Try again in a report with no actionable finding", () => {
    expect(primaryAction("report", [])).toEqual({ kind: "again", label: "Try again", name: "Try again" });
    expect(primaryAction("report", [finding(1, 1, true)])).toMatchObject({ kind: "again" });
  });
});

describe("primaryMode", () => {
  it("maps the Coach's modes to the three the rule knows", () => {
    expect(["empty", "ready", "starting"].map((m) => primaryMode(m as never))).toEqual(["idle", "idle", "idle"]);
    expect(["listening", "stopping"].map((m) => primaryMode(m as never))).toEqual(["listening", "listening"]);
    expect(primaryMode("report")).toBe("report");
  });
});
