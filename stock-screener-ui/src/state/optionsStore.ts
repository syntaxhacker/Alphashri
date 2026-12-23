import type {
  OptionContract,
  Expiry,
  Underlying,
  Position,
  OptionChainSummary,
  OptionChainLevels,
} from "../api/upstoxOptions";
import {
  getOptionChain,
  getUnderlyings,
  getExpiries,
  getSpotPrice,
  getPositions,
} from "../api/upstoxOptions";
import { getMoneyness } from "../utils/options";
import { deepEqual } from "../utils/equality";
import { createFieldSubscriber } from "./createSubscriber";

export interface OptionsFilters {
  strikeRange: [number, number];
  optionType: "CE" | "PE" | "BOTH";
  moneyness: "ITM" | "OTM" | "ALL";
  sortBy: string;
  sortOrder: "asc" | "desc";
}

interface OptionPosition extends Position {}

interface OptionsStore {
  selectedUnderlying: string;
  selectedExpiry: string;
  optionChain: OptionContract[];
  positions: OptionPosition[];
  loading: boolean;
  /** Positions-only spinner: a slow chain read must not clear it (or vice versa). */
  positionsLoading: boolean;
  error: string | null;
  /** Positions-only failure slot; the chain tab never renders this. */
  positionsError: string | null;
  filters: OptionsFilters;
  spotPrice: number | null;
  underlyings: Underlying[];
  expiries: Expiry[];
  lastUpdated?: string;
  summary?: OptionChainSummary;
  levels?: OptionChainLevels | null;
}

/** Fields a consumer may subscribe to individually (see {@link subscribeToFields}). */
export type OptionsField = keyof OptionsStore;

const defaultFilters: OptionsFilters = {
  strikeRange: [0, 1000000],
  optionType: "BOTH",
  moneyness: "ALL",
  sortBy: "strike_price",
  sortOrder: "asc",
};

const initialState: OptionsStore = {
  selectedUnderlying: "",
  selectedExpiry: "",
  optionChain: [],
  positions: [],
  loading: false,
  positionsLoading: false,
  error: null,
  positionsError: null,
  filters: defaultFilters,
  spotPrice: null,
  underlyings: [],
  expiries: [],
};

let state: OptionsStore = { ...initialState };
let initialized = false;
let chainRequestId = 0;
let expiryRequestId = 0;
let spotRequestId = 0;
let positionsRequestId = 0;

const { subscribe, subscribeToFields, notify, batch } = createFieldSubscriber<OptionsField>();

export { subscribe, subscribeToFields };

/** Every field the store can notify; `readState` subscribers watch all of them. */
export const OPTIONS_STORE_FIELDS: readonly OptionsField[] = [
  "selectedUnderlying",
  "selectedExpiry",
  "optionChain",
  "positions",
  "loading",
  "positionsLoading",
  "error",
  "positionsError",
  "filters",
  "spotPrice",
  "underlyings",
  "expiries",
  "lastUpdated",
  "summary",
  "levels",
];

export function getOptionsState(): OptionsStore {
  return state;
}

function setLoading(loading: boolean): void {
  if (state.loading === loading) return;
  state = { ...state, loading };
  notify(["loading"]);
}

function setPositionsLoading(loading: boolean): void {
  if (state.positionsLoading === loading) return;
  state = { ...state, positionsLoading: loading };
  notify(["positionsLoading"]);
}

function setError(error: string | null): void {
  if (state.error === error) return;
  state = { ...state, error };
  notify(["error"]);
}

export function setUnderlying(underlying: string): void {
  // Invalidate any in-flight chain read: its post-await guard only knows this
  // counter, so without the bump it would pass the guard and paint the old
  // underlying's contracts and spot over the state just cleared below.
  chainRequestId += 1;
  state = {
    ...state,
    selectedUnderlying: underlying,
    selectedExpiry: "",
    optionChain: [],
    spotPrice: null,
    expiries: [],
    // Chain-derived like optionChain, so stale walls must not survive an
    // underlying change (summary is retained, matching its wider reuse).
    levels: null,
    error: null,
    loading: true,
  };
  notify([
    "selectedUnderlying",
    "selectedExpiry",
    "optionChain",
    "spotPrice",
    "expiries",
    "levels",
    "error",
    "loading",
  ]);
  fetchExpiriesForUnderlying(underlying);
  fetchSpotPriceForUnderlying(underlying);
}

export function setExpiry(expiry: string): void {
  if (state.selectedExpiry === expiry) return;
  state = { ...state, selectedExpiry: expiry };
  notify(["selectedExpiry"]);
}

export function setFilters(newFilters: Partial<OptionsFilters>): void {
  const filters = { ...state.filters, ...newFilters };
  if (deepEqual(state.filters, filters)) return;
  state = { ...state, filters };
  notify(["filters"]);
}

export function resetFilters(): void {
  if (deepEqual(state.filters, defaultFilters)) return;
  state = {
    ...state,
    filters: defaultFilters,
  };
  notify(["filters"]);
}

export async function fetchChain(): Promise<void> {
  if (!state.selectedUnderlying || !state.selectedExpiry) {
    setError("Please select underlying and expiry");
    return;
  }

  const requestId = ++chainRequestId;
  const underlying = state.selectedUnderlying;
  const expiry = state.selectedExpiry;

  // Two writes before the await: coalesce them into one fan-out.
  batch(() => {
    setLoading(true);
    setError(null);
  });

  try {
    const result = await getOptionChain(underlying, expiry);
    if (requestId !== chainRequestId) return;
    const contracts: OptionContract[] = [];
    if (result.chain) {
      for (const row of result.chain) {
        if (row.ce) contracts.push(row.ce);
        if (row.pe) contracts.push(row.pe);
      }
    }
    state = {
      ...state,
      optionChain: contracts,
      spotPrice: result.spot && result.spot > 0 ? result.spot : state.spotPrice,
      lastUpdated: result.timestamp,
      summary: result.summary,
      levels: result.levels ?? null,
      loading: false,
    };
    notify(["optionChain", "spotPrice", "lastUpdated", "summary", "levels", "loading"]);
  } catch (error) {
    if (requestId !== chainRequestId) return;
    state = {
      ...state,
      error: error instanceof Error ? error.message : "Failed to fetch option chain",
      loading: false,
    };
    notify(["error", "loading"]);
  }
}

export async function fetchPositions(): Promise<void> {
  // Same ordering guard as fetchChain: the last request wins, and an older
  // response never clears the newer read's spinner or paints its list.
  const requestId = ++positionsRequestId;
  setPositionsLoading(true);

  try {
    const result = await getPositions();
    if (requestId !== positionsRequestId) return;
    state = {
      ...state,
      positions: result.positions || [],
      positionsError: null,
      positionsLoading: false,
    };
    notify(["positions", "positionsError", "positionsLoading"]);
  } catch (error) {
    if (requestId !== positionsRequestId) return;
    // Broker-not-connected (`upstox_auth_required` / 401) is a normal state
    // for this analytics-only app, not a failure: quiet empty positions, no
    // error slot, no console noise. Duck-typed so a mocked typed ApiError
    // from any layer lands here, while a plain Error keeps its stale-data
    // handling below.
    const code = (error as { code?: unknown } | null)?.code;
    if (code === "upstox_auth_required") {
      state = { ...state, positions: [], positionsError: null, positionsLoading: false };
      notify(["positions", "positionsError", "positionsLoading"]);
      return;
    }
    // Keep the last good positions on screen (stale) behind the error flag;
    // clearing them would blank a working panel on a transient failure.
    // Lands in positionsError, not the shared chain `error`: the portfolio
    // read needs an OAuth token the analytics-only app does not have, so it
    // 401s on every mount while chain reads succeed.
    state = {
      ...state,
      positionsError: error instanceof Error ? error.message : "Failed to fetch positions",
      positionsLoading: false,
    };
    notify(["positionsError", "positionsLoading"]);
  }
}

async function fetchExpiriesForUnderlying(underlying: string): Promise<void> {
  const requestId = ++expiryRequestId;
  try {
    const expiries = await getExpiries(underlying);
    if (requestId !== expiryRequestId || state.selectedUnderlying !== underlying) return;
    if (expiries.length === 0) {
      state = {
        ...state,
        expiries: [],
        loading: false,
        error: `${underlying} has no live F&O expiries — reconnect the broker or pick another symbol.`,
      };
      notify(["expiries", "loading", "error"]);
      return;
    }
    state = { ...state, expiries, error: null };
    const changedFields: OptionsField[] = ["expiries", "error"];
    if (!state.selectedExpiry) {
      state = { ...state, selectedExpiry: expiries[0].date };
      changedFields.push("selectedExpiry");
    }
    notify(changedFields);
  } catch (error) {
    if (requestId !== expiryRequestId || state.selectedUnderlying !== underlying) return;
    state = {
      ...state,
      expiries: [],
      loading: false,
      error: error instanceof Error ? error.message : `Failed to fetch expiries for ${underlying}`,
    };
    notify(["expiries", "loading", "error"]);
  }
}

async function fetchSpotPriceForUnderlying(underlying: string): Promise<void> {
  const requestId = ++spotRequestId;
  try {
    const result = await getSpotPrice(underlying);
    if (requestId !== spotRequestId || state.selectedUnderlying !== underlying) return;
    state = { ...state, spotPrice: result.spot > 0 ? result.spot : null };
    notify(["spotPrice"]);
  } catch (error) {
    if (requestId !== spotRequestId || state.selectedUnderlying !== underlying) return;
    state = {
      ...state,
      error: state.error ?? (error instanceof Error ? error.message : "Failed to fetch spot price"),
    };
    notify(["error"]);
  }
}

export function getAvailableExpiries(): string[] {
  return state.expiries.map((e) => e.date);
}

export function getFilteredChain(): OptionContract[] {
  let { optionChain, filters } = state;

  optionChain = optionChain.filter(
    (c) => c.strike_price >= filters.strikeRange[0] && c.strike_price <= filters.strikeRange[1],
  );

  if (filters.optionType !== "BOTH") {
    optionChain = optionChain.filter((c) => c.instrument_type === filters.optionType);
  }

  if (filters.moneyness !== "ALL" && state.spotPrice) {
    optionChain = optionChain.filter(
      (c) =>
        getMoneyness(c.strike_price, state.spotPrice!, c.instrument_type as "CE" | "PE") ===
        filters.moneyness,
    );
  }

  optionChain.sort((a, b) => {
    const multiplier = filters.sortOrder === "asc" ? 1 : -1;
    return ((a as any)[filters.sortBy] - (b as any)[filters.sortBy]) * multiplier;
  });

  return optionChain;
}

export function getStrikeMatrix(chain?: OptionContract[]): Array<{
  strike: number;
  ce: OptionContract | null;
  pe: OptionContract | null;
}> {
  const source = chain ?? state.optionChain;
  const strikes = new Map<number, { ce: OptionContract | null; pe: OptionContract | null }>();

  for (const contract of source) {
    const existing = strikes.get(contract.strike_price) || { ce: null, pe: null };
    if (contract.instrument_type === "CE") {
      existing.ce = contract;
    } else {
      existing.pe = contract;
    }
    strikes.set(contract.strike_price, existing);
  }

  return Array.from(strikes.entries())
    .map(([strike, data]) => ({ strike, ...data }))
    .sort((a, b) => a.strike - b.strike);
}

export async function initOptionsState(): Promise<void> {
  if (initialized) return;
  initialized = true;

  try {
    const underlyings = await getUnderlyings();
    state = { ...state, underlyings };
    if (underlyings.length > 0) {
      const first = underlyings[0].symbol;
      state = { ...state, selectedUnderlying: first };
      notify(["underlyings", "selectedUnderlying"]);
      await Promise.all([
        fetchExpiriesForUnderlying(first),
        fetchSpotPriceForUnderlying(first),
      ]);
    }
  } catch (error) {
    console.error("Failed to initialize options state:", error);
    // The legacy page renders `state.error` (chain-error-alert), so a failed
    // init must land there — console-only left an empty selector with a
    // generic no-data warning and no reason.
    setError(error instanceof Error ? error.message : "Failed to initialize options state");
  }
}

/**
 * Test-only teardown (`__resetX` convention): the init-once singleton above
 * otherwise makes a second init scenario in the same module impossible.
 * Not part of the UI contract.
 */
export function __resetOptionsStore(): void {
  chainRequestId += 1;
  expiryRequestId += 1;
  spotRequestId += 1;
  positionsRequestId += 1;
  initialized = false;
  state = { ...initialState };
  // Field-scoped so narrow consumers reset too; the global channel still
  // wakes because a field notify is a wildcard for it.
  notify([...OPTIONS_STORE_FIELDS]);
}

export function getAvailableUnderlyingSymbols(): string[] {
  return state.underlyings.map((u) => u.symbol);
}

export function getUnderlyingInfo(symbol: string): Underlying | undefined {
  return state.underlyings.find((u) => u.symbol === symbol);
}
