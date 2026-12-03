import type { CallToolResult } from "@modelcontextprotocol/client";
import { describePdf, pdfDataUrl } from "./pdf-pages.ts";
import { NoSuchTool, type ToolBackend } from "./tool-backends.ts";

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

interface StudioRecognitionJob {
  id: string;
  engine: "oemer" | "audiveris";
  pages: number;
  polls: number;
  state: "queued" | "running" | "succeeded" | "partial" | "canceled";
  scenario: "normal" | "no-parts";
  /** One entry per page, only when an input was a PDF (omr-mcp FR-3a). */
  pageSources?: { file: string; page: number }[];
}

const RECOGNITION_JOBS_KEY = "kannel-studio-host-recognition-jobs";
const RECOGNITION_SCENARIO_KEY = "kannel-studio-host-recognition-scenario";

function recognitionJobs(): Record<string, StudioRecognitionJob> {
  try {
    return JSON.parse(sessionStorage.getItem(RECOGNITION_JOBS_KEY) ?? "{}");
  } catch {
    return {};
  }
}

function saveRecognitionJob(job: StudioRecognitionJob): void {
  const jobs = recognitionJobs();
  jobs[job.id] = job;
  sessionStorage.setItem(RECOGNITION_JOBS_KEY, JSON.stringify(jobs));
}

function recognitionJob(id: unknown): StudioRecognitionJob | undefined {
  return typeof id === "string" ? recognitionJobs()[id] : undefined;
}

function recognitionError(error: string, code = "PROCESSING_FAILED"): CallToolResult {
  return {
    isError: true,
    content: [{ type: "text", text: JSON.stringify({ error, error_code: code }) }],
  };
}

function recognitionStatus(job: StudioRecognitionJob): CallToolResult {
  const complete = job.state === "succeeded" || job.state === "partial";
  const metadata = complete
    ? {
        engine: job.engine,
        staves_detected: job.engine === "audiveris" ? 4 : 1,
        measures: 4,
        processing_time_ms: 42,
        page_count: job.pages,
      }
    : undefined;
  const pages = complete
    ? Array.from({ length: job.pages }, (_, index) => ({
        index: index + 1,
        staves_detected: job.engine === "audiveris" ? 4 : 1,
        measures: 4,
        has_preview: true,
      }))
    : undefined;
  const warnings = job.state === "partial"
    ? [
        {
          code: "PARTS_FEWER_THAN_STAVES",
          severity: "info",
          message: "1 part recognized but the page has 4 staves per system; voices may be merged",
        },
        {
          code: "EMPTY_MEASURE",
          severity: "warning",
          message: "Measure 3 has no notes or rests",
          measure: 3,
          part: "P1",
        },
      ]
    : [];
  return result({
    job_id: job.id,
    state: job.state,
    progress: complete ? job.pages : Math.min(job.polls, job.pages),
    total: job.pages,
    message:
      job.state === "canceled"
        ? "Recognition canceled; its result cannot be published."
        : complete
          ? "Recognition completed."
          : "Recognizing page images.",
    ...(metadata === undefined ? {} : { metadata }),
    ...(pages === undefined ? {} : { pages }),
    ...(job.pageSources === undefined ? {} : { page_sources: job.pageSources }),
    ...(complete ? { warnings } : {}),
  });
}

export function createStudioTools(scoreXml = "<score-partwise/>"): ToolBackend {
  let pair: { reference: string; target: string } | undefined;

  return {
    async callTool(call) {
      const args = call.arguments ?? {};
      switch (call.name) {
        case "musicxml_to_abc":
          return result({ abc: ABC, parts_included: [String(args.part ?? "P2")], warnings: [] });
        case "start_recognition": {
          const images = args.images;
          if (!Array.isArray(images) || images.length === 0) {
            return recognitionError("At least one page image is required.", "INVALID_PARAMETER");
          }
          const engine = args.engine === "audiveris" ? "audiveris" : "oemer";
          const sources: { file: string; page: number }[] = [];
          const pdfCount = images.filter(
            (image) => typeof image === "string" && image.startsWith("data:application/pdf"),
          ).length;
          let hasPdf = false;
          let pdfIndex = 0;
          for (const image of images) {
            const pdf = typeof image === "string" && image.startsWith("data:application/pdf")
              ? describePdf(pdfDataUrl(image) ?? "")
              : undefined;
            if (typeof image === "string" && image.startsWith("data:application/pdf") && pdf === undefined) {
              return recognitionError("The PDF could not be read.", "UNSUPPORTED_FORMAT");
            }
            hasPdf ||= pdf !== undefined;
            if (pdf === undefined) sources.push({ file: "inline image", page: 1 });
            else {
              // Like omr-mcp: a data URL has no name; several PDFs are numbered in request order.
              pdfIndex += 1;
              const file = pdfCount === 1 ? "inline PDF" : `inline PDF ${pdfIndex}`;
              for (let page = 1; page <= pdf.pages; page += 1) sources.push({ file, page });
            }
          }
          const scenario = sessionStorage.getItem(RECOGNITION_SCENARIO_KEY) === "no-parts"
            ? "no-parts"
            : "normal";
          sessionStorage.removeItem(RECOGNITION_SCENARIO_KEY);
          const job: StudioRecognitionJob = {
            id: `studio-recognition-${Date.now()}`,
            engine,
            pages: sources.length,
            polls: 0,
            state: "queued",
            scenario,
            ...(hasPdf ? { pageSources: sources } : {}),
          };
          saveRecognitionJob(job);
          return result({ job_id: job.id, state: "queued" });
        }
        case "get_recognition_job": {
          const job = recognitionJob(args.job_id);
          if (job === undefined) return recognitionError("Unknown recognition job.", "INVALID_PARAMETER");
          if (job.state !== "canceled") {
            job.polls += 1;
            // A PDF job stays running one poll per page, so the page being read shows in the status.
            const running = job.pageSources === undefined ? 1 : job.pages;
            job.state = job.polls <= running
              ? "running"
              : job.engine === "oemer"
                ? "partial"
                : "succeeded";
            saveRecognitionJob(job);
          }
          return recognitionStatus(job);
        }
        case "cancel_recognition": {
          const job = recognitionJob(args.job_id);
          if (job === undefined) return recognitionError("Unknown recognition job.", "INVALID_PARAMETER");
          if (job.state !== "succeeded" && job.state !== "partial") {
            job.state = "canceled";
            saveRecognitionJob(job);
          }
          return recognitionStatus(job);
        }
        case "get_recognized_score": {
          const job = recognitionJob(args.job_id);
          if (
            job === undefined ||
            (job.state !== "succeeded" && job.state !== "partial")
          ) {
            return recognitionError("Recognition result is not ready.");
          }
          return result({
            job_id: job.id,
            musicxml: job.scenario === "no-parts"
              ? "<score-partwise><part-list/></score-partwise>"
              : scoreXml,
          });
        }
        case "get_source_preview": {
          const job = recognitionJob(args.job_id);
          if (
            job === undefined ||
            (job.state !== "succeeded" && job.state !== "partial")
          ) {
            return recognitionError("Recognition result is not ready.");
          }
          const bytes = new Uint8Array(
            await (await fetch("/fixtures/recognition-photo.png")).arrayBuffer(),
          );
          const offset = Number(args.offset ?? 0);
          const end = Math.min(bytes.length, offset + Number(args.length ?? bytes.length));
          const chunk = bytes.slice(offset, end);
          return result({
            job_id: job.id,
            page: Number(args.page ?? 1),
            artifact_id: "studio-source-preview",
            offset,
            length: chunk.length,
            byte_length: bytes.length,
            eof: end >= bytes.length,
            data_b64: btoa(String.fromCharCode(...chunk)),
          });
        }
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
          throw new NoSuchTool(call.name);
      }
    },
  };
}
