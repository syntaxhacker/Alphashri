// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const fetchUnderlying = vi.fn();
const fetchChain = vi.fn();

vi.mock("../api/optionsDock", async () => {
  const actual = await vi.importActual<typeof import("../api/optionsDock")>("../api/optionsDock");
  return {
    ...actual,
    fetchUnderlying: (...args: unknown[]) => fetchUnderlying(...args),
    fetchChain: (...args: unknown[]) => fetchChain(...args),
  };
});

import { OptionDockError, type OptionDockChain, type UnderlyingInfo } from "../api/optionsDock";
import {
  __openSymbols,
  __resetOptionsDock,
  addLeg,
  close,
  netPremium,
  open,
  optionsDockState,
  refresh,
  resumePolling,
  setOptionsDockState,
  removeLeg,
  setExpiry,
  setLegLots,
  setStrategy,
  staleLegs,
  suspendPolling,
  toggleLegSide,
} from "./optionsDock";

const TODAY = new Intl.DateTimeFormat("en-CA", {
  timeZone: "Asia/Kolkata",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
}).format(new Date());

function listing(overrides: Partial<UnderlyingInfo> = {}): UnderlyingInfo {
  return {
    symbol: "NIFTY",
    exchange: "NSE",
    fno: true,
    instrumentKey: "NSE_INDEX|Nifty 50",
    spot: 24031.5,
    expiries: [
      { date: "2026-03-26", weekly: true, dteDays: 2, lotSize: 65, tickSize: 0.05 },
      { date: "2026-04-02", weekly: true, dteDays: 9, lotSize: 65, tickSize: 0.05 },
    ],
    defaultExpiry: "2026-03-26",
    marketState: "open",
    ...overrides,
  };
}

function chain(expiry = "2026-03-26", spot = 24031.5): OptionDockChain {
  const empty = {
    ltp: 0,
    oi: 0,
    prevOi: 0,
    volume: 0,
    iv: null,
    delta: null,
    gamma: null,
    theta: null,
    vega: null,
    pop: null,
    bid: null,
    ask: null,
    instrumentKey: "",
  };
  return {
    expiry,
    spot,
    pcr: 1.11,
    atmIv: 13.8,
    spotChangePct: 0.42,
    asOf: "2026-03-24T14:52:00+05:30",
    rows: [
      { strike: 24000, ce: { ...empty, ltp: 114.4, oi: 8_600_000 }, pe: { ...empty, ltp: 82.9, oi: 10_200_000 } },
      { strike: 24100, ce: { ...empty, ltp: 67.7, oi: 12_400_000 }, pe: { ...empty, ltp: 136.2, oi: 5_100_000 } },
    ],
    levels: {
      spot,
      step: 100,
      thin: false,
      callWall: null,
      putWall: null,
      callWalls: [],
      putWalls: [],
      maxPain: { strike: 24000, side: "below", strength: 0.3, oi: null, payout: 1000, netGex: null },
      gex: {
        support: null,
        resistance: null,
        fuelUp: null,
        fuelDown: null,
        flip: null,
        regime: "flat",
        degraded: false,
      },
    },
  };
}

/** Resolve on the microtask queue so the two-call open sequence finishes. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  (window as any).__E2E_MOCK_MARKET_OPEN__ = false;
  __resetOptionsDock();
  fetchUnderlying.mockResolvedValue(listing());
  fetchChain.mockImplementation(async (_symbol: string, expiry: string) => chain(expiry));
});

afterEach(() => {
  __resetOptionsDock();
  vi.useRealTimers();
  delete (window as any).__E2E_MOCK_MARKET_OPEN__;
});

describe("open", () => {
  it("issues exactly one E1 and one E2 and lands on the default expiry", async () => {
    open("NIFTY");
    await flush();

    expect(fetchUnderlying).toHaveBeenCalledTimes(1);
    expect(fetchChain).toHaveBeenCalledTimes(1);
    expect(fetchChain).toHaveBeenCalledWith("NIFTY", "2026-03-26", expect.anything());
    expect(optionsDockState.symbol).toBe("NIFTY");
    expect(optionsDockState.status).toBe("ready");
    expect(optionsDockState.expiry).toBe("2026-03-26");
    expect(optionsDockState.chain?.rows).toHaveLength(2);
    expect(optionsDockState.asOf).toBe("2026-03-24T14:52:00+05:30");
  });

  it("re-opens with one E1 and one E2 (the server owns the 300 s E1 cache)", async () => {
    open("NIFTY");
    await flush();
    expect(fetchUnderlying).toHaveBeenCalledTimes(1);

    open("NIFTY", "chart");
    await flush();
    expect(fetchUnderlying).toHaveBeenCalledTimes(2);
    expect(fetchChain).toHaveBeenCalledTimes(2);
    expect(optionsDockState.mode).toBe("chart");
  });

  it("shows the non-F&O empty state without asking for a chain", async () => {
    fetchUnderlying.mockResolvedValue(listing({ fno: false, expiries: [], defaultExpiry: null }));

    open("RELIANCE");
    await flush();

    expect(fetchChain).not.toHaveBeenCalled();
    expect(optionsDockState.status).toBe("empty");
    expect(optionsDockState.error).toBeNull();
  });

  it("surfaces a 401 as an auth error and keeps the panel in the error state", async () => {
    fetchUnderlying.mockRejectedValue(new OptionDockError("auth", "Reconnect Upstox in Settings", 401));

    open("NIFTY");
    await flush();

    expect(optionsDockState.status).toBe("error");
    expect(optionsDockState.error).toMatchObject({ kind: "auth", message: "Reconnect Upstox in Settings" });
  });
});

describe("setExpiry", () => {
  it("costs exactly one request and paints the cached frame synchronously", async () => {
    open("NIFTY");
    await flush();
    fetchChain.mockClear();

    setExpiry("2026-04-02");
    // The cached-frame path is synchronous when a frame exists; here it does not,
    // so the loading state must be joined by exactly one chain request.
    expect(optionsDockState.expiry).toBe("2026-04-02");
    await flush();

    expect(fetchChain).toHaveBeenCalledTimes(1);
    expect(fetchChain).toHaveBeenCalledWith("NIFTY", "2026-04-02", expect.anything());
    expect(fetchUnderlying).toHaveBeenCalledTimes(1);
    expect(optionsDockState.chain?.expiry).toBe("2026-04-02");
  });

  it("is a no-op when the expiry is unchanged", async () => {
    open("NIFTY");
    await flush();
    fetchChain.mockClear();

    setExpiry("2026-03-26");
    await flush();

    expect(fetchChain).not.toHaveBeenCalled();
  });
});

describe("legs", () => {
  it("adds legs without a single network request", async () => {
    open("NIFTY");
    await flush();
    const calls = fetchChain.mock.calls.length + fetchUnderlying.mock.calls.length;

    addLeg({ side: "sell", type: "CE", strike: 24200, premium: 36.6 });
    addLeg({ side: "buy", type: "CE", strike: 24500, premium: 3.5 });

    expect(optionsDockState.legs).toHaveLength(2);
    expect(fetchChain.mock.calls.length + fetchUnderlying.mock.calls.length).toBe(calls);
  });

  it("uses the listing's lot size and computes net premium with credit positive", async () => {
    open("NIFTY");
    await flush();

    addLeg({ side: "sell", type: "CE", strike: 24200, premium: 36.6 });
    addLeg({ side: "buy", type: "CE", strike: 24500, premium: 3.5 });

    expect(optionsDockState.legs[0].lotSize).toBe(65);
    // (36.6 − 3.5) × 65 = ₹2 151.5 credit
    expect(netPremium()).toBeCloseTo(2151.5, 6);
  });

  it("caps the basket at four legs", async () => {
    open("NIFTY");
    await flush();

    for (const strike of [23800, 24000, 24200, 24400]) {
      addLeg({ side: "buy", type: "PE", strike, premium: 10 });
    }
    const fifth = addLeg({ side: "buy", type: "PE", strike: 24600, premium: 10 });

    expect(fifth).toBe(false);
    expect(optionsDockState.legs).toHaveLength(4);
  });

  it("flips side, steps lots and removes by key", async () => {
    open("NIFTY");
    await flush();

    addLeg({ side: "buy", type: "CE", strike: 24200, premium: 36.6 });
    const key = optionsDockState.legs[0].key;

    toggleLegSide(key);
    expect(optionsDockState.legs[0].side).toBe("sell");
    expect(netPremium()).toBeGreaterThan(0);

    setLegLots(key, 3);
    expect(optionsDockState.legs[0].lots).toBe(3);

    setLegLots(key, 0);
    expect(optionsDockState.legs[0].lots).toBe(1);

    removeLeg(key);
    expect(optionsDockState.legs).toHaveLength(0);
  });

  it("flags legs whose expiry is not on screen", async () => {
    open("NIFTY");
    await flush();

    addLeg({ side: "buy", type: "CE", strike: 24200, premium: 36.6 });
    setExpiry("2026-04-02");
    await flush();

    expect(staleLegs()).toHaveLength(1);
  });

  it("persists legs per symbol and restores them on reopen", async () => {
    open("NIFTY");
    await flush();
    addLeg({ side: "sell", type: "PE", strike: 23800, premium: 23.1 });

    close();
    expect(optionsDockState.legs).toHaveLength(0);

    open("NIFTY");
    await flush();

    expect(optionsDockState.legs).toHaveLength(1);
    expect(optionsDockState.legs[0]).toMatchObject({ side: "sell", type: "PE", strike: 23800 });
  });
});

describe("close", () => {
  it("aborts the in-flight chain request and drops the state", async () => {
    let signal: AbortSignal | undefined;
    fetchChain.mockImplementation(((_s: string, _e: string, s?: AbortSignal) => {
      signal = s;
      return new Promise(() => undefined);
    }) as never);

    open("NIFTY");
    await flush();

    expect(signal).toBeDefined();
    expect(signal!.aborted).toBe(false);

    close();

    expect(signal!.aborted).toBe(true);
    expect(optionsDockState.status).toBe("idle");
    expect(optionsDockState.symbol).toBeNull();
    expect(optionsDockState.chain).toBeNull();
  });

  it("stops polling: no request arrives after close", async () => {
    vi.useFakeTimers();
    (window as any).__E2E_MOCK_MARKET_OPEN__ = true;

    open("NIFTY");
    await vi.advanceTimersByTimeAsync(0);
    const before = fetchChain.mock.calls.length;

    close();
    await vi.advanceTimersByTimeAsync(60_000);

    expect(fetchChain.mock.calls.length).toBe(before);
  });
});

describe("polling", () => {
  it("refreshes the chain at the focused cadence while the derivatives session runs", async () => {
    vi.useFakeTimers();
    (window as any).__E2E_MOCK_MARKET_OPEN__ = true;

    open("NIFTY");
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchChain).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchChain).toHaveBeenCalledTimes(2);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchChain).toHaveBeenCalledTimes(3);
  });

  it("does not poll when the market is closed", async () => {
    vi.useFakeTimers();
    delete (window as any).__E2E_MOCK_MARKET_OPEN__;
    fetchUnderlying.mockResolvedValue(listing({ marketState: "closed" }));

    open("NIFTY");
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchChain).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(120_000);
    expect(fetchChain).toHaveBeenCalledTimes(1);
  });

  it("backs off to 30 s while the tab is hidden", async () => {
    vi.useFakeTimers();
    (window as any).__E2E_MOCK_MARKET_OPEN__ = true;
    const hidden = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");

    open("NIFTY");
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchChain).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchChain).toHaveBeenCalledTimes(1);

    await vi.advanceTimersByTimeAsync(20_000);
    expect(fetchChain).toHaveBeenCalledTimes(2);

    hidden.mockRestore();
  });

  it("suspendPolling stops the timer and resumePolling re-arms it without a fetch", async () => {
    vi.useFakeTimers();
    (window as any).__E2E_MOCK_MARKET_OPEN__ = true;

    open("NIFTY");
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchChain).toHaveBeenCalledTimes(1);

    suspendPolling();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchChain).toHaveBeenCalledTimes(1);

    resumePolling();
    // Back to the chain paints the last frame; it must not spend a request.
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchChain).toHaveBeenCalledTimes(1);

    // The cadence is rebuilt, so exactly one tick later the chain re-reads.
    await vi.advanceTimersByTimeAsync(9_999);
    expect(fetchChain).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchChain).toHaveBeenCalledTimes(2);
  });

  it("a tick that lands after suspendPolling cannot re-arm the timer", async () => {
    vi.useFakeTimers();
    (window as any).__E2E_MOCK_MARKET_OPEN__ = true;

    open("NIFTY");
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchChain).toHaveBeenCalledTimes(1);

    // A refresh is in flight when the chain goes off screen; its tail would
    // normally call schedulePoll() and keep polling a hidden table.
    let release: (value: OptionDockChain) => void = () => undefined;
    fetchChain.mockImplementation(
      () => new Promise<OptionDockChain>((resolve) => (release = resolve)),
    );
    const inFlight = refresh();
    suspendPolling();
    release(chain("2026-03-26"));
    await inFlight;

    await vi.advanceTimersByTimeAsync(60_000);
    expect(fetchChain).toHaveBeenCalledTimes(2);
  });
});

describe("429 handling", () => {
  it("keeps the last frame painted and sets the paused chip", async () => {
    vi.useFakeTimers();
    (window as any).__E2E_MOCK_MARKET_OPEN__ = true;

    open("NIFTY");
    await vi.advanceTimersByTimeAsync(0);
    expect(optionsDockState.chain).not.toBeNull();

    fetchChain.mockRejectedValueOnce(new OptionDockError("rate_limited", "slow down", 429, 8000));
    await vi.advanceTimersByTimeAsync(10_000);

    expect(optionsDockState.status).toBe("ready");
    expect(optionsDockState.chain).not.toBeNull();
    expect(optionsDockState.chain?.rows).toHaveLength(2);
    expect(optionsDockState.error).toBeNull();
    expect(optionsDockState.paused).toMatchObject({ retryAfterMs: 8000, reason: "rate_limited" });
    // The deadline is absolute so the UI can count down instead of replaying 8 s.
    expect(optionsDockState.paused!.retryAt).toBe(Date.now() + 8000);
  });

  it("clears the pause on a successful retry", async () => {
    vi.useFakeTimers();
    (window as any).__E2E_MOCK_MARKET_OPEN__ = true;

    open("NIFTY");
    await vi.advanceTimersByTimeAsync(0);

    fetchChain.mockRejectedValueOnce(new OptionDockError("rate_limited", "slow down", 429, 2000));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(optionsDockState.paused).not.toBeNull();

    await vi.advanceTimersByTimeAsync(2_000);
    expect(optionsDockState.paused).toBeNull();
  });

  it("schedules no retry for a 429 while the derivatives session is closed", async () => {
    vi.useFakeTimers();
    delete (window as any).__E2E_MOCK_MARKET_OPEN__;
    fetchUnderlying.mockResolvedValue(listing({ marketState: "closed" }));
    fetchChain.mockRejectedValueOnce(new OptionDockError("rate_limited", "slow down", 429, 2000));

    open("NIFTY");
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchChain).toHaveBeenCalledTimes(1);
    expect(optionsDockState.paused).toMatchObject({ reason: "rate_limited" });

    // Well past the retry-after: no retry is scheduled while the market is shut.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchChain).toHaveBeenCalledTimes(1);
  });

  it("schedules a retry for a 429 while the derivatives session is open", async () => {
    vi.useFakeTimers();
    (window as any).__E2E_MOCK_MARKET_OPEN__ = true;
    fetchChain.mockRejectedValueOnce(new OptionDockError("rate_limited", "slow down", 429, 2000));

    open("NIFTY");
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchChain).toHaveBeenCalledTimes(1);
    expect(optionsDockState.paused).toMatchObject({ reason: "rate_limited" });

    await vi.advanceTimersByTimeAsync(2_000);
    expect(fetchChain).toHaveBeenCalledTimes(2);
    expect(optionsDockState.paused).toBeNull();
  });
});

describe("failed refresh", () => {
  it("surfaces an auth error after a good frame, keeps the chain and keeps polling", async () => {
    vi.useFakeTimers();
    (window as any).__E2E_MOCK_MARKET_OPEN__ = true;

    open("NIFTY");
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchChain).toHaveBeenCalledTimes(1);
    expect(optionsDockState.chain?.rows).toHaveLength(2);

    fetchChain.mockRejectedValueOnce(new OptionDockError("auth", "Reconnect Upstox in Settings", 401));
    await vi.advanceTimersByTimeAsync(10_000);

    expect(fetchChain).toHaveBeenCalledTimes(2);
    expect(optionsDockState.error).toMatchObject({
      kind: "auth",
      message: "Reconnect Upstox in Settings",
    });
    // The last frame stays painted instead of a frozen live-looking chain.
    expect(optionsDockState.chain?.rows).toHaveLength(2);
    expect(optionsDockState.chain?.asOf).toBe("2026-03-24T14:52:00+05:30");

    // A poll is scheduled: the next interval triggers another fetch.
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchChain).toHaveBeenCalledTimes(3);
  });

  it("surfaces a 5xx upstream error and keeps polling", async () => {
    vi.useFakeTimers();
    (window as any).__E2E_MOCK_MARKET_OPEN__ = true;

    open("NIFTY");
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchChain).toHaveBeenCalledTimes(1);

    fetchChain.mockRejectedValueOnce(new OptionDockError("upstream", "Upstox unavailable", 502));
    await vi.advanceTimersByTimeAsync(10_000);

    expect(optionsDockState.error).toMatchObject({
      kind: "upstream",
      message: "Upstox unavailable",
    });
    expect(optionsDockState.chain?.rows).toHaveLength(2);

    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchChain).toHaveBeenCalledTimes(3);
  });

  it("429 pauses without spinning on the regular interval", async () => {
    vi.useFakeTimers();
    (window as any).__E2E_MOCK_MARKET_OPEN__ = true;

    open("NIFTY");
    await vi.advanceTimersByTimeAsync(0);
    expect(fetchChain).toHaveBeenCalledTimes(1);

    fetchChain.mockRejectedValueOnce(new OptionDockError("rate_limited", "slow down", 429, 8000));
    await vi.advanceTimersByTimeAsync(10_000);
    expect(fetchChain).toHaveBeenCalledTimes(2);
    expect(optionsDockState.paused).toMatchObject({ reason: "rate_limited" });

    // The regular 10 s cadence must not fire while paused (no spin).
    await vi.advanceTimersByTimeAsync(5_000);
    expect(fetchChain).toHaveBeenCalledTimes(2);

    // The retry-after timer fires once and clears the pause.
    await vi.advanceTimersByTimeAsync(3_000);
    expect(fetchChain).toHaveBeenCalledTimes(3);
    expect(optionsDockState.paused).toBeNull();
  });
});

describe("levels patching", () => {
  it("replaces the levels object on a same-shape tick when it changes", async () => {
    open("NIFTY");
    await flush();
    expect(optionsDockState.chain?.levels?.maxPain?.strike).toBe(24000);

    const moved = chain();
    moved.levels = {
      ...moved.levels!,
      maxPain: { ...moved.levels!.maxPain!, strike: 23900, strength: 0.42 },
      gex: {
        ...moved.levels!.gex!,
        support: { strike: 23950, side: "below", strength: 0.2, oi: null, payout: null, netGex: 1.1 },
      },
    };
    fetchChain.mockResolvedValueOnce(moved);
    await refresh();

    expect(optionsDockState.chain?.levels?.maxPain?.strike).toBe(23900);
    expect(optionsDockState.chain?.levels?.gex?.support?.strike).toBe(23950);
  });

  it("keeps the levels identity when a tick does not change levels", async () => {
    open("NIFTY");
    await flush();
    const before = optionsDockState.chain!.levels;

    fetchChain.mockResolvedValueOnce(chain());
    await refresh();

    expect(optionsDockState.chain!.levels).toBe(before);
  });
});

describe("frames", () => {
  it("keeps at most three chain frames", async () => {
    const { __frames } = await import("./optionsDock");
    fetchUnderlying.mockResolvedValue(
      listing({
        expiries: [1, 2, 3, 4, 5].map((n) => ({
          date: `2026-04-0${n}`,
          weekly: true,
          dteDays: n,
          lotSize: 65,
          tickSize: 0.05,
        })),
        defaultExpiry: "2026-04-01",
      }),
    );

    open("NIFTY");
    await flush();
    for (const date of ["2026-04-02", "2026-04-03", "2026-04-04"]) {
      setExpiry(date);
      await flush();
    }

    expect(__frames.size).toBeLessThanOrEqual(3);
  });

  it("tracks at most five open symbols, oldest dropped first", async () => {
    for (const symbol of ["NIFTY", "BANKNIFTY", "FINNIFTY", "MIDCPNIFTY", "SENSEX", "RELIANCE"]) {
      fetchUnderlying.mockResolvedValueOnce(listing({ symbol }));
      fetchChain.mockResolvedValueOnce(chain());
      open(symbol);
      await flush();
    }

    expect(__openSymbols).toHaveLength(5);
    expect(__openSymbols).not.toContain("NIFTY");
    expect(__openSymbols[__openSymbols.length - 1]).toBe("RELIANCE");
  });

  it("a cached expiry paints without a loading blank", async () => {
    open("NIFTY");
    await flush();
    setExpiry("2026-04-02");
    await flush();
    expect(optionsDockState.chain?.expiry).toBe("2026-04-02");

    setExpiry("2026-03-26");
    // Synchronous: the cached frame is applied before the refresh returns.
    expect(optionsDockState.status).toBe("ready");
    expect(optionsDockState.chain?.expiry).toBe("2026-03-26");
  });
});

describe("refresh", () => {
  it("re-reads the current frame", async () => {
    open("NIFTY");
    await flush();
    fetchChain.mockClear();

    await refresh();

    expect(fetchChain).toHaveBeenCalledTimes(1);
    expect(fetchChain).toHaveBeenCalledWith("NIFTY", "2026-03-26", expect.anything());
  });
});

describe("strategy presets", () => {
  it("builds the preset's legs and records the active preset", async () => {
    open("NIFTY");
    await flush();

    setStrategy("bull_call_spread");

    expect(optionsDockState.activePreset).toBe("bull_call_spread");
    expect(optionsDockState.presetUnavailable).toBe(false);
    expect(optionsDockState.legs).toHaveLength(2);
    // Chips sort sell→buy, then CE→PE, then strike.
    expect(optionsDockState.legs[0]).toMatchObject({
      side: "sell",
      type: "CE",
      strike: 24100,
      lotSize: 65,
      expiry: "2026-03-26",
    });
    expect(optionsDockState.legs[1]).toMatchObject({ side: "buy", type: "CE", strike: 24000 });
    // Premiums come from the frame, not from a placeholder.
    expect(optionsDockState.legs[1].premium).toBeCloseTo(114.4, 6);
  });

  it("builds the synthetic-future and credit-spread presets from the frame", async () => {
    open("NIFTY");
    await flush();

    setStrategy("long_synthetic_future");
    expect(optionsDockState.activePreset).toBe("long_synthetic_future");
    expect(optionsDockState.presetUnavailable).toBe(false);
    expect(optionsDockState.legs).toHaveLength(2);
    // Chips sort sell→buy: the sold put first, then the bought call, one strike.
    expect(optionsDockState.legs[0]).toMatchObject({ side: "sell", type: "PE", strike: 24000, fromPreset: true });
    expect(optionsDockState.legs[1]).toMatchObject({ side: "buy", type: "CE", strike: 24000, fromPreset: true });

    // Two listed strikes compress the bear call credit spread to one step.
    setStrategy("bear_call_credit_spread");
    expect(optionsDockState.legs).toHaveLength(2);
    expect(
      optionsDockState.legs.map((leg) => `${leg.side} ${leg.type} ${leg.strike}`).sort(),
    ).toEqual(["buy CE 24100", "sell CE 24000"]);

    // The ATM put sits on the chain floor, so the bull put has no lower wing.
    setStrategy("bull_put_credit_spread");
    expect(optionsDockState.activePreset).toBe("bull_put_credit_spread");
    expect(optionsDockState.presetUnavailable).toBe(true);
    expect(optionsDockState.legs).toEqual([]);
  });

  it("costs no request — the preset prices from the in-memory frame", async () => {
    open("NIFTY");
    await flush();
    fetchChain.mockClear();

    setStrategy("long_call");

    expect(fetchChain).not.toHaveBeenCalled();
    expect(optionsDockState.legs).toHaveLength(1);
  });

  it("rebuilds the legs from the new chain when the expiry changes", async () => {
    open("NIFTY");
    await flush();
    setStrategy("bull_call_spread");
    expect(optionsDockState.legs[0].expiry).toBe("2026-03-26");

    setExpiry("2026-04-02");
    await flush();

    expect(optionsDockState.activePreset).toBe("bull_call_spread");
    expect(optionsDockState.legs).toHaveLength(2);
    expect(optionsDockState.legs.every((leg) => leg.expiry === "2026-04-02")).toBe(true);
    expect(staleLegs()).toHaveLength(0);
  });

  it("clears the legs but keeps the id when the chain cannot hold the preset", async () => {
    open("NIFTY");
    await flush();

    // Two strikes a side is not enough for an iron condor's two wings.
    setStrategy("iron_condor");

    expect(optionsDockState.activePreset).toBe("iron_condor");
    expect(optionsDockState.presetUnavailable).toBe(true);
    expect(optionsDockState.legs).toEqual([]);
  });

  it("keeps the selection and clears the legs when a rebuild stops fitting", async () => {
    open("NIFTY");
    await flush();
    setStrategy("bull_call_spread");
    expect(optionsDockState.legs).toHaveLength(2);

    // The far expiry lists one strike only: a spread needs two.
    fetchChain.mockImplementation(async (_symbol: string, expiry: string) => {
      const frame = chain(expiry);
      return { ...frame, rows: frame.rows.slice(0, 1) };
    });
    setExpiry("2026-04-02");
    await flush();

    expect(optionsDockState.activePreset).toBe("bull_call_spread");
    expect(optionsDockState.presetUnavailable).toBe(true);
    expect(optionsDockState.legs).toEqual([]);
  });

  it("rebuilds when a refresh changes the strike set, without asking again", async () => {
    open("NIFTY");
    await flush();
    setStrategy("bull_call_spread");
    expect(optionsDockState.legs.every((leg) => leg.expiry === "2026-03-26")).toBe(true);
    fetchChain.mockClear();

    // Same expiry, a different strike ladder — a shape change, not a tick.
    fetchChain.mockResolvedValueOnce({
      ...chain(),
      rows: [
        { strike: 23900, ce: { ltp: 140.1, oi: 0, iv: null }, pe: { ltp: 40.2, oi: 0, iv: null } },
        { strike: 24000, ce: { ltp: 92.5, oi: 0, iv: null }, pe: { ltp: 61.0, oi: 0, iv: null } },
        { strike: 24100, ce: { ltp: 55.4, oi: 0, iv: null }, pe: { ltp: 98.3, oi: 0, iv: null } },
      ],
    });
    await refresh();

    expect(fetchChain).toHaveBeenCalledTimes(1);
    expect(optionsDockState.activePreset).toBe("bull_call_spread");
    expect(optionsDockState.legs).toHaveLength(2);
    // Priced from the new ladder, not carried over from the old one.
    expect(optionsDockState.legs.map((leg) => leg.strike).sort()).toEqual([24000, 24100]);
  });

  it("setStrategy(null) clears the selection and the legs", async () => {
    open("NIFTY");
    await flush();
    setStrategy("long_call");
    expect(optionsDockState.legs).toHaveLength(1);

    setStrategy(null);

    expect(optionsDockState.activePreset).toBeNull();
    expect(optionsDockState.presetUnavailable).toBe(false);
    expect(optionsDockState.legs).toEqual([]);
  });

  it("ignores an unknown preset id", async () => {
    open("NIFTY");
    await flush();

    setStrategy("not_a_preset");

    expect(optionsDockState.activePreset).toBeNull();
    expect(optionsDockState.legs).toEqual([]);
  });

  it("re-reads the preset premium on a same-shape tick but keeps the lots", async () => {
    open("NIFTY");
    await flush();
    setStrategy("long_call");
    const key = optionsDockState.legs[0].key;
    setLegLots(key, 3);

    const moved = chain();
    moved.rows[0].ce.ltp = 120.5;
    fetchChain.mockResolvedValueOnce(moved);
    await refresh();

    expect(optionsDockState.legs[0].lots).toBe(3);
    expect(optionsDockState.legs[0].premium).toBeCloseTo(120.5, 6);
  });

  it("does not forget the hand-picked legs on a tick", async () => {
    open("NIFTY");
    await flush();
    addLeg({ side: "buy", type: "PE", strike: 24000, premium: 82.9 });

    const moved = chain();
    moved.rows[1].pe.ltp = 150;
    fetchChain.mockResolvedValueOnce(moved);
    await refresh();

    expect(optionsDockState.legs).toHaveLength(1);
    expect(optionsDockState.legs[0].premium).toBeCloseTo(82.9, 6);
  });

  it("clearing on close drops the preset too", async () => {
    open("NIFTY");
    await flush();
    setStrategy("long_call");

    close();

    expect(optionsDockState.activePreset).toBeNull();
    expect(optionsDockState.legs).toEqual([]);
  });
});

describe("preset vs hand-picked legs", () => {
  it("reprices preset legs on a tick but keeps a hand-picked leg's premium", async () => {
    open("NIFTY");
    await flush();
    setStrategy("long_call");
    expect(optionsDockState.legs).toHaveLength(1);
    expect(optionsDockState.legs[0].fromPreset).toBe(true);

    // Hand-picked at a strike that IS listed, with a premium the chain never
    // quotes — without the flag the tick would silently overwrite 999.
    addLeg({ side: "sell", type: "CE", strike: 24100, premium: 999 });
    const manual = optionsDockState.legs.find((leg) => leg.strike === 24100)!;
    expect(manual.fromPreset).toBe(false);

    const moved = chain();
    moved.rows[0].ce.ltp = 130.5; // 24000 CE — the preset leg
    moved.rows[1].ce.ltp = 77.7;  // 24100 CE — the hand-picked leg
    fetchChain.mockResolvedValueOnce(moved);
    await refresh();

    const presetAfter = optionsDockState.legs.find((leg) => leg.strike === 24000)!;
    const manualAfter = optionsDockState.legs.find((leg) => leg.strike === 24100)!;
    expect(presetAfter.premium).toBeCloseTo(130.5, 6);
    expect(presetAfter.fromPreset).toBe(true);
    expect(manualAfter.premium).toBe(999);
    expect(manualAfter.fromPreset).toBe(false);
  });

  it("drops a hand-picked leg when the strategy changes", async () => {
    open("NIFTY");
    await flush();
    setStrategy("long_call");
    addLeg({ side: "buy", type: "PE", strike: 24100, premium: 999 });
    expect(optionsDockState.legs.some((leg) => leg.type === "PE" && leg.strike === 24100)).toBe(true);

    setStrategy("bull_call_spread");

    expect(optionsDockState.legs.some((leg) => leg.type === "PE" && leg.strike === 24100)).toBe(false);
    expect(optionsDockState.legs.length).toBeGreaterThan(0);
    expect(optionsDockState.legs.every((leg) => leg.fromPreset === true)).toBe(true);
  });
});

describe("flight isolation and terminal statuses", () => {
  it("normal open resolves ready with exactly two requests (E1 then E2)", async () => {
    open("NIFTY");
    await flush();

    expect(fetchUnderlying).toHaveBeenCalledTimes(1);
    expect(fetchChain).toHaveBeenCalledTimes(1);
    expect(optionsDockState.status).toBe("ready");
    expect(optionsDockState.refreshing).toBe(false);
  });

  it("switching expiry while the listing is in flight does not abort it", async () => {
    let resolveListing!: (info: UnderlyingInfo) => void;
    let listingSignal: AbortSignal | undefined;
    fetchUnderlying.mockImplementation(((_s: string, signal?: AbortSignal) => {
      listingSignal = signal;
      return new Promise((resolve) => {
        resolveListing = resolve;
      });
    }) as never);

    open("NIFTY");
    await flush();
    expect(listingSignal).toBeDefined();
    expect(listingSignal!.aborted).toBe(false);

    // expiries are not known yet, so the switch is ignored — crucially it must
    // not cancel the listing flight.
    setExpiry("2026-03-26");
    expect(listingSignal!.aborted).toBe(false);
    expect(fetchChain).not.toHaveBeenCalled();

    resolveListing(listing());
    await flush();

    expect(listingSignal!.aborted).toBe(false);
    expect(fetchChain).toHaveBeenCalledTimes(1);
    expect(fetchChain).toHaveBeenCalledWith("NIFTY", "2026-03-26", expect.anything());
    expect(optionsDockState.expiries).toHaveLength(2);
    expect(optionsDockState.expiry).toBe("2026-03-26");
    expect(optionsDockState.status).toBe("ready");
    expect(optionsDockState.chain?.rows).toHaveLength(2);
  });

  it("ignores a stale expiry that the listing never offered", async () => {
    open("NIFTY");
    await flush();
    fetchChain.mockClear();

    setExpiry("2026-11-17");
    await flush();

    expect(fetchChain).not.toHaveBeenCalled();
    expect(optionsDockState.expiry).toBe("2026-03-26");
    expect(optionsDockState.chain?.expiry).toBe("2026-03-26");
    expect(optionsDockState.status).toBe("ready");
  });

  it("a superseded chain fetch cannot strand the panel in loading", async () => {
    const resolvers: Array<(frame: OptionDockChain) => void> = [];
    fetchChain.mockImplementation((() => new Promise((resolve) => {
      resolvers.push(resolve);
    })) as never);

    open("NIFTY");
    await flush();
    expect(optionsDockState.status).toBe("loading");
    expect(optionsDockState.refreshing).toBe(true);

    setExpiry("2026-04-02");
    await flush();
    expect(fetchChain).toHaveBeenCalledTimes(2);

    // The abandoned request resolving late must not touch the panel.
    resolvers[0](chain("2026-03-26"));
    await flush();
    expect(optionsDockState.expiry).toBe("2026-04-02");
    expect(optionsDockState.status).toBe("loading");

    // The current request lands the terminal status.
    resolvers[1](chain("2026-04-02"));
    await flush();
    expect(optionsDockState.status).toBe("ready");
    expect(optionsDockState.chain?.expiry).toBe("2026-04-02");
    expect(optionsDockState.refreshing).toBe(false);
  });

  it("a timed-out chain lands in error with a working Retry, never loading", async () => {
    fetchChain.mockRejectedValue(new OptionDockError("timeout", "The options service took too long to respond"));

    open("NIFTY");
    await flush();

    expect(optionsDockState.status).toBe("error");
    expect(optionsDockState.error).toMatchObject({ kind: "timeout" });
    expect(optionsDockState.refreshing).toBe(false);
    expect(optionsDockState.chain).toBeNull();

    fetchChain.mockResolvedValueOnce(chain());
    await refresh();

    expect(fetchChain).toHaveBeenCalledTimes(2);
    expect(optionsDockState.status).toBe("ready");
    expect(optionsDockState.error).toBeNull();
  });

  it("a 200 empty chain for an unlisted expiry is empty, not a 0-row ready table", async () => {
    open("NIFTY");
    await flush();

    // A stale query param can still put an unlisted date on the state; the
    // backend answers any well-formed expiry with 200 + chain: [].
    setOptionsDockState("expiry", "2026-11-17");
    fetchChain.mockResolvedValueOnce({ ...chain("2026-11-17"), rows: [] });
    await refresh();

    expect(fetchChain).toHaveBeenCalledWith("NIFTY", "2026-11-17", expect.anything());
    expect(optionsDockState.status).toBe("empty");
    expect(optionsDockState.chain).toBeNull();
    expect(optionsDockState.error).toBeNull();
    expect(optionsDockState.refreshing).toBe(false);
  });
});

describe("__resetOptionsDock", () => {
  it("returns every field to its initial value", async () => {
    open("NIFTY");
    await flush();
    __resetOptionsDock();

    expect(optionsDockState.symbol).toBeNull();
    expect(optionsDockState.expiry).toBeNull();
    expect(optionsDockState.chain).toBeNull();
    expect(optionsDockState.legs).toEqual([]);
    expect(optionsDockState.status).toBe("idle");
    expect(TODAY).toMatch(/^\d{4}-\d{2}-\d{2}$/);
  });
});
