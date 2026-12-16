import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Box, Stack, Text } from "@/ui";
import { CollapsiblePanel } from "@/components/backtest/CollapsiblePanel";
import { BacktestProgress } from "@/components/backtest/BacktestProgress";
import { BacktestResultsTable } from "@/components/backtest/BacktestResultsTable";
import { BacktestSummary } from "@/components/backtest/BacktestSummary";
import { TradeHistoryTable } from "@/components/backtest/TradeHistoryTable";
import { solidStory } from "@/stories/solidStory";
import {
  BacktestFrame,
  STORY_RAIL_WIDTH,
  STORY_RESULTS,
  STORY_TOTALS_NEGATIVE,
  STORY_TOTALS_POSITIVE,
  STORY_TRADES,
} from "./BacktestStoryFixtures";

const meta: Meta = {
  title: "App/Backtest/Results",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Frozen backtest outcomes at their real 440px rail widths: summary totals, the per-symbol results table " +
          "(columns budgeted for the 440px rail), run progress, and the per-symbol trade table. Sort/row handlers " +
          "are local signals; nothing re-runs a backtest. The Edge AI panel has its own group (\"Edge Panel\").",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const SummaryPositive: Story = {
  name: "Loaded · summary, positive totals",
  parameters: {
    docs: {
      description: {
        story: "The coherent frozen run totals: net +₹16,800 over 83 trades, 57.8% win rate, PF 1.6 (BacktestStoryFixtures).",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <BacktestFrame width={STORY_RAIL_WIDTH}>
        <BacktestSummary totals={STORY_TOTALS_POSITIVE} />
      </BacktestFrame>
    )),
};

export const SummaryNegative: Story = {
  name: "Loaded · summary, negative totals",
  parameters: {
    docs: {
      description: {
        story: "A losing run keeps the loss tone: net −₹6,000 over 18 trades at a 27.8% win rate.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <BacktestFrame width={STORY_RAIL_WIDTH}>
        <BacktestSummary totals={STORY_TOTALS_NEGATIVE} />
      </BacktestFrame>
    )),
};

export const SummarySkippedStocks: Story = {
  name: "Loaded · summary with skipped symbols strip",
  parameters: {
    docs: {
      description: {
        story:
          "Partial-failure run: the totals strip names the symbols the engine skipped and why (no data / fetch " +
          "timeout) — the summary-skipped line from BacktestSummary's skippedStocks prop.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <BacktestFrame width={STORY_RAIL_WIDTH}>
        <BacktestSummary
          totals={STORY_TOTALS_POSITIVE}
          skippedStocks={[
            { symbol: "SUZLON", error: "No data" },
            { symbol: "IDEA", error: "fetch failed" },
          ]}
        />
      </BacktestFrame>
    )),
};

export const SummaryEmpty: Story = {
  name: "Empty · summary with null totals renders nothing",
  parameters: {
    docs: {
      description: {
        story:
          "Null totals render no component output at all; the bordered box and caption are story framing so the " +
          "empty state is reviewable instead of a blank canvas.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <BacktestFrame width={STORY_RAIL_WIDTH}>
        <Stack gap="sm">
          <Box className="rounded-fin border border-fin-border p-2">
            <BacktestSummary totals={null} />
            <Text size="xs" c="dimmed">(nothing rendered above this line — null totals)</Text>
          </Box>
        </Stack>
      </BacktestFrame>
    )),
};

export const ResultsTableSelected: Story = {
  name: "Interactive · results table, SBILIFE selected, sorted by net P&L",
  parameters: {
    docs: {
      description: {
        story:
          "The rail-width results table (toggle + Symbol / Net P&L / Trades / Win% / PF at 440px, the rest in the " +
          "expandable sub-row). Row clicks and header sorts are signal-driven.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [selected, setSelected] = createSignal<string | null>("SBILIFE");
      const [column, setColumn] = createSignal("net_pnl");
      const [direction, setDirection] = createSignal<"asc" | "desc">("desc");
      const sorted = () => {
        const rows = [...STORY_RESULTS];
        const dir = direction() === "asc" ? 1 : -1;
        if (column() === "net_pnl") rows.sort((a, b) => (a.net_pnl - b.net_pnl) * dir);
        if (column() === "symbol") rows.sort((a, b) => a.symbol.localeCompare(b.symbol) * dir);
        return rows;
      };
      return (
        <BacktestFrame width={STORY_RAIL_WIDTH}>
          <BacktestResultsTable
            results={sorted()}
            selectedSymbol={selected()}
            sortColumn={column()}
            sortDirection={direction()}
            onRowClick={setSelected}
            onSort={(col) => { setColumn(col); setDirection((d) => (col === column() ? (d === "asc" ? "desc" : "asc") : "asc")); }}
          />
        </BacktestFrame>
      );
    }),
};

export const ResultsTableEmpty: Story = {
  name: "Empty · results table, no rows",
  parameters: {
    docs: {
      description: {
        story: "Zero result rows at rail width: headers render, body is the table's empty surface.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <BacktestFrame width={STORY_RAIL_WIDTH}>
        <BacktestResultsTable results={[]} selectedSymbol={null} sortColumn="symbol" sortDirection="asc" onRowClick={() => undefined} onSort={() => undefined} />
      </BacktestFrame>
    )),
};

export const ProgressRunning: Story = {
  name: "Running · progress 14 of 42 symbol loads",
  parameters: {
    docs: {
      description: {
        story: "The in-flight run surface as mounted when the left panel swaps to progress: bar at 33% with the current load message.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <BacktestFrame width={STORY_RAIL_WIDTH}>
        <BacktestProgress progress={{ current: 14, total: 42, message: "Loading NETWEB candles…" }} />
      </BacktestFrame>
    )),
};

export const TradeHistoryLoaded: Story = {
  name: "Interactive · trade history, NETWEB trades at rail width",
  parameters: {
    docs: {
      description: {
        story:
          "The Trades rail panel's table at 440px: four coherent NETWEB ORB trades (TP/SL/TP/EOD with ₹2,4xx–2,5xx " +
          "prices) with the filter row and signal-driven sort.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [column, setColumn] = createSignal("entry_time");
      const [direction, setDirection] = createSignal<"asc" | "desc">("asc");
      return (
        <BacktestFrame width={STORY_RAIL_WIDTH} height={440}>
          <TradeHistoryTable
            symbol="NETWEB"
            trades={STORY_TRADES}
            sortColumn={column()}
            sortDirection={direction()}
            onSort={(col) => { setColumn(col); setDirection((d) => (col === column() ? (d === "asc" ? "desc" : "asc") : "asc")); }}
            onRowClick={() => undefined}
            onClose={() => undefined}
          />
        </BacktestFrame>
      );
    }),
};

export const TradeHistoryEmpty: Story = {
  name: "Empty · trade history, no trades for symbol",
  parameters: {
    docs: {
      description: {
        story:
          "How the app actually mounts the empty state: BacktestPage gates TradeHistoryTable behind a non-empty " +
          "trade list and shows its EmptyPanel fallback (\"No trades for NETWEB.\") in the Trades rail panel; the " +
          "table itself renders nothing for trades=[] by contract (pinned in TradeHistoryTable.test.tsx). The " +
          "bare table below the panel shows that contract directly — framing it alone was a blank box (D7).",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [open, setOpen] = createSignal(true);
      return (
        <BacktestFrame width={STORY_RAIL_WIDTH} height={420}>
          <Stack gap="md" style={{ height: "100%" }}>
            <CollapsiblePanel id="trades" title="Trades" open={open()} onToggle={() => setOpen((v) => !v)}>
              <Box className="p-4">
                <Text size="xs" c="dimmed">No trades for NETWEB.</Text>
              </Box>
            </CollapsiblePanel>
            <Text size="xs" c="dimmed">
              Bare TradeHistoryTable with trades=[] renders nothing (by contract) — the panel fallback above is the app's empty surface:
            </Text>
            <TradeHistoryTable symbol="NETWEB" trades={[]} sortColumn="entry_time" sortDirection="asc" onSort={() => undefined} onRowClick={() => undefined} onClose={() => undefined} />
          </Stack>
        </BacktestFrame>
      );
    }),
};

export const TradeHistoryFilteredOut: Story = {
  name: "Empty · trade history, every trade filtered out",
  parameters: {
    docs: {
      description: {
        story:
          "The table's own visible empty state: NETWEB's losing trade under a WIN result filter keeps the header " +
          "(\"NETWEB Trades (1)\") and reports \"No trades match the current filters.\"",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <BacktestFrame width={STORY_RAIL_WIDTH} height={360}>
        <TradeHistoryTable
          symbol="NETWEB"
          trades={STORY_TRADES.filter((t) => t.net_pnl < 0)}
          sortColumn="entry_time"
          sortDirection="asc"
          onSort={() => undefined}
          onRowClick={() => undefined}
          onClose={() => undefined}
          filters={{ side: "ALL", result: "WIN", reason: "ALL" }}
          onFiltersChange={() => undefined}
        />
      </BacktestFrame>
    )),
};
