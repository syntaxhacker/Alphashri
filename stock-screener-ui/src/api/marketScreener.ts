import { fetchWithAuth } from "../state/auth";
import { API_BASE } from "@/api/config";
import { finiteNumber, finiteText } from "./wireParse";
import { MARKET_ROW_CAP, MARKET_SYMBOL_CAP } from "../config/apiLimits";
import { MARKET_UNIVERSE_DESCRIPTORS } from "../config/marketUniverses";
import {
  MARKET_INTRADAY_CHANGES,
  type MarketIntradayField,
} from "../config/marketIntraday";
import { MARKET_EXTRA_COLUMNS } from "../config/marketExtraColumns";
import type {
  MarketAggregates,
  MarketIndexQuote,
  MarketPctKey,
  MarketRow,
  MarketSnapshot,
  MarketUniverse,
} from "../types/marketScreener";
import { ApiError, apiErrorFromResponse, errorMessageFromBody } from "./apiError";
import { isRecord } from "../utils/isRecord";

const MARKET_API = `${API_BASE}/api/market`;

export const DEFAULT_MARKET_UNIVERSE: MarketUniverse = "all_equity";
export const MARKET_SNAPSHOT_LIMIT = MARKET_ROW_CAP;
/** Backend hard cap on symbols per /api/market/snapshot request. */
export const MARKET_SYMBOLS_MAX = MARKET_SYMBOL_CAP;

const MARKET_SNAPSHOT_CACHE_PREFIX = "alphashri.market_snapshot.v1.";
/** sessionStorage quota is ~5MB; stay well under it — an oversized entry is skipped, never truncated mid-row. */
const MARKET_SNAPSHOT_CACHE_MAX_BYTES = 3_000_000;
/** Rows are only needed to paint the first frame; the total/mode travel alongside. */
const MARKET_SNAPSHOT_CACHE_MAX_ROWS = MARKET_SNAPSHOT_LIMIT;

function marketSnapshotCacheKey(universe: MarketUniverse): string {
  return `${MARKET_SNAPSHOT_CACHE_PREFIX}${universe}`;
}

function safeSessionStorage(): Storage | null {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null;
  }
}

function isCachedRow(value: unknown): boolean {
  if (value === null || typeof value !== "object") return false;
  const symbol = (value as { symbol?: unknown }).symbol;
  return typeof symbol === "string" && symbol.trim() !== "";
}

/**
 * Reads the last persisted snapshot for a universe (camelCase, as written by
 * writeCachedMarketSnapshot). Any malformed entry — wrong universe, bad
 * shape, oversized rows — is discarded and removed.
 */
export function readCachedMarketSnapshot(universe: MarketUniverse): MarketSnapshot | null {
  const storage = safeSessionStorage();
  if (!storage) return null;
  const key = marketSnapshotCacheKey(universe);
  let raw: string | null = null;
  try {
    raw = storage.getItem(key);
  } catch {
    return null;
  }
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<MarketSnapshot> & { rows?: unknown };
    if (parsed === null || typeof parsed !== "object") throw new Error("not an object");
    if (parsed.universe !== universe) throw new Error("universe mismatch");
    if (typeof parsed.total !== "number" || !Number.isFinite(parsed.total)) throw new Error("bad total");
    if (typeof parsed.updateMode !== "string") throw new Error("bad updateMode");
    if (parsed.asOf !== null && typeof parsed.asOf !== "string") throw new Error("bad asOf");
    if (!Array.isArray(parsed.rows)) throw new Error("bad rows");
    if (parsed.rows.length > MARKET_SNAPSHOT_CACHE_MAX_ROWS) throw new Error("too many rows");
    if (!parsed.rows.every(isCachedRow)) throw new Error("bad row");
    return {
      asOf: parsed.asOf ?? null,
      universe: parsed.universe,
      total: parsed.total,
      updateMode: parsed.updateMode,
      rows: parsed.rows as MarketRow[],
    };
  } catch {
    try {
      storage.removeItem(key);
    } catch {
      // storage went away mid-read — nothing else to do
    }
    return null;
  }
}

/**
 * Persists a snapshot for instant paint on the next mount. Filters are never
 * cached; oversized payloads are skipped rather than partially written.
 */
export function writeCachedMarketSnapshot(universe: MarketUniverse, snapshot: MarketSnapshot): void {
  const storage = safeSessionStorage();
  if (!storage) return;
  try {
    const rows = snapshot.rows.slice(0, MARKET_SNAPSHOT_CACHE_MAX_ROWS);
    const payload = JSON.stringify({
      asOf: snapshot.asOf,
      universe,
      total: snapshot.total,
      updateMode: snapshot.updateMode,
      rows,
    });
    if (payload.length > MARKET_SNAPSHOT_CACHE_MAX_BYTES) {
      storage.removeItem(marketSnapshotCacheKey(universe));
      return;
    }
    storage.setItem(marketSnapshotCacheKey(universe), payload);
  } catch {
    // Quota exceeded or storage unavailable — caching is best-effort
  }
}

/** Dropdown options come from the same descriptors the formatters read. */
export const MARKET_UNIVERSES: { value: MarketUniverse; label: string }[] =
  MARKET_UNIVERSE_DESCRIPTORS.map(({ value, label }) => ({ value, label }));

export interface MarketSnapshotParams {
  universe?: MarketUniverse;
  limit?: number;
  force?: boolean;
  /** Optional symbol filter (≤20); applied after the cached snapshot is built. */
  symbols?: string[];
  /** Columnar wire layout. Omitted requests the plain JSON rows envelope. */
  format?: "columns";
  /**
   * Backend filter Query params (e.g. from `buildSnapshotFilterParams`).
   * Entries with empty values are dropped; keys are sent verbatim.
   */
  filters?: Record<string, string>;
  /** Free-text search (`q`); wins over a `q` entry in `filters` when set. */
  q?: string;
}

export function buildMarketSnapshotUrl(params: MarketSnapshotParams = {}): string {
  const search = new URLSearchParams();
  search.set("universe", params.universe ?? DEFAULT_MARKET_UNIVERSE);
  search.set("limit", String(params.limit ?? MARKET_SNAPSHOT_LIMIT));
  if (params.force) search.set("force", "true");
  if (params.symbols?.length) search.set("symbols", params.symbols.join(","));
  if (params.format === "columns") search.set("format", "columns");
  if (params.filters) {
    for (const [key, value] of Object.entries(params.filters)) {
      if (value !== "") search.set(key, value);
    }
  }
  const q = params.q?.trim();
  if (q) search.set("q", q);
  return `${MARKET_API}/snapshot?${search.toString()}`;
}

/** Wire shape (snake_case) — kept loose; the mapper is the validation boundary. */
interface RawMarketRow {
  [key: string]: unknown;
  symbol?: unknown;
  logoid?: unknown;
  name?: unknown;
  sector?: unknown;
  exchange?: unknown;
  close?: unknown;
  change?: unknown;
  change_1m?: unknown;
  change_5m?: unknown;
  relative_volume?: unknown;
  market_cap_cr?: unknown;
  /** Backend emits camelCase; accept the snake_case spelling too. */
  marketCapUsdB?: unknown;
  market_cap_usd_b?: unknown;
  currency?: unknown;
  cap_tier?: unknown;
  rsi?: unknown;
  adx?: unknown;
  sma20?: unknown;
  sma50?: unknown;
  sma200?: unknown;
  above_sma20?: unknown;
  above_sma50?: unknown;
  above_sma200?: unknown;
  /** Backend may also spell these camelCase; accept both like the USD cap. */
  aboveSma20?: unknown;
  aboveSma50?: unknown;
  aboveSma200?: unknown;
  sma_count?: unknown;
  smaCount?: unknown;
  perf_w?: unknown;
  perf_1m?: unknown;
  high_52w?: unknown;
  low_52w?: unknown;
  pos_52w?: unknown;
  pe_ratio?: unknown;
  pb_ratio?: unknown;
  dividend_yield?: unknown;
  roe?: unknown;
  ps_ratio?: unknown;
  fcf_yield?: unknown;
  revenue?: unknown;
  net_income?: unknown;
  debt_to_equity?: unknown;
  current_ratio?: unknown;
  gross_margin?: unknown;
  operating_margin?: unknown;
  rev_yoy?: unknown;
  eps_yoy?: unknown;
  volume?: unknown;
  avg_volume?: unknown;
  gap?: unknown;
  atr?: unknown;
  high?: unknown;
  low?: unknown;
  value_traded?: unknown;
  to_52w_high_pct?: unknown;
  from_52w_low_pct?: unknown;
  range_vs_atr?: unknown;
  /* Backend sector percentiles: flat pct_<metric> / pct_avail_<metric>. */
  pct_pe?: unknown;
  pct_ps?: unknown;
  pct_pb?: unknown;
  pct_roe?: unknown;
  pct_de?: unknown;
  pct_fcf_yield?: unknown;
  pct_rev_yoy?: unknown;
  pct_eps_yoy?: unknown;
  pct_off_52w_high?: unknown;
  pct_avail_pe?: unknown;
  pct_avail_ps?: unknown;
  pct_avail_pb?: unknown;
  pct_avail_roe?: unknown;
  pct_avail_de?: unknown;
  pct_avail_fcf_yield?: unknown;
  pct_avail_rev_yoy?: unknown;
  pct_avail_eps_yoy?: unknown;
  pct_avail_off_52w_high?: unknown;
  fno?: unknown;
  etf?: unknown;
}

/** Wire `pct_<metric>` → frontend rank key (backend dist-metric spellings). */
const PCT_WIRE_FIELDS: readonly [MarketPctKey, string][] = [
  ["pe", "pct_pe"],
  ["ps", "pct_ps"],
  ["pb", "pct_pb"],
  ["roe", "pct_roe"],
  ["de", "pct_de"],
  ["fcfYield", "pct_fcf_yield"],
  ["revYoy", "pct_rev_yoy"],
  ["epsYoy", "pct_eps_yoy"],
  ["off52wHigh", "pct_off_52w_high"],
];

interface RawMarketSnapshot {
  version?: unknown;
  as_of?: unknown;
  universe?: unknown;
  total?: unknown;
  update_mode?: unknown;
  rows?: unknown;
  stale?: unknown;
  age_sec?: unknown;
  cached?: unknown;
  total_before_filter?: unknown;
  sectors?: unknown;
  cap_tier_counts?: unknown;
  aggregates?: unknown;
  /** US-only index quotes riding beside the equity frame. */
  indices?: unknown;
}

/** Most extra fields are snake_case on the wire; these are the exceptions. */
const EXTRA_RAW_OVERRIDES: Record<string, string> = {
  bbUpper: "bb_upper",
  bbLower: "bb_lower",
  macdSignal: "macd_signal",
  macdHist: "macd_hist",
  stochK: "stoch_k",
  stochD: "stoch_d",
  stochRsiK: "stoch_rsi_k",
  stochRsiD: "stoch_rsi_d",
  adxPlus: "adx_plus",
  adxMinus: "adx_minus",
  hullMa9: "hull_ma9",
  volatilityD: "volatility_d",
  volatilityW: "volatility_w",
  perf3m: "perf_3m",
  perf6m: "perf_6m",
  perfYtd: "perf_ytd",
  perfY: "perf_y",
  recommendAll: "recommend_all",
  avgVolume30d: "avg_volume_30d",
  avgVolume: "avg_volume",
  valueTraded: "value_traded",
  to52wHighPct: "to_52w_high_pct",
  from52wLowPct: "from_52w_low_pct",
  rangeVsAtr: "range_vs_atr",
  peRatio: "pe_ratio",
  pbRatio: "pb_ratio",
  psRatio: "ps_ratio",
  dividendYield: "dividend_yield",
  fcfYield: "fcf_yield",
  debtToEquity: "debt_to_equity",
  currentRatio: "current_ratio",
  grossMargin: "gross_margin",
  operatingMargin: "operating_margin",
  revYoy: "rev_yoy",
  epsYoy: "eps_yoy",
  netIncome: "net_income",
};

function toBool(value: unknown): boolean {
  return value === true || value === 1 || value === "true";
}

/** Tri-state version of {@link toBool}: null when the backend sent no verdict. */
function toBoolOrNull(value: unknown): boolean | null {
  if (value === true || value === 1 || value === "true") return true;
  if (value === false || value === 0 || value === "false") return false;
  return null;
}

/** Legacy/partial payloads are INR; only an explicit USD marker flips it. */
function toCurrency(value: unknown): "INR" | "USD" {
  return typeof value === "string" && value.trim().toUpperCase() === "USD" ? "USD" : "INR";
}

export function mapMarketRow(raw: RawMarketRow | null | undefined): MarketRow {
  const r = raw ?? {};
  const currency = toCurrency(r.currency);
  const usdCap = finiteNumber(r.marketCapUsdB) ?? finiteNumber(r.market_cap_usd_b);
  const intraday = Object.fromEntries(
    MARKET_INTRADAY_CHANGES.map((spec) => [spec.field, finiteNumber(r[spec.raw])]),
  ) as Record<MarketIntradayField, number | null>;
  // Optional columns are omitted when TV has no value: the base row stays the
  // same size for every symbol, and a 4000-row frame does not grow by ~50 null
  // keys per row just because the picker offers them.
  const extra = Object.fromEntries(
    MARKET_EXTRA_COLUMNS.flatMap((spec) => {
      const value = finiteNumber(r[EXTRA_RAW_OVERRIDES[spec.field] ?? spec.field]);
      return value == null ? [] : [[spec.field, value]];
    }),
  ) as Record<string, number>;
  // Backend-shipped sector percentiles. Null ranks are omitted (no value);
  // avail keeps explicit false — that is the gate-skipped signal.
  const pct = Object.fromEntries(
    PCT_WIRE_FIELDS.flatMap(([key, rawKey]) => {
      const value = finiteNumber(r[rawKey]);
      return value == null ? [] : [[key, value]];
    }),
  ) as Partial<Record<MarketPctKey, number>>;
  const pctAvail = Object.fromEntries(
    PCT_WIRE_FIELDS.flatMap(([key, rawKey]) => {
      const value = r[`pct_avail_${rawKey.slice("pct_".length)}`];
      return value === true || value === false ? [[key, value]] : [];
    }),
  ) as Partial<Record<MarketPctKey, boolean>>;
  return {
    symbol: finiteText(r.symbol) ?? "",
    name: finiteText(r.name) ?? "",
    ...(finiteText(r.logoid) ? { logoid: finiteText(r.logoid) } : {}),
    sector: finiteText(r.sector),
    exchange: finiteText(r.exchange),
    close: finiteNumber(r.close),
    change: finiteNumber(r.change),
    ...intraday,
    ...extra,
    relativeVolume: finiteNumber(r.relative_volume),
    // One cap unit per currency: never let a stale field leak a ₹ figure into a
    // USD row (or the reverse). The backend already emits the other as null.
    marketCapCr: currency === "USD" ? null : finiteNumber(r.market_cap_cr),
    marketCapUsdB: currency === "USD" ? usdCap : null,
    currency,
    capTier: finiteText(r.cap_tier)?.toLowerCase() ?? null,
    rsi: finiteNumber(r.rsi),
    adx: finiteNumber(r.adx),
    sma20: finiteNumber(r.sma20),
    sma50: finiteNumber(r.sma50),
    sma200: finiteNumber(r.sma200),
    aboveSma20: toBoolOrNull(r.above_sma20) ?? toBoolOrNull(r.aboveSma20),
    aboveSma50: toBoolOrNull(r.above_sma50) ?? toBoolOrNull(r.aboveSma50),
    aboveSma200: toBoolOrNull(r.above_sma200) ?? toBoolOrNull(r.aboveSma200),
    smaCount: finiteNumber(r.sma_count) ?? finiteNumber(r.smaCount),
    perfW: finiteNumber(r.perf_w),
    perf1m: finiteNumber(r.perf_1m),
    high52w: finiteNumber(r.high_52w),
    low52w: finiteNumber(r.low_52w),
    pos52w: finiteNumber(r.pos_52w),
    peRatio: finiteNumber(r.pe_ratio),
    pbRatio: finiteNumber(r.pb_ratio),
    dividendYield: finiteNumber(r.dividend_yield),
    roe: finiteNumber(r.roe),
    psRatio: finiteNumber(r.ps_ratio),
    // Derived server-side from FCF / market cap; null where the source has no
    // FCF coverage (India reports ~3.5%, the US ~85-90%).
    fcfYield: finiteNumber(r.fcf_yield),
    revenue: finiteNumber(r.revenue),
    netIncome: finiteNumber(r.net_income),
    debtToEquity: finiteNumber(r.debt_to_equity),
    currentRatio: finiteNumber(r.current_ratio),
    grossMargin: finiteNumber(r.gross_margin),
    operatingMargin: finiteNumber(r.operating_margin),
    revYoy: finiteNumber(r.rev_yoy),
    epsYoy: finiteNumber(r.eps_yoy),
    volume: finiteNumber(r.volume),
    avgVolume: finiteNumber(r.avg_volume),
    gap: finiteNumber(r.gap),
    atr: finiteNumber(r.atr),
    high: finiteNumber(r.high),
    low: finiteNumber(r.low),
    valueTraded: finiteNumber(r.value_traded),
    to52wHighPct: finiteNumber(r.to_52w_high_pct),
    from52wLowPct: finiteNumber(r.from_52w_low_pct),
    rangeVsAtr: finiteNumber(r.range_vs_atr),
    fno: toBool(r.fno),
    etf: toBool(r.etf),
    ...(Object.keys(pct).length > 0 ? { pct } : {}),
    ...(Object.keys(pctAvail).length > 0 ? { pctAvail } : {}),
  };
}

/** Facet sectors are plain names; non-string entries are dropped, never coerced. */
function mapFacetSectors(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((s): s is string => typeof s === "string" && s.trim() !== "");
}

/** Cap-tier facet counts: finite numbers only, keyed by tier as sent. */
function mapCapTierCounts(value: unknown): Record<string, number> {
  if (!isRecord(value)) return {};
  const counts: Record<string, number> = {};
  for (const [tier, count] of Object.entries(value)) {
    const n = finiteNumber(count);
    if (n != null) counts[tier] = n;
  }
  return counts;
}

/**
 * One wire index row -> an honest quote row. Every field keeps its wire value
 * only when it already has the declared type (no numeric-string coercion: the
 * US index strip's own checks stay the display boundary). Non-object entries
 * are dropped here exactly as the strip drops them.
 */
function mapMarketIndexQuote(value: unknown): MarketIndexQuote | null {
  if (!isRecord(value)) return null;
  const quote: MarketIndexQuote = {};
  const text = (field: unknown): string | undefined =>
    typeof field === "string" && field.trim() !== "" ? field.trim() : undefined;
  const num = (field: unknown): number | undefined =>
    typeof field === "number" && Number.isFinite(field) ? field : undefined;
  const symbol = text(value.symbol);
  if (symbol !== undefined) quote.symbol = symbol;
  const name = text(value.name);
  if (name !== undefined) quote.name = name;
  const kind = text(value.kind);
  if (kind !== undefined) quote.kind = kind;
  const currency = text(value.currency);
  if (currency !== undefined) quote.currency = currency;
  const close = num(value.close);
  if (close !== undefined) quote.close = close;
  const change = num(value.change);
  if (change !== undefined) quote.change = change;
  const source = text(value.source);
  if (source !== undefined) quote.source = source;
  const asOf = text(value.as_of);
  if (asOf !== undefined) quote.as_of = asOf;
  const latency = num(value.latency_seconds);
  if (latency !== undefined) quote.latency_seconds = latency;
  if (typeof value.delayed === "boolean") quote.delayed = value.delayed;
  return quote;
}

/** Index rows are metadata beside the frame: absent/non-array stays absent. */
function mapMarketIndices(value: unknown): MarketIndexQuote[] | undefined {
  if (!Array.isArray(value)) return undefined;
  return value
    .map(mapMarketIndexQuote)
    .filter((quote): quote is MarketIndexQuote => quote !== null);
}

export function mapMarketSnapshot(raw: RawMarketSnapshot | null | undefined): MarketSnapshot {
  const r = raw ?? {};
  const rows = Array.isArray(r.rows) ? r.rows.map((row) => mapMarketRow(row as RawMarketRow)) : [];
  const indices = mapMarketIndices(r.indices);
  const version = finiteText(r.version);
  /**
   * `version` is carried on the mapped snapshot only when the wire sent one;
   * the shared `MarketSnapshot` type has no such field (see
   * `MarketSnapshotWithVersion` below).
   */
  const withVersion = (snap: MarketSnapshot): MarketSnapshot =>
    version ? ({ ...snap, version } as MarketSnapshotWithVersion) : snap;
  return withVersion({
    asOf: finiteText(r.as_of),
    universe: finiteText(r.universe) ?? DEFAULT_MARKET_UNIVERSE,
    total: finiteNumber(r.total) ?? rows.length,
    updateMode: finiteText(r.update_mode) ?? "unknown",
    rows,
    stale: r.stale === true,
    ageSec: finiteNumber(r.age_sec),
    cached: r.cached === true,
    totalBeforeFilter: finiteNumber(r.total_before_filter),
    sectors: mapFacetSectors(r.sectors),
    capTierCounts: mapCapTierCounts(r.cap_tier_counts),
    // Passthrough for F11 lanes: kept only when the backend sent a record.
    aggregates: isRecord(r.aggregates) ? r.aggregates : null,
    // US index quotes stay beside the frame; an absent/non-array field is
    // omitted rather than materialised as an empty list.
    ...(indices !== undefined ? { indices } : {}),
  });
}

/**
 * A snapshot carrying the stream `version` (the shared `MarketSnapshot` type
 * has no version field; the hub/hook track it separately and `snapshotVersion()`
 * exposes it).
 */
export type MarketSnapshotWithVersion = MarketSnapshot & { version?: string | null };

/** Facet block on a stream frame; camelCase and wire spellings both accepted. */
export interface SnapshotFacets {
  sectors?: string[];
  capTierCounts?: Record<string, number>;
  cap_tier_counts?: Record<string, number>;
  totalBeforeFilter?: number | null;
  total_before_filter?: number | null;
}

/** SSE `snapshot_delta` frame: incremental row changes against `base_version`. */
export interface SnapshotDeltaFrame {
  version: string;
  sequence: number;
  base_version: string;
  as_of: string;
  total: number;
  upserts: MarketRow[];
  deletes: string[];
  aggregates: MarketAggregates | null;
  facets?: SnapshotFacets | null;
  universe?: string;
}

/** SSE `snapshot` (full) frame: a complete replacement frame. */
export interface SnapshotFullFrame {
  version: string;
  sequence: number;
  as_of: string;
  total: number;
  rows: MarketRow[];
  aggregates: MarketAggregates | null;
  facets?: SnapshotFacets | null;
  universe?: string;
}

function frameFacets(facets: SnapshotFacets | null | undefined) {
  if (!isRecord(facets)) return undefined;
  const capCounts =
    facets.capTierCounts !== undefined || facets.cap_tier_counts !== undefined
      ? mapCapTierCounts(facets.capTierCounts ?? facets.cap_tier_counts)
      : undefined;
  const totalBeforeFilter =
    facets.totalBeforeFilter !== undefined
      ? finiteNumber(facets.totalBeforeFilter)
      : facets.total_before_filter !== undefined
        ? finiteNumber(facets.total_before_filter)
        : undefined;
  return {
    sectors: facets.sectors !== undefined ? mapFacetSectors(facets.sectors) : undefined,
    capTierCounts: capCounts,
    totalBeforeFilter,
  };
}

/**
 * Pure delta merge: symbol-keyed upserts replace/append in place, deletes
 * remove, and rows the delta does not touch keep their object identity (so
 * downstream memos keyed on row identity stay valid). Aggregates, facets,
 * `asOf`, `total` and `version` are taken from the delta when present.
 */
export function mergeSnapshotDelta(
  prev: MarketSnapshot,
  delta: SnapshotDeltaFrame,
): MarketSnapshotWithVersion {
  const deletes = new Set(
    (Array.isArray(delta.deletes) ? delta.deletes : []).filter(
      (s): s is string => typeof s === "string" && s !== "",
    ),
  );
  const upsertBySymbol = new Map<string, MarketRow>();
  const upsertOrder: string[] = [];
  for (const row of Array.isArray(delta.upserts) ? delta.upserts : []) {
    if (!row || typeof row.symbol !== "string" || row.symbol === "") continue;
    if (!upsertBySymbol.has(row.symbol)) upsertOrder.push(row.symbol);
    upsertBySymbol.set(row.symbol, row);
  }
  const rows: MarketRow[] = [];
  const seen = new Set<string>();
  for (const row of prev.rows ?? []) {
    if (deletes.has(row.symbol)) continue;
    rows.push(upsertBySymbol.get(row.symbol) ?? row);
    seen.add(row.symbol);
  }
  for (const symbol of upsertOrder) {
    if (seen.has(symbol) || deletes.has(symbol)) continue;
    const row = upsertBySymbol.get(symbol);
    if (row) rows.push(row);
    seen.add(symbol);
  }
  const facets = frameFacets(delta.facets);
  return {
    ...prev,
    rows,
    total: finiteNumber(delta.total) ?? rows.length,
    asOf: finiteText(delta.as_of) ?? prev.asOf ?? null,
    aggregates: delta.aggregates !== undefined ? delta.aggregates : prev.aggregates,
    sectors: facets?.sectors !== undefined ? facets.sectors : prev.sectors,
    capTierCounts: facets?.capTierCounts ?? prev.capTierCounts,
    totalBeforeFilter:
      facets?.totalBeforeFilter !== undefined
        ? facets.totalBeforeFilter
        : prev.totalBeforeFilter,
    version: typeof delta.version === "string" && delta.version !== "" ? delta.version : null,
  };
}

/** Builds a snapshot from a full stream frame, falling back to `prev` for fields the frame omits. */
export function snapshotFromFullFrame(
  frame: SnapshotFullFrame,
  universe?: string,
  prev?: MarketSnapshot | null,
): MarketSnapshotWithVersion {
  const rows = Array.isArray(frame.rows) ? frame.rows : [];
  const facets = frameFacets(frame.facets);
  return {
    asOf: finiteText(frame.as_of) ?? prev?.asOf ?? null,
    universe: finiteText(frame.universe) ?? universe ?? prev?.universe ?? DEFAULT_MARKET_UNIVERSE,
    total: finiteNumber(frame.total) ?? rows.length,
    updateMode: prev?.updateMode ?? "streaming",
    rows,
    stale: false,
    ageSec: prev?.ageSec ?? null,
    cached: false,
    totalBeforeFilter:
      facets?.totalBeforeFilter !== undefined ? facets.totalBeforeFilter : prev?.totalBeforeFilter,
    sectors: facets?.sectors !== undefined ? facets.sectors : prev?.sectors,
    capTierCounts: facets?.capTierCounts ?? prev?.capTierCounts,
    aggregates:
      frame.aggregates !== undefined ? frame.aggregates : (prev?.aggregates ?? null),
    version: typeof frame.version === "string" && frame.version !== "" ? frame.version : null,
  };
}

/** Columnar wire version this client understands — anything else is an error. */
export const MARKET_COLUMNS_WIRE_FORMAT = "columns-v1";

interface RawColumnarSnapshot {
  format?: unknown;
  meta?: unknown;
  fields?: unknown;
  columns?: unknown;
}

function malformedColumnar(reason: string): Error {
  return new Error(`Malformed columnar market snapshot: ${reason}`);
}

/**
 * Rebuilds the row envelope from the opt-in columnar payload. The decoder is
 * the whole validation boundary: a bad field list or a ragged column must fail
 * loudly instead of yielding half-mapped rows (a short column would silently
 * shift every following value onto the wrong symbol).
 */
export function decodeColumnarSnapshot(payload: unknown): MarketSnapshot {
  if (!isRecord(payload)) {
    throw malformedColumnar("expected a JSON object");
  }
  const raw = payload as RawColumnarSnapshot;
  if (raw.format !== MARKET_COLUMNS_WIRE_FORMAT) {
    throw malformedColumnar(
      `unsupported format ${JSON.stringify(raw.format)} (expected "${MARKET_COLUMNS_WIRE_FORMAT}")`,
    );
  }
  if (!isRecord(raw.meta)) {
    throw malformedColumnar("meta must be an object");
  }
  if (!Array.isArray(raw.fields)) {
    throw malformedColumnar("fields must be an array");
  }
  if (!isRecord(raw.columns)) {
    throw malformedColumnar("columns must be an object");
  }
  if (raw.fields.length === 0) {
    if (Object.keys(raw.columns).length > 0) {
      throw malformedColumnar("columns must be empty when fields is empty");
    }
    return mapMarketSnapshot({ ...(raw.meta as RawMarketSnapshot), rows: [] });
  }

  const fields: string[] = [];
  const seen = new Set<string>();
  for (const field of raw.fields) {
    if (typeof field !== "string" || field.trim() === "") {
      throw malformedColumnar("fields must contain only non-empty strings");
    }
    if (seen.has(field)) throw malformedColumnar(`duplicate field "${field}"`);
    seen.add(field);
    fields.push(field);
  }

  const table = raw.columns;
  const columns: unknown[][] = [];
  let rowCount: number | null = null;
  for (const field of fields) {
    if (!Object.prototype.hasOwnProperty.call(table, field)) {
      throw malformedColumnar(`missing column "${field}"`);
    }
    const column = table[field];
    if (!Array.isArray(column)) {
      throw malformedColumnar(`column "${field}" must be an array`);
    }
    if (rowCount === null) {
      rowCount = column.length;
    } else if (column.length !== rowCount) {
      throw malformedColumnar(`column "${field}" has ${column.length} values, expected ${rowCount}`);
    }
    columns.push(column);
  }

  const rows: Record<string, unknown>[] = [];
  for (let i = 0; i < (rowCount ?? 0); i += 1) {
    const row: Record<string, unknown> = {};
    // Insertion order follows `fields`; the mapped row keeps its own fixed order.
    for (let f = 0; f < fields.length; f += 1) {
      row[fields[f]] = columns[f][i];
    }
    rows.push(row);
  }

  return mapMarketSnapshot({ ...(raw.meta as RawMarketSnapshot), rows });
}

function isColumnarPayload(payload: unknown): boolean {
  return isRecord(payload) && payload.format === MARKET_COLUMNS_WIRE_FORMAT;
}

function isPlainSnapshotPayload(payload: unknown): payload is RawMarketSnapshot {
  return isRecord(payload) && Array.isArray(payload.rows);
}

/** Prose error carried by a 200 body that is not a snapshot envelope. */
function snapshotPayloadMessage(payload: unknown, status: number): string {
  if (isRecord(payload)) {
    for (const key of ["detail", "message", "error"] as const) {
      const value = payload[key];
      if (typeof value === "string" && value.trim()) return value.trim();
    }
  }
  return `Market snapshot returned an invalid response (HTTP ${status})`;
}

/**
 * Last successful result per request URL, keyed by hash of the raw body.
 * Polls re-download the same multi-MB body while nothing changed; returning
 * the previous object (same reference) lets consumers' memos and Solid
 * signals see an unchanged identity instead of re-parsing and re-shaping
 * ~3,600 rows on every tick. The entry also carries the body's ETag so a
 * poll can revalidate conditionally and skip the download altogether (304).
 */
const MARKET_SNAPSHOT_PAYLOAD_CACHE_MAX = 8;
interface CachedSnapshotPayload {
  hash: number;
  length: number;
  result: MarketSnapshot;
  etag: string | null;
}
const snapshotPayloadCache = new Map<string, CachedSnapshotPayload>();

/** FNV-1a over the URL key and body — cheap enough per poll, never crypto. Length is stored beside it. */
function hashSnapshotText(cacheKey: string, text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < cacheKey.length; i += 1) {
    hash ^= cacheKey.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  hash ^= 0;
  hash = Math.imul(hash, 0x01000193);
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function cacheSnapshotPayload(
  cacheKey: string,
  hash: number,
  length: number,
  result: MarketSnapshot,
  etag: string | null,
): void {
  snapshotPayloadCache.delete(cacheKey);
  snapshotPayloadCache.set(cacheKey, { hash, length, result, etag });
  while (snapshotPayloadCache.size > MARKET_SNAPSHOT_PAYLOAD_CACHE_MAX) {
    const oldest = snapshotPayloadCache.keys().next().value;
    if (oldest === undefined) break;
    snapshotPayloadCache.delete(oldest);
  }
}

/** Re-marks an entry most-recently used (a 304 hit is still a use) and adopts a newer etag if one arrived. */
function touchSnapshotPayload(
  cacheKey: string,
  entry: CachedSnapshotPayload,
  etag: string | null,
): void {
  if (!snapshotPayloadCache.has(cacheKey)) return; // evicted mid-flight — do not resurrect
  snapshotPayloadCache.delete(cacheKey);
  snapshotPayloadCache.set(cacheKey, etag === entry.etag ? entry : { ...entry, etag });
}

/**
 * Merges our validator into the caller's init — normalized to a plain record,
 * which is the shape `fetchWithAuth` spreads before adding Authorization, so
 * it reaches the wire intact. A caller-supplied If-None-Match wins: it is
 * their condition to send. Signal and other init fields pass through untouched.
 */
function withIfNoneMatch(init: RequestInit | undefined, etag: string | null): RequestInit | undefined {
  if (!etag) return init;
  const record: Record<string, string> = {};
  const headers = init?.headers;
  if (headers instanceof Headers) {
    headers.forEach((value, key) => {
      record[key] = value;
    });
  } else if (Array.isArray(headers)) {
    for (const [key, value] of headers) record[key] = value;
  } else if (headers) {
    Object.assign(record, headers);
  }
  if (Object.keys(record).some((key) => key.toLowerCase() === "if-none-match")) return init;
  record["If-None-Match"] = etag;
  return { ...init, headers: record };
}

function responseHeader(response: Response, name: string): string | null {
  return response.headers?.get?.(name) ?? null;
}

export async function fetchMarketSnapshot(
  params: MarketSnapshotParams = {},
  init?: RequestInit,
): Promise<MarketSnapshot> {
  const url = buildMarketSnapshotUrl(params);
  // `force` is a bypass, not part of the identity: a forced refresh must update
  // the entry the next unforced poll reads.
  const cacheKey = params.force ? buildMarketSnapshotUrl({ ...params, force: false }) : url;
  // Captured before the await: a 304 below answers for this entry even if
  // other keys evicted it while the request was in flight. Force never revalidates.
  const cached = params.force ? undefined : snapshotPayloadCache.get(cacheKey);
  const response = await fetchWithAuth(url, withIfNoneMatch(init, cached?.etag ?? null));
  // Ordering: status first, body second (a Response body is single-use). 304
  // is not `ok`, so it must be checked before the !ok delegation, which reads
  // the body itself via apiErrorFromResponse.
  if (response.status === 304) {
    // Guard for a validator we did not send from this entry (caller-supplied
    // If-None-Match, or a middlebox): without a cached result there is nothing
    // honest to return, so fail typed instead of fabricating an empty snapshot.
    if (!cached) {
      throw new ApiError(
        "Market snapshot returned an invalid response (HTTP 304 with no cached snapshot)",
        304,
      );
    }
    touchSnapshotPayload(cacheKey, cached, cached.etag);
    return cached.result;
  }
  if (!response.ok) {
    throw await apiErrorFromResponse(response, `Market snapshot failed (HTTP ${response.status})`);
  }
  const etag = responseHeader(response, "ETag");
  const text = await response.text();
  const hash = hashSnapshotText(cacheKey, text);
  if (cached && cached.hash === hash && cached.length === text.length) {
    if (etag !== cached.etag) touchSnapshotPayload(cacheKey, cached, etag);
    return cached.result;
  }
  let payload: unknown;
  try {
    payload = JSON.parse(text) as unknown;
  } catch {
    // A truncated body or a proxy HTML page must surface as a typed API error,
    // never as a raw SyntaxError from JSON.parse.
    throw new ApiError(
      `Market snapshot response was not valid JSON (HTTP ${response.status})`,
      response.status,
    );
  }
  let result: MarketSnapshot;
  // A columnar body is decoded even when the caller did not ask for it — mapping
  // it as plain rows would yield an empty table.
  if (isColumnarPayload(payload)) {
    result = decodeColumnarSnapshot(payload);
  } else if (params.format === "columns" && !isPlainSnapshotPayload(payload)) {
    // A `format=columns` request may still be answered by a backend (or a mock)
    // that only speaks the plain envelope; that is the documented JSON fallback,
    // not a broken payload. Anything else routed here is left to the decoder so
    // it fails with the precise malformed-columnar reason.
    result = decodeColumnarSnapshot(payload);
  } else {
    // A 200 without either envelope used to map to an empty snapshot, so a proxy
    // error page or a truncated body rendered as "no rows for this universe".
    if (!isPlainSnapshotPayload(payload)) {
      throw new ApiError(snapshotPayloadMessage(payload, response.status), response.status);
    }
    result = mapMarketSnapshot(payload);
  }
  // Reached only on a fully-shaped success: errors and aborts never cache and
  // never evict the previous good entry for this key.
  cacheSnapshotPayload(cacheKey, hash, text.length, result, etag);
  return result;
}


/** The only snapshot fields the pattern dock needs for its live-price line. */
export interface MarketQuote {
  symbol: string;
  close: number | null;
  change: number | null;
}

/**
 * Trim symbols and dedupe case-insensitively (first occurrence wins, original
 * casing preserved). Empty/whitespace-only entries are dropped.
 */
function dedupeSymbols(symbols: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const s of symbols) {
    const sym = s.trim();
    if (!sym) continue;
    const key = sym.toUpperCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(sym);
  }
  return out;
}

/**
 * Fetch live quotes for a single batch (≤20 symbols) via the cached
 * snapshot's `symbols` filter.
 */
async function fetchQuotesBatch(symbols: string[], init?: RequestInit): Promise<MarketQuote[]> {
  const response = await fetchWithAuth(buildMarketSnapshotUrl({ symbols }), init);
  if (!response.ok) {
    const err: unknown = await response.json().catch(() => null);
    throw new Error(
      errorMessageFromBody(err, `Market quotes failed (HTTP ${response.status})`),
    );
  }
  const raw = (await response.json()) as RawMarketSnapshot;
  const rows = Array.isArray(raw.rows) ? raw.rows : [];
  return rows.map((row) => {
    const r = row as RawMarketRow;
    return {
      symbol: finiteText(r.symbol) ?? "",
      close: finiteNumber(r.close),
      change: finiteNumber(r.change),
    };
  });
}

/**
 * Fetch live quotes for a handful of symbols via the cached snapshot's
 * `symbols` filter. An empty list short-circuits to `[]` (no network call).
 *
 * The backend caps the `symbols` filter at 20, so a longer list is deduped,
 * chunked into batches of ≤20, fetched in parallel, and merged in input order.
 * A single symbol still makes exactly one request.
 */
export async function fetchQuotes(symbols: string[], init?: RequestInit): Promise<MarketQuote[]> {
  const clean = dedupeSymbols(symbols);
  if (clean.length === 0) return [];
  if (clean.length <= MARKET_SYMBOLS_MAX) return fetchQuotesBatch(clean, init);
  const batches: string[][] = [];
  for (let i = 0; i < clean.length; i += MARKET_SYMBOLS_MAX) {
    batches.push(clean.slice(i, i + MARKET_SYMBOLS_MAX));
  }
  // One failed batch must not reject the whole quote set: settle every batch,
  // merge the successes in input order, and only rethrow when every batch fails.
  const outcomes = await Promise.allSettled(
    batches.map((batch) => fetchQuotesBatch(batch, init)),
  );
  const merged: MarketQuote[] = [];
  const seen = new Set<string>();
  const failedBatches: number[] = [];
  let firstError: unknown;
  for (let i = 0; i < outcomes.length; i += 1) {
    const outcome = outcomes[i];
    if (outcome.status === "fulfilled") {
      for (const quote of outcome.value) {
        if (seen.has(quote.symbol)) continue;
        seen.add(quote.symbol);
        merged.push(quote);
      }
    } else {
      failedBatches.push(i);
      if (firstError === undefined) firstError = outcome.reason;
    }
  }
  if (merged.length === 0 && firstError !== undefined) {
    throw firstError;
  }
  // A partial set is returned on purpose, but the dropped symbols must not look
  // like a symbol with no quote: the dock would silently omit live prices.
  if (failedBatches.length > 0) {
    console.warn(
      `[api] Market quotes: ${failedBatches.length}/${batches.length} batches failed, returning ${merged.length}/${clean.length} symbols`,
      firstError,
    );
  }
  return merged;
}
