import { createEffect, createMemo, onMount } from "solid-js";
import * as optionsState from "../state/optionsStore";
import {
  subscribe,
  subscribeToFields,
  getAvailableExpiries,
  getFilteredChain,
  getStrikeMatrix,
  getAvailableUnderlyingSymbols,
} from "../state/optionsStore";
import { getMoneyness } from "../utils/options";
import { useStoreSubscription } from "./useStoreSubscription";
import type { OptionContract } from "../api/upstoxOptions";
import type { OptionsFilters } from "../state/optionsStore";
export type { OptionsFilters };

export function applyChainFilters(
  chain: OptionContract[],
  filters: OptionsFilters,
  spotPrice: number | null,
): OptionContract[] {
  let filtered = chain.filter(
    (c) => c.strike_price >= filters.strikeRange[0] && c.strike_price <= filters.strikeRange[1],
  );

  if (filters.optionType !== "BOTH") {
    filtered = filtered.filter((c) => c.instrument_type === filters.optionType);
  }

  if (filters.moneyness !== "ALL" && spotPrice) {
    filtered = filtered.filter(
      (c) =>
        getMoneyness(c.strike_price, spotPrice, c.instrument_type as "CE" | "PE") ===
        filters.moneyness,
    );
  }

  return sortChain(filtered, filters);
}

function sortChain(chain: OptionContract[], filters: OptionsFilters): OptionContract[] {
  const sorted = [...chain];
  sorted.sort((a, b) => {
    const multiplier = filters.sortOrder === "asc" ? 1 : -1;
    const aVal = (a as any)[filters.sortBy];
    const bVal = (b as any)[filters.sortBy];
    return (aVal - bVal) * multiplier;
  });
  return sorted;
}

export function buildStrikeMatrix(
  chain: OptionContract[],
): Array<{ strike: number; ce: OptionContract | null; pe: OptionContract | null }> {
  return getStrikeMatrix(chain);
}

export function useOptionsState() {
  // The global version still drives the cheap field getters below, preserving
  // the store's "notify every subscriber on every write" contract. The
  // expensive derivations subscribe to their own inputs instead: a loading or
  // positions notification must not re-filter and re-sort the option chain.
  const version = useStoreSubscription(subscribe);
  const chainVersion = useStoreSubscription((cb) =>
    subscribeToFields(["optionChain", "filters", "spotPrice"], cb),
  );
  const expiryVersion = useStoreSubscription((cb) => subscribeToFields(["expiries"], cb));
  const underlyingVersion = useStoreSubscription((cb) => subscribeToFields(["underlyings"], cb));
  const selectionVersion = useStoreSubscription((cb) =>
    subscribeToFields(["selectedUnderlying", "selectedExpiry"], cb),
  );

  // The store is a module singleton. Reading the subscription counter first is
  // what makes every getter below re-run when it notifies.
  const readState = () => {
    version();
    return optionsState.getOptionsState();
  };

  // Positions are fetched on first opening of the positions tab (see
  // OptionsContainer), not here: the read 401s whenever the broker is not
  // connected — a normal analytics-only state — so mounting it eagerly put
  // that 401 in the console on every landing even with the panel hidden.
  onMount(() => {
    void optionsState.initOptionsState();
  });

  // Track only the (underlying, expiry) pair. An effect that read the whole
  // store would re-enter itself: fetchChain notifies, which would re-run it.
  const selectionKey = createMemo(() => {
    selectionVersion();
    const s = optionsState.getOptionsState();
    return `${s.selectedUnderlying}|${s.selectedExpiry}`;
  });

  createEffect(() => {
    const [underlying, expiry] = selectionKey().split("|");
    if (underlying && expiry) void optionsState.fetchChain();
  });

  const filteredChain = createMemo(() => {
    chainVersion();
    return getFilteredChain();
  });
  // Depends only on the filtered chain: it cannot be invalidated by loading,
  // positions, expiry or spot-price writes that leave the chain untouched.
  const strikeMatrix = createMemo(() => getStrikeMatrix(filteredChain()));
  const availableExpiries = createMemo(() => {
    expiryVersion();
    return getAvailableExpiries();
  });
  const availableUnderlyings = createMemo(() => {
    underlyingVersion();
    return getAvailableUnderlyingSymbols();
  });

  const onSetUnderlying = (underlying: string) => {
    optionsState.setUnderlying(underlying);
  };

  const onSetExpiry = (expiry: string) => {
    // The [selectedUnderlying, selectedExpiry] effect owns the chain fetch;
    // calling it here too produced two identical requests per expiry click.
    optionsState.setExpiry(expiry);
  };

  const onSetFilters = (newFilters: Partial<OptionsFilters>) => {
    optionsState.setFilters(newFilters);
  };

  const onChainRowClick = () => {};

  // Getters, not values: a Solid component body runs once, so a snapshot would
  // never show data that arrives after mount.
  return {
    get selectedUnderlying() {
      return readState().selectedUnderlying;
    },
    get selectedExpiry() {
      return readState().selectedExpiry;
    },
    get optionChain() {
      return readState().optionChain;
    },
    get positions() {
      return readState().positions;
    },
    get loading() {
      return readState().loading;
    },
    get error() {
      return readState().error;
    },
    get positionsError() {
      return readState().positionsError;
    },
    get filters() {
      return readState().filters;
    },
    get spotPrice() {
      return readState().spotPrice;
    },
    get timestamp() {
      return readState().lastUpdated;
    },
    get summary() {
      return readState().summary;
    },
    get levels() {
      return readState().levels;
    },
    get availableUnderlyings() {
      return availableUnderlyings();
    },
    get availableExpiries() {
      return availableExpiries();
    },
    get filteredChain() {
      return filteredChain();
    },
    get strikeMatrix() {
      return strikeMatrix();
    },
    setUnderlying: onSetUnderlying,
    setExpiry: onSetExpiry,
    setFilters: onSetFilters,
    fetchChain: () => optionsState.fetchChain(),
    fetchPositions: () => optionsState.fetchPositions(),
    refreshChain: () => optionsState.fetchChain(),
    onRowClick: onChainRowClick,
  };
}
