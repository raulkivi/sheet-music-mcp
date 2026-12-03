// Where each recognized page came from. omr-mcp reports `page_sources` ({file, page} per page, in
// the order of `pages`) only when an input was a PDF. Pure.

export interface PageSource {
  file: string;
  page: number;
}

/** Shown in the Import panel when omr-mcp does not report its optional `pdf` feature. */
export const PDF_MISSING_HINT =
  "PDF import needs the omr-mcp `pdf` extra. Run `uv sync --extra pdf` in omr-mcp, then restart the server.";

export function readPageSources(data: Readonly<Record<string, unknown>>): PageSource[] | undefined {
  const raw = data.page_sources;
  if (!Array.isArray(raw) || raw.length === 0) return undefined;
  const sources: PageSource[] = [];
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) return undefined;
    const { file, page } = entry as Record<string, unknown>;
    if (typeof file !== "string" || file.length === 0 || !Number.isInteger(page) || (page as number) < 1) return undefined;
    sources.push({ file, page: page as number });
  }
  return sources;
}

/** One imported file of a request, in request order. */
export interface ImportedSource {
  name: string;
  kind: "pdf" | "image";
}

const UNNAMED_PDF = "the PDF";
const INLINE_PDF = /^inline PDF(?: (\d+))?$/;

/**
 * Replaces the server's "inline PDF", "inline PDF N" and "inline image" by the imported file names.
 * The server never sees a file name, so the match is by order: the N-th PDF (PDFs only, 1-based) or the
 * k-th image. A lone "inline PDF" is the request's only PDF. Other names are kept as they are.
 */
export function resolvePageSources(
  sources: readonly PageSource[],
  imported: readonly ImportedSource[],
): PageSource[] {
  const pdfs = imported.filter((item) => item.kind === "pdf");
  const images = imported.filter((item) => item.kind === "image");
  let imageIndex = 0;
  return sources.map((source) => {
    const inlineImage = source.file === "inline image";
    const name = inlineImage ? images[imageIndex]?.name : undefined;
    if (inlineImage) imageIndex += 1;
    if (inlineImage) return { ...source, file: name || source.file };
    const match = INLINE_PDF.exec(source.file);
    if (match === null) return source;
    const wanted = match[1] === undefined ? (pdfs.length === 1 ? 0 : -1) : Number(match[1]) - 1;
    return { ...source, file: pdfs[wanted]?.name || UNNAMED_PDF };
  });
}

/** "Page 3 of handout.pdf" for the page at `index` (0-based), clamped into the list. */
export function pageLabel(sources: readonly PageSource[], index: number): string | undefined {
  const source = sources[Math.min(Math.max(index, 0), sources.length - 1)];
  return source === undefined ? undefined : `Page ${source.page} of ${source.file}`;
}
