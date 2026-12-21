// Turns the page's ToolCall into the exact call the host makes, or says why not. Every rule is
// checked before any server is started or called: a known server and an allow-listed tool the page
// may name, plain JSON arguments within the bound, no path anywhere (by input name or by value),
// only the tool's own inputs, and references the host issued. A `refs` entry becomes the score's
// text in the arguments; a `parent` must be the newest version of its lineage. An input that names
// a server artifact (get_score_xml's audio_id) takes only the id of a reference this host copied
// from that server's artifact, and the server receives its own id in its place.

import { leaksLocalPath, type StudioReference } from "@sheet-music-mcp/ui-kit/studio/references";
import { studioError, type StudioError } from "@sheet-music-mcp/ui-kit/studio/StudioHost";
import { findTool, pathInputs, SERVER_INVENTORY, type ServerId, type ToolContract } from "@sheet-music-mcp/ui-kit/studio/serverInventory";
import { isKnownServer, isPageCallable } from "./allowlist.ts";
import type { ReferenceStore } from "./referenceStore.ts";

/** The largest `args` object a call may carry, as JSON. Content from `refs` is not counted. */
export const MAX_ARGS_BYTES = 64 * 1024;

/** Inputs that take a score's MusicXML text, which a `refs` entry may supply. */
const SCORE_TEXT_INPUTS: ReadonlySet<string> = new Set(["musicxml"]);
const PATH_NAME = /(^|_)path$/;
const PATH_HINT = "Import the file into the Studio and use the score instead.";

/** An artifact input the host translated: the page's reference id and the server's own id. */
export interface ArtifactInput {
  input: string;
  referenceId: string;
  serverId: string;
}

/** The inputs that name one of this server's artifacts: the id keys of its artifact tools. */
function artifactKeys(server: ServerId): ReadonlySet<string> {
  const keys = new Set<string>();
  for (const tool of SERVER_INVENTORY[server].tools) if (tool.delivery.kind === "artifact") keys.add(tool.delivery.idKey);
  return keys;
}

export interface CallPlan {
  ok: true;
  server: ServerId;
  tool: ToolContract;
  /** The arguments the server receives: the page's, plus the text of each referenced score. */
  args: Record<string, unknown>;
  parent?: StudioReference;
  /** The first referenced score, whose label a product takes. */
  source?: StudioReference;
  /** Artifact inputs translated to the server's ids; the result gets the page's ids back. */
  artifacts: ArtifactInput[];
}

export type PlanOutcome = CallPlan | { ok: false; error: StudioError };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function refused(code: StudioError["code"], message: string, hint?: string): PlanOutcome {
  return { ok: false, error: studioError(code, message, hint) };
}

function jsonSize(value: unknown): number | undefined {
  try {
    return Buffer.byteLength(JSON.stringify(value), "utf8");
  } catch {
    return undefined;
  }
}

export function planCall(call: unknown, store: ReferenceStore, maxArgsBytes: number = MAX_ARGS_BYTES): PlanOutcome {
  if (!isRecord(call) || typeof call.server !== "string" || typeof call.tool !== "string" || !isKnownServer(call.server)) {
    return refused("TOOL_UNAVAILABLE", "The Studio host does not know this server.");
  }
  const server = call.server;
  const tool = isPageCallable(server, call.tool) ? findTool(server, call.tool) : undefined;
  if (tool === undefined) return refused("TOOL_UNAVAILABLE", `The Studio host does not call this tool on ${server}.`);

  const args = call.args ?? {};
  const refs = call.refs ?? {};
  if (!isRecord(args) || !isRecord(refs)) return refused("INVALID_INPUT", "Tool arguments and references must be objects.");
  const size = jsonSize(args);
  if (size === undefined) return refused("INVALID_INPUT", "Tool arguments must be plain JSON values.");
  if (size > maxArgsBytes) return refused("FILE_TOO_LARGE", `The request is larger than ${Math.floor(maxArgsBytes / 1024)} KiB.`);

  const named = [...Object.keys(args), ...Object.keys(refs)];
  const pathNames = new Set(pathInputs(tool));
  if (named.some((name) => PATH_NAME.test(name) || pathNames.has(name)) || leaksLocalPath(args)) {
    return refused("PATH_REJECTED", "The Studio host does not pass local file paths to a server.", PATH_HINT);
  }
  const inputs = new Set([...tool.required, ...tool.optional]);
  const unknown = named.filter((name) => !inputs.has(name));
  if (unknown.length > 0) return refused("INVALID_PARAMETER", `${tool.name} has no input ${unknown.join(", ")}.`);
  const twice = Object.keys(refs).filter((name) => Object.hasOwn(args, name));
  if (twice.length > 0) return refused("INVALID_PARAMETER", `${twice.join(", ")} is given both as a value and as a reference.`);

  const resolved: Record<string, unknown> = { ...args };
  let source: StudioReference | undefined;
  for (const [input, given] of Object.entries(refs)) {
    if (!SCORE_TEXT_INPUTS.has(input)) return refused("INVALID_PARAMETER", `${tool.name} takes no reference for ${input}.`);
    const reference = store.find(given);
    if (reference === undefined) return refused("RESOURCE_NOT_FOUND", "The score reference was not issued by this Studio host.");
    if (reference.kind !== "score") return refused("INVALID_PARAMETER", `${input} needs a score reference.`);
    resolved[input] = store.content(reference).toString("utf8");
    source ??= reference;
  }

  const artifacts: ArtifactInput[] = [];
  const keys = artifactKeys(server);
  for (const input of Object.keys(args)) {
    if (!keys.has(input)) continue;
    const given = args[input];
    if (typeof given !== "string") return refused("INVALID_PARAMETER", `${input} must be a reference id.`);
    const found = store.artifactReference(given, server);
    if (found === undefined) return refused("RESOURCE_NOT_FOUND", `The ${input} reference was not issued by this Studio host.`, "Prepare it again.");
    resolved[input] = found.artifact.id;
    artifacts.push({ input, referenceId: given, serverId: found.artifact.id });
  }

  let parent: StudioReference | undefined;
  if (call.parent !== undefined) {
    parent = store.find(call.parent);
    if (parent === undefined) return refused("RESOURCE_NOT_FOUND", "The parent reference was not issued by this Studio host.");
    if (store.isStale(parent)) {
      return refused("STALE_REFERENCE", `Version ${parent.version} of ${parent.label ?? parent.kind} has been superseded.`, "Reload the latest version and try again.");
    }
  }

  const missing = tool.required.filter((input) => !named.includes(input));
  if (missing.length > 0) return refused("INVALID_PARAMETER", `${tool.name} needs ${missing.join(", ")}.`);

  return {
    ok: true,
    server,
    tool,
    args: resolved,
    artifacts,
    ...(parent === undefined ? {} : { parent }),
    ...(source === undefined ? {} : { source }),
  };
}
