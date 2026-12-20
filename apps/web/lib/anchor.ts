import type { Anchor } from "@nodemind/schemas";

/**
 * Map a rendered-markdown selection back to raw markdown offsets (UTF-16).
 * Exact substring match; with several matches, the one nearest `expected` wins.
 * Returns null when the selection doesn't occur verbatim in `raw`.
 */
export function findAnchor(raw: string, selected: string, expected: number): Extract<Anchor, { kind: "text" }> | null {
  const s = selected.trim();
  if (!s) return null;
  let best = -1;
  for (let i = raw.indexOf(s); i !== -1; i = raw.indexOf(s, i + 1)) {
    if (best === -1 || Math.abs(i - expected) < Math.abs(best - expected)) best = i;
  }
  return best === -1 ? null : { kind: "text", start: best, end: best + s.length, text: s };
}

/** Fallback when the selection can't be anchored: quote it in the question. */
export function quoteSelection(selected: string, question: string): string {
  const quote = selected.trim().split("\n").map((l) => `> ${l}`).join("\n");
  return question ? `${quote}\n\n${question}` : quote;
}
