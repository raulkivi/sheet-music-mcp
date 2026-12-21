// The host's reference store: what the page holds as opaque StudioReferences, kept by the host.
// Content lives in one folder inside this run's folder, one file per reference, named by the
// reference's random id; nothing a request supplies ever becomes part of a file name or path.
// The version graph (lineage and version) is in memory and ends with the run. References whose
// content another keeper holds (the library's scores, library.ts) are adopted with a reader for
// that content; they keep their ids across runs.

import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  isStudioReference,
  type Provenance,
  type ReferenceKind,
  type StudioReference,
} from "@sheet-music-mcp/ui-kit/studio/references";

/** The most content one run keeps, uploads and copied server results together. */
export const DEFAULT_MAX_TOTAL_BYTES = 1024 * 1024 * 1024;

/** The store's folder inside the run folder. */
export const REFERENCE_FOLDER = "references";

export interface NewReference {
  kind: ReferenceKind;
  mediaType: string;
  bytes: Uint8Array;
  provenance: Provenance;
  label?: string;
  /** The reference this product derives from; a product of the same kind continues its lineage. */
  continues?: StudioReference;
  /** The server artifact the content was copied from; kept in memory, never shown to the page. */
  artifact?: ServerArtifact;
}

/** A server's own artifact id, which a later call to the same server may need (get_score_xml). */
export interface ServerArtifact {
  server: string;
  id: string;
}

function newReferenceId(): string {
  return `ref-${randomBytes(16).toString("hex")}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export class ReferenceStore {
  readonly folder: string;
  readonly #newId: () => string;
  readonly #issued = new Map<string, StudioReference>();
  readonly #latest = new Map<string, number>();
  readonly #artifacts = new Map<string, ServerArtifact>();
  readonly #sizes = new Map<string, number>();
  /** Readers of content kept outside the run folder, by reference id. */
  readonly #external = new Map<string, () => Buffer | undefined>();
  readonly #maxTotalBytes: number;
  #totalBytes = 0;

  private constructor(folder: string, newId: () => string, maxTotalBytes: number) {
    this.folder = folder;
    this.#newId = newId;
    this.#maxTotalBytes = maxTotalBytes;
  }

  /** Creates the store's own folder (mode 0700) in the run folder; refuses one that exists. */
  static create(runFolder: string, newId: () => string = newReferenceId, maxTotalBytes: number = DEFAULT_MAX_TOTAL_BYTES): ReferenceStore {
    const folder = join(runFolder, REFERENCE_FOLDER);
    mkdirSync(folder, { mode: 0o700 });
    return new ReferenceStore(folder, newId, maxTotalBytes);
  }

  /** True when the run's storage still takes this much content. Nothing is ever removed in a run. */
  hasRoomFor(bytes: number): boolean {
    return this.#totalBytes + bytes <= this.#maxTotalBytes;
  }

  /** Stores the content and issues its reference. Throws when the reference would not be opaque. */
  add(item: NewReference): StudioReference {
    if (!this.hasRoomFor(item.bytes.length)) throw new Error("The reference store is full.");
    const id = this.#newId();
    const continues = item.continues !== undefined && item.continues.kind === item.kind ? this.find(item.continues) : undefined;
    const lineage = continues?.lineage ?? id;
    const label = item.label ?? continues?.label;
    const reference: StudioReference = {
      id,
      kind: item.kind,
      lineage,
      version: continues === undefined ? 1 : (this.#latest.get(lineage) ?? 0) + 1,
      mediaType: item.mediaType,
      provenance: { ...item.provenance },
      ...(label === undefined ? {} : { label }),
    };
    if (!isStudioReference(reference) || this.#issued.has(id)) throw new Error("The host could not issue an opaque reference.");
    // "wx": never through a file or link that is already there.
    writeFileSync(join(this.folder, id), item.bytes, { mode: 0o600, flag: "wx" });
    this.#totalBytes += item.bytes.length;
    this.#sizes.set(id, item.bytes.length);
    this.#issued.set(id, reference);
    if (item.artifact !== undefined) this.#artifacts.set(id, { ...item.artifact });
    this.#latest.set(lineage, Math.max(reference.version, this.#latest.get(lineage) ?? 0));
    return reference;
  }

  /**
   * Adopts a reference whose content another keeper holds (a library score), with a reader for that
   * content. It does not count against the run's storage. False when the reference is malformed or
   * its id was already issued.
   */
  adopt(reference: StudioReference, size: number, read: () => Buffer | undefined): boolean {
    if (!isStudioReference(reference) || this.#issued.has(reference.id)) return false;
    const adopted: StudioReference = { ...reference, provenance: { ...reference.provenance } };
    this.#issued.set(adopted.id, adopted);
    this.#sizes.set(adopted.id, size);
    this.#external.set(adopted.id, read);
    this.#latest.set(adopted.lineage, Math.max(adopted.version, this.#latest.get(adopted.lineage) ?? 0));
    return true;
  }

  /**
   * Forgets a reference: it is not found any more, its run file (if any) is removed, and its
   * lineage's latest version is recomputed from the references that remain.
   */
  forget(id: string): void {
    const reference = this.#issued.get(id);
    if (reference === undefined) return;
    this.#issued.delete(id);
    this.#artifacts.delete(id);
    const size = this.#sizes.get(id) ?? 0;
    this.#sizes.delete(id);
    if (!this.#external.delete(id)) {
      this.#totalBytes -= size;
      try {
        unlinkSync(join(this.folder, id));
      } catch {
        // Already gone.
      }
    }
    let latest = 0;
    for (const other of this.#issued.values()) if (other.lineage === reference.lineage) latest = Math.max(latest, other.version);
    if (latest === 0) this.#latest.delete(reference.lineage);
    else this.#latest.set(reference.lineage, latest);
  }

  /** The issued reference when `value` names exactly it (id, lineage, version, kind), else undefined. */
  find(value: unknown): StudioReference | undefined {
    if (!isRecord(value) || typeof value.id !== "string") return undefined;
    const issued = this.#issued.get(value.id);
    if (issued === undefined) return undefined;
    return issued.lineage === value.lineage && issued.version === value.version && issued.kind === value.kind ? issued : undefined;
  }

  /** The issued reference with this id, when its content came from an artifact of this server. */
  artifactReference(id: string, server: string): { reference: StudioReference; artifact: ServerArtifact } | undefined {
    const artifact = this.#artifacts.get(id);
    const reference = this.#issued.get(id);
    if (artifact === undefined || reference === undefined || artifact.server !== server) return undefined;
    return { reference, artifact: { ...artifact } };
  }

  /** True when a newer version of the reference's lineage exists. */
  isStale(reference: StudioReference): boolean {
    return reference.version < (this.#latest.get(reference.lineage) ?? 0);
  }

  /** The size in bytes of an issued reference's content (0 for one it did not issue). */
  size(reference: StudioReference): number {
    const issued = this.find(reference);
    return issued === undefined ? 0 : (this.#sizes.get(issued.id) ?? 0);
  }

  /** The content of an issued reference. */
  content(reference: StudioReference): Buffer {
    const issued = this.find(reference);
    if (issued === undefined) throw new Error("The host did not issue this reference.");
    const external = this.#external.get(issued.id);
    if (external === undefined) return readFileSync(join(this.folder, issued.id));
    const bytes = external();
    if (bytes === undefined) throw new Error("The kept content could not be read.");
    return bytes;
  }
}
