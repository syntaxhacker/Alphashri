/**
 * One taxonomy for backtest/transport failures, shared by the backtest page and
 * the walk-forward panel. Each caller keeps its own copy and hint wording, but
 * which class a message belongs to (and therefore whether a retry can help) is
 * decided in exactly one place.
 */
export type RunErrorKind = "network" | "server" | "validation" | "candles" | "other";

export function classifyRunError(message: string): RunErrorKind {
  if (/failed to fetch|network\s*error|load failed|network request failed|fetch failed/i.test(message)) {
    return "network";
  }
  if (/\b5\d{2}\b|internal server error|bad gateway|service unavailable|gateway time-?out|server error/i.test(message)) {
    return "server";
  }
  if (/invalid parameters|must be|required|validation/i.test(message)) {
    return "validation";
  }
  if (/could not load .*candles/i.test(message)) {
    return "candles";
  }
  return "other";
}
