// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const { mockStateData, sseLeader } = vi.hoisted(() => {
  const mockStateData = { data: null as Record<string, any> | null, isLoading: false };
  type LeaderState = { isLeader: boolean; visible: boolean };
  let state: LeaderState = { isLeader: true, visible: true };
  const listeners = new Set<(next: LeaderState) => void>();
  const sseLeader = {
    getState: (): LeaderState => ({ ...state }),
    subscribe: (listener: (next: LeaderState) => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    start: vi.fn(() => () => {}),
    setState: (partial: Partial<LeaderState>) => {
      const next = { ...state, ...partial };
      if (next.isLeader === state.isLeader && next.visible === state.visible) return;
      state = next;
      for (const listener of Array.from(listeners)) listener({ ...state });
    },
    reset: () => {
      state = { isLeader: true, visible: true };
      listeners.clear();
    },
  };
  return { mockStateData, sseLeader };
});

vi.mock("../state/sseLeader", () => ({
  getSseLeaderState: () => sseLeader.getState(),
  subscribeSseLeader: (listener: (next: { isLeader: boolean; visible: boolean }) => void) =>
    sseLeader.subscribe(listener),
  startSseLeaderElection: () => sseLeader.start(),
  __resetSseLeaderForTests: () => sseLeader.reset(),
}));

vi.mock("../state", () => ({
  setIsLoading: vi.fn(),
  setError: vi.fn(),
  setData: vi.fn(),
  setActiveScreener: vi.fn(),
  setSortColumn: vi.fn(),
  setSortDirection: vi.fn(),
  setScreenerOptions: vi.fn(),
  setProfileMetaById: vi.fn(),
  setProfileFilters: vi.fn(),
  setAutoRefreshInterval: vi.fn(),
  autoRefreshInterval: null,
  autoRefreshSeconds: 60,
  activeScreener: "trending",
  profileMetaById: {},
  get data() { return mockStateData.data; },
  get isLoading() { return mockStateData.isLoading; },
  screenerOptions: [],
  profileFilters: {},
  DEFAULT_SCREENER_DATA: { screener: null, symbols: [] },
}));

vi.mock("../state/backtest", () => ({
  getBacktestState: vi.fn(() => ({ currentView: "screener" })),
}));

vi.mock("../hooks/useFetch", () => ({
  abortPendingRequest: vi.fn(() => new AbortController()),
  isAbortError: vi.fn((e: unknown) => e instanceof DOMException && e.name === "AbortError"),
}));

vi.mock("../utils/runtime_utils", () => ({
  detectAddedSymbols: vi.fn(() => ({ addedPrimary: [], addedSecondary: [] })),
}));

vi.mock("../utils/notifications", () => ({
  pushNotification: vi.fn(),
  markNewSymbols: vi.fn(),
}));

vi.mock("../state/auth", () => ({
  fetchWithAuth: vi.fn(),
}));

// Fixed IST instants injected into the real session helper; the holiday-only
// helper stays holiday-only so the after-hours regressions fail on the old code.
const clock = vi.hoisted(() => ({ now: new Date("2026-11-16T05:30:00Z") })); // Mon 11:00 IST

vi.mock("../api/holidays_api", () => ({
  fetchHolidays: vi.fn(async () => []),
  fetchHolidayCheck: vi.fn(),
}));

vi.mock("../state/holidays", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../state/holidays")>();
  const istDate = (now: Date) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(now);
  return {
    ...actual,
    isMarketClosedToday: (now?: Date) => actual.isTradingHoliday(istDate(now ?? clock.now)),
    isMarketOpenNow: (now?: Date) => actual.isMarketOpenNow(now ?? clock.now),
  };
});

import { fetchWithAuth } from "../state/auth";
import { fetchData, resetLoadingState, detectAutoRefreshChanges, setRenderCallback, setupAutoRefresh } from "./index";
import * as state from "../state";
import * as backtestModule from "../state/backtest";
import type { BacktestState } from "../state/backtest";
import { isAbortError } from "../hooks/useFetch";
import { detectAddedSymbols } from "../utils/runtime_utils";
import { pushNotification, markNewSymbols } from "../utils/notifications";
import { fetchHolidays } from "../api/holidays_api";
import { loadHolidays, resetHolidays } from "../state/holidays";

const mockedFetch = vi.mocked(fetchWithAuth);
const mockedIsAbortError = vi.mocked(isAbortError);

function setClock(utcIso: string) {
  clock.now = new Date(utcIso);
}

async function setHoliday(date: string, description: string) {
  vi.mocked(fetchHolidays).mockResolvedValueOnce([{ date, description, type: "trading" }]);
  resetHolidays();
  await loadHolidays();
}

beforeEach(() => {
  vi.clearAllMocks();
  sseLeader.reset();
  setRenderCallback(() => {});
  setClock("2026-11-16T05:30:00Z"); // Monday 11:00 IST — open
  delete (window as any).__E2E_MOCK_MARKET_OPEN__;
  vi.mocked(fetchHolidays).mockResolvedValue([]);
  resetHolidays();
});

describe("fetchData", () => {
  it("builds URL with provider, mode, screener params", async () => {
    mockedFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ screener: "trending", symbols: [] }),
    } as Response);

    await fetchData("upstox", "intraday", "trending", "manual");

    const calledUrl = mockedFetch.mock.calls[0][0] as string;
    expect(calledUrl).toContain("provider=upstox");
    expect(calledUrl).toContain("mode=intraday");
    expect(calledUrl).toContain("screener=trending");
  });

  it("sets loading true and then false on success", async () => {
    mockedFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ screener: "trending", symbols: [] }),
    } as Response);

    await fetchData();

    expect(state.setIsLoading).toHaveBeenCalledWith(true);
    expect(state.setIsLoading).toHaveBeenLastCalledWith(false);
  });

  it("times out a hanging fetch into error + loading false instead of spinning forever", async () => {
    vi.useFakeTimers();
    try {
      mockedIsAbortError.mockReturnValue(false);
      mockedFetch.mockReturnValue(new Promise(() => {}));
      const promise = fetchData();
      await vi.advanceTimersByTimeAsync(15_000);
      await promise;
      expect(state.setError).toHaveBeenCalledWith(expect.stringMatching(/timed out/i), null);
      expect(state.setIsLoading).toHaveBeenLastCalledWith(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it("clears error before fetching", async () => {
    mockedFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ screener: "trending" }),
    } as Response);

    await fetchData();

    expect(state.setError).toHaveBeenCalledWith(null);
  });

  it("sets error on non-ok response", async () => {
    mockedFetch.mockResolvedValue({
      ok: false,
      status: 500,
      statusText: "Internal Server Error",
    } as Response);

    await fetchData();

    expect(state.setError).toHaveBeenCalledWith("HTTP 500", expect.objectContaining({ status: 500 }));
    expect(state.setIsLoading).toHaveBeenLastCalledWith(false);
  });

  it("keeps a structured 503 body as a typed error instead of dropping it to HTTP 503", async () => {
    mockedFetch.mockResolvedValue({
      ok: false,
      status: 503,
      headers: new Headers({ "Retry-After": "5" }),
      json: async () => ({
        detail: {
          code: "database_unavailable",
          message: "The database is unavailable right now.",
        },
      }),
    } as Response);

    await fetchData();

    expect(state.setError).toHaveBeenCalledWith(
      "Database unavailable right now — retry shortly",
      expect.objectContaining({
        status: 503,
        code: "database_unavailable",
        retryAfterMs: 5_000,
      }),
    );
  });

  it("sets error with message on thrown Error", async () => {
    mockedFetch.mockRejectedValue(new Error("Custom error"));

    await fetchData();

    expect(state.setError).toHaveBeenCalledWith("Custom error", null);
  });

  it("sets generic error on non-Error thrown", async () => {
    mockedFetch.mockRejectedValue("string error");

    await fetchData();

    expect(state.setError).toHaveBeenCalledWith("Failed to fetch", null);
  });

  it("does not set error when request is aborted", async () => {
    const abortError = new DOMException("The user aborted a request.", "AbortError");
    mockedFetch.mockRejectedValue(abortError);
    mockedIsAbortError.mockReturnValue(true);

    await fetchData();

    expect(state.setError).not.toHaveBeenCalledWith(expect.anything());
  });

  it("does not reset loading when request is aborted", async () => {
    const abortError = new DOMException("The user aborted a request.", "AbortError");
    mockedFetch.mockRejectedValue(abortError);
    mockedIsAbortError.mockReturnValue(true);

    await fetchData();

    expect(state.setIsLoading).toHaveBeenCalledWith(true);
    expect(state.setIsLoading).toHaveBeenCalledTimes(1);
  });

  it("calls renderCallback", async () => {
    const renderCb = vi.fn();
    setRenderCallback(renderCb);
    mockedFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ screener: "trending" }),
    } as Response);

    await fetchData();

    expect(renderCb).toHaveBeenCalled();
  });

  it("applies default_sort from profile_meta when present", async () => {
    mockedFetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        screener: "trending",
        profile_meta: { default_sort: { column: "change_pct", direction: "asc" } },
      }),
    } as Response);

    await fetchData();

    expect(state.setSortColumn).toHaveBeenCalledWith("change_pct");
    expect(state.setSortDirection).toHaveBeenCalledWith("asc");
  });

  it("does not call sort setters when no default_sort", async () => {
    mockedFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ screener: "trending" }),
    } as Response);

    await fetchData();

    expect(state.setSortColumn).not.toHaveBeenCalled();
    expect(state.setSortDirection).not.toHaveBeenCalled();
  });
});

describe("resetLoadingState", () => {
  it("sets loading to false and calls renderCallback", () => {
    const renderCb = vi.fn();
    setRenderCallback(renderCb);

    resetLoadingState();

    expect(state.setIsLoading).toHaveBeenCalledWith(false);
    expect(renderCb).toHaveBeenCalled();
  });
});

describe("detectAutoRefreshChanges", () => {
  it("does nothing when no symbols are added", () => {
    vi.mocked(detectAddedSymbols).mockReturnValue({ addedPrimary: [], addedSecondary: [] });

    detectAutoRefreshChanges(null, null);

    expect(pushNotification).not.toHaveBeenCalled();
  });

  it("detects primary and secondary added symbols", () => {
    vi.mocked(detectAddedSymbols).mockReturnValue({
      addedPrimary: ["TATASTEEL", "INFY"],
      addedSecondary: ["WIPRO"],
    });

    (state as any).screenerOptions = [{ id: "trending", label: "Trending" }];

    detectAutoRefreshChanges(null, { screener: "trending" } as any);

    expect(markNewSymbols).toHaveBeenCalled();
    expect(pushNotification).toHaveBeenCalled();
  });
});

interface ControllableSse {
  stream: ReadableStream<Uint8Array>;
  enqueue: (text: string) => void;
  close: () => void;
}

function controllableSse(): ControllableSse {
  let controller: ReadableStreamDefaultController<Uint8Array> | null = null;
  const stream = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  return {
    stream,
    enqueue: (text) => controller?.enqueue(new TextEncoder().encode(text)),
    close: () => controller?.close(),
  };
}

const sseFrame = (event: string, payload: Record<string, unknown>) =>
  `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;

describe("setupAutoRefresh", () => {
  let streamChannels: ControllableSse[] = [];

  const streamCallList = () =>
    mockedFetch.mock.calls.filter(([url]) => String(url).includes("/api/screeners/stream"));
  const dataCallList = () =>
    mockedFetch.mock.calls.filter(([url]) => !String(url).includes("/api/screeners/stream"));
  const screenerDataResponse = () =>
    ({
      ok: true,
      status: 200,
      json: async () => ({ screener: "trending", symbols: [] }),
    }) as unknown as Response;

  function installControllableStream(): void {
    streamChannels = [];
    mockedFetch.mockImplementation(async (url: unknown) => {
      if (String(url).includes("/api/screeners/stream")) {
        const channel = controllableSse();
        streamChannels.push(channel);
        return { ok: true, status: 200, body: channel.stream } as unknown as Response;
      }
      return screenerDataResponse();
    });
  }

  async function flushStream(): Promise<void> {
    for (let i = 0; i < 10; i += 1) {
      await Promise.resolve();
      await vi.advanceTimersByTimeAsync(0);
    }
  }

  beforeEach(() => {
    // Default: stream gate off (404) so existing poll tests stay poll-only.
    mockedFetch.mockImplementation(async (url: unknown) => {
      if (String(url).includes("/api/screeners/stream")) {
        return { ok: false, status: 404, body: null } as unknown as Response;
      }
      return screenerDataResponse();
    });
    mockStateData.data = { screener: "trending", symbols: [{ symbol: "RELIANCE" }] };
    // `mockReturnValue` survives clearAllMocks, so a "backtest" view from an
    // earlier case would silently gate every later interval tick.
    vi.mocked(backtestModule.getBacktestState).mockReturnValue({
      currentView: "screener",
    } as unknown as BacktestState);
    // Route state is global to the file; each case starts on a bare screener route.
    window.location.search = "";
    window.location.pathname = "/screener";
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("clears existing interval and sets up new one", () => {
    (state as any).autoRefreshInterval = 123;
    const spyClear = vi.spyOn(globalThis, "clearInterval");
    setupAutoRefresh();
    expect(spyClear).toHaveBeenCalledWith(123);
    expect(state.setAutoRefreshInterval).toHaveBeenCalled();
    spyClear.mockRestore();
    (state as any).autoRefreshInterval = null;
  });

  it("skips auto-refresh on backtest view", async () => {
    vi.useFakeTimers();
    // Only `currentView` is read by the guard under test.
    vi.mocked(backtestModule.getBacktestState).mockReturnValue({
      currentView: "backtest",
    } as unknown as BacktestState);
    setupAutoRefresh();
    await vi.advanceTimersByTimeAsync(60000);
    expect(dataCallList()).toHaveLength(0);
  });

  it("skips auto-refresh on config tab", async () => {
    vi.useFakeTimers();
    window.location.search = "?tab=config";
    setupAutoRefresh();
    await vi.advanceTimersByTimeAsync(60000);
    expect(dataCallList()).toHaveLength(0);
  });

  it("skips auto-refresh on correlation tab", async () => {
    vi.useFakeTimers();
    window.location.search = "?tab=correlation";
    setupAutoRefresh();
    await vi.advanceTimersByTimeAsync(60000);
    expect(dataCallList()).toHaveLength(0);
  });

  it("skips auto-refresh on the /screener/config path tab", async () => {
    vi.useFakeTimers();
    window.location.pathname = "/screener/config";
    setupAutoRefresh();
    await vi.advanceTimersByTimeAsync(60000);
    expect(dataCallList()).toHaveLength(0);
  });

  it("skips auto-refresh on the /screener/correlation path tab", async () => {
    vi.useFakeTimers();
    window.location.pathname = "/screener/correlation";
    setupAutoRefresh();
    await vi.advanceTimersByTimeAsync(60000);
    expect(dataCallList()).toHaveLength(0);
  });

  it("refreshes on the default /screener path", async () => {
    vi.useFakeTimers();
    window.location.pathname = "/screener";
    setupAutoRefresh();
    await vi.advanceTimersByTimeAsync(60000);
    expect(mockedFetch).toHaveBeenCalled();
  });

  it("skips auto-refresh on config tab (no timers)", () => {
    window.location.search = "?tab=config";
    setupAutoRefresh();
    expect(state.setAutoRefreshInterval).toHaveBeenCalled();
  });

  it("throws error when fetchData is called from interval without tab param", () => {
    // This verifies the interval setup works (interval is created)
    vi.useFakeTimers();
    setupAutoRefresh();
    expect(state.setAutoRefreshInterval).toHaveBeenCalled();
    vi.useRealTimers();
  });

  // Fixed-instant regressions: the holiday-only helper returned "open" at 17:11.
  it("skips auto-refresh at 17:11 IST on a weekday", async () => {
    vi.useFakeTimers();
    setClock("2026-11-16T11:41:00Z"); // Monday 17:11 IST
    setupAutoRefresh();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(dataCallList()).toHaveLength(0);
  });

  it("refreshes at 11:00 IST on a weekday", async () => {
    vi.useFakeTimers();
    setClock("2026-11-16T05:30:00Z"); // Monday 11:00 IST
    setupAutoRefresh();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mockedFetch).toHaveBeenCalled();
  });

  it("skips auto-refresh on a holiday at 11:00 IST", async () => {
    vi.useFakeTimers();
    setClock("2026-01-26T05:30:00Z"); // Republic Day, Monday 11:00 IST
    await setHoliday("2026-01-26", "Republic Day");
    setupAutoRefresh();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(dataCallList()).toHaveLength(0);
  });

  it("__E2E_MOCK_MARKET_OPEN__ refreshes at 17:11 IST", async () => {
    vi.useFakeTimers();
    setClock("2026-11-16T11:41:00Z");
    (window as any).__E2E_MOCK_MARKET_OPEN__ = true;
    setupAutoRefresh();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mockedFetch).toHaveBeenCalled();
    delete (window as any).__E2E_MOCK_MARKET_OPEN__;
  });

  it("uses the 10s intraday cadence only while the session is open", () => {
    const setIntervalSpy = vi.spyOn(globalThis, "setInterval");
    (state as any).activeScreener = "intraday_5m";
    try {
      setClock("2026-11-16T05:30:00Z"); // 11:00 IST — open
      setupAutoRefresh();
      expect(setIntervalSpy).toHaveBeenCalledWith(expect.any(Function), 10_000);
      setClock("2026-11-16T11:41:00Z"); // 17:11 IST — closed
      setupAutoRefresh();
      expect(setIntervalSpy).toHaveBeenCalledWith(expect.any(Function), 60_000);
    } finally {
      (state as any).activeScreener = "trending";
      setIntervalSpy.mockRestore();
    }
  });

  it("freshness frame triggers one debounced refresh, dedupes repeats, and suppresses poll while connected", async () => {
    vi.useFakeTimers();
    installControllableStream();
    setupAutoRefresh();
    await flushStream();
    expect(streamCallList()).toHaveLength(1);
    const [url, init] = streamCallList()[0] as [string, { headers: Record<string, string> }];
    expect(url).toContain("/api/screeners/stream?screener=trending");
    expect(init.headers.Accept).toBe("text/event-stream");

    streamChannels[0].enqueue(
      sseFrame("connected", { screener: "trending", last_updated: "2026-11-16T05:30:00Z" }),
    );
    await flushStream();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(dataCallList()).toHaveLength(0);

    // Same last_updated as the connected seed: no refresh.
    streamChannels[0].enqueue(
      sseFrame("snapshot-freshness", { screener: "trending", last_updated: "2026-11-16T05:30:00Z" }),
    );
    await flushStream();
    await vi.advanceTimersByTimeAsync(500);
    expect(dataCallList()).toHaveLength(0);

    streamChannels[0].enqueue(
      sseFrame("snapshot-freshness", { screener: "trending", last_updated: "2026-11-16T05:31:00Z" }),
    );
    await flushStream();
    await vi.advanceTimersByTimeAsync(499);
    expect(dataCallList()).toHaveLength(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(dataCallList()).toHaveLength(1);

    streamChannels[0].enqueue(
      sseFrame("snapshot-freshness", { screener: "trending", last_updated: "2026-11-16T05:31:00Z" }),
    );
    streamChannels[0].enqueue(
      sseFrame("snapshot-freshness", { screener: "52w_high", last_updated: "2026-11-16T05:32:00Z" }),
    );
    await flushStream();
    await vi.advanceTimersByTimeAsync(500);
    expect(dataCallList()).toHaveLength(1);

    streamChannels[0].enqueue(
      sseFrame("snapshot-freshness", { screener: "trending", last_updated: "2026-11-16T05:33:00Z" }),
    );
    await flushStream();
    await vi.advanceTimersByTimeAsync(500);
    expect(dataCallList()).toHaveLength(2);
  });

  it("resync refetches once and reconnects, reseeding from the new connected frame", async () => {
    vi.useFakeTimers();
    installControllableStream();
    setupAutoRefresh();
    await flushStream();
    streamChannels[0].enqueue(
      sseFrame("connected", { screener: "trending", last_updated: "2026-11-16T05:30:00Z" }),
    );
    streamChannels[0].enqueue(
      sseFrame("snapshot-freshness", { screener: "trending", last_updated: "2026-11-16T05:31:00Z" }),
    );
    await flushStream();
    await vi.advanceTimersByTimeAsync(500);
    expect(dataCallList()).toHaveLength(1);

    streamChannels[0].enqueue(sseFrame("resync", { reason: "max_lifetime" }));
    await flushStream();
    expect(dataCallList()).toHaveLength(2);
    expect(streamCallList()).toHaveLength(2);
    expect(streamChannels).toHaveLength(2);

    streamChannels[1].enqueue(
      sseFrame("connected", { screener: "trending", last_updated: "2026-11-16T05:31:00Z" }),
    );
    streamChannels[1].enqueue(
      sseFrame("snapshot-freshness", { screener: "trending", last_updated: "2026-11-16T05:31:00Z" }),
    );
    await flushStream();
    await vi.advanceTimersByTimeAsync(500);
    expect(dataCallList()).toHaveLength(2);

    streamChannels[1].enqueue(
      sseFrame("snapshot-freshness", { screener: "trending", last_updated: "2026-11-16T05:34:00Z" }),
    );
    await flushStream();
    await vi.advanceTimersByTimeAsync(500);
    expect(dataCallList()).toHaveLength(3);
  });

  it("stream 404 falls back to the existing poll with no reconnect", async () => {
    vi.useFakeTimers();
    setupAutoRefresh();
    await flushStream();
    expect(streamCallList()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(dataCallList()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(dataCallList()).toHaveLength(2);
    expect(streamCallList()).toHaveLength(1);
  });

  it("stream network error falls back to the existing poll", async () => {
    vi.useFakeTimers();
    mockedFetch.mockImplementation(async (url: unknown) => {
      if (String(url).includes("/api/screeners/stream")) throw new Error("network down");
      return screenerDataResponse();
    });
    setupAutoRefresh();
    await flushStream();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(dataCallList()).toHaveLength(1);
    expect(streamCallList()).toHaveLength(1);
  });

  it("non-leader opens no stream and polls; becoming leader opens the stream", async () => {
    vi.useFakeTimers();
    sseLeader.setState({ isLeader: false, visible: true });
    installControllableStream();
    setupAutoRefresh();
    await flushStream();
    expect(streamCallList()).toHaveLength(0);
    expect(sseLeader.start).toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(60_000);
    expect(dataCallList()).toHaveLength(1);
    expect(streamCallList()).toHaveLength(0);

    sseLeader.setState({ isLeader: true, visible: true });
    await flushStream();
    expect(streamCallList()).toHaveLength(1);
    expect(String(streamCallList()[0][0])).toContain("/api/screeners/stream?screener=trending");
  });

  it("hidden tab opens no stream even while leader; visible leader opens it", async () => {
    vi.useFakeTimers();
    sseLeader.setState({ isLeader: true, visible: false });
    installControllableStream();
    setupAutoRefresh();
    await flushStream();
    expect(streamCallList()).toHaveLength(0);

    sseLeader.setState({ isLeader: true, visible: true });
    await flushStream();
    expect(streamCallList()).toHaveLength(1);
  });

  it("losing leadership aborts the stream and resumes polling; regaining reconnects", async () => {
    vi.useFakeTimers();
    installControllableStream();
    setupAutoRefresh();
    await flushStream();
    expect(streamCallList()).toHaveLength(1);
    const firstCall = streamCallList()[0] as [string, { signal?: AbortSignal }];
    streamChannels[0].enqueue(
      sseFrame("connected", { screener: "trending", last_updated: "2026-11-16T05:30:00Z" }),
    );
    await flushStream();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(dataCallList()).toHaveLength(0);

    sseLeader.setState({ isLeader: false, visible: true });
    await flushStream();
    expect(firstCall[1].signal?.aborted).toBe(true);
    expect(streamCallList()).toHaveLength(1);

    await vi.advanceTimersByTimeAsync(60_000);
    expect(dataCallList()).toHaveLength(1);
    expect(streamCallList()).toHaveLength(1);

    sseLeader.setState({ isLeader: true, visible: true });
    await flushStream();
    expect(streamCallList()).toHaveLength(2);
  });

  it("404 gate-off stays poll-only across leadership changes", async () => {
    vi.useFakeTimers();
    setupAutoRefresh();
    await flushStream();
    expect(streamCallList()).toHaveLength(1);

    sseLeader.setState({ isLeader: false, visible: true });
    await flushStream();
    sseLeader.setState({ isLeader: true, visible: true });
    await flushStream();
    expect(streamCallList()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(dataCallList()).toHaveLength(1);
  });

  it("skips polling while hidden and refreshes on visibilitychange only when visible", async () => {
    vi.useFakeTimers();
    const descriptor = Object.getOwnPropertyDescriptor(document, "visibilityState");
    let visibility: DocumentVisibilityState = "hidden";
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => visibility,
    });
    try {
      setupAutoRefresh();
      await flushStream();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(dataCallList()).toHaveLength(0);

      visibility = "visible";
      document.dispatchEvent(new Event("visibilitychange"));
      await flushStream();
      expect(dataCallList()).toHaveLength(1);

      visibility = "hidden";
      document.dispatchEvent(new Event("visibilitychange"));
      await flushStream();
      expect(dataCallList()).toHaveLength(1);
    } finally {
      if (descriptor) Object.defineProperty(document, "visibilityState", descriptor);
      else delete (document as unknown as Record<string, unknown>).visibilityState;
    }
  });

  it("detaches the previous visibility listener when setupAutoRefresh re-runs", async () => {
    vi.useFakeTimers();
    setupAutoRefresh();
    await flushStream();
    setupAutoRefresh();
    await flushStream();
    document.dispatchEvent(new Event("visibilitychange"));
    await flushStream();
    expect(dataCallList()).toHaveLength(1);
  });
});
