// A deterministic StudioHost for tests: scripted availability, progress and answers, versioned
// fixtures by default, opaque ref-N references, and a record of every call it settles. It enforces
// the host rules a real one must keep (no local paths, no file-writing tools, no stale parents,
// cancellation discards late results), so a controller test fails when a controller breaks them.

import {
  deliveryName,
  leaksLocalPath,
  referenceMediaType,
  type ReferenceKind,
  type StudioReference,
} from "./references.ts";
import {
  SERVER_IDS,
  SERVER_INVENTORY,
  findTool,
  requiresPath,
  type ServerId,
  type ToolContract,
} from "./serverInventory.ts";
import {
  studioError,
  type AssistantOutcome,
  type AssistantRequest,
  type Availability,
  type CapabilitySnapshot,
  type DeliveryOutcome,
  type DeliveryRequest,
  type ImportOutcome,
  type ImportRequest,
  type InvokeOptions,
  type InvokeOutcome,
  type ProgressEvent,
  type ReadOutcome,
  type ReferenceContent,
  type RequestOptions,
  type ServerStatus,
  type StudioErrorCode,
  type StudioHost,
  type ToolCall,
} from "./StudioHost.ts";
import { ASSISTANT_FIXTURES, fixtureFor, type AssistantFixture, type StudioFixture } from "./fixtures.ts";

/** A scripted failure, passed on as the server's `{error, error_code}` would be. */
export interface FakeFailure {
  failure: { error: string; code: StudioErrorCode; hint?: string };
}

export type FakeAnswer = StudioFixture | FakeFailure;

/** A fixed answer, or a function called once per call; a pending promise models a slow server. */
export type FakeAnswerSource = FakeAnswer | (() => FakeAnswer | Promise<FakeAnswer>);

/** A file the scripted picker offers. */
export interface FakeImport {
  kind: ReferenceKind;
  label: string;
  content?: ReferenceContent;
  mediaType?: string;
}

/** Everything a test can script. Keys of `progress` and `answers` are "<server>/<tool>". */
export interface FakeStudioScript {
  servers?: Partial<Record<ServerId, Partial<Omit<ServerStatus, "server">>>>;
  assistant?: Availability;
  progress?: Readonly<Record<string, readonly ProgressEvent[]>>;
  answers?: Readonly<Record<string, FakeAnswerSource>>;
  replies?: Partial<Record<AssistantRequest["kind"], AssistantFixture | FakeFailure>>;
  imports?: readonly FakeImport[];
  observedAt?: string;
}

export type FakeCallOutcome = "pending" | "succeeded" | "partial" | "failed" | "canceled";

/** One recorded call: references appear by id only, as a log or transcript would show them. */
export interface FakeCall {
  seq: number;
  method: "discover" | "invoke" | "read" | "deliver" | "importFiles" | "ask";
  target: string;
  args?: Readonly<Record<string, unknown>>;
  refs?: Readonly<Record<string, string | readonly string[]>>;
  outcome: FakeCallOutcome;
  code?: StudioErrorCode;
  fixture?: string;
}

interface Stored {
  reference: StudioReference;
  content: ReferenceContent;
  artifactId?: string;
}

type Failed = { ok: false; state: "failed" | "canceled"; error: ReturnType<typeof studioError> };

const DEFAULT_FEATURES: Partial<Record<ServerId, readonly string[]>> = { "omr-mcp": ["engine:oemer", "engine:audiveris", "pdf"] };
const PATH_INPUT = /(^|_)path$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const BASE64_DATA_URL = /^data:[^,]*;base64,/i;
const ASSISTANT_SESSION = /^[A-Za-z0-9][A-Za-z0-9:_-]{0,95}$/;

const DEFAULT_CONTENT: Readonly<Record<ReferenceKind, ReferenceContent>> = {
  score: { encoding: "text", text: '<score-partwise version="4.0"/>' },
  svg: { encoding: "text", text: '<svg xmlns="http://www.w3.org/2000/svg"/>' },
  comparison: { encoding: "text", text: "{}" },
  audio: { encoding: "base64", base64: "" },
  pdf: { encoding: "base64", base64: "" },
  "source-image": { encoding: "base64", base64: "" },
};

function isFailure(answer: FakeAnswer | AssistantFixture): answer is FakeFailure {
  return "failure" in answer;
}

/** Settles with the value, or with undefined as soon as the signal aborts; a late value is dropped. */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal | undefined): Promise<{ value: T } | undefined> {
  if (signal === undefined) return promise.then((value) => ({ value }));
  return new Promise((resolve, reject) => {
    if (signal.aborted) return resolve(undefined);
    const onAbort = () => resolve(undefined);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => (signal.removeEventListener("abort", onAbort), resolve({ value })),
      (error: unknown) => (signal.removeEventListener("abort", onAbort), reject(error)),
    );
  });
}

function inputsOf(tool: ToolContract): string[] {
  return [...tool.required, ...tool.optional];
}

function isBase64Data(value: string): boolean {
  const comma = value.search(",");
  const encoded = BASE64_DATA_URL.test(value) && comma >= 0 ? value.slice(comma + 1) : value;
  const compact = encoded.replace(/\s/g, "");
  const padding = (4 - (compact.length % 4)) % 4;
  const padded = `${compact}${"=".repeat(padding)}`;
  return padded.length >= 4 && padded.length % 4 === 0 && BASE64.test(padded);
}

function isInlinePathInput(value: unknown): boolean {
  if (typeof value === "string") return isBase64Data(value);
  return Array.isArray(value) && value.every(isInlinePathInput);
}

function alternativeError(tool: ToolContract, named: readonly string[]): string | undefined {
  const supplied = new Set(named);
  for (const alternative of tool.alternatives ?? []) {
    const count = alternative.inputs.filter((input) => supplied.has(input)).length;
    const valid = alternative.kind === "exactlyOne" ? count === 1 : count >= 1;
    if (valid) continue;
    const requirement = alternative.kind === "exactlyOne" ? "exactly one" : "at least one";
    return `${tool.name} needs ${requirement} of ${alternative.inputs.join(", ")}.`;
  }
  return undefined;
}

export class FakeStudioHost implements StudioHost {
  readonly #script: FakeStudioScript;
  readonly #calls: FakeCall[] = [];
  readonly #store = new Map<string, Stored>();
  #nextReference = 1;

  constructor(script: FakeStudioScript = {}) {
    this.#script = script;
  }

  /** Every call so far, in order; a call still running is "pending". */
  get calls(): readonly FakeCall[] {
    return this.#calls;
  }

  /** Adds a host-owned reference, as if the user had opened the file, without recording a call. */
  seed(kind: ReferenceKind, label?: string, content?: ReferenceContent, mediaType?: string): StudioReference {
    const id = `ref-${this.#nextReference++}`;
    const reference: StudioReference = {
      id,
      kind,
      lineage: id,
      version: 1,
      mediaType: referenceMediaType(kind, label, mediaType),
      provenance: { origin: "host" },
      ...(label === undefined ? {} : { label }),
    };
    this.#store.set(id, { reference, content: content ?? DEFAULT_CONTENT[kind] });
    return reference;
  }

  /** The reference issued under an id. */
  reference(id: string): StudioReference | undefined {
    return this.#store.get(id)?.reference;
  }

  /** Every reference issued, in issue order. */
  references(): StudioReference[] {
    return [...this.#store.values()].map((stored) => stored.reference);
  }

  async discover(): Promise<CapabilitySnapshot> {
    const call = this.#record("discover", "studio");
    const servers = Object.fromEntries(SERVER_IDS.map((server) => [server, this.#status(server)])) as Record<ServerId, ServerStatus>;
    call.outcome = "succeeded";
    return {
      servers,
      assistant: this.#script.assistant ?? "reachable",
      observedAt: this.#script.observedAt ?? "2026-01-01T00:00:00.000Z",
    };
  }

  async invoke(request: ToolCall, options: InvokeOptions = {}): Promise<InvokeOutcome> {
    const key = `${request.server}/${request.tool}`;
    const call = this.#record("invoke", key, request.args, this.#refIds(request.refs));
    const { signal } = options;
    const fail = (code: StudioErrorCode, message: string, hint?: string): Failed => {
      const state = code === "CANCELED" ? "canceled" : "failed";
      Object.assign(call, { outcome: state, code });
      return { ok: false, state, error: studioError(code, message, hint) };
    };
    const canceled = () => fail("CANCELED", `${key} was canceled.`);

    if (signal?.aborted) return canceled();
    const rejected = this.#check(request);
    if (rejected !== undefined) return fail(...rejected);

    for (const event of this.#script.progress?.[key] ?? []) {
      if (signal?.aborted) return canceled();
      options.onProgress?.(event);
      await Promise.resolve();
    }
    if (signal?.aborted) return canceled();

    const source = this.#script.answers?.[key]
      ?? (request.tool === "health_check"
        ? {
            id: `health-${request.server}`,
            server: request.server,
            tool: request.tool,
            data: {
              status: "ready",
              checks: [{ name: `${request.server} connected`, status: "ok" }],
            },
          }
        : fixtureFor(request.server, request.tool));
    if (source === undefined) return fail("UNKNOWN_ERROR", `FakeStudioHost has no fixture for ${key}.`);
    let settled: { value: FakeAnswer } | undefined;
    try {
      settled = await untilAborted(Promise.resolve(typeof source === "function" ? source() : source), signal);
    } catch (error) {
      return fail("UNKNOWN_ERROR", `${key} threw: ${String(error)}`);
    }
    if (settled === undefined) return canceled();
    const answer = settled.value;

    if (request.parent !== undefined && this.#isStale(request.parent)) return fail(...this.#stale(request.parent));
    if (isFailure(answer)) return fail(answer.failure.code, answer.failure.error, answer.failure.hint);

    const references = this.#mint(request, answer);
    const data = this.#withReferences(request, structuredClone(answer.data) as Record<string, unknown>, references);
    if (data === undefined) return fail("UNKNOWN_ERROR", `${key} returned an artifact that this host could not resolve to a StudioReference.`);
    const state = answer.state ?? "succeeded";
    Object.assign(call, { outcome: state, fixture: answer.id });
    return { ok: true, state, data, references };
  }

  async read(reference: StudioReference, options: RequestOptions = {}): Promise<ReadOutcome> {
    const call = this.#record("read", reference.id);
    const stored = this.#known(reference);
    const error = options.signal?.aborted
      ? studioError("CANCELED", "Reading was canceled.")
      : stored === undefined
        ? studioError("RESOURCE_NOT_FOUND", `${reference.id} was not issued by this host.`)
        : undefined;
    if (error !== undefined || stored === undefined) return this.#settle(call, error ?? studioError("UNKNOWN_ERROR", "Unreachable."));
    call.outcome = "succeeded";
    return { ok: true, reference: stored.reference, mediaType: stored.reference.mediaType, content: stored.content };
  }

  async deliver(request: DeliveryRequest, options: RequestOptions = {}): Promise<DeliveryOutcome> {
    const { reference } = request;
    const call = this.#record("deliver", reference.id);
    if (options.signal?.aborted) return this.#settle(call, studioError("CANCELED", "Delivery was canceled."));
    const stored = this.#known(reference);
    if (stored === undefined) return this.#settle(call, studioError("RESOURCE_NOT_FOUND", `${reference.id} was not issued by this host.`));
    call.outcome = "succeeded";
    return {
      ok: true,
      receipt: { referenceId: reference.id, name: deliveryName(stored.reference, request.name), mediaType: stored.reference.mediaType },
    };
  }

  async importFiles(request: ImportRequest, options: RequestOptions = {}): Promise<ImportOutcome> {
    const call = this.#record("importFiles", request.accept.join(","));
    if (options.signal?.aborted) return this.#settle(call, studioError("CANCELED", "Import was canceled."));
    const offered = (this.#script.imports ?? []).filter((file) => request.accept.includes(file.kind));
    const picked = request.multiple === true ? offered : offered.slice(0, 1);
    if (picked.length === 0) return this.#settle(call, studioError("CANCELED", "The file picker was dismissed."));
    call.outcome = "succeeded";
    return { ok: true, references: picked.map((file) => this.seed(file.kind, file.label, file.content, file.mediaType)) };
  }

  async ask(request: AssistantRequest, options: RequestOptions = {}): Promise<AssistantOutcome> {
    const refs: Record<string, string> = {};
    if (request.context.score !== undefined) refs.score = request.context.score.id;
    request.context.evidence?.forEach((reference, index) => (refs[`evidence.${index}`] = reference.id));
    const call = this.#record("ask", `assistant/${request.kind}`, undefined, Object.keys(refs).length > 0 ? refs : undefined);
    const context = [request.context.score, ...(request.context.evidence ?? [])].filter((reference) => reference !== undefined);
    const availability = this.#script.assistant ?? "reachable";

    const error = options.signal?.aborted
      ? studioError("CANCELED", "The request was canceled.")
      : availability !== "reachable"
        ? studioError("ASSISTANT_UNAVAILABLE", `The assistant is ${availability.replace("_", " ")}.`)
        : request.text.trim() === ""
          ? studioError("INVALID_PARAMETER", "The request is empty.")
          : !ASSISTANT_SESSION.test(request.sessionId) ||
              request.contextVersion.length === 0 ||
              request.contextVersion.length > 1024 ||
              request.history.length > 12 ||
              request.history.some((message) =>
                message.sessionId !== request.sessionId ||
                !["user", "assistant"].includes(message.role) ||
                message.text.length > 4000
              )
            ? studioError("INVALID_PARAMETER", "The assistant session context is invalid or too long.")
          : leaksLocalPath(request.text)
            ? studioError("PATH_REJECTED", "The request names a local file; attach the file instead.")
            : context.some((reference) => this.#known(reference) === undefined)
              ? studioError("RESOURCE_NOT_FOUND", "The request refers to a reference this host did not issue.")
              : undefined;
    if (error !== undefined) return this.#settle(call, error);

    const reply = this.#script.replies?.[request.kind] ?? ASSISTANT_FIXTURES[request.kind];
    if (isFailure(reply)) return this.#settle(call, studioError(reply.failure.code, reply.failure.error, reply.failure.hint));
    call.outcome = "succeeded";
    const score = request.context.score;
    const evidence = [...new Map(
      [score, ...(request.context.evidence ?? [])]
        .filter((reference): reference is StudioReference => reference !== undefined)
        .map((reference) => [reference.id, reference]),
    ).values()];
    return {
      ok: true,
      reply: reply.reply,
      proposals: score === undefined
        ? []
        : reply.proposals.map((proposal) => ({
            schemaVersion: 1 as const,
            id: proposal.id,
            sessionId: request.sessionId,
            contextVersion: request.contextVersion,
            score,
            title: proposal.title,
            explanation: proposal.explanation,
            evidence,
            actions: structuredClone(proposal.actions),
            requiredCapabilities: proposal.actions.map((action) => ({
              action: action.action,
              ...("variant" in action ? { variant: action.variant } : {}),
            })),
            expiresAt: new Date(Date.now() + 5 * 60_000).toISOString(),
          })),
    };
  }

  #record(method: FakeCall["method"], target: string, args?: Readonly<Record<string, unknown>>, refs?: Record<string, string | readonly string[]>): FakeCall {
    const call: FakeCall = {
      seq: this.#calls.length + 1,
      method,
      target,
      ...(args === undefined ? {} : { args: { ...args } }),
      ...(refs === undefined ? {} : { refs }),
      outcome: "pending",
    };
    this.#calls.push(call);
    return call;
  }

  #settle(call: FakeCall, error: ReturnType<typeof studioError>): { ok: false; error: ReturnType<typeof studioError> } {
    Object.assign(call, { outcome: error.code === "CANCELED" ? "canceled" : "failed", code: error.code });
    return { ok: false, error };
  }

  #refIds(refs: ToolCall["refs"]): Record<string, string | readonly string[]> | undefined {
    return refs === undefined
      ? undefined
      : Object.fromEntries(
          Object.entries(refs).map(([input, given]) => [input, Array.isArray(given) ? given.map((reference: StudioReference) => reference.id) : (given as StudioReference).id]),
        );
  }

  #status(server: ServerId): ServerStatus {
    return {
      server,
      availability: "reachable",
      tools: SERVER_INVENTORY[server].tools.map((tool) => tool.name),
      features: DEFAULT_FEATURES[server] ?? [],
      ...this.#script.servers?.[server],
    };
  }

  /** The stored reference when this exact version was issued here. */
  #known(reference: StudioReference): Stored | undefined {
    const stored = this.#store.get(reference.id);
    return stored !== undefined && stored.reference.lineage === reference.lineage && stored.reference.version === reference.version
      ? stored
      : undefined;
  }

  #latestVersion(lineage: string): number {
    return Math.max(0, ...this.references().filter((reference) => reference.lineage === lineage).map((reference) => reference.version));
  }

  #isStale(parent: StudioReference): boolean {
    return parent.version < this.#latestVersion(parent.lineage);
  }

  #stale(parent: StudioReference): [StudioErrorCode, string, string] {
    return [
      "STALE_REFERENCE",
      `Version ${parent.version} of ${parent.label ?? parent.kind} has been superseded.`,
      "Reload the latest version and try again.",
    ];
  }

  /** Every rule a call must pass before a server would see it, in the order a real host checks them. */
  #check(request: ToolCall): [StudioErrorCode, string, string?] | undefined {
    const key = `${request.server}/${request.tool}`;
    const status = this.#status(request.server);
    if (status.availability !== "reachable") {
      return ["SERVER_UNAVAILABLE", `${request.server} is ${status.availability.replace("_", " ")}.`, "Check the server's setup, then retry."];
    }
    const tool = findTool(request.server, request.tool);
    if (tool === undefined || !status.tools.includes(request.tool)) return ["TOOL_UNAVAILABLE", `${request.server} does not list ${request.tool}.`];

    const args = request.args ?? {};
    const refs = request.refs ?? {};
    const named = [...Object.keys(args), ...Object.keys(refs)];
    if (tool.delivery.kind === "file" || requiresPath(tool)) {
      return ["PATH_REJECTED", `${key} would pass a local path or write a server file.`, "Use the inline-data tools instead."];
    }

    const inputs = inputsOf(tool);
    const unexpected = named.filter((input) => !inputs.includes(input));
    if (unexpected.length > 0) return ["INVALID_PARAMETER", `${request.tool} has no input ${unexpected.join(", ")}.`];
    const alternatives = alternativeError(tool, named);
    if (alternatives !== undefined) return ["INVALID_PARAMETER", alternatives];
    const given = Object.values(refs).flatMap((value): StudioReference[] => (Array.isArray(value) ? [...value] : [value as StudioReference]));
    const references = request.parent === undefined ? given : [...given, request.parent];
    const unknown = references.find((reference) => this.#known(reference) === undefined);
    if (unknown !== undefined) return ["RESOURCE_NOT_FOUND", `${unknown.id} was not issued by this host.`];
    const missing = tool.required.filter((input) => !named.includes(input));
    if (missing.length > 0) return ["INVALID_PARAMETER", `${request.tool} needs ${missing.join(", ")}.`];
    const chunkSource = this.#chunkArtifactSource(request);
    if (chunkSource !== undefined && this.#chunkInputReference(request, chunkSource) === undefined) {
      return ["RESOURCE_NOT_FOUND", `${request.tool} needs a ${chunkSource.delivery.mediaType} reference from this host.`];
    }
    const declaredPathInputs = tool.pathInputs ?? [];
    const invalidPathData = declaredPathInputs.some((input) => Object.hasOwn(args, input) && !isInlinePathInput(args[input]));
    if (named.some((input) => PATH_INPUT.test(input)) || invalidPathData || leaksLocalPath(args)) {
      return ["PATH_REJECTED", `${key} would pass a local path or write a server file.`, "Use the inline-data tools instead."];
    }

    if (request.parent !== undefined && this.#isStale(request.parent)) return this.#stale(request.parent);
    return undefined;
  }

  /** Issues a reference per product; the first of the parent's kind becomes its next version. */
  #mint(request: ToolCall, fixture: StudioFixture): StudioReference[] {
    const { parent } = request;
    let continued = false;
    return (fixture.produces ?? []).map((product) => {
      const id = `ref-${this.#nextReference++}`;
      const continues = parent !== undefined && !continued && product.kind === parent.kind;
      continued ||= continues;
      const label = continues ? parent.label : product.label;
      const reference: StudioReference = {
        id,
        kind: product.kind,
        lineage: continues ? parent.lineage : id,
        version: continues ? this.#latestVersion(parent.lineage) + 1 : 1,
        mediaType: referenceMediaType(product.kind, label, product.mediaType),
        provenance: { origin: request.server, tool: request.tool, ...(parent === undefined ? {} : { parent: parent.id }) },
        ...(label === undefined ? {} : { label }),
      };
      this.#store.set(id, { reference, content: product.content });
      return reference;
    });
  }

  #chunkArtifactSource(
    request: ToolCall,
  ): (ToolContract & { delivery: Extract<ToolContract["delivery"], { kind: "artifact" }> }) | undefined {
    return SERVER_INVENTORY[request.server].tools.find(
      (tool) => tool.delivery.kind === "artifact" && tool.delivery.chunkTool === request.tool,
    ) as (ToolContract & { delivery: Extract<ToolContract["delivery"], { kind: "artifact" }> }) | undefined;
  }

  #chunkInputReference(
    request: ToolCall,
    source: ToolContract & { delivery: Extract<ToolContract["delivery"], { kind: "artifact" }> },
  ): StudioReference | undefined {
    const { idKey, mediaType } = source.delivery;
    const fromGiven = request.refs?.[idKey];
    const fromRef = Array.isArray(fromGiven) ? undefined : (fromGiven as StudioReference | undefined);
    const refMatch = fromRef !== undefined && this.#known(fromRef)?.reference.mediaType === mediaType ? fromRef : undefined;
    const fromArg = request.args?.[idKey];
    const argMatch =
      typeof fromArg === "string" && this.#store.get(fromArg)?.reference.mediaType === mediaType ? this.#store.get(fromArg)?.reference : undefined;
    if (fromRef !== undefined && refMatch === undefined) return undefined;
    if (fromArg !== undefined && argMatch === undefined) return undefined;
    if (refMatch !== undefined && argMatch !== undefined && refMatch.id !== argMatch.id) return undefined;
    return refMatch ?? argMatch;
  }

  #chunkReference(request: ToolCall, data: Record<string, unknown>, references: readonly StudioReference[]): StudioReference | undefined {
    const source = this.#chunkArtifactSource(request);
    if (source !== undefined) {
      const fromInput = this.#chunkInputReference(request, source);
      if (fromInput !== undefined) return fromInput;
    }

    const rawId = data.artifact_id;
    if (typeof rawId !== "string") return undefined;
    const opaque = this.#store.get(rawId)?.reference;
    if (opaque !== undefined) return opaque;
    if (references.length === 1) return references[0];
    const matchingProducts = references.filter((reference) => {
      const stored = this.#store.get(reference.id);
      return stored?.content.encoding === "base64" && stored.content.base64 === data.data_b64;
    });
    if (matchingProducts.length === 1) return matchingProducts[0];
    const matchingStored = [...this.#store.values()].filter((stored) => stored.artifactId === rawId);
    return matchingStored.length === 1 ? matchingStored[0]?.reference : undefined;
  }

  #rememberArtifact(reference: StudioReference, rawId: unknown): boolean {
    if (typeof rawId !== "string") return false;
    const stored = this.#store.get(reference.id);
    if (stored === undefined) return false;
    stored.artifactId = rawId;
    return true;
  }

  /** Puts opaque reference ids wherever a server returned an artifact id. */
  #withReferences(
    request: ToolCall,
    data: Record<string, unknown>,
    references: readonly StudioReference[],
  ): Record<string, unknown> | undefined {
    const delivery = findTool(request.server, request.tool)?.delivery;
    if (delivery?.kind === "artifact" && Object.hasOwn(data, delivery.idKey)) {
      const artifact = references.find((reference) => reference.mediaType === delivery.mediaType);
      if (artifact === undefined || !this.#rememberArtifact(artifact, data[delivery.idKey])) return undefined;
      data[delivery.idKey] = artifact.id;
      return data;
    }
    if (delivery?.kind === "chunk" && Object.hasOwn(data, "artifact_id")) {
      const artifact = this.#chunkReference(request, data, references);
      if (artifact === undefined || !this.#rememberArtifact(artifact, data.artifact_id)) return undefined;
      data.artifact_id = artifact.id;
    }
    return data;
  }
}
