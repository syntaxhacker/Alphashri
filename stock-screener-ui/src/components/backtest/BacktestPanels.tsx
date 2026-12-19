import { createEffect, createMemo, createSignal, createUniqueId, on, onCleanup, Show } from "solid-js";
import { Tabs, Box, Flex, Loader, Stack, Text } from "@/ui";
import * as palette from "@/ui/palette";
import { IconTable, IconHistory } from "@/components/common/Icons";
import {
  BacktestSummary,
  BacktestResultsTable,
  BacktestProgress,
  BacktestHistory,
} from ".";

interface BacktestLeftPanelProps {
  activeTab: string | null;
  setActiveTab: (tab: string | null) => void;
  isRunning: boolean;
  progress: { current: number; total: number; message: string };
  results: any[] | null;
  totals: any;
  selectedChartSymbol: string | null;
  sortedResults: any[];
  resultsSortColumn: string;
  resultsSortDirection: "asc" | "desc";
  onRowClick: (symbol: string) => void;
  onSort: (column: string) => void;
}

/** Receipt for a completed zero-trade run whose payload carried no totals. */
const ZERO_TOTALS = {
  net_pnl: 0,
  gross_pnl: 0,
  total_costs: 0,
  win_rate: 0,
  trades: 0,
  pf: 0,
  expectancy: null,
  max_drawdown: null,
  sharpe_ratio: null,
};

interface ScrollCue {
  overflowing: () => boolean;
  atEnd: () => boolean;
  setRef: (node: HTMLElement) => void;
}

/**
 * A cut row must not look like the end of the list. Measures the scrollport and
 * keeps a cue visible until it is scrolled to the end; the content child is
 * observed too so an expanded "More stats" grid re-measures without a scroll.
 */
function createScrollCue(): ScrollCue {
  const [node, setNode] = createSignal<HTMLElement>();
  const [overflowing, setOverflowing] = createSignal(false);
  const [atEnd, setAtEnd] = createSignal(false);

  createEffect(() => {
    const element = node();
    if (!element) return;
    const measure = () => {
      const max = element.scrollHeight - element.clientHeight;
      const overflow = max > 2;
      setOverflowing(overflow);
      setAtEnd(!overflow || element.scrollTop >= max - 2);
    };
    element.addEventListener("scroll", measure, { passive: true });
    const resize = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
    resize?.observe(element);
    const content = element.firstElementChild;
    if (content) resize?.observe(content);
    measure();
    onCleanup(() => {
      element.removeEventListener("scroll", measure);
      resize?.disconnect();
    });
  });

  return { overflowing, atEnd, setRef: setNode };
}

export interface RunProgressLike {
  current: number;
  total: number;
  message: string;
}

/**
 * Progress surface for a run. The backend reports one unit per symbol, so a
 * single-symbol run has no intermediate value: a "0/1" counter just sits at
 * zero until the run ends. Show an indeterminate message for it, and keep the
 * real counter for multi-symbol runs (fed by progress polling in the page).
 */
export function BacktestRunProgress(props: { progress: RunProgressLike }) {
  const indeterminate = () => props.progress.total <= 1;
  const message = () => {
    const msg = props.progress.message;
    return !msg || msg === "Starting..." ? "Running backtest…" : msg;
  };
  return (
    <Show
      when={!indeterminate()}
      fallback={
        <Stack
          className="backtest-progress gap-2 p-2 rounded-fin border border-fin-border bg-fin-surface shadow-lg"
          spacing={1}
          style={{ "min-width": "280px" }}
          data-testid="progress-container"
        >
          <Stack direction="row" align="center" spacing={1}>
            <Loader size="lg" data-testid="progress-spinner" />
            <Text size="xs" fw={600}>Running...</Text>
          </Stack>
          <Text size="xs" c="dimmed" ta="center" data-testid="progress-message">
            {message()}
          </Text>
        </Stack>
      }
    >
      <BacktestProgress progress={props.progress} />
    </Show>
  );
}

export function BacktestLeftPanel(props: BacktestLeftPanelProps) {
  const summaryTotals = () => props.totals ?? ZERO_TOTALS;
  const resultsCue = createScrollCue();
  // A single null-safe read of `results`. The JSX branches on this memo, so a
  // reset (rows -> null) can never evaluate `.length` on null in a stale branch.
  const resultsState = createMemo<"none" | "empty" | "rows">(() => {
    const results = props.results;
    if (results === null) return "none";
    return results.length === 0 ? "empty" : "rows";
  });
  const uid = createUniqueId();
  const tabId = (value: string) => `backtest-${uid}-tab-${value}`;
  const panelId = (value: string) => `backtest-${uid}-panel-${value}`;

  const focusActiveTab = (tab: string | null) => {
    if (!tab || typeof document === "undefined") return;
    const scope = document.querySelector('[data-testid="backtest-left-panel"]');
    scope?.querySelector<HTMLElement>(`[data-testid="backtest-tab-${tab}"]`)?.focus();
  };

  // Closing a panel (History "Load" switches to Results) removes the focused
  // control; without this the browser drops focus to <body> and the tab order
  // restarts. Only restore when focus was actually lost.
  createEffect(
    on(
      () => props.activeTab,
      (tab) => {
        if (typeof document === "undefined") return;
        const focused = document.activeElement as HTMLElement | null;
        if (focused && focused !== document.body && focused.isConnected) return;
        focusActiveTab(tab);
      },
      { defer: true },
    ),
  );

  return (
    <Tabs
      value={props.activeTab}
      onChange={props.setActiveTab}
      data-testid="backtest-left-panel"
      className="flex h-full min-h-0 flex-col overflow-hidden"
    >
      <Box className="shrink-0 w-full px-2 pt-2 pb-1">
        <Tabs.List
          {...({ "aria-label": "Backtest results and history" } as Record<string, unknown>)}
          data-testid="backtest-left-tabs"
          className="w-full"
        >
          <Tabs.Tab value="results" id={tabId("results")} {...({ "aria-controls": props.activeTab === "results" ? panelId("results") : null } as Record<string, unknown>)} data-testid="backtest-tab-results" className="flex-1" leftSection={<IconTable size={14} />}>
            Results
          </Tabs.Tab>
          <Tabs.Tab value="history" id={tabId("history")} {...({ "aria-controls": props.activeTab === "history" ? panelId("history") : null } as Record<string, unknown>)} data-testid="backtest-tab-history" className="flex-1" leftSection={<IconHistory size={14} />}>
            History
          </Tabs.Tab>
        </Tabs.List>
      </Box>

      {/* Explicit ids keep each tab's aria-controls pointing at a panel that
          is actually rendered; Tabs otherwise registers panels that are not. */}
      <Tabs.Panel
        value="results"
        id={panelId("results")}
        {...({ "aria-labelledby": tabId("results") } as Record<string, unknown>)}
        data-testid="backtest-panel-results"
        className="backtest-results-panel min-h-0 min-w-0 overflow-hidden flex flex-col"
        style={{ flex: 1, "min-height": 0 }}
      >
        <div
          ref={resultsCue.setRef}
          role="region"
          aria-label="Backtest results"
          tabIndex={0}
          data-testid="backtest-results-region"
          className="backtest-results-region relative min-h-0 min-w-0"
          style={{ flex: "1 1 auto", "min-height": 0, "overflow-x": "hidden", "overflow-y": "auto" }}
        >
          <div className="backtest-results-scroll-content min-h-full min-w-0">
            {props.isRunning ? (
              <Box data-testid="backtest-running" className="flex items-center justify-center p-2" style={{ display: "flex", "align-items": "center", "justify-content": "center", padding: "16px" }}>
                <BacktestRunProgress
                  progress={{
                    current: props.progress.current,
                    total: props.progress.total,
                    message: props.progress.message,
                  }}
                />
              </Box>
            ) : resultsState() === "none" ? (
              <Box
                className="flex items-center justify-center min-h-[120px]"
                style={{
                  display: "flex",
                  "align-items": "center",
                  "justify-content": "center",
                  "min-height": "120px",
                  color: palette.TEXT_MUTED,
                }}
                data-testid="results-empty"
              >
                No results yet. Run a backtest.
              </Box>
            ) : resultsState() === "empty" ? (
              <Flex
                direction="column"
                gap="xs"
                className="backtest-results-content min-h-0 gap-2"
                style={{ "min-height": "100%", gap: "8px" }}
              >
                <Box data-testid="backtest-summary-wrap" className="shrink-0 flex items-center" style={{ flex: "0 0 auto", display: "flex", "align-items": "center" }}>
                  <BacktestSummary totals={summaryTotals()} />
                </Box>
                <Box
                  className="flex flex-1 items-center justify-center px-2 py-2 text-center"
                  style={{ flex: "1 1 auto", "min-height": "72px", color: palette.TEXT_MUTED, display: "flex", "align-items": "center", "justify-content": "center", "overflow-wrap": "anywhere" }}
                  data-testid="results-no-trades"
                >
                  No trades matched this run.
                </Box>
              </Flex>
            ) : (
              <Flex
                direction="column"
                gap="xs"
                className="backtest-results-content min-h-0 gap-2"
                style={{ "min-height": "100%", gap: "8px" }}
              >
                <Box data-testid="backtest-summary-wrap" className="shrink-0 flex items-center" style={{ flex: "0 0 auto", display: "flex", "align-items": "center" }}>
                  <BacktestSummary totals={props.totals} />
                </Box>
                <Box data-testid="backtest-results-scroll" className="min-h-0 overflow-auto flex flex-col" style={{ flex: "1 1 auto", "min-height": "140px", overflow: "auto", display: "flex", "flex-direction": "column" }}>
                  <BacktestResultsTable
                    results={props.sortedResults}
                    selectedSymbol={props.selectedChartSymbol}
                    sortColumn={props.resultsSortColumn}
                    sortDirection={props.resultsSortDirection}
                    onRowClick={props.onRowClick}
                    onSort={props.onSort}
                  />
                </Box>
              </Flex>
            )}
          </div>
        </div>
        {/* Outside the scrollport: a cue pinned over the content covered the
            last visible row's cells. As a sibling strip it can never overlap. */}
        <Show when={resultsCue.overflowing() && !resultsCue.atEnd()}>
          <div
            aria-hidden="true"
            data-testid="backtest-results-scroll-cue"
            className="flex flex-shrink-0 items-center justify-end px-2 text-ui-micro"
            style={{
              height: "18px",
              "background-color": palette.SURFACE,
              color: palette.TEXT_MUTED,
            }}
          >
            More below ↓
          </div>
        </Show>
      </Tabs.Panel>

      <Tabs.Panel
        value="history"
        id={panelId("history")}
        {...({ "aria-labelledby": tabId("history") } as Record<string, unknown>)}
        data-testid="backtest-panel-history"
        className="backtest-history-panel min-h-0 min-w-0 overflow-hidden flex flex-col"
        style={{ flex: 1, "min-height": 0, "min-width": 0, display: "flex", "flex-direction": "column" }}
      >
        <div
          role="region"
          aria-label="Backtest history"
          tabIndex={0}
          data-testid="backtest-history-region"
          className="min-h-0 min-w-0"
          style={{ flex: "1 1 auto", "min-height": 0, overflow: "auto" }}
        >
          <BacktestHistory active={props.activeTab === "history"} onLoad={() => props.setActiveTab("results")} />
        </div>
      </Tabs.Panel>
    </Tabs>
  );
}
