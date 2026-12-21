import type {
  CapabilitySnapshot,
  ServerReadiness,
  StudioHost,
} from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import {
  SERVER_IDS,
  type ServerId,
} from "@sheet-music-mcp/ui-kit/studio/serverInventory";
import {
  parseReport,
  reportText,
  viewModel,
  type Report,
} from "../setup-doctor/report.ts";

export interface StudioHealthReport {
  server: ServerId;
  state: "checked" | "unavailable";
  readiness: ServerReadiness;
  report?: Report;
  headline?: string;
  message?: string;
  empty: boolean;
}

export interface StudioReadiness {
  capabilities: CapabilitySnapshot;
  reports: readonly StudioHealthReport[];
}

export function isStudioHealthReport(value: unknown): value is StudioHealthReport {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const raw = value as Record<string, unknown>;
  if (
    !SERVER_IDS.includes(raw.server as ServerId) ||
    (raw.state !== "checked" && raw.state !== "unavailable") ||
    !["ready", "degraded", "not_ready", "unavailable"].includes(String(raw.readiness)) ||
    typeof raw.empty !== "boolean"
  ) {
    return false;
  }
  if (raw.state === "checked") {
    const report = parseReport(raw.report);
    return report !== undefined &&
      raw.readiness === report.status &&
      raw.empty === (report.checks.length === 0) &&
      (raw.headline === undefined || raw.headline === viewModel(report).headline);
  }
  return raw.readiness === "unavailable" &&
    raw.report === undefined &&
    raw.empty === false &&
    typeof raw.message === "string" &&
    raw.message.length > 0 &&
    raw.message.length <= 500;
}

export async function loadStudioReadiness(host: StudioHost): Promise<StudioReadiness> {
  const discovered = await host.discover();
  if (
    Object.keys(discovered.servers).length !== SERVER_IDS.length ||
    !SERVER_IDS.every((server) => Object.hasOwn(discovered.servers, server))
  ) {
    throw new Error("The Studio host returned an invalid server inventory.");
  }
  // A host that has no server configured is a total host failure: report no server as checked.
  if (SERVER_IDS.every((server) => discovered.servers[server].availability === "not_configured")) {
    throw new Error("The Studio host has no servers configured.");
  }
  const reports = await Promise.all(
    SERVER_IDS.map(async (server): Promise<StudioHealthReport> => {
      try {
        const outcome = await host.invoke({ server, tool: "health_check" });
        if (!outcome.ok) {
          return {
            server,
            state: "unavailable",
            readiness: "unavailable",
            message: [outcome.error.error, outcome.error.hint]
              .filter(Boolean)
              .join(" ")
              .slice(0, 500),
            empty: false,
          };
        }
        const report = parseReport(outcome.data);
        if (report === undefined) {
          return {
            server,
            state: "unavailable",
            readiness: "unavailable",
            message: "The server returned a health report the Studio could not read.",
            empty: false,
          };
        }
        return {
          server,
          state: "checked",
          readiness: report.status,
          report,
          headline: viewModel(report).headline,
          empty: report.checks.length === 0,
        };
      } catch (error) {
        return {
          server,
          state: "unavailable",
          readiness: "unavailable",
          message: (error instanceof Error && error.message !== ""
            ? error.message
            : "The server health check could not be run.").slice(0, 500),
          empty: false,
        };
      }
    }),
  );
  const readiness = new Map(
    reports.map((report) => [report.server, report.readiness]),
  );
  return {
    capabilities: {
      ...discovered,
      servers: Object.fromEntries(
        SERVER_IDS.map((server) => [
          server,
          {
            ...discovered.servers[server],
            readiness: readiness.get(server),
          },
        ]),
      ) as CapabilitySnapshot["servers"],
    },
    reports,
  };
}

export function setupDiagnosticsText(
  reports: readonly StudioHealthReport[],
): string {
  if (reports.length === 0) return "Studio setup report: The Studio host is unavailable.\n";
  const sections = reports.map((entry) => {
    if (entry.report !== undefined) {
      return `${entry.server}\n${"=".repeat(entry.server.length)}\n${reportText(entry.report).trimEnd()}`;
    }
    return [
      entry.server,
      "=".repeat(entry.server.length),
      "Setup report: Unavailable",
      entry.message ?? "The server health check could not be run.",
    ].join("\n");
  });
  return `Studio setup diagnostics\n\n${sections.join("\n\n")}\n`;
}
