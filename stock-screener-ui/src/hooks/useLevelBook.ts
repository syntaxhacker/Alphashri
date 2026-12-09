import { createEffect, createResource, createSignal, onCleanup, type Accessor } from "solid-js";
import { fetchLevelBook } from "@/api/levels";
import type { LevelBookPayload } from "@/types/levels";

/**
 * The precomputed LevelBook for a chart symbol, plus an on-demand live
 * recompute.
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
export interface LevelBookAccessor
  extends Accessor<LevelBookPayload | null | undefined> {
  /** Recompute this symbol's book from candles (`source=live`) once. */
  refreshLive: () => void;
}

/** One pending live recompute, scoped to the symbol/timeframe it was asked for. */
interface LiveIntent {
  symbol: string;
  timeframe: string;
  seq: number;
}

export function useLevelBook(
  symbol: Accessor<string | null | undefined>,
  enabled: Accessor<boolean> = () => true,
  timeframe: Accessor<string> = () => "1D",
): LevelBookAccessor {
  let controller: AbortController | null = null;
  // Kept reactive so a symbol/timeframe switch drops a stale intent: a later
  // fetch for a different key must never inherit this symbol's live request.
  const [liveIntent, setLiveIntent] = createSignal<LiveIntent | null>(null);
  let lastKey: string | null = null;
  let lastBook: LevelBookPayload | null = null;

  const baseKey = () => {
    const value = enabled() ? String(symbol() ?? "").trim().toUpperCase() : "";
    if (!value) return null;
    return `${value}|${timeframe() || "1D"}`;
  };

  const key = () => {
    const base = baseKey();
    if (!base) return null;
    const intent = liveIntent();
    // The marker only survives while the same symbol/timeframe is active, so
    // it is consumed by exactly one fetch and never leaks into a later one.
    return intent && `${intent.symbol}|${intent.timeframe}` === base
      ? `${base}|live#${intent.seq}`
      : base;
  };

  const [book] = createResource(key, async (request, info) => {
    const marker = request.indexOf("|live#");
    const isLive = marker >= 0;
    const base = isLive ? request.slice(0, marker) : request;
    const split = base.lastIndexOf("|");
    const value = split > 0 ? base.slice(0, split) : base;
    const tf = split > 0 ? base.slice(split + 1) : "1D";

    controller?.abort();
    const current = new AbortController();
    controller = current;
    try {
      const payload = await fetchLevelBook(value, tf, {
        signal: current.signal,
        source: isLive ? "live" : "auto",
      });
      lastKey = base;
      lastBook = payload;
      return payload;
    } catch {
      // Abort is expected when the symbol/timeframe changes or a live refresh
      // supersedes an in-flight fetch. A failed live recompute keeps the book
      // already painted for this key instead of blanking the overlay.
      if (!current.signal.aborted && isLive && lastKey === base) {
        return lastBook ?? info.value ?? null;
      }
      return null;
    }
  });

  // Moving to another symbol/timeframe discards the live marker. Without this,
  // returning to a previously refreshed symbol would silently compute live
  // again instead of reading the (now fresher) stored book.
  createEffect(() => {
    const base = baseKey();
    const intent = liveIntent();
    if (intent && base !== `${intent.symbol}|${intent.timeframe}`) {
      setLiveIntent(null);
    }
  });

  const refreshLive = () => {
    const base = baseKey();
    if (!base) return;
    const split = base.lastIndexOf("|");
    setLiveIntent({
      symbol: base.slice(0, split),
      timeframe: base.slice(split + 1),
      seq: (liveIntent()?.seq ?? 0) + 1,
    });
  };

  onCleanup(() => controller?.abort());

  return Object.assign(book, { refreshLive }) as LevelBookAccessor;
}
