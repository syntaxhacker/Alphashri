import { createMemo, For, Show } from "solid-js";
import { Box, Flex, NumberInput, Text, ToolbarRow } from "@/ui";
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

function grouped(value: number): string {
  return String(Math.round(Math.abs(value))).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function rupees(value: number): string {
  return `₹${value < 0 ? "−" : ""}${grouped(value)}`;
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
  const yDomain = payoffYDomain(points.map((point) => point.pnl));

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
        const first = (items[0] ?? {}) as { axisValue?: string };
        const entry = items.find(
          (item) => typeof (item as { value?: unknown } | null)?.value === "number",
        ) as { value?: number } | undefined;
        const pnl = typeof entry?.value === "number" ? entry.value : 0;
        return `Spot ₹${first.axisValue ?? ""}<br/>P&amp;L ${rupees(pnl)}`;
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
      splitLine: { lineStyle: { color: alpha(OPTIONS_BORDER, 0.7) } },
    },
    series: [
      {
        name: "Profit",
        type: "line",
        data: profit,
        showSymbol: false,
        connectNulls: false,
        lineStyle: { width: 1.5, color: OPTIONS_PROFIT },
        itemStyle: { color: OPTIONS_PROFIT },
        areaStyle: { color: alpha(OPTIONS_PROFIT, 0.2), origin: 0 },
        z: 3,
      },
      {
        name: "Loss",
        type: "line",
        data: loss,
        showSymbol: false,
        connectNulls: false,
        lineStyle: { width: 1.5, color: OPTIONS_LOSS },
        itemStyle: { color: OPTIONS_LOSS },
        areaStyle: { color: alpha(OPTIONS_LOSS, 0.2), origin: 0 },
        z: 3,
      },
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
          : alpha(pnl >= 0 ? OPTIONS_PROFIT : OPTIONS_LOSS, 0.14 + 0.72 * intensity);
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
        color: [alpha(OPTIONS_LOSS, 0.85), alpha(OPTIONS_MUTED, 0.25), alpha(OPTIONS_PROFIT, 0.85)],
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
          show: true,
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
      class="rounded-sm px-2 py-1 font-mono uppercase"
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
  const hasData = createMemo(() => model().hasLegs && Number.isFinite(spot()) && spot() > 0);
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
    key: "dteDays" | "ivPct" | "rangePct",
    raw: number | string,
    lo: number,
    hi: number,
  ) => {
    const value = typeof raw === "number" ? raw : Number(raw);
    if (!Number.isFinite(value)) return;
    props.store.setWhatIf({ [key]: clamp(Math.round(value * 10) / 10, lo, hi) } as Partial<OptionsWhatIf>);
  };

  return (
    <Box
      data-testid={testId()}
      className={`flex min-h-0 min-w-0 flex-1 flex-col border ${props.className ?? ""}`}
      style={{ "border-color": OPTIONS_BORDER, "background-color": OPTIONS_SURFACE }}
    >
      <Flex
        data-testid="payoff-tabs"
        className="min-h-[30px] shrink-0 flex-wrap items-center gap-2 border-b px-2 py-1"
        style={{ "border-color": OPTIONS_BORDER }}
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
        <Text
          component="span"
          size="xs"
          c={OPTIONS_MUTED}
          className="ml-auto font-mono tabular-nums"
          data-testid="payoff-view-values"
        >
          DTE {whatIf().dteDays}d · IV {whatIf().ivPct}% · ±{whatIf().rangePct}% · spot {rupees(spot())} · ±1σ{" "}
          {displaySigma() != null ? rupees(displaySigma()!) : "—"}
        </Text>
      </Flex>

      <ToolbarRow className="min-h-[30px] shrink-0 flex-wrap gap-2 px-2 py-1" gap={8} wrap>
        <Box className="flex min-w-0 items-center gap-1">
          <Text component="span" size="xs" c={OPTIONS_MUTED}>
            DTE (d)
          </Text>
          <NumberInput
            data-testid="whatif-dte"
            aria-label="Days to expiry (DTE)"
            size="xs"
            w={64}
            min={0}
            max={3650}
            step={1}
            hideControls
            value={whatIf().dteDays}
            onChange={(value) => patchWhatIf("dteDays", value, 0, 3650)}
          />
        </Box>
        <Box className="flex min-w-0 items-center gap-1">
          <Text component="span" size="xs" c={OPTIONS_MUTED}>
            IV (%)
          </Text>
          <NumberInput
            data-testid="whatif-iv"
            aria-label="Implied volatility (IV %)"
            size="xs"
            w={64}
            min={0}
            max={300}
            step={0.5}
            hideControls
            value={whatIf().ivPct}
            onChange={(value) => patchWhatIf("ivPct", value, 0, 300)}
          />
        </Box>
        <Box className="flex min-w-0 items-center gap-1">
          <Text component="span" size="xs" c={OPTIONS_MUTED}>
            Range (%)
          </Text>
          <NumberInput
            data-testid="whatif-range"
            aria-label="Payoff range (%)"
            size="xs"
            w={64}
            min={1}
            max={90}
            step={1}
            hideControls
            value={whatIf().rangePct}
            onChange={(value) => patchWhatIf("rangePct", value, 1, 90)}
          />
        </Box>
        <Text
          component="span"
          size="xs"
          c={OPTIONS_MUTED}
          className="ml-auto font-mono"
          data-testid="payoff-assumptions"
        >
          expiry payoff · flat vol · r=0 · ₹ per qty×multiplier unit
          {model().missingEntryPrice ? " · entry price missing" : ""}
        </Text>
      </ToolbarRow>

      <Box data-testid="payoff-surface-wrap" className="min-h-[220px] min-w-0 flex-1 overflow-hidden p-1 lg:p-2">
        <Show
          when={hasData()}
          fallback={
            <Flex
              data-testid="payoff-empty"
              className="h-full min-h-[64px] items-center justify-center"
            >
              <Text size="xs" c={OPTIONS_MUTED}>
                Add a leg to see the payoff
              </Text>
            </Flex>
          }
        >
          <Show when={chart() === "payoff"}>
            <Box data-testid="payoff-surface-payoff" className="h-full min-h-0 w-full min-w-0">
              <Box
                data-testid="payoff-graph"
                role="img"
                aria-label={`Expiry payoff curve: P&L in rupees by spot price. ${surfaceSummary()}`}
                tabIndex={0}
                className="h-full min-h-0 w-full min-w-0 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fin-primary"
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
              <Flex className="shrink-0 flex-wrap items-center gap-x-4 gap-y-1 border-b px-2 py-1" style={{ "border-color": OPTIONS_BORDER }}>
                <Text size="xs" c={OPTIONS_LOSS} className="font-mono">LOSS −</Text>
                <Text size="xs" c={OPTIONS_MUTED} className="font-mono">FLAT 0</Text>
                <Text size="xs" c={OPTIONS_PROFIT} className="font-mono">PROFIT +</Text>
                <Text size="xs" c={OPTIONS_MUTED} className="font-mono">— no quote</Text>
              </Flex>
              <Text
                size="xs"
                c={OPTIONS_MUTED}
                className="shrink-0 px-2 pb-1 font-mono"
                data-testid="payoff-basis-caption"
              >
                cells = intrinsic + model time value · flat IV · r=6.5%
              </Text>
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
              <Box
                data-testid="payoff-table-scroll"
                role="group"
                aria-label="P&L table by strike and expiry — scroll for all rows"
                tabIndex={0}
                className="min-h-0 w-full min-w-0 flex-1 overflow-auto focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fin-primary"
              >
              <table class="w-full border-collapse text-xs">
                <thead>
                  <tr>
                    <th class="border-b px-2 py-1 text-left font-mono" style={{ "border-color": OPTIONS_BORDER, color: OPTIONS_MUTED }}>
                      Strike
                    </th>
                    <For each={model().matrix.expiries}>
                      {(expiry) => (
                        <th
                          class="border-b px-2 py-1 text-right font-mono"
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
                        <td class="border-b px-2 py-1 text-left font-mono tabular-nums" style={{ "border-color": OPTIONS_BORDER, color: OPTIONS_TEXT }}>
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
                                class="border-b px-2 py-1 text-right font-mono tabular-nums"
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
              <Text
                size="xs"
                c={OPTIONS_MUTED}
                className="shrink-0 px-2 pt-1 font-mono"
                data-testid="payoff-basis-caption"
              >
                cells = intrinsic + model time value · flat IV · r=6.5%
              </Text>
              <Text
                size="xs"
                c={OPTIONS_MUTED}
                className="shrink-0 px-2 py-1 font-mono"
                data-testid="payoff-scroll-hint"
              >
                Scroll for all strike rows
              </Text>
            </Box>
          </Show>
        </Show>
      </Box>
    </Box>
  );
}
