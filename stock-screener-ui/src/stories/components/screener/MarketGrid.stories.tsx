import type { Meta, StoryObj } from "@storybook/html-vite";
import { onCleanup } from "solid-js";
import { Box } from "@/ui";
import { MarketGrid } from "@/components/market/MarketScreenerPanel";
import { buildMarketColumns } from "@/components/market/marketColumns";
import { applyMarketNarrowLayout, narrowMarketColumns } from "@/components/market/marketNarrowLayout";
import type { MarketRow } from "@/types/marketScreener";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";

const SNAPSHOT_LABEL = "frozen market rows · 2026-11-20 IST · rows via props, no snapshot fetch";

/**
 * MarketGrid hydrates sort/column prefs from the saved-config store on mount.
 * The story answers only that endpoint with default empty prefs (same boundary
 * stub as ScreenerTable.stories.tsx); market rows themselves are props.
 */
function stubSavedConfigFetch(): () => void {
  const original = window.fetch;
  const stub: typeof fetch = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (!url.includes("/api/user-configs/")) return original(input, init);
    const scope = decodeURIComponent(url.split("/api/user-configs/")[1] ?? "");
    const method = (init?.method ?? "GET").toUpperCase();
    if (method === "PUT") {
      try {
        const body = JSON.parse(String(init?.body ?? "{}")) as { config?: unknown };
        return Promise.resolve(
          new Response(
            JSON.stringify({ scope, version: 1, saved: true, updated_at: "2026-11-20T15:30:00Z", config: body.config ?? { sorting: [], order: [], hidden: [] } }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      } catch {
        return Promise.resolve(
          new Response(
            JSON.stringify({ scope, version: 1, saved: false, updated_at: null, config: { sorting: [], order: [], hidden: [] } }),
            { status: 200, headers: { "Content-Type": "application/json" } },
          ),
        );
      }
    }
    return Promise.resolve(
      new Response(
        JSON.stringify({ scope, version: 1, saved: false, updated_at: null, config: { sorting: [], order: [], hidden: [] } }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      ),
    );
  };
  window.fetch = stub;
  return () => {
    window.fetch = original;
  };
}

function gridStory(children: () => import("solid-js").JSX.Element) {
  const restore = stubSavedConfigFetch();
  return solidStory(() => {
    onCleanup(restore);
    return children();
  });
}

function GridFrame(props: { children: import("solid-js").JSX.Element }) {
  return (
    <Box style={{ height: "380px", "min-height": 0, display: "flex", "flex-direction": "column" }}>
      {props.children}
    </Box>
  );
}

const noop = () => undefined;

// Rows mirror MarketGrid.narrow.test.tsx's fixture (subset cast), plus two peers.
const ROWS: MarketRow[] = [
  {
    symbol: "RELIANCE",
    name: "Reliance Industries",
    sector: "Energy",
    exchange: "NSE",
    close: 1412.5,
    change: 1.2,
    relativeVolume: 1.8,
    marketCapCr: 1900000,
    capTier: "large",
    rsi: 62,
    adx: 28,
    pos52w: 0.82,
    fno: true,
    etf: false,
  } as MarketRow,
  {
    symbol: "TCS",
    name: "Tata Consultancy Services",
    sector: "Technology",
    exchange: "NSE",
    close: 3410.75,
    change: -0.44,
    relativeVolume: 0.9,
    marketCapCr: 1230000,
    capTier: "large",
    rsi: 48,
    adx: 19,
    pos52w: 0.41,
    fno: true,
    etf: false,
  } as MarketRow,
  {
    symbol: "INFY",
    name: "Infosys",
    sector: "Technology",
    exchange: "NSE",
    close: 1528.2,
    change: 0.86,
    relativeVolume: 1.3,
    marketCapCr: 630000,
    capTier: "large",
    rsi: 57,
    adx: 24,
    pos52w: 0.66,
    fno: true,
    etf: false,
  } as MarketRow,
];

const meta: Meta = {
  title: "App/Screener/Market Grid",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "MarketGrid, the presentational grid exported from src/components/market/" +
          "MarketScreenerPanel.tsx: an isolated memo boundary that renders TanStackTable over " +
          "props-supplied rows/columns, owns the narrow sticky-symbol CSS, and switches its " +
          "empty read between 'No market data' and 'No rows match the current filters' (+ Reset " +
          "filters) via hasActiveFilters. The panel that feeds it is excluded: it owns the " +
          "snapshot fetch, router navigation and saved filter config — see Coverage Notes. " +
          "Columns come from the real buildMarketColumns builder; row clicks are no-ops.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const GridWide: Story = {
  name: "MarketGrid · wide 1000px",
  parameters: {
    docs: {
      description: {
        story:
          "Full market column set at the 1000px minimum width with DAY % headers; the default " +
          "sort keeps the given row order until the user sorts.",
      },
    },
  },
  render: () =>
    gridStory(() => (
      <DemoStack width={1024}>
        <DemoPanel title="Market grid · wide" detail={SNAPSHOT_LABEL} testId="story-market-grid-wide-frame">
          <GridFrame>
            <MarketGrid
              data={ROWS}
              columns={buildMarketColumns()}
              narrow={false}
              hasActiveFilters={false}
              onResetFilters={noop}
              onRowClick={noop}
              getRowStyle={() => undefined}
              getRowTestId={(r) => `market-row-${r.symbol}`}
            />
          </GridFrame>
        </DemoPanel>
      </DemoStack>
    )),
};

export const GridNarrow: Story = {
  name: "MarketGrid · narrow 358px primary",
  parameters: {
    docs: {
      description: {
        story:
          "narrow=true with the narrow column builder: SYMBOL/LTP/CHG%/SECTOR fit the first " +
          "358px and the symbol column stays pinned while the table scrolls under it.",
      },
    },
  },
  render: () =>
    gridStory(() => (
      <DemoStack width={1024}>
        <DemoPanel title="Market grid · narrow" detail={SNAPSHOT_LABEL} testId="story-market-grid-narrow-frame">
          <Box style={{ width: "390px", "max-width": "100%" }}>
            <GridFrame>
              <MarketGrid
                data={ROWS}
                columns={applyMarketNarrowLayout(narrowMarketColumns(buildMarketColumns({ narrow: true })))}
                narrow={true}
                hasActiveFilters={false}
                onResetFilters={noop}
                onRowClick={noop}
                getRowStyle={() => undefined}
                getRowTestId={(r) => `market-row-${r.symbol}`}
              />
            </GridFrame>
          </Box>
        </DemoPanel>
      </DemoStack>
    )),
};

export const GridEmptyFiltered: Story = {
  name: "MarketGrid · empty with active filters",
  parameters: {
    docs: {
      description: {
        story:
          "No rows plus hasActiveFilters swaps the empty copy and offers Reset filters. With no " +
          "active filters the same empty grid reads 'No market data' with no action.",
      },
    },
  },
  render: () =>
    gridStory(() => (
      <DemoStack width={1024}>
        <DemoPanel title="Market grid · filtered empty" detail={SNAPSHOT_LABEL} testId="story-market-grid-empty-frame">
          <GridFrame>
            <MarketGrid
              data={[]}
              columns={buildMarketColumns()}
              narrow={false}
              hasActiveFilters={true}
              onResetFilters={noop}
              onRowClick={noop}
              getRowStyle={() => undefined}
              getRowTestId={(r) => `market-row-${r.symbol}`}
            />
          </GridFrame>
        </DemoPanel>
      </DemoStack>
    )),
};
