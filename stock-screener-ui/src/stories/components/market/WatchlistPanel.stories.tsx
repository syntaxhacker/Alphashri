import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal, onCleanup, Show } from "solid-js";
import { Text } from "@/ui";
import { WatchlistPanel } from "@/components/market/WatchlistPanel";
import type {
  WatchlistItem,
  WatchlistState,
  WatchlistStoreHandle,
} from "@/state/watchlistStore";
import { writeCachedMarketSnapshot } from "@/api/marketScreener";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";
import { MARKET_ROWS, SNAPSHOT_LABEL } from "../charts/market.fixtures";

type WatchlistScenario = "data" | "empty" | "loading" | "error";
type WatchlistArgs = { scenario: WatchlistScenario };

const SNAPSHOT_CACHE_KEY = "alphashri.market_snapshot.v1.all_equity";

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/**
 * WatchlistPanel's designed test/host seams are its `store` prop and the
 * snapshot hub it acquires for quotes. The story supplies a fixture store
 * handle (the shape WatchlistPanel.test.tsx's makeHandle pins) and seeds the
 * hub's sessionStorage snapshot cache with the frozen MARKET_ROWS, while the
 * fetch boundary answers the notifier reads it fires on mount and holds the
 * snapshot/stream requests pending so the cached frame is what paints. No
 * request leaves the page; symbol search on typing still delegates.
 */
function stubWatchlistFetch(): () => void {
  const original = window.fetch;
  const stub: typeof fetch = (input, init) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/api/notifications/events")) {
      return Promise.resolve(
        jsonResponse({ events: [], unread_count: 0, next_cursor: null }),
      );
    }
    if (url.includes("/api/notifications/unread-count")) {
      return Promise.resolve(jsonResponse({ unread: 0, today_count: 0 }));
    }
    if (url.includes("/api/notifications/prefs")) {
      return Promise.resolve(
        jsonResponse({ types: {}, cooldown_scale: 1, telegram_chat_ref: null }),
      );
    }
    if (url.includes("/api/notifications/catalog")) {
      return Promise.resolve(jsonResponse({ types: [] }));
    }
    if (url.includes("/api/notifications/stream") || url.includes("/api/market/snapshot")) {
      return new Promise<Response>(() => {});
    }
    return original(input, init);
  };
  window.fetch = stub;
  writeCachedMarketSnapshot("all_equity", {
    asOf: "2026-11-20T15:30:00+05:30",
    universe: "all_equity",
    total: MARKET_ROWS.length,
    updateMode: "frozen",
    rows: MARKET_ROWS,
  });
  return () => {
    window.fetch = original;
    try {
      sessionStorage.removeItem(SNAPSHOT_CACHE_KEY);
    } catch {
      // storage unavailable — the seed was best-effort too
    }
  };
}

// Item/alert fixtures follow WatchlistPanel.test.tsx's makeItem/makeAlert
// shapes, over MARKET_ROWS symbols so hub quotes (price/change/Vs SMA20)
// resolve against the seeded snapshot frame. Written as literals because
// WatchlistAlert is a per-kind discriminated union (params differ by kind).
const DATA_ITEMS: WatchlistItem[] = [
  {
    id: "item-reliance",
    symbol: "RELIANCE",
    market: "india",
    alerts: [
      {
        id: "rule-1",
        kind: "price_above",
        enabled: true,
        cooldown_sec: null,
        severity_floor: null,
        telegram: false,
        params: { threshold: 1500 },
      },
      {
        id: "rule-2",
        kind: "sma_cross",
        enabled: true,
        cooldown_sec: null,
        severity_floor: "high",
        telegram: true,
        params: { period: 20, timeframe: "1D", direction: "above" },
      },
    ],
  },
  {
    id: "item-icici",
    symbol: "ICICIBANK",
    market: "india",
    alerts: [
      {
        id: "rule-3",
        kind: "pct_move_day",
        enabled: false,
        cooldown_sec: null,
        severity_floor: null,
        telegram: false,
        params: { threshold_pct: 2 },
      },
    ],
  },
  { id: "item-hdfc", symbol: "HDFCBANK", market: "india", alerts: [] },
];

const fixtureStore = (state: WatchlistState): WatchlistStoreHandle => {
  const ok = async () => true;
  return {
    store: state,
    load: async () => state.items,
    addSymbol: ok,
    removeSymbol: ok,
    removeItems: ok,
    bulkAdd: async () => ({ added: 0, skipped: 0, saved: true, error: null }),
    addRule: ok,
    addRuleOptimistic: ok,
    updateRule: ok,
    updateRuleOptimistic: ok,
    removeRule: ok,
    removeRules: ok,
    toggleRuleEnabled: ok,
    resolveConflictReload: ok,
  };
};

const stateFor = (scenario: WatchlistScenario): WatchlistState => {
  const base: WatchlistState = {
    items: [],
    loading: false,
    error: null,
    saving: false,
    conflict: null,
    lastRevision: null,
  };
  switch (scenario) {
    case "data":
      return { ...base, items: DATA_ITEMS };
    case "loading":
      return { ...base, loading: true };
    case "error":
      return { ...base, error: "Failed to load watchlist (story fixture)" };
    default:
      return base;
  }
};

const meta: Meta<WatchlistArgs> = {
  title: "App/Components/WatchlistPanel",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The watchlist panel from src/components/market/WatchlistPanel.tsx, as mounted by the " +
          "screener page: symbol table with live snapshot quotes (price/change/Vs SMA20), per-item " +
          "alert rules with proximity, triggered-only filtering, bulk select and the add bar. The " +
          "panel's store prop is its host seam, so this story supplies a fixture store handle and " +
          "seeds the snapshot hub cache with the frozen rows; only the notifier/snapshot network " +
          "boundary is stubbed. Symbol and alerts clicks are reported below the panel.",
      },
    },
  },
  args: { scenario: "data" },
  argTypes: {
    scenario: {
      control: "inline-radio",
      options: ["data", "empty", "loading", "error"],
      description: "Fixture store state: populated watchlist, empty, loading or load-error.",
    },
  },
};
export default meta;
type Story = StoryObj<WatchlistArgs>;

const watchlistStory = (args: WatchlistArgs, note: string) => {
  const restore = stubWatchlistFetch();
  return solidStory(() => {
    onCleanup(restore);
    const [lastAction, setLastAction] = createSignal<string | null>(null);
    return (
      <DemoStack width={1024}>
        <DemoPanel
          title="Watchlist"
          detail={SNAPSHOT_LABEL}
          meta={note}
          testId="story-watchlist-frame"
        >
          <Show when={lastAction()}>
            <Text size="xs" c="dimmed">{lastAction()}</Text>
          </Show>
          <WatchlistPanel
            store={fixtureStore(stateFor(args.scenario))}
            onOpenSymbol={(item) => setLastAction(`Open symbol: ${item.symbol} (${item.market})`)}
            onManageAlerts={(item) =>
              setLastAction(`Manage alerts: ${item.symbol} (${item.alerts.length} rules)`)}
          />
        </DemoPanel>
      </DemoStack>
    );
  });
};

export const Playground: Story = {
  render: (args) => watchlistStory(args, "3 items · price/SMA/pct rules · fixture store"),
};

/** No items in the store, so the panel shows its empty state and add bar. */
export const Empty: Story = {
  render: (args) => watchlistStory({ ...args, scenario: "empty" }, "no watched symbols yet"),
};

/** The store reports loading with no items, holding the panel skeleton. */
export const Loading: Story = {
  render: (args) => watchlistStory({ ...args, scenario: "loading" }, "store loading · no items yet"),
};

export const Error: Story = {
  render: (args) =>
    watchlistStory({ ...args, scenario: "error" }, "store load error, surfaced in-panel (no retry here)"),
};
