import type { Meta, StoryObj } from "@storybook/html-vite";
import { createMemo, createSignal } from "solid-js";
import { Text, UIProvider } from "@/ui";
import {
  IntradayAlertsView,
  buildIntradayTriggered,
  countIntradayTriggeredRows,
  filterIntradayTriggeredRows,
  flattenIntradayWatchingRows,
  INTRADAY_ALERTS_MAX_ROWS,
  type IntradayAlertTypeFilter,
  type IntradayAlertsTab,
  type IntradayTriggeredBuild,
  type IntradayWatchingRow,
} from "@/components/window/panels/intradayAlerts";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";

const meta: Meta = {
  title: "App/Window/IntradayAlerts",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The presentational core the intraday alerts window mounts: IntradayAlertsView from " +
          "src/components/window/panels/intradayAlerts.tsx, fed by buildIntradayTriggered (IST-today " +
          "filter) and flattenIntradayWatchingRows over frozen events/rules at a fixed “now” " +
          "(2026-12-12 10:00 IST). The wrapper owns the events fetch, the watchlist store read and " +
          "the symbol dock and is not mounted here; row clicks land on a story readout. Viewing a " +
          "story row never acknowledges anything — the view has no ack path by design.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

/** Fixed "now" so the IST-today filter is deterministic: 2026-12-12 10:00 IST. */
const STORY_NOW = new Date("2026-12-12T10:00:00+05:30");

function storyEvent(over: Record<string, unknown>): Record<string, unknown> {
  return {
    id: 1,
    event_type: "watch_price_cross",
    entity_kind: "symbol",
    entity_id: "RELIANCE",
    symbol: "RELIANCE",
    severity: "warning",
    title: "RELIANCE crossed above ₹2,400",
    body: null,
    payload: {},
    occurred_at: "2026-12-12T09:15:00+05:30",
    created_at: "2026-12-12T09:15:05+05:30",
    read: false,
    ...over,
  };
}

// The id=4 event is yesterday-dated: buildIntradayTriggered drops it, so the
// loaded story shows 3 triggered rows while naming the filter honestly.
const STORY_EVENTS: Record<string, unknown>[] = [
  storyEvent({}),
  storyEvent({
    id: 2,
    event_type: "price_move_spike",
    entity_id: "TCS",
    symbol: "TCS",
    severity: "info",
    title: "TCS spiked +3.2% in 5m",
    occurred_at: "2026-12-12T09:45:00+05:30",
    created_at: "2026-12-12T09:45:05+05:30",
    read: true,
  }),
  storyEvent({
    id: 3,
    event_type: "watch_sma_cross",
    entity_id: "HDFCBANK",
    symbol: "HDFCBANK",
    title: "HDFCBANK crossed above SMA20",
    occurred_at: null,
    created_at: "2026-12-12T08:30:00+05:30",
    read: true,
  }),
  storyEvent({
    id: 4,
    title: "RELIANCE crossed above ₹2,300 (yesterday)",
    occurred_at: "2026-12-11T15:29:00+05:30",
    created_at: "2026-12-11T15:29:05+05:30",
  }),
];

const STORY_WATCHLIST_ITEMS: Record<string, unknown>[] = [
  {
    id: "item-1",
    symbol: "RELIANCE",
    market: "india",
    alerts: [
      {
        id: "rule-1",
        kind: "price_above",
        enabled: true,
        params: { threshold: 2400, hysteresis_pct: 0 },
      },
      {
        id: "rule-2",
        kind: "pct_move_5m",
        enabled: false,
        params: { threshold_pct: 2, direction: "up" },
      },
    ],
  },
  {
    id: "item-2",
    symbol: "TCS",
    market: "india",
    alerts: [
      {
        id: "rule-3",
        kind: "sma_cross",
        enabled: true,
        params: { period: 20, timeframe: "1D", direction: "above", hysteresis_pct: 0.1 },
      },
    ],
  },
];

const STORY_TRIGGERED: IntradayTriggeredBuild = buildIntradayTriggered(STORY_EVENTS, STORY_NOW);
const STORY_WATCHING_ROWS: IntradayWatchingRow[] = flattenIntradayWatchingRows(
  STORY_WATCHLIST_ITEMS,
  STORY_TRIGGERED,
);
const EMPTY_TRIGGERED: IntradayTriggeredBuild = buildIntradayTriggered([], STORY_NOW);

interface AlertsStoryState {
  triggered?: IntradayTriggeredBuild;
  watchingRows?: IntradayWatchingRow[];
  triggeredLoading?: boolean;
  triggeredError?: string | null;
  watchingLoading?: boolean;
  watchingError?: string | null;
  initialTab?: IntradayAlertsTab;
}

function alertsStory(state: AlertsStoryState = {}) {
  return solidStory(() => {
    const triggered = state.triggered ?? STORY_TRIGGERED;
    const watchingRows = state.watchingRows ?? STORY_WATCHING_ROWS;
    const [tab, setTab] = createSignal<IntradayAlertsTab>(state.initialTab ?? "triggered");
    const [typeFilter, setTypeFilter] = createSignal<IntradayAlertTypeFilter>("all");
    const [last, setLast] = createSignal("—");
    const counts = createMemo(() => countIntradayTriggeredRows(triggered.rows));
    const visible = createMemo(() =>
      filterIntradayTriggeredRows(triggered.rows, typeFilter()).slice(0, INTRADAY_ALERTS_MAX_ROWS),
    );
    const visibleWatching = createMemo(() =>
      watchingRows.slice(0, INTRADAY_ALERTS_MAX_ROWS),
    );
    return (
      <UIProvider forceColorScheme="dark">
        <DemoStack width={880}>
          <DemoPanel title="Intraday alerts" testId="story-intraday-alerts-frame">
            <div style={{ height: "420px" }}>
              <IntradayAlertsView
                tab={tab()}
                onTabChange={setTab}
                typeFilter={typeFilter()}
                onTypeFilterChange={setTypeFilter}
                triggeredRows={visible()}
                triggeredCounts={counts()}
                triggeredLoading={state.triggeredLoading ?? false}
                triggeredError={state.triggeredError ?? null}
                watchingRows={visibleWatching()}
                watchingCount={watchingRows.length}
                watchingLoading={state.watchingLoading ?? false}
                watchingError={state.watchingError ?? null}
                onRefresh={() => setLast("refresh requested (no fetch in a story)")}
                onOpen={(symbol, market) =>
                  setLast(`opened chart: ${symbol}${market ? ` (${market})` : ""}`)
                }
              />
            </div>
            <Text size="xs" c="dimmed" data-testid="story-intraday-alerts-last">
              Last action: {last()}
            </Text>
          </DemoPanel>
        </DemoStack>
      </UIProvider>
    );
  });
}

export const Loaded: Story = {
  name: "IntradayAlertsView (alerts.intraday core) · loaded (triggered)",
  parameters: {
    docs: {
      description: {
        story:
          "Today's triggered alerts (IST) newest-first: an unread RELIANCE watch cross, a TCS spike " +
          "and an HDFCBANK SMA cross timed via its created_at fallback — the yesterday-dated event " +
          "is filtered out by the builder. All/Watch/Spike type chips carry counts; clicking Watching " +
          "shows the enabled rules (disabled excluded) with Triggered-today badges joined from these " +
          "events. Rows are read-only: no dismiss/ack exists in the view.",
      },
    },
  },
  render: () => alertsStory(),
};

export const Watching: Story = {
  name: "IntradayAlertsView (alerts.intraday core) · loaded (watching)",
  parameters: {
    docs: {
      description: {
        story:
          "Watching tab staged directly: enabled watchlist rules flattened to rows with rule-summary " +
          "labels; RELIANCE carries the Triggered-today badge (its watch cross today joins by symbol), " +
          "TCS does not (its today event is a spike, which never badges a watching rule), and the " +
          "disabled pct-move rule is excluded.",
      },
    },
  },
  render: () => alertsStory({ initialTab: "watching" }),
};

export const Loading: Story = {
  name: "IntradayAlertsView (alerts.intraday core) · loading",
  parameters: {
    docs: {
      description: {
        story: "First events fetch in flight with zero rows: the triggered-tab loader renders.",
      },
    },
  },
  render: () =>
    alertsStory({ triggered: EMPTY_TRIGGERED, watchingRows: [], triggeredLoading: true }),
};

export const Empty: Story = {
  name: "IntradayAlertsView (alerts.intraday core) · empty",
  parameters: {
    docs: {
      description: {
        story:
          "Both sources settled empty: triggered shows “No alerts triggered today”; the Watching tab " +
          "shows “No active alert rules — add one from the Market watchlist.” USA desks land here " +
          "too — alerts is the one intraday panel that works off the India-only matrix.",
      },
    },
  },
  render: () => alertsStory({ triggered: EMPTY_TRIGGERED, watchingRows: [] }),
};

export const Error: Story = {
  name: "IntradayAlertsView (alerts.intraday core) · error (triggered only)",
  parameters: {
    docs: {
      description: {
        story:
          "Triggered fetch failed (role=alert + Retry) while the Watching tab keeps its loaded " +
          "rules — the two sections fail independently and neither blanks the other.",
      },
    },
  },
  render: () =>
    alertsStory({
      triggered: EMPTY_TRIGGERED,
      triggeredError: "Notifications unavailable — events request failed",
    }),
};
