/**
 * Market → Vis "Money flow" (chart-only surface): 4-mode toggle over the
 * sector legs Net / Inflow / Outflow / Gross. Non-net modes are magnitudes.
 */
import {
  For,
  Show,
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  onMount,
  untrack,
} from "solid-js";
import { Box, SegmentedControl, Text, ToolbarRow, typeSize } from "@/ui";
import { escapeHtml } from "@/utils/html";
import { EChartsHost } from "@/components/charts/EChartsHost";
import {
  VIZ_BG,
  VIZ_DOWN,
  VIZ_GRID,
  VIZ_MUTED,
  VIZ_PANEL,
  VIZ_TEXT,
  VIZ_UP,
} from "@/ui/palette";
import { CURRENCIES, type CurrencyCode } from "@/config/currency";
import type { SectorFlowAggregateRow } from "./marketTreemap";
import type { VisRenderProps } from "./MarketMapView";
import { VIS_EMPTY_CLASS } from "./vis/VisFrame";
import type { MarketRow } from "@/types/marketScreener";
import { prefersReducedMotion } from "@/pages/options-replay/replayMotion";
import { formatSignedPct, isFiniteNumber as finite, medianFinite, robustScaleMax } from "./vis/visScale";
import {
  FLOW_REORDER_MS,
  FLOW_TWEEN_MS,
  FLOW_UPDATE_WINDOW_MS,
  createFlowUpdateGate,
} from "./moneyFlowMotion";

export const UNCLASSIFIED_SECTOR = "Unclassified";

export interface SectorFlowGroup {
  sector: string;
  /** Aggregate member count when the backend ships one; never recomputed. */
  members: number | null;
  turnover: number;
  signedTurnover: number;
  /** Advancers' traded value (change > 0); magnitude, ≥ 0. Excludes zero-change. */
  positiveTurnover: number;
  /** Decliners' traded value (change < 0); magnitude, ≥ 0. Excludes zero-change. */
  negativeTurnover: number;
  change: number | null;
  advances: number;
  declines: number;
  missingTurnover: number;
}

export type MoneyFlowMode = "net" | "inflow" | "outflow" | "gross";

export const MONEY_FLOW_MODES: readonly { value: MoneyFlowMode; label: string }[] = [
  { value: "net", label: "Net" },
  { value: "inflow", label: "Inflow" },
  { value: "outflow", label: "Outflow" },
  { value: "gross", label: "Gross" },
];

export interface MoneyFlowModeMeta {
  title: string;
  definition: string;
  countLabel: string;
  seriesName: string;
  chartLabel: string;
  srLabel: string;
}

export const MONEY_FLOW_MODE_META: Record<MoneyFlowMode, MoneyFlowModeMeta> = {
  net: {
    title: "Money flow — signed turnover by sector",
    definition: "Signed turnover = Σ traded value × sign(day change) — proxy, not fund flows",
    countLabel: "Net",
    seriesName: "Signed turnover (proxy)",
    chartLabel: "Signed turnover by sector",
    srLabel: "Sector diverging flow",
  },
  inflow: {
    title: "Money flow — advancers' turnover (magnitude)",
    definition:
      "Inflow = advancers' traded value (Σ traded value where day change > 0) — magnitude, proxy, not fund flows",
    countLabel: "Inflow",
    seriesName: "Inflow — advancers' turnover (magnitude)",
    chartLabel: "Advancers' turnover by sector (magnitude)",
    srLabel: "Sector inflow — advancers' turnover (magnitude)",
  },
  outflow: {
    title: "Money flow — decliners' turnover (magnitude)",
    definition:
      "Outflow = decliners' traded value (Σ traded value where day change < 0) — magnitude, proxy, not fund flows",
    countLabel: "Outflow",
    seriesName: "Outflow — decliners' turnover (magnitude)",
    chartLabel: "Decliners' turnover by sector (magnitude)",
    srLabel: "Sector outflow — decliners' turnover (magnitude)",
  },
  gross: {
    title: "Money flow — gross turnover (magnitude)",
    definition:
      "Gross = advancers' + decliners' traded value (zero-change excluded) — magnitude, proxy, not fund flows",
    countLabel: "Gross",
    seriesName: "Gross turnover (magnitude)",
    chartLabel: "Gross turnover by sector (magnitude)",
    srLabel: "Sector gross turnover (magnitude)",
  },
};

function legsOf(group: SectorFlowGroup): { positive: number; negative: number } {
  const signed = finite(group.signedTurnover) ? group.signedTurnover : 0;
  const turnover = finite(group.turnover) ? group.turnover : 0;
  // Cache-window fallback: pre-leg groups derive legs as (turnover ± signed)/2,
  // which assumes turnover = positive + negative (no zero-change traded value).
  const positive = finite(group.positiveTurnover)
    ? Math.max(0, group.positiveTurnover)
    : Math.max(0, (turnover + signed) / 2);
  const negative = finite(group.negativeTurnover)
    ? Math.max(0, group.negativeTurnover)
    : Math.max(0, (turnover - signed) / 2);
  return { positive, negative };
}

export function flowModeValue(group: SectorFlowGroup, mode: MoneyFlowMode): number {
  if (mode === "net") return finite(group.signedTurnover) ? group.signedTurnover : 0;
  const { positive, negative } = legsOf(group);
  if (mode === "inflow") return positive;
  if (mode === "outflow") return negative;
  return positive + negative;
}

export function flowModeTotal(groups: readonly SectorFlowGroup[], mode: MoneyFlowMode): number {
  return groups.reduce((sum, group) => sum + flowModeValue(group, mode), 0);
}

const numOr = (value: number | null | undefined, fallback: number | null): number | null =>
  finite(value) ? value : fallback;

/**
 * Presentation mapping of the backend's universe-level `sector_flow`
 * aggregates. This is the unfiltered path: no row is re-aggregated here;
 * absent aggregates yield no groups, which the view renders as its empty
 * state. When left-rail filters are active the view instead re-aggregates
 * the filtered rows via `sectorFlowFromRows` below.
 */
export function sectorFlowFromAggregates(
  rows: readonly SectorFlowAggregateRow[] | null | undefined,
): SectorFlowGroup[] {
  const result: SectorFlowGroup[] = [];
  for (const row of rows ?? []) {
    if (!row || typeof row !== "object") continue;
    const rawSector = typeof row.sector === "string" ? row.sector.trim() : "";
    const turnover = numOr(row.turnover, 0) ?? 0;
    const signedTurnover = numOr(row.signed_turnover, 0) ?? 0;
    // Cache-window fallback: pre-leg aggregates derive legs as (T ± S)/2, which
    // assumes turnover = positive + negative (no zero-change traded value);
    // refreshed payloads ship exact positive_turnover / negative_turnover.
    const positiveTurnover =
      numOr(row.positive_turnover, null) ?? Math.max(0, (turnover + signedTurnover) / 2);
    const negativeTurnover =
      numOr(row.negative_turnover, null) ?? Math.max(0, (turnover - signedTurnover) / 2);
    result.push({
      sector: rawSector || UNCLASSIFIED_SECTOR,
      members: numOr(row.members ?? row.stock_count, null),
      turnover,
      signedTurnover,
      positiveTurnover: Math.max(0, positiveTurnover),
      negativeTurnover: Math.max(0, negativeTurnover),
      change: numOr(row.median_change, null),
      advances: numOr(row.advances, 0) ?? 0,
      declines: numOr(row.declines, 0) ?? 0,
      missingTurnover: numOr(row.missing ?? row.missing_turnover, 0) ?? 0,
    });
  }
  return result.sort((a, b) => b.turnover - a.turnover || a.sector.localeCompare(b.sector));
}

/**
 * Filtered-path mirror of backend `_sector_flow`
 * (`api/market_screen/snapshot.py`): rows with a non-finite `change` are
 * skipped entirely; the rest group by trimmed sector or "Unclassified".
 * Per row, traded value is finite `valueTraded`, else finite
 * `volume * close`, else counted missing; a missing traded value adds
 * nothing to turnover or either leg. Signed turnover follows the change sign
 * (+1 / −1 / 0); positive/negative legs accumulate traded value for
 * change > 0 / < 0 only (zero-change is in turnover but neither leg),
 * advances/declines count that same sign (0 is neither),
 * and `members` is the post-skip group size. Median change reuses
 * `medianFinite`, whose semantics match backend `_median_field` /
 * `_median_of`: finite values only, sorted ascending, empty → null,
 * even counts average the two middles. Sorted turnover desc, sector asc.
 */
export function sectorFlowFromRows(
  rows: readonly MarketRow[] | null | undefined,
): SectorFlowGroup[] {
  const bySector = new Map<string, MarketRow[]>();
  for (const row of rows ?? []) {
    if (!row || typeof row !== "object") continue;
    if (!finite(row.change)) continue;
    const sector = (typeof row.sector === "string" ? row.sector.trim() : "") || UNCLASSIFIED_SECTOR;
    const members = bySector.get(sector);
    if (members) members.push(row);
    else bySector.set(sector, [row]);
  }
  const result: SectorFlowGroup[] = [];
  for (const [sector, members] of bySector) {
    let turnover = 0;
    let signedTurnover = 0;
    let positiveTurnover = 0;
    let negativeTurnover = 0;
    let missingTurnover = 0;
    let advances = 0;
    let declines = 0;
    for (const row of members) {
      const change = finite(row.change) ? row.change : 0;
      let traded: number | null = finite(row.valueTraded) ? row.valueTraded : null;
      if (traded === null && finite(row.volume) && finite(row.close)) {
        traded = row.volume * row.close;
      }
      if (traded !== null && finite(traded)) {
        turnover += traded;
        signedTurnover += traded * (change > 0 ? 1 : change < 0 ? -1 : 0);
        if (change > 0) positiveTurnover += traded;
        else if (change < 0) negativeTurnover += traded;
      } else {
        missingTurnover += 1;
      }
      if (change > 0) advances += 1;
      else if (change < 0) declines += 1;
    }
    result.push({
      sector,
      members: members.length,
      turnover,
      signedTurnover,
      positiveTurnover,
      negativeTurnover,
      change: medianFinite(members.map((m) => m.change)),
      advances,
      declines,
      missingTurnover,
    });
  }
  return result.sort((a, b) => b.turnover - a.turnover || a.sector.localeCompare(b.sector));
}

/** Content signature of the row fields sectorFlowFromRows reads. */
function flowRowsSignature(rows: readonly MarketRow[] | null | undefined): string {
  return (rows ?? [])
    .map((row) =>
      row
        ? `${row.sector ?? ""}\u0001${row.change}\u0001${row.valueTraded}\u0001${row.volume}\u0001${row.close}`
        : "\u0000",
    )
    .join("\u0002");
}

/** Content signature of the aggregate fields sectorFlowFromAggregates reads. */
function flowAggregatesSignature(
  rows: readonly SectorFlowAggregateRow[] | null | undefined,
): string {
  return (rows ?? [])
    .map((row) =>
      row
        ? `${row.sector ?? ""}\u0001${row.turnover}\u0001${row.signed_turnover}\u0001${row.positive_turnover}\u0001${row.negative_turnover}\u0001${row.median_change}\u0001${row.advances}\u0001${row.declines}\u0001${row.missing ?? row.missing_turnover}\u0001${row.members ?? row.stock_count}`
        : "\u0000",
    )
    .join("\u0002");
}

export function flowExtent(groups: readonly SectorFlowGroup[]): number {
  let max = 0.5;
  for (const group of groups) {
    if (group.change !== null) max = Math.max(max, Math.abs(group.change));
  }
  return max;
}

export function formatAmount(value: number, currency: CurrencyCode = "INR", signed = false): string {
  const spec = CURRENCIES[currency];
  const rounded = Math.abs(value) < 0.5 ? 0 : value;
  const number = new Intl.NumberFormat(spec.grouping, {
    notation: "compact",
    maximumFractionDigits: 1,
  }).format(Math.abs(rounded));
  const sign = signed ? (rounded > 0 ? "+" : rounded < 0 ? "-" : "") : rounded < 0 ? "-" : "";
  return `${sign}${spec.symbol}${number}`;
}

export function flowSentence(
  group: SectorFlowGroup,
  currency: CurrencyCode,
  mode: MoneyFlowMode = "net",
): string {
  const word = group.signedTurnover >= 0 ? "inflow" : "outflow";
  const lead =
    mode === "net"
      ? `signed turnover (proxy) ${formatAmount(group.signedTurnover, currency, true)} (${word})`
      : mode === "inflow"
        ? `inflow (advancers' turnover, magnitude, proxy) ${formatAmount(flowModeValue(group, mode), currency)}`
        : mode === "outflow"
          ? `outflow (decliners' turnover, magnitude, proxy) ${formatAmount(flowModeValue(group, mode), currency)}`
          : `gross (advancers' + decliners' turnover, magnitude, proxy) ${formatAmount(flowModeValue(group, mode), currency)}`;
  return (
    `${group.sector} · turnover ${formatAmount(group.turnover, currency)} · ` +
    `${lead} · ` +
    `median change ${formatSignedPct(group.change)}` +
    (group.members !== null ? ` · ${group.members} members` : "") +
    ` · ${group.advances} advances / ${group.declines} declines` +
    (group.missingTurnover > 0 ? ` · ${group.missingTurnover} missing turnover` : "")
  );
}

type FlowTooltipGroup = Pick<
  SectorFlowGroup,
  | "sector"
  | "turnover"
  | "signedTurnover"
  | "positiveTurnover"
  | "negativeTurnover"
  | "change"
  | "advances"
  | "declines"
  | "missingTurnover"
>;

export function flowTooltip(
  group: FlowTooltipGroup,
  currency: CurrencyCode,
  mode: MoneyFlowMode = "net",
): string {
  const tail =
    `turnover ${formatAmount(group.turnover, currency)}; ` +
    `median change ${formatSignedPct(group.change)}; ${group.advances} advances / ${group.declines} declines; ` +
    `${group.missingTurnover} missing turnover`;
  const name = escapeHtml(group.sector);
  if (mode === "net") {
    return `${name}: signed turnover ${formatAmount(group.signedTurnover, currency, true)} (proxy); ${tail}`;
  }
  const signedContext = `signed turnover ${formatAmount(group.signedTurnover, currency, true)} (proxy); `;
  const value = formatAmount(flowModeValue(group as SectorFlowGroup, mode), currency);
  if (mode === "inflow") return `${name}: inflow ${value} (advancers' turnover, magnitude, proxy); ${signedContext}${tail}`;
  if (mode === "outflow") return `${name}: outflow ${value} (decliners' turnover, magnitude, proxy); ${signedContext}${tail}`;
  return `${name}: gross ${value} (advancers' + decliners' turnover, magnitude, proxy); ${signedContext}${tail}`;
}

/** Symmetric axis headroom so outside-end labels clear the longest bar (zero stays centred). */
const FLOW_AXIS_PAD = 1.25;

/**
 * Shared bar/axis scale for one mode. The ceiling is the largest magnitude,
 * robustly capped so one sector's turnover cannot flatten every other bar:
 * no dominating sector leaves the plain max (today's exact axis), a dominated
 * one clamps to p90. Printed labels and tooltips keep the true amount.
 */
export function flowScale(
  groups: readonly SectorFlowGroup[],
  mode: MoneyFlowMode,
): { maxAbs: number; rawMaxAbs: number; capped: boolean } {
  const magnitudes = groups.map((group) =>
    mode === "net" ? Math.abs(group.signedTurnover) : flowModeValue(group, mode),
  );
  const rawMaxAbs = Math.max(1, ...magnitudes);
  const maxAbs = Math.max(1, robustScaleMax(magnitudes) ?? 0);
  return { maxAbs, rawMaxAbs, capped: maxAbs < rawMaxAbs };
}

export interface MarketFlowOptionOpts {
  currency?: CurrencyCode;
  mode?: MoneyFlowMode;
  /** Tween between option updates; false for reduced-motion (values land directly). */
  animate?: boolean;
}

interface FlowDatum {
  /** Stable ECharts item identity: a sector keeps its bar across re-sorts. */
  id: string;
  name: string;
  /** Drawn length (clamped to the shared ceiling). */
  value: number;
  /** Exact amount for labels; never clamped. */
  trueValue: number;
  sector: string;
  turnover: number;
  signedTurnover: number;
  positiveTurnover: number;
  negativeTurnover: number;
  change: number | null;
  advances: number;
  declines: number;
  missingTurnover: number;
  members: number | null;
  itemStyle: { color: string; borderRadius: number[] };
  label: { position: string; distance: number };
}

/**
 * Pure ECharts option builder (BarRace `buildBarRaceOption` precedent). Net:
 * horizontal diverging bars, negative left, symmetric extent so zero stays
 * centred, colours by sign. Inflow/Outflow/Gross: single-sided magnitude
 * bars from 0 (axis min 0, empty markLine so a merged Net zero line cannot
 * survive the mode switch), one colour per mode, unsigned end labels.
 * Update animation is ECharts-native: merge updates diff by datum id, so a
 * value change tweens bar length, a re-sort tweens ranks and an axis extent
 * change tweens the scale. Labels stay exact (no valueAnimation) and the
 * whole tween fits inside one poll period. Durations drop to 0 under
 * reduced motion, which just sets the values.
 */
export function buildMarketFlowOption(
  sortedGroups: readonly SectorFlowGroup[],
  opts: MarketFlowOptionOpts = {},
): Record<string, unknown> {
  const currency: CurrencyCode = opts.currency ?? "INR";
  const mode: MoneyFlowMode = opts.mode ?? "net";
  const animated = opts.animate ?? true;
  const isNet = mode === "net";
  const { maxAbs } = flowScale(sortedGroups, mode);
  const extent = maxAbs * FLOW_AXIS_PAD;
  const data: FlowDatum[] = sortedGroups.map((g) => {
    const inflow = g.signedTurnover >= 0;
    const { positive, negative } = legsOf(g);
    const trueValue = flowModeValue(g, mode);
    const color = isNet
      ? inflow
        ? VIZ_UP
        : VIZ_DOWN
      : mode === "inflow"
        ? VIZ_UP
        : mode === "outflow"
          ? VIZ_DOWN
          : VIZ_MUTED;
    return {
      id: g.sector,
      name: g.sector,
      // Drawn length only: clamped to the shared ceiling, while the label and
      // tooltip keep the exact amount (trueValue / the group fields).
      value: Math.max(-maxAbs, Math.min(maxAbs, trueValue)),
      trueValue,
      sector: g.sector,
      turnover: g.turnover,
      signedTurnover: g.signedTurnover,
      positiveTurnover: positive,
      negativeTurnover: negative,
      change: g.change,
      advances: g.advances,
      declines: g.declines,
      missingTurnover: g.missingTurnover,
      members: g.members,
      itemStyle: {
        color,
        borderRadius: isNet && !inflow ? [4, 0, 0, 4] : [0, 4, 4, 0],
      },
      label: { position: isNet && !inflow ? "left" : "right", distance: 6 },
    };
  });
  const labelFormatter = (params: { value?: unknown; data?: FlowDatum }): string => {
    const raw = params?.data?.trueValue ?? params?.data?.value;
    const value = finite(raw)
      ? raw
      : finite(params?.value as number | null)
        ? (params.value as number)
        : 0;
    return formatAmount(value as number, currency, isNet);
  };
  return {
    backgroundColor: "transparent",
    textStyle: {
      color: VIZ_TEXT,
      fontFamily: "ui-monospace, monospace",
      fontSize: typeSize("micro"),
    },
    animation: animated,
    animationDuration: animated ? FLOW_TWEEN_MS : 0,
    animationDurationUpdate: animated ? FLOW_TWEEN_MS : 0,
    animationEasing: "cubicOut",
    animationEasingUpdate: "cubicOut",
    grid: { left: 8, right: 88, top: 16, bottom: 24, containLabel: true },
    tooltip: {
      trigger: "item",
      confine: true,
      backgroundColor: VIZ_PANEL,
      borderColor: VIZ_GRID,
      textStyle: { color: VIZ_TEXT, fontSize: typeSize("micro") },
      formatter: (params: { data?: FlowDatum }) => {
        const d = params?.data;
        if (!d) return "";
        return flowTooltip(d, currency, mode);
      },
    },
    xAxis: {
      type: "value",
      min: isNet ? -extent : 0,
      max: extent,
      splitNumber: 4,
      axisLabel: {
        color: VIZ_MUTED,
        fontSize: typeSize("micro"),
        formatter: (value: number) => formatAmount(value, currency, isNet),
      },
      axisLine: { show: true, lineStyle: { color: VIZ_MUTED } },
      splitLine: { lineStyle: { color: VIZ_GRID, type: "dashed" } },
      animationDurationUpdate: animated ? FLOW_TWEEN_MS : 0,
      animationEasingUpdate: "cubicOut",
    },
    yAxis: {
      type: "category",
      data: sortedGroups.map((g) => g.sector),
      inverse: true,
      axisLabel: {
        color: VIZ_TEXT,
        fontSize: typeSize("micro"),
        overflow: "truncate",
        width: 200,
      },
      axisTick: { show: false },
      axisLine: { show: false },
      // Rank changes are a reorder, never a hard cut: the category axis
      // tweens while each bar (matched by datum id) moves to its new slot.
      animationDurationUpdate: animated ? FLOW_REORDER_MS : 0,
      animationEasingUpdate: "cubicOut",
    },
    series: [
      {
        id: "money-flow-bars",
        name: MONEY_FLOW_MODE_META[mode].seriesName,
        type: "bar",
        data,
        barWidth: 14,
        animationDurationUpdate: animated ? FLOW_TWEEN_MS : 0,
        animationEasingUpdate: "cubicOut",
        label: {
          show: true,
          position: "right",
          distance: 6,
          color: VIZ_TEXT,
          fontSize: typeSize("micro"),
          fontFamily: "ui-monospace, monospace",
          valueAnimation: false,
          formatter: labelFormatter,
        },
        // Host merges by series id (notMerge=false), so omitting markLine in
        // magnitude modes would retain Net's stale zero line; empty data clears it.
        markLine: {
          silent: true,
          symbol: "none",
          label: { show: false },
          lineStyle: { color: VIZ_MUTED, width: 2 },
          data: isNet ? [{ xAxis: 0 }] : [],
        },
        emphasis: { focus: "self" },
      },
    ],
  };
}

const CSS = `
.mf-flow { display: flex; flex-direction: column; min-width: 0; min-height: 0; flex: 1; }
.mf-chart { width: 100%; min-width: 0; min-height: 0; flex: 1; }
`;

export function MarketFlowView(
  props: VisRenderProps & {
    initialMode?: MoneyFlowMode;
    /** Force reduced motion (story/testing); otherwise follows the OS setting. */
    reducedMotion?: boolean;
  },
) {
  const currency = (): CurrencyCode => props.currency ?? "INR";
  // Session-only mode (BarRace / Sector52W precedent): no store, no URL.
  const [mode, setMode] = createSignal<MoneyFlowMode>(props.initialMode ?? "net");
  // Live OS preference: a mid-session change must stop tweens on the next
  // update, so listen to the media query instead of sampling it once.
  const [systemReducedMotion, setSystemReducedMotion] = createSignal(prefersReducedMotion());
  onMount(() => {
    if (props.reducedMotion !== undefined) return;
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    const onChange = () => setSystemReducedMotion(media.matches);
    media.addEventListener?.("change", onChange);
    onCleanup(() => media.removeEventListener?.("change", onChange));
  });
  const reducedMotion = (): boolean => props.reducedMotion ?? systemReducedMotion();
  const meta = createMemo(() => MONEY_FLOW_MODE_META[mode()]);
  // Unfiltered: universe-level aggregates. Filtered (left rail active):
  // re-aggregate the filtered rows, mirroring the backend `_sector_flow`.
  // Poll ticks hand back fresh arrays with identical content; keep the
  // previous group array (and therefore every option built from it) when the
  // signature is unchanged.
  let groupsCache: { key: string; value: SectorFlowGroup[] } | undefined;
  const groups = createMemo(() => {
    const filtered = props.hasActiveFilters === true;
    const key = filtered
      ? `rows\u0003${flowRowsSignature(props.rows)}`
      : `agg\u0003${flowAggregatesSignature(props.aggregates?.sector_flow)}`;
    if (groupsCache && groupsCache.key === key) return groupsCache.value;
    const value = filtered
      ? sectorFlowFromRows(props.rows ?? [])
      : sectorFlowFromAggregates(props.aggregates?.sector_flow);
    groupsCache = { key, value };
    return value;
  });

  const totalSigned = createMemo(() => groups().reduce((s, g) => s + g.signedTurnover, 0));
  const totalMode = createMemo(() => flowModeTotal(groups(), mode()));
  const inflowCount = createMemo(() => groups().filter((g) => g.signedTurnover > 0).length);
  const outflowCount = createMemo(() => groups().filter((g) => g.signedTurnover < 0).length);

  const sortedBars = createMemo(() => {
    const current = mode();
    return [...groups()].sort(
      (a, b) => flowModeValue(b, current) - flowModeValue(a, current) || a.sector.localeCompare(b.sector),
    );
  });

  const tooltip = (g: SectorFlowGroup) => flowTooltip(g, currency(), mode());

  const scale = createMemo(() => flowScale(sortedBars(), mode()));

  const targetOption = createMemo(() =>
    buildMarketFlowOption(sortedBars(), {
      currency: currency(),
      mode: mode(),
      animate: !reducedMotion(),
    }),
  );

  // ECharts owns the tween (merge updates by series/datum id); the gate only
  // decides which target reaches it: at most one per window, always the
  // newest, so a burst can never animate a superseded intermediate frame.
  // Reduced motion and mode switches apply immediately.
  const [chartOption, setChartOption] = createSignal(targetOption());
  const updateGate = createFlowUpdateGate(setChartOption, {
    windowMs: FLOW_UPDATE_WINDOW_MS,
    reduced: reducedMotion,
  });
  updateGate.markApplied();
  let appliedMode = untrack(mode);
  let hadGroups = untrack(() => groups().length > 0);
  createEffect(
    on(
      targetOption,
      (next) => {
        const currentMode = untrack(mode);
        const modeChanged = currentMode !== appliedMode;
        appliedMode = currentMode;
        // The chart host mounts/unmounts with the empty state: apply that
        // boundary immediately so a fresh host never paints a stale option.
        const hasGroups = untrack(() => groups().length > 0);
        const visibilityChanged = hasGroups !== hadGroups;
        hadGroups = hasGroups;
        updateGate.push(next, { immediate: modeChanged || visibilityChanged });
      },
      { defer: true },
    ),
  );
  onCleanup(() => updateGate.dispose());

  // Mirrors the heatmap canvas pattern (role img + descriptive label): the
  // settled top inflow/outflow and sign counts name the chart for AT users.
  const canvasAriaLabel = createMemo(() => {
    if (mode() !== "net") {
      const top = sortedBars()[0];
      const topText = top
        ? `${top.sector} ${formatAmount(flowModeValue(top, mode()), currency())}`
        : "none";
      return `${meta().chartLabel}: top ${topText}; ${groups().length} sectors`;
    }
    const topIn = sortedBars().find((g) => g.signedTurnover > 0);
    const topOut = [...sortedBars()].reverse().find((g) => g.signedTurnover < 0);
    const topInText = topIn
      ? `${topIn.sector} ${formatAmount(topIn.signedTurnover, currency(), true)}`
      : "none";
    const topOutText = topOut
      ? `${topOut.sector} ${formatAmount(topOut.signedTurnover, currency(), true)}`
      : "none";
    return (
      `Signed turnover by sector: ${inflowCount()} inflow sectors, ${outflowCount()} outflow sectors; ` +
      `top inflow ${topInText}; top outflow ${topOutText}`
    );
  });

  return (
    <Box
      className="market-flow-view flex-1 min-w-0 min-h-0 flex flex-col overflow-hidden"
      style={{ "background-color": VIZ_BG, color: VIZ_TEXT }}
      data-testid="market-flow-view"
    >
      <style data-testid="market-flow-css">{CSS}</style>

      <ToolbarRow gap={8} wrap={false} clip className="h-10 flex-shrink-0 border-b px-2" style={{ "border-color": VIZ_GRID }} data-testid="market-flow-toolbar">
        <Text span size="xs" fw={600} c={VIZ_TEXT} className="whitespace-nowrap shrink-0" data-testid="market-flow-title">
          {meta().title}
        </Text>
        <SegmentedControl
          size="xs"
          value={mode()}
          data={MONEY_FLOW_MODES.map((option) => ({ value: option.value, label: option.label }))}
          onChange={(value) => {
            if (value === "net" || value === "inflow" || value === "outflow" || value === "gross") {
              setMode(value);
            }
          }}
          aria-label="Money flow mode"
          data-testid="money-flow-mode"
        />
        <Show when={props.hasActiveFilters && groups().length > 0}>
          <Text
            span
            size="xs"
            c={VIZ_MUTED}
            className="whitespace-nowrap shrink-0"
            data-testid="market-flow-filtered-note"
          >
            Filtered subset · {props.rows?.length ?? 0} stocks
          </Text>
        </Show>
        <Text
          span
          size="xs"
          c={VIZ_MUTED}
          truncate
          className="flex-1 min-w-0"
          data-testid="market-flow-definition"
          title={meta().definition}
        >
          {meta().definition}
        </Text>
        <Text span size="xs" c={VIZ_MUTED} className="whitespace-nowrap shrink-0 font-mono tabular-nums" data-testid="market-flow-count">
          {meta().countLabel}{" "}
          {mode() === "net"
            ? formatAmount(totalSigned(), currency(), true)
            : formatAmount(totalMode(), currency())}{" "}
          · {inflowCount()} in / {outflowCount()} out · {groups().length} sectors
        </Text>
        <Show when={scale().capped}>
          <Text
            span
            size="xs"
            c={VIZ_MUTED}
            className="whitespace-nowrap shrink-0"
            data-testid="market-flow-scale-note"
          >
            scale capped at {formatAmount(scale().maxAbs, currency(), mode() === "net")}
          </Text>
        </Show>
      </ToolbarRow>

      <Show
        when={groups().length > 0}
        fallback={
          <Box className={VIS_EMPTY_CLASS} data-testid="market-flow-empty">
            <Text span size="sm" c={VIZ_MUTED}>
              No sector data in the current filter.
            </Text>
          </Box>
        }
      >
        <Box className="mf-flow flex-1 min-w-0 min-h-0 p-3" data-testid="market-flow-layout">
          <EChartsHost
            option={chartOption}
            notMerge={false}
            data-testid="market-flow-bars"
            label={canvasAriaLabel()}
            class="mf-chart"
          />

          {/* Accessible counterpart of the canvas bars (BarRace sr-list precedent). */}
          <ol className="sr-only" data-testid="market-flow-sr-list" aria-label={meta().srLabel}>
            <For each={sortedBars()}>
              {(group, index) => (
                <li
                  data-testid={`market-flow-bar-${index()}`}
                  data-sector={group.sector}
                  aria-label={tooltip(group)}
                  title={tooltip(group)}
                >
                  <span data-testid={`market-flow-bar-name-${index()}`}>{group.sector}</span>{" "}
                  <span data-testid={`market-flow-bar-meta-${index()}`}>
                    {formatAmount(flowModeValue(group, mode()), currency(), mode() === "net")} · {formatSignedPct(group.change)}
                    {group.members !== null ? ` · ${group.members}` : ""}
                  </span>
                </li>
              )}
            </For>
          </ol>
        </Box>
      </Show>
    </Box>
  );
}
