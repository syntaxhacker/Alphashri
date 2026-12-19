import { createEffect, onCleanup } from "solid-js";
import { compressToEncodedURIComponent, decompressFromEncodedURIComponent } from "lz-string";
import { useStoreSnapshot } from "../paper-trading/storeSnapshot";
import {
  getBacktestState,
  subscribe,
  DEFAULT_DAYS,
  setSelectedStrategy,
  setSelectedVariation,
  setSelectedSymbols,
  setDays,
  setIncludeCosts,
  setParamsKeepVariation,
} from "../../state/backtest";
import { getStrategyDefaults } from "../../config/backtestDefaults";

const DEFAULT_STRATEGY = "orb";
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
      // Params encode by their full backend key: a hand short-code table
      // could alias distinct keys (sl_pct vs stop_loss_pct) on decode.
      out[short] = k === "params" && typeof v === "object" && v !== null ? { ...v } : v;
    }
  }
  return out;
}

function expandKeys(obj: Record<string, any>): BacktestConfigPayload {
  const out: BacktestConfigPayload = {};
  for (const [k, v] of Object.entries(obj)) {
    const full = KEY_MAP_REVERSE[k];
    if (!full) continue;
    if (full === "params" && typeof v === "object" && v !== null) {
      out.params = { ...v };
    } else {
      (out as any)[full] = v;
    }
  }
  return out;
}

// Type-aware default check: UI selects/URL values can carry a numeric
// timeframe as a string ("5") while the generated default is a number (5,
// ema_cross), and vice versa for orb ("5"). Normalize numeric strings to
// numbers when the generated default is a number before comparing.
function isAtDefaultParam(
  value: number | string | boolean,
  defaultValue: number | string | boolean | undefined,
): boolean {
  if (defaultValue === undefined) return false;
  if (value === defaultValue) return true;
  if (typeof defaultValue === "number" && typeof value === "string" && value.trim() !== "") {
    const numeric = Number(value);
    return !Number.isNaN(numeric) && numeric === defaultValue;
  }
  if (typeof defaultValue === "string" && typeof value === "number") {
    return String(value) === defaultValue;
  }
  return false;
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
    if (!isAtDefaultParam(value, defaults[key])) {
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
  // Percent-encode the lz-string payload so '+' in the encoded alphabet is
  // never interpreted as a space by URL query parsers (or mangled by chat /
  // link handlers that truncate around a bare '+'). This protects shared URLs
  // from silently decoding to a corrupted payload such as a bad strategy id.
  return `${URL_PARAM_KEY}=${encodeURIComponent(encodeConfig(payload))}`;
}

/**
 * Read a hand-writable query string, e.g.
 * `?strategy=pattern_trade&symbols=WAAREEENER&days=365`.
 *
 * Compressed `?p=...` links remain the canonical share format, but plain
 * parameters are intentionally supported as a robust fallback: they cannot
 * decompress into a typo'd strategy id and are easy to edit/bookmark.
 */
function plainQueryToPayload(searchParams: URLSearchParams): BacktestConfigPayload | null {
  const payload: BacktestConfigPayload = {};

  const strategy = searchParams.get("strategy")?.trim();
  if (strategy) payload.strategy = strategy;

  const variation = searchParams.get("variation")?.trim();
  if (variation) payload.variation = variation;

  const rawSymbols = [
    ...searchParams.getAll("symbol"),
    ...searchParams.getAll("symbols"),
  ]
    .flatMap((value) => value.split(/[\s,]+/))
    .map((value) => value.trim().toUpperCase())
    .filter(Boolean);
  if (rawSymbols.length > 0) payload.symbols = [...new Set(rawSymbols)];

  const daysRaw = searchParams.get("days");
  if (daysRaw != null && daysRaw.trim() !== "") {
    const days = Number(daysRaw);
    if (Number.isFinite(days) && days > 0) payload.days = Math.trunc(days);
  }

  const costsRaw = searchParams.get("includeCosts") ?? searchParams.get("costs");
  if (costsRaw != null) {
    const token = costsRaw.trim().toLowerCase();
    if (["false", "0", "no", "off"].includes(token)) payload.includeCosts = false;
    else if (["true", "1", "yes", "on"].includes(token)) payload.includeCosts = true;
  }

  // Optional pattern-trade shortcut keys for a readable share URL.
  const pattern = searchParams.get("pattern")?.trim();
  if (pattern) payload.params = { ...payload.params, pattern_id: pattern };

  return Object.keys(payload).length > 0 ? payload : null;
}

export function urlToPayload(searchParams: URLSearchParams): BacktestConfigPayload | null {
  const encoded = searchParams.get(URL_PARAM_KEY);
  if (encoded) {
    const decoded = decodeConfig(encoded);
    if (decoded) return decoded;
  }
  return plainQueryToPayload(searchParams);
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
