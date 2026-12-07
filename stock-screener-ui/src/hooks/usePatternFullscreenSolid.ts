/**
 * Solid port of src/hooks/usePatternFullscreen (which is still React and
 * cannot mount under SolidJS). Identical state machine and behavior, with
 * accessor-based API: `fullscreen()` instead of a destructured value.
 *
 * The hooks owner should fold this back into src/hooks/usePatternFullscreen.ts
 * once their scope converts; until then this is the report page's local twin.
 */
import { createEffect, createSignal, onCleanup } from "solid-js";
import { TZ_IST } from "@/config/constants";
import type {
  ChartCandle,
  ChartIndicators,
  PatternHitDTO,
  PatternOverlay,
  SRZone,
} from "@/types/chartPatterns";
import { fetchPatternHit, fetchSymbolChart } from "@/api/chartPatterns";
import { fetchQuotes } from "@/api/marketScreener";
import { isMarketOpenNow } from "@/state/holidays";
import {
  newestHit,
  sortHitsNewest,
} from "@/components/patterns/FullscreenPatternList";

export type SymbolChartPayload = Awaited<ReturnType<typeof fetchSymbolChart>>;
const SYMBOL_CHART_CACHE_MS = 60_000;

/**
 * Cache identity for one symbol/timeframe phase. Lookback and replay options
 * change the response, so they belong in the key: a reload that drops or
 * changes them must not reuse a payload fetched with different options.
 */
export function fullscreenChartCacheKey(
  symbol: string,
  tf: string,
  phase: "l" | "p",
  options: {
    lookbackBars?: number | null;
    asOf?: string | null;
    fromDate?: string | null;
  },
): string {
  const lookback = options.lookbackBars ?? "d";
  return `${symbol}|${tf}|${phase}|${lookback}|${options.asOf ?? ""}|${options.fromDate ?? ""}`;
}

const DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/;
const istDayFmt = new Intl.DateTimeFormat("en-CA", {
  timeZone: TZ_IST,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

/**
 * IST session date (`YYYY-MM-DD`) of an ISO timestamp, or null.
 * Daily bars arrive as `18:30Z` (= 00:00 IST of the session), so the raw
 * string's first 10 chars are the *previous* day — always convert to IST.
 * Date-only inputs are already session dates and pass through.
 */
export function istSessionDate(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed === "") return null;
  if (DATE_ONLY_RE.test(trimmed)) return trimmed;
  const ms = Date.parse(trimmed);
  if (Number.isNaN(ms)) return null;
  const parts = istDayFmt.formatToParts(new Date(ms));
  const pick = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${pick("year")}-${pick("month")}-${pick("day")}`;
}

/**
 * Stale markers from a chart payload. A stale-first response can still append
 * today's tape bar to the *displayed* candles while `as_of` stays pinned to the
 * detection frame — so a displayed series newer than `as_of` is current and
 * must not carry a "Cached <old date>" badge over a newer candle.
 *
 * `detectionAsOf` is the base frame whose hits (and their `bars_ago`) were
 * detected. It is a *separate* axis from display freshness: the displayed series
 * may legitimately be newer than the detected one, and the consumer must say so
 * instead of implying the pattern read is current.
 */
const staleFields = (
  chart: SymbolChartPayload,
): Pick<FullscreenChartState, "stale" | "dataAsOf" | "detectionAsOf"> => {
  const candles = chart.candles ?? [];
  const candleDate = istSessionDate(candles.length ? candles[candles.length - 1].t : null);
  const asOfDate = istSessionDate(chart.as_of);
  const detectionAsOf = istSessionDate(chart.detection_as_of);
  if (candleDate && asOfDate && candleDate > asOfDate) {
    return { stale: false, dataAsOf: null, detectionAsOf };
  }
  return chart.stale === true
    ? { stale: true, dataAsOf: chart.as_of ?? null, detectionAsOf }
    : { stale: false, dataAsOf: null, detectionAsOf };
};

export interface FullscreenChartState {
  symbol: string;
  hit: PatternHitDTO | null;
  hits: PatternHitDTO[];
  timeframe: string;
  candles: ChartCandle[];
  overlays: PatternOverlay[];
  /** Indicator series carried by the chart payload (null = absent). */
  indicators: ChartIndicators | null;
  /** Historical reaction zones carried by the chart payload. */
  srZones: SRZone[];
  loading: boolean;
  patternsLoading?: boolean;
  detectPatterns?: boolean;
  asOf: string | null;
  fromDate: string | null;
  stale?: boolean;
  dataAsOf?: string | null;
  /**
   * Completed-session frame (`YYYY-MM-DD`) the open hits were detected on. The
   * displayed series can be newer (today's tape bar is display-only), so a
   * docked panel must label a detection date that trails the last candle.
   */
  detectionAsOf?: string | null;
  /** Latest traded price from the market snapshot; null until it resolves (or on failure). */
  livePrice?: number | null;
  /** Day change % paired with `livePrice`; null when unavailable. */
  liveChange?: number | null;
  /** Chart endpoint failure code (`no_data`, `fetch_timeout`, …). */
  chartError?: string | null;
  /** Human-readable reason shown instead of a blank chart. */
  chartNote?: string | null;
  pinned: boolean;
}

export interface UsePatternFullscreenArgs {
  /** Frame for symbol opens/previews; pass an accessor to track live toolbar state. */
  timeframe: string | (() => string);
  lookbackBars?: number | null | (() => number | null);
  scopeKey?: string | null | (() => string | null);
  resolutionKey?: string | null | (() => string | null);
}

type Readable<T> = T | (() => T);

function readArg<T>(value: Readable<T> | null | undefined, fallback: T): T {
  if (value == null) return fallback;
  return typeof value === "function" ? (value as () => T)() : value;
}

export function fullscreenHitIdentity(hit: PatternHitDTO): string {
  return `${hit.id ?? `${hit.symbol}|${hit.timeframe}|${hit.pattern_id}|${hit.start_date}`}`;
}

export function fullscreenDedupeKey(hit: PatternHitDTO): string {
  return `${hit.symbol}|${hit.timeframe}|${hit.pattern_id}|${hit.start_date}|${hit.end_date}`;
}

/** A hit without a timeframe predates the field; it cannot be proven foreign. */
const hitTimeframeMatches = (hit: PatternHitDTO, tf: string): boolean =>
  !hit.timeframe || hit.timeframe === tf;

const retainHitsForTimeframe = (
  hits: PatternHitDTO[],
  tf: string,
): PatternHitDTO[] => hits.filter((hit) => hitTimeframeMatches(hit, tf));

/**
 * `alignIndicatorSeries` drops every series whose `values.length` differs from
 * the displayed candle count. Phase 2 runs on its own candle frame, so a bar
 * closing between the two requests would otherwise erase the whole bundle.
 */
const indicatorsFitCandles = (
  bundle: ChartIndicators | null,
  candleCount: number,
): boolean => {
  if (!bundle || bundle.aligned !== "candles") return true;
  const series = Array.isArray(bundle.series) ? bundle.series : [];
  return series.every(
    (row) => Array.isArray(row.values) && row.values.length === candleCount,
  );
};

export function usePatternFullscreen(args: UsePatternFullscreenArgs) {
  const readTimeframe = () => readArg(args.timeframe, "1D");
  const readLookbackBars = () =>
    args.lookbackBars === undefined ? null : readArg(args.lookbackBars, null);
  const readScopeKey = () => readArg(args.scopeKey, null);
  const readResolutionKey = () => readArg(args.resolutionKey, null);
  const [fullscreen, setFullscreen] = createSignal<FullscreenChartState | null>(null);
  // Monotonic request token: rapid successive opens must not let a stale
  // fetch overwrite the newer selection.
  let chartRequestToken = 0;
  // Scope/resolution watchers seed on first run so mount never closes the
  // chart or re-fetches a hit.
  let prevScopeKey: string | null = readScopeKey();
  let prevResolutionKey: string | null = readResolutionKey();
  // The hit the user explicitly picked from the list. Reloads (refresh,
  // timeframe, as-of) keep this pick while its identity survives the new
  // payload; a card open or a fresh symbol open clears it so newest wins.
  let selectedHit: PatternHitDTO | null = null;
  // One live-quote poll at most per hook instance: a timer handle plus the
  // AbortController that cancels the in-flight tick whenever the poll is
  // superseded by a new load, a timeframe/as-of change, a close, or cleanup.
  let liveTimer: ReturnType<typeof setInterval> | null = null;
  let liveController: AbortController | null = null;

  // Poll the live quote every 15s while the fullscreen dock/modal is open.
  const POLL_INTERVAL_MS = 15_000;

  const stopLivePoll = () => {
    if (liveTimer !== null) {
      clearInterval(liveTimer);
      liveTimer = null;
    }
    liveController?.abort();
    liveController = null;
  };

  const startLivePoll = (symbol: string, token: number) => {
    stopLivePoll();
    // These charts are NSE cash symbols, so the holiday-aware IST clock is the
    // gate — there is no US session branch here. A closed market cannot change
    // its quote, so neither the immediate fetch nor the interval has work to do.
    if (!isMarketOpenNow()) return;
    liveController = new AbortController();
    const signal = liveController.signal;
    liveTimer = setInterval(() => {
      fetchLiveQuote(symbol, token, signal);
    }, POLL_INTERVAL_MS);
    fetchLiveQuote(symbol, token, signal);
  };

  const resolveHit = (hits: PatternHitDTO[]): PatternHitDTO | null => {
    const picked = selectedHit;
    if (picked) {
      // Render the object from the fresh payload, not the stale pick: the old
      // object can carry a previous frame's trendlines and close_bar_date.
      const match = hits.find((h) => fullscreenHitIdentity(h) === fullscreenHitIdentity(picked));
      if (match) return match;
    }
    return newestHit(hits);
  };

  const mergeHits = (
    clicked: PatternHitDTO,
    fetched: PatternHitDTO[],
  ): PatternHitDTO[] => {
    const byKey = new Map<string, PatternHitDTO>();
    byKey.set(fullscreenDedupeKey(clicked), clicked);
    for (const hit of fetched) byKey.set(fullscreenDedupeKey(hit), hit);
    return [...byKey.values()];
  };

  const openFromCard = (hit: PatternHitDTO) => {
    selectedHit = null;
    const token = ++chartRequestToken;
    const identity = fullscreenHitIdentity(hit);
    const stored = hit.id != null;
    setFullscreen({
      symbol: hit.symbol,
      hit,
      hits: [hit],
      timeframe: hit.timeframe,
      candles: hit.candles ?? [],
      overlays: [],
      indicators: null,
      srZones: [],
      loading: true,
      asOf: null,
      fromDate: null,
      pinned: true,
      stale: false,
      dataAsOf: null,
      detectionAsOf: null,
      livePrice: null,
      liveChange: null,
    });

    const fullHit = stored ? fetchPatternHit(hit.id as number).catch(() => hit) : Promise.resolve(hit);
    const lookbackBars = readLookbackBars();
    const chartPromise = fetchSymbolChart(hit.symbol, hit.timeframe, {
      detectPatterns: !stored,
      ...(lookbackBars != null ? { lookbackBars } : {}),
    });

    void Promise.all([fullHit, chartPromise])
      .then(([full, chart]) => {
        if (chartRequestToken !== token) return;
        const fetched = chart.hits ?? [];
        const resolved = stored
          ? (full ?? hit)
          : (newestHit(mergeHits(hit, fetched)) ?? hit);
        setFullscreen((prev) =>
          prev && prev.hit && fullscreenHitIdentity(prev.hit) === identity
            ? {
                ...prev,
                ...staleFields(chart),
                ...chartProblem(chart),
                hit: resolved,
                hits: [resolved],
                candles: chart.candles?.length ? chart.candles : prev.candles,
                overlays: [],
                ...chartIndicators(chart),
                loading: false,
              }
            : prev,
        );
      })
      .catch(() => {
        if (chartRequestToken !== token) return;
        setFullscreen((prev) =>
          prev && prev.hit && fullscreenHitIdentity(prev.hit) === identity
            ? { ...prev, loading: false }
            : prev,
        );
    });
    startLivePoll(hit.symbol, token);
  };

  const symbolChartCache = new Map<string, { chart: SymbolChartPayload; ts: number }>();

  /** Drop both cached phases (and every replay window) for one symbol+timeframe. */
  const invalidateSymbolChartCache = (symbol: string, tf: string) => {
    const prefix = `${symbol}|${tf}|`;
    for (const key of symbolChartCache.keys()) {
      if (key.startsWith(`${prefix}l|`) || key.startsWith(`${prefix}p|`)) {
        symbolChartCache.delete(key);
      }
    }
  };

  /**
   * A payload that appended bars or arrived stale is a one-shot snapshot. The
   * 60s cache must not replay it: keep both phases fetching so the next open
   * (or timeframe return) observes the newer tail instead of a frozen frame.
   */
  const cacheFreshnessInvalid = (chart: SymbolChartPayload): boolean =>
    chart.stale === true ||
    chart.data_source === "cache+tail-failed" ||
    (typeof chart.appended === "number" && Number.isFinite(chart.appended) && chart.appended > 0);

  const readCachedSymbolChart = (key: string): SymbolChartPayload | null => {
    const cached = symbolChartCache.get(key);
    if (!cached || Date.now() - cached.ts >= SYMBOL_CHART_CACHE_MS) return null;
    if (cacheFreshnessInvalid(cached.chart)) {
      symbolChartCache.delete(key);
      return null;
    }
    return cached.chart;
  };

  const rememberSymbolChart = (
    symbol: string,
    tf: string,
    key: string,
    chart: SymbolChartPayload,
  ) => {
    if (cacheFreshnessInvalid(chart)) {
      invalidateSymbolChartCache(symbol, tf);
      return;
    }
    symbolChartCache.set(key, { chart, ts: Date.now() });
  };

  // A hover preview and the click that pins it share one frame; the second
  // open joins the in-flight request instead of double-fetching. The shared
  // promise owns the cache write, so a token bump cannot orphan it.
  const inFlightSymbolCharts = new Map<string, Promise<SymbolChartPayload>>();

  const fetchSymbolChartJoined = (
    symbol: string,
    tf: string,
    key: string,
    fetcher: () => Promise<SymbolChartPayload>,
  ): Promise<SymbolChartPayload> => {
    const existing = inFlightSymbolCharts.get(key);
    if (existing) return existing;
    const promise = fetcher()
      .then((chart) => {
        rememberSymbolChart(symbol, tf, key, chart);
        return chart;
      })
      .finally(() => {
        if (inFlightSymbolCharts.get(key) === promise) inFlightSymbolCharts.delete(key);
      });
    inFlightSymbolCharts.set(key, promise);
    return promise;
  };

  /** The endpoint answers 200 with `error`/`note` when it has no candles. */
  const chartProblem = (chart: SymbolChartPayload) => ({
    chartError: chart.error ?? null,
    chartNote: chart.note ?? null,
  });

  /**
   * Indicator fields must be written by *every* payload patch, including the
   * candles-only phase: leaving them out of a patch would keep the previous
   * symbol's studies over the new chart.
   */
  const chartIndicators = (
    chart: SymbolChartPayload,
  ): Pick<FullscreenChartState, "indicators" | "srZones"> => ({
    indicators: chart.indicators ?? null,
    srZones: chart.sr_zones ?? [],
  });

  const applySymbolChart = (
    chart: SymbolChartPayload,
    symbol: string,
    tf: string,
    token: number,
    extra?: Partial<FullscreenChartState>,
  ) => {
    if (chartRequestToken !== token) return;
    const hits = sortHitsNewest(retainHitsForTimeframe(chart.hits ?? [], tf));
    setFullscreen((prev) =>
      prev && prev.symbol === symbol && prev.timeframe === tf
        ? {
            ...prev,
            ...extra,
            ...staleFields(chart),
            ...chartProblem(chart),
            hit: resolveHit(hits),
            hits,
            candles: chart.candles ?? [],
            overlays: [],
            ...chartIndicators(chart),
            loading: false,
          }
        : prev,
    );
  };

  const applySymbolChartError = (
    symbol: string,
    tf: string,
    token: number,
    extra?: Partial<FullscreenChartState>,
  ) => {
    if (chartRequestToken !== token) return;
    setFullscreen((prev) =>
      prev && prev.symbol === symbol && prev.timeframe === tf
        ? { ...prev, ...extra, loading: false }
        : prev,
    );
  };

  const runTwoPhase = (
    symbol: string,
    tf: string,
    token: number,
    detectPatterns: boolean,
    extra: {
      lookbackBars?: number | null;
      asOf?: string | null;
      fromDate?: string | null;
      refresh?: boolean;
    },
    // Only a refresh/load keeps the visible hit; timeframe switches still
    // default to newest (or the explicit list pick) for the new timeframe.
    preserveCurrentHit = false,
  ) => {
    const baseOpts: Record<string, unknown> = {
      ...(extra.lookbackBars != null ? { lookbackBars: extra.lookbackBars } : {}),
      ...(extra.asOf ? { asOf: extra.asOf } : {}),
      ...(extra.fromDate ? { fromDate: extra.fromDate } : {}),
      ...(extra.refresh ? { refresh: true } : {}),
    };

    const applyCandles = (chart: SymbolChartPayload) => {
      if (chartRequestToken !== token) return;
      setFullscreen((prev) =>
        prev && prev.symbol === symbol && prev.timeframe === tf
          ? {
              ...prev,
              ...staleFields(chart),
              ...chartProblem(chart),
              hit: prev.hit && hitTimeframeMatches(prev.hit, tf) ? prev.hit : null,
              hits: retainHitsForTimeframe(prev.hits, tf),
              candles: chart.candles ?? [],
              overlays: [],
              ...chartIndicators(chart),
              loading: false,
            }
          : prev,
      );
    };

    const applyCandlesError = () => {
      if (chartRequestToken !== token) return;
      setFullscreen((prev) =>
        prev && prev.symbol === symbol && prev.timeframe === tf
          ? {
              ...prev,
              loading: false,
              chartError: "request_failed",
              chartNote: `Could not load candles for ${symbol} ${tf}.`,
            }
          : prev,
      );
    };

    const applyPatterns = (chart: SymbolChartPayload) => {
      if (chartRequestToken !== token) return;
      const hits = sortHitsNewest(retainHitsForTimeframe(chart.hits ?? [], tf));
      setFullscreen((prev) => {
        if (!prev || prev.symbol !== symbol || prev.timeframe !== tf) return prev;
        const current = prev.hit;
        // Phase 2 carries its own candle frame. Apply it together with the
        // indicators when a bar closed between the two requests.
        const payloadCandles = chart.candles ?? [];
        const candles = payloadCandles.length > 0 && payloadCandles.length !== prev.candles.length
          ? payloadCandles
          : prev.candles;
        const indicators = indicatorsFitCandles(chart.indicators ?? null, candles.length)
          ? chart.indicators ?? null
          : null;
        // Preserve the selection identity, but take the object from the new
        // hits array — the old object carries a stale `close_bar_date` (null),
        // which would make the panel fall back to the chart close instead of
        // the refreshed hit's own dated pair.
        const matches = current
          ? hits.find((h) => fullscreenHitIdentity(h) === fullscreenHitIdentity(current))
          : undefined;
        return {
          ...prev,
          ...staleFields(chart),
          ...chartProblem(chart),
          hit: preserveCurrentHit
            ? matches ?? newestHit(hits)
            : resolveHit(hits),
          hits,
          candles,
          indicators,
          srZones: chart.sr_zones ?? [],
          patternsLoading: false,
        };
      });
    };

    const applyPatternsError = () => {
      if (chartRequestToken !== token) return;
      setFullscreen((prev) =>
        prev && prev.symbol === symbol && prev.timeframe === tf
          ? { ...prev, patternsLoading: false }
          : prev,
      );
    };

    const phase2 = async () => {
      if (chartRequestToken !== token) return;
      setFullscreen((prev) =>
        prev && prev.symbol === symbol && prev.timeframe === tf
          ? { ...prev, patternsLoading: true }
          : prev,
      );
      const key = fullscreenChartCacheKey(symbol, tf, "p", extra);
      const cached = readCachedSymbolChart(key);
      if (cached) {
        applyPatterns(cached);
        return;
      }
      try {
        const fetchChart = () =>
          fetchSymbolChart(symbol, tf, { detectPatterns: true, ...baseOpts });
        const chart = extra.refresh
          ? await fetchChart()
          : await fetchSymbolChartJoined(symbol, tf, key, fetchChart);
        if (chartRequestToken !== token) return;
        if (extra.refresh) rememberSymbolChart(symbol, tf, key, chart);
        applyPatterns(chart);
      } catch {
        applyPatternsError();
      }
    };

    // Stored-first by default. An explicit live request and as-of/replay frames
    // never accept stored hits: replay is live-only, and an explicit live request
    // must not be short-circuited by a stale stored scan. Otherwise a stored hit
    // wins and only an unscanned symbol triggers one live fallback detection.
    const forceLive = detectPatterns || extra.asOf != null;

    const phase1 = async () => {
      const key = fullscreenChartCacheKey(symbol, tf, "l", extra);
      const cached = readCachedSymbolChart(key);
      if (cached) {
        applyCandles(cached);
        if (forceLive || (cached.hits ?? []).length === 0) {
          await phase2();
        } else {
          applyPatterns(cached);
        }
        return;
      }
      try {
        const fetchChart = () =>
          fetchSymbolChart(symbol, tf, { detectPatterns: false, ...baseOpts });
        const chart = extra.refresh
          ? await fetchChart()
          : await fetchSymbolChartJoined(symbol, tf, key, fetchChart);
        if (chartRequestToken !== token) return;
        if (extra.refresh) rememberSymbolChart(symbol, tf, key, chart);
        applyCandles(chart);
        if (forceLive || (chart.hits ?? []).length === 0) {
          await phase2();
        } else {
          applyPatterns(chart);
        }
      } catch {
        applyCandlesError();
      }
    };

    void phase1();
  };

  /** Best-effort live quote; a failure leaves the LTP fields null, never blocks the chart. */
  const fetchLiveQuote = (symbol: string, token: number, signal?: AbortSignal) => {
    void Promise.resolve()
      .then(() => fetchQuotes([symbol], { signal }))
      .then((quotes) => {
        if (chartRequestToken !== token) return;
        const upper = symbol.toUpperCase();
        const quote = quotes.find((q) => q.symbol.toUpperCase() === upper);
        setFullscreen((prev) =>
          prev && prev.symbol === symbol
            ? {
                ...prev,
                livePrice: quote?.close ?? null,
                liveChange: quote?.change ?? null,
              }
            : prev,
        );
      })
      .catch((_err) => {
        if (signal?.aborted) return; // superseded by a newer tick/load — stay silent
        if (chartRequestToken !== token) return;
        setFullscreen((prev) =>
          prev && prev.symbol === symbol
            ? { ...prev, livePrice: null, liveChange: null }
            : prev,
        );
      });
  };

  const loadSymbolChart = (
    symbol: string,
    timeframe: string | undefined,
    pinned: boolean,
    detectPatterns = false,
    replay?: { asOf?: string | null; fromDate?: string | null },
    keepHit: PatternHitDTO | null = null,
    refresh = false,
  ) => {
    const tf = timeframe ?? readTimeframe();
    const lookbackBars = readLookbackBars();
    const token = ++chartRequestToken;
    // A new load always supersedes the previous poll: one interval at most.
    stopLivePoll();
    setFullscreen({
      symbol,
      hit: keepHit,
      hits: [],
      timeframe: tf,
      candles: [],
      overlays: [],
      indicators: null,
      srZones: [],
      loading: true,
      detectPatterns,
      asOf: replay?.asOf ?? null,
      fromDate: replay?.fromDate ?? null,
      pinned,
      patternsLoading: undefined,
      stale: false,
      dataAsOf: null,
      detectionAsOf: null,
      chartError: null,
      chartNote: null,
      livePrice: null,
      liveChange: null,
    });

    void runTwoPhase(symbol, tf, token, detectPatterns, {
      lookbackBars,
      asOf: replay?.asOf ?? undefined,
      fromDate: replay?.fromDate ?? undefined,
      refresh,
    }, true);
    // Historical (as-of) frames never poll; live frames poll at 15s only while
    // the NSE cash session is open.
    if (replay?.asOf == null) {
      startLivePoll(symbol, token);
    }
  };

  /** Clear this symbol's cached frames and refetch the open chart in place. */
  const refreshSymbolChart = () => {
    const current = fullscreen();
    if (!current) return;
    invalidateSymbolChartCache(current.symbol, current.timeframe);
    loadSymbolChart(
      current.symbol,
      current.timeframe,
      current.pinned,
      current.detectPatterns !== false,
      { asOf: current.asOf, fromDate: current.fromDate },
      current.hit,
      true,
    );
  };

  const openFromSymbol = (
    symbol: string,
    timeframe?: string,
    detectPatterns = false,
  ) => {
    selectedHit = null;
    return loadSymbolChart(symbol, timeframe, true, detectPatterns);
  };

  const previewFromSymbol = (
    symbol: string,
    timeframe?: string,
    detectPatterns = false,
  ) => {
    selectedHit = null;
    return loadSymbolChart(symbol, timeframe, false, detectPatterns);
  };

  const changeFullscreenTimeframe = (tf: string) => {
    const current = fullscreen();
    if (!current || tf === current.timeframe) return;
    const token = ++chartRequestToken;
    const { symbol, asOf, fromDate } = current;
    // A hit from the old frame cannot be mapped onto the new one: drop it (and
    // the explicit pick) before the header starts naming the new frame.
    if (selectedHit && !hitTimeframeMatches(selectedHit, tf)) selectedHit = null;
    const keptHits = retainHitsForTimeframe(current.hits, tf);
    const keptHit = current.hit
      ? keptHits.find((h) => fullscreenHitIdentity(h) === fullscreenHitIdentity(current.hit!)) ?? null
      : null;
    const lookbackBars = readLookbackBars();
    stopLivePoll();
    setFullscreen((prev) =>
      prev
        ? {
            ...prev,
            timeframe: tf,
            hit: keptHit,
            hits: keptHits,
            candles: [],
            overlays: [],
            indicators: null,
            srZones: [],
            loading: true,
            patternsLoading: undefined,
            chartError: null,
            chartNote: null,
            stale: false,
            dataAsOf: null,
            detectionAsOf: null,
            livePrice: null,
            liveChange: null,
          }
        : prev,
    );
    void runTwoPhase(symbol, tf, token, current.detectPatterns !== false, {
      lookbackBars,
      asOf,
      fromDate,
    });
    // The reload repopulates the quote via its poll when the session is open.
    if (asOf == null) startLivePoll(symbol, token);
  };

  const changeFullscreenAsOf = (asOf: string | null, fromDate: string | null) => {
    const current = fullscreen();
    if (!current) return;
    const token = ++chartRequestToken;
    const { symbol, timeframe: tf } = current;
    const lookbackBars = readLookbackBars();
    stopLivePoll();
    setFullscreen((prev) =>
      prev
        ? {
            ...prev,
            asOf,
            fromDate,
            loading: true,
            // A live quote must not sit on a historical frame.
            livePrice: null,
            liveChange: null,
          }
        : prev,
    );
    void fetchSymbolChart(symbol, tf, {
      detectPatterns: true,
      ...(lookbackBars != null ? { lookbackBars } : {}),
      asOf: asOf ?? undefined,
      fromDate: fromDate ?? undefined,
    })
      .then((chart) => applySymbolChart(chart, symbol, tf, token, { asOf, fromDate }))
      .catch(() => applySymbolChartError(symbol, tf, token, { asOf, fromDate }));
    // Returning to live restarts the quote fetch/poll when the session is open;
    // historical frames never poll.
    if (asOf == null) startLivePoll(symbol, token);
  };

  const selectFullscreenHit = (hit: PatternHitDTO) => {
    selectedHit = hit;
    setFullscreen((prev) => (prev ? { ...prev, hit } : prev));
  };

  const closeFullscreen = () => {
    selectedHit = null;
    stopLivePoll();
    chartRequestToken += 1;
    setFullscreen(null);
  };

  // Scope / resolution watchers. A scope change (which closes the chart)
  // supersedes a same-commit resolution change.
  createEffect(() => {
    const nextScope = readScopeKey();
    const nextResolution = readResolutionKey();
    const scopeChanged = prevScopeKey !== nextScope;
    const resolutionChanged = prevResolutionKey !== nextResolution;
    prevScopeKey = nextScope;
    prevResolutionKey = nextResolution;

    if (scopeChanged) {
      closeFullscreen();
      return;
    }
    if (!resolutionChanged) return;

    const current = fullscreen();
    const openHit = current?.hit;
    if (!current || !openHit || openHit.id == null) return;

    const hitId = openHit.id;
    const token = ++chartRequestToken;
    void fetchPatternHit(hitId)
      .then((fresh) => {
        if (chartRequestToken !== token) return;
        if (!fresh) {
          closeFullscreen();
          return;
        }
        setFullscreen((prev) => {
          if (!prev || !prev.hit || prev.hit.id !== hitId) return prev;
          const updated: PatternHitDTO = {
            ...prev.hit,
            status: fresh.status,
            quality: fresh.quality,
            confidence: fresh.confidence,
            end_date: fresh.end_date,
            trendlines: fresh.trendlines,
          };
          return {
            ...prev,
            hit: updated,
            hits: prev.hits.map((h) => (h.id === hitId ? updated : h)),
          };
        });
      })
      .catch(() => {
        if (chartRequestToken !== token) return;
        closeFullscreen();
      });
  });

  onCleanup(() => {
    stopLivePoll();
    // Bump the token so a response already in flight cannot write to state
    // after the owner is disposed.
    chartRequestToken += 1;
  });

  const pinFullscreen = () => {
    setFullscreen((prev) => (prev && !prev.pinned ? { ...prev, pinned: true } : prev));
  };

  return {
    fullscreen,
    openFromCard,
    openFromSymbol,
    previewFromSymbol,
    pinFullscreen,
    changeFullscreenTimeframe,
    changeFullscreenAsOf,
    refreshSymbolChart,
    selectFullscreenHit,
    closeFullscreen,
  };
}
