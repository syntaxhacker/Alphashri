import type { Meta, StoryObj } from "@storybook/html-vite";
import { onCleanup } from "solid-js";
import { HomeMonitorView } from "@/components/home/HomeMonitorView";
import { SessionPulseBar } from "@/components/home/SessionPulseBar";
import { clearHomeDerivedCache } from "@/components/home/homeDerivedCache";
import { homeMarketDescriptor } from "@/config/homeMarket";
import { __resetCatalystStore } from "@/state/catalystStore";
import type { CatalystRow, CatalystToday } from "@/api/catalysts";
import { Box, UIProvider } from "@/ui";
import { solidStory } from "@/stories/solidStory";
import { DemoStack } from "../app/StoryFrame";

// Full-surface stories for the two catalyst-store consumers on Home
// (HomeMonitorView.tsx, SessionPulseBar.tsx), previously recorded only as
// excluded in the shell-home-news CoverageNotes: neither takes a data prop —
// both read useCatalystToday(), the singleton store that fetches
// /api/catalysts/today on first acquire and re-polls every 30s. Their unit
// tests vi.mock @/state/catalystStore (and the panel registry), which
// Storybook cannot reuse. These stories follow the BacktestPage/AgriPage
// precedent instead: reset the singleton via its exported
// __resetCatalystStore() (plus clearHomeDerivedCache, the retry path's own
// teardown), then intercept window.fetch — the boundary fetchWithAuth funnels
// into (src/state/auth.ts) — and answer /api/catalysts/today with a frozen
// snapshot payload. No request leaves the page; the fetch stub, the store and
// the derived cache are restored/reset on cleanup. The snapshot's as_of is
// stamped a few minutes before each story mounts (not a live stream) so the
// radar's 5-minute staleness rule and the pulse clock read as a fresh
// snapshot, exactly as a just-polled payload would. HomeMonitorView's radar
// region mounts the real registered catalyst.radar panel over the same
// stubbed payload. Note on Docs mode: Storybook renders every story in the
// group over the one shared singleton store, so they converge there — view
// in Canvas mode, where each mounts alone after a reset.

function indiaSnapshot(asOf: string, rows: CatalystRow[]): CatalystToday {
  return {
    as_of: asOf,
    market_id: "india",
    market: {
      nifty: { last: 25304.2, change_pct: 0.3 },
      sensex: { last: 82300, change_pct: 0.4 },
      vix: 16.31,
      indices: [],
    },
    sector: {
      id: "auto",
      label: "NIFTY AUTO",
      change_pct: 3.75,
      relative_strength_pct: 3.45,
      breadth: { advancing: 12, declining: 3, total: 15 },
    },
    available_sectors: [
      { id: "auto", label: "NIFTY AUTO", count: 15 },
      { id: "it", label: "NIFTY IT", count: 10 },
    ],
    rows,
    counts: { high: 2, medium: 1, low: 0, total: 3 },
    warnings: [],
  };
}

function usaSnapshot(asOf: string, rows: CatalystRow[]): CatalystToday {
  return {
    ...indiaSnapshot(asOf, rows),
    market_id: "america",
    market: {
      nifty: null,
      sensex: null,
      vix: 15.2,
      indices: [
        { id: "spx", label: "S&P 500", last: 6000, change_pct: 0.5 },
        { id: "ndx", label: "NASDAQ 100", last: 21000, change_pct: -0.2 },
      ],
    },
  };
}

function loadedRows(asOf: string): CatalystRow[] {
  return [
    {
      symbol: "RELIANCE",
      name: "Reliance Industries",
      sector: "NIFTY AUTO",
      kind: "positioning",
      headline: null,
      source: null,
      source_url: null,
      first_seen: asOf,
      event_at: null,
      state: "confirmed",
      score: "high",
      confidence: 0.8,
      move_pct: 3.2,
      rel_volume: 2.1,
      reasons: ["Volume breakout with sector strength"],
      invalidates: ["Loss of the opening range"],
    },
    {
      symbol: "TCS",
      name: "Tata Consultancy Services",
      sector: "NIFTY IT",
      kind: "event",
      headline: "TCS board meeting scheduled to consider a dividend",
      source: "BSE filing",
      source_url: "https://example.com/tcs-board-meeting",
      first_seen: asOf,
      event_at: asOf,
      state: "scheduled",
      score: "medium",
      confidence: null,
      move_pct: 1.1,
      rel_volume: 1.8,
      reasons: ["Scheduled board meeting this week"],
      invalidates: [],
    },
    {
      symbol: "INFY",
      name: "Infosys",
      sector: "NIFTY IT",
      kind: "news",
      headline: "Infosys wins a large overseas deal",
      source: "Wire",
      source_url: null,
      first_seen: asOf,
      event_at: null,
      state: "breaking",
      score: "high",
      confidence: 0.7,
      move_pct: -0.9,
      rel_volume: 0.8,
      reasons: [],
      invalidates: [],
    },
  ];
}

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

type CatalystScenario = "loaded-india" | "loaded-usa" | "empty-rows" | "loading" | "error";

/**
 * Network-boundary stub for GET /api/catalysts/today (the only path the
 * singleton store polls). "loading" never settles (the BacktestPage loading
 * precedent), holding every region in its genuine first-load state; "error"
 * answers 500, which fetchCatalystsToday turns into the store's error state.
 */
function stubCatalystFetch(scenario: CatalystScenario): () => void {
  const asOf = new Date(Date.now() - 2 * 60_000).toISOString();
  const payload =
    scenario === "loaded-usa"
      ? usaSnapshot(asOf, loadedRows(asOf))
      : scenario === "empty-rows"
        ? indiaSnapshot(asOf, [])
        : indiaSnapshot(asOf, loadedRows(asOf));
  const original = window.fetch;
  const stub: typeof fetch = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/api/catalysts/today")) {
      if (scenario === "loading") return new Promise<Response>(() => {});
      if (scenario === "error") {
        return Promise.resolve(jsonResponse({ detail: "Catalyst feed unavailable" }, 500));
      }
      return Promise.resolve(jsonResponse(payload));
    }
    if (url.includes("/api/")) {
      return Promise.resolve(jsonResponse({ detail: "Not stubbed in the MonitorAndPulse story" }, 404));
    }
    return original(input, init);
  };
  window.fetch = stub;
  return () => {
    window.fetch = original;
  };
}

/**
 * HomeMonitorView picks its 1/2/3-column template from viewport media
 * queries, so a story's canvas width would otherwise decide the layout.
 * Pin the queries to a 1600px desktop viewport for the monitor stories
 * (the HomeMonitorView.test stubWidth precedent), restored on cleanup.
 */
function stubWideViewport(width = 1600): () => void {
  const original = window.matchMedia;
  window.matchMedia = ((query: string) => {
    const min = /min-width:\s*(\d+)px/.exec(query);
    const max = /max-width:\s*(\d+)px/.exec(query);
    const matches = min ? width >= Number(min[1]) : max ? width <= Number(max[1]) : false;
    return {
      matches,
      media: query,
      onchange: null,
      addEventListener: () => {},
      removeEventListener: () => {},
      addListener: () => {},
      removeListener: () => {},
      dispatchEvent: () => false,
    } as unknown as MediaQueryList;
  }) as typeof window.matchMedia;
  return () => {
    window.matchMedia = original;
  };
}

function resetCatalystStores(): void {
  clearHomeDerivedCache();
  __resetCatalystStore();
}

async function waitForElement(from: ParentNode, selector: string, timeoutMs = 5000): Promise<Element> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const el = from.querySelector(selector);
    if (el) return el;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${selector}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

async function waitForText(
  from: ParentNode,
  selector: string,
  text: string,
  timeoutMs = 5000,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const el = from.querySelector(selector);
    if (el?.textContent?.includes(text)) return;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${selector} to contain ${text}`);
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

function monitorStory(scenario: CatalystScenario) {
  resetCatalystStores();
  const restoreFetch = stubCatalystFetch(scenario);
  const restoreMedia = stubWideViewport(1600);
  return solidStory(() => {
    onCleanup(() => {
      restoreFetch();
      restoreMedia();
      resetCatalystStores();
    });
    return (
      <UIProvider forceColorScheme="dark">
        <DemoStack width={1440}>
          <Box
            data-testid="story-home-monitor-frame"
            className="flex min-h-0 min-w-0 flex-col"
            style={{ height: "780px", "min-height": 0 }}
          >
            <HomeMonitorView market={homeMarketDescriptor("india")} />
          </Box>
        </DemoStack>
      </UIProvider>
    );
  });
}

function pulseStory(scenario: CatalystScenario, market: "india" | "usa") {
  resetCatalystStores();
  const restoreFetch = stubCatalystFetch(scenario);
  return solidStory(() => {
    onCleanup(() => {
      restoreFetch();
      resetCatalystStores();
    });
    return (
      <UIProvider forceColorScheme="dark">
        <DemoStack width={1440}>
          <Box data-testid="story-home-pulse-frame">
            <SessionPulseBar market={homeMarketDescriptor(market)} />
          </Box>
        </DemoStack>
      </UIProvider>
    );
  });
}

const meta: Meta = {
  title: "App/Home/Monitor & Pulse",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The two Home surfaces that read the shared catalyst singleton: HomeMonitorView (catalyst radar region mounting the real " +
          "registered catalyst.radar panel, sector pulse, sector leaders, session plan checks, catalyst news) and SessionPulseBar " +
          "(clock, index quotes, breadth, VIX, sector/RS, catalyst counts, alerts, feed status). Both were previously recorded only " +
          "as excluded in the shell-home-news CoverageNotes — zero-data-prop consumers of useCatalystToday(), which fetches " +
          "/api/catalysts/today on first acquire and re-polls every 30s. Here each mounts over the real singleton after " +
          "__resetCatalystStore() + clearHomeDerivedCache(), and the one polled path is answered at the window.fetch boundary that " +
          "fetchWithAuth funnels into (src/state/auth.ts), with a frozen snapshot payload (as_of stamped minutes before mount so " +
          "the clock and the radar's staleness rule read fresh — a snapshot, not a fabricated stream; the store's own 30s re-poll " +
          "re-answers the same payload). Monitor stories pin matchMedia to a 1600px viewport (the unit test's stubWidth precedent) " +
          "so the three-column template is deterministic. No request leaves the page. View in Canvas mode: the Docs page mounts " +
          "all stories over the one shared singleton, so they converge there.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const MonitorLoaded: Story = {
  name: "HomeMonitorView · loaded (india, 3-column)",
  parameters: {
    docs: {
      description: {
        story:
          "The store's first acquire fetches the frozen india snapshot: the real catalyst radar panel mounts in the wide column, " +
          "Sector Pulse shows NIFTY AUTO +3.75% with breadth bar and INDIA VIX, Sector Leaders ranks RELIANCE/TCS/INFY by |move|, " +
          "the Session Plan's six checks carry values (scheduled, positioning and volume pass; none is invented), and Catalyst " +
          "News lists the TCS/INFY headlines. Retry/refresh and the radar's sector select stay wired against the same stub.",
      },
    },
  },
  render: () => monitorStory("loaded-india"),
  play: async ({ canvasElement }) => {
    await waitForElement(canvasElement, '[data-testid="monitor-leader-RELIANCE"]');
    await waitForElement(canvasElement, '[data-testid="session-check-demand"]');
    await waitForElement(canvasElement, '[data-testid="monitor-auto-pulse"]');
  },
};

export const MonitorEmptyRows: Story = {
  name: "HomeMonitorView · snapshot with no rows",
  parameters: {
    docs: {
      description: {
        story:
          "Same snapshot shape with rows=[]: Sector Leaders and Catalyst News show their terse empty lines (NO LEADERS / NO " +
          "HEADLINES), the radar shows its designed empty state, and the Session Plan honestly fails scheduled/positioning and " +
          "marks volume pending — missing measurements never render as a green pass.",
      },
    },
  },
  render: () => monitorStory("empty-rows"),
  play: async ({ canvasElement }) => {
    await waitForElement(canvasElement, '[data-testid="monitor-leaders-empty"]');
    await waitForElement(canvasElement, '[data-testid="session-check-volume"]');
  },
};

export const MonitorLoading: Story = {
  name: "HomeMonitorView · loading (first poll in flight)",
  parameters: {
    docs: {
      description: {
        story:
          "The catalysts request never settles (the BacktestPage loading precedent): with no payload yet, Sector Pulse and the " +
          "Session Plan show their explicit LOADING… regions at their settled heights, so the grid does not jump when data lands. " +
          "This is the store's genuine first-load state, not a seeded flag.",
      },
    },
  },
  render: () => monitorStory("loading"),
  play: async ({ canvasElement }) => {
    await waitForElement(canvasElement, '[data-testid="monitor-auto-loading"]');
    await waitForElement(canvasElement, '[data-testid="session-plan-loading"]');
  },
};

export const MonitorError: Story = {
  name: "HomeMonitorView · error (feed unavailable, retry wired)",
  parameters: {
    docs: {
      description: {
        story:
          "/api/catalysts/today answers 500: every data region shows its explicit RegionError with the feed message and a Retry " +
          "button (which clears the derived cache and re-runs the stubbed failing request) — a dead feed never renders as a blank " +
          "grid or an all-clear plan.",
      },
    },
  },
  render: () => monitorStory("error"),
  play: async ({ canvasElement }) => {
    await waitForElement(canvasElement, '[data-testid="monitor-auto-error"]');
    await waitForElement(canvasElement, '[data-testid="session-plan-error"]');
  },
};

export const PulseLoadedIndia: Story = {
  name: "SessionPulseBar · loaded (india, CONNECTED)",
  parameters: {
    docs: {
      description: {
        story:
          "The frozen india snapshot renders the full strip: IST clock from as_of, NIFTY/SENSEX quotes from the legacy fields, " +
          "breadth 12 / 3 of 15, INDIA VIX, NIFTY AUTO change + RS, catalyst counts 2H 1M 0L, 2 HIGH alerts, and FEED CONNECTED. " +
          "Only ALERTS and FEED are aria-live; the store's 30s re-poll re-answers the same payload.",
      },
    },
  },
  render: () => pulseStory("loaded-india", "india"),
  play: async ({ canvasElement }) => {
    await waitForText(canvasElement, '[data-testid="pulse-refresh"]', "CONNECTED");
    await waitForText(canvasElement, '[data-testid="pulse-nifty"]', "25,304.20");
  },
};

export const PulseLoadedUsa: Story = {
  name: "SessionPulseBar · loaded (usa, generic indices)",
  parameters: {
    docs: {
      description: {
        story:
          "The usa descriptor with a generic-indices payload: S&P 500 and NASDAQ 100 render in payload order from the named " +
          "indices array, the ET clock derives from the same as_of instant, and the VIX segment uses the descriptor's VIX label " +
          "(never INDIA VIX).",
      },
    },
  },
  render: () => pulseStory("loaded-usa", "usa"),
  play: async ({ canvasElement }) => {
    await waitForText(canvasElement, '[data-testid="pulse-index-spx"]', "S&P 500");
    await waitForText(canvasElement, '[data-testid="pulse-vix"]', "15.20");
  },
};

export const PulseNoDataLoading: Story = {
  name: "SessionPulseBar · no data yet (LOADING, dashes)",
  parameters: {
    docs: {
      description: {
        story:
          "The catalysts request never settles (the BacktestPage loading precedent): the bar renders its designed no-data state — " +
          "FEED LOADING, clock/quotes/breadth/counts as dashes, never zero-filled values. This is the genuine pre-first-payload " +
          "state a slow feed shows in the app.",
      },
    },
  },
  render: () => pulseStory("loading", "india"),
  play: async ({ canvasElement }) => {
    await waitForText(canvasElement, '[data-testid="pulse-refresh"]', "LOADING");
    await waitForText(canvasElement, '[data-testid="pulse-nifty"]', "—");
  },
};
