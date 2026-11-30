import type { CallToolResult } from "@modelcontextprotocol/client";
import type { ToolBackend } from "./tool-backends.ts";

const ABC = [
  "X:1",
  "T:Alto line",
  "M:4/4",
  "L:1/4",
  "K:D",
  "A4 |",
  "B4 |",
  "c4 |",
  "d4 |",
].join("\n");

const note = (pitch: string, midi: number) => ({
  pitch,
  midi,
  duration: 1,
  duration_type: "quarter",
  is_rest: false,
  is_chord: false,
  tie: null,
  lyrics: null,
  articulations: [],
});

function result(data: Record<string, unknown>): CallToolResult {
  return {
    content: [{ type: "text", text: JSON.stringify(data) }],
    structuredContent: data,
  };
}

export function createStudioTools(): ToolBackend {
  let pair: { reference: string; target: string } | undefined;

  return {
    async callTool(call) {
      const args = call.arguments ?? {};
      switch (call.name) {
        case "musicxml_to_abc":
          return result({ abc: ABC, parts_included: [String(args.part ?? "P2")], warnings: [] });
        case "validate_abc": {
          const errors = String(args.abc ?? "")
            .split("\n")
            .flatMap((line, index) =>
              line.includes("?") ? [`Line ${index + 1}: unexpected "?"`] : [],
            );
          return result({ valid: errors.length === 0, errors, warnings: [] });
        }
        case "apply_abc_edit":
          return result({
            delivery: "inline",
            measures: args.measures,
            measures_replaced: 4,
            musicxml_bytes: 2048,
            part: args.part,
            warnings: [],
          });
        case "compare_scores": {
          const reference = String(args.reference_xml ?? "");
          const target = String(args.target_xml ?? "");
          pair = { reference, target };
          const changes = reference === target
            ? []
            : [
                {
                  measure_number: 2,
                  beat: 1,
                  voice: 1,
                  operation: "PITCH_CHANGE",
                  reference: note("B4", 71),
                  target: note("A4", 69),
                  interval_error: -2,
                  part_name: "Alto",
                },
                {
                  measure_number: 4,
                  beat: 1,
                  voice: 1,
                  operation: "DURATION_CHANGE",
                  reference: note("D5", 74),
                  target: { ...note("D5", 74), duration: 2 },
                  interval_error: null,
                  part_name: "Alto",
                },
              ];
          return result({
            detail: "full",
            changes,
            count: changes.length,
            diff_id: "studio-diff-1",
            part_diffs: [],
            report: "Studio comparison",
            similarity_score: changes.length === 0 ? 1 : 0.98,
            summary: {
              parts_matched: 4,
              notes_pitch_changed: changes.filter((change) => change.operation === "PITCH_CHANGE").length,
              notes_duration_changed: changes.filter((change) => change.operation === "DURATION_CHANGE").length,
            },
          });
        }
        case "get_diff_scores":
          if (args.diff_id !== "studio-diff-1" || pair === undefined) {
            return {
              isError: true,
              content: [{
                type: "text",
                text: JSON.stringify({
                  error: "Unknown Studio comparison.",
                  error_code: "INVALID_PARAMETER",
                }),
              }],
            };
          }
          return result({
            diff_id: "studio-diff-1",
            legend: {
              PITCH_CHANGE: "#e67e00",
              DURATION_CHANGE: "#2266cc",
            },
            reference_musicxml: pair.reference,
            target_musicxml: pair.target,
          });
        default:
          throw Object.assign(
            new Error(`Studio mock has no fixture for ${call.name}`),
            { code: -32602 },
          );
      }
    },
  };
}
