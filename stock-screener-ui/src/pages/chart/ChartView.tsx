import { createEffect, createMemo, createSignal, For, onCleanup, Show, Switch, Match } from "solid-js";
import { useParams, useSearchParams, useNavigate } from "@solidjs/router";
import { Badge, Button, Center, Loader, Text, ToolbarRow, ActionIcon, Tooltip } from "@/ui";
import { IconArrowsMaximize, IconRefresh, IconX } from "@/ui/icons";
import { fetchTimeframes, fetchSymbolChart } from "@/api/chartPatterns";
import { getCachedSymbolChart } from "@/pages/patterns/patternsFullscreen";
import { useLevelBook } from "@/hooks/useLevelBook";
import {
  applyLiveCandle,
  documentVisible,
  isExchangeOpen,
  SESSION_RECHECK_MS,
  useChartLiveCandle,
} from "@/hooks/useChartLiveCandle";
import type {
  ChartCandle,
  ChartDataSource,
  ChartIndicators,
  ChartPayload,
  PatternHitDTO,
  PatternOverlay,
  SRZone,
  TFSpec,
} from "@/types/chartPatterns";
import {
  newestHit,
  sortHitsNewest,
} from "@/components/patterns/FullscreenPatternList";
import { PatternChartBody } from "@/components/patterns/PatternChartBody";
import { PatternChartToolbar } from "@/components/patterns/PatternChartToolbar";
import { FALLBACK_TIMEFRAMES } from "@/components/patterns/TimeframeSelect";
import { SymbolTvLink } from "@/components/patterns/SymbolTvLink";
import { indianExchange, stripExchange } from "@/config/tvSymbols";
import {
  MARKET_TIME_ZONE,
  sessionDateKey,
  toEpochMs,
  type ChartMarket,
} from "@/utils/chart/time";
import { formatAgeLong } from "@/utils/ui-helpers";
import { shortMonthName } from "@/utils/istChartTime";
import { getChartPatternsState, patternUniverseScope } from "@/state/chartPatterns";

/**
 * Session key from a LevelBook snapshot and whether it predates the current
 * IST session. Calendar keys compare lexically as `YYYY-MM-DD`; no clock or
 * timezone conversion happens in the chip itself.
 */
export function levelBookFreshness(
  asOf: string | null | undefined,
  today: string | null,
): { key: string; label: string; today: string | null; stale: boolean } | null {
  const key = typeof asOf === "string" ? asOf.slice(0, 10) : "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return null;
  const [, month, day] = key.split("-");
  return {
    key,
    label: `${day} ${shortMonthName(Number(month)) || month}`,
    today,
    stale: today != null && key < today,
  };
}

/** Patterns read best on the daily frame; the URL can override it (`?tf=1W`). */
const DEFAULT_TIMEFRAME = "1D";

/** Timeframes the US provider serves; the India registry is never reused for US. */
const US_TIMEFRAMES = ["1D", "1m", "5m", "15m", "1h"] as const;

/** Quick-switch timeframes offered when the current frame has no patterns. */
const EMPTY_STATE_TIMEFRAMES = ["1D", "1W", "1h", "15m"];

/** A stale live chart retries its tail at this cadence while the session is open. */
const LIVE_POLL_MS = 20_000;

/** Slow full-frame revalidation while the session is open (self-heals candles/indicators). */
const LIVE_REVALIDATE_MS = 60_000;

/** Canonical frames offered when a timeframe returns no candles at all. */
const NO_CANDLE_TIMEFRAMES = [
  { id: "1D", label: "1D" },
  { id: "1W", label: "1W" },
  { id: "1h", label: "1H" },
] as const;

interface ChartMessageProps {
  testId: string;
  title: string;
  detail?: string;
  actionLabel?: string;
  onAction?: () => void;
  secondaryLabel?: string;
  onSecondary?: () => void;
}

/** Centered message used by the error / no-data / missing-symbol states. */
function ChartMessage(props: ChartMessageProps) {
  return (
    <div
      data-testid={props.testId}
      class="flex w-full flex-1 min-h-0 flex-col items-center justify-center gap-3 p-4"
    >
      <Text size="sm" fw={600}>
        {props.title}
      </Text>
      <Show when={props.detail}>
        <Text size="xs" c="dimmed" style={{ "text-align": "center", "max-width": "520px" }}>
          {props.detail}
        </Text>
      </Show>
      <Show when={props.actionLabel || props.secondaryLabel}>
        <ToolbarRow gap={8} justify="center">
          <Show when={props.actionLabel}>
            <Button size="xs" variant="light" onClick={props.onAction} data-testid="chart-retry-btn">
              {props.actionLabel}
            </Button>
          </Show>
          <Show when={props.secondaryLabel}>
            <Button size="xs" variant="subtle" onClick={props.onSecondary} data-testid="chart-back-btn">
              {props.secondaryLabel}
            </Button>
          </Show>
        </ToolbarRow>
      </Show>
    </div>
  );
}

/**
 * Right-hand panel shown when the symbol has candles but no detected pattern
 * on the active timeframe. Offers a one-click switch to a frame that may.
 */
function NoPatternsPanel(props: {
  symbol: string;
  timeframe: string;
  timeframes: TFSpec[];
  onChange: (timeframe: string) => void;
}) {
  const alternatives = createMemo(() => {
    const available = props.timeframes.filter((tf) => tf.id !== props.timeframe);
    const preferred = EMPTY_STATE_TIMEFRAMES.filter((id) =>
      available.some((tf) => tf.id === id),
    );
    return preferred.length > 0 ? preferred : available.slice(0, 4).map((tf) => tf.id);
  });

  const labelFor = (id: string) => props.timeframes.find((tf) => tf.id === id)?.label ?? id;

  return (
    <div
      data-testid="chart-no-patterns"
      class="flex h-full min-w-0 flex-col gap-3 rounded-fin border border-fin-border bg-fin-surface p-3"
    >
      <Text size="sm" fw={600}>
        No patterns detected
      </Text>
      <Text size="xs" c="dimmed" style={{ "overflow-wrap": "anywhere" }}>
        {props.symbol} has no detected pattern on {props.timeframe}. Try another timeframe.
      </Text>
      <Show when={alternatives().length > 0}>
        <ToolbarRow gap={8} wrap>
          <For each={alternatives()}>
            {(id) => (
              <Button
                size="xs"
                variant="outline"
                onClick={() => props.onChange(id)}
                data-testid={`chart-empty-timeframe-${id}`}
              >
                {labelFor(id)}
              </Button>
            )}
          </For>
        </ToolbarRow>
      </Show>
    </div>
  );
}

/**
 * Zero-candle frames get a complete empty state: a label alone tells the user
 * nothing about why the chart is gone or what to do next. The card stays
 * compact and centered on wide screens and stacks inside the chart area on
 * narrow ones; the chart/indicator strip is not mounted in this branch.
 */
function NoCandlesPanel(props: {
  symbol: string;
  timeframe: string;
  note: string | null;
  onTimeframeChange: (timeframe: string) => void;
  onRetry: () => void;
}) {
  const reason = () =>
    props.note?.trim() ||
    `No ${props.timeframe} bars were returned for ${props.symbol} in this session. Try another timeframe or retry.`;

  return (
    <div
      data-testid="chart-empty"
      class="flex w-full min-h-0 flex-1 items-center justify-center p-4"
    >
      <div
        data-testid="chart-no-candles"
        class="flex w-full max-w-[520px] flex-col items-center gap-3 rounded-fin border border-fin-border bg-fin-surface px-4 py-5 text-center"
      >
        <Text size="sm" fw={700} data-testid="chart-no-candles-title">
          {`No ${props.timeframe} candles for this session`}
        </Text>
        <Text size="xs" c="dimmed" data-testid="chart-no-candles-reason">
          {reason()}
        </Text>
        <ToolbarRow gap={8} justify="center" wrap>
          <For each={NO_CANDLE_TIMEFRAMES}>
            {(tf) => (
              <Button
                size="xs"
                variant="outline"
                disabled={tf.id === props.timeframe}
                onClick={() => props.onTimeframeChange(tf.id)}
                data-testid={`chart-empty-timeframe-${tf.id}`}
              >
                {tf.label}
              </Button>
            )}
          </For>
          <Button
            size="xs"
            variant="light"
            onClick={props.onRetry}
            data-testid="chart-retry-btn"
          >
            Retry
          </Button>
        </ToolbarRow>
      </div>
    </div>
  );
}

type HitSource = "scan" | "live";

/** Optional provenance carried by newer chart payloads, absent on older ones. */
type SourcedHit = PatternHitDTO & { source?: unknown };
type SourcedPayload = ChartPayload & { source?: unknown };

/** US chart metadata added on top of the base contract (India omits all of it). */
type MarketChartPayload = ChartPayload & {
  market?: unknown;
  feed?: unknown;
  source?: unknown;
  latency_seconds?: unknown;
  delay_label?: unknown;
  session_date?: unknown;
};

function readMetaString(raw: unknown): string | null {
  return typeof raw === "string" && raw ? raw : null;
}

/** Shortcuts stay out of the way while the user is typing. */
function isTypingTarget(target: EventTarget | null): boolean {
  const element = target as HTMLElement | null;
  if (!element) return false;
  return (
    element.tagName === "INPUT" ||
    element.tagName === "TEXTAREA" ||
    element.tagName === "SELECT" ||
    element.isContentEditable === true
  );
}

function normalizeSource(raw: unknown): HitSource | null {
  if (typeof raw !== "string") return null;
  const value = raw.toLowerCase();
  if (value === "scan" || value === "stored" || value === "db") return "scan";
  if (value === "live" || value === "detected" || value === "detect") return "live";
  return null;
}

/** Read provenance from the selected hit, then the payload; never invent it. */
function readHitSource(hit: PatternHitDTO | null, chart: ChartPayload): HitSource | null {
  return (
    normalizeSource((hit as SourcedHit | null)?.source) ??
    normalizeSource((chart as SourcedPayload).source)
  );
}

interface ChartLoaderState {
  symbol: string;
  hit: PatternHitDTO | null;
  hits: PatternHitDTO[];
  overlays: PatternOverlay[];
  candles: ChartCandle[];
  /** Indicator series for the chart/menu (null when the backend omits them). */
  indicators: ChartIndicators | null;
  /** Historical reaction zones for the chart/menu. */
  srZones: SRZone[];
  loading: boolean;
  error: string | null;
  /** Endpoint/empty-state explanation; informational notes stay off the banner. */
  note: string | null;
  /** Non-fatal warning for the compact banner (tail failure, degraded frame). */
  warning: string | null;
  /** Timeframe that produced `candles`; null while clearing or loading another. */
  candlesTimeframe: string | null;
  /** SCAN/LIVE badge source, only when the payload actually reports one. */
  source: HitSource | null;
  /** Active feed; US payloads additionally carry source/delay/session metadata. */
  market: ChartMarket;
  feed: string | null;
  /** Candle feed id from the payload (`source`), distinct from hit provenance. */
  feedSource: string | null;
  /** Vendor-advertised feed delay in seconds (`latency_seconds`). */
  latencySeconds: number | null;
  delayLabel: string | null;
  sessionDate: string | null;
  /** Candle provenance reported by the live-edge chart endpoint. */
  dataSource: ChartDataSource | null;
  /** As-of frame the painted candles actually belong to; null for live. */
  appliedAsOf: string | null;
  stale: boolean;
  appended: number;
  updated: number;
  marketOpen: boolean;
  cacheThrough: string | null;
  latestBar: string | null;
  cacheAgeSec: number | null;
  refreshing: boolean;
}

const EMPTY_LISTS = {
  hit: null,
  hits: [] as PatternHitDTO[],
  overlays: [] as PatternOverlay[],
  candles: [] as ChartCandle[],
  candlesTimeframe: null as string | null,
  indicators: null as ChartIndicators | null,
  srZones: [] as SRZone[],
  source: null as HitSource | null,
  market: "india" as ChartMarket,
  feed: null as string | null,
  feedSource: null as string | null,
  latencySeconds: null as number | null,
  delayLabel: null as string | null,
  sessionDate: null as string | null,
  warning: null as string | null,
  dataSource: null as ChartDataSource | null,
  stale: false,
  appended: 0,
  updated: 0,
  marketOpen: false,
  cacheThrough: null as string | null,
  latestBar: null as string | null,
  cacheAgeSec: null as number | null,
  refreshing: false,
  appliedAsOf: null as string | null,
};

const CHART_DATA_SOURCES: ReadonlySet<string> = new Set([
  "provider",
  "cache",
  "cache+tail",
  "cache+tail-failed",
  "none",
]);

function readDataSource(raw: unknown): ChartDataSource | null {
  return typeof raw === "string" && CHART_DATA_SOURCES.has(raw)
    ? (raw as ChartDataSource)
    : null;
}

/** Bar counts are additive metadata; a malformed value must never grow a badge. */
function readBarCount(raw: unknown): number {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return 0;
  return Math.floor(raw);
}

function readCacheAge(raw: unknown): number | null {
  return typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? raw : null;
}

/** Vendor latency: non-negative finite seconds; anything else stays unknown. */
function readLatencySeconds(raw: unknown): number | null {
  return typeof raw === "number" && Number.isFinite(raw) && raw >= 0 ? raw : null;
}

interface SourceChipParts {
  source?: string;
  latencySeconds?: number;
  feedLabel?: string;
  delayLabel?: string;
  name?: string;
}

/**
 * Source chip parts that never claim "live" for a nonzero vendor delay.
 * PatternChartBody's `sourceChipLabel` calls anything at or below 30s live, so
 * a 20s global feed would render "Upstox · live"; only 0s is genuinely
 * real-time. Fold this back into PatternChartBody once its
 * LIVE_MAX_LATENCY_SECONDS threshold is fixed.
 */
function honestSourceChip(
  source: string | null | undefined,
  latencySeconds: number | null | undefined,
): SourceChipParts {
  if (!source) return {};
  const name = source
    .trim()
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) =>
      part.toLowerCase() === "iex"
        ? "IEX"
        : part.charAt(0).toUpperCase() + part.slice(1).toLowerCase(),
    )
    .join(" ");
  if (!name) return {};
  const latency =
    typeof latencySeconds === "number" &&
    Number.isFinite(latencySeconds) &&
    latencySeconds >= 0
      ? latencySeconds
      : null;
  if (latency == null) return { source, name };
  if (latency <= 0) return { source, latencySeconds: latency, name };
  const rounded = Math.max(0, Math.ceil(latency));
  const delay =
    rounded < 60
      ? `${rounded}s`
      : rounded < 3600
        ? `${Math.ceil(rounded / 60)}m`
        : `${Math.ceil(rounded / 3600)}h`;
  return { name, feedLabel: name, delayLabel: `${delay} delayed` };
}

/** A note can report a degraded frame even when the backend omits `error`. */
const FAILURE_NOTE_RE = /\b(failed?|failure|error|timeout|unavailable|could not|couldn't)\b/i;

const SESSION_TIMEFRAMES: ReadonlySet<string> = new Set(["1D", "1W", "1M"]);

/**
 * Humanize a bar timestamp in the chart's market zone. A daily/weekly/monthly
 * bar is a session date, so its clock time would be midnight noise.
 */
function formatBarTime(
  raw: string | null,
  timeZone: string,
  timeframe: string,
): string | null {
  if (!raw) return null;
  const ms = toEpochMs(raw, timeZone);
  if (!Number.isFinite(ms)) return null;
  const coarse = SESSION_TIMEFRAMES.has(timeframe);
  return new Intl.DateTimeFormat("en-GB", {
    timeZone,
    day: "2-digit",
    month: "short",
    ...(coarse ? {} : { hour: "2-digit", minute: "2-digit", hourCycle: "h23" as const }),
  }).format(new Date(ms));
}

/**
 * Inline Solid twin of src/hooks/useSymbolPatternChart (still React). A route
 * has no click — the symbol comes from the URL — so the fetch runs in an
 * effect and the same state shape is exposed (newest hit first).
 * Never throws: a transport error lands in `error` and keeps the previous candles.
 */
function useSymbolPatternChartSolid(args: {
  symbol: () => string;
  timeframe: () => string;
  asOf: () => string | null;
  fromDate: () => string | null;
  market: () => ChartMarket;
  universe: () => string | null;
}) {
  const [state, setState] = createSignal<ChartLoaderState>({
    symbol: args.symbol(),
    ...EMPTY_LISTS,
    loading: Boolean(args.symbol()),
    error: null,
    note: null,
  });
  let requestToken = 0;
  let mounted = true;
  onCleanup(() => {
    mounted = false;
  });

  const load = (refresh = false, detect = true, preservePatterns = false) => {
    const symbol = args.symbol();
    const timeframe = args.timeframe();
    if (!symbol) {
      setState({ symbol, ...EMPTY_LISTS, loading: false, error: null, note: null });
      return;
    }
    const token = ++requestToken;
    // A different symbol must not keep showing the previous chart. A same-frame
    // reload keeps its candles (less flicker), but a new timeframe must not lend
    // its bars to the new frame — not even while the request is in flight.
    // Freshness metadata belongs to one response, so it is cleared on reload.
    setState((prev) => {
      if (prev.symbol !== symbol) {
        return { symbol, ...EMPTY_LISTS, loading: true, error: null, note: null };
      }
      const keepCandles = prev.candlesTimeframe === timeframe;
      return {
        ...prev,
        ...(keepCandles
          ? {}
          : {
              candles: [],
              candlesTimeframe: null,
              hit: null,
              hits: [],
              overlays: [],
              indicators: null,
              srZones: [],
              source: null,
              appliedAsOf: null,
            }),
        loading: true,
        error: null,
        note: null,
        warning: null,
        dataSource: null,
        stale: false,
        appended: 0,
        updated: 0,
        cacheThrough: null,
        latestBar: null,
        cacheAgeSec: null,
        refreshing: false,
      };
    });

    const asOf = args.asOf();
    const fromDate = args.fromDate();
    const market = args.market();
    const universe = market === "usa" ? null : args.universe();
    const baseOptions = {
      ...(asOf ? { asOf } : {}),
      ...(fromDate ? { fromDate } : {}),
      ...(refresh ? { refresh: true } : {}),
      ...(universe ? { universe } : {}),
    };

    const applyChart = (
      chart: ChartPayload,
      market: ChartMarket,
      fallbackNote?: string,
      preservePatterns = false,
    ) => {
      if (!mounted || requestToken !== token) return;
      const hits = sortHitsNewest(chart.hits ?? []);
      const hit = newestHit(hits);
      const meta = chart as MarketChartPayload;
      const isUS = market === "usa";
      const dataSource = readDataSource(chart.data_source);
      const stale = chart.stale === true || dataSource === "cache+tail-failed";
      // A successful tail merge ("+N bars", "no new bar") is informational;
      // only a degraded payload or a failed fallback earns the warning banner.
      const degraded =
        stale || Boolean(chart.error) || FAILURE_NOTE_RE.test(chart.note ?? "");
      const warning =
        chart.warning ||
        (degraded ? chart.note || chart.error || null : null) ||
        fallbackNote ||
        null;
      setState((prev) => {
        // A detection-off revalidation carries no pattern artifacts; keep the
        // ones already painted instead of blanking the panel every 60s.
        const keepPatterns =
          preservePatterns &&
          prev.symbol === symbol &&
          hits.length === 0 &&
          (chart.overlays?.length ?? 0) === 0;
        return {
          symbol,
          hit: keepPatterns ? prev.hit : hit,
          hits: keepPatterns ? prev.hits : hits,
          overlays: keepPatterns ? prev.overlays : chart.overlays ?? [],
          candles: chart.candles ?? [],
          candlesTimeframe: timeframe,
          indicators: chart.indicators ?? null,
          srZones: chart.sr_zones ?? [],
          loading: false,
          error: null,
          note: chart.note || chart.warning || chart.error || fallbackNote || null,
          warning,
          source: keepPatterns ? prev.source : readHitSource(hit, chart),
          market,
          feed: isUS ? readMetaString(meta.feed) : null,
          feedSource: isUS ? readMetaString(meta.source) : null,
          latencySeconds: isUS ? readLatencySeconds(meta.latency_seconds) : null,
          delayLabel: isUS ? readMetaString(meta.delay_label) : null,
          sessionDate: isUS ? readMetaString(meta.session_date) : null,
          dataSource,
          stale,
          appended: readBarCount(chart.appended),
          updated: readBarCount(chart.updated),
          marketOpen: chart.market_open === true,
          cacheThrough: readMetaString(chart.cache_through),
          latestBar: readMetaString(chart.latest_bar),
          cacheAgeSec: readCacheAge(chart.cache_age_sec),
          refreshing: chart.refreshing === true,
          appliedAsOf: asOf,
        };
      });
    };

    const fail = (err: unknown) => {
      if (!mounted || requestToken !== token) return;
      const message = err instanceof Error ? err.message : "Failed to load chart";
      setState((prev) => {
        if (prev.symbol !== symbol) return prev;
        // A failed same-frame reload must never replace a usable chart with the
        // error panel; a failed frame switch must not leave the old frame's
        // candles under the new timeframe.
        const sameFrame =
          prev.candles.length > 0 && prev.candlesTimeframe === timeframe;
        if (sameFrame) {
          return {
            ...prev,
            loading: false,
            error: null,
            note: message,
            warning: message,
            stale: true,
            // Keep the session gate: a failed tick must not cancel the 20s retry.
            marketOpen: prev.marketOpen,
          };
        }
        return {
          ...prev,
          loading: false,
          error: message,
          note: null,
          warning: null,
          stale: false,
          candles: [],
          candlesTimeframe: null,
          hit: null,
          hits: [],
          overlays: [],
          indicators: null,
          srZones: [],
          source: null,
          feedSource: null,
          latencySeconds: null,
          appliedAsOf: null,
        };
      });
    };

    // Cached-first paint: seed synchronously from the shared dock cache
    // (exact symbol/tf/phase/lookback/asOf/fromDate/market key), then let the
    // fetch below run as silent revalidation. A stale seed keeps its own
    // freshness badges via `applyChart`; zero-candle entries never seed.
    if (!refresh) {
      const seed = getCachedSymbolChart(symbol, {
        timeframe,
        asOf,
        fromDate,
        market: market === "usa" ? "usa" : undefined,
        universe,
      });
      if (seed && (seed.candles?.length ?? 0) > 0) applyChart(seed, market);
    }

    // US is a single live-detection read: one call, no stored scan lookup and
    // no second fallback. The backend enables `detect_patterns` for the US
    // feed, so the returned hits/trend lines render like any other chart.
    if (market === "usa") {
      void fetchSymbolChart(symbol, timeframe, { ...baseOptions, market: "usa", detectPatterns: detect })
        .then((chart) => applyChart(chart, market, undefined, preservePatterns))
        .catch(fail);
      return;
    }

    // Replay cuts are point-in-time: stored scan hits come from the latest
    // scan, so as-of goes straight to live detection (the previous behaviour).
    if (asOf) {
      void fetchSymbolChart(symbol, timeframe, { ...baseOptions, detectPatterns: true })
        .then((chart) => applyChart(chart, market))
        .catch(fail);
      return;
    }

    // Stored-first: prefer the table's scanned pattern set. Only fall back to
    // live detection for unscanned symbols, guarded by the same request token.
    void fetchSymbolChart(symbol, timeframe, { ...baseOptions, detectPatterns: false })
      .then((chart) => {
        if (!mounted || requestToken !== token) return;
        if ((chart.hits?.length ?? 0) > 0 || !detect) {
          applyChart(chart, market, undefined, preservePatterns);
          return;
        }
        // Paint phase-1 candles/indicators now; detection runs behind them.
        // A phase-2 failure keeps this painted frame (warning applied below).
        if ((chart.candles?.length ?? 0) > 0) applyChart(chart, market);
        void fetchSymbolChart(symbol, timeframe, { ...baseOptions, detectPatterns: true })
          .then((chart) => applyChart(chart, market))
          .catch((err) => {
            if (!mounted || requestToken !== token) return;
            // The stored payload already had usable candles; keep them with a
            // warning instead of replacing the chart with the error panel.
            if ((chart.candles?.length ?? 0) > 0) {
              applyChart(
                chart,
                market,
                err instanceof Error ? err.message : "Pattern detection failed",
              );
              return;
            }
            fail(err);
          });
      })
      .catch(fail);
  };

  // Seed + start the fetch during setup, not in a post-render effect: a
  // prefetched open must paint candles on the very first frame instead of
  // flashing the skeleton for the render -> effect gap.
  load();
  let primed = false;
  createEffect(() => {
    // Track every input the fetch depends on; re-runs when any of them change.
    args.symbol();
    args.timeframe();
    args.asOf();
    args.fromDate();
    args.market();
    args.universe();
    // The setup call above already loaded this first frame.
    if (!primed) {
      primed = true;
      return;
    }
    load();
  });

  // A stale live-edge frame is only useful until the next tail catches up.
  // Poll while the backend says the session is open and the frame is stale;
  // the request token makes a late response unable to overwrite a newer
  // symbol/timeframe, and the effect cleanup cancels a pending tick.
  createEffect(() => {
    const current = state();
    if (
      current.loading ||
      current.error ||
      !current.symbol ||
      !current.marketOpen ||
      !current.stale ||
      args.asOf() != null
    ) {
      return;
    }
    const timer = setTimeout(() => load(), LIVE_POLL_MS);
    onCleanup(() => clearTimeout(timer));
  });

  const selectHit = (hit: PatternHitDTO) =>
    setState((prev) => (prev.symbol === hit.symbol ? { ...prev, hit } : prev));

  return {
    state,
    selectHit,
    reload: () => load(true),
    /** Full-frame refresh with pattern detection disabled (live self-heal). */
    revalidate: () => load(true, false, true),
  };
}

/** First value if the param arrived as a (repeated) array, else the string. */
function firstParam(v: string | string[] | undefined): string | null {
  const raw = Array.isArray(v) ? v[0] : v;
  return raw ?? null;
}

type TimeframeCatalogStatus = "loading" | "ready" | "failed";

const ChartView = () => {
  const params = useParams<{ symbol?: string }>();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [timeframes, setTimeframes] = createSignal<TFSpec[]>(FALLBACK_TIMEFRAMES);
  const [catalogStatus, setCatalogStatus] = createSignal<TimeframeCatalogStatus>("loading");
  const [expanded, setExpanded] = createSignal(false);
  /** Bumped by the fullscreen refresh so the implied-move read refetches too. */
  const [impliedMoveRefreshKey, setImpliedMoveRefreshKey] = createSignal(0);

  // `F` toggles this page's fullscreen chart. The listener lives here, not in a
  // global hook, so other routes keep their own keyboard semantics.
  createEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && expanded()) {
        setExpanded(false);
        return;
      }
      if (event.key?.toLowerCase() !== "f") return;
      if (event.repeat || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return;
      if (isTypingTarget(event.target)) return;
      setExpanded((value) => !value);
    };
    document.addEventListener("keydown", onKeyDown);
    onCleanup(() => document.removeEventListener("keydown", onKeyDown));
  });

  // Route params arrive percent-encoded (`/chart/%5EGSPC`). Decode once so the
  // API request does not double-encode `%5E` into `%255E`; a malformed escape
  // keeps the raw value rather than throwing inside the render.
  const symbol = () => {
    const raw = params.symbol ?? "";
    if (!raw) return "";
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  };
  const timeframe = createMemo(() => firstParam(searchParams.tf) || DEFAULT_TIMEFRAME);
  const asOf = createMemo(() => firstParam(searchParams.asof));
  const fromDate = createMemo(() => firstParam(searchParams.from));
  // `?market` is an explicit override; anything other than `usa` is India.
  const market = createMemo<ChartMarket>(() =>
    firstParam(searchParams.market) === "usa" ? "usa" : "india",
  );
  const isUS = () => market() === "usa";

  // The payload's market_open is a snapshot from fetch time: a chart fetched
  // before 09:15 says closed and would otherwise stay dead all session, and
  // one fetched before 15:30 would keep the live gate open after the bell.
  // The exchange clock is the live truth; re-read it on a coarse tick so the
  // gate flips at the boundary without waiting for another payload.
  const [sessionClockTick, setSessionClockTick] = createSignal(0);
  createEffect(() => {
    const timer = setInterval(() => setSessionClockTick((n) => n + 1), SESSION_RECHECK_MS);
    onCleanup(() => clearInterval(timer));
  });
  const exchangeOpen = () => {
    sessionClockTick();
    return isExchangeOpen(market());
  };

  // A hidden tab needs no chart refresh; keeping the signal reactive lets the
  // revalidation timer stop on hide and re-arm on show.
  const [pageVisible, setPageVisible] = createSignal(documentVisible());
  if (typeof document !== "undefined") {
    const onVisibilityChange = () => setPageVisible(documentVisible());
    document.addEventListener("visibilitychange", onVisibilityChange);
    onCleanup(() => document.removeEventListener("visibilitychange", onVisibilityChange));
  }

  // 52W reference lines are current-session data, so they are omitted on a
  // historical replay chart. The chart fetch and this read are independent;
  // a missing row only means no lines, never a chart failure.
  const levelBook = useLevelBook(
    () => symbol(),
    () => !!symbol().trim() && !isUS() && !asOf(),
  );

  // Live NSE reads only: a US chart or a historical replay has no current
  // LevelBook session, so the chip would be misleading.
  const levelsChip = createMemo(() => {
    if (isUS() || asOf()) return null;
    const today = sessionDateKey(new Date().toISOString(), MARKET_TIME_ZONE.india);
    return levelBookFreshness(levelBook()?.as_of, today);
  });

  /** Patch one search param while keeping the rest (notably `market=usa`). */
  const patchSearchParams = (patch: Record<string, string | string[] | null | undefined>) => {
    setSearchParams({ ...searchParams, ...patch }, { replace: true });
  };

  // Replay is NSE-only: a `?asof=`/`?from=` on a US URL must not leak into the
  // provider request (the US chart API has no as-of support).
  const chart = useSymbolPatternChartSolid({
    symbol,
    timeframe,
    asOf: () => (isUS() ? null : asOf()),
    fromDate: () => (isUS() ? null : fromDate()),
    market,
    // Stored hits resolve within the route universe when given, else the
    // active patterns-store universe (the dock/list scope). Residual: a
    // context-less deep link on a fresh session has neither and stays
    // unscoped (newest-row) — no list row exists for it to contradict.
    universe: () =>
      patternUniverseScope(
        firstParam(searchParams.universe) || getChartPatternsState().universe,
      ),
  });

  // The fullscreen refresh must bypass the candle cache *and* recompute the
  // daily LevelBook from candles; otherwise reference levels stay on the
  // previous session's snapshot while candles are fresh.
  const refreshChartAndLevels = () => {
    chart.reload();
    levelBook.refreshLive();
    setImpliedMoveRefreshKey((key) => key + 1);
  };

  // Live LTP from the shared market-snapshot hub (no second poll: the hub owns
  // the stream). Gated to an open session, a visible tab and a live frame.
  // The exchange clock - never the payload flag - is the session gate: it
  // opens the stream at 09:15 even when the payload still says closed, and
  // closes it at 15:30 even when the payload still says open.
  const live = useChartLiveCandle({
    symbol,
    market,
    replay: () => asOf() != null || fromDate() != null,
    marketOpen: exchangeOpen,
    // Only an explicit BSE tag or a BSE index reads as BSE; a bare ticker is
    // NSE (the app's data base) and must not be guessed onto another venue.
    exchange: () => indianExchange(symbol()),
  });
  const chartTimeZone = () => MARKET_TIME_ZONE[market()];
  // The forming 1m bar must roll with the wall clock, not only when a snapshot
  // frame happens to arrive: a quiet symbol or a slow stream would otherwise
  // keep patching the previous minute's bar and the chart would look frozen.
  // A boundary timer (armed below) bumps this, re-running displayCandles.
  const [barClock, setBarClock] = createSignal(0);
  // Same paint path as a refresh (props -> chart data memo -> setData): only
  // the forming candle moves, so pattern detection never re-runs on a tick.
  const displayCandles = createMemo(() => {
    barClock();
    const quote = live.quote();
    // A route change can render one frame of the previous symbol's candles;
    // never patch those with the new symbol's quote.
    if (!quote || chart.state().symbol !== symbol()) return chart.state().candles;
    return applyLiveCandle(
      chart.state().candles,
      quote.ltp,
      chart.state().candlesTimeframe ?? timeframe(),
      chartTimeZone(),
    );
  });

  const lastDisplayCandle = createMemo(() => {
    const candles = displayCandles();
    return candles.length ? candles[candles.length - 1] : null;
  });

  // Slow full-frame revalidation: the live patch keeps the last candle honest,
  // this heals candles/indicators around it. The payload flag can lag the
  // exchange clock in either direction (fetched before the open or before the
  // close), so the timer runs while either says open and stops once the
  // refreshed payload agrees with the clock. Detection stays off - it is a
  // refresh, not a new pattern read.
  const liveSession = createMemo(
    () => (chart.state().marketOpen || exchangeOpen()) && !chart.state().error,
  );
  createEffect(() => {
    if (!liveSession() || !pageVisible() || asOf() != null || fromDate() != null) return;
    const timer = setInterval(() => {
      if (chart.state().loading) return;
      chart.revalidate();
    }, LIVE_REVALIDATE_MS);
    onCleanup(() => clearInterval(timer));
  });

  // Arm one timer at the next minute boundary (re-armed every minute) while the
  // session is live, so the 1m bar advances exactly when its bucket rolls even
  // with no quote in between. The tick itself is a no-op for in-bucket paints.
  createEffect(() => {
    if (!liveSession() || asOf() != null || fromDate() != null) return;
    let timer: ReturnType<typeof setTimeout>;
    const arm = () => {
      const now = Date.now();
      timer = setTimeout(() => {
        setBarClock((n) => n + 1);
        arm();
      }, 60_000 - (now % 60_000) + 50);
    };
    arm();
    onCleanup(() => clearTimeout(timer));
  });

  const livePrice = createMemo(() => {
    if (asOf()) return null;
    const quote = live.quote();
    if (quote) return quote.ltp;
    const candles = chart.state().candles;
    return candles.length ? candles[candles.length - 1]?.c ?? null : null;
  });
  const liveChange = createMemo(() => {
    if (asOf()) return null;
    const quote = live.quote();
    if (quote?.changePct != null) return quote.changePct;
    const price = livePrice();
    if (price == null) return null;
    // Day change must use the previous session close, not the previous
    // intraday candle. The LevelBook session level carries PDC for every
    // timeframe; the daily candle fallback covers the pre-load window.
    const pdcLevel = levelBook()?.levels.find(
      (level) =>
        level.source === "session" &&
        (level.role === "PDC" || String(level.evidence?.role ?? "") === "PDC") &&
        typeof level.price === "number" &&
        level.price > 0,
    );
    const pdc = pdcLevel?.price;
    if (pdc != null) return ((price - pdc) / pdc) * 100;
    if (timeframe() !== "1D") return null;
    const candles = chart.state().candles;
    if (candles.length < 2) return null;
    const prev = candles[candles.length - 2]?.c;
    if (!prev) return null;
    return ((price - prev) / prev) * 100;
  });

  createEffect(() => {
    let active = true;
    fetchTimeframes()
      .then((list) => {
        if (!active) return;
        if (list.length > 0) setTimeframes(list);
        setCatalogStatus("ready");
      })
      .catch(() => {
        // Non-fatal: keep the fallback ladder and trust the requested frame;
        // the backend may still serve an admin-registered id.
        if (active) setCatalogStatus("failed");
      });
    onCleanup(() => {
      active = false;
    });
  });

  // The US provider serves a fixed ladder; the India registry is not reused.
  // Keep the active frame first: the shared Select does not re-apply `value`
  // when options arrive asynchronously, so it falls back to the first option.
  const visibleTimeframes = createMemo(() => {
    if (!isUS()) return timeframes();
    const ladder = timeframes().filter((tf) =>
      (US_TIMEFRAMES as readonly string[]).includes(tf.id),
    );
    const active = timeframe();
    const index = ladder.findIndex((tf) => tf.id === active);
    return index > 0
      ? [ladder[index], ...ladder.slice(0, index), ...ladder.slice(index + 1)]
      : ladder;
  });
  // PatternChartBody treats every latency at or below 30s as live, so a
  // nonzero vendor delay must never be handed to it as a structured source:
  // Upstox at 20s would otherwise read "Upstox · live". Only a genuinely
  // real-time feed (0s) keeps the source chip; a delayed feed renders the
  // honest "<name> · <delay> delayed" label instead.
  const sourceChip = createMemo<SourceChipParts>(() => {
    const source = chart.state().feedSource;
    if (!source) {
      return {
        feedLabel: chart.state().feed ?? undefined,
        delayLabel: chart.state().delayLabel ?? undefined,
      };
    }
    return honestSourceChip(source, chart.state().latencySeconds);
  });
  const usFeedLabel = createMemo(() => {
    const chip = sourceChip();
    const name = chip.name ?? chip.feedLabel ?? null;
    const delay = chip.delayLabel ?? (chip.latencySeconds === 0 ? "live" : null);
    return [name, delay].filter(Boolean).join(" · ");
  });

  const setTimeframe = (next: string) => {
    if (next === timeframe()) return;
    patchSearchParams({ tf: next });
  };

  const setAsOf = (nextAsOf: string | null, nextFrom: string | null) => {
    patchSearchParams({
      asof: nextAsOf ? nextAsOf : null,
      from: nextFrom ? nextFrom : null,
    });
  };

  // An unknown/garbled `?tf=` falls back to 1D once the catalog proves it
  // absent. US validates against its fixed ladder immediately: the async
  // `/timeframes` response starts as the 1D-only fallback, so consulting it
  // here would clobber a valid deep link (e.g. 5m) before the real options
  // arrive and fire a spurious second request. India waits for the catalog:
  // an admin-registered frame (e.g. 3m) is not in the local fallback but is
  // still valid, and a failed catalog must not rewrite the user's frame.
  createEffect(() => {
    const tf = timeframe();
    if (tf === DEFAULT_TIMEFRAME) return;

    if (isUS()) {
      if ((US_TIMEFRAMES as readonly string[]).includes(tf)) return;
      patchSearchParams({ tf: DEFAULT_TIMEFRAME });
      return;
    }

    if (catalogStatus() !== "ready") return;

    const list = visibleTimeframes();
    if (!list.length) return;
    if (list.some((spec) => spec.id === tf)) return;
    patchSearchParams({ tf: DEFAULT_TIMEFRAME });
  });

  // The loader may only own the chart slot before the first frame: after that
  // a timeframe switch clears the candles, but unmounting the chart would
  // dispose and recreate it (createChart, every series, markers, zone
  // primitive, overlay canvas, ResizeObservers). The body already paints its
  // own skeleton while candles are empty and clears the series via setData([]).
  // A seeded frame is already painted on the first render; starting from the
  // actual candle count keeps the loader out of that frame.
  const [hasPainted, setHasPainted] = createSignal(chart.state().candles.length > 0);
  createEffect(() => {
    if (chart.state().candles.length > 0) setHasPainted(true);
  });
  const showLoader = () =>
    !hasPainted() && chart.state().loading && !chart.state().error;
  const showEmpty = () =>
    !chart.state().loading && !chart.state().error && chart.state().candles.length === 0;

  /** Everything the freshness badges can explain without opening a panel. */
  const freshnessDetail = () => {
    const current = chart.state();
    const timeZone = MARKET_TIME_ZONE[current.market];
    // Describe the bars actually on screen, not the frame the URL names now.
    const tf = current.candlesTimeframe ?? timeframe();
    const zoneLabel = current.market === "india" ? "IST" : "ET";
    const cacheThrough = formatBarTime(current.cacheThrough, timeZone, tf);
    const latestBar = formatBarTime(current.latestBar, timeZone, tf);
    const barAge =
      current.cacheAgeSec != null ? formatAgeLong(current.cacheAgeSec * 1000) : null;
    return [
      cacheThrough ? `cache through ${cacheThrough} ${zoneLabel}` : null,
      latestBar ? `latest bar ${latestBar} ${zoneLabel}` : null,
      barAge ? `bar age ${barAge}` : null,
    ]
      .filter(Boolean)
      .join(" · ");
  };
  const showUpdatingBadge = () =>
    chart.state().refreshing || (chart.state().stale && chart.state().marketOpen);
  /** Successful tail notes stay out of the banner; only degraded frames warn. */
  const chartWarningNote = () => {
    const current = chart.state();
    return current.candles.length > 0 ? current.warning : null;
  };

  return (
    <div
      class="flex h-full min-h-0 w-full flex-col overflow-hidden"
      data-testid="chart-view-root"
    >
      <Show
        when={symbol()}
        fallback={
          <ChartMessage
            testId="chart-view-error"
            title="No symbol specified"
            detail="Open a symbol from the screener, or use /chart/SYMBOL."
            actionLabel="Back to Screener"
            onAction={() => navigate("/screener")}
          />
        }
      >
        <div
          data-testid="chart-view"
          id="chart-view"
          data-market={chart.state().market}
          data-feed={chart.state().feed ?? ""}
          data-delay-label={chart.state().delayLabel ?? ""}
          data-session-date={chart.state().sessionDate ?? ""}
          data-data-source={chart.state().dataSource ?? ""}
          data-candle-timeframe={chart.state().candlesTimeframe ?? ""}
          data-cache-through={chart.state().cacheThrough ?? ""}
          data-latest-bar={chart.state().latestBar ?? ""}
          data-market-open={chart.state().marketOpen ? "1" : "0"}
          data-appended={chart.state().appended}
          data-updated={chart.state().updated}
          data-refreshing={chart.state().refreshing ? "1" : "0"}
          data-live-ltp={live.quote()?.ltp ?? ""}
          data-live-delay={live.quote()?.delayLabel ?? ""}
          data-last-bar={lastDisplayCandle()?.t ?? ""}
          data-last-close={lastDisplayCandle()?.c ?? ""}
          class="flex min-h-0 w-full flex-1 flex-col overflow-x-hidden overflow-y-auto bg-fin-bg lg:overflow-hidden"
        >
        {/* One stage, two presentations: expanding only restyles this node.
            The chart body (and its lightweight-charts instance) is never
            unmounted, so opening/closing fullscreen cannot create a second
            chart, overlay canvas or data build. */}
        <div
          data-testid={expanded() ? "patterns-fullscreen-modal" : "chart-stage"}
          class={
            expanded()
              ? "fixed inset-0 z-[1300] flex min-h-0 w-full flex-col overflow-hidden bg-fin-bg"
              : "flex min-h-0 w-full flex-1 flex-col"
          }
        >
        <div
          data-testid="chart-header"
          class="shrink-0 border-b border-fin-border px-4 py-2"
        >
          <ToolbarRow gap={8} className="min-w-0">
            <PatternChartToolbar
              leading={
                <Button
                  size="xs"
                  variant="subtle"
                  onClick={() => navigate(-1)}
                  data-testid="chart-back-btn"
                >
                  ← Back
                </Button>
              }
              title={<SymbolTvLink symbol={symbol()} tvSymbol={isUS() ? stripExchange(symbol()) : undefined} testId="chart-title">{symbol().toUpperCase()}</SymbolTvLink>}
              titleSize="md"
              timeframe={timeframe()}
              timeframes={visibleTimeframes()}
              onTimeframeChange={setTimeframe}
              loading={chart.state().loading}
              asOf={isUS() ? null : asOf()}
              fromDate={isUS() ? null : fromDate()}
              onAsOfChange={isUS() ? undefined : setAsOf}
            />
            <Show when={!isUS() && chart.state().source}>
              {(source) => (
                <Badge size="xs" color="dimmed" data-testid="chart-pattern-source">
                  {source() === "scan" ? "SCAN" : "LIVE"}
                </Badge>
              )}
            </Show>
            <Show when={levelsChip()}>
              {(chip) => (
                <Badge
                  size="xs"
                  color={chip().stale ? "warning" : "dimmed"}
                  data-testid="chart-levels-freshness"
                  title={
                    chip().stale
                      ? `LevelBook snapshot is from ${chip().key}, older than the current${chip().today ? ` ${chip().today}` : ""} IST session`
                      : `LevelBook snapshot for ${chip().key}`
                  }
                >
                  Levels · {chip().label}
                </Badge>
              )}
            </Show>
            <Show when={chart.state().stale}>
              <Badge
                size="xs"
                color="warning"
                data-testid="chart-freshness-stale"
                title={freshnessDetail() || "Served from the candle cache"}
              >
                STALE
              </Badge>
            </Show>
            <Show when={showUpdatingBadge()}>
              <Badge
                size="xs"
                color="info"
                data-testid="chart-freshness-updating"
                title="Fetching newer bars in the background"
              >
                UPDATING
              </Badge>
            </Show>
            <Show when={chart.state().appended > 0}>
              <Badge
                size="xs"
                color="success"
                data-testid="chart-freshness-appended"
                title={freshnessDetail()}
              >
                {`+${chart.state().appended} BARS`}
              </Badge>
            </Show>
            <Show when={chart.state().appended === 0 && chart.state().updated > 0}>
              <Badge
                size="xs"
                color="success"
                data-testid="chart-freshness-updated"
                title={freshnessDetail()}
              >
                UPDATED
              </Badge>
            </Show>
            <Show when={live.quote()}>
              {(quote) => (
                <Badge
                  size="xs"
                  color="dimmed"
                  data-testid="chart-live-quote"
                  title={`${quote().symbol} LTP from the vendor-delayed market snapshot${quote().asOf ? ` (as of ${quote().asOf})` : ""} · never real-time`}
                >
                  {`LTP · ${quote().delayLabel}`}
                </Badge>
              )}
            </Show>
            {/* A BSE chart has no tick stream to join: the market snapshot is
                the NSE scan. Say so instead of leaving the chart looking
                frozen; the 60s candle revalidation below still runs. */}
            <Show
              when={
                !isUS() && asOf() == null && fromDate() == null && live.noLiveFeed()
              }
            >
              <Badge
                size="xs"
                color="dimmed"
                data-testid="chart-no-live-feed"
                title="BSE has no live tick feed here: the market snapshot streams the NSE scan only. Candles still revalidate every 60s while the session is open."
              >
                BSE · no live feed
              </Badge>
            </Show>
            <Show when={isUS()}>
              <Show when={usFeedLabel()}>
                <Badge size="xs" color="dimmed" data-testid="chart-us-feed">
                  {usFeedLabel()}
                </Badge>
              </Show>
              <Show when={chart.state().sessionDate}>
                {(session) => (
                  <Badge size="xs" color="dimmed" data-testid="chart-us-session">
                    {session()}
                  </Badge>
                )}
              </Show>
            </Show>
            <Show
              when={expanded()}
              fallback={
                <Tooltip label="Expand chart">
                  <ActionIcon
                    size="xs"
                    variant="subtle"
                    aria-label="Expand chart"
                    data-testid="chart-expand"
                    onClick={() => setExpanded(true)}
                  >
                    <IconArrowsMaximize size={14} />
                  </ActionIcon>
                </Tooltip>
              }
            >
              <Tooltip label="Refresh chart data">
                <ActionIcon
                  size="xs"
                  variant="subtle"
                  aria-label="Refresh chart data"
                  title="Refresh chart data"
                  loading={chart.state().loading}
                  data-testid="patterns-dock-refresh"
                  onClick={refreshChartAndLevels}
                >
                  <IconRefresh size={14} />
                </ActionIcon>
              </Tooltip>
              <Tooltip label="Exit fullscreen">
                <ActionIcon
                  size="xs"
                  variant="subtle"
                  aria-label="Exit fullscreen"
                  data-testid="patterns-fullscreen-modal-close"
                  onClick={() => setExpanded(false)}
                >
                  <IconX size={14} />
                </ActionIcon>
              </Tooltip>
            </Show>
          </ToolbarRow>
        </div>

        <Show when={chartWarningNote()}>
          {(note) => (
            <div
              data-testid="chart-warning"
              role="status"
              class="flex min-w-0 shrink-0 items-center gap-2 border-b border-fin-border px-4 py-2"
            >
              <Badge size="xs" color="warning">
                NOTE
              </Badge>
              <Text
                size="xs"
                c="dimmed"
                truncate
                title={note()}
                class="text-ui-micro"
                data-testid="chart-warning-text"
              >
                {note()}
              </Text>
            </div>
          )}
        </Show>

        <Switch>
          <Match when={chart.state().error}>
            {(err) => (
              <ChartMessage
                testId="chart-error"
                title={`Couldn't load ${symbol().toUpperCase()}`}
                detail={err()}
                actionLabel="Retry"
                onAction={chart.reload}
              />
            )}
          </Match>
          <Match when={showLoader()}>
            <Center
              data-testid="chart-loading"
              className="flex flex-1 min-h-0 items-center justify-center"
            >
              <Loader size="sm" />
            </Center>
          </Match>
          <Match when={showEmpty()}>
            <NoCandlesPanel
              symbol={symbol().toUpperCase()}
              timeframe={timeframe()}
              note={chart.state().note}
              onTimeframeChange={setTimeframe}
              onRetry={chart.reload}
            />
          </Match>
          <Match when={true}>
            <PatternChartBody
              fill
              market={market()}
              hit={chart.state().hit}
              hits={chart.state().hits}
              onSelectHit={chart.selectHit}
              candles={displayCandles()}
              overlays={chart.state().overlays}
              timeframe={timeframe()}
              indicators={chart.state().indicators}
              srZones={chart.state().srZones}
              levelBook={levelBook() ?? null}
              livePrice={livePrice()}
              liveChange={liveChange()}
              marketOpen={chart.state().marketOpen}
              loading={chart.state().loading}
              appliedAsOf={chart.state().appliedAsOf}
              asOf={isUS() ? null : asOf()}
              feedLabel={sourceChip().feedLabel}
              delayLabel={sourceChip().delayLabel}
              source={sourceChip().source}
              latencySeconds={sourceChip().latencySeconds}
              emptyState={
                isUS() ? undefined : (
                  <NoPatternsPanel
                    symbol={symbol().toUpperCase()}
                    timeframe={timeframe()}
                    timeframes={visibleTimeframes()}
                    onChange={setTimeframe}
                  />
                )
              }
              symbol={symbol().toUpperCase()}
              impliedMoveRefreshKey={impliedMoveRefreshKey()}
            />
          </Match>
        </Switch>
        </div>
      </div>
      </Show>
    </div>
  );
};

export default ChartView;
