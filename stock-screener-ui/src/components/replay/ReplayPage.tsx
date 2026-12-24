import { createEffect, onCleanup, Show } from "solid-js";
import { useReplayState } from "./useReplayState";
import { ReplayConfigBar } from "./ReplayConfig";
import { ReplayStats } from "./ReplayStats";
import { ReplayMainView } from "./ReplayMainView";
import { ReplayPositions } from "./ReplayPositions";
import { ReplaySummaryPanel } from "./ReplaySummary";
import { Text, Box } from "@/ui";
import type { ReplayTrade } from "../../types/replay";
type ReplayStateHandle = ReturnType<typeof useReplayState>;
type ChartRef = { zoomToTrade: (entryTime: string, exitTime: string) => void } | null;

/**
 * Deferred zoom work must not outlive the page: keep every pending timer in a
 * set and clear the whole set on dispose so a late callback can't touch a
 * disposed chart handle.
 */
function useDisposableTimeout() {
  const timers = new Set<ReturnType<typeof setTimeout>>();
  onCleanup(() => {
    for (const timer of timers) clearTimeout(timer);
    timers.clear();
  });
  return (callback: () => void, ms: number) => {
    const timer = setTimeout(() => {
      timers.delete(timer);
      callback();
    }, ms);
    timers.add(timer);
  };
}

function ReplayPageContent(
  props: {
    handle: ReplayStateHandle;
    chartRef: { current: ChartRef };
    onTradeClick: (trade: ReplayTrade) => void;
  },
) {
  const state = () => props.handle.state();
  const handleTradeClick = props.onTradeClick;
  const scheduleTimeout = useDisposableTimeout();

  return (
    <Box
      className="flex h-full min-h-0 w-full flex-col overflow-hidden bg-fin-bg"
      data-testid="replay-page"
    >
      {/* One chrome band: page identity and every replay control on the same line. */}
      <div
        data-testid="replay-toolbar"
        className="flex min-h-8 flex-none items-start gap-2 overflow-hidden border-b border-fin-border-subtle px-2"
      >
        <div className="flex h-[30px] min-w-0 flex-none items-center gap-2">
          <Text size="sm" fw={700} className="flex-none whitespace-nowrap">
            Replay Trading Day
          </Text>
          <Text size="sm" c="dimmed" className="hidden min-w-0 truncate 2xl:block">
            Simulate paper trading using historical candles
          </Text>
        </div>
        <ReplayConfigBar
          config={state().config}
          isRunning={state().isRunning}
          retryAfterMs={state().retryAfterMs ?? null}
          setConfig={props.handle.setConfig}
          startReplay={props.handle.startReplay}
          stopReplay={props.handle.stopReplay}
          reset={props.handle.reset}
        />
      </div>
      <Box flex="0 0 auto" px="sm" py="xs">
        <ReplayStats
          trades={state().trades}
          summary={state().summary}
          progress={state().progress}
          totalCandles={state().totalCandles}
          isRunning={state().isRunning}
        />
      </Box>
      <Show when={state().openPositions.length > 0}>
        <Box data-testid="replay-positions-wrap" flex="0 0 auto" px="sm" py="xs" className="max-h-[180px] overflow-auto">
          <ReplayPositions positions={state().openPositions} />
        </Box>
      </Show>
      <Box data-testid="replay-main" flex="1" mih={0} miw={0} px="sm" py="xs" className="flex flex-col overflow-hidden">
        <ReplayMainView
          candlesBySymbol={state().candlesBySymbol}
          trades={state().trades}
          orLevels={state().orLevels}
          pivotLevels={state().pivotLevels}
          high52wLevels={state().high52wLevels}
          emaData={state().emaData}
          selectedSymbol={state().selectedSymbol}
          setSelectedSymbol={props.handle.setSelectedSymbol}
          chartOptions={state().chartOptions}
          setChartOptions={props.handle.setChartOptions}
          highlightedTradeId={state().highlightedTradeId}
          strategyFilter={state().strategyFilter}
          setStrategyFilter={(filter) => props.handle.setStrategyFilter(filter ?? "ALL")}
          isRunning={state().isRunning}
          chartRef={props.chartRef}
          onTradeClick={(tradeId) => {
            const trade = state().trades.find((t: ReplayTrade) => t.id === tradeId);
            if (trade) {
              props.handle.setHighlightedTrade(tradeId);
              scheduleTimeout(() => props.chartRef.current?.zoomToTrade(trade.entry_time, trade.exit_time), 100);
            }
          }}
          onTradeRowClick={handleTradeClick}
        />
      </Box>
      <Show when={state().summary}>
        {(summary) => (
          <Box data-testid="replay-summary-wrap" flex="0 0 auto" px="sm" py="xs" className="max-h-[180px] overflow-auto border-t border-fin-border-subtle">
            <ReplaySummaryPanel summary={summary()} />
          </Box>
        )}
      </Show>
    </Box>
  );
}

export function ReplayPage() {
  const replay = useReplayState();
  const chartRef: { current: ChartRef } = { current: null };
  const scheduleTimeout = useDisposableTimeout();

  const handleTradeClick = (trade: ReplayTrade) => {
    replay.setSelectedSymbol(trade.symbol);
    replay.setHighlightedTrade(trade.id);
    scheduleTimeout(() => {
      chartRef.current?.zoomToTrade(trade.entry_time, trade.exit_time);
    }, 200);
  };

  createEffect(() => {
    const s = replay.state();
    if (!s.isRunning && s.trades.length > 0 && !s.highlightedTradeId) {
      handleTradeClick(s.trades[0]);
    }
  });

  return (
    <ReplayPageContent
      handle={replay}
      chartRef={chartRef}
      onTradeClick={handleTradeClick}
    />
  );
}
