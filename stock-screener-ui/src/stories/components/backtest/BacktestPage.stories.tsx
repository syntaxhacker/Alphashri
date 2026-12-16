import type { Meta, StoryObj } from "@storybook/html-vite";
import { onCleanup } from "solid-js";
import { BacktestPage } from "@/components/backtest/BacktestPage";
import { resetBacktestState } from "@/state/backtest";
import { resetHolidays } from "@/state/holidays";
import type { BacktestResponse, BacktestResult, SymbolChartData } from "@/types/backtest";
import { solidStory } from "@/stories/solidStory";
import { backtestChartData, BT_RESULTS, BT_STRATEGIES, BT_VARIATIONS, Frame } from "./fixtures";

// Full-shell page stories for BacktestPage (src/components/backtest/BacktestPage.tsx):
// toolbar + chart surface + the right rail (Config / Results / Trades / Edge /
// Walk-forward) composed exactly as the route mounts it. The page was previously
// listed only as excluded in the backtest-containers CoverageNotes — its children
// are storied individually (Config & Toolbar, Charts & Panels, Results, Equity
// Curve, Walk-Forward Panel), but the composed shell was not.
//
// The page owns no data props: it reads the global backtest + holiday stores and
// its mount effects call fetchStrategies()/fetchVariations()/loadHolidays(2026)
// from the api modules, all of which funnel through fetchWithAuth -> global fetch
// (src/state/auth.ts). Vitest mocks those api modules with vi.mock, which
// Storybook cannot reuse, so these stories intercept window.fetch at the network
// boundary instead (ThemeBoard / BacktestHistory / WalkForward precedent) and
// answer every /api/* path the shell can fire with frozen payloads. Non-/api
// requests delegate to the original fetch. The fetch stub is restored on cleanup.
//
// The backtest store is module-global, so each story resets it (and the holiday
// store + persisted layout) before mount and again on teardown: without that, a
// previous story's run would leak into the next. Note on Docs mode: Storybook
// renders every story in the group into one page, and all instances share the one
// global store, so the Docs page converges them to the last state — view these
// stories in Canvas (story) mode, where each mounts alone after a reset.

const PAGE_SYMBOLS = ["NETWEB", "SBILIFE"] as const;

const PAGE_RESULTS: BacktestResult[] = [
  BT_RESULTS[0]!,
  {
    symbol: "SBILIFE",
    trades: 18,
    wins: 11,
    losses: 7,
    win_rate: 61.1,
    gross_pnl: 5600,
    total_costs: 1100,
    net_pnl: 4500,
    pf: 1.6,
    tp_exits: 7,
    sl_exits: 11,
    eod_exits: 0,
  },
];

// Backend-canonical totals for the two fixture symbols above (wins 28 + 11 of 60).
const PAGE_TOTALS: BacktestResponse["totals"] = {
  gross_pnl: 23800,
  total_costs: 4300,
  net_pnl: 19500,
  trades: 60,
  win_rate: 65,
  pf: 1.7,
};

/**
 * One frozen chart session per symbol (fixtures.backtestChartData), with the
 * marker trade body enriched with entry/exit timestamps and side: the fixture
 * body carries prices/P&L only, and the equity curve + trade table order and
 * label trades by those timestamps. NETWEB is the fixture TP trade; SBILIFE is
 * a short SL trade closing earlier, so the pooled equity curve dips then rises.
 */
function pageChartData(symbol: string): SymbolChartData {
  const base = backtestChartData(symbol);
  const entry = base.trades[0];
  const exit = base.trades[1] ?? entry;
  if (!entry) return base;
  const isSbilife = symbol === "SBILIFE";
  const trade = {
    ...entry.trade,
    ...(isSbilife
      ? {
          entry_price: 410,
          exit_price: 405,
          gross_pnl: -50,
          gross_pnl_pct: -1.22,
          trading_costs: 3,
          net_pnl: -53,
          exit_reason: "SL" as const,
          hold_duration_minutes: 5,
          entry_time: "2026-05-07T09:20:00",
          exit_time: "2026-05-07T09:25:00",
          side: "LONG",
        }
      : {
          entry_time: "2026-05-07T09:15:00",
          exit_time: "2026-05-07T09:40:00",
          side: "LONG",
        }),
  };
  return {
    ...base,
    trades: [
      {
        ...entry,
        time: trade.entry_time ?? entry.time,
        candle_idx: isSbilife ? 5 : entry.candle_idx,
        price: trade.entry_price,
        trade,
      },
      {
        ...exit,
        time: trade.exit_time ?? exit.time,
        candle_idx: isSbilife ? 10 : exit.candle_idx,
        price: trade.exit_price,
        trade,
      },
    ],
  };
}

type RunPayload = BacktestResponse & { chart_data: Record<string, SymbolChartData> };

const RUN_RESPONSE: RunPayload = {
  strategy: "orb",
  variation_id: null,
  config: { symbols: [...PAGE_SYMBOLS], days: 90, params: {}, include_costs: true },
  run_time: "2026-05-08T10:30:00+05:30",
  results: PAGE_RESULTS,
  totals: PAGE_TOTALS,
  skipped_stocks: [],
  // orb_zones present per symbol, so the real api normaliser seeds the chart
  // store (selective seeding in runBacktest) and pools both trades for equity.
  chart_data: {
    NETWEB: pageChartData("NETWEB"),
    SBILIFE: pageChartData("SBILIFE"),
  },
};

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

type RunScenario = "immediate" | "pending";

/**
 * Network-boundary stub for every /api/* path the composed page (and its
 * children, on user interaction) can call. "pending" never settles the run
 * request — the ThemeBoard/CorrelationMatrixView loading precedent — which
 * holds the page in its genuine in-flight state (progress overlay, D09).
 */
function stubBacktestPageFetch(runScenario: RunScenario): () => void {
  const original = window.fetch;
  const savedConfigs = new Map<string, unknown>();
  const stub: typeof fetch = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? "GET").toUpperCase();

    if (url.includes("/api/backtest/run")) {
      if (runScenario === "pending") return new Promise<Response>(() => {});
      return Promise.resolve(jsonResponse(RUN_RESPONSE));
    }
    if (url.includes("/api/backtest/strategies")) {
      return Promise.resolve(jsonResponse({ strategies: BT_STRATEGIES }));
    }
    if (url.includes("/api/strategies/variations")) {
      return Promise.resolve(jsonResponse(BT_VARIATIONS));
    }
    if (url.includes("/api/backtest/history")) {
      return Promise.resolve(jsonResponse({ history: [] }));
    }
    if (url.includes("/api/backtest/chart/")) {
      const segment = url.split("/api/backtest/chart/")[1] ?? "";
      const symbol = decodeURIComponent(segment.split(/[/ ?]/)[0] ?? "");
      return Promise.resolve(jsonResponse(pageChartData(symbol || "NETWEB")));
    }
    if (url.includes("/api/holidays")) {
      return Promise.resolve(jsonResponse({ holidays: [] }));
    }
    if (url.includes("/api/user-configs/")) {
      // useTablePrefs(savedConfig) transport: GET hydrates defaults on first
      // visit (saved:false, version 1), PUT echoes the written envelope.
      const scope = decodeURIComponent(url.split("/api/user-configs/")[1]?.split("?")[0] ?? "");
      if (method === "PUT") {
        let config: unknown = { sorting: [], order: [], hidden: [] };
        try {
          const body = JSON.parse(String(init?.body ?? "{}")) as { config?: unknown };
          if (body.config !== undefined) config = body.config;
        } catch {
          // Keep the default config; the echo envelope is all the store reads.
        }
        savedConfigs.set(scope, config);
        return Promise.resolve(
          jsonResponse({ scope, version: 1, saved: true, updated_at: "2026-05-08T10:30:00+05:30", config }),
        );
      }
      if (method === "DELETE") {
        savedConfigs.delete(scope);
        return Promise.resolve(jsonResponse({ scope, deleted: true }));
      }
      const saved = savedConfigs.get(scope);
      return Promise.resolve(
        jsonResponse({
          scope,
          version: 1,
          saved: saved !== undefined,
          updated_at: saved !== undefined ? "2026-05-08T10:30:00+05:30" : null,
          config: saved ?? { sorting: [], order: [], hidden: [] },
        }),
      );
    }
    if (url.includes("/api/symbols/search")) {
      return Promise.resolve(jsonResponse({ results: [], query: "", total: 0 }));
    }
    if (url.includes("/api/")) {
      // Deterministic quiet failure for anything not listed above: callers in
      // this tree treat non-2xx as empty/disabled rather than crashing.
      return Promise.resolve(jsonResponse({ detail: "Not stubbed in the BacktestPage story" }, 404));
    }
    return original(input, init);
  };
  window.fetch = stub;
  return () => {
    window.fetch = original;
  };
}

const LAYOUT_STORAGE_KEY = "alphashri.backtest.layout.v1";

function resetPageStores(): void {
  localStorage.removeItem(LAYOUT_STORAGE_KEY);
  resetBacktestState();
  resetHolidays();
}

async function waitForElement(from: ParentNode, selector: string, timeoutMs = 3000): Promise<Element> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const el = from.querySelector(selector);
    if (el) return el;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${selector}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function pageStory(runScenario: RunScenario) {
  resetPageStores();
  const restore = stubBacktestPageFetch(runScenario);
  return solidStory(() => {
    onCleanup(() => {
      restore();
      resetPageStores();
    });
    return (
      <Frame width={1440} height={900}>
        <BacktestPage />
      </Frame>
    );
  });
}

const meta: Meta = {
  title: "App/Backtest/Page",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The backtest route shell (src/components/backtest/BacktestPage.tsx) composed whole: toolbar, full-bleed chart surface " +
          "with the post-run equity section, and the right rail (Config / Results / Trades / Edge AI / Walk-forward). " +
          "The page was previously recorded only as excluded in the backtest-containers CoverageNotes (page orchestrator over the " +
          "global stores); its children already have their own stories. Here the real page mounts over the real global stores " +
          "after a reset to the store defaults — ORB selected, NETWEB + SBILIFE, 90 days, costs on — and every api-module call " +
          "the shell fires (strategies, variations, holidays, the run, chart data, table-prefs saved config, symbol search) is " +
          "answered at the window.fetch boundary that fetchWithAuth funnels into, with frozen payloads. No request leaves the page. " +
          "View in Canvas mode: the Docs page mounts all stories over the one shared global store, so they converge there.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const EmptyPreRun: Story = {
  name: "Empty · pre-run (ORB defaults, NETWEB + SBILIFE)",
  parameters: {
    docs: {
      description: {
        story:
          "Before any run: toolbar shows ORB with 2 symbols / 90d, the chart surface shows the \"Ready to backtest\" empty card with " +
          "the strategy and symbols steps already done (D09/D10), Config is open with generated ORB params, and Results / Trades / " +
          "Edge / Walk-forward sit collapsed in the rail. Clicking Run in this story uses the same frozen run response as the " +
          "results story — the stub answers it identically.",
      },
    },
  },
  render: () => pageStory("immediate"),
  play: async ({ canvasElement }) => {
    await waitForElement(canvasElement, '[data-testid="backtest-empty-state"]');
  },
};

export const ResultsLoaded: Story = {
  name: "Results · after fixture run (chart + equity + trades)",
  parameters: {
    docs: {
      description: {
        story:
          "Play clicks the real toolbar Run button: the stubbed POST /api/backtest/run returns the frozen two-symbol response and the " +
          "real api normaliser seeds the stores, so Results auto-opens (D11) with the provenance line and totals, the chart shows the " +
          "NETWEB session with ORB zone and markers, the pooled equity curve appears under the chart, and play then opens the Trades " +
          "panel to show NETWEB's trade row. Edge AI and Walk-forward stay collapsed as post-run defaults; both bodies are storied " +
          "individually (Results / Walk-Forward Panel).",
      },
    },
  },
  render: () => pageStory("immediate"),
  play: async ({ canvasElement }) => {
    canvasElement.querySelector<HTMLButtonElement>('[data-testid="toolbar-run-btn"]')?.click();
    await waitForElement(canvasElement, '[data-testid="results-badge"]');
    await waitForElement(canvasElement, '[data-testid="chart-container"]');
    canvasElement.querySelector<HTMLButtonElement>('[data-testid="panel-toggle-trades"]')?.click();
    await waitForElement(canvasElement, '[data-testid="trade-history-panel"]');
  },
};

export const LoadingRunInFlight: Story = {
  name: "Loading · run in flight (progress overlay)",
  parameters: {
    docs: {
      description: {
        story:
          "Play clicks Run with the run request held pending forever (the ThemeBoard loading-story precedent): the page shows the " +
          "\"Running…\" toolbar state and the centred progress overlay over the suppressed empty card (D09) — the single progress " +
          "surface while runBacktest is in flight. No timer hacks or seeded flags: the loading state is the real in-flight state.",
      },
    },
  },
  render: () => pageStory("pending"),
  play: async ({ canvasElement }) => {
    canvasElement.querySelector<HTMLButtonElement>('[data-testid="toolbar-run-btn"]')?.click();
    await waitForElement(canvasElement, '[data-testid="progress-overlay"]');
  },
};
