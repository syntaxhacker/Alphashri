import { For } from "solid-js";
import { Tabs, Select, Text, Center, Group, Box } from "@/ui";
import { BacktestChart } from "./BacktestChart";
import type { SymbolChartData } from "../../types/backtest";
import type { MarketHoliday } from "../../types/holidays";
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
}

const ZOOM_OPTIONS = [
  { value: "all", label: "All" },
  { value: "30d", label: "30D" },
  { value: "7d", label: "7D" },
  { value: "1d", label: "1D" },
];

const TF_OPTIONS = [
  { value: "", label: "Native" },
  { value: "1", label: "1m" },
  { value: "5", label: "5m" },
  { value: "15", label: "15m" },
  { value: "30", label: "30m" },
  { value: "60", label: "1H" },
  { value: "240", label: "4H" },
  { value: "1440", label: "1D" },
  { value: "10080", label: "1W" },
  { value: "43200", label: "1M" },
];

export function BacktestChartTabs(props: BacktestChartTabsProps) {
  if (props.symbols.length === 0) {
    return (
      <Center
        id="chart-container"
        data-testid="chart-container"
        className="h-full rounded-fin bg-fin-surface"
      >
        <Text c="dimmed">Select a symbol to view chart</Text>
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

  return (
    <Box
      id="chart-container"
      data-testid="chart-container"
      h="100%"
      style={{ display: "flex", "flex-direction": "column", "min-height": 0, "min-width": 0, overflow: "hidden" }}
    >
      <Box flex="0 0 auto" data-testid="chart-tabs-header">
        <Box className="flex items-center justify-between gap-2 p-2">
          <Box className="flex items-center justify-center">
            <Tabs
              value={props.selectedSymbol}
              onChange={(value) => value && props.onSymbolSelect(value)}
              data-testid="chart-tabs"
            >
              <Tabs.List className="flex items-center justify-center gap-2">
                <For each={props.symbols}>{(symbol) => (
                  <Tabs.Tab value={symbol} data-testid={`chart-tab-${symbol}`}>
                    {symbol}
                  </Tabs.Tab>
                )}</For>
              </Tabs.List>
            </Tabs>
          </Box>

          <Group gap={8} align="center" className="flex items-center">
            {/* flex-none + min-w floor: as bare flex items the selects shrink below
                their declared w (w only sets the root width), clipping "Native".
                No clearable here: its × button sits inside the select's adornments
                row and ate 32px, leaving the native select at 72px of the 104px
                root (measured live). "Native" is itself the cleared state. */}
            <Select
              data-testid="chart-tf-select"
              aria-label="Chart timeframe"
              className="flex-none min-w-[104px]"
              value={props.selectedTf}
              onChange={(value) => props.onTfChange(value)}
              data={TF_OPTIONS}
              w={104}
              size="sm"
            />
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
            isLoading={props.chartLoading && !currentChartData()}
            onTradeClick={props.onTradeClick}
            holidays={props.holidays}
            zoomValue={props.zoomValue}
          />
        ) : (
          <Center
            data-testid="chart-placeholder"
            className="h-full rounded-fin bg-fin-surface"
          >
            <Text c="dimmed">Select a symbol</Text>
          </Center>
        )}
      </Box>
    </Box>
  );
}
