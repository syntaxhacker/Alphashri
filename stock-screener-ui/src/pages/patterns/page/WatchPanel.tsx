import { Show } from "solid-js";
import { Box, Tabs, Text } from "@/ui";
import { WatchView } from "@/components/patterns/WatchView";
import { useLiveStatus } from "@/components/patterns/useLiveStatus";
import { PATTERNS_WATCH_INDIA_ONLY_GUIDANCE, type PatternsPageModel } from "./usePatternsPage";

export type WatchPanelModel = Pick<
  PatternsPageModel,
  | "universe"
  | "universes"
  | "setUniverse"
  | "timeframe"
  | "timeframes"
  | "setTimeframe"
  | "filters"
  | "openFromSymbol"
  | "prefetchSymbolChart"
> & {
  // Optional so existing model doubles/stories stay valid.
  usaUnavailable?: PatternsPageModel["usaUnavailable"];
  usMarketActive?: PatternsPageModel["usMarketActive"];
};

/**
 * Watch tab shell. Watch is India-only even while Scan serves the US index
 * universes, so it states that itself instead of inheriting the page guard.
 */
export function WatchPanel(props: { model: WatchPanelModel }) {
  const m = props.model;
  // The watch toolbar reports a paused seed loop with its reason and time.
  // The panel only exists after the Watch tab is opened, so this poll is
  // bounded to sessions that actually visited Watch.
  const liveStatus = useLiveStatus(() => true);
  // `usMarketActive` is the precise signal; doubles that only know the old
  // USA guard still get the (equally true) India-only notice from it.
  const indiaOnly = () => m.usMarketActive?.() ?? m.usaUnavailable?.() ?? false;
  return (
    <Tabs.Panel
      value="watch"
      keepMounted
      data-testid="patterns-panel-watch"
      className="flex flex-1 min-h-0 flex-col overflow-hidden"
      style={{ "padding-top": 0, "padding-bottom": 0 }}
    >
      <Show
        when={!indiaOnly()}
        fallback={
          <Box
            data-testid="patterns-watch-india-only"
            className="flex flex-col items-center justify-center gap-2 rounded-fin border border-dashed border-fin-border bg-fin-surface px-2 py-4 text-center"
          >
            <Text size="sm" c="dimmed">
              {PATTERNS_WATCH_INDIA_ONLY_GUIDANCE}
            </Text>
          </Box>
        }
      >
        <WatchView
          universe={m.universe()}
          timeframe={m.timeframe()}
          universes={m.universes()}
          timeframes={m.timeframes()}
          onUniverseChange={m.setUniverse}
          onTimeframeChange={m.setTimeframe}
          minBaseDays={m.filters().min_base_days}
          onOpenSymbol={m.openFromSymbol}
          onChartPrefetch={m.prefetchSymbolChart}
          liveStatus={liveStatus}
        />
      </Show>
    </Tabs.Panel>
  );
}
