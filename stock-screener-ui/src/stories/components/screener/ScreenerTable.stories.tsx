import type { Meta, StoryObj } from "@storybook/html-vite";
import { onCleanup } from "solid-js";
import { Box, Text } from "@/ui";
import { ScreenerTable } from "@/components/screener/ScreenerTable";
import { ScreenerStockView } from "@/components/screener/ScreenerStockView";
import { ScreenerSection } from "@/components/screener/ScreenerSection";
import { ScreenerContent } from "@/components/screener/ScreenerContent";
import type { ColumnDef } from "@/components/screener/columns";
import type { Stock } from "@/types";
import { setSelectedSymbols } from "@/state";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";

const SNAPSHOT_LABEL = "frozen screener rows · 2026-11-20 IST · rows via props, no scan fetch";

/** Results stack fills the screener page content region. */
const PAGE_WIDTH = 1180;

/**
 * ScreenerTable/MarketGrid hydrate sort+column prefs from the saved-config
 * store on mount. The story answers only that one endpoint with the default
 * empty prefs envelope (writes echo back), so no request leaves the page and
 * the rows below stay prop-driven fixtures. Same boundary stub as
 * SectionManagerModal.stories.tsx.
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
        const echoed = {
          scope,
          version: 1,
          saved: true,
          updated_at: "2026-11-20T15:30:00Z",
          config: body.config ?? { sorting: [], order: [], hidden: [] },
        };
        return Promise.resolve(
          new Response(JSON.stringify(echoed), { status: 200, headers: { "Content-Type": "application/json" } }),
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

/** Table bodies are fillContainer flex chains: the canvas needs a bound height or they collapse. */
function TableFrame(props: { height: string; children: import("solid-js").JSX.Element }) {
  return (
    <Box style={{ height: props.height, "min-height": 0, display: "flex", "flex-direction": "column" }}>
      {props.children}
    </Box>
  );
}

function tableStory(children: () => import("solid-js").JSX.Element) {
  const restore = stubSavedConfigFetch();
  return solidStory(() => {
    onCleanup(restore);
    // Row checkboxes read the global selection store; start each story unselected.
    setSelectedSymbols([]);
    return children();
  });
}

// Fixture rows mirror ScreenerTable.test.tsx so story and test pin the same cells.
const RELIANCE: Stock = {
  symbol: "RELIANCE",
  score: 85,
  tv_price: 2450.5,
  upstox_price: 2451.0,
  broker_diff: 0.02,
  high_52w: 2600,
  to_52w_high: -5.76,
  recent_return_5d: 3.2,
  perf_w: 1.5,
  sector: "Energy",
  touched_52w: false,
  day_change: 1.25,
  rsi: 65.3,
  stoch_k: 72.1,
  gap_pct: 0.5,
  premarket_change: 0.8,
  impact_score: 2.5,
  market_cap_b: 185.3,
  volume_m: 12.45,
  approach_type: "fresh",
};
const TCS: Stock = { ...RELIANCE, symbol: "TCS", score: 75, sector: "Technology", approach_type: undefined };
const INFY: Stock = { ...RELIANCE, symbol: "INFY", score: 90, touched_52w: true, sector: "Technology", approach_type: "retest" };

const COLUMNS: ColumnDef[] = [
  { key: "symbol", label: "Symbol", type: "string", sortable: true },
  { key: "score", label: "Score", type: "badge", sortable: true },
  { key: "tv_price", label: "Price", type: "number", sortable: true },
  { key: "day_change", label: "Change", type: "number", sortable: true },
  { key: "sector", label: "Sector", type: "string", sortable: true },
];

const noop = () => undefined;

const meta: Meta = {
  title: "App/Screener/ScreenerTable",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The screener results stack from src/components/screener: ScreenerTable (TanStackTable " +
          "with row selection, score badges, copy/replay affordances), ScreenerStockView (its " +
          "section-testId wrapper), ScreenerSection (CompactPanel shell reserving the description " +
          "line) and ScreenerContent (loading/error/empty versus approaching+touched sections). " +
          "All rows are props; the only network-shaped surface is useTablePrefs hydration, " +
          "answered with default prefs by the local stub noted in code. Symbol clicks are no-ops " +
          "in the story; the dock default context is inert outside the app. Region states " +
          "(loading/empty/error panels) are storied in ScreenerStates.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const TableLoaded: Story = {
  name: "ScreenerTable · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "RELIANCE carries the FRESH approach badge, INFY the RETEST badge and its place in " +
          "touchedSymbols, TCS neither. Score renders as the filled badge; price/change are " +
          "right-aligned numbers.",
      },
    },
  },
  render: () =>
    tableStory(() => (
      <DemoStack width={PAGE_WIDTH}>
        <DemoPanel title="Screener table" detail={SNAPSHOT_LABEL} meta="3 rows · FRESH/RETEST badges" testId="story-screener-table-frame">
          <TableFrame height="260px">
            <ScreenerTable
              stocks={[RELIANCE, TCS, INFY]}
              columns={COLUMNS}
              touchedSymbols={new Set(["INFY"])}
              tableId="story.screener-table.loaded"
              onSymbolClick={noop}
              onSymbolHover={noop}
              onReplayOptions={noop}
            />
          </TableFrame>
        </DemoPanel>
      </DemoStack>
    )),
};

export const TableEmpty: Story = {
  name: "ScreenerTable · empty rows",
  parameters: {
    docs: {
      description: {
        story:
          "Zero rows keeps the header (including the disabled select-all checkbox) with no body " +
          "rows; ScreenerContent replaces this region with ScreenerEmpty in the real page.",
      },
    },
  },
  render: () =>
    tableStory(() => (
      <DemoStack width={PAGE_WIDTH}>
        <DemoPanel title="Screener table · empty" detail={SNAPSHOT_LABEL} meta="0 rows · header retained" testId="story-screener-table-empty-frame">
          <TableFrame height="180px">
            <ScreenerTable
              stocks={[]}
              columns={COLUMNS}
              touchedSymbols={new Set<string>()}
              tableId="story.screener-table.empty"
              onSymbolClick={noop}
              onSymbolHover={noop}
            />
          </TableFrame>
        </DemoPanel>
      </DemoStack>
    )),
};

export const StockViewStory: Story = {
  name: "ScreenerStockView · touched section",
  parameters: {
    docs: {
      description: {
        story:
          "The thin wrapper stamps testId screener-table-touched from its section prop and " +
          "forwards tableId; rendering is ScreenerTable's.",
      },
    },
  },
  render: () =>
    tableStory(() => (
      <DemoStack width={PAGE_WIDTH}>
        <DemoPanel title="Stock view · touched" detail={SNAPSHOT_LABEL} meta="1 touched row" testId="story-screener-stockview-frame">
          <TableFrame height="220px">
            <ScreenerStockView
              stocks={[INFY]}
              columns={COLUMNS}
              touchedSymbols={new Set(["INFY"])}
              section="touched"
              tableId="story.screener-stockview.touched"
              onSymbolClick={noop}
              onSymbolHover={noop}
            />
          </TableFrame>
        </DemoPanel>
      </DemoStack>
    )),
};

export const SectionLoaded: Story = {
  name: "ScreenerSection · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "CompactPanel title/description above the stock view; the description slot is hidden " +
          "below sm and reserves a non-breaking-space line when empty, keeping header heights " +
          "identical across profiles.",
      },
    },
  },
  render: () =>
    tableStory(() => (
      <DemoStack width={PAGE_WIDTH}>
        <DemoPanel title="Screener section" detail={SNAPSHOT_LABEL} meta="Approaching (2) · section shell" testId="story-screener-section-frame">
          <TableFrame height="280px">
            <ScreenerSection
              title="Approaching (2)"
              description="Stocks within 6% of their 52-week high"
              testId="story-screener-section"
              stocks={[RELIANCE, TCS]}
              columns={COLUMNS}
              touchedSymbols={new Set<string>()}
              action={<Text size="xs" c="dimmed">TV symbols</Text>}
              section="approaching"
              tableId="story.screener-section.approaching"
              onSymbolClick={noop}
              onSymbolHover={noop}
            />
          </TableFrame>
        </DemoPanel>
      </DemoStack>
    )),
};

export const ContentLoaded: Story = {
  name: "ScreenerContent · approaching + touched",
  parameters: {
    docs: {
      description: {
        story:
          "Trending profile: the approaching section sorts FRESH first, then the touched section " +
          "follows, each with its own copy-symbols action and tableId (screener.trending.*). " +
          "Section labels fall back to Primary/Secondary because the story seeds no profile meta.",
      },
    },
  },
  render: () =>
    tableStory(() => (
      <DemoStack width={PAGE_WIDTH}>
        <DemoPanel title="Screener content · loaded" detail={SNAPSHOT_LABEL} meta="2 sections · approaching then touched" testId="story-screener-content-frame">
          <TableFrame height="520px">
            <ScreenerContent
              approachingStocks={[TCS, RELIANCE]}
              touchedStocks={[INFY]}
              isLoading={false}
              onRefresh={noop}
              onSymbolClick={noop}
              onSymbolHover={noop}
              onReplayOptions={noop}
              activeScreener="trending"
            />
          </TableFrame>
        </DemoPanel>
      </DemoStack>
    )),
};

export const ContentLoading: Story = {
  name: "ScreenerContent · loading",
  parameters: {
    docs: {
      description: { story: "Loading with no sections yet replaces the table region with ScreenerLoading." },
    },
  },
  render: () =>
    tableStory(() => (
      <DemoStack width={PAGE_WIDTH}>
        <DemoPanel title="Screener content · loading" detail={SNAPSHOT_LABEL} meta="ScreenerLoading region" testId="story-screener-content-loading-frame">
          <ScreenerContent
            approachingStocks={[]}
            touchedStocks={[]}
            isLoading
            onRefresh={noop}
            onSymbolClick={noop}
            onSymbolHover={noop}
            activeScreener="trending"
          />
        </DemoPanel>
      </DemoStack>
    )),
};

export const ContentError: Story = {
  name: "ScreenerContent · error",
  parameters: {
    docs: {
      description: {
        story: "An error with no sections swaps in ScreenerErrorPanel; its Retry is a no-op here.",
      },
    },
  },
  render: () =>
    tableStory(() => (
      <DemoStack width={PAGE_WIDTH}>
        <DemoPanel title="Screener content · error" detail={SNAPSHOT_LABEL} meta="ScreenerErrorPanel region" testId="story-screener-content-error-frame">
          <ScreenerContent
            approachingStocks={[]}
            touchedStocks={[]}
            isLoading={false}
            error="Screener scan failed (HTTP 503)"
            onRefresh={noop}
            onSymbolClick={noop}
            onSymbolHover={noop}
            activeScreener="trending"
          />
        </DemoPanel>
      </DemoStack>
    )),
};

export const ContentEmpty: Story = {
  name: "ScreenerContent · empty",
  parameters: {
    docs: {
      description: { story: "No loading, no error, no rows: the ScreenerEmpty region." },
    },
  },
  render: () =>
    tableStory(() => (
      <DemoStack width={PAGE_WIDTH}>
        <DemoPanel title="Screener content · empty" detail={SNAPSHOT_LABEL} meta="ScreenerEmpty region" testId="story-screener-content-empty-frame">
          <ScreenerContent
            approachingStocks={[]}
            touchedStocks={[]}
            isLoading={false}
            onRefresh={noop}
            onSymbolClick={noop}
            onSymbolHover={noop}
            activeScreener="trending"
          />
        </DemoPanel>
      </DemoStack>
    )),
};
