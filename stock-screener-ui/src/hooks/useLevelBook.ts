import { createResource, onCleanup, type Accessor } from "solid-js";
import { fetchLevelBook } from "@/api/levels";
import type { LevelBookPayload } from "@/types/levels";

/**
 * The precomputed LevelBook for a chart symbol.
 *
 * This is the single source for reference levels (S/R, 52W, PDH/PDL/PDC,
 * pivots, VWAP). A missing snapshot or transient failure is non-fatal: the
 * chart simply has no LevelBook overlay. US and historical replay charts
 * disable the read because the snapshot is current-session India data.
 *
 * `timeframe` defaults to the daily book. The chart keeps the daily default:
 * its reference levels are session/daily levels even when candles are
 * intraday.
 */
export function useLevelBook(
  symbol: Accessor<string | null | undefined>,
  enabled: Accessor<boolean> = () => true,
  timeframe: Accessor<string> = () => "1D",
) {
  let controller: AbortController | null = null;

  const key = () => {
    const value = enabled() ? String(symbol() ?? "").trim().toUpperCase() : "";
    return value ? `${value}|${timeframe() || "1D"}` : null;
  };

  const [book] = createResource(key, async (request) => {
    const split = request.lastIndexOf("|");
    const value = split > 0 ? request.slice(0, split) : request;
    const tf = split > 0 ? request.slice(split + 1) : "1D";

    controller?.abort();
    const current = new AbortController();
    controller = current;
    try {
      return await fetchLevelBook(value, tf, { signal: current.signal });
    } catch {
      // Abort is expected when the symbol or timeframe changes mid-flight.
      return null;
    }
  });

  onCleanup(() => controller?.abort());

  return book as Accessor<LevelBookPayload | null | undefined>;
}
