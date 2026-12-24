import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import {
  getOptionsState,
  subscribe,
  subscribeToFields,
  setExpiry,
  setUnderlying,
  setFilters,
  resetFilters,
  getFilteredChain,
  getStrikeMatrix,
  getAvailableExpiries,
  getAvailableUnderlyingSymbols,
  getUnderlyingInfo,
  fetchPositions,
  fetchChain,
  initOptionsState,
  __resetOptionsStore,
} from "./optionsStore";
import { getExpiries, getOptionChain, getPositions, getSpotPrice, getUnderlyings } from "../api/upstoxOptions";
import { ApiError } from "../api/apiError";
import type { OptionContract, Expiry, Position, Underlying } from "../api/upstoxOptions";

vi.mock("../api/upstoxOptions", () => ({
  getOptionChain: vi.fn(),
  getUnderlyings: vi.fn(),
  getExpiries: vi.fn(),
  getSpotPrice: vi.fn(),
  getPositions: vi.fn(),
}));

function createMockContract(overrides: Partial<OptionContract> = {}): OptionContract {
  return {
    instrument_key: "key-1",
    trading_symbol: "NIFTY24000CE",
    strike_price: 24000,
    expiry: "2025-02-27",
    instrument_type: "CE",
    lot_size: 25,
    tick_size: 0.05,
    weekly: true,
    ...overrides,
  };
}

function createMockExpiry(date: string): Expiry {
  return { date, weekly: true, days_to_expiry: 30 };
}

function createMockUnderlying(symbol: string): Underlying {
  return { symbol, name: symbol, instrument_key: `key-${symbol}`, lot_size: 25, tick_size: 0.05 };
}

// Same-strike CE+PE pair at 24k, used by the CE/PE type-filter tests.
function createCePePair() {
  return [
    createMockContract({
      strike_price: 24000,
      instrument_type: "CE",
      trading_symbol: "NIFTY24000CE",
    }),
    createMockContract({
      strike_price: 24000,
      instrument_type: "PE",
      trading_symbol: "NIFTY24000PE",
    }),
  ];
}

// 23900/24000/24100 CE strikes around spot 24000, shared by the moneyness tests.
function createItmCeTrio() {
  return [
    createMockContract({ strike_price: 23900, instrument_type: "CE", trading_symbol: "NIFTY23900CE" }),
    createMockContract({ strike_price: 24000, instrument_type: "CE", trading_symbol: "NIFTY24000CE" }),
    createMockContract({ strike_price: 24100, instrument_type: "CE", trading_symbol: "NIFTY24100CE" }),
  ];
}

// Point the store at a chain (and optionally a spot price) for getFilteredChain assertions.
function setChain(contracts: OptionContract[], spotPrice?: number | null) {
  const state = getOptionsState() as any;
  state.optionChain = contracts;
  if (spotPrice !== undefined) state.spotPrice = spotPrice;
}

function resetStoreState() {
  const state = getOptionsState();
  (state as any).optionChain = [];
  (state as any).spotPrice = null;
  (state as any).summary = undefined;
  (state as any).levels = null;
  (state as any).expiries = [];
  (state as any).underlyings = [];
  (state as any).filters = {
    strikeRange: [0, 1000000],
    optionType: "BOTH",
    moneyness: "ALL",
    sortBy: "strike_price",
    sortOrder: "asc",
  };
}

describe("optionsStore initial state", () => {
  beforeEach(() => {
    resetStoreState();
  });

  it("has correct initial state", () => {
    const state = getOptionsState();
    expect(state.selectedUnderlying).toBe("");
    expect(state.selectedExpiry).toBe("");
    expect(state.optionChain).toEqual([]);
    expect(state.positions).toEqual([]);
    expect(state.loading).toBe(false);
    expect(state.error).toBeNull();
    expect(state.filters.optionType).toBe("BOTH");
    expect(state.filters.moneyness).toBe("ALL");
    expect(state.filters.strikeRange).toEqual([0, 1000000]);
    expect(state.filters.sortBy).toBe("strike_price");
    expect(state.filters.sortOrder).toBe("asc");
    expect(state.spotPrice).toBeNull();
    expect(state.underlyings).toEqual([]);
    expect(state.expiries).toEqual([]);
  });
});

describe("subscribe", () => {
  it("returns unsubscribe function", () => {
    const unsub = subscribe(vi.fn());
    expect(typeof unsub).toBe("function");
    unsub();
  });
});

describe("setExpiry", () => {
  beforeEach(() => {
    resetStoreState();
  });

  it("updates selectedExpiry", () => {
    setExpiry("2025-02-27");
    expect(getOptionsState().selectedExpiry).toBe("2025-02-27");
  });
});

describe("setFilters", () => {
  beforeEach(() => {
    resetStoreState();
  });

  it("merges partial filters", () => {
    setFilters({ optionType: "CE" });
    const state = getOptionsState();
    expect(state.filters.optionType).toBe("CE");
    expect(state.filters.moneyness).toBe("ALL");
  });

  it("sets strikeRange", () => {
    setFilters({ strikeRange: [23000, 25000] });
    expect(getOptionsState().filters.strikeRange).toEqual([23000, 25000]);
  });

  it("sets moneyness filter", () => {
    setFilters({ moneyness: "ITM" });
    expect(getOptionsState().filters.moneyness).toBe("ITM");
  });

  it("sets sort order", () => {
    setFilters({ sortOrder: "desc" });
    expect(getOptionsState().filters.sortOrder).toBe("desc");
  });
});

describe("resetFilters", () => {
  beforeEach(() => {
    resetStoreState();
  });

  it("resets filters to defaults", () => {
    setFilters({ optionType: "CE", moneyness: "ITM", strikeRange: [100, 200] });
    resetFilters();
    const state = getOptionsState();
    expect(state.filters.optionType).toBe("BOTH");
    expect(state.filters.moneyness).toBe("ALL");
    expect(state.filters.strikeRange).toEqual([0, 1000000]);
    expect(state.filters.sortOrder).toBe("asc");
  });
});

describe("getFilteredChain", () => {
  beforeEach(() => {
    resetStoreState();
  });
  afterEach(() => {
    resetStoreState();
  });

  it("returns empty array when no contracts", () => {
    expect(getFilteredChain()).toEqual([]);
  });

  it("filters by strike range", () => {
    setChain(
      [
        createMockContract({ strike_price: 23000 }),
        createMockContract({ strike_price: 24000 }),
        createMockContract({ strike_price: 25000 }),
      ],
      24000,
    );
    setFilters({ strikeRange: [23500, 24500] });

    const result = getFilteredChain();
    expect(result).toHaveLength(1);
    expect(result[0].strike_price).toBe(24000);
  });

  it("includes strikes exactly on both range bounds", () => {
    setChain(
      [
        createMockContract({ strike_price: 23500 }),
        createMockContract({ strike_price: 24500 }),
        createMockContract({ strike_price: 24501 }),
      ],
      24000,
    );
    setFilters({ strikeRange: [23500, 24500] });

    const result = getFilteredChain();
    expect(result.map((c) => c.strike_price)).toEqual([23500, 24500]);
  });

  it("filters by option type CE", () => {
    setChain(createCePePair());
    setFilters({ optionType: "CE" });

    const result = getFilteredChain();
    expect(result).toHaveLength(1);
    expect(result[0].instrument_type).toBe("CE");
  });

  it("filters by option type PE", () => {
    setChain(createCePePair());
    setFilters({ optionType: "PE" });

    const result = getFilteredChain();
    expect(result).toHaveLength(1);
    expect(result[0].instrument_type).toBe("PE");
  });

  it("filters by moneyness ITM for CE", () => {
    setChain(createItmCeTrio(), 24000);
    setFilters({ moneyness: "ITM" });

    const result = getFilteredChain();
    expect(result).toHaveLength(1);
    expect(result[0].strike_price).toBe(23900);
  });

  it("does not filter by moneyness when spotPrice is null", () => {
    setChain(
      [
        createMockContract({
          strike_price: 23900,
          instrument_type: "CE",
          trading_symbol: "NIFTY23900CE",
        }),
        createMockContract({
          strike_price: 24100,
          instrument_type: "CE",
          trading_symbol: "NIFTY24100CE",
        }),
      ],
      null,
    );
    setFilters({ moneyness: "ITM" });

    const result = getFilteredChain();
    expect(result).toHaveLength(2);
  });

  it("sorts ascending by strike_price", () => {
    setChain([
      createMockContract({ strike_price: 25000 }),
      createMockContract({ strike_price: 23000 }),
      createMockContract({ strike_price: 24000 }),
    ]);
    setFilters({ sortBy: "strike_price", sortOrder: "asc" });

    const result = getFilteredChain();
    expect(result.map((c) => c.strike_price)).toEqual([23000, 24000, 25000]);
  });

  it("sorts descending by strike_price", () => {
    setChain([
      createMockContract({ strike_price: 23000 }),
      createMockContract({ strike_price: 25000 }),
      createMockContract({ strike_price: 24000 }),
    ]);
    setFilters({ sortBy: "strike_price", sortOrder: "desc" });

    const result = getFilteredChain();
    expect(result.map((c) => c.strike_price)).toEqual([25000, 24000, 23000]);
  });

  it("applies all filters together", () => {
    setChain(
      [
        ...createItmCeTrio(),
        createMockContract({
          strike_price: 23900,
          instrument_type: "PE",
          trading_symbol: "NIFTY23900PE",
        }),
      ],
      24000,
    );
    setFilters({ optionType: "CE", moneyness: "ITM", strikeRange: [0, 100000] });

    const result = getFilteredChain();
    expect(result).toHaveLength(1);
    expect(result[0].strike_price).toBe(23900);
  });
});

describe("getStrikeMatrix", () => {
  beforeEach(() => {
    resetStoreState();
  });
  afterEach(() => {
    resetStoreState();
  });

  it("returns empty array when no contracts", () => {
    expect(getStrikeMatrix()).toEqual([]);
  });

  it("groups CE and PE by strike price", () => {
    const [ce, pe] = createCePePair();
    setChain([ce, pe]);

    const matrix = getStrikeMatrix();
    expect(matrix).toHaveLength(1);
    expect(matrix[0].strike).toBe(24000);
    expect(matrix[0].ce).toEqual(ce);
    expect(matrix[0].pe).toEqual(pe);
  });

  it("handles CE-only strike", () => {
    const [ce] = createCePePair();
    setChain([ce]);

    const matrix = getStrikeMatrix();
    expect(matrix).toHaveLength(1);
    expect(matrix[0].ce).toEqual(ce);
    expect(matrix[0].pe).toBeNull();
  });

  it("handles PE-only strike", () => {
    const [, pe] = createCePePair();
    setChain([pe]);

    const matrix = getStrikeMatrix();
    expect(matrix).toHaveLength(1);
    expect(matrix[0].ce).toBeNull();
    expect(matrix[0].pe).toEqual(pe);
  });

  it("sorts by strike price ascending", () => {
    setChain([
      createMockContract({ strike_price: 25000, instrument_type: "CE" }),
      createMockContract({ strike_price: 23000, instrument_type: "CE" }),
      createMockContract({ strike_price: 24000, instrument_type: "CE" }),
    ]);

    const matrix = getStrikeMatrix();
    expect(matrix.map((m) => m.strike)).toEqual([23000, 24000, 25000]);
  });

  it("handles multiple strikes with mixed types", () => {
    const [ce24000, pe24000] = createCePePair();
    setChain([
      ce24000,
      createMockContract({
        strike_price: 25000,
        instrument_type: "PE",
        trading_symbol: "NIFTY25000PE",
      }),
      createMockContract({
        strike_price: 25000,
        instrument_type: "CE",
        trading_symbol: "NIFTY25000CE",
      }),
      pe24000,
    ]);

    const matrix = getStrikeMatrix();
    expect(matrix).toHaveLength(2);
    expect(matrix[0].strike).toBe(24000);
    expect(matrix[1].strike).toBe(25000);
    expect(matrix[0].ce?.instrument_type).toBe("CE");
    expect(matrix[0].pe?.instrument_type).toBe("PE");
  });
});

describe("getAvailableExpiries", () => {
  beforeEach(() => {
    resetStoreState();
  });
  afterEach(() => {
    resetStoreState();
  });

  it("returns empty array when no expiries", () => {
    expect(getAvailableExpiries()).toEqual([]);
  });

  it("returns expiry dates", () => {
    const state = getOptionsState();
    (state as any).expiries = [createMockExpiry("2025-02-27"), createMockExpiry("2025-03-06")];

    const result = getAvailableExpiries();
    expect(result).toEqual(["2025-02-27", "2025-03-06"]);
  });
});

describe("getAvailableUnderlyingSymbols", () => {
  beforeEach(() => {
    resetStoreState();
  });
  afterEach(() => {
    resetStoreState();
  });

  it("returns empty array when no underlyings", () => {
    expect(getAvailableUnderlyingSymbols()).toEqual([]);
  });

  it("returns underlying symbols", () => {
    const state = getOptionsState();
    (state as any).underlyings = [createMockUnderlying("NIFTY"), createMockUnderlying("BANKNIFTY")];

    expect(getAvailableUnderlyingSymbols()).toEqual(["NIFTY", "BANKNIFTY"]);
  });
});

describe("getUnderlyingInfo", () => {
  beforeEach(() => {
    resetStoreState();
  });
  afterEach(() => {
    resetStoreState();
  });

  it("returns undefined when not found", () => {
    expect(getUnderlyingInfo("UNKNOWN")).toBeUndefined();
  });

  it("returns underlying info for matching symbol", () => {
    const state = getOptionsState();
    const underlying = createMockUnderlying("NIFTY");
    (state as any).underlyings = [underlying];

    expect(getUnderlyingInfo("NIFTY")).toEqual(underlying);
  });
});

describe("subscribeToFields", () => {
  beforeEach(() => {
    resetStoreState();
    vi.mocked(getExpiries).mockResolvedValue([] as any);
    vi.mocked(getSpotPrice).mockResolvedValue({ spot: 0 } as any);
  });

  afterEach(() => {
    resetStoreState();
    vi.clearAllMocks();
  });

  it("keeps global subscribe firing on every write while field listeners stay narrow", () => {
    const global = vi.fn();
    const onFilters = vi.fn();
    const onExpiry = vi.fn();
    const unsubs = [
      subscribe(global),
      subscribeToFields(["filters"], onFilters),
      subscribeToFields(["selectedExpiry"], onExpiry),
    ];

    setExpiry("2026-02-27");
    expect(global).toHaveBeenCalledTimes(1);
    expect(onExpiry).toHaveBeenCalledTimes(1);
    expect(onFilters).not.toHaveBeenCalled();

    setFilters({ optionType: "CE" });
    expect(global).toHaveBeenCalledTimes(2);
    expect(onFilters).toHaveBeenCalledTimes(1);
    expect(onExpiry).toHaveBeenCalledTimes(1);

    unsubs.forEach((unsub) => unsub());
  });

  it("notifies each registered field for a compositional write", () => {
    const onChain = vi.fn();
    const onExpiry = vi.fn();
    const onLoading = vi.fn();
    const unsubs = [
      subscribeToFields(["optionChain"], onChain),
      subscribeToFields(["selectedExpiry"], onExpiry),
      subscribeToFields(["loading"], onLoading),
    ];

    // setUnderlying resets chain/expiry/spot/expiries and sets loading in one
    // notify; every registered field listener must see it exactly once.
    setUnderlying("NIFTY");
    expect(onChain).toHaveBeenCalledTimes(1);
    expect(onExpiry).toHaveBeenCalledTimes(1);
    expect(onLoading).toHaveBeenCalledTimes(1);

    unsubs.forEach((unsub) => unsub());
  });
});

function createMockPosition(overrides: Partial<Position> = {}): Position {
  return {
    instrument_key: "key-1",
    trading_symbol: "NIFTY25000CE",
    quantity: 75,
    average_price: 120,
    option_type: "CE",
    strike_price: 25000,
    expiry: "2025-02-27",
    ...overrides,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

describe("fetchPositions", () => {
  afterEach(() => {
    vi.clearAllMocks();
    const state = getOptionsState() as any;
    state.positions = [];
    state.error = null;
    state.positionsError = null;
    state.loading = false;
    state.positionsLoading = false;
  });

  it("keeps prior positions as stale data and sets positionsError when the refresh fails", async () => {
    const kept = createMockPosition();
    const state = getOptionsState() as any;
    state.positions = [kept];
    state.error = null;
    vi.mocked(getPositions).mockRejectedValueOnce(
      new Error("Market data token not configured — set UPSTOX_ANALYTICS_TOKEN and restart"),
    );

    await fetchPositions();

    expect(getOptionsState().positions).toEqual([kept]);
    expect(getOptionsState().positionsError).toContain("UPSTOX_ANALYTICS_TOKEN");
    expect(getOptionsState().error).toBeNull();
    expect(getOptionsState().positionsLoading).toBe(false);
  });

  it("keeps a positions auth failure out of the chain error (analytics reads still work)", async () => {
    const kept = createMockPosition();
    const state = getOptionsState() as any;
    state.positions = [kept];
    state.error = null;
    state.positionsError = null;
    vi.mocked(getPositions).mockRejectedValueOnce(new Error("Reconnect Upstox in Settings"));

    await fetchPositions();

    expect(getOptionsState().positions).toEqual([kept]);
    expect(getOptionsState().error).toBeNull();
    expect((getOptionsState() as any).positionsError).toBe("Reconnect Upstox in Settings");
    expect(getOptionsState().positionsLoading).toBe(false);
  });

  it("treats a typed upstox_auth_required 401 as quiet empty positions, with no console.error", async () => {
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const state = getOptionsState() as any;
    state.positions = [createMockPosition()];
    state.error = null;
    state.positionsError = "Reconnect Upstox in Settings";
    vi.mocked(getPositions).mockRejectedValueOnce(
      new ApiError("Reconnect Upstox in Settings", 401, null, "unauthorized", "upstox_auth_required"),
    );

    await fetchPositions();

    expect(getOptionsState().positions).toEqual([]);
    expect(getOptionsState().positionsError).toBeNull();
    expect(getOptionsState().error).toBeNull();
    expect(getOptionsState().positionsLoading).toBe(false);
    expect(consoleSpy).not.toHaveBeenCalled();
    consoleSpy.mockRestore();
  });

  it("replaces positions and clears positionsError on success", async () => {
    const fresh = createMockPosition({ trading_symbol: "NIFTY25100CE", strike_price: 25100 });
    const state = getOptionsState() as any;
    state.error = "CHAIN-SENTINEL";
    state.positionsError = "Reconnect Upstox in Settings";
    vi.mocked(getPositions).mockResolvedValueOnce({ status: "ok", positions: [fresh] });

    await fetchPositions();

    expect(getOptionsState().positions).toEqual([fresh]);
    expect(getOptionsState().positionsError).toBeNull();
    expect(getOptionsState().error).toBe("CHAIN-SENTINEL");
  });

  it("does not clear an in-flight chain spinner when a positions read settles", async () => {
    const state = getOptionsState() as any;
    state.loading = true;
    const pending = deferred<{ status: string; positions: Position[] }>();
    vi.mocked(getPositions).mockReturnValueOnce(pending.promise);

    const read = fetchPositions();
    expect(getOptionsState().positionsLoading).toBe(true);

    pending.resolve({ status: "ok", positions: [createMockPosition()] });
    await read;

    expect(getOptionsState().positionsLoading).toBe(false);
    expect(getOptionsState().loading).toBe(true);
  });

  it("keeps the newest positions when an older read settles last", async () => {
    const older = deferred<{ status: string; positions: Position[] }>();
    const newer = deferred<{ status: string; positions: Position[] }>();
    vi.mocked(getPositions)
      .mockReturnValueOnce(older.promise)
      .mockReturnValueOnce(newer.promise);

    const first = fetchPositions();
    const second = fetchPositions();

    newer.resolve({ status: "ok", positions: [createMockPosition({ trading_symbol: "NEW" })] });
    await second;
    older.resolve({ status: "ok", positions: [createMockPosition({ trading_symbol: "OLD" })] });
    await first;

    expect(getOptionsState().positions.map((p) => p.trading_symbol)).toEqual(["NEW"]);
    expect(getOptionsState().positionsLoading).toBe(false);
  });
});

describe("initOptionsState failure", () => {
  beforeEach(() => {
    __resetOptionsStore();
    vi.mocked(getExpiries).mockResolvedValue([createMockExpiry("2025-02-27")]);
    vi.mocked(getSpotPrice).mockResolvedValue({ spot: 24850 } as any);
  });

  afterEach(() => {
    vi.clearAllMocks();
    __resetOptionsStore();
  });

  it("surfaces the failure message in state.error instead of console-only", async () => {
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(getUnderlyings).mockRejectedValueOnce(
      new Error("Market data token not configured — set UPSTOX_ANALYTICS_TOKEN and restart"),
    );

    await initOptionsState();
    consoleSpy.mockRestore();

    expect(getOptionsState().error).toContain("UPSTOX_ANALYTICS_TOKEN");
    expect(getOptionsState().loading).toBe(false);
  });

  it("__resetOptionsStore re-arms the init-once singleton for a later successful init", async () => {
    const consoleSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(getUnderlyings).mockRejectedValueOnce(new Error("broker offline"));
    await initOptionsState();
    expect(getOptionsState().error).toBe("broker offline");

    __resetOptionsStore();
    vi.mocked(getUnderlyings).mockResolvedValueOnce([createMockUnderlying("NIFTY")]);
    await initOptionsState();
    consoleSpy.mockRestore();

    expect(getOptionsState().underlyings.map((u) => u.symbol)).toEqual(["NIFTY"]);
    expect(getOptionsState().selectedUnderlying).toBe("NIFTY");
    expect(getOptionsState().error).toBeNull();
  });
});

describe("initOptionsState with no underlyings", () => {
  beforeEach(() => {
    __resetOptionsStore();
  });

  afterEach(() => {
    vi.clearAllMocks();
    __resetOptionsStore();
  });

  it("is a clean no-op leaving error null when the underlying list is empty", async () => {
    vi.mocked(getUnderlyings).mockResolvedValueOnce([]);

    await initOptionsState();

    expect(getOptionsState().underlyings).toEqual([]);
    expect(getOptionsState().selectedUnderlying).toBe("");
    expect(getOptionsState().error).toBeNull();
    expect(getExpiries).not.toHaveBeenCalled();
    expect(getSpotPrice).not.toHaveBeenCalled();
  });
});

describe("fetchChain levels retention", () => {
  const levels = {
    spot: 24050,
    call_walls: [{ strike: 24600, side: "CE", strength: 9, oi: 123 }],
    put_walls: [{ strike: 24400, side: "PE", strength: 8, oi: 456 }],
    call_wall: { strike: 24600 },
    put_wall: { strike: 24400 },
    max_pain: { strike: 24500 },
  };
  const summary = { pcr: 1.1, max_pain: 24500, expected_move: null, total_ce_oi: 100, total_pe_oi: 110, dte: 7 };

  function selectChain() {
    const state = getOptionsState() as any;
    state.selectedUnderlying = "NIFTY";
    state.selectedExpiry = "2025-02-27";
  }

  function chainResponse(extra: Record<string, unknown> = {}) {
    const ce = createMockContract({ instrument_type: "CE" });
    const pe = createMockContract({ instrument_type: "PE", trading_symbol: "NIFTY24000PE" });
    return {
      status: "ok",
      underlying: "NIFTY",
      expiry: "2025-02-27",
      spot: 24050,
      timestamp: "2025-02-27T10:00:00Z",
      chain: [{ strike: 24000, ce, pe }],
      summary,
      ...extra,
    } as any;
  }

  afterEach(() => {
    vi.clearAllMocks();
    __resetOptionsStore();
  });

  it("retains response levels alongside summary on a successful fetch", async () => {
    selectChain();
    vi.mocked(getOptionChain).mockResolvedValueOnce(chainResponse({ levels }));

    await fetchChain();

    expect(getOptionsState().summary).toEqual(summary);
    expect(getOptionsState().levels).toEqual(levels);
    expect(getOptionsState().error).toBeNull();
  });

  it("clears stale levels to null when a later payload carries no levels", async () => {
    selectChain();
    (getOptionsState() as any).levels = levels;
    vi.mocked(getOptionChain).mockResolvedValueOnce(chainResponse());

    await fetchChain();

    expect(getOptionsState().levels).toBeNull();
  });

  it("clears levels on underlying change", () => {
    (getOptionsState() as any).levels = levels;
    vi.mocked(getExpiries).mockResolvedValue([] as any);
    vi.mocked(getSpotPrice).mockResolvedValue({ spot: 0 } as any);

    setUnderlying("BANKNIFTY");

    expect(getOptionsState().levels).toBeNull();
    expect(getOptionsState().selectedUnderlying).toBe("BANKNIFTY");
  });

  it("retains last levels behind the error when a fetch fails (summary lifecycle)", async () => {
    selectChain();
    (getOptionsState() as any).levels = levels;
    vi.mocked(getOptionChain).mockRejectedValueOnce(new Error("broker offline"));

    await fetchChain();

    expect(getOptionsState().levels).toEqual(levels);
    expect(getOptionsState().error).toBe("broker offline");
    expect(getOptionsState().loading).toBe(false);
  });
});

describe("fetchChain underlying-switch race", () => {
  beforeEach(() => {
    __resetOptionsStore();
  });

  afterEach(() => {
    vi.clearAllMocks();
    __resetOptionsStore();
  });

  it("does not paint a chain response that resolves after the underlying changed", async () => {
    const state = getOptionsState() as any;
    state.selectedUnderlying = "NIFTY";
    state.selectedExpiry = "2025-02-27";
    state.spotPrice = 24000;

    // The switch's own expiry/spot loads stay pending: only the stale chain
    // continuation is under test.
    vi.mocked(getExpiries).mockReturnValue(new Promise<Expiry[]>(() => {}));
    vi.mocked(getSpotPrice).mockReturnValue(new Promise<never>(() => {}));

    let resolveChain!: (value: unknown) => void;
    vi.mocked(getOptionChain).mockReturnValueOnce(
      new Promise((resolve) => {
        resolveChain = resolve;
      }) as any,
    );

    const pending = fetchChain();
    setUnderlying("BANKNIFTY");

    resolveChain({
      status: "ok",
      underlying: "NIFTY",
      expiry: "2025-02-27",
      spot: 24000,
      timestamp: "2025-02-27T10:00:00Z",
      chain: [
        {
          strike: 24000,
          ce: createMockContract({ instrument_type: "CE" }),
          pe: createMockContract({ instrument_type: "PE", trading_symbol: "NIFTY24000PE" }),
        },
      ],
      summary: { pcr: 1.1 },
      levels: { spot: 24000 },
    });
    await pending;

    expect(getOptionsState().optionChain).toEqual([]);
    expect(getOptionsState().spotPrice).toBeNull();
    expect(getOptionsState().summary).toBeUndefined();
    expect(getOptionsState().levels).toBeNull();
  });
});

describe("equal-content writes stay quiet", () => {
  beforeEach(() => {
    __resetOptionsStore();
    vi.clearAllMocks();
  });

  afterEach(() => {
    __resetOptionsStore();
    vi.clearAllMocks();
  });

  it("does not notify filters or expiry subscribers when the value is unchanged", () => {
    const onFilters = vi.fn();
    const onExpiry = vi.fn();
    const offFilters = subscribeToFields(["filters"], onFilters);
    const offExpiry = subscribeToFields(["selectedExpiry"], onExpiry);
    try {
      setExpiry("2026-02-27");
      setExpiry("2026-02-27");
      expect(onExpiry).toHaveBeenCalledTimes(1);

      setFilters({ optionType: "CE" });
      // Re-applying the same values still builds a fresh filters object.
      setFilters({});
      expect(onFilters).toHaveBeenCalledTimes(1);

      resetFilters();
      resetFilters();
      expect(onFilters).toHaveBeenCalledTimes(2);
    } finally {
      offFilters();
      offExpiry();
    }
  });

  it("does not re-notify the error field for the same failure twice", async () => {
    const onError = vi.fn();
    const off = subscribeToFields(["error"], onError);
    try {
      await fetchChain();
      await fetchChain();
      expect(onError).toHaveBeenCalledTimes(1);
    } finally {
      off();
    }
  });
});
