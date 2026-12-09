import { createEffect, onCleanup } from "solid-js";
import { compressToEncodedURIComponent, decompressFromEncodedURIComponent } from "lz-string";
import { useStoreSnapshot } from "../paper-trading/storeSnapshot";
import {
  getBacktestState,
  subscribe,
  setSelectedStrategy,
  setSelectedVariation,
  setSelectedSymbols,
  setDays,
  setIncludeCosts,
  setParamsKeepVariation,
} from "../../state/backtest";
import { getStrategyDefaults } from "../../config/backtestDefaults";

const DEFAULT_STRATEGY = "orb";
const DEFAULT_DAYS = 180;
const URL_PARAM_KEY = "p";

const KEY_MAP: Record<string, string> = {
  strategy: "s",
  variation: "v",
  symbols: "y",
  days: "d",
  includeCosts: "c",
  params: "r",
};

const KEY_MAP_REVERSE: Record<string, string> = Object.fromEntries(
  Object.entries(KEY_MAP).map(([k, v]) => [v, k]),
);

const PARAM_KEY_MAP: Record<string, string> = {
  entry_threshold_pct: "et",
  // sl_pct/tp_pct and stop_loss_pct/take_profit_pct are distinct backend
  // param keys and must not share a short code: the reverse map is derived
  // from this table, so a shared code silently renamed one key on decode.
  sl_pct: "sl",
  tp_pct: "tp",
  stop_loss_pct: "slp",
  take_profit_pct: "tpp",
  trailing_stop_pct: "ts",
  trailing_activation_pct: "ta",
  max_holding_days: "mh",
  cooldown_days: "cd",
  trade_size: "sz",
  cooldown_bars: "cb",
  enable_shorts: "es",
  enable_filters: "ef",
  enable_trailing_stop: "et2",
  or_minutes: "om",
  breakout_buffer_pct: "bb",
  pivot_type: "pt",
  max_positions: "mp",
  ema_fast_period: "ef2",
  ema_slow_period: "es2",
  timeframe: "tf",
};

const PARAM_KEY_MAP_REVERSE: Record<string, string> = Object.fromEntries(
  Object.entries(PARAM_KEY_MAP).map(([k, v]) => [v, k]),
);

export type BacktestConfigPayload = {
  strategy?: string;
  variation?: string;
  symbols?: string[];
  days?: number;
  includeCosts?: boolean;
  params?: Record<string, number | string | boolean>;
};

export type BacktestConfigInput = {
  selectedStrategy: string;
  selectedVariation: string | null;
  selectedSymbols: string[];
  days: number;
  includeCosts: boolean;
  params: Record<string, number | string | boolean>;
};

function shortenKeys(obj: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(obj)) {
    const short = KEY_MAP[k];
    if (short) {
      out[short] = k === "params" && typeof v === "object" ? shortenParamKeys(v) : v;
    }
  }
  return out;
}

function shortenParamKeys(params: Record<string, any>): Record<string, any> {
  const out: Record<string, any> = {};
  for (const [k, v] of Object.entries(params)) {
    out[PARAM_KEY_MAP[k] || k] = v;
  }
  return out;
}

function expandKeys(obj: Record<string, any>): BacktestConfigPayload {
  const out: BacktestConfigPayload = {};
  for (const [k, v] of Object.entries(obj)) {
    const full = KEY_MAP_REVERSE[k];
    if (!full) continue;
    if (full === "params" && typeof v === "object") {
      out.params = expandParamKeys(v);
    } else {
      (out as any)[full] = v;
    }
  }
  return out;
}

function expandParamKeys(params: Record<string, any>): Record<string, number | string | boolean> {
  const out: Record<string, number | string | boolean> = {};
  for (const [k, v] of Object.entries(params)) {
    out[PARAM_KEY_MAP_REVERSE[k] || k] = v;
  }
  return out;
}

export function encodeConfig(payload: BacktestConfigPayload): string {
  const shortened = shortenKeys(payload as any);
  const json = JSON.stringify(shortened);
  return compressToEncodedURIComponent(json);
}

export function decodeConfig(encoded: string): BacktestConfigPayload | null {
  try {
    const json = decompressFromEncodedURIComponent(encoded);
    if (!json) return null;
    return expandKeys(JSON.parse(json));
  } catch {
    return null;
  }
}

export function configToPayload(state: BacktestConfigInput): BacktestConfigPayload {
  const p: BacktestConfigPayload = {};

  if (state.selectedVariation) {
    p.variation = state.selectedVariation;
  }
  if (state.selectedSymbols.length > 0) {
    p.symbols = state.selectedSymbols;
  }
  if (state.days !== DEFAULT_DAYS) {
    p.days = state.days;
  }
  if (!state.includeCosts) {
    p.includeCosts = false;
  }

  const defaults = getStrategyDefaults(state.selectedStrategy);
  const nonDefaultParams: Record<string, number | string | boolean> = {};
  for (const [key, value] of Object.entries(state.params)) {
    if (value !== defaults[key]) {
      nonDefaultParams[key] = value;
    }
  }
  const hasNonDefaultParams = Object.keys(nonDefaultParams).length > 0;
  if (hasNonDefaultParams) {
    p.params = nonDefaultParams;
  }

  if (state.selectedStrategy && state.selectedStrategy !== DEFAULT_STRATEGY) {
    p.strategy = state.selectedStrategy;
  } else if (hasNonDefaultParams) {
    p.strategy = state.selectedStrategy;
  }

  return p;
}

export function payloadToUrl(payload: BacktestConfigPayload): string | null {
  if (Object.keys(payload).length === 0) return null;
  return `${URL_PARAM_KEY}=${encodeConfig(payload)}`;
}

export function urlToPayload(searchParams: URLSearchParams): BacktestConfigPayload | null {
  const encoded = searchParams.get(URL_PARAM_KEY);
  if (!encoded) return null;
  return decodeConfig(encoded);
}

export function useBacktestQueryParams() {
  // `useStoreSnapshot` returns the reactive memo; reading `getBacktestState()`
  // directly returns a plain snapshot with no dependency, so the hydration
  // effect below would run once (variations still empty) and never re-run when
  // they arrive — silently leaving the default symbols in place and dropping
  // every URL parameter. Bind the memo instead.
  const state = useStoreSnapshot(subscribe, getBacktestState);
  let pendingPayload: BacktestConfigPayload | null = null;
  let syncDone = false;

  createEffect(() => {
    if (syncDone) return;
    const searchParams = new URLSearchParams(window.location.search);
    const payload = urlToPayload(searchParams);
    if (!payload) {
      syncDone = true;
      return;
    }
    pendingPayload = payload;
  });

  createEffect(() => {
    if (syncDone || !pendingPayload) return;
    const variations = state().variations;
    if (variations.length === 0) return;
    const payload = pendingPayload;

    if (payload.variation) {
      setSelectedVariation(payload.variation);
    } else if (payload.strategy) {
      const s = getBacktestState();
      const template = s.variations.find(
        (v) =>
          v.is_template && v.strategy_type.toLowerCase() === (payload.strategy || "").toLowerCase(),
      );
      if (template) {
        setSelectedVariation(template.id);
      } else {
        setSelectedStrategy(payload.strategy);
      }
    }
    if (payload.symbols) {
      setSelectedSymbols(payload.symbols);
    }
    if (payload.days !== undefined) {
      setDays(payload.days);
    }
    if (payload.includeCosts !== undefined) {
      setIncludeCosts(payload.includeCosts);
    }
    if (payload.params) {
      const overrides: Record<string, number | string | boolean> = {};
      for (const [key, value] of Object.entries(payload.params)) {
        overrides[key] = value;
      }
      if (Object.keys(overrides).length > 0) {
        setParamsKeepVariation(overrides);
      }
    }
    syncDone = true;
    pendingPayload = null;
  });

  createEffect(() => {
    if (!syncDone) return;
    void state().selectedStrategy;
    void state().selectedVariation;
    void state().selectedSymbols;
    void state().days;
    void state().includeCosts;
    void state().params;
    const id = setTimeout(() => {
      const currentState = getBacktestState();
      const payload = configToPayload(currentState);
      const qs = payloadToUrl(payload);
      const newUrl = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
      const fullNewUrl = `${window.location.origin}${newUrl}`;
      const currentHref = window.location.href;
      if (currentHref !== fullNewUrl) {
        window.history.replaceState(null, "", newUrl);
      }
    }, 50);
    onCleanup(() => clearTimeout(id));
  });
}
