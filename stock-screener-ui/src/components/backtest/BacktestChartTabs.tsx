import { createMemo, For, Show } from "solid-js";
import { Select, Text, Center, Group, Box } from "@/ui";
import { FOCUS_RING, selectedEdge, selectedPaint } from "@/ui/selection";
import * as palette from "@/ui/palette";
import { BacktestChart } from "./BacktestChart";
import type { SymbolChartData } from "../../types/backtest";
import type { MarketHoliday } from "../../types/holidays";
import { chartTimeframeLabel, chartTfOptions } from "../../config/backtestTimeframes";
import { tradeSideWord } from "@/utils/chart/tradeAnnotations";
import { resolvePatternOverlay } from "./patternOverlays";
import { canonicalExitLabel } from "./edgeAnalytics";
import { PATTERN_SERIES_COLORS } from "@/config/patterns";

export interface TradeLegendItem {
  key: string;
  marker: string;
  color: string;
  label: string;
}

/**
 * Build the compact "what the markers mean" legend for the all-trades chart.
 * Only includes sides/exit reasons actually present in the current symbol's
 * trades so a short-only pattern strategy stays concise.
 */
export function buildTradeLegend(
  trades: { side?: string | null; exit_reason?: string | null }[],
): TradeLegendItem[] {
  const sides = new Set<"LONG" | "SHORT">();
  const exitReasons = new Map<string, string>();
  for (const trade of trades) {
    sides.add(tradeSideWord(trade.side ?? undefined));
    const raw = (trade.exit_reason || "").trim().toUpperCase();
    // The TP/SL family split is the shared canonical classifier's rule, not a
    // second prefix test here; everything else keeps its raw label.
    const family = canonicalExitLabel(raw);
    if (family === "TP") {
      if (!exitReasons.has("TP")) exitReasons.set("TP", palette.TV_EXIT_TP);
    } else if (family === "SL") {
      if (!exitReasons.has("SL")) exitReasons.set("SL", palette.TV_EXIT_SL);
    } else {
      const reason = raw || "EXIT";
      if (!exitReasons.has(reason)) exitReasons.set(reason, palette.TV_EXIT_OTHER);
    }
  }
  const out: TradeLegendItem[] = [];
  if (sides.has("LONG")) {
    out.push({ key: "entry-long", marker: "▲", color: palette.TV_ENTRY_BUY, label: "Long entry" });
  }
  if (sides.has("SHORT")) {
    out.push({ key: "entry-short", marker: "▼", color: palette.TV_ENTRY_SELL, label: "Short entry" });
  }
  for (const [reason, color] of exitReasons) {
    out.push({ key: `exit-${reason.toLowerCase()}`, marker: "●", color, label: `Exit ${reason}` });
  }
  return out;
}
export interface BacktestChartTabsProps {
  symbols: string[];
  selectedSymbol: string | null;
  onSymbolSelect: (symbol: string) => void;
  zoomValue: string;
  onZoomChange: (value: string) => void;
  chartDataMap: Map<string, SymbolChartData>;
  chartLoading?: boolean;
  onTradeClick?: (tradeId: number) => void;
  holidays?: MarketHoliday[];
  selectedTf: string | null;
  onTfChange: (tf: string | null) => void;
  /** Active strategy id — forwarded to BacktestChart for the RSI-pane gate. */
  strategyId?: string | null;
  /** Trade whose captured pattern geometry is overlaid on the all-trades chart. */
  patternTradeId?: number | null;
  /** Selected trade whose OR/pivot lines and marker are highlighted on the chart. */
  highlightedTradeId?: number | null;
}

const ZOOM_OPTIONS = [
  { value: "all", label: "All" },
  { value: "30d", label: "30D" },
  { value: "7d", label: "7D" },
  { value: "1d", label: "1D" },
];

function numericTradeId(overlay: { trade_id?: number | null } | null): number | null {
  const id = overlay?.trade_id;
  return typeof id === "number" && Number.isFinite(id) ? id : null;
}

/**
 * Symbol-picker button, styled like the old tab strip. It is a toggle group,
 * not a tablist: the chart below is not owned by a tabpanel, so role="tab"
 * without aria-controls was a broken promise (and roving tabindex made the
 * strip unreachable whenever no symbol was selected). Plain buttons keep every
 * symbol in the tab order and aria-pressed carries the selection.
 */
function symbolButtonClass(active: boolean): string {
  return [
    "inline-flex min-h-[30px] cursor-pointer items-center justify-center gap-1.5 border-b-2 px-3",
    "text-ui-micro font-medium leading-none tracking-[0.02em] transition-colors",
    FOCUS_RING,
    active
      ? `${selectedPaint()} ${selectedEdge(undefined, "strong")} font-semibold`
      : "border-transparent text-fin-text-muted hover:bg-fin-surface-alt hover:text-fin-text",
  ].join(" ");
}

export function BacktestChartTabs(props: BacktestChartTabsProps) {
  if (props.symbols.length === 0) {
    return (
      <Center
        id="chart-container"
        data-testid="chart-container"
        className="h-full flex-col gap-1 rounded-fin bg-fin-surface"
      >
        <Text c="dimmed">No symbols to chart</Text>
        <Text size="xs" c="dimmed">Run a backtest to populate the chart tabs.</Text>
      </Center>
    );
  }

  // A plain `const sym = props.selectedSymbol` would freeze the value at mount.
  // The store starts with `selectedChartSymbol: null` and only fills it in once
  // results arrive (BacktestPage), so a snapshot read renders the placeholder
  // forever — the tab strip reads the prop reactively and shows the symbol
  // selected while the chart below still says "Select a symbol".
  const sym = () => props.selectedSymbol;
  const currentChartData = () => {
    const s = sym();
    return s ? (props.chartDataMap.get(s) ?? null) : null;
  };
  const activeTfLabel = () => chartTimeframeLabel(currentChartData(), props.selectedTf);
  const tfOptions = () => chartTfOptions(currentChartData());
  const legendItems = createMemo(() => {
    const cd = currentChartData();
    if (!cd) return [];
    const exitReasonById = new Map<number, string | null>();
    for (const t of cd.trades) {
      if (t.type === "exit") exitReasonById.set(t.trade_id, t.trade.exit_reason ?? null);
    }
    const rows: { side?: string | null; exit_reason?: string | null }[] = [];
    for (const t of cd.trades) {
      if (t.type !== "entry") continue;
      rows.push({
        side: t.trade.side,
        exit_reason: t.trade.exit_reason ?? exitReasonById.get(t.trade_id) ?? null,
      });
    }
    return buildTradeLegend(rows);
  });
  const activePatternOverlay = createMemo(() =>
    resolvePatternOverlay(currentChartData()?.pattern_overlays, props.patternTradeId),
  );
  const activePatternLabel = createMemo(() => {
    const overlay = activePatternOverlay();
    if (!overlay) return "";
    const names = [
      ...new Set(
        (overlay.patterns ?? [])
          .map((p) => p.pattern_name || p.pattern_id)
          .filter((name): name is string => Boolean(name)),
      ),
    ];
    if (!names.length) return "";
    const tradeId = numericTradeId(overlay);
    return tradeId == null ? names.join(" + ") : `#${tradeId} ${names.join(" + ")}`;
  });
  const activePatternTitle = createMemo(() => {
    const label = activePatternLabel();
    if (!label) return "";
    return numericTradeId(activePatternOverlay()) == null
      ? `Pattern overlay: ${label}`
      : `Pattern overlay: trade ${label}`;
  });

  return (
    <Box
      id="chart-container"
      data-testid="chart-container"
      h="100%"
      style={{ display: "flex", "flex-direction": "column", "min-height": 0, "min-width": 0, overflow: "hidden" }}
    >
      <Box
        flex="0 0 auto"
        data-testid="chart-tabs-header"
        style={{
          "background-color": palette.SURFACE,
          "border-bottom": `1px solid ${palette.BORDER}`,
        }}
      >
        <Box className="flex items-center justify-between gap-2 px-2 py-2">
          <Box className="flex min-w-0 flex-1 items-center justify-start overflow-x-auto">
            <div
              role="group"
              aria-label="Chart symbol"
              data-testid="chart-tabs"
              className="flex flex-nowrap items-stretch justify-start"
            >
              <For each={props.symbols}>{(symbol) => {
                const active = () => symbol === sym();
                return (
                  <button
                    type="button"
                    data-testid={`chart-tab-${symbol}`}
                    aria-pressed={active() ? "true" : "false"}
                    onClick={() => props.onSymbolSelect(symbol)}
                    className={symbolButtonClass(active())}
                  >
                    <span>{symbol}</span>
                    {/* The timeframe is one global control (the select beside
                        the tabs), so the badge is the same resolved label on
                        every tab: showing it only on the active tab implied a
                        per-symbol timeframe. The per-symbol testid stays. */}
                    <span
                      data-testid={`chart-tab-tf-${symbol}`}
                      className="ml-2 font-mono text-ui-micro font-semibold leading-none text-fin-text-muted"
                    >
                      {activeTfLabel()}
                    </span>
                  </button>
                );
              }}</For>
            </div>
          </Box>

          <Show when={activePatternLabel()}>
            <span
              data-testid="chart-pattern-overlay-label"
              title={activePatternTitle()}
              class="hidden shrink-0 items-center gap-1 whitespace-nowrap font-mono text-ui-micro min-[1360px]:inline-flex"
              style={{ color: palette.TEXT_MUTED }}
            >
              <span
                aria-hidden="true"
                style={{
                  width: "12px",
                  height: "2px",
                  "background-color": PATTERN_SERIES_COLORS[0] ?? palette.PRIMARY,
                  display: "inline-block",
                }}
              />
              {activePatternLabel()}
            </span>
          </Show>

          <Show when={legendItems().length > 0}>
            <div
              role="group"
              data-testid="chart-trade-legend"
              aria-label="Trade marker legend"
              class="hidden shrink-0 items-center gap-2 overflow-hidden whitespace-nowrap border-r border-fin-border pr-2 font-mono text-ui-micro min-[1360px]:flex"
            >
              <For each={legendItems()}>{(item) => (
                <span
                  data-testid={`chart-legend-${item.key}`}
                  class="inline-flex items-center gap-1"
                  style={{ color: palette.TEXT_MUTED }}
                >
                  <span
                    aria-hidden="true"
                    class="text-ui-micro leading-none"
                    style={{ color: item.color }}
                  >
                    {item.marker}
                  </span>
                  {item.label}
                </span>
              )}</For>
            </div>
          </Show>

          <Group gap={8} align="center" className="flex flex-shrink-0 items-center">
            {/* Visual captions only: each select already carries its
                accessible name ("Chart timeframe" / "Chart zoom range"), so a
                second spoken "TF"/"Zoom" is redundant. Kept in the DOM because
                tests pin both captions. */}
            <Text
              size="xs"
              c="dimmed"
              className="whitespace-nowrap font-mono text-ui-micro"
              data-testid="chart-tf-caption"
              aria-hidden="true"
            >
              TF
            </Text>
            {/* flex-none + min-w floor: as bare flex items the selects shrink below
                their declared w (w only sets the root width), clipping "Native (1D)".
                No clearable here: its × button sits inside the select's adornments
                row and ate 32px, leaving the native select narrower than its root.
                "Native (tf)" is itself the cleared state. */}
            <Select
              data-testid="chart-tf-select"
              aria-label="Chart timeframe"
              className="flex-none min-w-[132px]"
              value={props.selectedTf ?? ""}
              onChange={(value) => props.onTfChange(value)}
              data={tfOptions()}
              w={132}
              size="sm"
            />
            <Text
              size="xs"
              c="dimmed"
              className="whitespace-nowrap font-mono text-ui-micro"
              data-testid="chart-zoom-caption"
              aria-hidden="true"
            >
              Zoom
            </Text>
            <Select
              id="chart-zoom-select"
              aria-label="Chart zoom range"
              className="flex-none min-w-[80px]"
              value={props.zoomValue}
              onChange={(value) => value && props.onZoomChange(value)}
              data={ZOOM_OPTIONS}
              data-testid="chart-zoom-select"
              w={80}
              size="sm"
            />
          </Group>
        </Box>
      </Box>

      <Box
        flex={1}
        data-testid="chart-tabs-content"
        style={{ "min-height": 0, "min-width": 0, position: "relative", overflow: "hidden" }}
      >
        {sym() ? (
          <BacktestChart
            symbol={props.selectedSymbol!}
            strategyId={props.strategyId}
            chartData={currentChartData()}
            isLoading={props.chartLoading}
            onTradeClick={props.onTradeClick}
            holidays={props.holidays}
            zoomValue={props.zoomValue}
            patternTradeId={props.patternTradeId}
            highlightedTradeId={props.highlightedTradeId}
          />
        ) : (
          <Center
            data-testid="chart-placeholder"
            className="h-full rounded-fin bg-fin-surface"
          >
            <Text c="dimmed">Select a symbol above</Text>
          </Center>
        )}
      </Box>
    </Box>
  );
}
