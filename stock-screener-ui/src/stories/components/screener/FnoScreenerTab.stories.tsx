import type { Meta, StoryObj } from "@storybook/html-vite";
import { onCleanup } from "solid-js";
import { Box } from "@/ui";
import { FnoScreenerTab } from "@/components/screener/FnoScreenerTab";
import type { FnoScreenerResponse, FnoScreenerRow } from "@/api/fnoScreener";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";

const SNAPSHOT_LABEL = "frozen F&O screener rows · 2026-11-20 IST · stubbed /api/options/screener, no network";

/** Page-level tab surface: frame at the screener page width. */
const PAGE_WIDTH = 1180;

type FnoScenario = "data" | "empty" | "error" | "loading";

// Fixture rows mirror FnoScreenerTab.test.tsx (baseResponse) so story and test
// pin the same cells. The duplicate IRFC row is deliberate: symbol mode
// dedupes to the first (best-ranked) row per symbol while the header still
// reports the backend matched total (6 contracts / 5 symbols).
const ROWS: FnoScreenerRow[] = [
  {
    symbol: "RELIANCE", spot: 2946, d1: 1.25, d5: 4.6, vol_ratio: 1.4, above20: 1,
    setup: "BREAKOUT", call: "CE", side: "call", strike: 3000, otm_pct: 1.83,
    premium: 45.5, cost_lot: 9100, breakeven: 3045.5, pop: 62, delta: 0.55,
    gamma: 0.012, theta: -18.5, vega: 0.42, iv: 22.5, oi: 125000, volume: 45000,
    spread_pct: 0.8, move_2pct_est: 3.4,
  },
  {
    symbol: "TCS", spot: 4150, d1: -0.5, d5: 2.1, vol_ratio: 0.9, above20: 0,
    setup: "BASE", call: "PE", side: "put", strike: 4200, otm_pct: 1.2,
    premium: 32, cost_lot: 6400, breakeven: 4168, pop: 48, delta: -0.4,
    gamma: 0.008, theta: -12, vega: 0.31, iv: 19, oi: 98000, volume: 30000,
    spread_pct: 1.1, move_2pct_est: 2.0,
  },
  {
    symbol: "NMDC", spot: 145, d1: 0.8, d5: 3.2, vol_ratio: 1.1, above20: 1,
    setup: "NEAR HIGH", call: "CE", side: "call", strike: 150, otm_pct: 3.4,
    premium: 18, cost_lot: 3600, breakeven: 168, pop: 55, delta: 0.45,
    gamma: 0.02, theta: -12, vega: 0.3, iv: 25, oi: 80000, volume: 20000,
    spread_pct: 1.2, move_2pct_est: 2.0,
  },
  {
    symbol: "LT", spot: 3800, d1: -1.0, d5: 1.5, vol_ratio: 0.8, above20: 0,
    setup: "WEAK", call: "PE", side: "put", strike: 3900, otm_pct: 2.6,
    premium: 89, cost_lot: 17800, breakeven: 3811, pop: 40, delta: -0.3,
    gamma: 0.015, theta: -22, vega: 0.5, iv: 28, oi: 110000, volume: 35000,
    spread_pct: 0.9, move_2pct_est: 0.8,
  },
  {
    symbol: "IRFC", spot: 162, d1: 3.1, d5: 9.4, vol_ratio: 1.6, above20: 1,
    setup: "BREAKOUT", call: "CE", side: "call", strike: 90, otm_pct: 2.5,
    premium: 5.4, cost_lot: 3240, breakeven: 95.4, pop: 58, delta: 0.6,
    gamma: 0.03, theta: -9, vega: 0.18, iv: 31, oi: 420000, volume: 180000,
    spread_pct: 1.5, move_2pct_est: 4.2,
  },
  {
    symbol: "IRFC", spot: 162, d1: 3.1, d5: 9.4, vol_ratio: 1.6, above20: 1,
    setup: "BREAKOUT", call: "CE", side: "call", strike: 91, otm_pct: 3.4,
    premium: 3.9, cost_lot: 2340, breakeven: 94.9, pop: 52, delta: 0.52,
    gamma: 0.028, theta: -8.5, vega: 0.16, iv: 30, oi: 310000, volume: 95000,
    spread_pct: 1.2, move_2pct_est: 3.1,
  },
];

const EXPIRIES: FnoScreenerResponse["expiries"] = [
  { date: "2026-11-13", days_to_expiry: 3 },
  { date: "2026-11-20", days_to_expiry: 10 },
  { date: "2026-12-18", days_to_expiry: 38 },
];

function fixtureResponse(rows: FnoScreenerRow[]): FnoScreenerResponse {
  return {
    status: "ok",
    side: "call",
    as_of: "2026-11-10T14:30:00+05:30",
    expiry: "2026-11-20",
    expiries: EXPIRIES,
    preset: "cheap_momentum",
    scanned: 120,
    matched: rows.length,
    stale: false,
    warnings: [],
    errors: [],
    rows,
  };
}

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/**
 * FnoScreenerTab fetches on mount and on every toolbar change (its test mocks
 * @/api/fnoScreener), so the story intercepts only that screener path at the
 * network boundary and delegates everything else — the ThemeBoard pattern.
 * The symbol autocomplete only searches on typed input; its search path is
 * answered with no results so typing in the story cannot leave the page.
 * The `loading` scenario answers with a never-resolving promise so the
 * tab's own loading surface paints; nothing is streamed or polled.
 * Symbol clicks go to the inert default SymbolDockContext (designed for
 * Storybook, see symbolDockContext.ts), so no dock or router mounts.
 */
function stubFnoFetch(scenario: FnoScenario): () => void {
  const original = window.fetch;
  const stub: typeof fetch = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/api/options/screener")) {
      if (scenario === "loading") return new Promise<Response>(() => undefined);
      if (scenario === "error") {
        return Promise.resolve(jsonResponse({ detail: "F&O screener unavailable in this frozen snapshot" }, 503));
      }
      return Promise.resolve(jsonResponse(fixtureResponse(scenario === "empty" ? [] : ROWS)));
    }
    if (url.includes("/api/symbols/search")) return Promise.resolve(jsonResponse([]));
    return original(input, init);
  };
  window.fetch = stub;
  return () => {
    window.fetch = original;
  };
}

const meta: Meta = {
  title: "App/Screener/FnoScreenerTab",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The F&O tab panel from src/components/screener/FnoScreenerTab.tsx: side segmented control " +
          "(Calls/Puts), preset tabs, symbol search, then — once data lands — expiry select, " +
          "symbol/contract view-mode, cost-per-lot and POP range filters (every bound is a backend " +
          "param; the tab never filters locally) over the TanStackTable of option rows. It owns its " +
          "fetch, so these stories stub only /api/options/screener with the test fixture. Expanding " +
          "a row mounts FnoRowDetail (with its payoff chart) — that detail surface is storied " +
          "separately in FnoRowDetail.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

function fnoStory(scenario: FnoScenario, children: () => import("solid-js").JSX.Element) {
  const restore = stubFnoFetch(scenario);
  return solidStory(() => {
    onCleanup(restore);
    return children();
  });
}

// The tab is a fill-height flex chain (CompactPanel scrollable + fillContainer
// table): the frame needs a bound height or the table collapses.
function TabFrame(props: { children: import("solid-js").JSX.Element }) {
  return (
    <Box style={{ height: "560px", "min-height": 0, display: "flex", "flex-direction": "column" }}>
      {props.children}
    </Box>
  );
}

export const Loaded: Story = {
  name: "FnoScreenerTab · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "Calls side, Cheap Momentum preset: header reads 5 symbols / 6 contracts (the duplicate " +
          "IRFC row dedupes in symbol mode), as-of 14:30, and the expiry/view-mode/range filter row " +
          "appears under the toolbar. Side/preset/filter changes re-fetch through the stub.",
      },
    },
  },
  render: () =>
    fnoStory("data", () => (
      <DemoStack width={PAGE_WIDTH}>
        <DemoPanel title="F&O screener tab" detail={SNAPSHOT_LABEL} meta="6 contracts · 5 symbols · Cheap Momentum" testId="story-fno-tab-frame">
          <TabFrame>
            <FnoScreenerTab />
          </TabFrame>
        </DemoPanel>
      </DemoStack>
    )),
};

export const Loading: Story = {
  name: "FnoScreenerTab · loading",
  parameters: {
    docs: {
      description: {
        story:
          "The screener request never resolves (never-resolving stub promise): toolbars stay " +
          "mounted and the body swaps to the fno-loading loader row. No filter row, because no " +
          "response has landed yet.",
      },
    },
  },
  render: () =>
    fnoStory("loading", () => (
      <DemoStack width={PAGE_WIDTH}>
        <DemoPanel title="F&O screener tab · loading" detail={SNAPSHOT_LABEL} meta="request pending · loader row" testId="story-fno-tab-loading-frame">
          <TabFrame>
            <FnoScreenerTab />
          </TabFrame>
        </DemoPanel>
      </DemoStack>
    )),
};

export const Empty: Story = {
  name: "FnoScreenerTab · empty",
  parameters: {
    docs: {
      description: {
        story:
          "A successful response with zero rows keeps both toolbar rows (data is present, so the " +
          "expiry/range filters render) and swaps the table for the widen-the-range empty copy.",
      },
    },
  },
  render: () =>
    fnoStory("empty", () => (
      <DemoStack width={PAGE_WIDTH}>
        <DemoPanel title="F&O screener tab · empty" detail={SNAPSHOT_LABEL} meta="0 rows · widen the range" testId="story-fno-tab-empty-frame">
          <TabFrame>
            <FnoScreenerTab />
          </TabFrame>
        </DemoPanel>
      </DemoStack>
    )),
};

export const ErrorState: Story = {
  name: "FnoScreenerTab · error",
  parameters: {
    docs: {
      description: {
        story:
          "A 503 envelope throws through fetchFnoScreener and paints the error alert under the " +
          "toolbar; the filter row stays hidden because no response ever landed.",
      },
    },
  },
  render: () =>
    fnoStory("error", () => (
      <DemoStack width={PAGE_WIDTH}>
        <DemoPanel title="F&O screener tab · error" detail={SNAPSHOT_LABEL} meta="503 envelope · alert under toolbar" testId="story-fno-tab-error-frame">
          <TabFrame>
            <FnoScreenerTab />
          </TabFrame>
        </DemoPanel>
      </DemoStack>
    )),
};
