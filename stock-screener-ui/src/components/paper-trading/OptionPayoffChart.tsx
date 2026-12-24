import { createSignal, createEffect, createMemo, onCleanup, onMount, Show } from "solid-js";
import { formatNumberIN } from "@/utils/ui-helpers";
import { escapeHtml } from "@/utils/html";
import { ActionIcon, Badge, Collapse, Text, Card, typeSize } from "@/ui";
import { IconChevronDown, IconChevronRight } from "@/components/common/Icons";
import { loadEcharts } from "../../utils/loadEcharts";
import {
  CHART_AVG_ENTRY,
  CHART_MUTED,
  NEGATIVE,
  OPTION_PAYOFF_TOOLTIP_TEXT,
  POSITIVE,
  SURFACE,
  SURFACE_ALT,
} from "@/ui/palette";
import {
  computeTradePayoffBounds,
  computeTradePayoffSeries,
  optionBreakeven,
  parseOptionSymbol,
  type PayoffPoint,
} from "./optionTradeUtils";
import type { PaperTrade } from "../../types/paperTrading";
const CHART_HEIGHT = 210;

function fmtInr(value: number): string {
  const sign = value < 0 ? "-" : "";
  return `${sign}\u20B9${formatNumberIN(Math.abs(value))}`;
}

function fmtK(value: number): string {
  if (!Number.isFinite(value)) return "∞";
  const abs = Math.abs(value);
  if (abs >= 1e5) return `${value < 0 ? "-" : ""}${(abs / 1e5).toFixed(1)}L`;
  if (abs >= 1e3) return `${value < 0 ? "-" : ""}${(abs / 1e3).toFixed(0)}k`;
  return String(Math.round(value));
}

/** Analytic bound: null means unbounded on that side, rendered as "∞". */
function fmtBound(value: number | null | undefined): string {
  return value == null ? "∞" : fmtK(value);
}

export function OptionPayoffChart(props: {
  series: PayoffPoint[];
  strike: number;
  breakeven: number | null;
  underlying: string;
}) {
  let chartEl: HTMLDivElement | undefined;
  let chart: any = null;
  let echartsLib: any = null;
  let ro: ResizeObserver | null = null;
  let resizeRaf = 0;
  let resizeForce = false;
  let lastW = -1;
  let lastH = -1;
  const [libReady, setLibReady] = createSignal(false);

  const buildOption = () => {
    const series = props.series;
    const strike = props.strike;
    const markLineData: Record<string, unknown>[] = [
      { yAxis: 0, lineStyle: { color: CHART_MUTED, width: 1, type: "solid" }, label: { show: false } },
      {
        xAxis: strike,
        lineStyle: { color: CHART_AVG_ENTRY, width: 1, type: "dashed" },
        label: { formatter: `K ${strike}`, color: CHART_AVG_ENTRY, fontSize: typeSize("micro"), position: "insideEndTop" },
      },
    ];
    if (props.breakeven != null) {
      markLineData.push({
        xAxis: props.breakeven,
        lineStyle: { color: CHART_MUTED, width: 1, type: "dotted" },
        label: { formatter: `BE ${Math.round(props.breakeven)}`, color: CHART_MUTED, fontSize: typeSize("micro"), position: "insideEndTop" },
      });
    }
    return {
      animation: false,
      backgroundColor: SURFACE,
      tooltip: {
        trigger: "axis",
        backgroundColor: SURFACE_ALT,
        borderColor: CHART_MUTED,
        textStyle: { color: OPTION_PAYOFF_TOOLTIP_TEXT, fontSize: typeSize("micro") },
        formatter: (params: unknown) => {
          const p = Array.isArray(params) ? params[0] : params;
          const v = (p as { value?: [number, number] } | undefined)?.value;
          if (!v) return "";
          return `${escapeHtml(props.underlying)} ${Number(v[0]).toFixed(0)}<br/><b>P&L ${fmtInr(Number(v[1]))}</b>`;
        },
      },
      grid: { left: 58, right: 18, top: 14, bottom: 26 },
      xAxis: {
        type: "value",
        scale: true,
        axisLine: { lineStyle: { color: SURFACE_ALT } },
        axisTick: { show: false },
        splitLine: { show: false },
        axisLabel: {
          color: CHART_MUTED,
          fontSize: typeSize("micro"),
          hideOverlap: true,
          formatter: (v: number) => String(Math.round(v)),
        },
      },
      yAxis: {
        type: "value",
        scale: true,
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: { lineStyle: { color: SURFACE_ALT, type: "dashed", opacity: 0.55 } },
        axisLabel: { color: CHART_MUTED, fontSize: typeSize("micro"), formatter: (v: number) => fmtK(v) },
      },
      series: [
        {
          type: "line",
          showSymbol: false,
          smooth: false,
          data: series.map((p) => [p.underlying, p.pnl]),
          lineStyle: { width: 2 },
          areaStyle: { opacity: 0.10 },
          visualMap: {
            show: false,
            dimension: 1,
            pieces: [
              { gt: 0, color: POSITIVE },
              { lte: 0, color: NEGATIVE },
            ],
          },
          markLine: { symbol: "none", silent: true, data: markLineData },
        },
      ],
    };
  };

  const flushResize = () => {
    resizeRaf = 0;
    const force = resizeForce;
    resizeForce = false;
    if (!chart || !chartEl) return;
    const w = chartEl.clientWidth;
    const h = chartEl.clientHeight;
    if (!force && w === lastW && h === lastH) return;
    lastW = w;
    lastH = h;
    try {
      chart.resize();
    } catch {
      /* headless DOM without canvas 2d */
    }
  };

  const scheduleResize = (force = false) => {
    if (force) resizeForce = true;
    if (resizeRaf) return;
    if (typeof requestAnimationFrame !== "function") {
      flushResize();
      return;
    }
    resizeRaf = requestAnimationFrame(flushResize);
  };

  const applyOption = () => {
    if (!chart) return;
    try {
      chart.setOption(buildOption(), true);
    } catch {
      /* headless DOM without canvas 2d */
    }
    // Data-only updates: skip resize when the chart container size is unchanged.
    scheduleResize(false);
  };

  const initChart = () => {
    if (chart || !chartEl || !echartsLib) return;
    chart = echartsLib.init(chartEl, null);
    if (typeof ResizeObserver !== "undefined") {
      ro = new ResizeObserver(() => scheduleResize(false));
      ro.observe(chartEl);
    }
    // Initial paint: apply data and ensure a correctly sized render.
    applyOption();
    scheduleResize(true);
  };

  onMount(async () => {
    const lib = await loadEcharts();
    if (lib) {
      echartsLib = lib;
      setLibReady(true);
      initChart();
    }
  });

  onCleanup(() => {
    if (resizeRaf) {
      if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(resizeRaf);
      resizeRaf = 0;
    }
    ro?.disconnect();
    ro = null;
    if (chart) {
      chart.dispose();
      chart = null;
    }
  });

  createEffect(() => {
    if (!libReady()) return;
    // Subscribe to everything buildOption reads: hasSeries length, series
    // identity, strike, breakeven, underlying.
    void props.series.length;
    void props.series;
    void props.strike;
    void props.breakeven;
    void props.underlying;
    applyOption();
  });

  return (
    <Show when={props.series.length > 0}>
      <div
        ref={(el) => {
          chartEl = el;
          initChart();
        }}
        class="option-payoff-chart w-full border border-fin-surface-alt rounded-sm overflow-hidden"
        data-testid="option-payoff-chart"
        style={{ height: `${CHART_HEIGHT}px` }}
      />
    </Show>
  );
}

function Stat(props: { label: string; value: string; tone?: "pos" | "neg" }) {
  const color = () => props.tone === "pos" ? POSITIVE : props.tone === "neg" ? NEGATIVE : undefined;
  return (
    <div class="flex flex-col min-w-0">
      <Text size="xs" c="dimmed">
        {props.label}
      </Text>
      <Text
        size="xs"
        className="font-mono tabular-nums font-semibold"
        style={{
          color: color(),
        }}
      >
        {props.value}
      </Text>
    </div>
  );
}

/**
 * Collapsible payoff-at-expiry block for a single option trade.
 * Renders nothing (hidden) when the trade is not an option contract.
 */
export function OptionPayoffCard(props: { trade: PaperTrade }) {
  const [open, setOpen] = createSignal(true);
  const contract = createMemo(() => parseOptionSymbol((props.trade.symbol || "").trim()));
  const series = createMemo(() => computeTradePayoffSeries(props.trade));
  const bounds = createMemo(() => computeTradePayoffBounds(props.trade));

  const ready = () => contract() && series() && series()!.length > 0;

  return (
    <Show when={ready() ? { contract: contract()!, series: series()! } : null}>
      {(resolved) => {
        const c = () => resolved().contract;
        const s = () => resolved().series;
        const isShort = () => (props.trade.side || "").toUpperCase() === "SELL";
        const breakeven = () => optionBreakeven(c().optionType, c().strike, props.trade.entry_price);
        const net = () => Number.isFinite(props.trade.net_pnl) ? props.trade.net_pnl : null;

        return (
          <Card className="option-payoff-card flex-shrink-0 min-h-0" data-testid="option-payoff-card">
            <div class="p-1.5 flex flex-col gap-1">
              <div class="flex items-center gap-2 flex-wrap">
                <ActionIcon
                  variant="subtle"
                  color="secondary"
                  size="sm"
                  aria-label={open() ? "Collapse payoff" : "Expand payoff"}
                  onClick={() => setOpen((v) => !v)}
                  data-testid="option-payoff-toggle"
                >
                  {open() ? <IconChevronDown size={14} /> : <IconChevronRight size={14} />}
                </ActionIcon>
                <Text size="xs" fw={700} c="dimmed">
                  Payoff @ expiry
                </Text>
                <Badge size="xs" variant="filled" color={isShort() ? "error" : "success"}>
                  {isShort() ? "SHORT" : "LONG"} {c().optionType}
                </Badge>
                <div class="flex gap-4 ml-2 flex-wrap items-center">
                  <Stat label="Underlying" value={c().underlying} />
                  <Stat label="Strike" value={formatNumberIN(c().strike)} />
                  <Stat label="Qty" value={String(props.trade.quantity)} />
                  <Stat label="Entry" value={fmtInr(props.trade.entry_price)} />
                  <Show when={breakeven() != null}>
                    <Stat label="Breakeven" value={fmtInr(breakeven()!)} />
                  </Show>
                  <Show when={net() != null}>
                    <Stat label="Net" value={fmtInr(net()!)} tone={net()! >= 0 ? "pos" : "neg"} />
                  </Show>
                </div>
                <div class="ml-auto flex gap-4">
                  <Stat label="Max win" value={fmtBound(bounds()?.maxProfit)} tone="pos" />
                  <Stat label="Max loss" value={fmtBound(bounds()?.maxLoss)} tone="neg" />
                </div>
              </div>
              <Collapse in={open()}>
                <OptionPayoffChart
                  series={s()}
                  strike={c().strike}
                  breakeven={breakeven()}
                  underlying={c().underlying}
                />
              </Collapse>
            </div>
          </Card>
        );
      }}
    </Show>
  );
}
