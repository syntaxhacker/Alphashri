// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import {
  fetchAbnormalEvents,
  fetchAbnormalPlaybook,
  fetchAbnormalScan,
  type AbnormalEventsResponse,
  type AbnormalPlaybook,
  type AbnormalScanResponse,
} from "../api/abnormalRadar";
import {
  __resetAbnormalRadar,
  clear,
  getAbnormalRadarState,
  loadEvents,
  loadPlaybook,
  loadScan,
  setSelectedSymbol,
  subscribe,
} from "./abnormalRadar";

vi.mock("../api/abnormalRadar", () => ({
  fetchAbnormalScan: vi.fn(),
  fetchAbnormalEvents: vi.fn(),
  fetchAbnormalPlaybook: vi.fn(),
}));

const mockScan = vi.mocked(fetchAbnormalScan);
const mockEvents = vi.mocked(fetchAbnormalEvents);
const mockPlaybook = vi.mocked(fetchAbnormalPlaybook);

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function scanFor(symbol: string): AbnormalScanResponse {
  return {
    status: "ok",
    as_of: "2026-12-30T14:45:00+05:30",
    session_date: "2026-12-30",
    market_state: "open",
    source: "upstox_v3_quotes",
    latency_seconds: 1.1,
    delayed: false,
    count: 1,
    items: [
      {
        symbol,
        instrument_key: `NSE_EQ|${symbol}`,
        score: 80,
        severity: "high",
        state: "confirmed",
        tags: ["circuit_lock"],
        title: `${symbol} abnormal move`,
        change_pct: 19.9,
        ltp: 1000,
        circuit_status: "upper_lock",
        buy_share_ratio: 0.8,
        evidence: {},
        caveats: [],
        source: "upstox_v3_quotes",
        as_of: "2026-12-30T14:45:00+05:30",
        delayed: false,
      },
    ],
  };
}

function playbookFor(symbol: string): AbnormalPlaybook {
  return {
    status: "ok",
    symbol,
    as_of: "2026-12-30T14:45:00+05:30",
    session_date: "2026-12-30",
    quote: null,
    timeline: [],
    depth: {},
    derivatives: {},
    catalyst: [],
    linked_names: [],
    levels: {},
    assessment: { score: 80, severity: "high", tags: [], caveats: [] },
    source: "upstox_v3_quotes",
    delayed: false,
  };
}

beforeEach(() => {
  __resetAbnormalRadar();
  vi.clearAllMocks();
});

afterEach(() => {
  __resetAbnormalRadar();
});

describe("abnormal radar store", () => {
  test("tracks loading and loaded states for scan, events and playbook", async () => {
    const scanWait = deferred<AbnormalScanResponse>();
    const eventsWait = deferred<AbnormalEventsResponse>();
    const playbookWait = deferred<AbnormalPlaybook>();
    mockScan.mockReturnValueOnce(scanWait.promise);
    mockEvents.mockReturnValueOnce(eventsWait.promise);
    mockPlaybook.mockReturnValueOnce(playbookWait.promise);

    const notified = vi.fn();
    const unsubscribe = subscribe(notified);
    try {
      const pending = loadScan({ universe: "all_equity" });
      expect(getAbnormalRadarState()).toMatchObject({ loading: true, error: null, scan: null });
      scanWait.resolve(scanFor("RELIANCE"));
      await pending;
      expect(getAbnormalRadarState().scan?.items[0].symbol).toBe("RELIANCE");
      expect(getAbnormalRadarState().loading).toBe(false);

      const eventsPending = loadEvents({ symbol: "RELIANCE", limit: 25 });
      expect(getAbnormalRadarState().loading).toBe(true);
      eventsWait.resolve({ status: "ok", count: 0, items: [] });
      await eventsPending;
      expect(getAbnormalRadarState()).toMatchObject({ events: [], loading: false });

      setSelectedSymbol(" reliance ");
      expect(getAbnormalRadarState().selectedSymbol).toBe("RELIANCE");
      const playbookPending = loadPlaybook();
      expect(getAbnormalRadarState().loading).toBe(true);
      playbookWait.resolve(playbookFor("RELIANCE"));
      await playbookPending;
      expect(getAbnormalRadarState().playbook?.symbol).toBe("RELIANCE");
      expect(getAbnormalRadarState().loading).toBe(false);
      expect(notified).toHaveBeenCalled();
    } finally {
      unsubscribe();
    }
  });

  test("records errors without fabricating empty data", async () => {
    mockScan.mockRejectedValueOnce(new Error("Abnormal radar upstream market data is unavailable."));
    await loadScan({ universe: "all_equity" });
    expect(getAbnormalRadarState()).toMatchObject({
      loading: false,
      scan: null,
      error: "Abnormal radar upstream market data is unavailable.",
    });

    mockEvents.mockRejectedValueOnce(new Error("Event store unavailable"));
    await loadEvents();
    expect(getAbnormalRadarState()).toMatchObject({ loading: false, events: [], error: "Event store unavailable" });

    setSelectedSymbol("TCS");
    mockPlaybook.mockRejectedValueOnce(new Error("Playbook unavailable"));
    await loadPlaybook();
    expect(getAbnormalRadarState()).toMatchObject({ loading: false, playbook: null, error: "Playbook unavailable" });
  });

  test("switching universe aborts the old scan and ignores its late response", async () => {
    const first = deferred<AbnormalScanResponse>();
    const second = deferred<AbnormalScanResponse>();
    mockScan.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);

    const firstLoad = loadScan({ universe: "all_equity" });
    const firstSignal = mockScan.mock.calls[0][0]?.signal;
    const secondLoad = loadScan({ universe: "nifty_50" });
    expect(firstSignal?.aborted).toBe(true);

    second.resolve(scanFor("TCS"));
    await secondLoad;
    expect(getAbnormalRadarState().scan?.items[0].symbol).toBe("TCS");

    first.resolve(scanFor("RELIANCE"));
    await firstLoad;
    expect(getAbnormalRadarState().scan?.items[0].symbol).toBe("TCS");
    expect(getAbnormalRadarState().loading).toBe(false);
    expect(mockScan.mock.calls[1][0]?.universe).toBe("nifty_50");
  });

  test("switching symbol while a playbook is in flight does not overwrite the newer one", async () => {
    const reliance = deferred<AbnormalPlaybook>();
    const tcs = deferred<AbnormalPlaybook>();
    mockPlaybook.mockReturnValueOnce(reliance.promise).mockReturnValueOnce(tcs.promise);

    setSelectedSymbol("RELIANCE");
    const firstLoad = loadPlaybook();
    const firstSignal = mockPlaybook.mock.calls[0][1];
    const secondLoad = loadPlaybook("TCS");
    expect(firstSignal?.aborted).toBe(true);
    expect(getAbnormalRadarState().selectedSymbol).toBe("TCS");

    tcs.resolve(playbookFor("TCS"));
    await secondLoad;
    expect(getAbnormalRadarState().playbook?.symbol).toBe("TCS");

    reliance.resolve(playbookFor("RELIANCE"));
    await firstLoad;
    expect(getAbnormalRadarState().playbook?.symbol).toBe("TCS");
    expect(getAbnormalRadarState().loading).toBe(false);
  });

  test("setSelectedSymbol aborts an in-flight playbook and clear resets everything", async () => {
    const pending = deferred<AbnormalPlaybook>();
    mockPlaybook.mockReturnValueOnce(pending.promise);
    setSelectedSymbol("INFY");
    const flight = loadPlaybook();
    const signal = mockPlaybook.mock.calls[0][1];

    setSelectedSymbol("HDFCBANK");
    expect(signal?.aborted).toBe(true);
    pending.resolve(playbookFor("INFY"));
    await flight;
    expect(getAbnormalRadarState().playbook).toBeNull();

    setSelectedSymbol("HDFCBANK");
    mockPlaybook.mockResolvedValueOnce(playbookFor("HDFCBANK"));
    await loadPlaybook();
    expect(getAbnormalRadarState().playbook?.symbol).toBe("HDFCBANK");

    clear();
    expect(getAbnormalRadarState()).toEqual({
      scan: null,
      events: [],
      eventsResponse: null,
      playbook: null,
      loading: false,
      error: null,
      selectedSymbol: null,
    });
  });
});
