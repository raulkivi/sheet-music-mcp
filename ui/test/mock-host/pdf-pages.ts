// Stand-in for omr-mcp's PDF reading in the mock host: counts the pages of a PDF sent as a data URL
// and names the file. A real server given a path reports the file's base name; a data URL carries no
// name, so the mock reads the PDF's /Title. Runs in the browser: no Node APIs.

export interface PdfDescription {
  pages: number;
  file: string;
}

export function describePdf(text: string): PdfDescription | undefined {
  if (!text.startsWith("%PDF-")) return undefined;
  const pages = (text.match(/\/Type\s*\/Page(?![A-Za-z])/g) ?? []).length;
  if (pages === 0) return undefined;
  const title = /\/Title\s*\(([^)]*)\)/.exec(text)?.[1];
  return { pages, file: title === undefined || title === "" ? "inline image" : title };
}

/** The decoded text of a `data:application/pdf;base64,...` URL; undefined for anything else. */
export function pdfDataUrl(value: string): string | undefined {
  const match = /^data:application\/pdf;base64,([A-Za-z0-9+/]*={0,2})$/i.exec(value);
  if (match === null) return undefined;
  try {
    return atob(match[1] as string);
  } catch {
    return undefined;
  }
}
