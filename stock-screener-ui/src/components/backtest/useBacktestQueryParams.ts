import { createEffect, createSignal, onCleanup } from "solid-js";
import { compressToEncodedURIComponent, decompressFromEncodedURIComponent } from "lz-string";
import { useStoreSnapshot } from "../paper-trading/storeSnapshot";
import {
  getBacktestState,
  subscribe,
  DEFAULT_DAYS,
  MAX_BACKTEST_DAYS,
  DEFAULT_BACKTEST_CONFIG_SIGNATURE,
  backtestConfigSignature,
  parseVariationParamsJson,
  pinBacktestUrlConfig,
  unpinBacktestUrlConfig,
  unpinBacktestUrlConfigIfEdited,
  setSelectedStrategy,
  setSelectedVariation,
  setSelectedSymbols,
  setDays,
  setIncludeCosts,
  setParamsKeepVariation,
} from "../../state/backtest";
import {
  BACKTEST_UNIVERSES,
  findUniversePreset,
  resolveBacktestUniverse,
} from "../../config/backtestUniverses";
import {
  BACKEND_STRATEGY_PARAM_SCHEMA,
  getStrategyDefaults,
} from "../../config/backtestDefaults";
import {
  resolveVariation,
  shortVariationId,
  type VariationIdLike,
} from "../../utils/backtestVariationId";

const DEFAULT_STRATEGY = "orb";
const URL_PARAM_KEY = "p";
const UNIVERSE_PARAM_KEY = "u";
const SHORT_VARIATION_PARAM_KEY = "v";
const SHORT_STRATEGY_PARAM_KEY = "s";
const SHORT_DAYS_PARAM_KEY = "d";
const TIMEFRAME_PARAM_KEY = "t";
// Short variation ids are internal numeric ids; anything longer or UUID-shaped
// cannot be written as a short `v` without losing the registry lookup.
const SHORT_VARIATION_ID_PATTERN = /^[A-Za-z0-9_-]{1,32}$/;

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

const STRATEGY_IDS = new Set(Object.keys(BACKEND_STRATEGY_PARAM_SCHEMA));

const PATTERN_IDS = new Set(
  (BACKEND_STRATEGY_PARAM_SCHEMA["pattern_trade"] ?? []).find((p) => p.key === "pattern_id")
    ?.options ?? [],
);

// NSE trading symbols: uppercase alphanumerics plus the punctuation used by
// real tickers (M&M, BAJAJ-AUTO, MUTHOOTFIN.BO). Existence is a server-side
// instruments concern; this rejects values that can never be a symbol.
const SYMBOL_PATTERN = /^[A-Z0-9][A-Z0-9&._-]{0,29}$/;

export type BacktestParamValue = number | string | boolean;

export type BacktestConfigPayload = {
  strategy?: string;
  variation?: string;
  symbols?: string[];
  days?: number;
  includeCosts?: boolean;
  params?: Record<string, BacktestParamValue>;
};

export type BacktestConfigInput = {
  selectedStrategy: string;
  selectedVariation: string | null;
  selectedSymbols: string[];
  days: number;
  includeCosts: boolean;
  params: Record<string, BacktestParamValue>;
};

export type BacktestQueryParse = {
  payload: BacktestConfigPayload | null;
  issues: string[];
  source: "p" | "plain" | null;
};

export type BacktestQueryOptions = {
  /** Known variation ids; unknown ids are dropped once the list has loaded. */
  variationIds?: ReadonlySet<string>;
  /** Known strategy ids; defaults to the generated backend strategy table. */
  strategyIds?: ReadonlySet<string>;
};

export type BacktestQueryParams = {
  issues: () => string[];
  dismissIssues: () => void;
  clearUrlParams: () => void;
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
  value: BacktestParamValue,
  defaultValue: BacktestParamValue | undefined,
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
    // payloadToUrl percent-encodes the lz-string, so '%2B' survives link
    // handlers that would otherwise eat a bare '+'; decode it before lz-string.
    const json = decompressFromEncodedURIComponent(decodeURIComponent(encoded));
    if (!json) return null;
    const parsed: unknown = JSON.parse(json);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    return expandKeys(parsed as Record<string, unknown>);
  } catch {
    return null;
  }
}

/** Both forms are valid in shared links: the new short id and legacy UUIDs. */
function knownVariationIds(variations: ReadonlyArray<VariationIdLike>): Set<string> {
  const ids = new Set<string>();
  for (const v of variations) {
    ids.add(v.id);
    ids.add(shortVariationId(v));
  }
  return ids;
}

export function configToPayload(
  state: BacktestConfigInput,
  variations?: ReadonlyArray<VariationIdLike>,
): BacktestConfigPayload {
  const p: BacktestConfigPayload = {};

  if (state.selectedVariation) {
    const match = variations
      ? resolveVariation(variations, state.selectedVariation)
      : undefined;
    p.variation = match ? shortVariationId(match) : state.selectedVariation;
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
  const nonDefaultParams: Record<string, BacktestParamValue> = {};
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
 * Canonical share query for a state whose symbols equal a preset universe:
 * `?u=nifty50&v=20&d=180` (defaults omitted). Any config the short keys
 * cannot express (custom symbols, costs off, non-variation param overrides)
 * falls back to the compressed `?p=` encoding.
 */
export function configToShortUrl(
  state: BacktestConfigInput,
  variations: ReadonlyArray<VariationIdLike> = [],
): string | null {
  const payload = configToPayload(state, variations);
  const fallback = () => payloadToUrl(payload);
  const preset = findUniversePreset(state.selectedSymbols);
  if (!preset || !state.includeCosts) return fallback();

  const variation = resolveVariation(variations, state.selectedVariation);
  const variationId = payload.variation;
  if (variationId && !variation && !SHORT_VARIATION_ID_PATTERN.test(variationId)) return fallback();

  let timeframe: BacktestParamValue | undefined;
  if (variation) {
    // `v` restores the locked variation's params_json on hydration, so only a
    // timeframe override (otherwise impossible while a variation is selected)
    // needs its own short key.
    const raw = variation as VariationIdLike & Record<string, unknown>;
    const seeded = parseVariationParamsJson(raw.params_json);
    const fallbackTimeframe = getStrategyDefaults(
      String(raw.strategy_type ?? "").toLowerCase(),
    ).timeframe;
    const seededTimeframe = (seeded.timeframe !== undefined
      ? seeded.timeframe
      : raw.timeframe !== undefined
        ? raw.timeframe
        : fallbackTimeframe) as BacktestParamValue | undefined;
    if (
      state.params.timeframe !== undefined &&
      !isAtDefaultParam(state.params.timeframe, seededTimeframe)
    ) {
      timeframe = state.params.timeframe;
    }
  } else {
    if (Object.keys(payload.params ?? {}).some((key) => key !== "timeframe")) return fallback();
    timeframe = payload.params?.timeframe;
  }

  const parts = [`${UNIVERSE_PARAM_KEY}=${preset}`];
  if (variationId) parts.push(`${SHORT_VARIATION_PARAM_KEY}=${encodeURIComponent(variationId)}`);
  if (!variation && payload.strategy && payload.strategy !== DEFAULT_STRATEGY) {
    parts.push(`${SHORT_STRATEGY_PARAM_KEY}=${encodeURIComponent(payload.strategy)}`);
  }
  if (payload.days !== undefined) parts.push(`${SHORT_DAYS_PARAM_KEY}=${payload.days}`);
  if (timeframe !== undefined) {
    parts.push(`${TIMEFRAME_PARAM_KEY}=${encodeURIComponent(String(timeframe))}`);
  }
  return parts.join("&");
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function strategyIdOf(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const id = value.trim().toLowerCase();
  return id || null;
}

function normalizeSymbols(value: unknown, issues: string[]): string[] | undefined {
  if (!Array.isArray(value)) {
    issues.push("Ignored symbols: expected a list of symbols.");
    return undefined;
  }
  const out: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") {
      issues.push(`Ignored symbol ${JSON.stringify(item)}: expected text.`);
      continue;
    }
    const symbol = item.trim().toUpperCase();
    if (!symbol) continue;
    if (!SYMBOL_PATTERN.test(symbol)) {
      issues.push(`Ignored invalid symbol "${item}".`);
      continue;
    }
    if (!out.includes(symbol)) out.push(symbol);
  }
  return out.length > 0 ? out : undefined;
}

function normalizeDays(value: unknown, issues: string[]): number | undefined {
  const numeric =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim() !== ""
        ? Number(value)
        : Number.NaN;
  if (!Number.isFinite(numeric)) {
    issues.push(`Ignored days ${JSON.stringify(value)}: expected a number.`);
    return undefined;
  }
  const clamped = Math.min(MAX_BACKTEST_DAYS, Math.max(1, Math.trunc(numeric)));
  if (clamped !== numeric) {
    issues.push(`Days ${numeric} clamped to ${clamped}.`);
  }
  return clamped;
}

function normalizeCosts(value: unknown, issues: string[]): boolean | undefined {
  if (typeof value === "boolean") return value;
  if (value === 1 || value === 0) return value === 1;
  if (typeof value === "string") {
    const token = value.trim().toLowerCase();
    if (["true", "1", "yes", "on"].includes(token)) return true;
    if (["false", "0", "no", "off"].includes(token)) return false;
  }
  issues.push(`Ignored include-costs value ${JSON.stringify(value)}.`);
  return undefined;
}

/**
 * Validate one param against the generated backend schema: numbers are
 * coerced and clamped to min/max, selects are normalized to a real option and
 * booleans accept the usual URL tokens. Keys outside the schema stay as
 * primitives because params encode full backend keys and aliases belonging to
 * another strategy must survive a decode.
 */
export function normalizeParamValue(
  strategy: string | null,
  key: string,
  raw: unknown,
  issues: string[] = [],
): BacktestParamValue | undefined {
  if (typeof raw !== "string" && typeof raw !== "number" && typeof raw !== "boolean") {
    issues.push(`Ignored ${key}: expected a number, text or boolean.`);
    return undefined;
  }
  if (typeof raw === "number" && !Number.isFinite(raw)) {
    issues.push(`Ignored ${key}: expected a finite number.`);
    return undefined;
  }
  const entry = strategy
    ? (BACKEND_STRATEGY_PARAM_SCHEMA[strategy] ?? []).find((param) => param.key === key)
    : undefined;
  if (!entry) return raw;

  if (entry.type === "number") {
    const numeric =
      typeof raw === "number"
        ? raw
        : typeof raw === "string" && raw.trim() !== ""
          ? Number(raw)
          : Number.NaN;
    if (!Number.isFinite(numeric)) {
      issues.push(`Ignored ${key}: expected a number.`);
      return undefined;
    }
    let value = numeric;
    if (entry.min != null && value < entry.min) value = entry.min;
    if (entry.max != null && value > entry.max) value = entry.max;
    if (value !== numeric) issues.push(`${key} clamped to ${value}.`);
    return value;
  }

  if (entry.type === "select") {
    const options = entry.options ?? [];
    const text = typeof raw === "string" ? raw : String(raw);
    if (options.includes(text)) return text;
    const fallback = typeof entry.default === "string" ? entry.default : options[0];
    issues.push(`Invalid ${key} "${text}" - using ${fallback}.`);
    return fallback;
  }

  if (entry.type === "boolean") {
    if (typeof raw === "boolean") return raw;
    const token = String(raw).trim().toLowerCase();
    if (["true", "1", "yes", "on"].includes(token)) return true;
    if (["false", "0", "no", "off"].includes(token)) return false;
    issues.push(`Ignored ${key}: expected true/false.`);
    return undefined;
  }

  return raw;
}

function normalizeParams(
  params: Record<string, unknown>,
  strategy: string | null,
  issues: string[],
): Record<string, BacktestParamValue> | undefined {
  // Null prototype so a JSON key like "__proto__" is stored as data, not
  // routed through the inherited setter.
  const out = Object.create(null) as Record<string, BacktestParamValue>;
  for (const [key, raw] of Object.entries(params)) {
    const value = normalizeParamValue(strategy, key, raw, issues);
    if (value !== undefined) out[key] = value;
  }
  return Object.keys(out).length > 0 ? out : undefined;
}

/**
 * Type-check a decoded payload. Every bad field is dropped (or clamped /
 * normalized for values that do have a valid interpretation) and reported in
 * `issues` instead of reaching the store, so a corrupted share link can never
 * crash the route.
 */
export function sanitizeConfigPayload(
  raw: unknown,
  options: BacktestQueryOptions = {},
): { payload: BacktestConfigPayload; issues: string[]; valid: boolean } {
  const issues: string[] = [];
  if (!isPlainObject(raw)) {
    return {
      payload: {},
      issues: ["The shared link payload is not a configuration object."],
      valid: false,
    };
  }

  const payload: BacktestConfigPayload = {};
  const strategyIds = options.strategyIds ?? STRATEGY_IDS;

  let strategyInvalid = false;
  if (raw.strategy !== undefined) {
    const id = strategyIdOf(raw.strategy);
    if (id && strategyIds.has(id)) {
      payload.strategy = id;
    } else {
      strategyInvalid = true;
      issues.push(id ? `Ignored unknown strategy "${id}".` : "Ignored strategy: expected text.");
    }
  }

  if (raw.variation !== undefined) {
    const variation = typeof raw.variation === "string" ? raw.variation.trim() : "";
    if (!variation) {
      issues.push("Ignored variation: expected text.");
    } else if (options.variationIds && !options.variationIds.has(variation)) {
      issues.push(`Ignored unknown variation "${variation}".`);
    } else {
      payload.variation = variation;
    }
  }

  if (raw.symbols !== undefined) {
    const symbols = normalizeSymbols(raw.symbols, issues);
    if (symbols) payload.symbols = symbols;
  }

  if (raw.days !== undefined) {
    const days = normalizeDays(raw.days, issues);
    if (days !== undefined) payload.days = days;
  }

  if (raw.includeCosts !== undefined) {
    const costs = normalizeCosts(raw.includeCosts, issues);
    if (costs !== undefined) payload.includeCosts = costs;
  }

  if (raw.params !== undefined) {
    if (strategyInvalid) {
      issues.push("Ignored params for an unknown strategy.");
    } else if (!isPlainObject(raw.params)) {
      issues.push("Ignored params: expected an object.");
    } else {
      const params = normalizeParams(raw.params, payload.strategy ?? null, issues);
      if (params) payload.params = params;
    }
  }

  return {
    payload,
    issues,
    valid: issues.length === 0 && Object.keys(payload).length > 0,
  };
}

/**
 * Read hand-writable query strings: short share params
 * (`?u=nifty50&v=22&s=ema_cross&d=90&t=15`) and the legacy plain form
 * (`?strategy=pattern_trade&symbols=WAAREEENER&days=365`). Compressed `?p=...`
 * links keep precedence when fully valid; plain parameters cannot decompress
 * into a typo'd strategy id and are easy to edit/bookmark.
 */
function plainQueryToPayload(
  searchParams: URLSearchParams,
  issues: string[],
  options: BacktestQueryOptions,
): BacktestConfigPayload | null {
  const payload: BacktestConfigPayload = {};

  const strategy = strategyIdOf(
    searchParams.get(SHORT_STRATEGY_PARAM_KEY) || searchParams.get("strategy"),
  );
  if (strategy) {
    if (STRATEGY_IDS.has(strategy)) payload.strategy = strategy;
    else issues.push(`Ignored unknown strategy "${strategy}".`);
  }

  const variation = (
    searchParams.get(SHORT_VARIATION_PARAM_KEY) || searchParams.get("variation")
  )?.trim();
  if (variation) {
    if (options.variationIds && !options.variationIds.has(variation)) {
      issues.push(`Ignored unknown variation "${variation}".`);
    } else {
      payload.variation = variation;
    }
  }

  const universe = resolveBacktestUniverse(searchParams.get(UNIVERSE_PARAM_KEY));
  if (universe) {
    payload.symbols = [...BACKTEST_UNIVERSES[universe]];
  } else {
    const rawSymbols = [
      ...searchParams.getAll("symbol"),
      ...searchParams.getAll("symbols"),
    ]
      .flatMap((value) => value.split(/[\s,]+/))
      .map((value) => value.trim().toUpperCase())
      .filter(Boolean);
    if (rawSymbols.length > 0) {
      const symbols = normalizeSymbols(rawSymbols, issues);
      if (symbols) payload.symbols = symbols;
    }
  }

  const daysRaw = searchParams.get(SHORT_DAYS_PARAM_KEY) || searchParams.get("days");
  if (daysRaw != null && daysRaw.trim() !== "") {
    const days = normalizeDays(daysRaw, issues);
    if (days !== undefined) payload.days = days;
  }

  const costsRaw = searchParams.get("includeCosts") ?? searchParams.get("costs");
  if (costsRaw != null) {
    const costs = normalizeCosts(costsRaw, issues);
    if (costs !== undefined) payload.includeCosts = costs;
  }

  const timeframeRaw = searchParams.get(TIMEFRAME_PARAM_KEY);
  if (timeframeRaw != null && timeframeRaw.trim() !== "") {
    const timeframe = normalizeParamValue(
      payload.strategy ?? null,
      "timeframe",
      timeframeRaw,
      issues,
    );
    if (timeframe !== undefined) payload.params = { ...payload.params, timeframe };
  }

  // Optional pattern-trade shortcut keys for a readable share URL.
  const pattern = searchParams.get("pattern")?.trim();
  if (pattern) {
    if (PATTERN_IDS.has(pattern)) {
      payload.params = { ...payload.params, pattern_id: pattern };
    } else issues.push(`Ignored unknown pattern "${pattern}".`);
  }

  return Object.keys(payload).length > 0 ? payload : null;
}

/**
 * Precedence: a `p=` payload wins only when it is fully valid. A corrupt or
 * partially invalid payload falls back to the readable plain parameters when
 * they exist; otherwise its valid fields are still applied. Every adjustment
 * is reported so the page can show a dismissible notice.
 */
export function parseBacktestQuery(
  searchParams: URLSearchParams,
  options: BacktestQueryOptions = {},
): BacktestQueryParse {
  const issues: string[] = [];
  const plainIssues: string[] = [];
  const plain = plainQueryToPayload(searchParams, plainIssues, options);

  const encoded = searchParams.get(URL_PARAM_KEY);
  if (!encoded) {
    issues.push(...plainIssues);
    return { payload: plain, issues, source: plain ? "plain" : null };
  }

  const decoded = decodeConfig(encoded);
  if (!decoded) {
    issues.push(...plainIssues);
    issues.push("The shared link (p=) could not be read; used readable URL parameters instead.");
    return { payload: plain, issues, source: plain ? "plain" : null };
  }

  const sanitized = sanitizeConfigPayload(decoded, options);
  if (sanitized.valid) {
    // A fully valid p wins; the shadowed plain params' issues are irrelevant.
    return { payload: sanitized.payload, issues, source: "p" };
  }

  issues.push(...plainIssues, ...sanitized.issues);
  if (plain) {
    issues.push("The shared link is invalid; used readable URL parameters instead.");
    return { payload: plain, issues, source: "plain" };
  }
  const recovered = Object.keys(sanitized.payload).length > 0 ? sanitized.payload : null;
  if (recovered) {
    issues.push("The shared link is invalid; applied only its valid fields.");
  }
  return { payload: recovered, issues, source: recovered ? "p" : null };
}

export function urlToPayload(
  searchParams: URLSearchParams,
  options: BacktestQueryOptions = {},
): BacktestConfigPayload | null {
  return parseBacktestQuery(searchParams, options).payload;
}

function applyPayload(
  payload: BacktestConfigPayload,
  snapshot: ReturnType<typeof getBacktestState>,
  report: (issues: string[]) => void,
): void {
  const issues: string[] = [];

  const strategyIds = new Set<string>([
    ...STRATEGY_IDS,
    ...snapshot.strategies.map((s) => s.id.toLowerCase()),
    ...snapshot.variations.map((v) => v.strategy_type.toLowerCase()),
  ]);

  const strategy =
    payload.strategy && strategyIds.has(payload.strategy) ? payload.strategy : undefined;
  if (payload.strategy && !strategy) {
    issues.push(`Ignored unknown strategy "${payload.strategy}".`);
  }

  const match = resolveVariation(snapshot.variations, payload.variation);
  const variation = match ? shortVariationId(match) : undefined;
  if (payload.variation && !variation) {
    issues.push(`Ignored unknown variation "${payload.variation}".`);
  }

  if (variation) {
    setSelectedVariation(variation);
  } else if (strategy) {
    const template = snapshot.variations.find(
      (v) => v.is_template && v.strategy_type.toLowerCase() === strategy,
    );
    if (template) setSelectedVariation(shortVariationId(template));
    else setSelectedStrategy(strategy);
  }

  if (payload.symbols) setSelectedSymbols(payload.symbols);
  if (payload.days !== undefined) setDays(payload.days);
  if (payload.includeCosts !== undefined) setIncludeCosts(payload.includeCosts);

  if (payload.params) {
    const params = normalizeParams(
      payload.params,
      getBacktestState().selectedStrategy,
      issues,
    );
    if (params) setParamsKeepVariation(params);
  }

  report(issues);
}

export function useBacktestQueryParams(): BacktestQueryParams {
  // `useStoreSnapshot` returns the reactive memo; reading `getBacktestState()`
  // directly returns a plain snapshot with no dependency, so the hydration
  // effect below would run once (variations still empty) and never re-run when
  // they arrive - silently leaving the default symbols in place and dropping
  // every URL parameter. Bind the memo instead.
  const state = useStoreSnapshot(subscribe, getBacktestState);
  const [hydrated, setHydrated] = createSignal(false);
  const [issues, setIssues] = createSignal<string[]>([]);
  const [dismissed, setDismissed] = createSignal(false);
  let pending: BacktestConfigPayload | null = null;
  let pendingSearch: URLSearchParams | null = null;
  let syncTimer: ReturnType<typeof setTimeout> | undefined;
  let hadExplicitUrlConfig = false;
  let baselineSignature: string | null = null;
  let mirrorEnabled = false;

  const report = (messages: string[]) => {
    if (messages.length > 0) setIssues((prev) => [...prev, ...messages]);
  };

  createEffect(() => {
    if (hydrated()) return;
    pendingSearch = new URLSearchParams(window.location.search);
    const parsed = parseBacktestQuery(pendingSearch);
    setIssues(parsed.issues);
    pending = parsed.payload;
    hadExplicitUrlConfig = parsed.payload !== null;
    if (!parsed.payload) setHydrated(true);
  });

  createEffect(() => {
    if (hydrated() || !pending || !pendingSearch) return;
    const snapshot = state();
    if (snapshot.variations.length === 0) return;
    // Re-parse with the loaded variation registry so precedence is decided on
    // real validity: an unknown variation id in p= must not shadow plain params.
    const parsed = parseBacktestQuery(pendingSearch, {
      variationIds: knownVariationIds(snapshot.variations),
    });
    setIssues(parsed.issues);
    hadExplicitUrlConfig = parsed.payload !== null;
    if (parsed.payload) {
      applyPayload(parsed.payload, snapshot, report);
      pinBacktestUrlConfig(backtestConfigSignature(getBacktestState()));
    }
    pending = null;
    pendingSearch = null;
    setHydrated(true);
  });

  createEffect(() => {
    const snapshot = state();
    // Read every field the URL mirrors BEFORE the hydration gate: an early
    // return before these reads leaves the effect with no dependencies on its
    // first run, so it never re-runs once hydration flips and the address bar
    // stops tracking edits (the stale-share-link bug).
    void snapshot.selectedStrategy;
    void snapshot.selectedVariation;
    void snapshot.selectedSymbols;
    void snapshot.days;
    void snapshot.includeCosts;
    void snapshot.params;
    if (!hydrated()) return;
    const sig = backtestConfigSignature(snapshot);
    if (baselineSignature === null) {
      baselineSignature = sig;
      mirrorEnabled = hadExplicitUrlConfig;
    } else if (sig !== baselineSignature) {
      baselineSignature = sig;
      unpinBacktestUrlConfigIfEdited(sig);
      // A plain /backtest home cannot be dirtied by resetting to defaults.
      mirrorEnabled = !(sig === DEFAULT_BACKTEST_CONFIG_SIGNATURE && !window.location.search);
    }
    const id = setTimeout(() => {
      syncTimer = undefined;
      if (!mirrorEnabled) return;
      const currentState = getBacktestState();
      const qs = configToShortUrl(currentState, currentState.variations);
      const newUrl = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
      const fullNewUrl = `${window.location.origin}${newUrl}`;
      const currentHref = window.location.href;
      if (currentHref !== fullNewUrl) {
        window.history.replaceState(null, "", newUrl);
      }
    }, 50);
    syncTimer = id;
    onCleanup(() => clearTimeout(id));
  });

  return {
    issues: () => (dismissed() ? [] : issues()),
    dismissIssues: () => setDismissed(true),
    clearUrlParams: () => {
      // Cancel a queued sync write so clearing is not undone 50 ms later.
      if (syncTimer !== undefined) clearTimeout(syncTimer);
      syncTimer = undefined;
      unpinBacktestUrlConfig();
      window.history.replaceState(null, "", window.location.pathname);
      setIssues([]);
      setDismissed(true);
    },
  };
}
