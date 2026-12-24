/**
 * Market → Vis "Bar race" (registered after Relative volume).
 * ECharts bar-race form (apache/echarts-examples `bar-race-country`):
 * horizontal bars, `realtimeSort`, inverse category axis capped at the
 * displayed top-N, counting value labels. Frame = one settled poll snapshot
 * (5 s in the app; the story ticks faster); the tween plays inside the poll
 * period, then the frame holds still. No data is invented between polls.
 */
import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount, untrack } from "solid-js";
import { Box, Chip, SegmentedControl, Text, typeSize, useMediaQuery } from "@/ui";
import { CHART_AXIS, CHART_GRID, CHART_LABEL, CHART_MUTED, VIZ_BG, VIZ_PANEL } from "@/ui/palette";
import { displaySymbol } from "@/config/tvSymbols";
import { hasLogo, logoUrl, symbolLogoUrl } from "@/config/logos";
import { loadEcharts } from "@/utils/loadEcharts";
import { escapeHtml } from "@/utils/html";
import { REDUCED_MOTION_QUERY } from "@/utils/motion";
import { formatCurrencyCompact, formatTimeOnlyIst } from "@/utils/ui-helpers";
import type { CurrencyCode } from "@/config/currency";
import type { MarketRow } from "@/types/marketScreener";
import type { VisRenderProps } from "./MarketMapView";
import { VisEmpty, VisFrame, VisTitle } from "./vis/VisFrame";
import { formatSignedPct, isFiniteNumber, robustScaleMax, vizPnlColor } from "./vis/visScale";

export type RaceMetricId = "relvol" | "change" | "turnover";

export const RACE_METRICS: ReadonlyArray<{ value: RaceMetricId; label: string }> = [
  { value: "relvol", label: "Rel vol" },
  { value: "change", label: "Day change (magnitude)" },
  { value: "turnover", label: "Turnover" },
];

export const RACE_TOP_N_OPTIONS: ReadonlyArray<{ value: string; label: string }> = [
  { value: "15", label: "15" },
  { value: "20", label: "20" },
  { value: "25", label: "25" },
];

/** Tween budget inside one poll period; the rest of the period is a hold. */
export const RACE_TWEEN_MS = 1600;
export const RACE_REORDER_MS = 600;
/**
 * Category prune horizon: a symbol absent from the candidate pool for this
 * many consecutive frames is dropped — but only from the trailing suffix of
 * the stable order, so surviving indices (bar identities) never shift.
 */
export const RACE_CATEGORY_PRUNE_MISSES = 3;
/** Painted logo badge size on a race bar (insideLeft, like SymbolAvatar's 16px row size). */
export const RACE_LOGO_SIZE_PX = 16;
/**
 * Logo badges hide on bars below this fraction of the pool leader's sort
 * value: at that length the badge would spill past the bar end.
 */
export const RACE_LOGO_MIN_RELATIVE_VALUE = 0.08;

/** Indexed by metric because the units (×, pp, %) differ. */
const HYSTERESIS_MARGIN: Record<RaceMetricId, (challenger: number, incumbent: number) => boolean> = {
  // Challenger must beat the lowest incumbent by >=3% relative to enter.
  relvol: (c, i) => c >= i * 1.03,
  turnover: (c, i) => c >= i * 1.03,
  // Day-change races on |change|: >=0.2pp clear margin to enter.
  change: (c, i) => c >= i + 0.2,
};

export interface RaceEntry {
  symbol: string;
  /** TradingView logoid slug from the source row, when available. */
  logoid: string | null;
  name: string;
  sector: string | null;
  /** Displayed (labelled) value: signed change for `change`, raw otherwise. */
  value: number;
  /** Ranking key: |change| for `change`, the value itself otherwise. */
  sortValue: number;
  change: number | null;
  currency: CurrencyCode;
  /** 1-based rank inside the displayed top-N, null when only in the pool. */
  rank: number | null;
  /** Places gained vs the previous frame's display rank (▲ positive). */
  delta: number | null;
}

export interface RaceFrame {
  metric: RaceMetricId;
  topN: number;
  /** Candidate pool (<= 2*topN), sorted desc; bars below the fold live here. */
  pool: RaceEntry[];
  displayed: RaceEntry[];
  /**
   * Stable category order for the axis within a race context: first-seen order;
   * new symbols append, and only an absent trailing suffix is pruned.
   * contextReset / universe jumps start a new context and rebuild categories.
   * realtimeSort keys identity to these slots, so reordering them per frame
   * (e.g. pool order) breaks bar identity mid-race.
   */
  categories: string[];
  /** Consecutive frames each category has been absent from the pool. */
  categoryMisses: ReadonlyMap<string, number>;
  /** True when this frame starts a new context (universe jump): snap, no tween. */
  contextReset: boolean;
}

type RacePrev = {
  symbols: string[];
  ranks: ReadonlyMap<string, number>;
  categories?: string[];
  poolSymbols?: string[];
  categoryMisses?: ReadonlyMap<string, number>;
} | null;

export function raceSortValue(row: MarketRow, metric: RaceMetricId): number | null {
  if (metric === "relvol") {
    return isFiniteNumber(row.relativeVolume) && row.relativeVolume >= 0 ? row.relativeVolume : null;
  }
  if (metric === "turnover") {
    return isFiniteNumber(row.valueTraded) && row.valueTraded >= 0 ? row.valueTraded : null;
  }
  return isFiniteNumber(row.change) ? Math.abs(row.change) : null;
}

export function formatRaceValue(value: number | null, metric: RaceMetricId, currency: CurrencyCode = "INR"): string {
  if (!isFiniteNumber(value)) return "—";
  if (metric === "relvol") return `${value.toFixed(1)}×`;
  if (metric === "turnover") return formatCurrencyCompact(value, currency);
  return formatSignedPct(value);
}

function toEntry(row: MarketRow, metric: RaceMetricId, sortValue: number): RaceEntry {
  return {
    symbol: row.symbol,
    logoid: typeof row.logoid === "string" && row.logoid.trim() !== "" ? row.logoid : null,
    name: typeof row.name === "string" && row.name ? row.name : displaySymbol(row.symbol),
    sector: typeof row.sector === "string" && row.sector.trim() ? row.sector.trim() : null,
    value: metric === "change" ? (row.change as number) : sortValue,
    sortValue,
    change: isFiniteNumber(row.change) ? row.change : null,
    currency: row.currency === "USD" ? "USD" : "INR",
    rank: null,
    delta: null,
  };
}

/**
 * Pure frame selector: eligible rows sorted desc (symbol breaks ties), top-N
 * displayed from a 2N candidate pool. Sticky membership: a previous-frame
 * incumbent inside the pool displaces the weakest *new* entrant unless that
 * entrant beats it by the metric margin (see HYSTERESIS_MARGIN), so ranks at
 * the fold cannot flap on rounding differences between polls.
 */
export function selectRaceFrame(
  rows: ReadonlyArray<MarketRow> | null | undefined,
  metric: RaceMetricId,
  topN = 20,
  prev: RacePrev = null,
): RaceFrame {
  const n = Math.max(1, Math.floor(topN));
  const eligible: RaceEntry[] = [];
  for (const row of rows ?? []) {
    if (!row || typeof row.symbol !== "string" || row.symbol.trim() === "") continue;
    const sortValue = raceSortValue(row, metric);
    if (sortValue === null) continue;
    eligible.push(toEntry(row, metric, sortValue));
  }
  eligible.sort((a, b) => b.sortValue - a.sortValue || a.symbol.localeCompare(b.symbol));
  const pool = eligible.slice(0, Math.min(eligible.length, n * 2));
  const bySymbol = new Map(pool.map((e) => [e.symbol, e]));

  // Universe jump: the new pool barely overlaps the previous one, so this
  // is a different race entirely — drop hysteresis, deltas and categories.
  let effectivePrev = prev;
  let contextReset = false;
  if (prev && prev.poolSymbols && prev.poolSymbols.length > 0 && pool.length > 0) {
    const prevPool = new Set(prev.poolSymbols);
    const overlap = pool.filter((e) => prevPool.has(e.symbol)).length;
    if (overlap < 0.5 * Math.min(pool.length, prev.poolSymbols.length)) {
      effectivePrev = null;
      contextReset = true;
    }
  }

  let displayedSymbols = pool.slice(0, n).map((e) => e.symbol);
  if (effectivePrev && effectivePrev.symbols.length > 0 && displayedSymbols.length > 0) {
    const prevSet = new Set(effectivePrev.symbols);
    const beats = HYSTERESIS_MARGIN[metric];
    for (const incumbentSymbol of effectivePrev.symbols) {
      if (displayedSymbols.includes(incumbentSymbol)) continue;
      const incumbent = bySymbol.get(incumbentSymbol);
      if (!incumbent) continue;
      // Weakest displayed entry that was not in the previous frame.
      let evictIndex = -1;
      for (let i = displayedSymbols.length - 1; i >= 0; i--) {
        if (!prevSet.has(displayedSymbols[i]!)) {
          evictIndex = i;
          break;
        }
      }
      if (evictIndex < 0) break;
      const challenger = bySymbol.get(displayedSymbols[evictIndex]!);
      if (!challenger) continue;
      if (!beats(challenger.sortValue, incumbent.sortValue)) {
        displayedSymbols[evictIndex] = incumbentSymbol;
      }
    }
  }

  const displayedSet = new Set(displayedSymbols);
  const displayed = pool
    .filter((e) => displayedSet.has(e.symbol))
    .sort((a, b) => b.sortValue - a.sortValue || a.symbol.localeCompare(b.symbol))
    .map((e, i) => {
      const rank = i + 1;
      const prevRank = effectivePrev?.ranks.get(e.symbol) ?? null;
      return { ...e, rank, delta: prevRank === null ? null : prevRank - rank };
    });
  const rankedBySymbol = new Map(displayed.map((e) => [e.symbol, e]));
  const finalPool = pool.map((e) => rankedBySymbol.get(e.symbol) ?? e);
  // Stable categories with bounded growth: count consecutive absences,
  // then drop only the trailing suffix that has been absent >= K frames.
  // Pruned symbols are outside today's pool, hence never displayed, so
  // displayed order is untouched; suffix-only keeps every surviving
  // category at its previous index (bar identity preserved).
  const prevMisses = effectivePrev?.categoryMisses;
  const categoryMisses = new Map<string, number>();
  for (const c of effectivePrev?.categories ?? []) {
    categoryMisses.set(c, bySymbol.has(c) ? 0 : (prevMisses?.get(c) ?? 0) + 1);
  }
  const categories = [...(effectivePrev?.categories ?? [])];
  while (
    categories.length > 0 &&
    (categoryMisses.get(categories[categories.length - 1]!) ?? 0) >= RACE_CATEGORY_PRUNE_MISSES
  ) {
    categoryMisses.delete(categories.pop()!);
  }
  const seenCategory = new Set(categories);
  for (const e of finalPool) {
    if (!seenCategory.has(e.symbol)) {
      categories.push(e.symbol);
      seenCategory.add(e.symbol);
      categoryMisses.set(e.symbol, 0);
    }
  }
  return { metric, topN: n, pool: finalPool, displayed, categories, categoryMisses, contextReset };
}

/** 1-based displayed rank of a symbol in a frame, or null when not displayed. */
export function rankOf(frame: RaceFrame | null | undefined, symbol: string): number | null {
  return frame?.displayed.find((e) => e.symbol === symbol)?.rank ?? null;
}

function frameSignature(frame: RaceFrame): string {
  return `${frame.metric}:${frame.topN}:${frame.pool.map((e) => `${e.symbol}=${e.sortValue}`).join(",")}`;
}

export interface RaceScale {
  /** Colour-domain extent for the day-change ramp (floor 1). */
  extent: number;
  /** Explicit x-axis max, or null to keep ECharts' `dataMax`. */
  xMax: number | null;
  axisCapped: boolean;
  colorCapped: boolean;
}

/**
 * Shared scales for one race frame. Both the raced-metric axis and the
 * day-change colour ramp use the largest reading, robustly capped so one
 * outlier cannot flatten the rest of the pool: no domination keeps today's
 * exact values (`dataMax` axis and the plain colour extent), a dominated one
 * clamps to p90. Bar-end labels still print each true value.
 */
export function raceScale(frame: RaceFrame): RaceScale {
  const changes = frame.pool.map((entry) => Math.abs(entry.change ?? 0));
  const sortValues = frame.pool.map((entry) => entry.sortValue);
  const rawExtent = Math.max(1, ...changes);
  const extent = Math.max(1, robustScaleMax(changes) ?? 0);
  const rawMax = Math.max(0, ...sortValues);
  const robustMax = robustScaleMax(sortValues);
  const xMax = robustMax !== null && robustMax < rawMax ? robustMax : null;
  return { extent, xMax, axisCapped: xMax !== null, colorCapped: extent < rawExtent };
}

export interface BarRaceOptionOpts {
  animate: boolean;
  reducedMotion: boolean;
  currency?: CurrencyCode;
  /** Tween length for this frame transition; defaults to the plan's 1600ms. */
  tweenMs?: number;
  /** Narrow canvas: hide x-axis ticks (bar-end labels carry the values). */
  narrow?: boolean;
}

/** Pure ECharts option builder (bar-race-country shape); unit-tested. */
export function buildBarRaceOption(frame: RaceFrame, opts: BarRaceOptionOpts): Record<string, unknown> {
  const scale = raceScale(frame);
  const { extent, xMax } = scale;
  // A capped axis can sit far below the true leader; ECharts' animated bar
  // layout blanks the canvas at extreme ratios, so a capped frame snaps
  // instead of tweening (the values and the ranking stay exact).
  const animated =
    opts.animate && !opts.reducedMotion && !frame.contextReset && !scale.axisCapped;
  // Data aligns to the stable category slots; symbols seen in earlier
  // frames but outside today's pool carry '-' (no bar) at their old slot.
  const bySymbol = new Map(frame.pool.map((e) => [e.symbol, e]));
  const categories = frame.categories?.length ? frame.categories : frame.pool.map((e) => e.symbol);
  const data = categories.map((symbol) => {
    const e = bySymbol.get(symbol);
    return e
      ? {
          name: e.symbol,
          value: e.sortValue as number | "-",
          symbol: e.symbol,
          logoid: e.logoid,
          displayValue: e.value,
          currency: e.currency,
          change: e.change,
          sector: e.sector,
          rank: e.rank,
          delta: e.delta,
          itemStyle: { color: vizPnlColor(e.change, extent) },
        }
      : {
          name: symbol,
          value: "-" as const,
          symbol,
          logoid: null,
          displayValue: 0,
          currency: "INR" as CurrencyCode,
          change: null,
          sector: null,
          rank: null,
          delta: null,
          itemStyle: { color: vizPnlColor(null, extent) },
        };
  });
  const tweenMs = opts.tweenMs ?? RACE_TWEEN_MS;
  const labelFor = (params: { value?: number; data?: (typeof data)[number] }): string => {
    const d = params?.data;
    if (!d || d.value === "-") return "";
    const arrow = d.delta === null || d.delta === 0 ? "" : d.delta > 0 ? ` ▲${d.delta}` : ` ▼${-d.delta}`;
    // params.value is the animated (counting) sort value; for `change` the
    // sort key is |change|, so re-apply the datum's sign to keep it signed.
    const animated =
      typeof params?.value === "number" && Number.isFinite(params.value)
        ? frame.metric === "change"
          ? Math.sign(d.displayValue || 1) * Math.abs(params.value)
          : params.value
        : d.displayValue;
    return `${formatRaceValue(animated, frame.metric, d.currency)}${arrow}`;
  };
  // Logo badges ride a silent overlay series (the treemap pattern): per-datum
  // rich labels can carry each symbol's own image, which one shared axisLabel
  // rich style cannot, and the badge stays glued to its datum while
  // realtimeSort reorders. Only displayed bars long enough to hold the badge
  // get one; the pool below the fold and narrow canvases stay text-only.
  const maxSortValue = Math.max(0, ...frame.pool.map((e) => e.sortValue));
  const logoData = data.map((d) => {
    const entry = bySymbol.get(d.symbol);
    const showLogo =
      !opts.narrow &&
      entry !== undefined &&
      entry.rank !== null &&
      d.value !== "-" &&
      maxSortValue > 0 &&
      entry.sortValue >= RACE_LOGO_MIN_RELATIVE_VALUE * maxSortValue;
    if (!showLogo || !entry) {
      return { name: d.name, value: d.value, symbol: d.symbol, logoid: d.logoid, label: { show: false } };
    }
    const image = hasLogo(entry.logoid) ? logoUrl(entry.logoid) : symbolLogoUrl(displaySymbol(entry.symbol));
    return {
      name: d.name,
      value: d.value,
      symbol: d.symbol,
      logoid: d.logoid,
      label: {
        show: true,
        position: "insideLeft",
        padding: [0, 4, 0, 4],
        formatter: "{logo|}",
        rich: {
          logo: {
            backgroundColor: { image },
            width: RACE_LOGO_SIZE_PX,
            height: RACE_LOGO_SIZE_PX,
          },
        },
      },
    };
  });
  return {
    backgroundColor: "transparent",
    textStyle: { color: CHART_LABEL, fontFamily: "ui-monospace, monospace", fontSize: typeSize("micro") },
    aria: {
      enabled: true,
      label: {
        description: `Bar race by ${frame.metric}: ${frame.displayed[0]?.symbol ?? "no symbols"} leads at ${frame.displayed.length} displayed names.`,
      },
    },
    animation: animated,
    animationDuration: 0,
    animationDurationUpdate: animated ? tweenMs : 0,
    animationEasingUpdate: "linear",
    grid: { left: 8, right: 86, top: 8, bottom: 28, containLabel: true },
    tooltip: {
      trigger: "item",
      confine: true,
      backgroundColor: VIZ_PANEL,
      borderColor: CHART_AXIS,
      textStyle: { color: CHART_LABEL, fontSize: typeSize("micro") },
      formatter: (params: { data?: (typeof data)[number] }) => {
        const d = params?.data;
        if (!d) return "";
        const sector = d.sector ?? "—";
        return `${escapeHtml(displaySymbol(d.symbol))} · ${escapeHtml(sector)} · ${formatRaceValue(d.displayValue, frame.metric, d.currency)} · change ${formatSignedPct(d.change)}`;
      },
    },
    xAxis: {
      type: "value",
      // Explicit ceiling only while one racer dominates; otherwise dataMax.
      max: xMax ?? "dataMax",
      splitNumber: 4,
      axisLabel: {
        show: !opts.narrow,
        color: CHART_LABEL,
        fontSize: typeSize("micro"),
        formatter: (value: number) =>
          frame.metric === "turnover"
            ? formatCurrencyCompact(value, opts.currency ?? "INR")
            : value.toFixed(1),
      },
      splitLine: { lineStyle: { color: CHART_GRID, type: "dashed" } },
    },
    yAxis: {
      type: "category",
      // Stable first-seen order (frame.categories): realtimeSort reorders
      // ticks by value internally; the axis list itself must never shuffle.
      data: categories,
      inverse: true,
      // Only the top-N ticks are shown; the rest of the pool waits below.
      max: Math.max(0, frame.displayed.length - 1),
      axisLabel: {
        color: CHART_LABEL,
        fontSize: typeSize("micro"),
        formatter: (value: string) => displaySymbol(value),
      },
      animationDuration: 0,
      animationDurationUpdate: animated ? Math.min(RACE_REORDER_MS, tweenMs) : 0,
    },
    series: [
      {
        id: "race-bars",
        type: "bar",
        realtimeSort: true,
        data,
        barCategoryGap: "28%",
        itemStyle: { borderRadius: [0, 4, 4, 0] },
        label: {
          show: true,
          position: "right",
          fontSize: typeSize("micro"),
          fontFamily: "ui-monospace, monospace",
          color: CHART_LABEL,
          valueAnimation: animated,
          formatter: labelFor,
        },
        emphasis: { focus: "self" },
      },
      {
        id: "race-logos",
        type: "bar",
        realtimeSort: true,
        silent: true,
        z: 10,
        barGap: "-100%",
        barCategoryGap: "28%",
        itemStyle: { color: "transparent", borderWidth: 0 },
        emphasis: { disabled: true },
        tooltip: { show: false },
        data: logoData,
      },
    ],
  };
}

/** Owns the ECharts instance; the option builder stays pure for tests. */
function RaceCanvas(props: {
  option: Record<string, unknown> | null;
  onSymbolClick?: (symbol: string) => void;
  onWidthChange?: (width: number) => void;
}) {
  let chartEl: HTMLDivElement | undefined;
  let chart: { setOption: (o: unknown) => void; on: (e: string, h: (p: any) => void) => void; resize: () => void; dispose: () => void } | null = null;
  let disposed = false;
  let resizeFrame = 0;
  let observer: ResizeObserver | null = null;

  const handleClick = (params: { data?: { symbol?: string } }) => {
    const symbol = params?.data?.symbol;
    if (typeof symbol === "string" && symbol.trim() !== "") props.onSymbolClick?.(symbol);
  };

  onMount(() => {
    if (chartEl && chartEl.clientWidth > 0) props.onWidthChange?.(chartEl.clientWidth);
    void loadEcharts().then((lib) => {
      if (disposed || !lib || !chartEl) return;
      chart = lib.init(chartEl, undefined, { renderer: "canvas" });
      if (props.option) chart?.setOption(props.option);
      if (props.onSymbolClick) chart?.on("click", handleClick);
      if (typeof ResizeObserver !== "undefined") {
        observer = new ResizeObserver((entries) => {
          const width = entries[0]?.contentRect.width ?? 0;
          if (width > 0) props.onWidthChange?.(width);
          if (resizeFrame) return;
          resizeFrame = requestAnimationFrame(() => {
            resizeFrame = 0;
            chart?.resize();
          });
        });
        observer.observe(chartEl);
      }
    });
  });

  createEffect(() => {
    const next = props.option;
    // Merge (not notMerge): the stable series id diffs bars by category so
    // realtimeSort can tween lengths and tick order between polls.
    if (next) chart?.setOption(next);
  });

  onCleanup(() => {
    disposed = true;
    if (resizeFrame) cancelAnimationFrame(resizeFrame);
    observer?.disconnect();
    observer = null;
    chart?.dispose();
    chart = null;
  });

  return (
    <Box className="flex-1 min-w-0 min-h-0 flex" role="img" aria-label="Bar race chart">
      <div ref={(el) => (chartEl = el)} data-testid="race-canvas" style={{ height: "100%", width: "100%", "min-height": "280px" }} />
    </Box>
  );
}

export type BarRaceViewProps = VisRenderProps & {
  initialMetric?: RaceMetricId;
  initialTopN?: number;
  /** Force instant swaps (story/testing); otherwise honours the OS setting. */
  reducedMotion?: boolean;
  /** Frame tween length (default plan value 1600ms for the real 5s poll). */
  tweenMs?: number;
};

export function BarRaceView(props: BarRaceViewProps) {
  const [metric, setMetric] = createSignal<RaceMetricId>(props.initialMetric ?? "relvol");
  const [topN, setTopN] = createSignal<string>(String(props.initialTopN ?? 20));
  const [manualPause, setManualPause] = createSignal(false);
  const [hoverPause, setHoverPause] = createSignal(false);
  const paused = () => manualPause() || hoverPause();

  const [applied, setApplied] = createSignal<RaceFrame | null>(null);
  const [pending, setPending] = createSignal<RaceFrame | null>(null);
  // Snapshot stamp of the APPLIED frame (its `as_of`), captured at apply
  // time so a held frame keeps its own data time. The footer never shows the
  // browser-local clock: on a UTC headless box that read 08:41 next to the
  // status bar's IST as-of for the very same snapshot.
  const [appliedAsOf, setAppliedAsOf] = createSignal<string | null>(null);
  const appliedDataTime = () =>
    appliedAsOf() ? formatTimeOnlyIst(appliedAsOf()!) : null;
  const [animateNext, setAnimateNext] = createSignal(false);
  const [narrow, setNarrow] = createSignal(false);

  let appliedKey = "";
  let appliedSignature = "";
  // VisRenderProps carries no universe id; currency + pool overlap are the
  // available context signals (see selectRaceFrame for the overlap reset).
  let lastCurrency = props.currency;

  const applyFrame = (frame: RaceFrame) => {
    const key = `${frame.metric}:${frame.topN}`;
    const signature = frameSignature(frame);
    const sameFrame = signature === appliedSignature && key === appliedKey;
    // First frame / context switch (metric, top-N, universe jump) snaps;
    // a settled poll-to-poll transition tweens.
    setAnimateNext(!sameFrame && key === appliedKey && appliedKey !== "" && !frame.contextReset);
    appliedKey = key;
    appliedSignature = signature;
    setPending(null);
    if (!sameFrame) setApplied(frame);
    setAppliedAsOf(props.asOf ?? null);
  };

  // New poll (or metric/top-N change): compute the next frame from the last
  // *computed* frame (pending while held, else applied) for hysteresis/deltas.
  createEffect(() => {
    const rows = props.rows ?? [];
    const m = metric();
    const n = Number(topN());
    const currency = props.currency;
    const currencyChanged = lastCurrency !== currency;
    lastCurrency = currency;
    const prevFrame = untrack(() => pending() ?? applied());
    const prev: RacePrev =
      !currencyChanged && prevFrame && prevFrame.metric === m && prevFrame.topN === n
        ? {
            symbols: prevFrame.displayed.map((e) => e.symbol),
            ranks: new Map(prevFrame.displayed.map((e) => [e.symbol, e.rank ?? 0])),
            categories: prevFrame.categories,
            poolSymbols: prevFrame.pool.map((e) => e.symbol),
            categoryMisses: prevFrame.categoryMisses,
          }
        : null;
    const frame = selectRaceFrame(rows, m, n, prev);
    if (currencyChanged) frame.contextReset = true;
    // Explicit context switches (metric / top-N / universe) are user
    // commands, not poll frames: they apply immediately even while held.
    const contextSwitch =
      frame.contextReset || !prevFrame || prevFrame.metric !== m || prevFrame.topN !== n;
    if (!contextSwitch && untrack(paused)) {
      setPending(frame);
    } else {
      applyFrame(frame);
    }
  });

  // Release: apply the buffered frame with the normal tween.
  createEffect(() => {
    if (!paused()) {
      const p = pending();
      if (p) applyFrame(p);
    }
  });

  const systemReducedMotion = useMediaQuery(REDUCED_MOTION_QUERY, false);
  const reducedMotion = () => props.reducedMotion ?? systemReducedMotion();
  const option = createMemo(() => {
    const frame = applied();
    if (!frame) return null;
    return buildBarRaceOption(frame, {
      animate: animateNext(),
      reducedMotion: reducedMotion(),
      tweenMs: props.tweenMs,
      currency: props.currency,
      narrow: narrow(),
    });
  });

  const empty = createMemo(() => applied() !== null && applied()!.pool.length === 0);
  // Legend/SR list describe the APPLIED frame: while held, the metric
  // signal may already have moved on, and formatting old entries with the
  // new metric's formatter would print nonsense (turnover as %).
  const appliedMetric = () => applied()?.metric ?? metric();
  const legendText = () =>
    `colour = day change · raced metric: ${RACE_METRICS.find((m) => m.value === appliedMetric())?.label ?? appliedMetric()} · top ${applied()?.displayed.length ?? Number(topN())} of ${applied()?.pool.length ?? 0}`;
  /** Honest note when either shared scale is clamped; empty otherwise. */
  const scaleNote = createMemo(() => {
    const frame = applied();
    if (!frame) return "";
    const scale = raceScale(frame);
    const parts: string[] = [];
    if (scale.axisCapped) {
      parts.push(
        `axis ${formatRaceValue(scale.xMax, frame.metric, frame.displayed[0]?.currency)}`,
      );
    }
    if (scale.colorCapped) parts.push(`colour ±${scale.extent.toFixed(1)}%`);
    return parts.length > 0 ? `scale capped: ${parts.join(" · ")}` : "";
  });

  let groupEl: HTMLDivElement | undefined;
  const onFocusOut = (e: FocusEvent) => {
    // Moving focus between controls inside the panel must not release
    // (and re-acquire) the hold mid-interaction.
    const next = e.relatedTarget as Node | null;
    if (next && groupEl?.contains(next)) return;
    setHoverPause(false);
  };

  return (
    <VisFrame testId="race-view">
      <Box
        ref={(el: HTMLDivElement) => (groupEl = el)}
        className="flex-1 min-w-0 min-h-0 flex flex-col outline-none"
        tabIndex={0}
        role="group"
        aria-label="Bar race. Hover or focus to hold the current frame."
        onMouseEnter={() => setHoverPause(true)}
        onMouseLeave={() => setHoverPause(false)}
        onFocusIn={() => setHoverPause(true)}
        onFocusOut={onFocusOut}
        data-race-paused={paused() ? "true" : "false"}
      >
        <Box
          className="min-h-10 flex-shrink-0 flex flex-wrap items-center gap-x-2 gap-y-1 border-b px-2 py-1"
          style={{ "border-color": CHART_GRID }}
          data-testid="race-toolbar"
        >
          <VisTitle>Bar race</VisTitle>
          <SegmentedControl
            size="xs"
            value={metric()}
            data={RACE_METRICS.map((m) => ({ value: m.value, label: m.label }))}
            onChange={(value) => {
              if (value === "relvol" || value === "change" || value === "turnover") setMetric(value);
            }}
            aria-label="Race metric"
            data-testid="race-metric-select"
          />
          <SegmentedControl
            size="xs"
            value={topN()}
            data={RACE_TOP_N_OPTIONS.map((o) => ({ ...o }))}
            onChange={(value) => setTopN(value)}
            aria-label="Displayed race size"
            data-testid="race-topn-select"
          />
          <Chip
            size="xs"
            checked={manualPause()}
            onChange={() => setManualPause((v) => !v)}
            label={manualPause() ? "Resume" : "Pause"}
            data-testid="race-pause-toggle"
          />
          <Box className="flex-1 min-w-0" />
          <Show when={paused()}>
            <Text size="xs" c={CHART_MUTED} className="whitespace-nowrap" data-testid="race-held">
              Held{appliedDataTime() ? ` · as of ${appliedDataTime()}` : ""}
            </Text>
          </Show>
          <Text size="xs" c={CHART_MUTED} className="whitespace-nowrap font-mono tabular-nums max-sm:hidden" data-testid="race-count">
            {applied() ? `top ${applied()!.displayed.length} · pool ${applied()!.pool.length}` : ""}
          </Text>
        </Box>

        <Show
          when={!empty()}
          fallback={<VisEmpty message="No live race data in this view." testId="race-empty" />}
        >
          <RaceCanvas
            option={option()}
            onSymbolClick={props.onSymbolClick}
            onWidthChange={(width) => setNarrow(width < 520)}
          />
        </Show>

        {/* Accessible counterpart of the canvas bars: settled-frame ranking. */}
        <ol className="sr-only" data-testid="race-sr-list" aria-label="Bar race ranking">
          <For each={applied()?.displayed ?? []}>
            {(entry) => (
              <li data-testid={`race-bar-${entry.symbol}`} data-symbol={entry.symbol} data-rank={entry.rank ?? undefined}>
                {entry.rank}. {displaySymbol(entry.symbol)} {formatRaceValue(entry.value, appliedMetric(), entry.currency)}
                {entry.delta === null || entry.delta === 0
                  ? ""
                  : entry.delta > 0
                    ? ` ▲${entry.delta}`
                    : ` ▼${-entry.delta}`}
              </li>
            )}
          </For>
        </ol>

        <Box
          className="min-h-8 flex-shrink-0 border-t px-2 py-1 flex items-center gap-2 flex-wrap"
          style={{ "border-color": CHART_GRID, "background-color": VIZ_BG }}
          data-testid="race-legend"
        >
          <Text size="xs" c={CHART_LABEL} className="min-w-0">
            {legendText()}
          </Text>
          <Show when={scaleNote()}>
            <Text size="xs" c={CHART_MUTED} data-testid="race-scale-note">
              {scaleNote()}
            </Text>
          </Show>
          <Text size="xs" c={CHART_MUTED} className="ml-auto whitespace-nowrap" data-testid="race-asof">
            {appliedDataTime() ? `as of ${appliedDataTime()}` : ""}
          </Text>
        </Box>
      </Box>
    </VisFrame>
  );
}
