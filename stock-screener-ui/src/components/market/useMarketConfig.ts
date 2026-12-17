/**
 * Market tab adapter for the saved-config store.
 *
 * Pure mapping only — `MarketConfigValue` <-> the flat `market.filters` v1 wire
 * payload — plus the Solid hook the panel wires to. The two silent killers this
 * file exists to prevent:
 *
 * - `JSON.stringify(new Set())` is `"{}"`: `capTiers` must be spread to an
 *   array on the way out and rebuilt through the known tiers on the way in.
 * - `search` is not persisted (it is a momentary lookup, and the panel keeps it
 *   in its own signal), so it is dropped from `serialize` and reset to `""` in
 *   `parse`. The surfaced-rows `symbolQuery` is a separate persisted field:
 *   it round-trips here and must not be conflated with `search`.
 */

import { createEffect, createSignal, onCleanup, onMount } from "solid-js";
import {
  createSavedConfigStore,
  registerSavedConfigScope,
  type SavedConfigErrorCode,
  type SavedConfigScope,
  type SavedConfigStatus,
} from "../../state/savedConfig";
import { DEFAULT_MARKET_UNIVERSE } from "../../api/marketScreener";
import { MARKET_UNIVERSE_DESCRIPTORS } from "../../config/marketUniverses";
import type { MarketUniverse } from "../../types/marketScreener";
import { isRecord, parseStringList } from "../../utils/persistedConfig";
import { normalizeMarketView, type MarketViewMode } from "./MarketMapView";
import {
  DEFAULT_MARKET_SIZE_METRIC,
  isMarketSizeMetric,
  type MarketSizeMetric,
} from "./marketTreemap";
import {
  CAP_TIERS,
  DEFAULT_MARKET_SORT,
  MARKET_SORT_OPTIONS,
  defaultMarketFilters,
  type MarketFilterState,
  type MarketSortKey,
} from "./marketFilters";

export const MARKET_CONFIG_SCOPE = "market.filters";
export const MARKET_CONFIG_VERSION = 1;

export interface MarketConfigValue {
  universe: MarketUniverse;
  /** `search` is always `""` here — it is never restored or saved. */
  filters: MarketFilterState;
  view: MarketViewMode;
  /**
   * The map's single sizing metric. New field `sizeBy` replaces the legacy
   * `colorBy` wire field. Both are serialized for backwards compatibility.
   * `colorBy` is kept so existing saved configs without `sizeBy` still parse.
   */
  sizeBy?: MarketSizeMetric;
  /**
   * @deprecated Legacy wire field kept for backwards compatibility.
   * New code should use `sizeBy`. `parseMarketConfig` migrates `colorBy`
   * to `sizeBy` (unless `colorBy === "market_cap"`, which was the old default).
   */
  colorBy?: MarketSizeMetric;
  /**
   * Desktop filter-rail preference. `undefined` (absent on the wire) means
   * "no choice saved yet" — the panel defaults to a collapsed rail (main
   * column first) instead of persisting that default. Only an explicit user
   * toggle writes a boolean here.
   */
  railCollapsed?: boolean;
}

/** One registry drives the dropdown, the parser and the default filters. */
const UNIVERSES: ReadonlySet<string> = new Set(
  MARKET_UNIVERSE_DESCRIPTORS.map((descriptor) => descriptor.value),
);
const SORTS: ReadonlySet<string> = new Set(MARKET_SORT_OPTIONS.map((o) => o.value));
const TIERS: ReadonlySet<string> = new Set(CAP_TIERS);

/** Server-side caps, mirrored so a hostile payload cannot ship NaN geometry. */
const NUMERIC_LIMITS: Record<string, [number, number]> = {
  priceMin: [0, 10_000_000],
  priceMax: [0, 10_000_000],
  dayChangeMin: [-100, 100],
  dayChangeMax: [-100, 100],
  mcapMinCr: [0, 100_000_000],
  mcapMaxCr: [0, 100_000_000],
  rsiMin: [0, 100],
  rsiMax: [0, 100],
  relVolMin: [0, 1000],
  relVolMax: [0, 1000],
  // Mover bounds. Percentages stay signed (a gap down or a distance below a
  // 52W high is legitimate); range÷ATR, volume and traded value are non-negative.
  gapMin: [-1000, 1000],
  gapMax: [-1000, 1000],
  rangeVsAtrMin: [0, 1000],
  to52wHighMin: [-1000, 1000],
  to52wHighMax: [-1000, 1000],
  from52wLowMin: [-1000, 1000],
  from52wLowMax: [-1000, 1000],
  volumeMin: [0, 1e15],
  valueTradedMin: [0, 1e15],
  // Sector-percentile gates are fractions of each row's own sector, not raw
  // ratios: an out-of-band value cannot describe a rank and must read as unset.
  pePctMax: [0, 1],
  roePctMin: [0, 1],
  dePctMax: [0, 1],
  // Value filters. Bounds are deliberately generous: these are ratios and
  // percentages, and a legitimate distressed name can be an extreme outlier.
  peMax: [-1000, 10_000],
  psMax: [-1000, 10_000],
  pbMax: [-1000, 10_000],
  roeMin: [-1000, 1000],
  divYieldMin: [-100, 100],
  fcfYieldMin: [-100, 100],
  debtToEquityMax: [-100, 10_000],
  revYoyMin: [-1000, 10_000],
  epsYoyMin: [-10_000, 10_000],
};

/** The `number | null` members only — writing a filter is only valid for these. */
type NumericFilterKey = {
  // NonNullable: the optional surfaced-rows fields must not leak `undefined`
  // into the key union (their `| undefined` would widen `key` to include it).
  [K in keyof MarketFilterState]-?: NonNullable<MarketFilterState[K]> extends number | null
    ? K
    : never;
}[keyof MarketFilterState];
const NUMERIC_KEYS = Object.keys(NUMERIC_LIMITS) as NumericFilterKey[];

function parseNumber(raw: unknown, key: string): number | null {
  if (typeof raw !== "number" || !Number.isFinite(raw)) return null;
  const limits = NUMERIC_LIMITS[key];
  if (!limits) return raw;
  return raw < limits[0] || raw > limits[1] ? null : raw;
}

function parseCapTiers(raw: unknown): Set<string> {
  if (!Array.isArray(raw)) return new Set<string>();
  const out = new Set<string>();
  for (const item of raw) {
    if (typeof item === "string" && TIERS.has(item)) out.add(item);
  }
  return out;
}

export function defaultMarketConfig(
  overrides: Partial<
    Pick<MarketConfigValue, "universe" | "view" | "sizeBy" | "colorBy" | "railCollapsed">
  > = {},
): MarketConfigValue {
  const universe = overrides.universe ?? DEFAULT_MARKET_UNIVERSE;
  const sizeBy = isMarketSizeMetric(overrides.sizeBy)
    ? overrides.sizeBy
    : DEFAULT_MARKET_SIZE_METRIC;
  return {
    universe,
    filters: defaultMarketFilters(universe),
    view: overrides.view ?? "table",
    sizeBy,
    // Keep colorBy in sync for wire compatibility with older builds
    colorBy: sizeBy,
    // Unset by default: an absent preference is what lets the panel apply
    // its collapsed-by-default rail state. Only a real boolean is carried.
    ...(typeof overrides.railCollapsed === "boolean"
      ? { railCollapsed: overrides.railCollapsed }
      : {}),
  };
}

/**
 * Wire payload -> value. `null` means "this build cannot read it" (store then
 * serves defaults + one warning). Per-field tolerance everywhere else: one
 * retired sector or a stale cap tier must not cost the other 17 filters.
 */
export function parseMarketConfig(raw: unknown): MarketConfigValue | null {
  if (!isRecord(raw)) return null;
  // The plan sketched `{universe, filters}`; the shipped v1 is flat. Accept
  // both so a payload written by either build still restores. A top-level
  // `universe` is authoritative — the nested body never gets to override it.
  const flat = isRecord(raw.filters)
    ? {
        ...raw,
        ...raw.filters,
        universe: typeof raw.universe === "string" ? raw.universe : raw.filters.universe,
      }
    : raw;

  const rawUniverse = typeof flat.universe === "string" ? flat.universe : DEFAULT_MARKET_UNIVERSE;
  if (!UNIVERSES.has(rawUniverse)) return null;
  // Resolve the universe before building filters so a future unit-specific
  // default in `defaultMarketFilters` sees the saved universe, not the baseline.
  const universe = rawUniverse as MarketUniverse;

  const filters = defaultMarketFilters(universe);
  for (const key of NUMERIC_KEYS) {
    filters[key] = parseNumber(flat[key], key);
  }
  filters.capTiers = parseCapTiers(flat.capTiers);
  filters.sectors = parseStringList(flat.sectors);
  filters.themes = parseStringList(flat.themes);
  filters.indexId =
    typeof flat.indexId === "string" && flat.indexId !== "" ? flat.indexId : null;
  filters.symbolQuery = typeof flat.symbolQuery === "string" ? flat.symbolQuery : "";
  filters.aboveSma20 = flat.aboveSma20 === true;
  filters.aboveSma50 = flat.aboveSma50 === true;
  filters.aboveSma200 = flat.aboveSma200 === true;
  filters.fnoOnly = flat.fnoOnly === true;
  filters.sort =
    typeof flat.sort === "string" && SORTS.has(flat.sort)
      ? (flat.sort as MarketSortKey)
      : DEFAULT_MARKET_SORT;
  filters.search = "";

  // A saved `map` predates the Vis rename; normalize it here rather than with
  // a stored-config migration so old payloads keep hydrating to a live view.
  const view = normalizeMarketView(flat.view);

  // One-time migration: prefer explicit `sizeBy`; fall back to `colorBy` unless
  // `colorBy` was the old default ("market_cap"), in which case reset to the
  // new default (Day Change). This treats the market-cap default as legacy.
  let sizeBy: MarketSizeMetric = DEFAULT_MARKET_SIZE_METRIC;
  if (isMarketSizeMetric(flat.sizeBy)) {
    sizeBy = flat.sizeBy;
  } else if (isMarketSizeMetric(flat.colorBy) && flat.colorBy !== "market_cap") {
    // Preserve an intentional non-default choice from the old field
    sizeBy = flat.colorBy;
  }

  // Only literal booleans restore: `false` is a pinned-open choice and must
  // stay distinguishable from absent, everything else (including the string
  // "true" from a hostile payload) reads as unset.
  const railCollapsed =
    flat.railCollapsed === true
      ? true
      : flat.railCollapsed === false
        ? false
        : undefined;

  return {
    universe,
    filters,
    view,
    sizeBy,
    colorBy: sizeBy,
    ...(railCollapsed !== undefined ? { railCollapsed } : {}),
  };
}

/** Value -> wire payload. `search` and every non-persisted field stay out. */
export function serializeMarketConfig(value: MarketConfigValue): Record<string, unknown> {
  const f = value.filters;
  // Effective size metric: prefer new `sizeBy`, fall back to legacy `colorBy`
  const effectiveSizeBy = isMarketSizeMetric(value.sizeBy)
    ? value.sizeBy
    : isMarketSizeMetric(value.colorBy)
      ? value.colorBy
      : DEFAULT_MARKET_SIZE_METRIC;
  return {
    universe: value.universe,
    capTiers: [...f.capTiers],
    priceMin: f.priceMin ?? null,
    priceMax: f.priceMax ?? null,
    dayChangeMin: f.dayChangeMin ?? null,
    dayChangeMax: f.dayChangeMax ?? null,
    mcapMinCr: f.mcapMinCr ?? null,
    mcapMaxCr: f.mcapMaxCr ?? null,
    rsiMin: f.rsiMin ?? null,
    rsiMax: f.rsiMax ?? null,
    relVolMin: f.relVolMin ?? null,
    relVolMax: f.relVolMax ?? null,
    gapMin: f.gapMin ?? null,
    gapMax: f.gapMax ?? null,
    rangeVsAtrMin: f.rangeVsAtrMin ?? null,
    to52wHighMin: f.to52wHighMin ?? null,
    to52wHighMax: f.to52wHighMax ?? null,
    from52wLowMin: f.from52wLowMin ?? null,
    from52wLowMax: f.from52wLowMax ?? null,
    volumeMin: f.volumeMin ?? null,
    valueTradedMin: f.valueTradedMin ?? null,
    pePctMax: f.pePctMax ?? null,
    roePctMin: f.roePctMin ?? null,
    dePctMax: f.dePctMax ?? null,
    // Absolute value gates. These filter rows and render chips, but were never
    // serialized — so they worked until a reload and then silently vanished.
    peMax: f.peMax ?? null,
    psMax: f.psMax ?? null,
    pbMax: f.pbMax ?? null,
    roeMin: f.roeMin ?? null,
    divYieldMin: f.divYieldMin ?? null,
    fcfYieldMin: f.fcfYieldMin ?? null,
    debtToEquityMax: f.debtToEquityMax ?? null,
    revYoyMin: f.revYoyMin ?? null,
    epsYoyMin: f.epsYoyMin ?? null,
    aboveSma20: f.aboveSma20,
    aboveSma50: f.aboveSma50,
    aboveSma200: f.aboveSma200,
    fnoOnly: f.fnoOnly,
    sectors: [...f.sectors],
    themes: [...(f.themes ?? [])],
    indexId: f.indexId ?? null,
    symbolQuery: f.symbolQuery ?? "",
    sort: f.sort,
    view: value.view,
    // Write both fields for backwards/forwards compatibility
    sizeBy: effectiveSizeBy,
    colorBy: effectiveSizeBy,
    // Written only when the user has actually chosen: omitting the key on an
    // unset preference keeps the collapsed-by-default out of the saved row.
    ...(typeof value.railCollapsed === "boolean" ? { railCollapsed: value.railCollapsed } : {}),
  };
}

export const marketConfigScope: SavedConfigScope<MarketConfigValue> = registerSavedConfigScope({
  scope: MARKET_CONFIG_SCOPE,
  version: MARKET_CONFIG_VERSION,
  defaults: () => defaultMarketConfig(),
  parse: parseMarketConfig,
  serialize: serializeMarketConfig,
});

export interface UseMarketConfigOptions {
  /**
   * The layout the URL asked for, or `undefined` when it asked for nothing.
   * `?view=` is the only market param today; `table` is never written to the
   * URL, so a `table` prop cannot be told apart from a bare link.
   */
  urlView?: MarketViewMode;
  /** Applies a hydrated/adopted value; the panel batches this into its signals. */
  onApply: (value: MarketConfigValue) => void;
}

export interface UseMarketConfigResult {
  status: () => SavedConfigStatus;
  error: () => SavedConfigErrorCode;
  warning: () => string | null;
  hydrated: () => boolean;
  save: (value: MarketConfigValue) => void;
  retry: () => void;
  forget: () => void;
}

/**
 * Binds the store to the panel: hydrate once on mount, then mirror every change
 * into the debounce. The save effect is `defer`red — its first run is always the
 * mount echo of the defaults, and allowing it would close the latch before the
 * GET could ever apply.
 */
export function useMarketConfig(options: UseMarketConfigOptions): UseMarketConfigResult {
  const store = createSavedConfigStore(marketConfigScope);
  // The store is a plain module-style object; Solid needs a signal to observe
  // it, so every notify bumps a counter and the accessors read through it.
  const [version, setVersion] = createSignal(0);

  createEffect(() => {
    const unsubscribe = store.subscribeToFields(
      ["status", "error", "warning", "hydrated"],
      () => setVersion((n) => n + 1),
    );
    onCleanup(unsubscribe);
  });

  const read = () => {
    version();
    return store.getState();
  };

  const error = () => read().error;
  const status = () => read().status;
  const warning = () => read().warning;
  const hydrated = () => read().hydrated;

  onMount(() => {
    store.hydrate({
      override: options.urlView ? { view: options.urlView } : undefined,
      apply: options.onApply,
    });
  });

  onCleanup(() => store.dispose());

  return {
    status,
    error,
    warning,
    hydrated,
    save: (value) => store.scheduleSave(value),
    retry: () => void store.retry(),
    forget: () => void store.forget(),
  };
}
