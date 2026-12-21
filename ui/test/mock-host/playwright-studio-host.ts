import type { HostBridge } from "@sheet-music-mcp/ui-kit/host/HostBridge";
import { errorEnvelope } from "@sheet-music-mcp/ui-kit/host/toolErrors";
import {
  SERVER_IDS,
  SERVER_INVENTORY,
} from "@sheet-music-mcp/ui-kit/studio/serverInventory";
import {
  studioError,
  type CapabilitySnapshot,
  type DeliveryOutcome,
  type DeliveryRequest,
  type ImportOutcome,
  type ImportRequest,
  type InvokeOptions,
  type InvokeOutcome,
  type ReadOutcome,
  type ReferenceContent,
  type RequestOptions,
  type StudioError,
  type StudioErrorCode,
  type StudioHost,
  type ToolCall,
  type AssistantOutcome,
  type AssistantRequest,
} from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import { filterParts } from "@sheet-music-mcp/ui-kit/score/parts";
import {
  deliveryName,
  type StudioReference,
} from "@sheet-music-mcp/ui-kit/studio/references";
import handoutPdf from "../fixtures/handout.pdf?raw";
import scoreXml from "../fixtures/satb-4bars.musicxml?raw";

function editedScore(xml: string): string {
  return xml.replace(
    /(<part id="P2">[\s\S]*?<measure number="2">[\s\S]*?<step>)B(<\/step>)/,
    "$1A$2",
  );
}

interface StoredReference {
  reference: StudioReference;
  content: ReferenceContent;
}

export interface PlaywrightStudioCall {
  method: "discover" | "invoke" | "read" | "deliver" | "importFiles" | "ask";
  target: string;
}

declare global {
  interface Window {
    __studioTestHost?: {
      calls: readonly PlaywrightStudioCall[];
      holdNextApply(): void;
      releaseHeldApply(): void;
      noPartsRecognition(): void;
      assistant(mode: "failure" | "proposal" | "export" | "malformed"): void;
      health(mode: "ready" | "mixed" | "empty" | "error"): void;
      /** The next file pick returns the hand-written two-page handout.pdf, whatever the request accepts. */
      offerPdf(): void;
      /** The next score import also returns "Unison melody", a one-part score. */
      singlePartScore(): void;
    };
  }
}

function failure(error: StudioError): InvokeOutcome {
  return { ok: false, state: error.code === "CANCELED" ? "canceled" : "failed", error };
}

/**
 * Browser-only bridge for the mock MCP Apps host. It keeps references opaque in the page while
 * resolving them to inline data at the tools/call boundary.
 */
export class PlaywrightStudioHost implements StudioHost {
  readonly calls: PlaywrightStudioCall[] = [];
  readonly #store = new Map<string, StoredReference>();
  #nextReference = 1;
  readonly #seeds: readonly StudioReference[];
  readonly #imageSeeds: readonly StudioReference[];
  #applyGate: Promise<void> | undefined;
  #releaseApply: (() => void) | undefined;
  #assistantMode: "failure" | "proposal" | "export" | "malformed" = "failure";
  #assistantProposal = 0;
  #healthMode: "ready" | "mixed" | "empty" | "error";
  /** The studio-no-pdf scenario: omr-mcp lacks the optional pypdfium2 extra. */
  readonly #pdfMissing = new URLSearchParams(window.location.search).get("studioPdf") === "missing";
  #offerPdf = false;
  #singlePart = false;
  readonly #unisonSeed: StudioReference = {
    id: "studio-unison",
    kind: "score",
    lineage: "studio-unison",
    version: 1,
    mediaType: "application/vnd.recordare.musicxml+xml",
    provenance: { origin: "host" },
    label: "Unison melody",
  };
  readonly #pdfSeed: StudioReference = {
    id: "studio-handout-pdf",
    kind: "pdf",
    lineage: "studio-handout-pdf",
    version: 1,
    mediaType: "application/pdf",
    provenance: { origin: "host" },
    label: "handout.pdf",
  };

  constructor(private readonly bridge: HostBridge) {
    const health = new URLSearchParams(window.location.search).get("studioHealth");
    this.#healthMode =
      health === "mixed" || health === "empty" || health === "error"
        ? health
        : "ready";
    const seeds: StudioReference[] = [
      {
        id: "studio-ave-verum-old",
        kind: "score",
        lineage: "studio-ave-verum",
        version: 1,
        mediaType: "application/vnd.recordare.musicxml+xml",
        provenance: { origin: "host" },
        label: "Ave verum old",
      },
      {
        id: "studio-ave-verum-current",
        kind: "score",
        lineage: "studio-ave-verum",
        version: 2,
        mediaType: "application/vnd.recordare.musicxml+xml",
        provenance: { origin: "host" },
        label: "Ave verum current",
      },
      {
        id: "studio-salve-regina",
        kind: "score",
        lineage: "studio-salve-regina",
        version: 1,
        mediaType: "application/vnd.recordare.musicxml+xml",
        provenance: { origin: "host" },
        label: "Salve Regina",
      },
    ];
    const imageSeeds: StudioReference[] = [
      {
        id: "studio-photo-page-1",
        kind: "source-image",
        lineage: "studio-photo-page-1",
        version: 1,
        mediaType: "image/png",
        provenance: { origin: "host" },
        label: "Page 1.png",
      },
      {
        id: "studio-photo-page-2",
        kind: "source-image",
        lineage: "studio-photo-page-2",
        version: 1,
        mediaType: "image/png",
        provenance: { origin: "host" },
        label: "Page 2.png",
      },
    ];
    for (const reference of seeds) {
      this.#store.set(reference.id, {
        reference,
        content: {
          encoding: "text",
          text: reference.version === 2 ? editedScore(scoreXml) : scoreXml,
        },
      });
    }
    for (const reference of imageSeeds) {
      this.#store.set(reference.id, {
        reference,
        content: {
          encoding: "base64",
          base64: "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
        },
      });
    }
    this.#store.set(this.#pdfSeed.id, {
      reference: this.#pdfSeed,
      content: { encoding: "base64", base64: btoa(handoutPdf) },
    });
    this.#store.set(this.#unisonSeed.id, {
      reference: this.#unisonSeed,
      content: { encoding: "text", text: filterParts(scoreXml, ["P1"]) },
    });
    this.#seeds = seeds;
    this.#imageSeeds = imageSeeds;
    window.__studioTestHost = {
      calls: this.calls,
      holdNextApply: () => this.#holdNextApply(),
      releaseHeldApply: () => this.#releaseHeldApply(),
      noPartsRecognition: () => sessionStorage.setItem(
        "kannel-studio-host-recognition-scenario",
        "no-parts",
      ),
      assistant: (mode) => {
        this.#assistantMode = mode;
      },
      health: (mode) => {
        this.#healthMode = mode;
      },
      offerPdf: () => {
        this.#offerPdf = true;
      },
      singlePartScore: () => {
        this.#singlePart = true;
      },
    };
  }

  async discover(options: RequestOptions = {}): Promise<CapabilitySnapshot> {
    this.calls.push({ method: "discover", target: "studio" });
    this.#cancel(options);
    if (this.#healthMode === "error") {
      throw new Error("The Playwright Studio host is unavailable.");
    }
    return {
      servers: Object.fromEntries(
        SERVER_IDS.map((server) => [
          server,
          {
            server,
            availability: "reachable",
            tools: SERVER_INVENTORY[server].tools.map((tool) => tool.name),
            ...(server === "omr-mcp"
              ? { features: ["engine:oemer", "engine:audiveris", ...(this.#pdfMissing ? [] : ["pdf"])] }
              : {}),
          },
        ]),
      ) as unknown as CapabilitySnapshot["servers"],
      assistant: "reachable",
      observedAt: "2026-11-30T00:00:00.000Z",
    };
  }

  async invoke(request: ToolCall, options: InvokeOptions = {}): Promise<InvokeOutcome> {
    const target = `${request.server}/${request.tool}`;
    this.calls.push({ method: "invoke", target });
    const canceled = this.#canceled(options);
    if (canceled !== undefined) return failure(canceled);
    if (request.parent !== undefined && this.#isStale(request.parent)) {
      return failure(studioError(
        "STALE_REFERENCE",
        `Version ${request.parent.version} of ${request.parent.label ?? request.parent.kind} has been superseded.`,
        "Select the latest score version and prepare the export again.",
      ));
    }
    if (request.tool === "health_check") {
      if (
        this.#healthMode === "mixed" &&
        request.server === "synth-mcp"
      ) {
        return failure(studioError(
          "SERVER_UNAVAILABLE",
          "synth-mcp health check failed.",
        ));
      }
      const checks = this.#healthMode === "empty"
        ? []
        : [{
            name: `${request.server} connected`,
            status: this.#healthMode === "mixed" &&
              request.server === "pitch-mcp"
              ? "fail"
              : "ok",
            ...(
              this.#healthMode === "mixed" &&
              request.server === "pitch-mcp"
                ? {
                    hint: "The pitch monitor is not ready.",
                    fix_snippet: "uv sync --extra pitch",
                    doc_url: "https://example.test/pitch-repair",
                  }
                : {}
            ),
          }];
      const pdfRow = request.server === "omr-mcp" && this.#healthMode !== "empty";
      if (pdfRow) {
        checks.push(
          this.#pdfMissing
            ? {
                name: "PDF pages (optional)",
                status: "warn",
                hint: "PDF handouts are not available: install the extra to rasterize PDF pages.",
                fix_snippet: "uv sync --extra pdf",
                doc_url: "https://example.test/omr-pdf",
              }
            : { name: "PDF pages (optional)", status: "ok" },
        );
      }
      return {
        ok: true,
        state: "succeeded",
        data: {
          status: this.#healthMode === "mixed" &&
            request.server === "pitch-mcp"
            ? "not_ready"
            : pdfRow && this.#pdfMissing
              ? "degraded"
              : "ready",
          checks,
        },
        references: [],
      };
    }
    if (
      request.tool === "apply_abc_edit" &&
      !await this.#waitForApply(options.signal)
    ) {
      return failure(studioError("CANCELED", `${target} was canceled.`));
    }

    const args: Record<string, unknown> = { ...request.args };
    for (const [name, given] of Object.entries(request.refs ?? {})) {
      // A list (the page images of a recognition) goes to the server as data URLs, as the local
      // host sends them.
      const list = Array.isArray(given);
      const values: string[] = [];
      for (const reference of (list ? given : [given]) as readonly StudioReference[]) {
        const stored = this.#known(reference);
        if (stored === undefined) {
          return failure(studioError("RESOURCE_NOT_FOUND", `${reference.id} was not issued by this host.`));
        }
        values.push(stored.content.encoding === "text"
          ? stored.content.text
          : list
            ? `data:${stored.reference.mediaType};base64,${stored.content.base64}`
            : stored.content.base64);
      }
      args[name] = list ? values : values[0];
    }
    let result;
    try {
      result = await this.bridge.callTool(request.tool, args);
    } catch (error) {
      return failure(studioError(
        "UNKNOWN_ERROR",
        error instanceof Error ? error.message : "The Studio test host could not call the server.",
        undefined,
      ));
    }
    if (options.signal?.aborted) {
      return failure(studioError("CANCELED", `${target} was canceled.`));
    }
    if (request.parent !== undefined && this.#isStale(request.parent)) {
      return failure(studioError(
        "STALE_REFERENCE",
        `Version ${request.parent.version} of ${request.parent.label ?? request.parent.kind} has been superseded.`,
        "Select the latest score version and try again.",
      ));
    }
    const envelope = errorEnvelope(result);
    if (envelope !== undefined) {
      return failure(studioError(
        envelope.code as StudioErrorCode,
        envelope.error,
        envelope.hint,
      ));
    }
    const data = result.structuredContent ?? {};
    const contract = SERVER_INVENTORY[request.server].tools.find((tool) => tool.name === request.tool);
    const references: StudioReference[] = [];
    if (contract?.delivery.kind === "score") {
      references.push(this.#mintScore(request, data));
    }
    if (
      contract?.delivery.kind === "artifact" &&
      typeof data[contract.delivery.idKey] === "string"
    ) {
      const kind = contract.delivery.mediaType === "application/pdf" ? "pdf" : "audio";
      const id = `studio-artifact-${this.#nextReference++}`;
      const reference: StudioReference = {
        id,
        kind,
        lineage: id,
        version: 1,
        mediaType: contract.delivery.mediaType,
        provenance: {
          origin: request.server,
          tool: request.tool,
          ...(request.parent === undefined ? {} : { parent: request.parent.id }),
        },
      };
      this.#store.set(reference.id, { reference, content: { encoding: "base64", base64: "" } });
      references.push(reference);
    }
    return { ok: true, state: "succeeded", data, references };
  }

  async read(reference: StudioReference, options: RequestOptions = {}): Promise<ReadOutcome> {
    this.calls.push({ method: "read", target: reference.id });
    const canceled = this.#canceled(options);
    if (canceled !== undefined) return { ok: false, error: canceled };
    const stored = this.#known(reference);
    if (stored === undefined) {
      return {
        ok: false,
        error: studioError("RESOURCE_NOT_FOUND", `${reference.id} was not issued by this host.`),
      };
    }
    return {
      ok: true,
      reference: stored.reference,
      mediaType: stored.reference.mediaType,
      content: stored.content,
    };
  }

  async deliver(request: DeliveryRequest, options: RequestOptions = {}): Promise<DeliveryOutcome> {
    this.calls.push({ method: "deliver", target: request.reference.id });
    const canceled = this.#canceled(options);
    if (canceled !== undefined) return { ok: false, error: canceled };
    const stored = this.#known(request.reference);
    if (stored === undefined) {
      return {
        ok: false,
        error: studioError("RESOURCE_NOT_FOUND", `${request.reference.id} was not issued by this host.`),
      };
    }
    return {
      ok: true,
      receipt: {
        referenceId: stored.reference.id,
        name: deliveryName(stored.reference, request.name),
        mediaType: stored.reference.mediaType,
      },
    };
  }

  async importFiles(request: ImportRequest, options: RequestOptions = {}): Promise<ImportOutcome> {
    const sourceImages = request.accept.includes("source-image");
    this.calls.push({ method: "importFiles", target: sourceImages ? "source-image" : "score" });
    const canceled = this.#canceled(options);
    if (canceled !== undefined) return { ok: false, error: canceled };
    if (sourceImages && this.#offerPdf) return { ok: true, references: [this.#pdfSeed] };
    return {
      ok: true,
      references: sourceImages
        ? [...this.#imageSeeds]
        : [...this.#seeds, ...(this.#singlePart ? [this.#unisonSeed] : [])],
    };
  }

  async ask(request: AssistantRequest, options: RequestOptions = {}): Promise<AssistantOutcome> {
    this.calls.push({
      method: "ask",
      target: `assistant/${request.kind}`,
    });
    const canceled = this.#canceled(options);
    if (canceled !== undefined) return { ok: false, error: canceled };
    const score = request.context.score;
    if (
      (this.#assistantMode === "proposal" || this.#assistantMode === "export") &&
      score !== undefined
    ) {
      const actions = this.#assistantMode === "export"
        ? [
            { action: "prepare_export", variant: "musicxml", params: {} },
            { action: "download_export", params: {} },
          ] as const
        : [
            { action: "set_tempo", params: { factor: 0.65 } },
            { action: "set_loop", params: { enabled: true } },
          ] as const;
      const evidence = [...new Map([
        score,
        ...(request.context.evidence ?? []),
      ].map((reference) => [reference.id, reference])).values()];
      return {
        ok: true,
        reply: this.#assistantMode === "export"
          ? "Prepare and download the exact current MusicXML."
          : "Slow the current phrase and keep it looping for focused repetition.",
        proposals: [{
          schemaVersion: 1,
          id: `playwright-focus-phrase-${++this.#assistantProposal}`,
          sessionId: request.sessionId,
          contextVersion: request.contextVersion,
          score,
          title: this.#assistantMode === "export" ? "Download this score" : "Focus the phrase",
          explanation: this.#assistantMode === "export"
            ? "Prepare and offer the exact MusicXML export shown below."
            : "Set the exact practice tempo and loop setting shown below.",
          evidence,
          actions,
          requiredCapabilities: actions.map((action) => ({
            action: action.action,
            ...("variant" in action ? { variant: action.variant } : {}),
          })),
          expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
        }],
      };
    }
    if (this.#assistantMode === "malformed") {
      return {
        ok: true,
        reply: "Malformed proposal for contract validation.",
        proposals: [{
          schemaVersion: 1,
          id: "playwright-malformed",
          title: "Do not trust this",
          actions: [{ action: "run_shell", params: {} }],
        }],
      } as unknown as AssistantOutcome;
    }
    return {
      ok: false,
      error: studioError(
        "ASSISTANT_UNAVAILABLE",
        "The Playwright Studio host does not provide an assistant.",
      ),
    };
  }

  #known(reference: StudioReference): StoredReference | undefined {
    const stored = this.#store.get(reference.id);
    return stored !== undefined &&
      stored.reference.lineage === reference.lineage &&
      stored.reference.version === reference.version
      ? stored
      : undefined;
  }

  #holdNextApply(): void {
    this.#releaseHeldApply();
    this.#applyGate = new Promise((resolve) => {
      this.#releaseApply = resolve;
    });
  }

  #releaseHeldApply(): void {
    this.#releaseApply?.();
    this.#releaseApply = undefined;
  }

  async #waitForApply(signal: AbortSignal | undefined): Promise<boolean> {
    const gate = this.#applyGate;
    this.#applyGate = undefined;
    if (gate === undefined) return !signal?.aborted;
    if (signal === undefined) {
      await gate;
      return true;
    }
    if (signal.aborted) return false;
    return new Promise((resolve) => {
      const finish = (completed: boolean) => {
        signal.removeEventListener("abort", aborted);
        resolve(completed);
      };
      const aborted = () => finish(false);
      signal.addEventListener("abort", aborted, { once: true });
      void gate.then(() => finish(!signal.aborted));
    });
  }

  #isStale(reference: StudioReference): boolean {
    return reference.version < Math.max(
      0,
      ...[...this.#store.values()]
        .map((stored) => stored.reference)
        .filter((candidate) => candidate.lineage === reference.lineage)
        .map((candidate) => candidate.version),
    );
  }

  #mintScore(request: ToolCall, data: Record<string, unknown>): StudioReference {
    const parent = request.parent;
    const id = `studio-score-${this.#nextReference++}`;
    const lineage = parent?.lineage ?? id;
    const version = parent === undefined
      ? 1
      : Math.max(
          0,
          ...[...this.#store.values()]
            .map((stored) => stored.reference)
            .filter((candidate) => candidate.lineage === lineage)
            .map((candidate) => candidate.version),
        ) + 1;
    const reference: StudioReference = {
      id,
      kind: "score",
      lineage,
      version,
      mediaType: "application/vnd.recordare.musicxml+xml",
      provenance: {
        origin: request.server,
        tool: request.tool,
        ...(parent === undefined ? {} : { parent: parent.id }),
      },
      ...(parent?.label === undefined ? {} : { label: parent.label }),
    };
    const returned = typeof data.musicxml === "string"
      ? data.musicxml
      : undefined;
    const inherited = parent === undefined
      ? undefined
      : this.#known(parent)?.content;
    const content = returned === undefined
      ? inherited ?? { encoding: "text" as const, text: "<score-partwise/>" }
      : { encoding: "text" as const, text: returned };
    this.#store.set(id, { reference, content });
    return reference;
  }

  #cancel(options: RequestOptions): void {
    if (options.signal?.aborted) {
      throw new DOMException("Studio test-host request was canceled.", "AbortError");
    }
  }

  #canceled(options: RequestOptions): StudioError | undefined {
    return options.signal?.aborted
      ? studioError("CANCELED", "Studio test-host request was canceled.")
      : undefined;
  }
}
