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

/** "Page 3 of handout.pdf" for the page at `index` (0-based), clamped into the list. */
export function pageLabel(sources: readonly PageSource[], index: number): string | undefined {
  const source = sources[Math.min(Math.max(index, 0), sources.length - 1)];
  return source === undefined ? undefined : `Page ${source.page} of ${source.file}`;
}
