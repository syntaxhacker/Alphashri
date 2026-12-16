// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { createMemo, createRoot, createSignal, type Accessor } from "solid-js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UIProvider } from "@/ui";
import type { WatchlistItem } from "@/state/watchlistStore";
import { __resetWatchlistStore } from "@/state/watchlistStore";
import type { DockPanelContext } from "../../dock/types";
import {
  INTRADAY_ALERT_EVENT_TYPES,
  INTRADAY_ALERTS_MAX_ROWS,
  INTRADAY_ALERTS_PANEL,
  buildIntradayTriggered,
  classifyIntradayAlertType,
  countIntradayTriggeredRows,
  filterIntradayTriggeredRows,
  flattenIntradayWatchingRows,
  isIntradayAlertToday,
  parseIntradayAlertsSettings,
  serializeIntradayAlertsSettings,
  useIntradayAlerts,
  type IntradayAlertsWatchingSource,
} from "./intradayAlerts";

// The watchlist store stays real (spec: watching reads through it); only the
// two API boundaries are mocked, at the module the store itself calls.
const ctl = vi.hoisted(() => ({
  fetchEvents: vi.fn(),
  ackEvent: vi.fn(async () => ({ id: 1, read: true, read_at: null })),
  ackAll: vi.fn(async () => ({ acked: 0 })),
  fetchWatchlist: vi.fn(),
  saveWatchlist: vi.fn(async () => {
    throw new Error("saveWatchlist must not be called by the alerts panel");
  }),
  dockOpen: vi.fn(),
  settingsPatches: [] as Record<string, unknown>[],
}));

vi.mock("@/api/notifier", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/notifier")>();
  return {
    ...actual,
    fetchNotifierEvents: ctl.fetchEvents,
    ackNotifierEvent: ctl.ackEvent,
    ackAllNotifierEvents: ctl.ackAll,
  };
});

vi.mock("@/api/watchlist", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/watchlist")>();
  return { ...actual, fetchWatchlist: ctl.fetchWatchlist, saveWatchlist: ctl.saveWatchlist };
});

vi.mock("../../common/symbolDockContext", async () => {
  const actual = await vi.importActual<typeof import("../../common/symbolDockContext")>(
    "../../common/symbolDockContext",
  );
  return {
    ...actual,
    useSymbolDock: () => ({
      open: ctl.dockOpen,
      preview: vi.fn(),
      endPreview: vi.fn(),
      close: vi.fn(),
      pinned: false,
      setOutlet: vi.fn(),
    }),
  };
});

await import("./intradayAlerts");

/** Fixed "now": 2026-12-12 10:00 IST. */
const NOW = new Date("2026-12-12T10:00:00+05:30");

const makeEvent = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id: 1,
  uuid: null,
  event_type: "watch_price_cross",
  entity_kind: "symbol",
  entity_id: "RELIANCE",
  symbol: "RELIANCE",
  sector: null,
  direction: null,
  severity: "warning",
  title: "RELIANCE crossed above ₹2,400",
  body: null,
  payload: {},
  payload_json: "{}",
  dedupe_key: null,
  user_id: 1,
  source_job_id: null,
  occurred_at: "2026-12-12T09:15:00+05:30",
  created_at: "2026-12-12T09:15:05+05:30",
  updated_at: null,
  read: false,
  read_at: null,
  ...over,
});

const watchlistFixture = (): WatchlistItem[] =>
  [
    {
      id: "item-1",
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
          params: { threshold: 2400, hysteresis_pct: 0 },
        },
        {
          id: "rule-2",
          kind: "pct_move_5m",
          enabled: false,
          cooldown_sec: null,
          severity_floor: null,
          telegram: false,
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
          cooldown_sec: null,
          severity_floor: null,
          telegram: false,
          params: { period: 20, timeframe: "1D", direction: "above", hysteresis_pct: 0.1 },
        },
        {
          id: "rule-4",
          kind: "pct_move_5m",
          enabled: true,
          cooldown_sec: null,
          severity_floor: null,
          telegram: false,
          params: { threshold_pct: 2, direction: "up" },
        },
      ],
    },
  ] as WatchlistItem[];

function eventsResponse(events: unknown[]): import("@/api/notifier").NotifierEventsResponse {
  return { events, unread_count: 0, next_cursor: null } as unknown as import("@/api/notifier").NotifierEventsResponse;
}

function stubEventsByType(map: Record<string, unknown[]>) {
  ctl.fetchEvents.mockImplementation(async (params: { type?: string }) =>
    eventsResponse(map[params.type ?? ""] ?? []),
  );
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function flushMicrotasks(rounds = 16) {
  for (let i = 0; i < rounds; i += 1) await Promise.resolve();
}

/* ------------------------------------------------------------------ */
/* Pure: IST-today filter                                              */
/* ------------------------------------------------------------------ */

describe("buildIntradayTriggered — IST session boundaries", () => {
  const idsOf = (events: unknown[]) => buildIntradayTriggered(events, NOW).rows.map((r) => r.id);

  it("yesterday 23:59 IST is excluded, today 00:01 IST is included", () => {
    const ids = idsOf([
      makeEvent({ id: 1, occurred_at: "2026-12-11T23:59:00+05:30" }),
      makeEvent({ id: 2, occurred_at: "2026-12-12T00:01:00+05:30" }),
    ]);
    expect(ids).toEqual([2]);
  });

  it("keys by IST date, not UTC date", () => {
    // 19:00Z on 11 Dec is 00:30 IST on 12 Dec → today. 04:00Z on 12 Dec is 09:30 IST.
    const ids = idsOf([
      makeEvent({ id: 1, occurred_at: "2026-12-11T19:00:00Z" }),
      makeEvent({ id: 2, occurred_at: "2026-12-12T04:00:00Z" }),
      // 18:45Z on 12 Dec is 00:15 IST on 13 Dec → tomorrow (and future).
      makeEvent({ id: 3, occurred_at: "2026-12-12T18:45:00Z" }),
    ]);
    expect(ids).toEqual([2, 1]);
  });

  it("falls back to created_at when occurred_at is null; invalid stamps excluded", () => {
    const ids = idsOf([
      makeEvent({ id: 1, occurred_at: null, created_at: "2026-12-12T08:00:00+05:30" }),
      makeEvent({ id: 2, occurred_at: "not-a-date", created_at: null }),
      makeEvent({ id: 3, occurred_at: "not-a-date", created_at: "also-bad" }),
      makeEvent({ id: 4, occurred_at: null, created_at: null }),
    ]);
    expect(ids).toEqual([1]);
  });

  it("future events are excluded even on today's IST date", () => {
    const ids = idsOf([
      makeEvent({ id: 1, occurred_at: "2026-12-12T23:00:00+05:30" }),
      makeEvent({ id: 2, occurred_at: new Date(NOW.getTime() + 60_000).toISOString() }),
      makeEvent({ id: 3, occurred_at: NOW.toISOString() }),
    ]);
    expect(ids).toEqual([3]);
  });

  it("naive stamps pin to IST wall clock and label HH:MM IST", () => {
    const build = buildIntradayTriggered(
      [makeEvent({ id: 7, occurred_at: "2026-12-12T09:20:00" })],
      NOW,
    );
    expect(build.rows).toHaveLength(1);
    expect(build.rows[0]?.timeLabel).toBe("09:20");
    expect(isIntradayAlertToday(makeEvent({ occurred_at: "2026-12-11T09:20:00" }), NOW)).toBe(false);
  });

  it("dedupes by id (last wins) and sorts newest first, id desc on ties", () => {
    const build = buildIntradayTriggered(
      [
        makeEvent({ id: 1, title: "old copy", occurred_at: "2026-12-12T09:00:00+05:30" }),
        makeEvent({ id: 2, occurred_at: "2026-12-12T09:30:00+05:30" }),
        makeEvent({ id: 1, title: "new copy", occurred_at: "2026-12-12T09:00:00+05:30" }),
        makeEvent({ id: 3, occurred_at: "2026-12-12T09:30:00+05:30" }),
      ],
      NOW,
    );
    expect(build.rows.map((r) => r.id)).toEqual([3, 2, 1]);
    expect(build.rows[2]?.title).toBe("new copy");
  });

  it("malformed events are skipped, never thrown on", () => {
    const build = buildIntradayTriggered(
      [
        null,
        undefined,
        42,
        "nope",
        [],
        {},
        makeEvent({ id: "1" }),
        makeEvent({ id: 2, event_type: "" }),
        makeEvent({ id: Number.NaN }),
        makeEvent({ id: 5, event_type: "watch_price_cross" }),
      ] as unknown[],
      NOW,
    );
    expect(build.rows.map((r) => r.id)).toEqual([5]);
  });
});

/* ------------------------------------------------------------------ */
/* Pure: type classification / filter / counts                         */
/* ------------------------------------------------------------------ */

describe("type chips", () => {
  const events = [
    makeEvent({ id: 1, event_type: "watch_price_cross", occurred_at: "2026-12-12T09:00:00+05:30" }),
    makeEvent({ id: 2, event_type: "watch_sma_cross", occurred_at: "2026-12-12T09:05:00+05:30" }),
    makeEvent({ id: 3, event_type: "price_move_spike", occurred_at: "2026-12-12T09:10:00+05:30" }),
    makeEvent({ id: 4, event_type: "some_future_type", occurred_at: "2026-12-12T09:15:00+05:30" }),
  ];

  it("classifies watch_* as watch and everything else as spike", () => {
    expect(classifyIntradayAlertType("watch_price_cross")).toBe("watch");
    expect(classifyIntradayAlertType("price_move_spike")).toBe("spike");
    expect(classifyIntradayAlertType("other")).toBe("spike");
  });

  it("counts and filters by class", () => {
    const rows = buildIntradayTriggered(events, NOW).rows;
    expect(countIntradayTriggeredRows(rows)).toEqual({ all: 4, watch: 2, spike: 2 });
    expect(filterIntradayTriggeredRows(rows, "watch").map((r) => r.id)).toEqual([2, 1]);
    expect(filterIntradayTriggeredRows(rows, "spike").map((r) => r.id)).toEqual([4, 3]);
    expect(filterIntradayTriggeredRows(rows, "all")).toHaveLength(4);
  });
});

/* ------------------------------------------------------------------ */
/* Pure: watching flatten + triggered badge                            */
/* ------------------------------------------------------------------ */

describe("flattenIntradayWatchingRows", () => {
  it("keeps enabled rules only, with store rule labels and currency by market", () => {
    const build = buildIntradayTriggered([], NOW);
    const rows = flattenIntradayWatchingRows(watchlistFixture(), build);
    expect(rows.map((r) => r.ruleId)).toEqual(["rule-1", "rule-3", "rule-4"]);
    expect(rows[0]?.label).toContain("Price crosses above ₹2,400");
    expect(rows[1]?.label).toContain("SMA20");
    expect(rows[2]?.label).toContain("5m move ≥ 2%");
  });

  it("joins the triggered-today badge via watchTriggeredSymbol (any-market)", () => {
    const build = buildIntradayTriggered(
      [makeEvent({ id: 1, symbol: "RELIANCE", event_type: "watch_price_cross" })],
      NOW,
    );
    const rows = flattenIntradayWatchingRows(watchlistFixture(), build);
    expect(rows.find((r) => r.ruleId === "rule-1")?.triggeredToday).toBe(true);
    expect(rows.find((r) => r.ruleId === "rule-3")?.triggeredToday).toBe(false);
  });

  it("market-scoped watch events only badge the matching market", () => {
    const build = buildIntradayTriggered(
      [
        makeEvent({
          id: 1,
          symbol: "AAPL",
          entity_id: "AAPL",
          event_type: "watch_price_cross",
          payload: { market: "america", symbol: "AAPL" },
        }),
      ],
      NOW,
    );
    const items = [
      { id: "i1", symbol: "AAPL", market: "india", alerts: [{ id: "r-in", kind: "price_above", enabled: true, params: { threshold: 100 } }] },
      { id: "i2", symbol: "AAPL", market: "usa", alerts: [{ id: "r-us", kind: "price_above", enabled: true, params: { threshold: 100 } }] },
    ];
    const rows = flattenIntradayWatchingRows(items, build);
    expect(rows.find((r) => r.ruleId === "r-in")?.triggeredToday).toBe(false);
    expect(rows.find((r) => r.ruleId === "r-us")?.triggeredToday).toBe(true);
    expect(rows.find((r) => r.ruleId === "r-us")?.label).toContain("$100");
  });

  it("spike events never badge a watching rule", () => {
    const build = buildIntradayTriggered(
      [makeEvent({ id: 1, symbol: "RELIANCE", event_type: "price_move_spike" })],
      NOW,
    );
    const rows = flattenIntradayWatchingRows(watchlistFixture(), build);
    expect(rows.every((r) => r.triggeredToday === false)).toBe(true);
  });

  it("malformed items/rules are skipped per row", () => {
    const rows = flattenIntradayWatchingRows(
      [
        null,
        42,
        { id: "x1" },
        { id: "x2", symbol: "  ", alerts: [] },
        { id: "x3", symbol: "INFY", alerts: "nope" },
        {
          id: "x4",
          symbol: "INFY",
          market: "india",
          alerts: [
            null,
            { enabled: true },
            { id: "ok", kind: "pct_move_day", enabled: true, params: { threshold_pct: 3, direction: "any" } },
          ],
        },
      ] as unknown[],
      buildIntradayTriggered([], NOW),
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]?.symbol).toBe("INFY");
    expect(rows[0]?.label).toContain("1D move ≥ 3%");
  });
});

/* ------------------------------------------------------------------ */
/* Pure: settings                                                      */
/* ------------------------------------------------------------------ */

describe("settings parser", () => {
  it("accepts only known tab/typeFilter ids", () => {
    expect(parseIntradayAlertsSettings({ tab: "watching", typeFilter: "spike" })).toEqual({
      tab: "watching",
      typeFilter: "spike",
    });
    expect(parseIntradayAlertsSettings({ tab: "bogus", typeFilter: 3 })).toEqual({});
    expect(parseIntradayAlertsSettings(null)).toEqual({});
  });

  it("serializes to a patch that parses back", () => {
    const patch = serializeIntradayAlertsSettings({ tab: "watching", typeFilter: "watch" });
    expect(patch).toEqual({ tab: "watching", typeFilter: "watch" });
    expect(parseIntradayAlertsSettings(patch)).toEqual({ tab: "watching", typeFilter: "watch" });
  });
});

/* ------------------------------------------------------------------ */
/* Hook: per-tab state isolation                                       */
/* ------------------------------------------------------------------ */

function makeSource(initialItems: WatchlistItem[]) {
  const [items] = createSignal<readonly WatchlistItem[]>(initialItems);
  const [loading] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const reload = vi.fn(async () => items());
  const source: IntradayAlertsWatchingSource = { items, loading, error, reload };
  return { source, setError, reload };
}

describe("useIntradayAlerts hook", () => {
  it("starts loading, then resolves today's rows only", async () => {
    const gate = deferred<ReturnType<typeof eventsResponse>>();
    const fetchEvents = vi.fn(() => gate.promise);
    const { source } = makeSource(watchlistFixture());
    let hook!: ReturnType<typeof useIntradayAlerts>;
    const dispose = createRoot((done) => {
      hook = useIntradayAlerts(source, { fetchEvents, now: () => NOW });
      return done;
    });
    await flushMicrotasks(3);
    expect(hook.triggeredLoading()).toBe(true);
    gate.resolve(
      eventsResponse([
        makeEvent({ id: 1 }),
        makeEvent({ id: 2, occurred_at: "2026-12-11T09:15:00+05:30" }),
      ]),
    );
    await flushMicrotasks();
    expect(hook.triggeredLoading()).toBe(false);
    expect(hook.triggeredError()).toBeNull();
    expect(hook.triggeredRows().map((r) => r.id)).toEqual([1]);
    dispose();
  });

  it("all event types failing sets the triggered error but watching still rows", async () => {
    const fetchEvents = vi.fn(async () => {
      throw new Error("events down");
    });
    const { source } = makeSource(watchlistFixture());
    let hook!: ReturnType<typeof useIntradayAlerts>;
    const dispose = createRoot((done) => {
      hook = useIntradayAlerts(source, { fetchEvents, now: () => NOW });
      return done;
    });
    await flushMicrotasks();
    expect(hook.triggeredError()).toContain("events down");
    expect(hook.triggeredRows()).toEqual([]);
    expect(hook.watchingRows().map((r) => r.ruleId)).toEqual(["rule-1", "rule-3", "rule-4"]);
    dispose();
  });

  it("one event type failing still renders the fulfilled types, no error", async () => {
    const fetchEvents = vi.fn(async (type: string) => {
      if (type === "watch_sma_cross") throw new Error("sma down");
      return eventsResponse([makeEvent({ id: type === "watch_price_cross" ? 1 : 2, event_type: type })]);
    });
    const { source } = makeSource([]);
    let hook!: ReturnType<typeof useIntradayAlerts>;
    const dispose = createRoot((done) => {
      hook = useIntradayAlerts(source, { fetchEvents, now: () => NOW });
      return done;
    });
    await flushMicrotasks();
    expect(hook.triggeredError()).toBeNull();
    expect(hook.triggeredRows().map((r) => r.id).sort()).toEqual([1, 2]);
    dispose();
  });

  it("a watching-source error leaves triggered rows untouched", async () => {
    const fetchEvents = vi.fn(async () => eventsResponse([makeEvent({ id: 9 })]));
    const { source, setError } = makeSource(watchlistFixture());
    let hook!: ReturnType<typeof useIntradayAlerts>;
    const dispose = createRoot((done) => {
      hook = useIntradayAlerts(source, { fetchEvents, now: () => NOW });
      return done;
    });
    await flushMicrotasks();
    setError("watch down");
    expect(hook.watchingError()).toBe("watch down");
    expect(hook.triggeredRows().map((r) => r.id)).toEqual([9]);
    expect(hook.triggeredError()).toBeNull();
    dispose();
  });

  it("empty event fetch settles to empty + no error; refresh refetches", async () => {
    const fetchEvents = vi.fn(async () => eventsResponse([]));
    const { source } = makeSource([]);
    let hook!: ReturnType<typeof useIntradayAlerts>;
    const dispose = createRoot((done) => {
      hook = useIntradayAlerts(source, { fetchEvents, now: () => NOW });
      return done;
    });
    await flushMicrotasks();
    expect(hook.triggeredLoading()).toBe(false);
    expect(hook.triggeredRows()).toEqual([]);
    expect(hook.triggeredError()).toBeNull();

    fetchEvents.mockImplementation(async () => eventsResponse([makeEvent({ id: 3 })]));
    hook.refresh();
    await flushMicrotasks();
    expect(hook.triggeredRows().map((r) => r.id)).toEqual([3]);
    dispose();
  });
});

/* ------------------------------------------------------------------ */
/* Component: spec-mounted through the exported panel spec             */
/* ------------------------------------------------------------------ */

const CTX: Accessor<DockPanelContext> = () => ({ market: "india" });

function MountSpec(props: { initialSettings?: Record<string, unknown> }) {
  const spec = INTRADAY_ALERTS_PANEL;
  const ctx = CTX;
  const data = createMemo(() => spec.data?.(ctx));
  const [settings, setSettings] = createSignal<Record<string, unknown>>(props.initialSettings ?? {});
  return (
    <>
      {spec.mount(ctx, {
        data,
        commands: spec.commands ?? {},
        settings,
        onSettingsChange: (patch) => {
          ctl.settingsPatches.push(patch);
          setSettings((prev) => ({ ...prev, ...patch }));
        },
      })}
    </>
  );
}

function renderPanel(initialSettings?: Record<string, unknown>) {
  return render(() => (
    <UIProvider>
      <MountSpec initialSettings={initialSettings} />
    </UIProvider>
  ));
}

beforeEach(() => {
  // Pin the wall clock to the fixtures' IST day: the panel reads real
  // `new Date()` for its today filter, so an unpinned date rots the suite
  // the day after NOW. Only Date is faked — timers stay real for findBy.
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOW);
  __resetWatchlistStore();
  ctl.fetchEvents.mockReset();
  ctl.ackEvent.mockClear();
  ctl.ackAll.mockClear();
  ctl.fetchWatchlist.mockReset();
  ctl.saveWatchlist.mockClear();
  ctl.dockOpen.mockClear();
  ctl.settingsPatches = [];
  stubEventsByType({
    watch_price_cross: [makeEvent({ id: 1 })],
    watch_sma_cross: [],
    price_move_spike: [
      makeEvent({
        id: 2,
        event_type: "price_move_spike",
        symbol: "AAPL",
        entity_id: "AAPL",
        title: "AAPL spiked +4.2%",
        severity: "high",
        read: true,
        payload: { market: "america" },
        occurred_at: "2026-12-12T09:45:00+05:30",
      }),
    ],
  });
  ctl.fetchWatchlist.mockResolvedValue({ items: watchlistFixture(), revision: "r1" });
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  __resetWatchlistStore();
});

describe("alerts.intraday — spec", () => {
  it("carries the spec §5 identity", () => {
    expect(INTRADAY_ALERTS_PANEL.id).toBe("alerts.intraday");
    expect(INTRADAY_ALERTS_PANEL.page).toBe("screener");
    expect(INTRADAY_ALERTS_PANEL.title).toBe("INTRADAY ALERTS");
    expect(INTRADAY_ALERTS_PANEL.size).toBe(1);
    expect(INTRADAY_ALERTS_PANEL.minWidth).toBe(340);
    expect(INTRADAY_ALERTS_PANEL.singleton).toBe(true);
    expect(INTRADAY_ALERTS_PANEL.requires).toEqual([]);
  });
});

describe("alerts.intraday — render", () => {
  it("shows today's triggered rows with IST time, severity, unread dot, footer count", async () => {
    renderPanel();
    const aapl = await screen.findByTestId("intraday-alerts-triggered-row-2");
    const reliance = screen.getByTestId("intraday-alerts-triggered-row-1");
    // Newest first: 09:45 before 09:15.
    expect(aapl.compareDocumentPosition(reliance) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(aapl).getByTestId("intraday-alerts-triggered-time-2")).toHaveTextContent("09:45");
    expect(aapl).toHaveTextContent("AAPL spiked +4.2%");
    expect(aapl).toHaveTextContent("high");
    expect(within(aapl).queryByTestId("intraday-alerts-triggered-unread-2")).not.toBeInTheDocument();
    expect(within(reliance).getByTestId("intraday-alerts-triggered-unread-1")).toBeInTheDocument();
    expect(screen.getByTestId("intraday-alerts-footer")).toHaveTextContent("2 triggered today");
    expect(screen.getByTestId("intraday-alerts-tab-triggered")).toHaveTextContent("Triggered (2)");
    expect(screen.getByTestId("intraday-alerts-tab-watching")).toHaveTextContent("Watching (3)");
  });

  it("type chips filter by class with counts and persist the choice", async () => {
    renderPanel();
    await screen.findByTestId("intraday-alerts-triggered-row-1");
    expect(screen.getByTestId("intraday-alerts-type-all")).toHaveTextContent("All (2)");
    expect(screen.getByTestId("intraday-alerts-type-watch")).toHaveTextContent("Watch (1)");
    expect(screen.getByTestId("intraday-alerts-type-spike")).toHaveTextContent("Spike (1)");

    fireEvent.click(screen.getByTestId("intraday-alerts-type-spike"));
    await waitFor(() => {
      expect(screen.queryByTestId("intraday-alerts-triggered-row-1")).not.toBeInTheDocument();
    });
    expect(screen.getByTestId("intraday-alerts-triggered-row-2")).toBeInTheDocument();
    expect(screen.getByTestId("intraday-alerts-type-spike")).toHaveAttribute("aria-pressed", "true");
    expect(ctl.settingsPatches).toContainEqual({ tab: "triggered", typeFilter: "spike" });
  });

  it("tabs swap bodies; watching shows enabled rules with the triggered badge", async () => {
    renderPanel();
    await screen.findByTestId("intraday-alerts-triggered-row-1");
    fireEvent.click(screen.getByTestId("intraday-alerts-tab-watching"));
    const row = await screen.findByTestId("intraday-alerts-watching-row-item-1:rule-1");
    expect(screen.queryByTestId("intraday-alerts-triggered-list")).not.toBeInTheDocument();
    expect(row).toHaveTextContent("RELIANCE");
    expect(row).toHaveTextContent("Price crosses above ₹2,400");
    expect(within(row).getByTestId("intraday-alerts-watching-triggered-rule-1")).toHaveTextContent("Triggered today");
    // Disabled rule never renders.
    expect(screen.queryByTestId("intraday-alerts-watching-row-item-1:rule-2")).not.toBeInTheDocument();
    expect(ctl.settingsPatches).toContainEqual({ tab: "watching", typeFilter: "all" });
  });

  it("a persisted tab seeds the initial body", async () => {
    renderPanel({ tab: "watching" });
    expect(await screen.findByTestId("intraday-alerts-watching-row-item-2:rule-4")).toBeInTheDocument();
    expect(screen.getByTestId("intraday-alerts-tab-watching")).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByTestId("intraday-alerts-triggered-list")).not.toBeInTheDocument();
  });

  it("row clicks open the dock chart with symbol and market", async () => {
    renderPanel();
    const reliance = await screen.findByTestId("intraday-alerts-triggered-row-1");
    fireEvent.click(reliance);
    expect(ctl.dockOpen.mock.calls[0]).toEqual(["RELIANCE", "chart", "india"]);

    fireEvent.click(screen.getByTestId("intraday-alerts-triggered-row-2"));
    expect(ctl.dockOpen.mock.calls[1]).toEqual(["AAPL", "chart", "usa"]);

    fireEvent.click(screen.getByTestId("intraday-alerts-tab-watching"));
    fireEvent.click(await screen.findByTestId("intraday-alerts-watching-row-item-2:rule-3"));
    expect(ctl.dockOpen.mock.calls[2]).toEqual(["TCS", "chart", "india"]);
    expect(ctl.dockOpen).toHaveBeenCalledTimes(3);
  });

  it("is GET-only: viewing, tabbing and refreshing never ack or save", async () => {
    renderPanel();
    await screen.findByTestId("intraday-alerts-triggered-row-1");
    fireEvent.click(screen.getByTestId("intraday-alerts-tab-watching"));
    await screen.findByTestId("intraday-alerts-watching-row-item-1:rule-1");
    const refreshBtn = screen.getByTestId("intraday-alerts-refresh");
    expect(refreshBtn.querySelector("svg")).not.toBeNull();
    expect(refreshBtn.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    expect(refreshBtn).not.toHaveTextContent("⟳");
    expect(refreshBtn.textContent?.trim()).toBe("");
    fireEvent.click(refreshBtn);
    await waitFor(() => {
      expect(ctl.fetchWatchlist.mock.calls.length).toBeGreaterThan(1);
    });
    expect(ctl.ackEvent).not.toHaveBeenCalled();
    expect(ctl.ackAll).not.toHaveBeenCalled();
    expect(ctl.saveWatchlist).not.toHaveBeenCalled();
    const types = ctl.fetchEvents.mock.calls.map((call) => (call[0] as { type?: string }).type);
    expect(new Set(types)).toEqual(new Set<string>(INTRADAY_ALERT_EVENT_TYPES));
    for (const call of ctl.fetchEvents.mock.calls) {
      expect((call[0] as { limit?: number }).limit).toBe(100);
    }
  });

  it("loading state renders while the first fetches are in flight", async () => {
    const gate = deferred<ReturnType<typeof eventsResponse>>();
    ctl.fetchEvents.mockImplementation(() => gate.promise);
    renderPanel();
    expect(await screen.findByTestId("intraday-alerts-triggered-loading")).toHaveTextContent("Loading today's alerts…");
    const refreshBtn = screen.getByTestId("intraday-alerts-refresh");
    expect(refreshBtn).toHaveAttribute("aria-busy", "true");
    expect(refreshBtn).toBeDisabled();
    expect(refreshBtn.querySelector("svg")).toBeNull();
    gate.resolve(eventsResponse([makeEvent({ id: 1 })]));
    expect(await screen.findByTestId("intraday-alerts-triggered-row-1")).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByTestId("intraday-alerts-refresh")).not.toHaveAttribute("aria-busy", "true");
    });
    expect(screen.getByTestId("intraday-alerts-refresh")).not.toBeDisabled();
  });

  it("a triggered row with no symbol renders as a non-interactive row, not a button", async () => {
    stubEventsByType({
      watch_price_cross: [
        makeEvent({ id: 1 }),
        makeEvent({
          id: 7,
          symbol: null,
          entity_kind: "feed",
          entity_id: null,
          title: "System notice",
          payload: {},
        }),
      ],
      watch_sma_cross: [],
      price_move_spike: [],
    });
    renderPanel();
    const noSymbol = await screen.findByTestId("intraday-alerts-triggered-row-7");
    expect(noSymbol.tagName).toBe("DIV");
    expect(noSymbol.className).not.toContain("hover:");
    expect(noSymbol).toHaveTextContent("System notice");
    expect(noSymbol).toHaveTextContent("—");
    fireEvent.click(noSymbol);
    expect(ctl.dockOpen).not.toHaveBeenCalled();
    const withSymbol = screen.getByTestId("intraday-alerts-triggered-row-1");
    expect(withSymbol.tagName).toBe("BUTTON");
    expect(withSymbol.className).toContain("hover:");
  });

  it("triggered failure shows its error + retry, and watching still renders", async () => {
    ctl.fetchEvents.mockRejectedValue(new Error("events down"));
    renderPanel();
    const error = await screen.findByTestId("intraday-alerts-triggered-error");
    expect(error).toHaveTextContent("events down");
    fireEvent.click(screen.getByTestId("intraday-alerts-tab-watching"));
    expect(await screen.findByTestId("intraday-alerts-watching-row-item-1:rule-1")).toBeInTheDocument();
  });

  it("watchlist failure shows its error on the Watching tab, triggered still renders", async () => {
    ctl.fetchWatchlist.mockRejectedValue(new Error("watch down"));
    renderPanel();
    await screen.findByTestId("intraday-alerts-triggered-row-1");
    fireEvent.click(screen.getByTestId("intraday-alerts-tab-watching"));
    const error = await screen.findByTestId("intraday-alerts-watching-error");
    expect(error).toHaveTextContent("watch down");
    fireEvent.click(screen.getByTestId("intraday-alerts-tab-triggered"));
    expect(await screen.findByTestId("intraday-alerts-triggered-row-2")).toBeInTheDocument();
    expect(ctl.ackEvent).not.toHaveBeenCalled();
  });

  it("empty states per tab carry the spec copy", async () => {
    stubEventsByType({ watch_price_cross: [], watch_sma_cross: [], price_move_spike: [] });
    ctl.fetchWatchlist.mockResolvedValue({ items: [], revision: null });
    renderPanel();
    expect(await screen.findByTestId("intraday-alerts-triggered-empty")).toHaveTextContent("No alerts triggered today");
    fireEvent.click(screen.getByTestId("intraday-alerts-tab-watching"));
    expect(await screen.findByTestId("intraday-alerts-watching-empty")).toHaveTextContent("No active alert rules — add one from the Market watchlist.");
  });

  it("malformed events from the wire are skipped, valid rows still render", async () => {
    stubEventsByType({
      watch_price_cross: [
        null,
        { id: "bad" },
        makeEvent({ id: 8, occurred_at: "garbage", created_at: null }),
        makeEvent({ id: 9, title: "Good row" }),
      ],
      watch_sma_cross: [],
      price_move_spike: [],
    });
    renderPanel();
    expect(await screen.findByTestId("intraday-alerts-triggered-row-9")).toHaveTextContent("Good row");
    expect(screen.getAllByTestId(/^intraday-alerts-triggered-row-/)).toHaveLength(1);
  });

  it("caps rendered triggered rows at 60 with a showing line", async () => {
    const many = Array.from({ length: 65 }, (_, i) =>
      makeEvent({
        id: 100 + i,
        event_type: "price_move_spike",
        occurred_at: new Date(NOW.getTime() - i * 60_000).toISOString(),
      }),
    );
    stubEventsByType({ watch_price_cross: [], watch_sma_cross: [], price_move_spike: many });
    renderPanel();
    await screen.findByTestId("intraday-alerts-triggered-row-100");
    expect(screen.getAllByTestId(/^intraday-alerts-triggered-row-/)).toHaveLength(INTRADAY_ALERTS_MAX_ROWS);
    expect(screen.getByTestId("intraday-alerts-footer")).toHaveTextContent("Showing 60 of 65");
    expect(screen.getByTestId("intraday-alerts-footer")).toHaveTextContent("65 triggered today");
  });

  it("refresh re-fetches and new events land on top", async () => {
    renderPanel();
    await screen.findByTestId("intraday-alerts-triggered-row-1");
    stubEventsByType({
      watch_price_cross: [
        makeEvent({ id: 1 }),
        makeEvent({
          id: 5,
          symbol: "INFY",
          entity_id: "INFY",
          title: "INFY crossed above ₹1,800",
          occurred_at: "2026-12-12T09:58:00+05:30",
        }),
      ],
      watch_sma_cross: [],
      price_move_spike: [],
    });
    fireEvent.click(screen.getByTestId("intraday-alerts-refresh"));
    const fresh = await screen.findByTestId("intraday-alerts-triggered-row-5");
    expect(fresh).toHaveTextContent("INFY crossed above ₹1,800");
    expect(fresh.compareDocumentPosition(screen.getByTestId("intraday-alerts-triggered-row-1")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
});
