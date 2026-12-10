import { createMemo, For, Show } from "solid-js";
import { Box, Button, Flex, NumberInput, Text } from "@/ui";
import { typeSize } from "@/ui/typography";
import * as palette from "@/ui/palette";
import {
  alpha,
  MONO,
  OPTIONS_ACCENT,
  OPTIONS_BORDER,
  OPTIONS_CALL,
  OPTIONS_LOSS,
  OPTIONS_MUTED,
  OPTIONS_PROFIT,
  OPTIONS_PUT,
  OPTIONS_SELECT,
  OPTIONS_SURFACE,
  OPTIONS_TEXT,
  OPTIONS_WARN,
} from "@/ui/palette";
import type { OptionLeg, OptionsWorkspaceStore, OptionsWhatIf } from "@/types/optionsWorkspace";
import { EChart } from "../../../common/EChart";
import { splitPayoffSeries } from "@/components/options-dock/charts/payoffSeries";
import { payoffYDomain } from "@/components/options-dock/PayoffChartCore";
import { buildPayoffModel, legsToExpiries, type LegGreeks, type PayoffModel } from "./payoffModel";
import { RiskStrip } from "./RiskStrip";
import { roundToStep, stepFor } from "../../PremiumTracker/strategies";

export interface PayoffPanelProps {
  store: OptionsWorkspaceStore;
  /** Feed spot; a what-if spot override in the store wins when present. */
  spot: number;
  /** Decimal annual vol (0.15 = 15 %); null when the feed quotes none. */
  iv?: number | null;
  /**
   * Backend ±1σ range in points (`chain.expectedMove.range`). Display only:
   * wins over the local model σ when present, never feeds the what-if inputs.
   */
  expectedMove?: number | null;
  asOf?: string;
  /** Explicit heatmap / table columns; otherwise the legs' distinct expiries. */
  expiries?: readonly string[];
  greeksByLeg?: (leg: OptionLeg) => LegGreeks | null | undefined;
  "data-testid"?: string;
  className?: string;
}

const LABEL_FONT = typeSize("micro");
const CHART_TYPES = ["payoff", "heatmap", "table"] as const;
type ChartType = (typeof CHART_TYPES)[number];

const clamp = (value: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, value));

// Heatmap fill alpha stops at 0.55: composited over OPTIONS_SURFACE the most
// saturated fill (profit, L≈0.099) still clears 4.5:1 with the light ink
// (≈5.7:1), so no intensity lands in the crossover band where neither ink
// reaches 4.5:1 — the old 0.86 peak dipped to ≈4.14:1 near max intensity.
const HEATMAP_FILL_ALPHA_BASE = 0.14;
const HEATMAP_FILL_ALPHA_MAX = 0.55;

function heatmapFillAlpha(intensity: number): number {
  const t = Number.isFinite(intensity) ? clamp(intensity, 0, 1) : 0;
  return HEATMAP_FILL_ALPHA_BASE + (HEATMAP_FILL_ALPHA_MAX - HEATMAP_FILL_ALPHA_BASE) * t;
}

function grouped(value: number): string {
  return String(Math.round(Math.abs(value))).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function rupees(value: number): string {
  return `₹${value < 0 ? "−" : ""}${grouped(value)}`;
}

/** Signed hero money; an unbounded bound keeps its ∞ glyph, never a dash. */
function heroMoney(value: number | null, unbounded: string): string {
  if (value == null || !Number.isFinite(value)) return unbounded;
  if (value > 0) return `+₹${grouped(value)}`;
  if (value < 0) return `−₹${grouped(value)}`;
  return "₹0";
}

function compact(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  const sign = value > 0 ? "+" : value < 0 ? "−" : "";
  if (abs >= 10_000_000) return `${sign}${(abs / 10_000_000).toFixed(1)}Cr`;
  if (abs >= 100_000) return `${sign}${(abs / 100_000).toFixed(1)}L`;
  if (abs >= 1_000) return `${sign}${(abs / 1_000).toFixed(1)}k`;
  return `${sign}${Math.round(abs)}`;
}

function expiryLabel(expiry: string, asOf?: string): string {
  const parts = /^(\d{4})-(\d{2})-(\d{2})$/.exec(expiry);
  if (!parts) return expiry || "—";
  const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
  const label = `${Number(parts[3])} ${months[Number(parts[2]) - 1] ?? parts[2]}`;
  // Frame as-of values are full IST timestamps; key the DTE off the date part
  // so the column keeps its "· Nd" suffix instead of falling back to the label.
  const day = asOf?.slice(0, 10) ?? "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return label;
  const dte = Math.round(
    (Date.parse(`${expiry}T00:00:00Z`) - Date.parse(`${day}T00:00:00Z`)) / 86_400_000,
  );
  return `${label} · ${Math.max(0, dte)}d`;
}

interface SurfaceArgs {
  model: PayoffModel;
  spot: number;
  legs: readonly OptionLeg[];
  selectedLegId?: string;
  asOf?: string;
}

/** Pure ECharts option: the curve and its annotations, all in OPTIONS tokens. */
function buildPayoffOption(args: SurfaceArgs): Record<string, unknown> {
  const { model, spot, legs } = args;
  const points = model.curve.points;
  const series = splitPayoffSeries(points, model.curve.breakevens);
  const xs = series.xs.map((value) => String(value));
  const nearestX = (target: number): string => {
    if (points.length === 0) return "";
    let best = points[0];
    for (let i = 1; i < points.length; i++) {
      if (Math.abs(points[i].spot - target) < Math.abs(best.spot - target)) best = points[i];
    }
    return String(Math.round(best.spot));
  };
  const profit = series.profit;
  const loss = series.loss;

  // Mark-to-model values are aligned by index to `curve.points[].spot`, but the
  // category axis is the split series' rounded xs (breakeven crossings inserted,
  // duplicate rounded spots collapsed). Re-sample each model curve onto xs by
  // linear interpolation between the bracketing curve points so all three
  // curves share one axis and one hover index.
  const alignModelSeries = (
    values: readonly (number | null)[] | null,
  ): Array<number | null> | null => {
    if (!values || points.length === 0) return null;
    return series.xs.map((x) => {
      const first = points[0]!;
      const last = points[points.length - 1]!;
      if (x <= first.spot) return values[0] ?? null;
      if (x >= last.spot) return values[points.length - 1] ?? null;
      let lo = 0;
      let hi = points.length - 1;
      while (hi - lo > 1) {
        const mid = (lo + hi) >> 1;
        if (points[mid]!.spot <= x) lo = mid;
        else hi = mid;
      }
      const a = values[lo] ?? null;
      const b = values[hi] ?? null;
      if (a == null || b == null) return a ?? b;
      const span = points[hi]!.spot - points[lo]!.spot;
      if (!(span > 0)) return a;
      return a + (b - a) * ((x - points[lo]!.spot) / span);
    });
  };
  const todayData = alignModelSeries(model.modelCurves.today);
  const targetData = alignModelSeries(model.modelCurves.target);

  // Guide text is redundant with the leg chips and the KPI footer, and it
  // collided with the plot at 1600. Only the coloured lines stay.
  const annotationLabel = (formatter: string) => ({
    show: false,
    formatter,
    color: OPTIONS_TEXT,
    fontSize: LABEL_FONT,
    fontFamily: MONO,
    position: "end" as const,
  });
  const guides = [
    {
      xAxis: nearestX(spot),
      lineStyle: { color: OPTIONS_ACCENT, width: 1, type: "solid" },
      label: annotationLabel(`SPOT ${rupees(spot)}`),
    },
    ...legs.map((leg) => {
      const selected = leg.id === args.selectedLegId;
      return {
        xAxis: nearestX(leg.strike),
        lineStyle: {
          color: selected ? OPTIONS_SELECT : leg.right === "C" ? OPTIONS_CALL : OPTIONS_PUT,
          width: selected ? 2 : 1,
          type: selected ? ("solid" as const) : ("dotted" as const),
        },
        label: annotationLabel(
          `${selected ? "SEL " : ""}${leg.side === "buy" ? "BUY" : "SELL"} ${rupees(leg.strike)} ${leg.right}`,
        ),
      };
    }),
  ];
  const markLine = {
    silent: true,
    symbol: "none",
    label: { show: false },
    data: [
      { yAxis: 0, lineStyle: { color: OPTIONS_MUTED, width: 1, type: "dashed" } },
      ...guides,
    ],
  };
  const breakevenDots = model.curve.breakevens.map((be) => ({
    value: [nearestX(be), 0],
    name: `BE ${rupees(be)}`,
  }));

  // Shared padded domain (dock canvas contract): an unbounded basket ends at
  // the sampled maximum, so ECharts' auto domain put the endpoint on the
  // plot's top edge and the curve read as clipped.
  const yDomain = payoffYDomain(
    [...profit, ...loss, ...(todayData ?? []), ...(targetData ?? [])].filter(
      (value): value is number => typeof value === "number" && Number.isFinite(value),
    ),
  );

  return {
    animation: false,
    backgroundColor: "transparent",
    grid: { left: 52, right: 10, top: 20, bottom: 22, containLabel: true },
    tooltip: {
      trigger: "axis",
      backgroundColor: palette.TOOLTIP_BG,
      borderColor: palette.TOOLTIP_BORDER,
      textStyle: { color: palette.OPTION_PAYOFF_TOOLTIP_TEXT, fontSize: typeSize("micro") },
      formatter: (raw: unknown) => {
        const items = Array.isArray(raw) ? raw : [raw];
        const asItem = (item: unknown) =>
          (item ?? {}) as { axisValue?: unknown; dataIndex?: unknown; seriesName?: unknown; value?: unknown };
        const named = items
          .map(asItem)
          .find(
            (item) =>
              typeof item.dataIndex === "number" &&
              ["Today", "Target", "Profit", "Loss"].includes(String(item.seriesName ?? "")),
          );
        const indexed = named ?? items.map(asItem).find((item) => typeof item.dataIndex === "number");
        const first = asItem(items[0]);
        let idx: number | null =
          typeof indexed?.dataIndex === "number" ? (indexed.dataIndex as number) : null;
        if (idx == null || idx < 0 || idx >= xs.length) {
          const found = xs.indexOf(String(first.axisValue ?? ""));
          idx = found >= 0 ? found : null;
        }
        const at = (arr: ReadonlyArray<number | null> | null): number | null =>
          idx != null && arr ? (arr[idx] ?? null) : null;
        const expiryValue = at(profit) ?? at(loss);
        const itemValue = items
          .map(asItem)
          .find((item) => typeof item.value === "number")?.value;
        const spotLabel = idx != null && xs[idx] != null ? xs[idx] : String(first.axisValue ?? "");
        const lines = [`Spot ₹${spotLabel}`];
        if (todayData) lines.push(`Today ${at(todayData) != null ? rupees(at(todayData)!) : "—"}`);
        if (targetData) lines.push(`Target ${at(targetData) != null ? rupees(at(targetData)!) : "—"}`);
        const expiry = expiryValue ?? (typeof itemValue === "number" ? itemValue : null);
        lines.push(`Expiry ${expiry != null ? rupees(expiry) : "—"}`);
        return lines.join("<br/>");
      },
    },
    xAxis: {
      type: "category",
      data: xs,
      axisLine: { lineStyle: { color: OPTIONS_BORDER } },
      axisTick: { show: false },
      axisLabel: { color: OPTIONS_MUTED, fontSize: LABEL_FONT, interval: Math.max(0, Math.floor(xs.length / 6)) },
    },
    yAxis: {
      type: "value",
      min: yDomain.min,
      max: yDomain.max,
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { color: OPTIONS_MUTED, fontSize: LABEL_FONT },
      splitLine: { lineStyle: { type: "dotted", color: alpha(OPTIONS_BORDER, 0.5) } },
    },
    series: [
      {
        name: "Profit",
        type: "line",
        data: profit,
        showSymbol: false,
        connectNulls: false,
        lineStyle: { width: 2, color: OPTIONS_PROFIT },
        itemStyle: { color: OPTIONS_PROFIT },
        areaStyle: { color: alpha(OPTIONS_PROFIT, 0.12), origin: 0 },
        z: 3,
      },
      {
        name: "Loss",
        type: "line",
        data: loss,
        showSymbol: false,
        connectNulls: false,
        lineStyle: { width: 2, color: OPTIONS_LOSS },
        itemStyle: { color: OPTIONS_LOSS },
        areaStyle: { color: alpha(OPTIONS_LOSS, 0.12), origin: 0 },
        z: 3,
      },
      ...(todayData
        ? [
            {
              name: "Today",
              type: "line",
              data: todayData,
              showSymbol: false,
              connectNulls: false,
              lineStyle: { width: 2, color: OPTIONS_TEXT, type: "solid" },
              itemStyle: { color: OPTIONS_TEXT },
              z: 5,
            },
          ]
        : []),
      // 2.5px amber dashed separates Target from the solid white Today where
      // they diverge; Today stays dominant (solid, z 5, higher contrast).
      ...(targetData
        ? [
            {
              name: "Target",
              type: "line",
              data: targetData,
              showSymbol: false,
              connectNulls: false,
              lineStyle: { width: 2.5, color: OPTIONS_ACCENT, type: "dashed" },
              itemStyle: { color: OPTIONS_ACCENT },
              z: 4,
            },
          ]
        : []),
      {
        name: "Breakeven",
        type: "scatter",
        data: breakevenDots,
        symbolSize: 9,
        itemStyle: { color: OPTIONS_WARN },
        z: 5,
      },
      {
        name: "Guides",
        type: "line",
        data: [],
        silent: true,
        showSymbol: false,
        markLine,
        z: 4,
      },
    ],
  };
}

/** Pure ECharts option: numeric strike × expiry cells with labelled guides. */
function buildHeatmapOption(args: SurfaceArgs): Record<string, unknown> {
  const matrix = args.model.matrix;
  const strikes = [...matrix.strikes].sort((a, b) => b - a);
  const expiries = matrix.expiries;
  // Cell captions only print on a sparse grid: past ~6 columns a caption
  // ("+1.7L") no longer fits its cell (~117px/col at a 700px plot width) and
  // past 40 rows a cell is shorter than the caption line — `hideOverlap`
  // does not stop heatmap labels stacking at that density. Colour, tooltip
  // and the legend still carry every dense cell's value.
  const showCellLabels = expiries.length <= 6 && strikes.length <= 40;
  const strikeLabels = strikes.map((strike) => String(Math.round(strike)));
  const expiryLabels = expiries.map((expiry) => expiryLabel(expiry, args.asOf));
  const magnitudes = matrix.cells.flat().map((cell) => Math.abs(cell?.pnl ?? 0));
  const bounds = [matrix.kpis.maxProfit, matrix.kpis.maxLoss].filter(
    (value): value is number => typeof value === "number" && Number.isFinite(value),
  );
  const domain = Math.max(1, Math.max(0, ...magnitudes, ...bounds.map(Math.abs)));
  const cells = strikes.flatMap((strike, y) =>
    expiries.map((expiry, x) => {
      const cell = matrix.cells[matrix.strikes.indexOf(strike)]?.[x];
      const pnl =
        cell && cell.priced !== false && typeof cell.pnl === "number" && Number.isFinite(cell.pnl)
          ? cell.pnl
          : null;
      const intensity = pnl == null ? 0 : Math.min(1, Math.abs(pnl) / domain);
      const fill =
        pnl == null
          ? alpha(OPTIONS_MUTED, 0.14)
          : alpha(pnl >= 0 ? OPTIONS_PROFIT : OPTIONS_LOSS, heatmapFillAlpha(intensity));
      return {
        value: [x, y, pnl ?? 0],
        pnl,
        itemStyle: { color: fill, borderColor: OPTIONS_BORDER, borderWidth: 0.5 },
      };
    }),
  );
  const nearestStrike = (target: number): number => {
    let best = 0;
    for (let i = 1; i < strikeLabels.length; i++) {
      if (Math.abs(strikes[i] - target) < Math.abs(strikes[best] - target)) best = i;
    }
    return best;
  };
  const guideFor = (target: number, color: string, label: string, selected: boolean) => ({
    yAxis: strikeLabels[nearestStrike(target)],
    lineStyle: { color, width: selected ? 2 : 1, type: selected ? ("solid" as const) : ("dotted" as const) },
    label: {
      show: false,
      formatter: label,
      color: OPTIONS_TEXT,
      fontSize: LABEL_FONT,
      fontFamily: MONO,
      position: "insideEndTop" as const,
      backgroundColor: OPTIONS_SURFACE,
      padding: [1, 3],
    },
  });
  const guideData =
    strikes.length === 0
      ? []
      : [
          guideFor(args.spot, OPTIONS_ACCENT, "SPOT", false),
          ...args.legs.map((leg) =>
            guideFor(
              leg.strike,
              leg.id === args.selectedLegId
                ? OPTIONS_SELECT
                : leg.right === "C"
                  ? OPTIONS_CALL
                  : OPTIONS_PUT,
              `${leg.id === args.selectedLegId ? "SEL " : ""}${leg.right} ${rupees(leg.strike)}`,
              leg.id === args.selectedLegId,
            ),
          ),
        ];

  // ECharts' HeatmapView throws "Heatmap must use with visualMap" when the
  // component is absent, which silently blanked this matrix. The continuous
  // visualMap is the LOSS → FLAT → PROFIT encoding; its bounds come from the
  // real priced cells (never a fabricated ±1), and the labelled legend above
  // the canvas is the visible key. `show:false` keeps the compact custom key
  // instead of a second, cramped colour bar on the 390 surface.
  const priced = cells
    .map((cell) => cell.pnl)
    .filter((pnl): pnl is number => typeof pnl === "number" && Number.isFinite(pnl));
  const minPnl = priced.length ? Math.min(0, ...priced) : -1;
  const maxPnl = priced.length ? Math.max(0, ...priced) : 1;

  return {
    animation: false,
    backgroundColor: "transparent",
    grid: { left: 2, right: 10, top: 16, bottom: 2, containLabel: true },
    visualMap: {
      type: "continuous",
      min: Math.round(minPnl),
      max: Math.round(maxPnl) || 1,
      dimension: 2,
      seriesIndex: 0,
      calculable: false,
      show: false,
      inRange: {
        color: [
          alpha(OPTIONS_LOSS, HEATMAP_FILL_ALPHA_MAX),
          alpha(OPTIONS_MUTED, 0.25),
          alpha(OPTIONS_PROFIT, HEATMAP_FILL_ALPHA_MAX),
        ],
      },
    },
    tooltip: {
      trigger: "item",
      backgroundColor: palette.TOOLTIP_BG,
      borderColor: palette.TOOLTIP_BORDER,
      textStyle: { color: palette.OPTION_PAYOFF_TOOLTIP_TEXT, fontSize: typeSize("micro") },
      formatter: (raw: unknown) => {
        const params = (Array.isArray(raw) ? raw[0] : raw) as { data?: { pnl?: number | null } } | undefined;
        const pnl = params?.data?.pnl ?? null;
        return `P&amp;L ${pnl == null ? "—" : rupees(pnl)}`;
      },
    },
    xAxis: {
      type: "category",
      data: expiryLabels,
      axisLine: { lineStyle: { color: OPTIONS_BORDER } },
      axisTick: { show: false },
      axisLabel: { color: OPTIONS_MUTED, fontSize: LABEL_FONT, hideOverlap: true },
    },
    yAxis: {
      type: "category",
      data: strikeLabels,
      inverse: true,
      axisLine: { show: false },
      axisTick: { show: false },
      axisLabel: { color: OPTIONS_MUTED, fontSize: LABEL_FONT, hideOverlap: true, interval: "auto" },
    },
    series: [
      {
        name: "P&L",
        type: "heatmap",
        data: cells,
        label: {
          show: showCellLabels,
          // Static TEXT ink, not a callback: ECharts series-label colour is
          // string-only — a function is copied verbatim into the text fill,
          // which ZRender's painter rejects (non-string), so glyphs repaint
          // in the stale cell fill. The 0.55-capped ramp keeps every
          // composited cell in the light-ink zone (TEXT clears 4.5:1).
          color: OPTIONS_TEXT,
          fontSize: LABEL_FONT,
          fontFamily: MONO,
          formatter: (params: { data?: { pnl?: number | null } }) => compact(params?.data?.pnl ?? null),
        },
        // A 390px surface has ~20 strike rows in a short box; without this the
        // cell captions print on top of each other. Colour + tooltip still
        // carry the value for any label that is hidden.
        labelLayout: { hideOverlap: true },
        itemStyle: { borderColor: OPTIONS_BORDER, borderWidth: 0.5 },
      },
      {
        name: "Guides",
        type: "line",
        data: [],
        silent: true,
        showSymbol: false,
        markLine: { silent: true, symbol: "none", data: guideData },
      },
    ],
  };
}

function Toggle(props: { active: boolean; label: string; testId: string; onClick: () => void }) {
  return (
    <button
      type="button"
      aria-pressed={props.active}
      data-testid={props.testId}
      onClick={props.onClick}
      class="inline-flex h-[30px] items-center justify-center rounded-sm px-3 text-ui-micro font-mono uppercase"
      style={{
        // The active fill is the amber accent at 16 percent. Pair it with the
        // off-white text ink so the label stays legible on the tinted surface.
        color: props.active ? OPTIONS_TEXT : OPTIONS_MUTED,
        "background-color": props.active ? alpha(OPTIONS_ACCENT, 0.16) : "transparent",
        "border-bottom": `2px solid ${props.active ? OPTIONS_ACCENT : "transparent"}`,
      }}
    >
      {props.label}
    </button>
  );
}

/**
 * The single payoff surface. The store owns the chart mode and the what-if
 * inputs; this panel only projects them, so a toggle never rebuilds the basket
 * and a slider never writes a leg.
 */
export function PayoffPanel(props: PayoffPanelProps) {
  const testId = () => props["data-testid"] ?? "payoff-panel";
  const state = () => props.store.state();
  const whatIf = () => state().whatIf;
  const legs = () => state().strategy.legs;
  const chart = (): ChartType => {
    const value = state().chart;
    return CHART_TYPES.includes(value as ChartType) ? (value as ChartType) : "payoff";
  };
  const spot = () => {
    const override = whatIf().spot;
    return typeof override === "number" && Number.isFinite(override) && override > 0
      ? override
      : props.spot;
  };
  const expiries = () =>
    props.expiries && props.expiries.length > 0 ? [...props.expiries] : legsToExpiries(legs());

  const model = createMemo(() =>
    buildPayoffModel({
      legs: legs(),
      spot: spot(),
      iv: props.iv,
      dteYears: whatIf().dteDays / 365,
      widthPct: whatIf().rangePct / 100,
      rangePct: whatIf().rangePct / 100,
      expiries: expiries(),
      asOf: props.asOf,
      greeksByLeg: props.greeksByLeg,
    }),
  );
  // Backend ±1σ range wins for display (one definition, `api/options.py`);
  // the local model σ only fills frames the chain carried no range for.
  const displaySigma = createMemo(() => {
    const backend = props.expectedMove;
    if (backend != null && Number.isFinite(backend) && backend > 0) return backend;
    const local = model().sigma;
    return Number.isFinite(local) && local > 0 ? local : null;
  });
  // Static chain-ATM readout: IV is no longer an editable what-if in this panel
  // (the persisted `whatIf.ivPct` field stays for other consumers); the model
  // curves and POP always repriced off the chain IV prop.
  const ivReadout = () => {
    const iv = props.iv;
    if (typeof iv !== "number" || !Number.isFinite(iv) || iv <= 0) return "r=6.5% · chain ATM";
    const pct = Math.round(iv * 1000) / 10;
    return `IV ${Number.isInteger(pct) ? pct : pct.toFixed(1)}% flat · r=6.5% · chain ATM`;
  };
  const formatDays = (value: number): string => {
    const rounded = Math.round(value * 10) / 10;
    return Number.isInteger(rounded) ? String(rounded) : rounded.toFixed(1);
  };
  // Effective target horizon: the requested days clamped to actual DTE by the
  // model, so the caption never promises a target past expiry.
  const targetCaption = () => {
    const requested = whatIf().dteDays;
    const clamped = model().targetDteDays;
    if (clamped != null && requested > clamped + 1e-9) {
      return `Target ${formatDays(clamped)}d (clamped from ${formatDays(requested)}d)`;
    }
    return `Target ${formatDays(clamped ?? requested)}d`;
  };
  const hasSpot = createMemo(() => Number.isFinite(spot()) && spot() > 0);
  const hasData = createMemo(() => model().hasLegs && hasSpot());
  // Empty-state spot axis: the same ±range% band the payoff window uses
  // (spot × (1 ± rangePct%)), read live from the controls so the strip can
  // never disagree with the header. Null without a real spot/range — an axis
  // from invented inputs would be a fabricated chart.
  const emptySpotStrip = createMemo(() => {
    const currentSpot = spot();
    const rangePct = whatIf().rangePct;
    if (!Number.isFinite(currentSpot) || currentSpot <= 0) return null;
    if (!Number.isFinite(rangePct) || rangePct <= 0 || rangePct >= 100) return null;
    const frac = rangePct / 100;
    return {
      spot: currentSpot,
      rangePct,
      lo: currentSpot * (1 - frac),
      hi: currentSpot * (1 + frac),
    };
  });
  // The footer wrapper holds the hero strip (max profit/loss + POP) above the
  // deduped RiskStrip grid (breakevens + greeks, `hideHeroStats`). This mirrors
  // the union of their render conditions on raw model fields so the bordered
  // wrapper never remains as an empty band: it is false exactly when neither
  // the hero strip nor the grid would render anything.
  const hasRiskFooter = createMemo(() => {
    const m = model();
    return (
      m.hasLegs ||
      Number.isFinite(m.probability.pop) ||
      m.curve.breakevens.length > 0 ||
      [m.greeks.delta, m.greeks.gamma, m.greeks.theta, m.greeks.vega].some(
        (value) => typeof value === "number" && Number.isFinite(value),
      )
    );
  });
  // Hero cells fill their row: column count follows the rendered cell count
  // (max profit/loss pair + POP), so no empty track remains at any count.
  const heroCellCount = createMemo(() => {
    const m = model();
    return (m.hasLegs ? 2 : 0) + (Number.isFinite(m.probability.pop) ? 1 : 0);
  });
  const heroColsClass = () => {
    const count = heroCellCount();
    if (count >= 3) return "grid-cols-3";
    if (count === 2) return "grid-cols-2";
    return "grid-cols-1";
  };
  const surfaceArgs = createMemo<SurfaceArgs>(() => ({
    model: model(),
    spot: spot(),
    legs: legs(),
    selectedLegId: state().selection.legId,
    asOf: props.asOf,
  }));
  const payoffOption = createMemo(() => buildPayoffOption(surfaceArgs()));
  const heatmapOption = createMemo(() => buildHeatmapOption(surfaceArgs()));

  /** Short data summary for the chart's accessible name — never colour-only. */
  const surfaceSummary = () => {
    const m = model();
    if (!m.hasLegs) return "No legs yet.";
    const be = m.curve.breakevens;
    const bound = (value: number | null, glyph: string) =>
      value == null || !Number.isFinite(value) ? glyph : rupees(value);
    return (
      `${legs().length} legs at spot ${rupees(spot())}; ` +
      `breakeven ${be.length ? be.map((value) => rupees(value)).join(" / ") : "—"}; ` +
      `max profit ${bound(m.curve.maxProfit, "+∞")}, max loss ${bound(m.curve.maxLoss, "−∞")}.`
    );
  };

  const patchWhatIf = (
    key: "dteDays" | "rangePct",
    raw: number | string,
    lo: number,
    hi: number,
  ) => {
    const value = typeof raw === "number" ? raw : Number(raw);
    if (!Number.isFinite(value)) return;
    props.store.setWhatIf({ [key]: clamp(Math.round(value * 10) / 10, lo, hi) } as Partial<OptionsWhatIf>);
  };

  // Empty-state CTA mirrors LegEditor.addLeg: the buy-call default leg at the
  // ATM step strike, gated on a real strike/expiry — never a fabricated leg.
  // The container passes the selected expiry as the sole payoff column, so
  // expiries()[0] is that expiry; without one (or a spot) the CTA disables.
  const addLegExpiry = () => expiries()[0] ?? "";
  const addLegStrike = () => {
    const currentSpot = spot();
    if (!Number.isFinite(currentSpot) || currentSpot <= 0) return 0;
    const underlying = state().strategy.underlying;
    return roundToStep(currentSpot, stepFor(underlying === "BANKNIFTY" ? "BANKNIFTY" : "NIFTY"));
  };
  const canAddLeg = () => Boolean(addLegExpiry()) && addLegStrike() > 0;
  const addLegTitle = () =>
    !addLegExpiry() ? "Select an expiry first" : addLegStrike() > 0 ? undefined : "Load a chain or spot first";
  function addLeg() {
    if (!canAddLeg()) return;
    props.store.addLeg({
      symbol: state().strategy.underlying,
      expiry: addLegExpiry(),
      strike: addLegStrike(),
      right: "C",
      side: "buy",
      qty: 1,
      multiplier: 1,
    });
  }

  return (
    <Box
      data-testid={testId()}
      className={`flex min-h-max min-w-0 flex-none flex-col border lg:min-h-0 lg:flex-1 ${props.className ?? ""}`}
      style={{ "border-color": OPTIONS_BORDER, "background-color": OPTIONS_SURFACE }}
    >
      <Flex
        data-testid="payoff-tabs"
        className="min-h-[34px] shrink-0 flex-wrap items-center gap-x-2 gap-y-1 border-b px-2 py-0.5"
        style={{ "border-color": OPTIONS_BORDER }}
      >
        <Text
          component="span"
          fw="semibold"
          c={OPTIONS_TEXT}
          className="text-ui-label"
          data-testid="payoff-title"
        >
          Payoff
        </Text>
        <Box
          className="inline-flex items-stretch gap-0 rounded-fin border p-0.5"
          style={{ "border-color": OPTIONS_BORDER }}
          data-testid="payoff-chart-tabs"
        >
          <Toggle
            active={chart() === "payoff"}
            label="Payoff"
            testId="payoff-toggle-payoff"
            onClick={() => props.store.setChart("payoff")}
          />
          <Toggle
            active={chart() === "heatmap"}
            label="Heatmap"
            testId="payoff-toggle-heatmap"
            onClick={() => props.store.setChart("heatmap")}
          />
          <Toggle
            active={chart() === "table"}
            label="Table"
            testId="payoff-toggle-table"
            onClick={() => props.store.setChart("table")}
          />
        </Box>
        <Box className="flex min-w-0 items-center gap-1">
          <Text component="span" size="xs" c={OPTIONS_MUTED}>
            Target
          </Text>
          <NumberInput
            data-testid="whatif-dte"
            aria-label="Target days to expiry"
            size="sm"
            w={60}
            min={0}
            max={3650}
            step={1}
            hideControls
            value={whatIf().dteDays}
            onChange={(value) => patchWhatIf("dteDays", value, 0, 3650)}
          />
          <Text component="span" size="xs" c={OPTIONS_MUTED} className="font-mono">
            d
          </Text>
          <Text
            component="span"
            size="xs"
            c={OPTIONS_MUTED}
            className="font-mono tabular-nums"
            data-testid="payoff-target-caption"
          >
            {targetCaption()}
          </Text>
        </Box>
        <Box className="flex min-w-0 items-center gap-1">
          <Text component="span" size="xs" c={OPTIONS_MUTED}>
            Range ±
          </Text>
          <NumberInput
            data-testid="whatif-range"
            aria-label="Payoff range (%)"
            size="sm"
            w={60}
            min={1}
            max={90}
            step={1}
            hideControls
            value={whatIf().rangePct}
            onChange={(value) => patchWhatIf("rangePct", value, 1, 90)}
          />
          <Text component="span" size="xs" c={OPTIONS_MUTED} className="font-mono">
            %
          </Text>
        </Box>
        <Text
          component="span"
          size="xs"
          c={OPTIONS_MUTED}
          className="ml-auto font-mono tabular-nums"
          data-testid="payoff-view-values"
        >
          Target {whatIf().dteDays}d · ±{whatIf().rangePct}%
          {hasSpot() ? ` · spot ${rupees(spot())}` : ""}
          {displaySigma() != null ? ` · ±1σ ${rupees(displaySigma()!)}` : ""}
        </Text>
        <Text
          component="span"
          size="xs"
          c={OPTIONS_MUTED}
          className="font-mono tabular-nums"
          data-testid="payoff-iv-readout"
        >
          {ivReadout()}
        </Text>
        <Text
          component="span"
          size="xs"
          c={OPTIONS_MUTED}
          className="font-mono"
          data-testid="payoff-assumptions"
        >
          expiry payoff · flat vol · ₹ per qty×multiplier unit
          {model().missingEntryPrice ? " · entry price missing" : ""}
        </Text>
      </Flex>

      <Box data-testid="payoff-surface-wrap" className="min-h-[240px] min-w-0 flex-1 overflow-hidden p-1 lg:min-h-[220px]">
        <Show
          when={hasData()}
          fallback={
            <Flex
              data-testid="payoff-empty"
              className="h-full min-h-[64px] items-center justify-center"
            >
              <Box className="flex w-full max-w-[640px] min-w-0 flex-col items-center gap-1 px-4 text-center">
                <Text c={OPTIONS_TEXT} fw="semibold" className="text-ui-body" data-testid="payoff-empty-title">
                  Add a leg to build the payoff
                </Text>
                <Text size="xs" c={OPTIONS_MUTED} data-testid="payoff-empty-hint">
                  Pick a template on the left or add a leg
                </Text>
                <Button
                  size="sm"
                  variant="subtle"
                  data-testid="payoff-empty-add-leg"
                  disabled={!canAddLeg()}
                  title={addLegTitle()}
                  onClick={() => addLeg()}
                >
                  Add a leg
                </Button>
                <Show when={emptySpotStrip()}>
                  <Box
                    data-testid="payoff-empty-spot-strip"
                    role="img"
                    aria-label={`Spot range ${rupees(emptySpotStrip()!.lo)} to ${rupees(emptySpotStrip()!.hi)}; spot ${rupees(emptySpotStrip()!.spot)} at centre`}
                    className="mt-4 w-full min-w-0 px-2"
                  >
                    <Box className="relative mx-auto h-5 max-w-full">
                      <span
                        data-testid="payoff-empty-spot-centre"
                        className="absolute left-1/2 max-w-full -translate-x-1/2 truncate font-mono text-ui-micro tabular-nums"
                        style={{ color: OPTIONS_TEXT }}
                      >
                        SPOT {rupees(emptySpotStrip()!.spot)}
                      </span>
                    </Box>
                    <Box className="relative mx-1 h-3 min-w-0" aria-hidden="true">
                      <span
                        class="absolute left-0 right-0 top-1/2 h-0 -translate-y-1/2 border-t-2"
                        style={{ "border-color": OPTIONS_BORDER }}
                      />
                      <span
                        class="absolute left-0 top-1/2 h-2 w-px -translate-y-1/2"
                        style={{ "background-color": OPTIONS_MUTED }}
                      />
                      <span
                        class="absolute left-1/2 top-1/2 h-2.5 w-px -translate-x-1/2 -translate-y-1/2"
                        style={{ "background-color": OPTIONS_MUTED }}
                      />
                      <span
                        class="absolute right-0 top-1/2 h-2 w-px -translate-y-1/2"
                        style={{ "background-color": OPTIONS_MUTED }}
                      />
                      <span
                        data-testid="payoff-empty-spot-marker"
                        class="absolute left-1/2 top-1/2 h-2.5 w-2.5 -translate-x-1/2 -translate-y-1/2 rotate-45 rounded-[2px]"
                        style={{ "background-color": OPTIONS_ACCENT }}
                      />
                    </Box>
                    <Flex className="mx-1 min-w-0 items-baseline justify-between gap-2">
                      <span
                        data-testid="payoff-empty-spot-low"
                        class="min-w-0 truncate text-left font-mono text-ui-micro tabular-nums"
                        style={{ color: OPTIONS_MUTED }}
                      >
                        {rupees(emptySpotStrip()!.lo)}
                      </span>
                      <span
                        data-testid="payoff-empty-spot-range"
                        class="min-w-0 shrink-0 truncate font-mono text-ui-micro tabular-nums"
                        style={{ color: OPTIONS_MUTED }}
                      >
                        ±{emptySpotStrip()!.rangePct}%
                      </span>
                      <span
                        data-testid="payoff-empty-spot-high"
                        class="min-w-0 truncate text-right font-mono text-ui-micro tabular-nums"
                        style={{ color: OPTIONS_MUTED }}
                      >
                        {rupees(emptySpotStrip()!.hi)}
                      </span>
                    </Flex>
                  </Box>
                </Show>
              </Box>
            </Flex>
          }
        >
          <Show when={chart() === "payoff"}>
            <Box data-testid="payoff-surface-payoff" className="flex h-full min-h-0 w-full min-w-0 flex-col">
              <Flex
                className="shrink-0 flex-wrap items-center gap-x-3 gap-y-0.5 px-1 py-0.5"
                data-testid="payoff-legend"
              >
                <Show when={model().modelCurves.today != null}>
                  <span class="inline-flex items-center gap-1.5 text-ui-micro" style={{ color: OPTIONS_TEXT }} data-testid="payoff-legend-today">
                    <span aria-hidden="true" class="inline-block h-0 w-5 border-t-2" style={{ "border-color": OPTIONS_TEXT }} />
                    Today
                  </span>
                </Show>
                <Show when={model().modelCurves.target != null}>
                  <span class="inline-flex items-center gap-1.5 text-ui-micro" style={{ color: OPTIONS_ACCENT }} data-testid="payoff-legend-target">
                    <span aria-hidden="true" class="inline-block h-0 w-5 border-t-2 border-dashed" style={{ "border-color": OPTIONS_ACCENT }} />
                    Target
                  </span>
                </Show>
                <span class="inline-flex items-center gap-1.5 text-ui-micro" style={{ color: OPTIONS_MUTED }} data-testid="payoff-legend-expiry">
                  <span aria-hidden="true" class="inline-block h-2.5 w-5 border-t-2" style={{ "border-color": OPTIONS_PROFIT, "background-color": alpha(OPTIONS_PROFIT, 0.12) }} />
                  <span aria-hidden="true" class="inline-block h-2.5 w-5 border-t-2" style={{ "border-color": OPTIONS_LOSS, "background-color": alpha(OPTIONS_LOSS, 0.12) }} />
                  Expiry profit/loss
                </span>
                <Show when={model().modelCurves.today == null || model().modelCurves.target == null}>
                  <span class="text-ui-micro font-mono" style={{ color: OPTIONS_MUTED }} data-testid="payoff-model-caption">
                    Today/Target curves need IV
                  </span>
                </Show>
              </Flex>
              <Box
                data-testid="payoff-graph"
                role="img"
                aria-label={`Expiry payoff curve: P&L in rupees by spot price. ${surfaceSummary()}`}
                tabIndex={0}
                className="min-h-0 w-full min-w-0 flex-1 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fin-primary"
              >
                <EChart
                  option={payoffOption()}
                  data-testid="payoff-graph-canvas"
                  style={{ width: "100%", height: "100%" }}
                />
              </Box>
            </Box>
          </Show>
          <Show when={chart() === "heatmap"}>
            <Box
              data-testid="payoff-surface-heatmap"
              role="group"
              aria-label="P&L heatmap by strike and expiry"
              className="flex h-full min-h-0 w-full min-w-0 flex-col"
            >
              <Flex className="shrink-0 flex-wrap items-center gap-x-3 gap-y-0.5 border-b px-1 py-0.5" style={{ "border-color": OPTIONS_BORDER }}>
                <Text size="xs" c={OPTIONS_LOSS} className="font-mono">LOSS −</Text>
                <Text size="xs" c={OPTIONS_MUTED} className="font-mono">FLAT 0</Text>
                <Text size="xs" c={OPTIONS_PROFIT} className="font-mono">PROFIT +</Text>
                <Text size="xs" c={OPTIONS_MUTED} className="font-mono">— no quote</Text>
                <Text
                  size="xs"
                  c={OPTIONS_MUTED}
                  className="ml-auto font-mono"
                  data-testid="payoff-basis-caption"
                >
                  cells = intrinsic + model time value · flat IV · r=6.5%
                </Text>
              </Flex>
              <Box className="min-h-0 min-w-0 flex-1">
                <EChart
                  option={heatmapOption()}
                  data-testid="payoff-heatmap-grid"
                  style={{ width: "100%", height: "100%" }}
                />
              </Box>
            </Box>
          </Show>
          <Show when={chart() === "table"}>
            <Box
              data-testid="payoff-surface-table"
              className="flex h-full min-h-0 w-full min-w-0 flex-col"
            >
              {/* Content-height when the table is short, so the pinned captions
                  follow the last row; min-h-0 still lets long tables shrink
                  to the panel and scroll internally. */}
              <Box
                data-testid="payoff-table-scroll"
                role="group"
                aria-label="P&L table by strike and expiry — scroll for all rows"
                tabIndex={0}
                className="min-h-0 w-full min-w-0 overflow-auto pb-3 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fin-primary"
                style={{
                  // Inline mask is the guarantee (the arbitrary mask utility
                  // class did not reach pixels); 40px fade + pb-3 keep the
                  // last row clear of the pinned captions below.
                  "mask-image": "linear-gradient(to bottom, black calc(100% - 40px), transparent)",
                  "-webkit-mask-image": "linear-gradient(to bottom, black calc(100% - 40px), transparent)",
                }}
              >
              <table class="w-full border-collapse text-xs">
                <thead>
                  <tr>
                    <th class="border-b px-2 py-0.5 text-left font-mono" style={{ "border-color": OPTIONS_BORDER, color: OPTIONS_MUTED }}>
                      Strike
                    </th>
                    <For each={model().matrix.expiries}>
                      {(expiry) => (
                        <th
                          class="border-b px-2 py-0.5 text-right font-mono"
                          style={{ "border-color": OPTIONS_BORDER, color: OPTIONS_MUTED }}
                        >
                          {expiryLabel(expiry, props.asOf)}
                        </th>
                      )}
                    </For>
                  </tr>
                </thead>
                <tbody>
                  <For each={[...model().matrix.strikes].sort((a, b) => b - a)}>
                    {(strike) => (
                      <tr>
                        <td class="border-b px-2 py-0.5 text-left font-mono tabular-nums" style={{ "border-color": OPTIONS_BORDER, color: OPTIONS_TEXT }}>
                          {rupees(strike)}
                        </td>
                        <For each={model().matrix.expiries}>
                          {(expiry, col) => {
                            const cell = () => model().matrix.cells[model().matrix.strikes.indexOf(strike)]?.[col()];
                            const pnl = () => {
                              const value = cell()?.pnl;
                              return typeof value === "number" && Number.isFinite(value) && cell()?.priced !== false
                                ? value
                                : null;
                            };
                            return (
                              <td
                                class="border-b px-2 py-0.5 text-right font-mono tabular-nums"
                                style={{
                                  "border-color": OPTIONS_BORDER,
                                  color:
                                    pnl() == null
                                      ? OPTIONS_MUTED
                                      : pnl()! >= 0
                                        ? OPTIONS_PROFIT
                                        : OPTIONS_LOSS,
                                }}
                                data-testid={`payoff-table-cell-${strike}-${expiry}`}
                              >
                                {pnl() == null ? "—" : compact(pnl())}
                              </td>
                            );
                          }}
                        </For>
                      </tr>
                    )}
                  </For>
                </tbody>
              </table>
              </Box>
              <Flex className="shrink-0 flex-wrap items-center justify-between gap-x-3 px-1 pt-0.5">
                <Text size="xs" c={OPTIONS_MUTED} className="font-mono" data-testid="payoff-basis-caption">
                  cells = intrinsic + model time value · flat IV · r=6.5%
                </Text>
                <Text size="xs" c={OPTIONS_MUTED} className="ml-auto font-mono" data-testid="payoff-scroll-hint">
                  Scroll for all strike rows
                </Text>
              </Flex>
            </Box>
          </Show>
        </Show>
      </Box>

      <Show when={hasRiskFooter()}>
        <Box
          data-testid="payoff-risk-footer"
          className="shrink-0 border-t"
          style={{ "border-color": OPTIONS_BORDER }}
        >
          {/* Box, not Flex: Flex paints inline display:flex, which would
              override the grid-cols utility and keep cells at flex sizing.
              Keyed on the column count (same remount contract as RiskStrip's
              orphan span): a late IV arrival flips POP 2→3 cells after mount,
              and a mount-frozen class would leave the third cell wrapping. */}
          <Show keyed when={heroColsClass()}>
            {(cols) => (
          <Box data-testid="payoff-hero" className={`grid min-w-0 ${cols}`}>
            <Show when={model().hasLegs}>
              <Box
                data-testid="payoff-hero-max-profit"
                role="group"
                aria-label={`Max profit ${heroMoney(model().curve.maxProfit, "+∞")}`}
                title={heroMoney(model().curve.maxProfit, "+∞")}
                className="min-w-0 px-2 py-1"
              >
                <Text component="span" size="xs" c={OPTIONS_MUTED} tt="uppercase" className="block truncate text-ui-micro">
                  Max profit ₹
                </Text>
                <Text
                  component="span"
                  fw="semibold"
                  size="md"
                  c={OPTIONS_PROFIT}
                  className="block truncate font-mono tabular-nums text-ui-title min-[640px]:text-ui-heading"
                  data-testid="payoff-hero-max-profit-value"
                >
                  {heroMoney(model().curve.maxProfit, "+∞")}
                </Text>
              </Box>
              <Box
                data-testid="payoff-hero-max-loss"
                role="group"
                aria-label={`Max loss ${heroMoney(model().curve.maxLoss, "−∞")}`}
                title={heroMoney(model().curve.maxLoss, "−∞")}
                className="min-w-0 border-l px-2 py-1"
                style={{ "border-color": OPTIONS_BORDER }}
              >
                <Text component="span" size="xs" c={OPTIONS_MUTED} tt="uppercase" className="block truncate text-ui-micro">
                  Max loss ₹
                </Text>
                <Text
                  component="span"
                  fw="semibold"
                  size="md"
                  c={OPTIONS_LOSS}
                  className="block truncate font-mono tabular-nums text-ui-title min-[640px]:text-ui-heading"
                  data-testid="payoff-hero-max-loss-value"
                >
                  {heroMoney(model().curve.maxLoss, "−∞")}
                </Text>
              </Box>
            </Show>
            <Show when={Number.isFinite(model().probability.pop)}>
              <Box
                data-testid="payoff-hero-pop"
                role="group"
                aria-label={`POP ${(model().probability.pop * 100).toFixed(1)}%`}
                title={`${(model().probability.pop * 100).toFixed(1)}%`}
                className="min-w-0 border-l px-2 py-1"
                style={{ "border-color": OPTIONS_BORDER }}
              >
                <Text component="span" size="xs" c={OPTIONS_MUTED} tt="uppercase" className="block truncate text-ui-micro">
                  POP flat vol
                </Text>
                <Text
                  component="span"
                  fw="semibold"
                  size="md"
                  c={OPTIONS_PROFIT}
                  className="block truncate font-mono tabular-nums text-ui-title min-[640px]:text-ui-heading"
                  data-testid="payoff-hero-pop-value"
                >
                  {(model().probability.pop * 100).toFixed(1)}%
                </Text>
              </Box>
            </Show>
          </Box>
            )}
          </Show>
          <RiskStrip
            store={props.store}
            spot={spot()}
            iv={props.iv}
            asOf={props.asOf}
            greeksByLeg={props.greeksByLeg}
            variant="grid"
            hideHeroStats
            data-testid="payoff-risk-strip"
          />
        </Box>
      </Show>
    </Box>
  );
}
