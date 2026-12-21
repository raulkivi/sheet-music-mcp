import { describe, expect, it, vi } from "vitest";
import { FakeStudioHost } from "@sheet-music-mcp/ui-kit/studio/FakeStudioHost";
import { SERVER_IDS, type ServerId } from "@sheet-music-mcp/ui-kit/studio/serverInventory";
import { resolveCapability } from "@sheet-music-mcp/ui-kit/studio/capabilityMap";
import type { StudioHost } from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import {
  loadStudioReadiness,
  setupDiagnosticsText,
} from "./setup.ts";
import { UnavailableStudioHost } from "./studio.ts";

const health = (
  server: ServerId,
  status: "ready" | "degraded" | "not_ready",
  checks: readonly Record<string, unknown>[] = [{ name: `${server} check`, status: "ok" }],
) => ({
  id: `health-${server}`,
  server,
  tool: "health_check",
  data: { status, checks },
  state: "succeeded" as const,
});

function healthAnswers(
  overrides: Partial<Record<ServerId, ReturnType<typeof health>>> = {},
) {
  return Object.fromEntries(
    SERVER_IDS.map((server) => [
      `${server}/health_check`,
      overrides[server] ?? health(server, "ready"),
    ]),
  );
}

describe("Studio setup aggregation", () => {
  it("keeps one failing server independent and degrades only its workflows", async () => {
    const host = new FakeStudioHost({
      answers: {
        ...healthAnswers({
          "synth-mcp": health("synth-mcp", "ready"),
        }),
        "synth-mcp/health_check": {
          failure: {
            code: "SERVER_UNAVAILABLE",
            error: "Synth server health check failed.",
          },
        },
      },
    });

    const result = await loadStudioReadiness(host);

    expect(result.reports).toHaveLength(6);
    expect(result.reports.find((report) => report.server === "synth-mcp"))
      .toMatchObject({
        state: "unavailable",
        message: "Synth server health check failed.",
      });
    expect(result.reports.filter((report) => report.server !== "synth-mcp")
      .every((report) => report.state === "checked")).toBe(true);
    expect(resolveCapability("set_score_page", undefined, result.capabilities))
      .toEqual({ capability: "supported" });
    expect(resolveCapability("set_playing", "unprepared", result.capabilities))
      .toMatchObject({
        capability: "unsupported",
        reason: { server: "synth-mcp" },
      });
    expect(resolveCapability("toggle_coaching", "start_monitoring", result.capabilities))
      .toEqual({ capability: "supported" });
  });

  it("rejects a total Studio host failure without inventing reports", async () => {
    const host = {
      discover: async () => {
        throw new Error("Host transport is gone.");
      },
    } as unknown as StudioHost;

    await expect(loadStudioReadiness(host)).rejects.toThrow("Host transport is gone.");
  });

  it("treats a host with no configured server as a total failure and runs no health check", async () => {
    const host = new UnavailableStudioHost();
    const invoke = vi.spyOn(host, "invoke");

    await expect(loadStudioReadiness(host)).rejects.toThrow("The Studio host has no servers configured.");
    expect(invoke).not.toHaveBeenCalled();
  });

  it("accepts an empty health report without disabling its workflows", async () => {
    const host = new FakeStudioHost({
      answers: healthAnswers({
        "omr-mcp": health("omr-mcp", "ready", []),
      }),
    });

    const result = await loadStudioReadiness(host);

    expect(result.reports.find((report) => report.server === "omr-mcp"))
      .toMatchObject({ state: "checked", empty: true });
    expect(resolveCapability("run_import", "photo", result.capabilities))
      .toMatchObject({ capability: "supported" });
  });

  it("includes server labels and repair guidance in copyable diagnostics", async () => {
    const host = new FakeStudioHost({
      answers: healthAnswers({
        "render-mcp": health("render-mcp", "not_ready", [{
          name: "Verovio",
          status: "fail",
          hint: "Install the renderer.",
          fix_snippet: "uv sync --extra render",
          doc_url: "https://example.test/render-repair",
        }]),
      }),
    });

    const result = await loadStudioReadiness(host);
    const diagnostics = setupDiagnosticsText(result.reports);

    expect(diagnostics).toContain("render-mcp");
    expect(diagnostics).toContain("uv sync --extra render");
    expect(diagnostics).toContain("https://example.test/render-repair");
  });

  it("recovers capabilities when the health check becomes healthy", async () => {
    let healthy = false;
    const answers = healthAnswers();
    const host = new FakeStudioHost({
      answers: {
        ...answers,
        "pitch-mcp/health_check": () => healthy
          ? health("pitch-mcp", "ready")
          : {
              failure: {
                code: "SERVER_UNAVAILABLE" as const,
                error: "Pitch is offline.",
              },
            },
      },
    });

    const unavailable = await loadStudioReadiness(host);
    expect(resolveCapability(
      "toggle_coaching",
      "start_monitoring",
      unavailable.capabilities,
    ).capability).toBe("unsupported");

    healthy = true;
    const recovered = await loadStudioReadiness(host);
    expect(resolveCapability(
      "toggle_coaching",
      "start_monitoring",
      recovered.capabilities,
    ).capability).toBe("supported");
  });
});
