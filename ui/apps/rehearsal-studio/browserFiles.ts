// The browser's file picker and download for the page the local Studio host serves (StudioFiles
// in the kit's HttpStudioHost). The picker is a hidden file input; a download is a blob: URL on a
// link with the download attribute. Neither reads or names a path on this computer.

import type { PickedFile, StudioFiles } from "@sheet-music-mcp/ui-kit/studio/HttpStudioHost";
import type { ReferenceKind } from "@sheet-music-mcp/ui-kit/studio/references";

/** The parts of `document` this module uses. */
export interface FilesDocument {
  createElement(tag: "input"): HTMLInputElement;
  createElement(tag: "a"): HTMLAnchorElement;
  body: { append(node: Node): void };
}

/** Object URLs; the browser's URL by default. */
export interface ObjectUrls {
  create(blob: Blob): string;
  revoke(url: string): void;
}

const ACCEPT: Readonly<Partial<Record<ReferenceKind, string>>> = {
  score: ".musicxml,.xml,.mxl,application/vnd.recordare.musicxml+xml,application/vnd.recordare.musicxml",
  "source-image": "image/png,image/jpeg",
  pdf: ".pdf,application/pdf",
};

/** How long a download's object URL stays valid after the click. */
const REVOKE_AFTER_MS = 60_000;

const BROWSER_URLS: ObjectUrls = {
  create: (blob) => URL.createObjectURL(blob),
  revoke: (url) => URL.revokeObjectURL(url),
};

export function browserFiles(doc: FilesDocument, urls: ObjectUrls = BROWSER_URLS): StudioFiles {
  return {
    pick(accept, multiple) {
      const input = doc.createElement("input");
      input.type = "file";
      input.accept = accept.map((kind) => ACCEPT[kind]).filter((value) => value !== undefined).join(",");
      input.multiple = multiple;
      input.hidden = true;
      doc.body.append(input);
      return new Promise<readonly PickedFile[]>((resolve) => {
        const settle = (files: readonly PickedFile[]) => {
          input.remove();
          resolve(files);
        };
        input.addEventListener("change", () => settle(Array.from(input.files ?? [])));
        input.addEventListener("cancel", () => settle([]));
        input.click();
      });
    },
    save(name, mediaType, bytes) {
      const url = urls.create(new Blob([bytes as BlobPart], { type: mediaType }));
      const link = doc.createElement("a");
      link.href = url;
      link.download = name;
      link.rel = "noopener";
      link.hidden = true;
      doc.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => urls.revoke(url), REVOKE_AFTER_MS);
    },
  };
}
