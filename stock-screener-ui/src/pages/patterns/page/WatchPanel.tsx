import { Show } from "solid-js";
import { Box, Tabs, Text } from "@/ui";
import { WatchView } from "@/components/patterns/WatchView";
import { PATTERNS_USA_GUIDANCE, type PatternsPageModel } from "./usePatternsPage";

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
};

/** Watch tab shell. */
export function WatchPanel(props: { model: WatchPanelModel }) {
  const m = props.model;
  return (
    <Tabs.Panel
      value="watch"
      data-testid="patterns-panel-watch"
      className="flex flex-1 min-h-0 flex-col overflow-hidden"
      style={{ "padding-top": 0, "padding-bottom": 0 }}
    >
      <Show
        when={m.usaUnavailable?.()}
        fallback={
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
          />
        }
      >
        <Box
          data-testid="patterns-usa-unavailable"
          className="flex flex-col items-center justify-center gap-2 rounded-fin border border-dashed border-fin-border bg-fin-surface px-2 py-4 text-center"
        >
          <Text size="sm" c="dimmed">
            {PATTERNS_USA_GUIDANCE}
          </Text>
        </Box>
      </Show>
    </Tabs.Panel>
  );
}
