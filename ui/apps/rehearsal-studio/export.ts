import { resolveCapability } from "@sheet-music-mcp/ui-kit/studio/capabilityMap";
import { studioError } from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import type {
  CapabilitySnapshot,
  DeliveryOutcome,
  StudioError,
  StudioErrorCode,
  StudioHost,
  InvokeOptions,
  RequestOptions,
} from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import type { StudioReference } from "@sheet-music-mcp/ui-kit/studio/references";

export const EXPORT_MATRIX = {
  pdf: {
    host: ["deliver"],
    tools: ["render-mcp/get_pdf", "render-mcp/read_pdf_chunk"],
  },
  musicxml: {
    host: ["deliver"],
    tools: [],
  },
  annotated: {
    host: ["deliver"],
    tools: ["comparer-mcp/compare_scores", "comparer-mcp/get_diff_scores"],
  },
  audio: {
    host: ["deliver"],
    tools: ["synth-mcp/synthesize", "synth-mcp/read_audio_chunk"],
    state: "ready",
    dependency: "Task 5 synthesis adapter",
  },
} as const;

export type ExportFormat = keyof typeof EXPORT_MATRIX;

export interface ExportRequest {
  format: string;
  score: StudioReference | undefined;
  counterpart?: StudioReference;
  filteredMusicXml?: string;
  capabilities?: CapabilitySnapshot;
  audio?: {
    tempo: number;
    partGains: Readonly<Record<string, number>>;
    countInBars: number;
    timbre: "score" | "piano" | "choir" | "organ";
    loop: boolean;
    measures: [number, number] | undefined;
  };
}

export interface PreparedExport {
  ok: true;
  format: ExportFormat;
  references: readonly StudioReference[];
  names: readonly string[];
}

export interface ExportFailure {
  ok: false;
  state: "blocked" | "failed";
  error: {
    code: StudioErrorCode | "NO_SCORE" | "NO_COUNTERPART" | "CAPABILITY_UNKNOWN";
    error: string;
    hint?: string;
    recoverable: boolean;
  };
}

export type PrepareExportOutcome = PreparedExport | ExportFailure;

export interface ExportReceipt {
  referenceId: string;
  name: string;
  mediaType: string;
}

export type DeliverExportOutcome =
  | { ok: true; state: "succeeded"; receipts: readonly ExportReceipt[] }
  | {
      ok: false;
      state: "partial" | "failed";
      receipts: readonly ExportReceipt[];
      error: StudioError;
    };

function blocked(
  code: ExportFailure["error"]["code"],
  error: string,
  hint?: string,
  recoverable = false,
): ExportFailure {
  return {
    ok: false,
    state: "blocked",
    error: { code, error, recoverable, ...(hint === undefined ? {} : { hint }) },
  };
}

function failed(error: StudioError): ExportFailure {
  return { ok: false, state: "failed", error };
}

function isFormat(value: string): value is ExportFormat {
  return Object.hasOwn(EXPORT_MATRIX, value);
}

export class StudioExportCoordinator {
  private generation = 0;

  constructor(private readonly host: StudioHost) {}

  invalidate(): void {
    this.generation += 1;
  }

  async prepare(
    request: ExportRequest,
    options: InvokeOptions = {},
  ): Promise<PrepareExportOutcome> {
    const generation = ++this.generation;
    if (!isFormat(request.format)) {
      return blocked(
        "UNSUPPORTED_FORMAT",
        `The Studio does not support the ${request.format} export format.`,
      );
    }
    if (request.score === undefined) {
      return blocked("NO_SCORE", "Choose a score before preparing an export.");
    }
    if (
      request.format === "annotated" &&
      request.counterpart?.id === request.score.id
    ) {
      return blocked(
        "INVALID_PARAMETER",
        "Choose a different score for the annotated comparison.",
      );
    }

    const capability = resolveCapability(
      "prepare_export",
      request.format,
      request.capabilities,
    );
    if (capability.capability === "unknown") {
      return blocked(
        "CAPABILITY_UNKNOWN",
        "Studio capabilities are still being discovered.",
        "Retry after host discovery completes.",
        true,
      );
    }
    if (capability.capability === "unsupported") {
      return blocked(
        capability.reason.code as ExportFailure["error"]["code"],
        capability.reason.message,
        undefined,
        false,
      );
    }

    switch (request.format) {
      case "musicxml":
        return {
          ok: true,
          format: "musicxml",
          references: [request.score],
          names: [`${request.score.label ?? "score"}.musicxml`],
        };
      case "pdf":
        return this.current(
          generation,
          await this.preparePdf(request.score, request.filteredMusicXml, options),
        );
      case "annotated":
        if (request.counterpart === undefined) {
          return blocked(
            "NO_COUNTERPART",
            "Choose a second score before preparing an annotated comparison.",
          );
        }
        return this.current(
          generation,
          await this.prepareAnnotated(request.score, request.counterpart, options, generation),
        );
      case "audio":
        return this.current(
          generation,
          await this.prepareAudio(request.score, request.audio, options),
        );
    }
  }

  async deliver(
    prepared: PreparedExport,
    options: RequestOptions = {},
  ): Promise<DeliverExportOutcome> {
    const receipts: ExportReceipt[] = [];
    for (const [index, reference] of prepared.references.entries()) {
      let outcome: DeliveryOutcome;
      try {
        outcome = await this.host.deliver({
          reference,
          name: prepared.names[index],
        }, options);
      } catch (error) {
        return {
          ok: false,
          state: receipts.length === 0 ? "failed" : "partial",
          receipts,
          error: {
            code: "UNKNOWN_ERROR",
            error: error instanceof Error ? error.message : "Studio download delivery failed.",
            recoverable: true,
          },
        };
      }
      if (!outcome.ok) {
        return {
          ok: false,
          state: receipts.length === 0 ? "failed" : "partial",
          receipts,
          error: outcome.error,
        };
      }
      receipts.push(outcome.receipt);
    }
    return { ok: true, state: "succeeded", receipts };
  }

  private async preparePdf(
    score: StudioReference,
    filteredMusicXml: string | undefined,
    options: InvokeOptions,
  ): Promise<PrepareExportOutcome> {
    let outcome;
    try {
      outcome = await this.host.invoke({
        server: "render-mcp",
        tool: "get_pdf",
        parent: score,
        ...(filteredMusicXml === undefined
          ? { refs: { musicxml: score } }
          : { args: { musicxml: filteredMusicXml } }),
      }, options);
    } catch (error) {
      return failed({
        code: "UNKNOWN_ERROR",
        error: error instanceof Error ? error.message : "PDF preparation failed.",
        recoverable: true,
      });
    }
    if (!outcome.ok) return failed(outcome.error);
    const references = outcome.references.filter((reference) => reference.kind === "pdf");
    if (references.length !== 1) {
      return failed({
        code: "PROCESSING_FAILED",
        error: "PDF preparation did not return one opaque PDF reference.",
        recoverable: true,
      });
    }
    return {
      ok: true,
      format: "pdf",
      references,
      names: [`${score.label ?? "score"}.pdf`],
    };
  }

  private async prepareAudio(
    score: StudioReference,
    audio: ExportRequest["audio"],
    options: InvokeOptions,
  ): Promise<PrepareExportOutcome> {
    const args = {
      tempo_factor: audio?.tempo ?? 1,
      ...(audio?.partGains === undefined
        ? {}
        : { part_gains: audio.partGains }),
      count_in_bars: audio?.countInBars ?? 0,
      timbre: audio?.timbre ?? "score",
      repeat: 1,
      ...(audio?.measures === undefined ? {} : { measures: audio.measures }),
    };
    let outcome;
    try {
      outcome = await this.host.invoke({
        server: "synth-mcp",
        tool: "synthesize",
        parent: score,
        refs: { musicxml: score },
        args,
      }, options);
    } catch (error) {
      return failed({
        code: "UNKNOWN_ERROR",
        error: error instanceof Error ? error.message : "Audio preparation failed.",
        recoverable: true,
      });
    }
    if (!outcome.ok) return failed(outcome.error);
    const references = outcome.references.filter((reference) => reference.kind === "audio");
    if (references.length !== 1) {
      return failed({
        code: "PROCESSING_FAILED",
        error: "Synthesis did not return one opaque audio reference.",
        recoverable: true,
      });
    }
    return {
      ok: true,
      format: "audio",
      references,
      names: [`${score.label ?? "score"}.wav`],
    };
  }

  private async prepareAnnotated(
    score: StudioReference,
    counterpart: StudioReference,
    options: InvokeOptions,
    generation: number,
  ): Promise<PrepareExportOutcome> {
    let comparison;
    try {
      comparison = await this.host.invoke({
        server: "comparer-mcp",
        tool: "compare_scores",
        parent: score,
        refs: {
          reference_xml: counterpart,
          target_xml: score,
        },
        args: { detail: "full" },
      }, options);
    } catch (error) {
      return failed({
        code: "UNKNOWN_ERROR",
        error: error instanceof Error ? error.message : "Comparison failed.",
        recoverable: true,
      });
    }
    if (!comparison.ok) return failed(comparison.error);
    if (generation !== this.generation) return this.superseded();
    const diffId = comparison.data.diff_id;
    if (typeof diffId !== "string") {
      return failed({
        code: "PROCESSING_FAILED",
        error: "Comparison did not return an opaque comparison identifier.",
        recoverable: true,
      });
    }

    let annotated;
    try {
      annotated = await this.host.invoke({
        server: "comparer-mcp",
        tool: "get_diff_scores",
        args: { diff_id: diffId },
      }, options);
    } catch (error) {
      return failed({
        code: "UNKNOWN_ERROR",
        error: error instanceof Error ? error.message : "Annotated comparison failed.",
        recoverable: true,
      });
    }
    if (!annotated.ok) return failed(annotated.error);
    const references = annotated.references.filter((reference) => reference.kind === "score");
    if (references.length !== 2) {
      return failed({
        code: "PROCESSING_FAILED",
        error: "Annotated comparison did not return two opaque score references.",
        recoverable: true,
      });
    }
    return {
      ok: true,
      format: "annotated",
      references,
      names: ["reference-annotated.musicxml", "target-annotated.musicxml"],
    };
  }

  private current(
    generation: number,
    outcome: PrepareExportOutcome,
  ): PrepareExportOutcome {
    return generation === this.generation ? outcome : this.superseded();
  }

  private superseded(): ExportFailure {
    return failed(studioError(
      "CANCELED",
      "This export preparation was superseded by a newer Studio action.",
    ));
  }
}
