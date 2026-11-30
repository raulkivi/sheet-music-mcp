// Opaque references to scores and generated media: what the Studio holds instead of a local path,
// a server artifact id or bytes. Only the host maps a reference to where its content lives.

/** What a reference points at. */
export const REFERENCE_KINDS = ["score", "audio", "pdf", "svg", "comparison", "source-image"] as const;
export type ReferenceKind = (typeof REFERENCE_KINDS)[number];

/** The media type each kind of content is delivered as. */
export const REFERENCE_MEDIA_TYPES: Readonly<Record<ReferenceKind, string>> = {
  score: "application/vnd.recordare.musicxml+xml",
  audio: "audio/wav",
  pdf: "application/pdf",
  svg: "image/svg+xml",
  comparison: "application/json",
  "source-image": "image/jpeg",
};

const EXTENSIONS: Readonly<Record<ReferenceKind, string>> = {
  score: ".musicxml",
  audio: ".wav",
  pdf: ".pdf",
  svg: ".svg",
  comparison: ".json",
  "source-image": ".jpg",
};

const IMAGE_EXTENSIONS: Readonly<Record<string, string>> = {
  ".avif": "image/avif",
  ".bmp": "image/bmp",
  ".gif": "image/gif",
  ".heic": "image/heic",
  ".heif": "image/heif",
  ".jpeg": "image/jpeg",
  ".jpg": "image/jpeg",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".tif": "image/tiff",
  ".tiff": "image/tiff",
  ".webp": "image/webp",
};

const MEDIA_EXTENSIONS: Readonly<Record<string, string>> = {
  ...Object.fromEntries(Object.entries(IMAGE_EXTENSIONS).map(([extension, mediaType]) => [mediaType, extension])),
  "application/json": ".json",
  "application/octet-stream": ".bin",
  "application/pdf": ".pdf",
  "application/vnd.recordare.musicxml+xml": ".musicxml",
  "audio/wav": ".wav",
  "image/jpeg": ".jpg",
  "image/svg+xml": ".svg",
};

/** Where a reference came from: imported by the host, or produced by a server tool from a parent. */
export interface Provenance {
  origin: "host" | string;
  tool?: string;
  parent?: string;
}

/**
 * A versioned, opaque handle. Every edition of a score shares a lineage; a newer version supersedes
 * the older ones for edits, while older versions stay readable and deliverable.
 */
export interface StudioReference {
  id: string;
  kind: ReferenceKind;
  lineage: string;
  version: number;
  mediaType: string;
  provenance: Provenance;
  label?: string;
}

// Markup delimiters never appear in a path segment, so minified MusicXML never matches.
const POSIX_ABSOLUTE = /(^|[\s"'=:(])\/(?!\/)[^\s/<>"']+(?:\/[^\s<>"']*)?/;
const HOME = /(^|[\s"'=(])~[\\/]/;
const FILE_URL = /\bfile:/i;
const WINDOWS_DRIVE = /(^|[^A-Za-z])[A-Za-z]:[\\/]/;
const UNC = /(^|[\s"'=(])\\\\[^\\\s]+\\/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const BASE64_FIELDS = new Set(["base64", "data_b64", "pcm_b64"]);
const BASE64_IMAGE_FIELDS = new Set(["image", "images"]);

function isBase64(value: string): boolean {
  return value.length >= 16 && value.length % 4 === 0 && BASE64.test(value);
}

function stringLeaks(value: string, explicitBase64 = false): boolean {
  const path = POSIX_ABSOLUTE.test(value) || HOME.test(value) || FILE_URL.test(value) || WINDOWS_DRIVE.test(value) || UNC.test(value);
  return path && !(explicitBase64 && isBase64(value));
}

function pathLeaks(value: unknown, explicitBase64 = false): boolean {
  if (typeof value === "string") return stringLeaks(value, explicitBase64);
  if (Array.isArray(value)) return value.some((item) => pathLeaks(item, explicitBase64));
  if (value === null || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  const encoded = record.encoding === "base64";
  return Object.entries(record).some(([key, item]) => {
    const base64Field = (encoded && key === "base64") || BASE64_FIELDS.has(key) || BASE64_IMAGE_FIELDS.has(key);
    return pathLeaks(item, base64Field);
  });
}

/**
 * True when any string inside the value looks like a local file location (POSIX or Windows
 * absolute path, home-relative path, file: URL or UNC share). Inline MusicXML, ABC, base64 data,
 * measure ranges and web URLs pass.
 */
export function leaksLocalPath(value: unknown): boolean {
  return pathLeaks(value);
}

function isReferenceKind(value: unknown): value is ReferenceKind {
  return typeof value === "string" && (REFERENCE_KINDS as readonly string[]).includes(value);
}

function isOpaqueString(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length > 0 &&
    value !== "." &&
    value !== ".." &&
    !/[\\/]/.test(value) &&
    !leaksLocalPath(value)
  );
}

/** True for a well-formed reference whose id and lineage are opaque tokens, never paths. */
export function isStudioReference(value: unknown): value is StudioReference {
  if (value === null || typeof value !== "object") return false;
  const candidate = value as Partial<StudioReference>;
  const supportedMedia =
    candidate.kind === "source-image"
      ? typeof candidate.mediaType === "string" && candidate.mediaType.startsWith("image/")
      : candidate.kind !== undefined && candidate.mediaType === REFERENCE_MEDIA_TYPES[candidate.kind];
  return (
    isOpaqueString(candidate.id) &&
    isOpaqueString(candidate.lineage) &&
    isReferenceKind(candidate.kind) &&
    Number.isInteger(candidate.version) &&
    (candidate.version as number) >= 1 &&
    typeof candidate.mediaType === "string" &&
    (candidate.kind !== "source-image" || candidate.mediaType === "application/octet-stream" || supportedMedia) &&
    (candidate.kind === "source-image" || supportedMedia) &&
    typeof candidate.provenance === "object" &&
    candidate.provenance !== null &&
    isOpaqueString(candidate.provenance.origin) &&
    (candidate.provenance.tool === undefined ||
      isOpaqueString(candidate.provenance.tool)) &&
    (candidate.provenance.parent === undefined ||
      isOpaqueString(candidate.provenance.parent)) &&
    (candidate.label === undefined ||
      isOpaqueString(candidate.label))
  );
}

/** Resolves the reference's declared type, including host-imported source-image formats. */
export function referenceMediaType(kind: ReferenceKind, label?: string, declared?: string): string {
  if (declared !== undefined) return declared;
  if (kind !== "source-image" || label === undefined) return REFERENCE_MEDIA_TYPES[kind];
  const extension = label.match(/\.[^.\\/]+$/)?.[0]?.toLowerCase();
  return extension === undefined ? REFERENCE_MEDIA_TYPES[kind] : (IMAGE_EXTENSIONS[extension] ?? "application/octet-stream");
}

/**
 * The file name a delivery suggests: the requested name reduced to its base name, or
 * "<label> v<version>", so it can never point into another folder; always with the kind's extension.
 */
export function deliveryName(reference: StudioReference, requested?: string): string {
  const extension = MEDIA_EXTENSIONS[reference.mediaType] ?? EXTENSIONS[reference.kind];
  const fallback = `${reference.kind} v${reference.version}`;
  const base =
    requested === undefined
      ? `${reference.label ?? reference.kind} v${reference.version}`.replace(/[\\/]/g, "-")
      : (requested.split(/[\\/]/).pop() ?? "");
  const safe = base.trim().replace(/^\.+/, "") || fallback;
  return safe.toLowerCase().endsWith(extension) ? safe : `${safe}${extension}`;
}
