// Picks the score renderer: the first candidate that starts and loads the score wins.

import { RendererUnavailable, ScoreLoadError, type RendererFactory, type ScoreRenderer } from "./ScoreRenderer.ts";

export interface OpenScoreOptions {
  signal?: AbortSignal;
}

/**
 * Lays out and loads `xml` with the first candidate that works. An engine that cannot start
 * (CSP refusing WebAssembly) or reports RendererUnavailable passes to the next; an unreadable
 * score (ScoreLoadError) stops the search, since every engine reads it the same way.
 */
export async function openScore(
  xml: string,
  containerWidth: number,
  candidates: readonly RendererFactory[],
  options: OpenScoreOptions = {},
): Promise<ScoreRenderer> {
  const failures: string[] = [];
  for (const create of candidates) {
    if (options.signal?.aborted) {
      throw new DOMException("Score opening was canceled.", "AbortError");
    }
    try {
      const renderer = await create();
      if (options.signal?.aborted) {
        throw new DOMException("Score opening was canceled.", "AbortError");
      }
      renderer.layout(containerWidth);
      await renderer.load(xml);
      if (options.signal?.aborted) {
        throw new DOMException("Score opening was canceled.", "AbortError");
      }
      return renderer;
    } catch (error) {
      if (options.signal?.aborted) throw error;
      if (error instanceof ScoreLoadError) throw error;
      failures.push(error instanceof Error ? error.message : String(error));
    }
  }
  throw new RendererUnavailable(`No score renderer could start: ${failures.join("; ")}`);
}
