// @vitest-environment happy-dom
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import { UIProvider } from "@/ui";
import * as palette from "@/ui/palette";
import { createSignal } from "solid-js";
import {
  DEFAULT_NOTIFIER_PREFS,
  groupDrawerEvents,
  NotificationsDrawer,
  notifierPrefsToRows,
  notifierRowsToPrefs,
  notifierTypeLabel,
  resolveNotifierRoute,
  type NotifierEventItem,
  type NotifierTypePref,
} from "./NotificationsDrawer";
import type { NotifierEvent } from "../../api/notifier";

const routerMocks = vi.hoisted(() => ({ navigate: vi.fn() }));

vi.mock("@solidjs/router", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@solidjs/router")>()),
  useNavigate: () => routerMocks.navigate,
}));

const dock = vi.hoisted(() => ({ open: vi.fn() }));

vi.mock("../common/symbolDockContext", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../common/symbolDockContext")>()),
  useSymbolDock: () => ({
    open: dock.open,
    preview: vi.fn(),
    endPreview: vi.fn(),
    close: vi.fn(),
    setOutlet: vi.fn(),
    pinned: false,
  }),
}));

// Fake V501 store handle: store-mode drawer tests mutate `store` fields
// before render and assert the action spies afterwards.
const notifierMock = vi.hoisted(() => ({
  store: {
    events: [] as never[],
    unreadCount: 0,
    todayCount: 0,
    cursor: null as string | null,
    loading: false,
    error: null as string | null,
    prefs: null as never,
    prefsLoading: false,
    prefsError: null as string | null,
  },
  pollOnce: vi.fn(async () => {}),
  ackOne: vi.fn(async (_id: number) => true),
  ackAll: vi.fn(async (_upToId?: number | null) => 0),
  loadMore: vi.fn(async () => false),
  loadPrefs: vi.fn(async () => null),
  savePrefs: vi.fn(async (_prefs: never) => null),
  start: vi.fn(() => () => {}),
  stop: vi.fn(),
}));

vi.mock("../../state/notifierStore", () => ({
  useNotifierStore: () => notifierMock,
}));

function makeEvent(overrides: Partial<NotifierEventItem> = {}): NotifierEventItem {
  return {
    id: 1,
    type: "stock_52w_high_touch",
    entity_kind: "symbol",
    entity_id: "RELIANCE",
    symbol: "RELIANCE",
    sector: null,
    direction: "up",
    severity: "warning",
    title: "RELIANCE touched 52W high",
    body: "Day high reached the prior 52W high",
    payload: {},
    occurred_at: new Date(Date.now() - 10 * 60_000).toISOString(),
    read: false,
    ...overrides,
  };
}

beforeEach(() => {
  localStorage.clear();
});

function renderDrawer(props: Partial<Parameters<typeof NotificationsDrawer>[0]> = {}) {
  return render(() => (
    <UIProvider>
      <NotificationsDrawer opened onClose={vi.fn()} events={[makeEvent()]} {...props} />
    </UIProvider>
  ));
}

async function expandRow(id: number | string) {
  await fireEvent.click(screen.getByTestId(`notifier-row-action-${id}`));
}

async function openRow(id: number | string) {
  await expandRow(id);
  await fireEvent.click(screen.getByTestId(`notifier-row-open-${id}`));
}

describe("NotificationsDrawer", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(notifierMock.store, {
      events: [],
      unreadCount: 0,
      todayCount: 0,
      cursor: null,
      loading: false,
      error: null,
      prefs: null,
      prefsLoading: false,
      prefsError: null,
    });
    notifierMock.pollOnce.mockResolvedValue(undefined);
    notifierMock.ackOne.mockResolvedValue(true);
    notifierMock.ackAll.mockResolvedValue(0);
    notifierMock.loadMore.mockResolvedValue(false);
    notifierMock.loadPrefs.mockResolvedValue(null);
    notifierMock.savePrefs.mockResolvedValue(null);
  });

  afterEach(() => cleanup());

  it("renders a simple collapsed row: entity, move, HH:MM and plain reason, severity only in aria-label", async () => {
    renderDrawer({
      events: [
        makeEvent({ id: 1 }),
        makeEvent({
          id: 2,
          type: "pattern_breakout",
          entity_kind: "pattern",
          entity_id: "INFY",
          symbol: "INFY",
          severity: "high",
          title: "INFY breakout",
          read: true,
          payload: { timeframe: "15m" },
        }),
      ],
      unreadCount: 1,
    });

    const row1 = await screen.findByTestId("notifier-row-1");
    expect(row1).toHaveTextContent("RELIANCE");
    expect(row1.textContent).not.toContain("[52W]");
    expect(row1.textContent).not.toContain("NSE");
    expect(screen.getByTestId("notifier-row-time-1").textContent?.trim()).toMatch(/^\d{2}:\d{2}$/);
    expect(screen.queryByTestId("notifier-row-severity-1")).not.toBeInTheDocument();
    expect(screen.queryByTestId("notifier-row-type-1")).not.toBeInTheDocument();
    expect(row1.textContent).not.toContain("WARN");
    expect(screen.getByTestId("notifier-row-action-1")).toHaveAttribute("aria-label", expect.stringContaining("WARN"));
    expect(screen.getByTestId("notifier-row-line2-1")).toHaveTextContent("Hit 52-week high");
    expect(row1).toHaveAttribute("data-unread", "true");

    const row2 = screen.getByTestId("notifier-row-2");
    expect(row2.textContent).not.toContain("[PATTERN]");
    expect(screen.getByTestId("notifier-row-line2-2")).toHaveTextContent("Pattern breakout");
    expect(row2).toHaveAttribute("data-unread", "false");
  });

  it("filters rows by entity-kind chip", async () => {
    renderDrawer({
      events: [
        makeEvent({ id: 1 }),
        makeEvent({
          id: 3,
          type: "sector_turn_bullish",
          entity_kind: "sector",
          entity_id: "Banking",
          symbol: null,
          sector: "Banking",
          title: "Banking turned bullish",
        }),
      ],
    });

    expect(await screen.findByTestId("notifier-row-3")).toBeInTheDocument();
    await fireEvent.click(screen.getByTestId("notifier-filter-symbol"));
    expect(screen.getByTestId("notifier-row-1")).toBeInTheDocument();
    expect(screen.queryByTestId("notifier-row-3")).not.toBeInTheDocument();

    await fireEvent.click(screen.getByTestId("notifier-filter-all"));
    expect(screen.getByTestId("notifier-row-3")).toBeInTheDocument();
  });

  it("acknowledges visible events once per open (ack-on-view), not while closed", async () => {
    const onAcknowledgeVisible = vi.fn();
    const [opened, setOpened] = createSignal(false);
    render(() => (
      <UIProvider>
        <NotificationsDrawer
          opened={opened()}
          onClose={() => setOpened(false)}
          events={[makeEvent({ id: 1, read: false }), makeEvent({ id: 2, read: true })]}
          onAcknowledgeVisible={onAcknowledgeVisible}
        />
      </UIProvider>
    ));

    expect(onAcknowledgeVisible).not.toHaveBeenCalled();
    setOpened(true);
    await screen.findByTestId("notifier-row-1");
    await waitFor(() => expect(onAcknowledgeVisible).toHaveBeenCalledTimes(1));
    expect(onAcknowledgeVisible).toHaveBeenCalledWith([1]);

    setOpened(false);
    setOpened(true);
    await waitFor(() => expect(onAcknowledgeVisible).toHaveBeenCalledTimes(2));
  });

  it("Mark all read calls the explicit ack-all callback", async () => {
    const onMarkAllRead = vi.fn();
    renderDrawer({ onMarkAllRead, unreadCount: 1 });
    await screen.findByTestId("notifier-row-1");
    await fireEvent.click(screen.getByTestId("notifier-mark-all-read"));
    expect(onMarkAllRead).toHaveBeenCalledTimes(1);
  });

  it("closes via Escape", async () => {
    const onClose = vi.fn();
    renderDrawer({ onClose });
    await screen.findByTestId("notifier-row-1");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("returns focus to the opener (bell) on close", async () => {
    const [opened, setOpened] = createSignal(false);
    render(() => (
      <UIProvider>
        <button type="button" data-testid="bell-focus-target" onClick={() => setOpened(true)}>
          Notifications, 1 unread
        </button>
        <NotificationsDrawer
          opened={opened()}
          onClose={() => setOpened(false)}
          events={[makeEvent()]}
        />
      </UIProvider>
    ));

    const bell = screen.getByTestId("bell-focus-target");
    bell.focus();
    await fireEvent.click(bell);
    await screen.findByTestId("notifier-row-1");

    setOpened(false);
    await waitFor(() => {
      expect(document.activeElement).toBe(bell);
    });
  });

  it("opens an Indian symbol through the dock chart", async () => {
    renderDrawer({});
    const row = await screen.findByTestId("notifier-row-1");
    await openRow(1);
    expect(dock.open).toHaveBeenCalledWith("RELIANCE", "chart", undefined);
    expect(routerMocks.navigate).not.toHaveBeenCalled();
    expect(row).toBeInTheDocument();
  });

  it("routes a US symbol to the dock with market=usa payload (provider builds /chart/{sym}?market=usa)", async () => {
    renderDrawer({
      events: [
        makeEvent({
          id: 4,
          type: "price_move_spike",
          entity_id: "AAPL",
          symbol: "AAPL",
          title: "AAPL moved",
          payload: { market: "usa" },
        }),
      ],
    });
    await screen.findByTestId("notifier-row-4");
    await openRow(4);
    expect(dock.open).toHaveBeenCalledWith("AAPL", "chart", "usa");
  });

  it("routes pattern events to the chart with the payload timeframe via Open", async () => {
    renderDrawer({
      events: [
        makeEvent({
          id: 2,
          type: "pattern_breakout",
          entity_kind: "pattern",
          entity_id: "INFY",
          symbol: "INFY",
          title: "INFY breakout",
          payload: { timeframe: "15m" },
        }),
      ],
    });
    await screen.findByTestId("notifier-row-2");
    await openRow(2);
    expect(routerMocks.navigate).toHaveBeenCalledWith("/chart/INFY?tf=15m");
    expect(dock.open).not.toHaveBeenCalled();
  });

  it("routes sector events to the Market screener drilled into that sector, closing first", async () => {
    const onClose = vi.fn();
    renderDrawer({
      onClose,
      events: [
        makeEvent({
          id: 3,
          type: "sector_turn_bullish",
          entity_kind: "sector",
          entity_id: "Banking",
          symbol: null,
          sector: "Banking",
          title: "Banking turned bullish",
        }),
      ],
    });
    await screen.findByTestId("notifier-row-3");
    await openRow(3);
    expect(routerMocks.navigate).toHaveBeenCalledWith("/screener/market?sector=Banking");
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onClose.mock.invocationCallOrder[0]).toBeLessThan(
      routerMocks.navigate.mock.invocationCallOrder[0]!,
    );
  });

  it("routes sector velocity spikes with spaces in the sector name encoded", async () => {
    renderDrawer({
      events: [
        makeEvent({
          id: 31,
          type: "sector_velocity_spike",
          entity_kind: "sector",
          entity_id: "Consumer Durables",
          symbol: null,
          sector: "Consumer Durables",
          title: "Consumer Durables velocity spike",
        }),
      ],
    });
    await screen.findByTestId("notifier-row-31");
    await openRow(31);
    expect(routerMocks.navigate).toHaveBeenCalledWith(
      "/screener/market?sector=Consumer%20Durables",
    );
  });

  it("closes the drawer before opening the dock for a symbol row", async () => {
    const onClose = vi.fn();
    renderDrawer({ onClose });
    await screen.findByTestId("notifier-row-1");
    await openRow(1);
    expect(dock.open).toHaveBeenCalledWith("RELIANCE", "chart", undefined);
    expect(onClose).toHaveBeenCalledTimes(1);
    // The drawer is a z-1300 slide-over: opening the dock underneath it
    // leaves the chart looking dead, so the close must land first.
    expect(onClose.mock.invocationCallOrder[0]).toBeLessThan(
      dock.open.mock.invocationCallOrder[0]!,
    );
  });

  it("closes the drawer before navigating for a pattern row", async () => {
    const onClose = vi.fn();
    renderDrawer({
      onClose,
      events: [
        makeEvent({
          id: 2,
          type: "pattern_breakout",
          entity_kind: "pattern",
          entity_id: "INFY",
          symbol: "INFY",
          title: "INFY breakout",
          payload: { timeframe: "15m" },
        }),
      ],
    });
    await screen.findByTestId("notifier-row-2");
    await openRow(2);
    expect(routerMocks.navigate).toHaveBeenCalledWith("/chart/INFY?tf=15m");
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onClose.mock.invocationCallOrder[0]).toBeLessThan(
      routerMocks.navigate.mock.invocationCallOrder[0]!,
    );
  });

  it("controlled onEventActivate via Open owns routing and closing (row click expands locally, no auto-close)", async () => {
    const onClose = vi.fn();
    const onEventActivate = vi.fn();
    renderDrawer({ onClose, onEventActivate });
    await screen.findByTestId("notifier-row-1");
    await expandRow(1);
    expect(screen.getByTestId("notifier-row-detail-1")).toBeInTheDocument();
    expect(onEventActivate).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(dock.open).not.toHaveBeenCalled();
    expect(routerMocks.navigate).not.toHaveBeenCalled();
    await fireEvent.click(screen.getByTestId("notifier-row-open-1"));
    expect(onEventActivate).toHaveBeenCalledTimes(1);
    expect(onEventActivate.mock.calls[0]![0]).toMatchObject({ id: 1 });
    expect(onClose).not.toHaveBeenCalled();
    expect(dock.open).not.toHaveBeenCalled();
    expect(routerMocks.navigate).not.toHaveBeenCalled();
  });

  it("routes level events to the symbol chart with the level timeframe", async () => {
    renderDrawer({
      events: [
        makeEvent({
          id: 5,
          type: "sr_level_touch",
          entity_kind: "level",
          entity_id: "TCS",
          symbol: "TCS",
          title: "TCS touched support",
          payload: { timeframe: "1D" },
        }),
      ],
    });
    await screen.findByTestId("notifier-row-5");
    await openRow(5);
    expect(routerMocks.navigate).toHaveBeenCalledWith("/chart/TCS?tf=1D");
  });

  it("routes index events through the dock with the index key", async () => {
    renderDrawer({
      events: [
        makeEvent({
          id: 6,
          type: "index_move_spike",
          entity_kind: "index",
          entity_id: "NIFTY",
          symbol: null,
          title: "NIFTY moved",
        }),
      ],
    });
    await screen.findByTestId("notifier-row-6");
    await openRow(6);
    expect(dock.open).toHaveBeenCalledWith("NIFTY", "chart", undefined);
  });

  it("renders unknown/no-route types inert (expand toggle only, no navigation)", async () => {
    renderDrawer({
      events: [
        makeEvent({
          id: 9,
          type: "mystery_event",
          entity_kind: "mystery",
          entity_id: "???",
          symbol: null,
          title: "Something happened",
        }),
      ],
    });
    await screen.findByTestId("notifier-row-9");
    // No metric builder exists for this type: line 2 falls back to the body.
    expect(screen.getByTestId("notifier-row-line2-9")).toHaveTextContent(
      "Day high reached the prior 52W high",
    );
    expect(screen.getByTestId("notifier-row-action-9")).toBeInTheDocument();
    expect(screen.queryByTestId("notifier-row-detail-9")).not.toBeInTheDocument();
    expect(screen.getByTestId("notifier-clear-9")).toBeInTheDocument();
    expect(dock.open).not.toHaveBeenCalled();
    expect(routerMocks.navigate).not.toHaveBeenCalled();
  });

  it("renders a V501 store-shaped event (event_type, null timestamps) directly", async () => {
    const storeEvent: NotifierEvent = {
      id: 42,
      uuid: "uuid-42",
      event_type: "price_move_spike",
      entity_kind: "symbol",
      entity_id: "RELIANCE",
      symbol: "RELIANCE",
      sector: null,
      direction: "up",
      severity: "high",
      title: "RELIANCE moved 4%",
      body: null,
      payload: { move_pct: 4 },
      payload_json: "{\"move_pct\":4}",
      dedupe_key: "move:RELIANCE:up:1",
      user_id: null,
      source_job_id: null,
      occurred_at: null,
      created_at: new Date(Date.now() - 10 * 60_000).toISOString(),
      updated_at: null,
      read: false,
      read_at: null,
    };
    renderDrawer({ events: [storeEvent] });
    const row = await screen.findByTestId("notifier-row-42");
    expect(row).toHaveTextContent("RELIANCE");
    expect(screen.getByTestId("notifier-row-move-42")).toHaveTextContent("+4.0%");
    expect(row.textContent).not.toContain("[MOVE]");
    expect(screen.getByTestId("notifier-row-line2-42")).toHaveTextContent("Up 4.0% today");
  });

  it("shows the empty state when there are no events", async () => {
    renderDrawer({ events: [] });
    expect(await screen.findByTestId("notifier-empty")).toHaveTextContent(
      "No notifications yet",
    );
    expect(screen.getByTestId("notifier-empty")).toHaveTextContent("market hours");
  });

  it("shows a loading skeleton while loading with no events", async () => {
    renderDrawer({ events: [], loading: true });
    expect(await screen.findByTestId("notifier-loading")).toBeInTheDocument();
    expect(screen.queryByTestId("notifier-empty")).not.toBeInTheDocument();
  });

  it("pages older events via Show more when the store has a cursor", async () => {
    const onLoadMore = vi.fn();
    renderDrawer({ onLoadMore, hasMore: true });
    await screen.findByTestId("notifier-row-1");
    await fireEvent.click(screen.getByTestId("notifier-more"));
    expect(onLoadMore).toHaveBeenCalledTimes(1);
  });

  it("shows an error and retries", async () => {
    const onRetry = vi.fn();
    renderDrawer({ events: [], error: "Could not load notifications.", onRetry });
    expect(await screen.findByTestId("notifier-error")).toBeInTheDocument();
    await fireEvent.click(screen.getByTestId("notifier-error-retry"));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it("wires prefs toggles through an explicit Save (no save on toggle alone)", async () => {
    const onSavePrefs = vi.fn();
    const prefs: NotifierTypePref[] = [
      { type: "stock_52w_high_touch", label: "52W high touch", enabled: true, min_severity: "warning", toast: false, telegram: false },
      { type: "pattern_breakout", label: "Pattern breakout", enabled: true, min_severity: "high", toast: true, telegram: false },
    ];
    renderDrawer({ prefs, onSavePrefs, telegramConfigured: false });

    await screen.findByTestId("notifier-row-1");
    await fireEvent.click(screen.getByTestId("notifier-prefs-toggle"));
    expect(await screen.findByTestId("notifier-prefs")).toBeInTheDocument();

    // Toast is only offered at a high/critical floor (plan §4.3 grey-out).
    expect(screen.getByTestId("notifier-pref-toast-stock_52w_high_touch")).toBeDisabled();
    expect(screen.getByTestId("notifier-pref-telegram-pattern_breakout")).toBeDisabled();

    await fireEvent.click(screen.getByTestId("notifier-pref-enabled-pattern_breakout"));
    expect(onSavePrefs).not.toHaveBeenCalled();

    await fireEvent.click(screen.getByTestId("notifier-prefs-save"));
    expect(onSavePrefs).toHaveBeenCalledTimes(1);
    const saved = (onSavePrefs.mock.calls[0]![0] as NotifierTypePref[]);
    expect(saved.find((p) => p.type === "pattern_breakout")!.enabled).toBe(false);
    expect(saved.find((p) => p.type === "stock_52w_high_touch")!.enabled).toBe(true);
  });

  it("labels each pref switch by its own state (Enabled on, Disabled off)", async () => {
    const prefs: NotifierTypePref[] = [
      { type: "stock_52w_high_touch", label: "52W high touch", enabled: true, min_severity: "warning", toast: false, telegram: false },
      { type: "pattern_breakout", label: "Pattern breakout", enabled: false, min_severity: "high", toast: false, telegram: false },
    ];
    renderDrawer({ prefs, onSavePrefs: vi.fn() });
    await screen.findByTestId("notifier-row-1");
    await fireEvent.click(screen.getByTestId("notifier-prefs-toggle"));
    expect(await screen.findByTestId("notifier-prefs")).toBeInTheDocument();

    const labelOf = (type: string) =>
      screen.getByTestId(`notifier-pref-enabled-${type}`).closest("label")?.textContent ?? "";
    expect(labelOf("stock_52w_high_touch")).toContain("Enabled");
    expect(labelOf("pattern_breakout")).toContain("Disabled");
    expect(labelOf("pattern_breakout")).not.toContain("Enabled");

    await fireEvent.click(screen.getByTestId("notifier-pref-enabled-pattern_breakout"));
    expect(labelOf("pattern_breakout")).toContain("Enabled");
    expect(labelOf("pattern_breakout")).not.toContain("Disabled");
  });
});

describe("NotificationsDrawer slide-over layout (V852)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(notifierMock.store, {
      events: [],
      unreadCount: 0,
      todayCount: 0,
      cursor: null,
      loading: false,
      error: null,
      prefs: null,
      prefsLoading: false,
      prefsError: null,
    });
    notifierMock.pollOnce.mockResolvedValue(undefined);
    notifierMock.ackOne.mockResolvedValue(true);
    notifierMock.ackAll.mockResolvedValue(0);
    notifierMock.loadMore.mockResolvedValue(false);
    notifierMock.loadPrefs.mockResolvedValue(null);
    notifierMock.savePrefs.mockResolvedValue(null);
  });

  afterEach(() => cleanup());

  it("docks the panel to the right edge at min(420px, 94vw) with the drawer elevation token", async () => {
    renderDrawer({ unreadCount: 1 });
    await screen.findByTestId("notifier-row-1");

    const panel = screen.getByTestId("notifier-drawer-panel");
    expect(panel).toHaveAttribute("role", "dialog");
    expect(panel).toHaveAttribute("aria-label", "Notifications (1)");
    for (const cls of [
      "fixed",
      "right-0",
      "top-0",
      "h-dvh",
      "w-[min(420px,94vw)]",
      "bg-fin-surface",
      "border-l",
      "border-fin-border",
      "transition-transform",
      "duration-[var(--motion-duration-base)]",
      "motion-reduce:transition-none",
    ]) {
      expect(panel.className).toContain(cls);
    }
    expect(panel.style.boxShadow).toBe(palette.ELEVATION_DRAWER);
    // Slide-in settles on the first frame (Modal entered-transition pattern).
    await waitFor(() => expect(panel.style.transform).toContain("translateX(0"));

    // Legacy testid survives on the wrapper for AppLayout/e2e consumers.
    const wrapper = screen.getByTestId("notifier-drawer");
    expect(wrapper).toContainElement(panel);
    expect(wrapper).toHaveTextContent("Notifications (1)");
  });

  it("backdrop click closes; panel click does not", async () => {
    const onClose = vi.fn();
    renderDrawer({ onClose });
    await screen.findByTestId("notifier-row-1");

    await fireEvent.click(screen.getByTestId("notifier-drawer-panel"));
    expect(onClose).not.toHaveBeenCalled();

    await fireEvent.click(screen.getByTestId("notifier-drawer-backdrop"));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("close button is labelled Close notifications and closes", async () => {
    const onClose = vi.fn();
    renderDrawer({ onClose });
    await screen.findByTestId("notifier-row-1");

    const close = screen.getByTestId("notifier-drawer-close");
    expect(close).toHaveAccessibleName("Close notifications");
    await fireEvent.click(close);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("renders no panel or backdrop while closed", async () => {
    renderDrawer({ opened: false });
    expect(screen.queryByTestId("notifier-drawer")).not.toBeInTheDocument();
    expect(screen.queryByTestId("notifier-drawer-panel")).not.toBeInTheDocument();
    expect(screen.queryByTestId("notifier-drawer-backdrop")).not.toBeInTheDocument();
  });
});

describe("notifierTypeLabel watch labels (V775)", () => {
  afterEach(() => cleanup());

  it("labels watch_price_cross in sentence case, not the lowercase fallback", () => {
    expect(notifierTypeLabel("watch_price_cross")).toBe("Watch price cross");
  });

  it("labels watch_sma_cross with uppercase SMA", () => {
    expect(notifierTypeLabel("watch_sma_cross")).toBe("Watch SMA cross");
  });

  it("renders a watch-type event row with the catalog label", async () => {
    renderDrawer({
      events: [
        makeEvent({
          id: 11,
          type: "watch_sma_cross",
          entity_kind: "symbol",
          entity_id: "RELIANCE",
          symbol: "RELIANCE",
          title: "RELIANCE crossed SMA20",
        }),
      ],
    });
    const row = await screen.findByTestId("notifier-row-11");
    expect(row.textContent).not.toContain("[SMA]");
    expect(screen.getByTestId("notifier-row-line2-11")).toHaveTextContent("Your alert");
    expect(row).not.toHaveTextContent("watch sma cross");
  });
});

describe("prefs rows: watch exclusion + global defaults (V775 follow-up)", () => {
  afterEach(() => cleanup());

  const ALL_16_CATALOG_TYPES = [
    "sector_turn_bullish",
    "sector_turn_bearish",
    "sector_velocity_spike",
    "stock_52w_high_touch",
    "stock_52w_low_touch",
    "volume_spike_symbol",
    "price_move_spike",
    "nifty500_move_5m",
    "watch_price_cross",
    "index_move_spike",
    "pattern_failed",
    "pattern_breakout",
    "sr_level_touch",
    "sr_level_break",
    "watch_sma_cross",
    "price_surge_legacy",
  ];

  it("(a) a 16-type server record yields 14 rows with no watch rows", () => {
    const stored = { enabled: true, min_severity: "info" as const, toast: false, telegram: false };
    const record = {
      types: Object.fromEntries(ALL_16_CATALOG_TYPES.map((id) => [id, { ...stored }])),
      cooldown_scale: 1,
      telegram_chat_ref: null,
    };
    const rows = notifierPrefsToRows(record);
    expect(rows).toHaveLength(14);
    expect(rows.some((row) => row.type.startsWith("watch_"))).toBe(false);
    expect(rows.map((row) => row.type)).not.toContain("watch_price_cross");
    expect(rows.map((row) => row.type)).not.toContain("watch_sma_cross");
  });

  it("(b) null prefs yield 14 DEFAULT rows incl. the 3 missing globals, no watch", () => {
    const rows = notifierPrefsToRows(null);
    expect(DEFAULT_NOTIFIER_PREFS).toHaveLength(14);
    expect(rows).toHaveLength(14);
    expect(rows).toContainEqual({
      type: "sector_velocity_spike",
      label: "Sector velocity spike",
      enabled: true,
      min_severity: "info",
      toast: false,
      telegram: false,
    });
    expect(rows).toContainEqual({
      type: "volume_spike_symbol",
      label: "Volume spike",
      enabled: true,
      min_severity: "info",
      toast: false,
      telegram: false,
    });
    expect(rows).toContainEqual({
      type: "price_surge_legacy",
      label: "Price surge",
      enabled: true,
      min_severity: "info",
      toast: false,
      telegram: false,
    });
    expect(rows.some((row) => row.type.startsWith("watch_"))).toBe(false);
  });

  it("(c) notifierRowsToPrefs drops injected watch rows", () => {
    const rows: NotifierTypePref[] = [
      ...notifierPrefsToRows(null),
      { type: "watch_price_cross", label: "Watch price cross", enabled: false, min_severity: "critical", toast: true, telegram: true },
      { type: "watch_sma_cross", label: "Watch SMA cross", enabled: false, min_severity: "critical", toast: true, telegram: true },
    ];
    const back = notifierRowsToPrefs(rows, null);
    expect(back.types.watch_price_cross).toBeUndefined();
    expect(back.types.watch_sma_cross).toBeUndefined();
    expect(Object.keys(back.types)).toHaveLength(14);
    expect(back.types.sector_velocity_spike).toEqual({
      enabled: true,
      min_severity: "info",
      toast: false,
      telegram: false,
    });
  });

  it("(e) controlled prefs rows with watch types render no watch toggles and save drops them", async () => {
    const onSavePrefs = vi.fn();
    const prefs: NotifierTypePref[] = [
      { type: "watch_price_cross", label: "Watch price cross", enabled: true, min_severity: "warning", toast: false, telegram: false },
      { type: "watch_sma_cross", label: "Watch SMA cross", enabled: true, min_severity: "warning", toast: false, telegram: false },
      { type: "pattern_breakout", label: "Pattern breakout", enabled: true, min_severity: "high", toast: true, telegram: false },
    ];
    renderDrawer({ prefs, onSavePrefs, telegramConfigured: false });
    await screen.findByTestId("notifier-row-1");
    await fireEvent.click(screen.getByTestId("notifier-prefs-toggle"));
    expect(await screen.findByTestId("notifier-prefs")).toBeInTheDocument();
    expect(screen.queryByTestId("notifier-pref-enabled-watch_price_cross")).not.toBeInTheDocument();
    expect(screen.queryByTestId("notifier-pref-enabled-watch_sma_cross")).not.toBeInTheDocument();
    expect(screen.getByTestId("notifier-pref-enabled-pattern_breakout")).toBeInTheDocument();

    await fireEvent.click(screen.getByTestId("notifier-pref-enabled-pattern_breakout"));
    await fireEvent.click(screen.getByTestId("notifier-prefs-save"));
    expect(onSavePrefs).toHaveBeenCalledTimes(1);
    const saved = onSavePrefs.mock.calls[0]![0] as NotifierTypePref[];
    expect(saved.map((row) => row.type)).toEqual(["pattern_breakout"]);
  });
});

describe("resolveNotifierRoute", () => {
  it("builds a US pattern chart href with market and timeframe", () => {
    const route = resolveNotifierRoute(
      makeEvent({
        type: "pattern_failed",
        entity_kind: "pattern",
        entity_id: "AAPL",
        symbol: "AAPL",
        payload: { market: "usa", timeframe: "15m" },
      }),
    );
    expect(route).toEqual({ kind: "navigate", href: "/chart/AAPL?market=usa&tf=15m" });
  });

  it("routes sector velocity spikes to the Market screener drilled into the sector", () => {
    const route = resolveNotifierRoute(
      makeEvent({
        type: "sector_velocity_spike",
        entity_kind: "sector",
        entity_id: "IT",
        symbol: null,
        sector: "IT",
      }),
    );
    expect(route).toEqual({ kind: "navigate", href: "/screener/market?sector=IT" });
  });

  it("routes sector turns to the Market screener, encoding spaces in the sector name", () => {
    const route = resolveNotifierRoute(
      makeEvent({
        type: "sector_turn_bearish",
        entity_kind: "sector",
        entity_id: "Consumer Durables",
        symbol: null,
        sector: "Consumer Durables",
      }),
    );
    expect(route).toEqual({
      kind: "navigate",
      href: "/screener/market?sector=Consumer%20Durables",
    });
  });

  it("prefers the payload sector, then the sector column, then entity_id", () => {
    const base = { type: "sector_turn_bullish", entity_kind: "sector", symbol: null };
    expect(
      resolveNotifierRoute(
        makeEvent({ ...base, entity_id: "Banking", sector: "Banking", payload: { sector: "IT" } }),
      ),
    ).toEqual({ kind: "navigate", href: "/screener/market?sector=IT" });
    expect(
      resolveNotifierRoute(makeEvent({ ...base, entity_id: "Banking", sector: "Banking" })),
    ).toEqual({ kind: "navigate", href: "/screener/market?sector=Banking" });
    expect(
      resolveNotifierRoute(makeEvent({ ...base, entity_id: "Pharma", sector: null })),
    ).toEqual({ kind: "navigate", href: "/screener/market?sector=Pharma" });
  });

  it("falls through a whitespace-only payload sector to the sector column, then entity_id", () => {
    expect(
      resolveNotifierRoute(
        makeEvent({
          type: "sector_turn_bullish",
          entity_kind: "sector",
          entity_id: "Banking",
          symbol: null,
          sector: "Energy",
          payload: { sector: "  " },
        }),
      ),
    ).toEqual({ kind: "navigate", href: "/screener/market?sector=Energy" });
    expect(
      resolveNotifierRoute(
        makeEvent({
          type: "sector_turn_bullish",
          entity_kind: "sector",
          entity_id: "Pharma",
          symbol: null,
          sector: null,
          payload: { sector: " " },
        }),
      ),
    ).toEqual({ kind: "navigate", href: "/screener/market?sector=Pharma" });
  });

  it("falls back to the sector overview only when no sector name resolves", () => {
    const route = resolveNotifierRoute(
      makeEvent({
        type: "sector_turn_bullish",
        entity_kind: "sector",
        entity_id: "",
        symbol: null,
        sector: null,
      }),
    );
    expect(route).toEqual({ kind: "navigate", href: "/sector#overview" });
  });

  it("accepts the V501 store field names event_type and payload_json", () => {
    const route = resolveNotifierRoute(
      makeEvent({
        type: undefined,
        event_type: "pattern_breakout",
        entity_kind: "pattern",
        entity_id: "INFY",
        symbol: "INFY",
        payload: undefined,
        payload_json: JSON.stringify({ timeframe: "1D" }),
      }),
    );
    expect(route).toEqual({ kind: "navigate", href: "/chart/INFY?tf=1D" });
  });

  it("returns null for unknown types with no routable entity", () => {
    expect(
      resolveNotifierRoute(
        makeEvent({ type: "mystery_event", entity_kind: "mystery", entity_id: "x", symbol: null }),
      ),
    ).toBeNull();
  });
});

function makeStoreEvent(overrides: Partial<NotifierEvent> = {}): NotifierEvent {
  return {
    id: 3,
    uuid: "uuid-3",
    event_type: "stock_52w_high_touch",
    entity_kind: "symbol",
    entity_id: "RELIANCE",
    symbol: "RELIANCE",
    sector: null,
    direction: "up",
    severity: "warning",
    title: "RELIANCE touched 52W high",
    body: "Day high reached the prior 52W high",
    payload: {},
    payload_json: "",
    dedupe_key: "52w:RELIANCE:high:1",
    user_id: null,
    source_job_id: null,
    occurred_at: new Date(Date.now() - 10 * 60_000).toISOString(),
    created_at: new Date(Date.now() - 10 * 60_000).toISOString(),
    updated_at: null,
    read: false,
    read_at: null,
    ...overrides,
  };
}

function renderStoreDrawer() {
  return render(() => (
    <UIProvider>
      <NotificationsDrawer opened onClose={vi.fn()} />
    </UIProvider>
  ));
}

describe("NotificationsDrawer store wiring (V503)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(notifierMock.store, {
      events: [],
      unreadCount: 0,
      todayCount: 0,
      cursor: null,
      loading: false,
      error: null,
      prefs: null,
      prefsLoading: false,
      prefsError: null,
    });
    notifierMock.pollOnce.mockResolvedValue(undefined);
    notifierMock.ackOne.mockResolvedValue(true);
    notifierMock.ackAll.mockResolvedValue(0);
    notifierMock.loadMore.mockResolvedValue(false);
    notifierMock.loadPrefs.mockResolvedValue(null);
    notifierMock.savePrefs.mockResolvedValue(null);
  });

  afterEach(() => cleanup());

  it("polls once on open (drawer catch-up against the store handle)", async () => {
    notifierMock.store.events = [makeStoreEvent()] as never;
    renderStoreDrawer();
    await screen.findByTestId("notifier-row-3");
    await waitFor(() => expect(notifierMock.pollOnce).toHaveBeenCalled());
  });

  it("retries through pollOnce when the store reports an error", async () => {
    notifierMock.store.error = "Failed to load notifications";
    renderStoreDrawer();
    expect(await screen.findByTestId("notifier-error")).toBeInTheDocument();
    await fireEvent.click(screen.getByTestId("notifier-error-retry"));
    expect(notifierMock.pollOnce).toHaveBeenCalled();
  });

  it("acks visible unread events on open via ackAll up to the newest visible id", async () => {
    notifierMock.store.events = [
      makeStoreEvent({ id: 3 }),
      makeStoreEvent({ id: 2 }),
      makeStoreEvent({ id: 1, read: true }),
    ] as never;
    notifierMock.store.unreadCount = 2;
    renderStoreDrawer();
    await screen.findByTestId("notifier-row-3");
    await waitFor(() => expect(notifierMock.ackAll).toHaveBeenCalled());
    expect(notifierMock.ackAll).toHaveBeenCalledWith(3);
  });

  it("acks rows that land after the drawer opens, not just at open time", async () => {
    const onAck = vi.fn();
    const [events, setEvents] = createSignal<NotifierEvent[]>([]);
    render(() => (
      <UIProvider>
        <NotificationsDrawer
          opened
          onClose={vi.fn()}
          events={events()}
          onAcknowledgeVisible={onAck}
        />
      </UIProvider>
    ));
    // The poll resolves after the open: the first pass saw nothing to ack.
    setEvents([makeEvent({ id: 7 })] as never);
    await waitFor(() => expect(onAck).toHaveBeenCalledWith([7]));
  });

  it("finishes the ack-on-view before the catch-up poll (a late stale poll must not resurrect rows)", async () => {
    notifierMock.store.events = [makeStoreEvent({ id: 3 })] as never;
    notifierMock.store.unreadCount = 1;
    let releaseAck!: (value: number) => void;
    notifierMock.ackAll.mockReturnValue(
      new Promise<number>((resolve) => {
        releaseAck = resolve;
      }),
    );

    renderStoreDrawer();
    await screen.findByTestId("notifier-row-3");
    await waitFor(() => expect(notifierMock.ackAll).toHaveBeenCalled());
    expect(notifierMock.pollOnce).not.toHaveBeenCalled();

    releaseAck(1);
    await waitFor(() => expect(notifierMock.pollOnce).toHaveBeenCalled());
  });

  it("Mark all read calls ackAll with no bound", async () => {
    notifierMock.store.events = [makeStoreEvent({ id: 3 })] as never;
    notifierMock.store.unreadCount = 1;
    renderStoreDrawer();
    await screen.findByTestId("notifier-row-3");
    await fireEvent.click(screen.getByTestId("notifier-mark-all-read"));
    // First call is ack-on-view ackAll(3); the button call must be unbounded.
    const lastCall = notifierMock.ackAll.mock.calls.at(-1)!;
    expect(lastCall[0]).toBeUndefined();
  });

  it("acks the single event via Open (not on expand) before routing to the dock", async () => {
    notifierMock.store.events = [makeStoreEvent({ id: 7, read: true })] as never;
    renderStoreDrawer();
    await screen.findByTestId("notifier-row-7");
    await expandRow(7);
    expect(screen.getByTestId("notifier-row-detail-7")).toBeInTheDocument();
    expect(notifierMock.ackOne).not.toHaveBeenCalled();
    expect(dock.open).not.toHaveBeenCalled();
    await fireEvent.click(screen.getByTestId("notifier-row-open-7"));
    expect(notifierMock.ackOne).toHaveBeenCalledWith(7);
    expect(dock.open).toHaveBeenCalledWith("RELIANCE", "chart", undefined);
  });

  it("loads more through the store when a cursor exists", async () => {
    notifierMock.store.events = [makeStoreEvent({ id: 3 })] as never;
    notifierMock.store.cursor = "cur-older";
    renderStoreDrawer();
    await screen.findByTestId("notifier-row-3");
    await fireEvent.click(await screen.findByTestId("notifier-more"));
    expect(notifierMock.loadMore).toHaveBeenCalledTimes(1);
  });

  it("loads prefs when the prefs section first opens", async () => {
    notifierMock.store.events = [makeStoreEvent({ id: 3, read: true })] as never;
    notifierMock.loadPrefs.mockResolvedValue({
      types: {
        pattern_breakout: { enabled: true, min_severity: "high", toast: true, telegram: false },
      },
      cooldown_scale: 1,
      telegram_chat_ref: null,
    } as never);
    renderStoreDrawer();
    await screen.findByTestId("notifier-row-3");
    await fireEvent.click(screen.getByTestId("notifier-prefs-toggle"));
    expect(await screen.findByTestId("notifier-prefs")).toBeInTheDocument();
    await waitFor(() => expect(notifierMock.loadPrefs).toHaveBeenCalled());
  });

  it("saves prefs as a NotifierPrefs record preserving cooldown and telegram ref", async () => {
    notifierMock.store.events = [makeStoreEvent({ id: 3, read: true })] as never;
    notifierMock.store.prefs = {
      types: {
        pattern_breakout: { enabled: true, min_severity: "high", toast: true, telegram: false },
        stock_52w_high_touch: { enabled: true, min_severity: "warning", toast: false, telegram: true },
      },
      cooldown_scale: 2,
      telegram_chat_ref: "••••1234",
    } as never;
    renderStoreDrawer();
    await screen.findByTestId("notifier-row-3");
    await fireEvent.click(screen.getByTestId("notifier-prefs-toggle"));
    expect(await screen.findByTestId("notifier-prefs")).toBeInTheDocument();
    await fireEvent.click(screen.getByTestId("notifier-pref-enabled-pattern_breakout"));
    await fireEvent.click(screen.getByTestId("notifier-prefs-save"));

    expect(notifierMock.savePrefs).toHaveBeenCalledTimes(1);
    const saved = notifierMock.savePrefs.mock.calls[0]![0] as unknown as {
      types: Record<string, { enabled: boolean; telegram: boolean }>;
      cooldown_scale: number;
      telegram_chat_ref: string | null;
    };
    expect(saved.types.pattern_breakout!.enabled).toBe(false);
    expect(saved.types.stock_52w_high_touch!.telegram).toBe(true);
    expect(saved.cooldown_scale).toBe(2);
    expect(saved.telegram_chat_ref).toBe("••••1234");
  });

  it("converts between store prefs records and drawer rows losslessly", () => {
    const record = {
      types: {
        pattern_breakout: { enabled: false, min_severity: "warning" as const, toast: true, telegram: false },
      },
      cooldown_scale: 1.5,
      telegram_chat_ref: null,
    };
    const rows = notifierPrefsToRows(record);
    const pattern = rows.find((row) => row.type === "pattern_breakout");
    expect(pattern).toMatchObject({ label: "Pattern breakout", enabled: false, min_severity: "warning" });
    expect(rows.find((row) => row.type === "index_move_spike")!.enabled).toBe(false);

    const back = notifierRowsToPrefs(rows, record);
    expect(back.types.pattern_breakout).toEqual(record.types.pattern_breakout);
    expect(back.cooldown_scale).toBe(1.5);
    expect(notifierPrefsToRows(null).length).toBeGreaterThan(0);
  });
});

describe("NotificationsDrawer clear/dismiss (V850clear)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(notifierMock.store, {
      events: [],
      unreadCount: 0,
      todayCount: 0,
      cursor: null,
      loading: false,
      error: null,
      prefs: null,
      prefsLoading: false,
      prefsError: null,
    });
    notifierMock.pollOnce.mockResolvedValue(undefined);
    notifierMock.ackOne.mockResolvedValue(true);
    notifierMock.ackAll.mockResolvedValue(0);
    notifierMock.loadMore.mockResolvedValue(false);
    notifierMock.loadPrefs.mockResolvedValue(null);
    notifierMock.savePrefs.mockResolvedValue(null);
  });

  afterEach(() => cleanup());

  it("dismisses one row via ackOne without navigating; row gone and mock unread decremented", async () => {
    notifierMock.store.events = [makeStoreEvent({ id: 3 }), makeStoreEvent({ id: 2 })] as never;
    notifierMock.store.unreadCount = 2;
    // Mirror the real store semantics on the plain mock: mark read + decrement.
    notifierMock.ackOne.mockImplementation(async (id: number) => {
      const events = notifierMock.store.events as unknown as NotifierEvent[];
      const ev = events.find((e) => e.id === id);
      if (ev && !ev.read) {
        ev.read = true;
        notifierMock.store.unreadCount = Math.max(0, notifierMock.store.unreadCount - 1);
      }
      return true;
    });
    renderStoreDrawer();
    await screen.findByTestId("notifier-row-2");
    await screen.findByTestId("notifier-row-3");
    expect(screen.getByTestId("notifier-clear-2")).toHaveAttribute("aria-label", "Clear notification");

    await fireEvent.click(screen.getByTestId("notifier-clear-2"));

    expect(screen.queryByTestId("notifier-row-2")).not.toBeInTheDocument();
    expect(screen.getByTestId("notifier-row-3")).toBeInTheDocument();
    await waitFor(() => expect(notifierMock.ackOne).toHaveBeenCalledWith(2));
    expect(dock.open).not.toHaveBeenCalled();
    expect(routerMocks.navigate).not.toHaveBeenCalled();
    await waitFor(() => expect(notifierMock.store.unreadCount).toBe(1));
  });

  it("restores the row when the single ack fails", async () => {
    notifierMock.store.events = [makeStoreEvent({ id: 3 })] as never;
    notifierMock.store.unreadCount = 1;
    notifierMock.ackOne.mockResolvedValue(false);
    renderStoreDrawer();
    await screen.findByTestId("notifier-row-3");

    await fireEvent.click(screen.getByTestId("notifier-clear-3"));

    expect(notifierMock.ackOne).toHaveBeenCalledWith(3);
    await waitFor(() => expect(screen.getByTestId("notifier-row-3")).toBeInTheDocument());
    expect(dock.open).not.toHaveBeenCalled();
    expect(routerMocks.navigate).not.toHaveBeenCalled();
  });

  it("clear-all acks up to the max visible id, removes all rows, and hides the button", async () => {
    notifierMock.store.events = [
      makeStoreEvent({ id: 3 }),
      makeStoreEvent({ id: 2 }),
      makeStoreEvent({ id: 1, read: true }),
    ] as never;
    notifierMock.store.unreadCount = 2;
    renderStoreDrawer();
    await screen.findByTestId("notifier-row-3");
    // Ack-on-view fires ackAll(3) once on open.
    await waitFor(() => expect(notifierMock.ackAll).toHaveBeenCalledTimes(1));

    await fireEvent.click(screen.getByTestId("notifier-clear-all"));

    await waitFor(() => expect(notifierMock.ackAll).toHaveBeenCalledTimes(2));
    expect(notifierMock.ackAll.mock.calls.at(-1)![0]).toBe(3);
    await waitFor(() => expect(screen.queryByTestId("notifier-row-3")).not.toBeInTheDocument());
    expect(screen.queryByTestId("notifier-row-2")).not.toBeInTheDocument();
    expect(screen.queryByTestId("notifier-row-1")).not.toBeInTheDocument();
    expect(await screen.findByTestId("notifier-empty")).toBeInTheDocument();
    expect(screen.queryByTestId("notifier-clear-all")).not.toBeInTheDocument();
    expect(dock.open).not.toHaveBeenCalled();
    expect(routerMocks.navigate).not.toHaveBeenCalled();
  });

  it("restores rows when clear-all ackAll fails (null)", async () => {
    notifierMock.store.events = [makeStoreEvent({ id: 3 })] as never;
    notifierMock.store.unreadCount = 1;
    notifierMock.ackAll.mockResolvedValue(null);
    renderStoreDrawer();
    await screen.findByTestId("notifier-row-3");
    await waitFor(() => expect(notifierMock.ackAll).toHaveBeenCalledTimes(1));

    await fireEvent.click(screen.getByTestId("notifier-clear-all"));

    await waitFor(() => expect(notifierMock.ackAll).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByTestId("notifier-row-3")).toBeInTheDocument());
  });

  it("shows Clear all at zero unread when read rows are visible, and clears them (V1005)", async () => {
    const onClearAll = vi.fn(async (_maxId: number | undefined) => true);
    renderDrawer({
      events: [makeEvent({ id: 1, read: true }), makeEvent({ id: 2, read: true, entity_id: "INFY", symbol: "INFY", title: "INFY read row" })],
      unreadCount: 0,
      onClearAll,
    });
    await screen.findByTestId("notifier-row-1");
    await fireEvent.click(screen.getByTestId("notifier-clear-all"));
    await waitFor(() => expect(onClearAll).toHaveBeenCalledWith(2));
    await waitFor(() => expect(screen.queryByTestId("notifier-row-1")).not.toBeInTheDocument());
    expect(screen.queryByTestId("notifier-row-2")).not.toBeInTheDocument();
    expect(screen.queryByTestId("notifier-clear-all")).not.toBeInTheDocument();
  });

  it("dismissed row stays hidden after remount with same localStorage (V1005 reload)", async () => {
    const events = [
      makeEvent({ id: 9101, read: true }),
      makeEvent({ id: 9102, read: true, entity_id: "INFY", symbol: "INFY", title: "INFY stays" }),
    ];
    const onClearEvent = vi.fn(async (_id: number | string) => true);
    renderDrawer({ events, unreadCount: 0, onClearEvent });
    await screen.findByTestId("notifier-row-9101");
    await fireEvent.click(screen.getByTestId("notifier-clear-9101"));
    await waitFor(() => expect(screen.queryByTestId("notifier-row-9101")).not.toBeInTheDocument());

    cleanup();
    renderDrawer({ events, unreadCount: 0, onClearEvent });
    expect(await screen.findByTestId("notifier-row-9102")).toBeInTheDocument();
    expect(screen.queryByTestId("notifier-row-9101")).not.toBeInTheDocument();
  });

  it("clear-all watermark persists after remount, newer rows still show (V1005 reload)", async () => {
    const onClearAll = vi.fn(async (_maxId: number | undefined) => true);
    renderDrawer({
      events: [makeEvent({ id: 9201, read: true })],
      unreadCount: 0,
      onClearAll,
    });
    await screen.findByTestId("notifier-row-9201");
    await fireEvent.click(screen.getByTestId("notifier-clear-all"));
    await waitFor(() => expect(screen.queryByTestId("notifier-row-9201")).not.toBeInTheDocument());

    cleanup();
    renderDrawer({
      events: [
        makeEvent({ id: 9202, read: true, entity_id: "INFY", symbol: "INFY", title: "Newer arrival" }),
        makeEvent({ id: 9201, read: true }),
      ],
      unreadCount: 0,
      onClearAll,
    });
    expect(await screen.findByTestId("notifier-row-9202")).toBeInTheDocument();
    expect(screen.queryByTestId("notifier-row-9201")).not.toBeInTheDocument();
  });

  it("controlled dismiss uses onClearEvent and removes the row without navigating", async () => {
    const onClearEvent = vi.fn(async (_id: number | string) => true);
    renderDrawer({
      events: [
        makeEvent({ id: 1 }),
        makeEvent({ id: 2, entity_id: "INFY", symbol: "INFY", title: "INFY breakout" }),
      ],
      unreadCount: 2,
      onClearEvent,
    });
    await screen.findByTestId("notifier-row-1");
    await screen.findByTestId("notifier-row-2");

    await fireEvent.click(screen.getByTestId("notifier-clear-1"));

    expect(onClearEvent).toHaveBeenCalledWith(1);
    await waitFor(() => expect(screen.queryByTestId("notifier-row-1")).not.toBeInTheDocument());
    expect(dock.open).not.toHaveBeenCalled();
    expect(routerMocks.navigate).not.toHaveBeenCalled();
  });

  it("watermark: new arrival after clear-all shows while cleared older rows stay hidden", async () => {
    const [events, setEvents] = createSignal([makeEvent({ id: 2 }), makeEvent({ id: 1 })]);
    const onMarkAllRead = vi.fn();
    render(() => (
      <UIProvider>
        <NotificationsDrawer
          opened
          onClose={vi.fn()}
          events={events()}
          unreadCount={events().filter((e) => !e.read).length}
          onMarkAllRead={onMarkAllRead}
        />
      </UIProvider>
    ));
    await screen.findByTestId("notifier-row-2");

    await fireEvent.click(screen.getByTestId("notifier-clear-all"));

    expect(onMarkAllRead).toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByTestId("notifier-row-2")).not.toBeInTheDocument());
    expect(await screen.findByTestId("notifier-empty")).toBeInTheDocument();

    // Poll merges a brand-new arrival plus the already-cleared rows again.
    setEvents([
      makeEvent({ id: 5, title: "New arrival alert" }),
      makeEvent({ id: 2 }),
      makeEvent({ id: 1 }),
    ]);
    await screen.findByTestId("notifier-row-5");
    expect(screen.queryByTestId("notifier-row-2")).not.toBeInTheDocument();
    expect(screen.queryByTestId("notifier-row-1")).not.toBeInTheDocument();
    expect(screen.getByTestId("notifier-clear-all")).toBeInTheDocument();
  });
});

describe("NotificationsDrawer clear-all/dismiss edges (V879)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(notifierMock.store, {
      events: [],
      unreadCount: 0,
      todayCount: 0,
      cursor: null,
      loading: false,
      error: null,
      prefs: null,
      prefsLoading: false,
      prefsError: null,
    });
    notifierMock.pollOnce.mockResolvedValue(undefined);
    notifierMock.ackOne.mockResolvedValue(true);
    notifierMock.ackAll.mockResolvedValue(0);
    notifierMock.loadMore.mockResolvedValue(false);
    notifierMock.loadPrefs.mockResolvedValue(null);
    notifierMock.savePrefs.mockResolvedValue(null);
  });

  afterEach(() => cleanup());

  it("watermark equality: re-merged id == watermark stays hidden, watermark+1 shows", async () => {
    const [events, setEvents] = createSignal([makeEvent({ id: 2 }), makeEvent({ id: 1 })]);
    render(() => (
      <UIProvider>
        <NotificationsDrawer
          opened
          onClose={vi.fn()}
          events={events()}
          unreadCount={events().filter((e) => !e.read).length}
          onMarkAllRead={vi.fn()}
        />
      </UIProvider>
    ));
    await screen.findByTestId("notifier-row-2");
    await fireEvent.click(screen.getByTestId("notifier-clear-all"));
    await waitFor(() => expect(screen.queryByTestId("notifier-row-2")).not.toBeInTheDocument());

    setEvents([makeEvent({ id: 3, title: "Boundary arrival" }), makeEvent({ id: 2 }), makeEvent({ id: 1 })]);
    expect(await screen.findByTestId("notifier-row-3")).toBeInTheDocument();
    expect(screen.queryByTestId("notifier-row-2")).not.toBeInTheDocument();
    expect(screen.queryByTestId("notifier-row-1")).not.toBeInTheDocument();
  });

  it("dismiss failure restores the row without wiping sibling rows", async () => {
    const onClearEvent = vi.fn(async (_id: number | string) => false);
    renderDrawer({
      events: [
        makeEvent({ id: 1 }),
        makeEvent({ id: 2, entity_id: "INFY", symbol: "INFY", title: "INFY moved" }),
        makeEvent({ id: 3, entity_id: "TCS", symbol: "TCS", title: "TCS moved" }),
      ],
      unreadCount: 3,
      onClearEvent,
    });
    await screen.findByTestId("notifier-row-2");
    await fireEvent.click(screen.getByTestId("notifier-clear-2"));

    await waitFor(() => expect(onClearEvent).toHaveBeenCalledWith(2));
    expect(screen.getByTestId("notifier-row-1")).toBeInTheDocument();
    expect(screen.getByTestId("notifier-row-2")).toBeInTheDocument();
    expect(screen.getByTestId("notifier-row-3")).toBeInTheDocument();
    expect(dock.open).not.toHaveBeenCalled();
    expect(routerMocks.navigate).not.toHaveBeenCalled();
  });

  it("Escape with dirty prefs closes without saving prefs", async () => {
    const onClose = vi.fn();
    const onSavePrefs = vi.fn();
    renderDrawer({
      onClose,
      onSavePrefs,
      telegramConfigured: false,
      prefs: [
        { type: "pattern_breakout", label: "Pattern breakout", enabled: true, min_severity: "high", toast: true, telegram: false },
      ],
    });
    await screen.findByTestId("notifier-row-1");
    await fireEvent.click(screen.getByTestId("notifier-prefs-toggle"));
    expect(await screen.findByTestId("notifier-prefs")).toBeInTheDocument();
    await fireEvent.click(screen.getByTestId("notifier-pref-enabled-pattern_breakout"));
    await waitFor(() =>
      expect(screen.getByTestId("notifier-prefs-save")).not.toBeDisabled(),
    );

    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onSavePrefs).not.toHaveBeenCalled();
  });
});

describe("groupDrawerEvents (V889 final grouping)", () => {
  const at = (hhmmss: string) => `2026-12-10T${hhmmss}+05:30`;
  const priceMove = (id: number, symbol: string, time: string, overrides: Partial<NotifierEventItem> = {}) =>
    makeEvent({
      id,
      type: "price_move_spike",
      entity_kind: "symbol",
      entity_id: symbol,
      symbol,
      title: `${symbol} moved`,
      body: null,
      occurred_at: at(time),
      payload: { trigger_kind: "day", trigger_move_pct: 5, threshold_pct: 5 },
      ...overrides,
    });

  it("groups >=2 same-symbol price_move_spike events, singles stay flat", () => {
    const items = groupDrawerEvents([
      priceMove(3, "KALYANIFRG", "09:45:00"),
      priceMove(1, "INFY", "10:00:00"),
      priceMove(2, "KALYANIFRG", "09:30:00"),
    ]);
    const group = items.find((item) => item.kind === "group");
    expect(group?.kind).toBe("group");
    if (group?.kind === "group") {
      expect(group.symbol).toBe("KALYANIFRG");
      expect(group.events.map((event) => event.id)).toEqual([3, 2]);
      expect(group.latest.id).toBe(3);
    }
    expect(items.some((item) => item.kind === "event" && item.event.id === 1)).toBe(true);
  });

  it("orders items by latest occurred_at desc, interleaving singles", () => {
    const items = groupDrawerEvents([
      priceMove(1, "KALYANIFRG", "09:30:00"),
      makeEvent({ id: 2, type: "pattern_breakout", entity_kind: "pattern", entity_id: "INFY", symbol: "INFY", occurred_at: at("10:00:00") }),
      priceMove(3, "KALYANIFRG", "11:00:00"),
      makeEvent({ id: 4, type: "stock_52w_high_touch", occurred_at: at("09:00:00") }),
    ]);
    expect(items.map((item) => (item.kind === "group" ? `g:${item.latest.id}` : `e:${item.event.id}`))).toEqual([
      "g:3",
      "e:2",
      "e:4",
    ]);
  });

  it("groups mixed symbol types, keeps different symbols and excluded types flat", () => {
    const input = [
      priceMove(1, "RELIANCE", "10:00:00"),
      makeEvent({ id: 2, type: "volume_spike_symbol", entity_id: "RELIANCE", symbol: "RELIANCE", occurred_at: at("10:05:00") }),
      priceMove(3, "INFY", "10:10:00"),
      makeEvent({ id: 4, type: "pattern_breakout", entity_kind: "pattern", entity_id: "TCS", symbol: "TCS", occurred_at: at("10:15:00") }),
      makeEvent({ id: 5, type: "pattern_breakout", entity_kind: "pattern", entity_id: "TCS", symbol: "TCS", occurred_at: at("10:20:00") }),
    ];
    const items = groupDrawerEvents(input);
    expect(items.map((item) => (item.kind === "group" ? `g:${item.latest.id}` : `e:${item.event.id}`))).toEqual([
      "e:5",
      "e:4",
      "e:3",
      "g:2",
    ]);
    const group = items.find((item) => item.kind === "group")!;
    if (group.kind === "group") {
      expect(group.groupKey).toBe("symbol:RELIANCE");
      expect(group.symbol).toBe("RELIANCE");
      expect(group.events.map((event) => event.id)).toEqual([2, 1]);
      expect(group.latest.id).toBe(2);
    }
    // Purity: the input array (and its order) is untouched.
    expect(input.map((event) => event.id)).toEqual([1, 2, 3, 4, 5]);
  });

  it("groups sector turn + velocity by sector name, ordered by the latest member", () => {
    const sectorEvent = (id: number, type: string, sector: string, time: string) =>
      makeEvent({
        id,
        type,
        entity_kind: "sector",
        entity_id: sector,
        symbol: null,
        sector,
        title: `${sector} event`,
        body: null,
        occurred_at: at(time),
        payload: {},
      });
    const items = groupDrawerEvents([
      sectorEvent(1, "sector_turn_bullish", "Banking", "09:30:00"),
      makeEvent({ id: 2, type: "pattern_breakout", entity_kind: "pattern", entity_id: "INFY", symbol: "INFY", occurred_at: at("10:00:00") }),
      sectorEvent(3, "sector_velocity_spike", "Banking", "11:00:00"),
      sectorEvent(4, "sector_turn_bullish", "Pharma", "09:00:00"),
      sectorEvent(5, "sector_turn_bearish", "banking", "09:45:00"),
    ]);
    expect(items.map((item) => (item.kind === "group" ? `g:${item.latest.id}` : `e:${item.event.id}`))).toEqual([
      "g:3",
      "e:2",
      "e:4",
    ]);
    const group = items.find((item) => item.kind === "group")!;
    if (group.kind === "group") {
      expect(group.groupKey).toBe("sector:banking");
      expect(group.symbol).toBe("Banking");
      expect(group.events.map((event) => event.id)).toEqual([3, 5, 1]);
      expect(group.latest.id).toBe(3);
    }
  });

  it("namespaces sector and symbol groups so a shared name never merges", () => {
    const items = groupDrawerEvents([
      priceMove(1, "INFY", "10:00:00"),
      priceMove(2, "INFY", "10:05:00"),
      makeEvent({ id: 3, type: "sector_turn_bullish", entity_kind: "sector", entity_id: "INFY", symbol: null, sector: "INFY", occurred_at: at("10:10:00"), payload: {} }),
      makeEvent({ id: 4, type: "sector_velocity_spike", entity_kind: "sector", entity_id: "INFY", symbol: null, sector: "INFY", occurred_at: at("10:15:00"), payload: {} }),
    ]);
    const groups = items.filter((item) => item.kind === "group");
    expect(groups).toHaveLength(2);
    expect(new Set(groups.map((item) => (item.kind === "group" ? item.groupKey : "")))).toEqual(
      new Set(["symbol:INFY", "sector:infy"]),
    );
    for (const group of groups) {
      if (group.kind === "group") expect(group.symbol).toBe("INFY");
    }
  });

  it("keeps pattern/SR/52W/index/watch repeated events flat (singles)", () => {
    const pair = (type: string, entityKind: string, entityId: string, firstId: number) => [
      makeEvent({ id: firstId, type, entity_kind: entityKind, entity_id: entityId, symbol: entityId, occurred_at: at("10:00:00") }),
      makeEvent({ id: firstId + 1, type, entity_kind: entityKind, entity_id: entityId, symbol: entityId, occurred_at: at("10:05:00") }),
    ];
    const items = groupDrawerEvents([
      ...pair("pattern_breakout", "pattern", "TCS", 1),
      ...pair("sr_level_touch", "level", "TCS", 3),
      ...pair("stock_52w_high_touch", "symbol", "TCS", 5),
      ...pair("index_level_cross", "symbol", "NIFTY", 7),
      ...pair("watch_price_cross", "symbol", "TCS", 9),
    ]);
    expect(items).toHaveLength(10);
    expect(items.every((item) => item.kind === "event")).toBe(true);
  });

  it("is pure and deterministic: repeated calls, same refs, input order preserved", () => {
    const input = [
      priceMove(2, "RELIANCE", "10:05:00"),
      makeEvent({ id: 1, type: "volume_spike_symbol", entity_id: "reliance", symbol: "reliance", occurred_at: at("10:00:00") }),
      makeEvent({ id: 3, type: "sector_turn_bullish", entity_kind: "sector", entity_id: "Banking", symbol: null, sector: "Banking", occurred_at: at("09:00:00"), payload: {} }),
    ];
    const first = groupDrawerEvents(input);
    const second = groupDrawerEvents(input);
    expect(first).not.toBe(input);
    expect(second.map((item) => (item.kind === "group" ? `g:${item.latest.id}` : `e:${item.event.id}`))).toEqual(
      first.map((item) => (item.kind === "group" ? `g:${item.latest.id}` : `e:${item.event.id}`)),
    );
    expect(input.map((event) => event.id)).toEqual([2, 1, 3]);
    const group = first.find((item) => item.kind === "group")!;
    if (group.kind === "group") {
      expect(group.events[0]).toBe(input[0]);
      expect(group.events[1]).toBe(input[1]);
    }
  });

  it("preserves input order for equal timestamps (stability)", () => {
    const items = groupDrawerEvents([
      makeEvent({ id: 1, type: "pattern_breakout", entity_kind: "pattern", entity_id: "INFY", symbol: "INFY", occurred_at: at("10:00:00") }),
      makeEvent({ id: 2, type: "stock_52w_high_touch", occurred_at: at("10:00:00") }),
      makeEvent({ id: 3, type: "pattern_breakout", entity_kind: "pattern", entity_id: "TCS", symbol: "TCS", occurred_at: at("10:00:00") }),
    ]);
    expect(items.map((item) => (item.kind === "event" ? item.event.id : null))).toEqual([1, 2, 3]);
  });

  it("tie-breaks equal timestamps by the group's latest input index, not its first", () => {
    const items = groupDrawerEvents([
      makeEvent({ id: 1, type: "pattern_breakout", entity_kind: "pattern", entity_id: "INFY", symbol: "INFY", occurred_at: at("10:00:00") }),
      priceMove(2, "KALYANIFRG", "09:00:00"),
      makeEvent({ id: 3, type: "pattern_breakout", entity_kind: "pattern", entity_id: "TCS", symbol: "TCS", occurred_at: at("10:00:00") }),
      priceMove(4, "KALYANIFRG", "10:00:00"),
    ]);
    expect(items.map((item) => (item.kind === "group" ? `g:${item.latest.id}` : `e:${item.event.id}`))).toEqual([
      "e:1",
      "e:3",
      "g:4",
    ]);
  });

  it("keeps all events in a group (render caps mini-rows at 3 collapsed)", () => {
    const items = groupDrawerEvents([
      priceMove(1, "KALYANIFRG", "09:30:00"),
      priceMove(2, "KALYANIFRG", "09:45:00"),
      priceMove(3, "KALYANIFRG", "11:12:00"),
      priceMove(4, "KALYANIFRG", "15:14:00"),
      priceMove(5, "KALYANIFRG", "15:29:00"),
    ]);
    expect(items).toHaveLength(1);
    const group = items[0]!;
    expect(group.kind).toBe("group");
    if (group.kind === "group") expect(group.events.map((event) => event.id)).toEqual([5, 4, 3, 2, 1]);
  });
});

describe("NotificationsDrawer final row + group anatomy (V889)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(notifierMock.store, {
      events: [],
      unreadCount: 0,
      todayCount: 0,
      cursor: null,
      loading: false,
      error: null,
      prefs: null,
      prefsLoading: false,
      prefsError: null,
    });
    notifierMock.pollOnce.mockResolvedValue(undefined);
    notifierMock.ackOne.mockResolvedValue(true);
    notifierMock.ackAll.mockResolvedValue(0);
    notifierMock.loadMore.mockResolvedValue(false);
    notifierMock.loadPrefs.mockResolvedValue(null);
    notifierMock.savePrefs.mockResolvedValue(null);
  });

  afterEach(() => cleanup());

  const kalyaniGroup = () =>
    [
      makeEvent({ id: 103, type: "price_move_spike", entity_id: "KALYANIFRG", symbol: "KALYANIFRG", severity: "info", title: "KALYANIFRG +3.9% 5m move", body: null, occurred_at: "2026-12-10T11:12:00+05:30", payload: { trigger_kind: "5m", trigger_move_pct: 3.9, threshold_pct: 1 } }),
      makeEvent({ id: 105, type: "price_move_spike", entity_id: "KALYANIFRG", symbol: "KALYANIFRG", severity: "warning", title: "KALYANIFRG +5.3% day move", body: null, occurred_at: "2026-12-10T15:29:07+05:30", payload: { trigger_kind: "day", trigger_move_pct: 5.3, threshold_pct: 5 } }),
      makeEvent({ id: 101, type: "price_move_spike", entity_id: "KALYANIFRG", symbol: "KALYANIFRG", severity: "info", title: "KALYANIFRG +3.6% 5m move", body: null, occurred_at: "2026-12-10T09:30:00+05:30", payload: { trigger_kind: "5m", trigger_move_pct: 3.6, threshold_pct: 1 } }),
      makeEvent({ id: 104, type: "price_move_spike", entity_id: "KALYANIFRG", symbol: "KALYANIFRG", severity: "warning", title: "KALYANIFRG +5.0% day move", body: null, occurred_at: "2026-12-10T15:14:00+05:30", payload: { trigger_kind: "day", trigger_move_pct: 5, threshold_pct: 5 } }),
      makeEvent({ id: 102, type: "price_move_spike", entity_id: "KALYANIFRG", symbol: "KALYANIFRG", severity: "critical", title: "KALYANIFRG +3.4% 5m move", body: null, occurred_at: "2026-12-10T09:45:00+05:30", payload: { trigger_kind: "5m", trigger_move_pct: 3.4, threshold_pct: 1 } }),
    ];

  it("renders a simple collapsed row; full body and thr appear only in expanded detail", async () => {
    renderDrawer({
      events: [
        makeEvent({
          id: 1,
          type: "price_move_spike",
          entity_id: "KALYANIFRG",
          symbol: "KALYANIFRG",
          severity: "warning",
          title: "KALYANIFRG +5.3% day move",
          body: "KALYANIFRG moved +5.30% (today, threshold 5%).",
          occurred_at: "2026-12-10T09:41:07+05:30",
          payload: { trigger_kind: "day", trigger_move_pct: 5.3, threshold_pct: 5 },
        }),
        makeEvent({
          id: 2,
          type: "sector_velocity_spike",
          entity_kind: "sector",
          entity_id: "Consumer Durables",
          symbol: null,
          sector: "Consumer Durables",
          severity: "high",
          title: "Consumer Durables bearish velocity spike",
          body: null,
          occurred_at: "2026-12-10T09:33:52+05:30",
          payload: { delta_signed_5m: -3040000000, turnover_relvol: 1, velocity_mult: 2.3, currency: "INR" },
        }),
      ],
      unreadCount: 2,
    });
    const row = await screen.findByTestId("notifier-row-1");
    expect(screen.getByTestId("notifier-row-dot-1").className).toContain("bg-fin-warning");
    expect(row).toHaveTextContent("KALYANIFRG");
    expect(row.textContent).not.toContain("NSE");
    const move = screen.getByTestId("notifier-row-move-1");
    expect(move).toHaveTextContent("+5.3%");
    expect(move.className).toContain("font-mono");
    expect(move.className).toContain("tabular-nums");
    expect(screen.getByTestId("notifier-row-time-1").textContent?.trim()).toBe("09:41");
    expect(row.textContent).not.toContain("[DAY]");
    expect(row.textContent).not.toContain("Day move");
    expect(row.textContent).not.toContain("thr 5.0%");
    expect(screen.queryByTestId("notifier-row-severity-1")).not.toBeInTheDocument();
    expect(screen.queryByTestId("notifier-row-type-1")).not.toBeInTheDocument();
    expect(row.textContent).not.toContain("WARN");
    expect(screen.getByTestId("notifier-row-action-1")).toHaveAttribute("aria-label", expect.stringContaining("WARN"));
    expect(screen.getByTestId("notifier-row-line2-1")).toHaveTextContent("Up 5.3% today");
    expect(row.textContent).not.toContain("(today, threshold");
    // A single price_move_spike stays a flat row (no group card).
    expect(screen.queryByTestId("notifier-group-KALYANIFRG")).not.toBeInTheDocument();

    await expandRow(1);
    const detail = screen.getByTestId("notifier-row-detail-1");
    expect(detail).toHaveTextContent("(today, threshold 5%)");
    expect(detail).toHaveTextContent("Day move");
    expect(detail).toHaveTextContent("thr 5.0%");

    const sector = screen.getByTestId("notifier-row-2");
    expect(sector.textContent).not.toContain("SECTOR");
    expect(sector.textContent).not.toContain("[VELOCITY]");
    expect(screen.getByTestId("notifier-row-move-2")).toHaveTextContent(/304/);
    expect(screen.getByTestId("notifier-row-line2-2")).toHaveTextContent("Sector surge · Consumer Durables");
    expect(sector.textContent).not.toContain("turnover relvol 1.0x");
    expect(screen.queryByTestId("notifier-row-severity-2")).not.toBeInTheDocument();
    expect(screen.getByTestId("notifier-row-action-2")).toHaveAttribute("aria-label", expect.stringContaining("HIGH"));
  });

  it("shows a group card (latest + count + peak), caps mini-rows at 3, expands to all", async () => {
    renderDrawer({ events: kalyaniGroup(), unreadCount: 5 });
    const group = await screen.findByTestId("notifier-group-KALYANIFRG");
    expect(group).toHaveTextContent("KALYANIFRG");
    expect(screen.getByTestId("notifier-group-count-KALYANIFRG")).toHaveTextContent("5 alerts");
    expect(screen.queryByTestId("notifier-group-severity-KALYANIFRG")).not.toBeInTheDocument();
    expect(screen.queryByTestId("notifier-group-time-KALYANIFRG")).not.toBeInTheDocument();
    expect(screen.getByTestId("notifier-group-dot-KALYANIFRG").className).toContain("bg-fin-negative");
    expect(screen.getByTestId("notifier-group-dot-KALYANIFRG")).toHaveAttribute("aria-label", expect.stringContaining("CRITICAL"));
    expect(group.textContent).not.toContain("CRITICAL");
    expect(screen.getByTestId("notifier-group-move-KALYANIFRG")).toHaveTextContent("+5.3%");
    expect(screen.getAllByTestId(/^notifier-group-row-KALYANIFRG-/)).toHaveLength(3);
    expect(screen.getByTestId("notifier-group-row-line2-105")).toHaveTextContent("Up 5.3% today");
    expect(screen.getByTestId("notifier-group-row-KALYANIFRG-105").textContent).not.toContain("[DAY]");
    expect(screen.getByTestId("notifier-group-row-KALYANIFRG-105").textContent).not.toContain("Day move");
    expect(screen.queryByTestId("notifier-group-row-type-105")).not.toBeInTheDocument();
    expect(screen.queryByTestId("notifier-group-row-KALYANIFRG-101")).not.toBeInTheDocument();

    await fireEvent.click(screen.getByTestId("notifier-group-toggle-KALYANIFRG"));
    expect(screen.getByTestId("notifier-group-toggle-KALYANIFRG")).toHaveTextContent(/Show fewer|earlier/);
    expect(screen.getAllByTestId(/^notifier-group-row-KALYANIFRG-/)).toHaveLength(5);
    expect(screen.getByTestId("notifier-group-row-KALYANIFRG-101")).toBeInTheDocument();

    await fireEvent.click(screen.getByTestId("notifier-group-toggle-KALYANIFRG"));
    expect(screen.getAllByTestId(/^notifier-group-row-KALYANIFRG-/)).toHaveLength(3);
    expect(screen.getByTestId("notifier-group-toggle-KALYANIFRG")).toHaveTextContent("+2 earlier");
    expect(screen.getByTestId("notifier-group-toggle-KALYANIFRG")).not.toHaveTextContent("today");
  });

  it("chronological segmented toggle flattens groups back to rows", async () => {
    renderDrawer({ events: kalyaniGroup(), unreadCount: 5 });
    await screen.findByTestId("notifier-group-KALYANIFRG");
    const segmented = screen.getByTestId("notifier-group-mode");
    expect(segmented).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "By symbol" })).toHaveAttribute("aria-pressed", "true");

    await fireEvent.click(screen.getByRole("button", { name: "Chronological" }));
    await waitFor(() => expect(screen.queryByTestId("notifier-group-KALYANIFRG")).not.toBeInTheDocument());
    for (const id of [101, 102, 103, 104, 105]) {
      expect(screen.getByTestId(`notifier-row-${id}`)).toBeInTheDocument();
    }
    expect(screen.getByRole("button", { name: "Chronological" })).toHaveAttribute("aria-pressed", "true");
  });

  it("line 2 is one truncating span: plain reason wins over body, shown in full only on expand", async () => {
    renderDrawer({
      events: [
        makeEvent({
          id: 1,
          type: "price_move_spike",
          entity_id: "RELIANCE",
          symbol: "RELIANCE",
          severity: "warning",
          title: "RELIANCE +5.3% day move",
          body: "RELIANCE moved +5.30% in detail",
          occurred_at: "2026-12-10T10:00:00+05:30",
          payload: { trigger_kind: "day", trigger_move_pct: 5.3, threshold_pct: 5 },
        }),
        makeEvent({
          id: 2,
          type: "stock_52w_high_touch",
          entity_id: "TCS",
          symbol: "TCS",
          severity: "info",
          title: "TCS touched 52W high",
          body: "TCS day high reached prior high",
          occurred_at: "2026-12-10T09:00:00+05:30",
          payload: {},
        }),
      ],
      unreadCount: 2,
    });
    const row1 = await screen.findByTestId("notifier-row-1");
    const row2 = screen.getByTestId("notifier-row-2");
    for (const row of [row1, row2]) {
      expect(row.querySelectorAll('[data-testid^="notifier-row-line2-"]')).toHaveLength(1);
    }
    expect(screen.getByTestId("notifier-row-line2-1")).toHaveTextContent("Up 5.3% today");
    expect(row1.textContent).not.toContain("in detail");
    expect(row1.textContent).not.toContain("thr 5.0%");
    expect(screen.getByTestId("notifier-row-line2-2")).toHaveTextContent("Hit 52-week high");
    expect(row2.textContent).not.toContain("TCS day high reached prior high");
    expect(screen.queryByTestId("notifier-row-severity-1")).not.toBeInTheDocument();
    expect(row1.textContent).not.toContain("WARN");
    expect(screen.getByTestId("notifier-row-action-1")).toHaveAttribute("aria-label", expect.stringContaining("WARN"));
    expect(screen.queryByTestId("notifier-row-severity-2")).not.toBeInTheDocument();

    await expandRow(1);
    expect(screen.getByTestId("notifier-row-detail-1")).toHaveTextContent("thr 5.0%");
    expect(screen.getByTestId("notifier-row-detail-1")).toHaveTextContent("RELIANCE moved +5.30% in detail");
  });

  it("chronological mode stable-sorts a copy desc by occurred_at (unparseable last)", async () => {
    const scrambled = [
      makeEvent({ id: 201, type: "pattern_breakout", entity_kind: "pattern", entity_id: "INFY", symbol: "INFY", body: null, occurred_at: "2026-12-10T09:00:00+05:30" }),
      makeEvent({ id: 202, type: "pattern_breakout", entity_kind: "pattern", entity_id: "TCS", symbol: "TCS", body: null, occurred_at: "2026-12-10T11:00:00+05:30" }),
      makeEvent({ id: 203, type: "pattern_breakout", entity_kind: "pattern", entity_id: "SBIN", symbol: "SBIN", body: null, occurred_at: "2026-12-10T10:00:00+05:30" }),
      makeEvent({ id: 204, type: "pattern_breakout", entity_kind: "pattern", entity_id: "ITC", symbol: "ITC", body: null, occurred_at: "not-a-date", created_at: null }),
    ];
    renderDrawer({ events: scrambled, unreadCount: 4 });
    await screen.findByTestId("notifier-row-201");

    await fireEvent.click(screen.getByRole("button", { name: "Chronological" }));
    await waitFor(() => {
      const ids = screen.getAllByTestId(/^notifier-row-\d+$/).map((el) => el.getAttribute("data-testid"));
      expect(ids).toEqual(["notifier-row-202", "notifier-row-203", "notifier-row-201", "notifier-row-204"]);
    });
    expect(scrambled.map((event) => event.id)).toEqual([201, 202, 203, 204]);
  });

  it("group dismiss acks every id in the group (controlled onClearEvent count)", async () => {
    const onClearEvent = vi.fn(async (_id: number | string) => true);
    renderDrawer({ events: kalyaniGroup().slice(0, 3), unreadCount: 3, onClearEvent });
    await screen.findByTestId("notifier-group-KALYANIFRG");

    await fireEvent.click(screen.getByTestId("notifier-group-clear-KALYANIFRG"));

    await waitFor(() => expect(onClearEvent).toHaveBeenCalledTimes(3));
    expect(new Set(onClearEvent.mock.calls.map((call) => call[0]))).toEqual(new Set([101, 103, 105]));
    await waitFor(() => expect(screen.queryByTestId("notifier-group-KALYANIFRG")).not.toBeInTheDocument());
    expect(dock.open).not.toHaveBeenCalled();
    expect(routerMocks.navigate).not.toHaveBeenCalled();
  });

  it("group dismiss keeps succeeded acks dismissed and restores only the failed id", async () => {
    const onClearEvent = vi.fn(async (id: number | string) => id !== 103);
    renderDrawer({ events: kalyaniGroup().slice(0, 3), unreadCount: 3, onClearEvent });
    await screen.findByTestId("notifier-group-KALYANIFRG");

    await fireEvent.click(screen.getByTestId("notifier-group-clear-KALYANIFRG"));

    await waitFor(() => expect(onClearEvent).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(screen.getByTestId("notifier-row-103")).toBeInTheDocument());
    expect(screen.queryByTestId("notifier-group-KALYANIFRG")).not.toBeInTheDocument();
    expect(screen.queryByTestId("notifier-row-105")).not.toBeInTheDocument();
    expect(screen.queryByTestId("notifier-row-101")).not.toBeInTheDocument();
  });

  it("group dismiss on rejection keeps partial success hidden and restores the failed id", async () => {
    const onClearEvent = vi.fn(async (id: number | string) => {
      if (id === 103) throw new Error("ack failed");
      return true;
    });
    renderDrawer({ events: kalyaniGroup().slice(0, 3), unreadCount: 3, onClearEvent });
    await screen.findByTestId("notifier-group-KALYANIFRG");

    await fireEvent.click(screen.getByTestId("notifier-group-clear-KALYANIFRG"));

    await waitFor(() => expect(onClearEvent).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(screen.getByTestId("notifier-row-103")).toBeInTheDocument());
    expect(screen.queryByTestId("notifier-group-KALYANIFRG")).not.toBeInTheDocument();
    expect(screen.queryByTestId("notifier-row-105")).not.toBeInTheDocument();
    expect(screen.queryByTestId("notifier-row-101")).not.toBeInTheDocument();
  });
});

describe("NotificationsDrawer inline expand (V897)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(notifierMock.store, {
      events: [],
      unreadCount: 0,
      todayCount: 0,
      cursor: null,
      loading: false,
      error: null,
      prefs: null,
      prefsLoading: false,
      prefsError: null,
    });
    notifierMock.pollOnce.mockResolvedValue(undefined);
    notifierMock.ackOne.mockResolvedValue(true);
    notifierMock.ackAll.mockResolvedValue(0);
    notifierMock.loadMore.mockResolvedValue(false);
    notifierMock.loadPrefs.mockResolvedValue(null);
    notifierMock.savePrefs.mockResolvedValue(null);
  });

  afterEach(() => cleanup());

  it("row click expands inline (no ack, dock, navigate, or close) and second click collapses", async () => {
    const onClose = vi.fn();
    renderDrawer({ onClose });
    await screen.findByTestId("notifier-row-1");
    expect(screen.queryByTestId("notifier-row-detail-1")).not.toBeInTheDocument();

    await expandRow(1);

    expect(screen.getByTestId("notifier-row-detail-1")).toBeInTheDocument();
    expect(screen.getByTestId("notifier-row-action-1")).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("notifier-drawer-panel")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    expect(notifierMock.ackOne).not.toHaveBeenCalled();
    expect(dock.open).not.toHaveBeenCalled();
    expect(routerMocks.navigate).not.toHaveBeenCalled();

    await expandRow(1);

    expect(screen.queryByTestId("notifier-row-detail-1")).not.toBeInTheDocument();
    expect(screen.getByTestId("notifier-row-action-1")).toHaveAttribute("aria-expanded", "false");
    expect(onClose).not.toHaveBeenCalled();
    expect(dock.open).not.toHaveBeenCalled();
    expect(routerMocks.navigate).not.toHaveBeenCalled();
  });

  it("detail shows the full body and present metric chips, with route-kind Open labels", async () => {
    renderDrawer({
      events: [
        makeEvent({
          id: 20,
          type: "price_move_spike",
          entity_id: "RELIANCE",
          symbol: "RELIANCE",
          severity: "warning",
          title: "RELIANCE +5.3% day move",
          body: "Full price body text",
          occurred_at: "2026-12-10T10:00:00+05:30",
          payload: {
            trigger_kind: "day",
            trigger_move_pct: 5.3,
            threshold_pct: 5,
            turnover: 1_200_000_000,
            relative_volume: 2.4,
          },
        }),
        makeEvent({
          id: 21,
          type: "pattern_breakout",
          entity_kind: "pattern",
          entity_id: "INFY",
          symbol: "INFY",
          severity: "high",
          title: "INFY breakout",
          body: "Full pattern body text",
          occurred_at: "2026-12-10T10:05:00+05:30",
          payload: { pattern_name: "Bull flag", timeframe: "15m" },
        }),
        makeEvent({
          id: 22,
          type: "sector_turn_bullish",
          entity_kind: "sector",
          entity_id: "Banking",
          symbol: null,
          sector: "Banking",
          severity: "warning",
          title: "Banking turned bullish",
          body: "Full sector body text",
          occurred_at: "2026-12-10T10:10:00+05:30",
          payload: { turnover: 5_000_000_000 },
        }),
      ],
      unreadCount: 3,
    });
    await screen.findByTestId("notifier-row-20");
    expect(screen.getByTestId("notifier-row-20").textContent).not.toContain("Full price body text");

    await expandRow(20);
    const priceDetail = screen.getByTestId("notifier-row-detail-20");
    expect(priceDetail).toHaveTextContent("Full price body text");
    expect(priceDetail).toHaveTextContent("+5.3%");
    expect(priceDetail).toHaveTextContent("Day move");
    expect(priceDetail).toHaveTextContent("thr 5.0%");
    expect(priceDetail).toHaveTextContent("turnover");
    expect(priceDetail).toHaveTextContent("relvol 2.4x");
    expect(screen.getByTestId("notifier-row-open-20")).toHaveTextContent("Open chart");
    expect(dock.open).not.toHaveBeenCalled();
    expect(routerMocks.navigate).not.toHaveBeenCalled();

    await expandRow(21);
    const patternDetail = screen.getByTestId("notifier-row-detail-21");
    expect(patternDetail).toHaveTextContent("Full pattern body text");
    expect(patternDetail).toHaveTextContent("Bull flag");
    expect(patternDetail).toHaveTextContent("15m");
    expect(screen.getByTestId("notifier-row-open-21").textContent?.trim()).toBe("Open");

    await expandRow(22);
    const sectorDetail = screen.getByTestId("notifier-row-detail-22");
    expect(sectorDetail).toHaveTextContent("Full sector body text");
    expect(sectorDetail).toHaveTextContent("turnover");
    expect(screen.getByTestId("notifier-row-open-22").textContent?.trim()).toBe("View sector");
  });

  it("inert row expands detail without an Open button or navigation", async () => {
    const onClose = vi.fn();
    renderDrawer({
      onClose,
      events: [
        makeEvent({
          id: 9,
          type: "mystery_event",
          entity_kind: "mystery",
          entity_id: "???",
          symbol: null,
          title: "Something happened",
          body: "Inert full body",
        }),
      ],
    });
    await screen.findByTestId("notifier-row-9");

    await expandRow(9);

    expect(screen.getByTestId("notifier-row-detail-9")).toHaveTextContent("Inert full body");
    expect(screen.queryByTestId("notifier-row-open-9")).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    expect(dock.open).not.toHaveBeenCalled();
    expect(routerMocks.navigate).not.toHaveBeenCalled();
    expect(notifierMock.ackOne).not.toHaveBeenCalled();
  });

  it("group mini-row click toggles inline detail; its Open routes via activate (close before dock)", async () => {
    const onClose = vi.fn();
    const move = (id: number, time: string) =>
      makeEvent({
        id,
        type: "price_move_spike",
        entity_id: "RELIANCE",
        symbol: "RELIANCE",
        title: "RELIANCE moved",
        body: `Body for ${id}`,
        occurred_at: `2026-12-10T${time}+05:30`,
        payload: { trigger_kind: "day", trigger_move_pct: 5.3, threshold_pct: 5 },
      });
    renderDrawer({ onClose, events: [move(41, "11:00:00"), move(40, "10:00:00")], unreadCount: 2 });
    await screen.findByTestId("notifier-group-RELIANCE");

    await fireEvent.click(screen.getByTestId("notifier-group-row-RELIANCE-41"));

    expect(screen.getByTestId("notifier-row-detail-41")).toHaveTextContent("Body for 41");
    expect(screen.getByTestId("notifier-group-row-RELIANCE-41")).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByTestId("notifier-group-RELIANCE")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    expect(dock.open).not.toHaveBeenCalled();
    expect(routerMocks.navigate).not.toHaveBeenCalled();

    await fireEvent.click(screen.getByTestId("notifier-row-open-41"));

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(onClose.mock.invocationCallOrder[0]).toBeLessThan(dock.open.mock.invocationCallOrder[0]!);
    expect(dock.open).toHaveBeenCalledWith("RELIANCE", "chart", undefined);
  });

  it("row dismiss does not expand (restored row shows no detail)", async () => {
    const onClearEvent = vi.fn(async (_id: number | string) => false);
    renderDrawer({ onClearEvent, unreadCount: 1 });
    await screen.findByTestId("notifier-row-1");

    await fireEvent.click(screen.getByTestId("notifier-clear-1"));

    await waitFor(() => expect(onClearEvent).toHaveBeenCalledWith(1));
    await waitFor(() => expect(screen.getByTestId("notifier-row-1")).toBeInTheDocument());
    expect(screen.queryByTestId("notifier-row-detail-1")).not.toBeInTheDocument();
    expect(dock.open).not.toHaveBeenCalled();
    expect(routerMocks.navigate).not.toHaveBeenCalled();
  });

  it("group dismiss does not expand any mini-row detail", async () => {
    const onClearEvent = vi.fn(async (_id: number | string) => false);
    const move = (id: number, time: string) =>
      makeEvent({
        id,
        type: "price_move_spike",
        entity_id: "RELIANCE",
        symbol: "RELIANCE",
        title: "RELIANCE moved",
        body: `Body for ${id}`,
        occurred_at: `2026-12-10T${time}+05:30`,
        payload: { trigger_kind: "day", trigger_move_pct: 5.3, threshold_pct: 5 },
      });
    renderDrawer({
      events: [move(41, "11:00:00"), move(40, "10:00:00")],
      unreadCount: 2,
      onClearEvent,
    });
    await screen.findByTestId("notifier-group-RELIANCE");

    await fireEvent.click(screen.getByTestId("notifier-group-clear-RELIANCE"));

    await waitFor(() => expect(onClearEvent).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(screen.getByTestId("notifier-group-RELIANCE")).toBeInTheDocument());
    expect(screen.queryByTestId("notifier-row-detail-41")).not.toBeInTheDocument();
    expect(screen.queryByTestId("notifier-row-detail-40")).not.toBeInTheDocument();
    expect(dock.open).not.toHaveBeenCalled();
    expect(routerMocks.navigate).not.toHaveBeenCalled();
  });
});

describe("NotificationsDrawer plain line2 + grouping (V957)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    Object.assign(notifierMock.store, {
      events: [],
      unreadCount: 0,
      todayCount: 0,
      cursor: null,
      loading: false,
      error: null,
      prefs: null,
      prefsLoading: false,
      prefsError: null,
    });
    notifierMock.pollOnce.mockResolvedValue(undefined);
    notifierMock.ackOne.mockResolvedValue(true);
    notifierMock.ackAll.mockResolvedValue(0);
    notifierMock.loadMore.mockResolvedValue(false);
    notifierMock.loadPrefs.mockResolvedValue(null);
    notifierMock.savePrefs.mockResolvedValue(null);
  });

  afterEach(() => cleanup());

  it("line2 carries the plain reason per type, one span per row", async () => {
    const at = (min: number) => `2026-12-10T10:${String(min).padStart(2, "0")}:00+05:30`;
    renderDrawer({
      events: [
        makeEvent({ id: 301, type: "price_move_spike", entity_id: "RELIANCE", symbol: "RELIANCE", title: "RELIANCE day move", body: null, occurred_at: at(1), payload: { trigger_kind: "day", trigger_move_pct: 5.3, threshold_pct: 5 } }),
        makeEvent({ id: 302, type: "volume_spike_symbol", entity_id: "INFY", symbol: "INFY", title: "INFY volume spike", body: null, occurred_at: at(2), payload: { relative_volume: 5.2, avg_volume: 1_200_000, value_traded: 900_000_000, change: 2.34, currency: "INR" } }),
        makeEvent({ id: 303, type: "stock_52w_high_touch", entity_id: "TCS", symbol: "TCS", title: "TCS 52W high", body: null, occurred_at: at(3), payload: { day_high: 2950, reference_high: 2900, close: 2920, broke: true } }),
        makeEvent({ id: 304, type: "sr_level_break", entity_kind: "level", entity_id: "SBIN", symbol: "SBIN", title: "SBIN broke R1", body: null, occurred_at: at(4), payload: { level_price: 800, close: 820, distance_pct: 2.5, timeframe: "1D", role: "R1" } }),
        makeEvent({ id: 305, type: "sector_velocity_spike", entity_kind: "sector", entity_id: "Banking", symbol: null, sector: "Banking", title: "Banking velocity spike", body: null, occurred_at: at(5), payload: { signed_turnover: -3_040_000_000, delta_signed_5m: -3_040_000_000, turnover_relvol: 1, velocity_mult: 2.3, currency: "INR" } }),
        makeEvent({ id: 306, type: "sector_turn_bullish", entity_kind: "sector", entity_id: "Pharma", symbol: null, sector: "Pharma", title: "Pharma turned bullish", body: null, occurred_at: at(6), payload: { signed_turnover: 1_200_000_000, turnover: 5_000_000_000, currency: "INR" } }),
        makeEvent({ id: 307, type: "pattern_breakout", entity_kind: "pattern", entity_id: "ITC", symbol: "ITC", title: "ITC breakout", body: null, occurred_at: at(7), payload: { pattern_name: "Bull flag", timeframe: "15m", status: "confirmed", pct_to_trigger: 1.2 } }),
        makeEvent({ id: 308, type: "pattern_breakout", entity_kind: "pattern", entity_id: "HINDALCO", symbol: "HINDALCO", title: "HINDALCO breakout", body: null, occurred_at: at(8), payload: { pattern_name: "Triangle", timeframe: "5m", status: "confirmed", pct_to_trigger: 0.5, trigger: "continuous_cross" } }),
        makeEvent({ id: 309, type: "index_level_cross", entity_kind: "symbol", entity_id: "NIFTY", symbol: "NIFTY", title: "NIFTY crossed", body: null, occurred_at: at(9), payload: { level: 25000, price: 25120.5, cross_direction: "above", direction: "above" } }),
        makeEvent({ id: 310, type: "watch_price_cross", entity_id: "ADANIENT", symbol: "ADANIENT", title: "ADANIENT crossed", body: null, occurred_at: at(10), payload: { threshold: 2500, price: 2525, close: 2525, distance_pct: 1 } }),
        makeEvent({ id: 311, type: "watch_sma_cross", entity_id: "SBIN", symbol: "SBIN", title: "SBIN crossed SMA", body: null, occurred_at: at(11), payload: { sma: 2400, close: 2450, distance_pct: 2.08, timeframe: "1D" } }),
        makeEvent({ id: 312, type: "price_move_spike", entity_id: "TATAMOTORS", symbol: "TATAMOTORS", title: "TATAMOTORS day move", body: null, occurred_at: at(12), payload: { trigger_kind: "day", trigger_move_pct: -4.2, threshold_pct: 5 } }),
        makeEvent({ id: 313, type: "sr_level_touch", entity_kind: "level", entity_id: "HDFCBANK", symbol: "HDFCBANK", title: "HDFCBANK touched support", body: null, occurred_at: at(13), payload: { level_price: 1500, close: 1510, timeframe: "1D", role: "S1" } }),
        makeEvent({ id: 314, type: "sector_turn_bearish", entity_kind: "sector", entity_id: "Auto", symbol: null, sector: "Auto", title: "Auto turned bearish", body: null, occurred_at: at(14), payload: { signed_turnover: -800_000_000, currency: "INR" } }),
        makeEvent({ id: 315, type: "pattern_failed", entity_kind: "pattern", entity_id: "SBIN", symbol: "SBIN", title: "SBIN pattern failed", body: null, occurred_at: at(15), payload: { pattern_name: "Double top", timeframe: "15m" } }),
        makeEvent({ id: 316, type: "index_move_spike", entity_kind: "index", entity_id: "NIFTY", symbol: null, title: "NIFTY 5m move", body: null, occurred_at: at(16), payload: { trigger_kind: "5m", trigger_move_pct: 0.8, threshold_pct: 1 } }),
      ],
      unreadCount: 16,
    });
    await screen.findByTestId("notifier-row-301");
    const expected: Record<number, string> = {
      301: "Up 5.3% today",
      302: "Volume spike 5.2×",
      303: "Hit 52-week high",
      304: "Broke resistance",
      305: "Sector surge · Banking",
      306: "Turned bullish · Pharma",
      307: "Bull flag breakout",
      308: "Triangle breakout",
      309: "NIFTY crossed 25,000",
      310: "Your alert · price crossed ₹2,500",
      311: "Your alert · crossed SMA 2,400",
      312: "Down 4.2% today",
      313: "At support level",
      314: "Turned bearish · Auto",
      315: "Double top failed",
      316: "Up 0.8% in 5m",
    };
    for (const [id, text] of Object.entries(expected)) {
      const row = screen.getByTestId(`notifier-row-${id}`);
      expect(row.querySelectorAll('[data-testid^="notifier-row-line2-"]')).toHaveLength(1);
      expect(screen.getByTestId(`notifier-row-line2-${id}`)).toHaveTextContent(text);
      expect(row.querySelector('[data-testid^="notifier-row-type-"]')).not.toBeInTheDocument();
      expect(row.querySelector('[data-testid^="notifier-row-severity-"]')).not.toBeInTheDocument();
    }
    expect(screen.getByTestId("notifier-row-301").textContent).not.toContain("thr");
    expect(screen.getByTestId("notifier-row-301").textContent).not.toContain("Day move");

    await expandRow(301);
    expect(screen.getByTestId("notifier-row-detail-301")).toHaveTextContent("thr 5.0%");
  });

  it("line2 omits absent payload facts instead of inventing numbers", async () => {
    renderDrawer({
      events: [
        makeEvent({ id: 401, type: "volume_spike_symbol", entity_id: "INFY", symbol: "INFY", title: "INFY volume", body: null, occurred_at: "2026-12-10T10:00:00+05:30", payload: { value_traded: 900_000_000, currency: "INR" } }),
        makeEvent({ id: 402, type: "stock_52w_low_touch", entity_id: "TCS", symbol: "TCS", title: "TCS 52W low", body: null, occurred_at: "2026-12-10T10:01:00+05:30", payload: { reference_low: 1800, broke: false } }),
        makeEvent({ id: 403, type: "pattern_breakout", entity_kind: "pattern", entity_id: "ITC", symbol: "ITC", title: "ITC breakout", body: null, occurred_at: "2026-12-10T10:02:00+05:30", payload: { pattern_name: "Hammer", timeframe: "15m" } }),
        makeEvent({ id: 404, type: "sector_turn_bullish", entity_kind: "sector", entity_id: "Pharma", symbol: null, sector: "Pharma", title: "Pharma turned", body: null, occurred_at: "2026-12-10T10:03:00+05:30", payload: { turnover: 5_000_000_000, currency: "INR" } }),
        makeEvent({ id: 405, type: "watch_price_cross", entity_id: "ADANIENT", symbol: "ADANIENT", title: "ADANIENT crossed", body: null, occurred_at: "2026-12-10T10:04:00+05:30", payload: {} }),
        makeEvent({ id: 406, type: "index_level_cross", entity_kind: "symbol", entity_id: "NIFTY", symbol: "NIFTY", title: "NIFTY crossed a level", body: "Index crossed a level. Extra detail stays in the expanded view.", occurred_at: "2026-12-10T10:05:00+05:30", payload: {} }),
        makeEvent({ id: 407, type: "price_move_spike", entity_id: "SBIN", symbol: "SBIN", title: "SBIN moved", body: "Moved sharply. Threshold detail stays expanded.", occurred_at: "2026-12-10T10:06:00+05:30", payload: {} }),
      ],
      unreadCount: 7,
    });
    await screen.findByTestId("notifier-row-401");
    expect(screen.getByTestId("notifier-row-line2-401").textContent?.trim()).toBe("Volume spike");
    expect(screen.getByTestId("notifier-row-line2-402").textContent?.trim()).toBe("Hit 52-week low");
    expect(screen.getByTestId("notifier-row-line2-403").textContent?.trim()).toBe("Hammer breakout");
    expect(screen.getByTestId("notifier-row-line2-404").textContent?.trim()).toBe("Turned bullish · Pharma");
    expect(screen.getByTestId("notifier-row-line2-405").textContent?.trim()).toBe("Your alert");
    expect(screen.getByTestId("notifier-row-line2-406").textContent?.trim()).toBe("Index crossed a level");
    expect(screen.getByTestId("notifier-row-line2-407").textContent?.trim()).toBe("Moved sharply");
    expect(screen.getByTestId("notifier-row-406").textContent).not.toContain("Extra detail");
  });

  it("pins nifty500_move_5m catalog label, default pref and plain line2", async () => {
    expect(notifierTypeLabel("nifty500_move_5m")).toBe("NIFTY 500 · 5m move");
    expect(DEFAULT_NOTIFIER_PREFS).toContainEqual({
      type: "nifty500_move_5m",
      label: "NIFTY 500 · 5m move",
      enabled: true,
      min_severity: "info",
      toast: false,
      telegram: false,
    });
    renderDrawer({
      events: [
        makeEvent({ id: 317, type: "nifty500_move_5m", entity_kind: "symbol", entity_id: "TATASTEEL", symbol: "TATASTEEL", title: "TATASTEEL moved +0.86% in 5m", body: "TATASTEEL moved +0.86% in 5m", occurred_at: "2026-12-10T10:07:00+05:30", payload: { change_5m: 0.86, threshold_pct: 0.3, direction: "bullish", market: "india", universe: "NIFTY500" } }),
        makeEvent({ id: 318, type: "nifty500_move_5m", entity_kind: "symbol", entity_id: "SBIN", symbol: "SBIN", title: "SBIN moved -1.24% in 5m", body: "SBIN moved -1.24% in 5m", occurred_at: "2026-12-10T10:08:00+05:30", payload: { change_5m: -1.24, threshold_pct: 0.3, direction: "bearish", market: "india", universe: "NIFTY500" } }),
      ],
      unreadCount: 2,
    });
    await screen.findByTestId("notifier-row-317");
    expect(screen.getByTestId("notifier-row-move-317")).toHaveTextContent("+0.9%");
    expect(screen.getByTestId("notifier-row-line2-317")).toHaveTextContent("NIFTY 500 · moved +0.9% in 5m");
    expect(screen.getByTestId("notifier-row-line2-318")).toHaveTextContent("NIFTY 500 · moved -1.2% in 5m");
    expect(screen.getByTestId("notifier-row-317").textContent).not.toContain("thr");
  });

  it("mixed symbol group renders simplified mini-rows + latest move, chronological flattens it", async () => {
    renderDrawer({
      events: [
        makeEvent({ id: 501, type: "price_move_spike", entity_id: "RELIANCE", symbol: "RELIANCE", severity: "warning", title: "RELIANCE day move", body: null, occurred_at: "2026-12-10T10:00:00+05:30", payload: { trigger_kind: "day", trigger_move_pct: 5.3, threshold_pct: 5 } }),
        makeEvent({ id: 502, type: "volume_spike_symbol", entity_id: "RELIANCE", symbol: "RELIANCE", severity: "info", title: "RELIANCE volume spike", body: null, occurred_at: "2026-12-10T11:00:00+05:30", payload: { relative_volume: 5.2, avg_volume: 1_200_000, value_traded: 900_000_000, change: 2.34 } }),
        makeEvent({ id: 503, type: "price_move_spike", entity_id: "RELIANCE", symbol: "RELIANCE", severity: "info", title: "RELIANCE 5m move", body: null, occurred_at: "2026-12-10T09:00:00+05:30", payload: { trigger_kind: "5m", trigger_move_pct: 3.6, threshold_pct: 1 } }),
      ],
      unreadCount: 3,
    });
    const group = await screen.findByTestId("notifier-group-RELIANCE");
    expect(group).toHaveTextContent("RELIANCE");
    expect(screen.getByTestId("notifier-group-count-RELIANCE")).toHaveTextContent("3 alerts");
    expect(screen.queryByTestId("notifier-group-severity-RELIANCE")).not.toBeInTheDocument();
    expect(screen.queryByTestId("notifier-group-time-RELIANCE")).not.toBeInTheDocument();
    expect(group.textContent).not.toContain("WARN");
    expect(screen.getByTestId("notifier-group-move-RELIANCE")).toHaveTextContent("5.2x");
    expect(screen.getAllByTestId(/^notifier-group-row-RELIANCE-/)).toHaveLength(3);
    expect(screen.getByTestId("notifier-group-row-RELIANCE-502").textContent).not.toContain("[VOLUME]");
    expect(screen.getByTestId("notifier-group-row-line2-502")).toHaveTextContent("Volume spike 5.2×");
    expect(screen.getByTestId("notifier-group-row-RELIANCE-501").textContent).not.toContain("[DAY]");
    expect(screen.getByTestId("notifier-group-row-line2-501")).toHaveTextContent("Up 5.3% today");
    expect(screen.getByTestId("notifier-group-row-RELIANCE-501").textContent).not.toContain("Day move");
    expect(screen.getByTestId("notifier-group-row-line2-503")).toHaveTextContent("Up 3.6% in 5m");
    expect(screen.getByTestId("notifier-group-row-RELIANCE-503").textContent).not.toContain("[5M]");
    expect(screen.queryByTestId("notifier-group-row-type-502")).not.toBeInTheDocument();
    expect(screen.queryByTestId("notifier-row-502")).not.toBeInTheDocument();

    await fireEvent.click(screen.getByRole("button", { name: "Chronological" }));
    await waitFor(() => expect(screen.queryByTestId("notifier-group-RELIANCE")).not.toBeInTheDocument());
    for (const id of [501, 502, 503]) {
      expect(screen.getByTestId(`notifier-row-${id}`)).toBeInTheDocument();
    }
    expect(screen.getByTestId("notifier-row-line2-502")).toHaveTextContent("Volume spike 5.2×");
    expect(screen.getByTestId("notifier-row-502").textContent).not.toContain("relvol");
  });

  it("sector group header shows only the latest move, mini-rows use plain reasons, dismiss acks all", async () => {
    const onClearEvent = vi.fn(async (_id: number | string) => true);
    renderDrawer({
      events: [
        makeEvent({ id: 601, type: "sector_turn_bullish", entity_kind: "sector", entity_id: "Banking", symbol: null, sector: "Banking", severity: "warning", title: "Banking turned bullish", body: null, occurred_at: "2026-12-10T09:30:00+05:30", payload: { signed_turnover: 600_000_000, turnover: 5_000_000_000, currency: "INR" } }),
        makeEvent({ id: 602, type: "sector_velocity_spike", entity_kind: "sector", entity_id: "Banking", symbol: null, sector: "Banking", severity: "high", title: "Banking velocity spike", body: null, occurred_at: "2026-12-10T11:00:00+05:30", payload: { signed_turnover: -3_040_000_000, delta_signed_5m: -3_040_000_000, turnover_relvol: 1, velocity_mult: 2.3, currency: "INR" } }),
        makeEvent({ id: 603, type: "sector_turn_bearish", entity_kind: "sector", entity_id: "Banking", symbol: null, sector: "Banking", severity: "info", title: "Banking turned bearish", body: null, occurred_at: "2026-12-10T10:00:00+05:30", payload: { signed_turnover: -900_000_000, turnover: 5_000_000_000, currency: "INR" } }),
      ],
      unreadCount: 3,
      onClearEvent,
    });
    const group = await screen.findByTestId("notifier-group-sector-Banking");
    expect(group).toHaveTextContent("Banking");
    expect(screen.getByTestId("notifier-group-count-sector-Banking")).toHaveTextContent("3 alerts");
    expect(screen.queryByTestId("notifier-group-severity-sector-Banking")).not.toBeInTheDocument();
    expect(screen.queryByTestId("notifier-group-time-sector-Banking")).not.toBeInTheDocument();
    expect(screen.getByTestId("notifier-group-dot-sector-Banking").className).toContain("bg-fin-negative");
    expect(group.textContent).not.toContain("HIGH");
    expect(screen.getByTestId("notifier-group-move-sector-Banking").textContent?.trim()).toBe("-₹304.0Cr");
    expect(screen.getAllByTestId(/^notifier-group-row-sector-Banking-/)).toHaveLength(3);
    expect(screen.getByTestId("notifier-group-row-sector-Banking-602").textContent).not.toContain("[VELOCITY]");
    expect(screen.getByTestId("notifier-group-row-line2-602")).toHaveTextContent("Sector surge · Banking");
    expect(screen.getByTestId("notifier-group-row-sector-Banking-601").textContent).not.toContain("[TURN]");
    expect(screen.getByTestId("notifier-group-row-line2-601")).toHaveTextContent("Turned bullish · Banking");
    expect(screen.getByTestId("notifier-group-row-line2-603")).toHaveTextContent("Turned bearish · Banking");
    expect(screen.queryByTestId("notifier-row-602")).not.toBeInTheDocument();

    await fireEvent.click(screen.getByTestId("notifier-group-clear-sector-Banking"));
    await waitFor(() => expect(onClearEvent).toHaveBeenCalledTimes(3));
    expect(new Set(onClearEvent.mock.calls.map((call) => call[0]))).toEqual(new Set([601, 602, 603]));
    await waitFor(() => expect(screen.queryByTestId("notifier-group-sector-Banking")).not.toBeInTheDocument());
  });
});
