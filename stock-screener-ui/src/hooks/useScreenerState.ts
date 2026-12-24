import { createMemo, onMount } from "solid-js";
import { useSearchParams } from "@solidjs/router";
import { useSymbolDock } from "../components/common/symbolDockContext";
import * as state from "../state";
import { subscribeToFields } from "../state";
import { fetchData, setupAutoRefresh, loadScreeners } from "../api";
import { useStoreFields } from "./useStoreSubscription";
import { approachingStocksOf, normalizeScreenerId, touchedStocksOf } from "@/api/screenerQuery";
import { DEFAULT_SCREENER_MODE, DEFAULT_SCREENER_PROVIDER } from "@/config/constants";
import type { ScreenerData } from "../types";

interface ScreenerDefaults {
  provider: string;
  mode: string;
}

export function getScreenerDefaults(data?: ScreenerData | null): ScreenerDefaults {
  return {
    provider: data?.provider || DEFAULT_SCREENER_PROVIDER,
    mode: data?.mode || DEFAULT_SCREENER_MODE,
  };
}

/**
 * The one count/predicate/status derivation for the screener page. The hook
 * getters below and the props-driven Page/Content delegates all funnel here:
 * sections exist iff their stock array is non-empty, so "sections > 0" and
 * "approaching + touched > 0" are the same boolean.
 */
export function screenerTotalStocks(
  approaching: readonly unknown[],
  touched: readonly unknown[],
): number {
  return approaching.length + touched.length;
}

export function hasScreenerResults(
  approaching: readonly unknown[],
  touched: readonly unknown[],
): boolean {
  return screenerTotalStocks(approaching, touched) > 0;
}

export function screenerStatusLabel(totalStocks: number, isLoading: boolean): string {
  return isLoading && totalStocks === 0
    ? "Loading..."
    : `${totalStocks} stocks${isLoading ? " • Updating..." : ""}`;
}

function fetchScreener(provider: string | undefined, mode: string | undefined, screener: string) {
  const defaults = getScreenerDefaults(state.data);
  return fetchData(provider || defaults.provider, mode || defaults.mode, screener);
}

/**
 * Screener page state.
 *
 * Every field is exposed as a **getter** so the caller reads it live. A Solid
 * component body runs once, so a destructured snapshot would never update —
 * the consumer must hold the object and read `s.isLoading`, not `const
 * { isLoading } = s`.
 */
export function useScreenerState(initialScreener?: string) {
  const [, setSearchParams] = useSearchParams();
  const dock = useSymbolDock();

  // `state.*` are plain module `let`s reassigned by their setters, so a read
  // captures nothing reactive on its own. Each memo/getter below reads the
  // version of only the fields it depends on, so a loading/error/sort write
  // does not recompute the stock lists (and vice versa).
  const dataVersion = useStoreFields(subscribeToFields, ["data"]);
  const isLoadingVersion = useStoreFields(subscribeToFields, ["isLoading"]);
  const errorVersion = useStoreFields(subscribeToFields, ["error"]);
  const apiErrorVersion = useStoreFields(subscribeToFields, ["apiError"]);
  const autoRefreshVersion = useStoreFields(subscribeToFields, ["autoRefreshSeconds"]);
  const screenerOptionsVersion = useStoreFields(subscribeToFields, ["screenerOptions"]);
  const activeScreenerVersion = useStoreFields(subscribeToFields, ["activeScreener"]);

  /** Fetch the active screener and re-arm its refresh clock. */
  const loadActiveScreener = () => {
    fetchScreener(undefined, undefined, state.activeScreener);
    setupAutoRefresh();
  };

  // Load data on mount — only once. `onMount` (not `createEffect`) so the
  // initial fetch is tied to the container actually mounting: a deep-link
  // hard load mounts the container directly, exactly like landing on the
  // default tab and switching in-app (which reused data fetched while the
  // container sat mounted on the Market tab).
  onMount(() => {
    const useUrlScreener =
      initialScreener && (!state.screenerOptions.length || initialScreener !== state.activeScreener);
    if (useUrlScreener) {
      state.setActiveScreener(initialScreener);
    }

    if (state.screenerOptions.length === 0) {
      loadScreeners(!useUrlScreener)
        .then(() => {
          if (useUrlScreener) {
            state.setActiveScreener(initialScreener);
          }
          loadActiveScreener();
        })
        .catch((err) => {
          console.error("Failed to load screeners:", err);
          // Never wedge on an empty skeleton: fetch with whatever screener
          // is current so the page settles to data or its error panel
          // (whose Refresh can retry), instead of an unrecoverable loading.
          loadActiveScreener();
        });
    } else {
      loadActiveScreener();
    }
  });

  const approachingStocks = createMemo(() => {
    dataVersion();
    return approachingStocksOf(state.data);
  });
  const touchedStocks = createMemo(() => {
    dataVersion();
    return touchedStocksOf(state.data);
  });

  // Actions are plain functions: a Solid function defined in the component body
  // is already referentially stable, so useCallback has nothing to memoise.
  const onRefresh = () => {
    fetchScreener(undefined, undefined, state.activeScreener);
  };

  const onAutoRefreshChange = (seconds: number) => {
    state.setAutoRefreshSeconds(seconds);
    setupAutoRefresh();
  };

  const onProviderChange = (newProvider: string) => {
    fetchScreener(newProvider, undefined, state.activeScreener);
  };

  const onModeChange = (newMode: string) => {
    fetchScreener(undefined, newMode, state.activeScreener);
  };

  const onScreenerChange = (screenerId: string) => {
    const cleanId = normalizeScreenerId(screenerId);
    state.setActiveScreener(cleanId);
    fetchScreener(undefined, undefined, cleanId);
    setupAutoRefresh();
    // Merge one key. A URLSearchParams built from the router's query proxy was
    // silently discarded by setSearchParams, so the URL never showed the
    // selected screener.
    setSearchParams({ screener: cleanId } as never, { replace: true });
  };

  const onConfigScreenerSelect = (screenerId: string) => {
    state.setActiveScreener(screenerId);
  };

  // In-app symbols open the app-wide dock. US routing stays in the provider,
  // which adds `?market=usa` when the caller tags the symbol with a US market.
  const onSymbolClick = (symbol: string) => {
    dock.open(symbol);
  };

  const onSymbolHover = (_symbol: string | null) => {};

  return {
    get approachingStocks() {
      return approachingStocks();
    },
    get touchedStocks() {
      return touchedStocks();
    },
    get screenerOptions() {
      screenerOptionsVersion();
      return state.screenerOptions;
    },
    get activeScreener() {
      activeScreenerVersion();
      return state.activeScreener;
    },
    get isLoading() {
      isLoadingVersion();
      return state.isLoading;
    },
    get error() {
      errorVersion();
      return state.error;
    },
    get apiError() {
      apiErrorVersion();
      return state.apiError;
    },
    get totalStocks() {
      return screenerTotalStocks(approachingStocks(), touchedStocks());
    },
    get hasResults() {
      return hasScreenerResults(approachingStocks(), touchedStocks());
    },
    get statusLabel() {
      isLoadingVersion();
      return screenerStatusLabel(
        screenerTotalStocks(approachingStocks(), touchedStocks()),
        state.isLoading,
      );
    },
    get warning() {
      dataVersion();
      return state.data?.warning || null;
    },
    get autoRefreshSeconds() {
      autoRefreshVersion();
      return state.autoRefreshSeconds;
    },
    get provider() {
      dataVersion();
      return getScreenerDefaults(state.data).provider;
    },
    get mode() {
      dataVersion();
      return getScreenerDefaults(state.data).mode;
    },
    onRefresh,
    onAutoRefreshChange,
    onProviderChange,
    onModeChange,
    onScreenerChange,
    onConfigScreenerSelect,
    onSymbolClick,
    onSymbolHover,
  };
}