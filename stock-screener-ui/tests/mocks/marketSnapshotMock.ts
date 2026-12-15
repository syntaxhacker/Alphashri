/* Market snapshot mock helper (leaf module: imports only the fixture leaf
 * ./marketSnapshotFixture, ./routeHelper and the Playwright Page type, so
 * homeDeskFixtures can import it without importing apiResponses — breaking
 * the apiResponses ⇄ homeDeskFixtures cycle in both directions). */

import { mockMarketSnapshotResponse } from "./marketSnapshotFixture";
import { apiRoute } from "./routeHelper";

// Aggregates below mirror api/market_screen/snapshot.py compute_aggregates
// (pre-gate frame) so `recomputeAggregates` matches backend semantics.
type MockSnapshotAggRow = Record<string, unknown>;

const SNAPSHOT_AGG_MAD_SCALE = 1.4826;
const SNAPSHOT_AGG_IQR_SCALE = 1.349;
const SNAPSHOT_AGG_OUTLIER_SIGMAS = 4;
const SNAPSHOT_AGG_BREADTH_MIN_COVERAGE = 0.8;
const SNAPSHOT_AGG_SECTOR_PERIOD_EXTENT_FLOOR = 0.5;
const SNAPSHOT_AGG_UNCLASSIFIED_SECTOR = "Unclassified";

function mockSnapshotAggFiniteNum(value: unknown): number | null {
  if (typeof value === "boolean" || value == null) return null;
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

function mockSnapshotAggIsRow(value: unknown): value is MockSnapshotAggRow {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function mockSnapshotAggMedianOf(values: readonly number[]): number | null {
  if (values.length === 0) return null;
  const ordered = [...values].sort((a, b) => a - b);
  const mid = Math.floor(ordered.length / 2);
  if (ordered.length % 2 === 0) return ((ordered[mid - 1] ?? 0) + (ordered[mid] ?? 0)) / 2;
  return ordered[mid] ?? null;
}

function mockSnapshotAggMedianField(rows: readonly MockSnapshotAggRow[], field: string): number | null {
  const values: number[] = [];
  for (const row of rows) {
    const value = mockSnapshotAggFiniteNum(row[field]);
    if (value !== null) values.push(value);
  }
  return mockSnapshotAggMedianOf(values);
}

function mockSnapshotAggRound4(value: number): number {
  const rounded = Math.floor(value * 10000 + 0.5) / 10000;
  return rounded === 0 ? 0 : rounded;
}

function mockSnapshotAggCompareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function mockSnapshotAggPercentileSorted(sortedValues: readonly number[], p: number): number {
  if (sortedValues.length === 0) return Number.NaN;
  if (sortedValues.length === 1) return sortedValues[0] ?? Number.NaN;
  const at = (p / 100) * (sortedValues.length - 1);
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  const loValue = sortedValues[lo] ?? Number.NaN;
  const hiValue = sortedValues[hi] ?? Number.NaN;
  if (lo === hi) return loValue;
  return loValue + (at - lo) * (hiValue - loValue);
}

function mockSnapshotAggRobustColorBounds(
  values: readonly number[],
  signed: boolean,
): [number, number] {
  const finite = values.filter((value) => Number.isFinite(value));
  if (finite.length === 0) return [-Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];
  const sortedValues = [...finite].sort((a, b) => a - b);
  const center = mockSnapshotAggPercentileSorted(sortedValues, 50);
  const deviations = sortedValues.map((value) => Math.abs(value - center)).sort((a, b) => a - b);
  let spread = SNAPSHOT_AGG_MAD_SCALE * mockSnapshotAggPercentileSorted(deviations, 50);
  if (!(spread > 0)) {
    spread =
      (mockSnapshotAggPercentileSorted(sortedValues, 75) -
        mockSnapshotAggPercentileSorted(sortedValues, 25)) /
      SNAPSHOT_AGG_IQR_SCALE;
  }
  if (!(spread > 0)) {
    spread =
      ((sortedValues[sortedValues.length - 1] ?? 0) - (sortedValues[0] ?? 0)) /
      (2 * SNAPSHOT_AGG_OUTLIER_SIGMAS);
  }
  if (!(spread > 0)) return [-Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];
  const half = SNAPSHOT_AGG_OUTLIER_SIGMAS * spread;
  if (signed) {
    const extent = Math.max(Math.abs(center - half), Math.abs(center + half), 0.01);
    return [-extent, extent];
  }
  return [center - half, center + half];
}

function mockSnapshotAggColorDomain(values: readonly number[], signed: boolean) {
  const finite = values.filter((value) => Number.isFinite(value));
  if (finite.length === 0) return { min: 0, max: 1, clamped_low: false, clamped_high: false };
  let rawMin = finite[0] ?? 0;
  let rawMax = finite[0] ?? 0;
  for (const value of finite) {
    if (value < rawMin) rawMin = value;
    if (value > rawMax) rawMax = value;
  }
  const [boundsLow, boundsHigh] = mockSnapshotAggRobustColorBounds(finite, signed);
  if (signed) {
    const rawExtent = Math.max(Math.abs(rawMin), Math.abs(rawMax), 0.01);
    const extent = Math.min(rawExtent, boundsHigh);
    let domainMin = Math.max(rawMin, -extent);
    let domainMax = Math.min(rawMax, extent);
    if (domainMin === domainMax) {
      const pad = Math.max(Math.abs(domainMin) * 0.05, 0.01);
      domainMin -= pad;
      domainMax += pad;
    }
    return {
      min: domainMin,
      max: domainMax,
      clamped_low: domainMin > rawMin,
      clamped_high: domainMax < rawMax,
    };
  }
  let domainMin = Math.max(rawMin, boundsLow);
  let domainMax = Math.max(domainMin, Math.min(rawMax, boundsHigh));
  if (domainMin === domainMax) {
    const pad = Math.max(Math.abs(domainMin) * 0.05, 0.01);
    domainMin -= pad;
    domainMax += pad;
  }
  return {
    min: domainMin,
    max: domainMax,
    clamped_low: domainMin > rawMin,
    clamped_high: domainMax < rawMax,
  };
}

function mockSnapshotAggRowsBySector(
  rows: readonly MockSnapshotAggRow[],
): Map<string, MockSnapshotAggRow[]> {
  const groups = new Map<string, MockSnapshotAggRow[]>();
  for (const row of rows) {
    if (!mockSnapshotAggIsRow(row)) continue;
    const sector = typeof row.sector === "string" ? row.sector.trim() : "";
    if (!sector) continue;
    const group = groups.get(sector);
    if (group) group.push(row);
    else groups.set(sector, [row]);
  }
  return groups;
}

function mockSnapshotAggSectorPeriod(rows: readonly MockSnapshotAggRow[]) {
  const result: Array<{
    sector: string;
    n: number;
    cells: Array<{ period: string; median: number | null; n: number }>;
  }> = [];
  for (const [sector, group] of mockSnapshotAggRowsBySector(rows)) {
    const cells = (
      [
        ["1D", "change"],
        ["1W", "perf_w"],
        ["1M", "perf_1m"],
      ] as const
    ).map(([period, field]) => {
      const values: number[] = [];
      for (const row of group) {
        const value = mockSnapshotAggFiniteNum(row[field]);
        if (value !== null) values.push(value);
      }
      return { period, median: mockSnapshotAggMedianOf(values), n: values.length };
    });
    result.push({ sector, n: group.length, cells });
  }
  result.sort((a, b) => {
    const aMedian = a.cells[0]?.median ?? null;
    const bMedian = b.cells[0]?.median ?? null;
    if ((aMedian === null) !== (bMedian === null)) return aMedian === null ? 1 : -1;
    const byMedian = -((aMedian ?? 0) - (bMedian ?? 0));
    if (byMedian !== 0) return byMedian;
    return mockSnapshotAggCompareText(a.sector, b.sector);
  });
  let extent = SNAPSHOT_AGG_SECTOR_PERIOD_EXTENT_FLOOR;
  for (const item of result) {
    for (const cell of item.cells) {
      if (cell.median !== null) extent = Math.max(extent, Math.abs(cell.median));
    }
  }
  return { extent, rows: result };
}

function mockSnapshotAggSectorFlow(rows: readonly MockSnapshotAggRow[]) {
  const groups = new Map<string, MockSnapshotAggRow[]>();
  for (const row of rows) {
    if (!mockSnapshotAggIsRow(row)) continue;
    if (mockSnapshotAggFiniteNum(row.change) === null) continue;
    const rawSector = typeof row.sector === "string" ? row.sector.trim() : "";
    const sector = rawSector || SNAPSHOT_AGG_UNCLASSIFIED_SECTOR;
    const group = groups.get(sector);
    if (group) group.push(row);
    else groups.set(sector, [row]);
  }
  const result = [...groups.entries()].map(([sector, members]) => {
    let turnover = 0;
    let signedTurnover = 0;
    let positiveTurnover = 0;
    let negativeTurnover = 0;
    let missingTurnover = 0;
    let advances = 0;
    let declines = 0;
    for (const row of members) {
      const change = mockSnapshotAggFiniteNum(row.change) ?? 0;
      let traded = mockSnapshotAggFiniteNum(row.value_traded);
      if (traded === null) {
        const volume = mockSnapshotAggFiniteNum(row.volume);
        const close = mockSnapshotAggFiniteNum(row.close);
        if (volume !== null && close !== null) traded = volume * close;
      }
      if (traded !== null && Number.isFinite(traded)) {
        turnover += traded;
        signedTurnover += traded * (change > 0 ? 1 : change < 0 ? -1 : 0);
        if (change > 0) positiveTurnover += traded;
        else if (change < 0) negativeTurnover += traded;
      } else {
        missingTurnover += 1;
      }
      if (change > 0) advances += 1;
      else if (change < 0) declines += 1;
    }
    const medianChange = mockSnapshotAggMedianField(members, "change");
    return {
      sector,
      members: members.length,
      turnover,
      signed_turnover: signedTurnover,
      positive_turnover: positiveTurnover,
      negative_turnover: negativeTurnover,
      median_change: medianChange,
      // Fixture-shape alias; flow readers use either name for the median.
      change: medianChange,
      advances,
      declines,
      missing_turnover: missingTurnover,
    };
  });
  result.sort(
    (a, b) => b.turnover - a.turnover || mockSnapshotAggCompareText(a.sector, b.sector),
  );
  return result;
}

function mockSnapshotAggSector52w(rows: readonly MockSnapshotAggRow[]) {
  const result: Array<{
    sector: string;
    n: number;
    near_high_pct: number;
    near_low_pct: number;
    median_change: number | null;
  }> = [];
  for (const [sector, group] of mockSnapshotAggRowsBySector(rows)) {
    const cohort = group.filter(
      (row) => mockSnapshotAggFiniteNum(row.to_52w_high_pct) !== null,
    );
    if (cohort.length === 0) continue;
    const n = cohort.length;
    const nearHigh = cohort.filter(
      (row) => (mockSnapshotAggFiniteNum(row.to_52w_high_pct) ?? 0) >= -5,
    ).length;
    const nearLow = cohort.filter((row) => {
      const value = mockSnapshotAggFiniteNum(row.from_52w_low_pct);
      return value !== null && value <= 10;
    }).length;
    result.push({
      sector,
      n,
      near_high_pct: (nearHigh / n) * 100,
      near_low_pct: (nearLow / n) * 100,
      median_change: mockSnapshotAggMedianField(group, "change"),
    });
  }
  result.sort(
    (a, b) =>
      b.near_high_pct - a.near_high_pct || mockSnapshotAggCompareText(a.sector, b.sector),
  );
  return result;
}

function mockSnapshotAggCoverage(covered: number, total: number) {
  const ratio = total > 0 ? covered / total : 0;
  return { covered, total, ratio, reliable: total > 0 && ratio >= SNAPSHOT_AGG_BREADTH_MIN_COVERAGE };
}

function mockSnapshotAggBreadth(rows: readonly MockSnapshotAggRow[]) {
  const snapshot = rows.filter(mockSnapshotAggIsRow);
  const eligible = snapshot.filter((row) => !row.etf);
  const total = eligible.length;
  const changes: number[] = [];
  let advances = 0;
  let declines = 0;
  let high52Covered = 0;
  let low52Covered = 0;
  let newHighs = 0;
  let newLows = 0;
  let volumeCovered = 0;
  let upVolumeCount = 0;
  let downVolumeCount = 0;
  for (const row of eligible) {
    const change = mockSnapshotAggFiniteNum(row.change);
    if (change !== null) {
      changes.push(change);
      if (change > 0) advances += 1;
      else if (change < 0) declines += 1;
    }
    const high52 = mockSnapshotAggFiniteNum(row.high_52w);
    const low52 = mockSnapshotAggFiniteNum(row.low_52w);
    const close = mockSnapshotAggFiniteNum(row.close);
    const inverted = high52 !== null && low52 !== null && high52 <= low52;
    const rawHigh = !inverted && close !== null && high52 !== null && high52 > 0;
    const rawLow = !inverted && close !== null && low52 !== null && low52 > 0;
    const toHigh = mockSnapshotAggFiniteNum(row.to_52w_high_pct);
    const fromLow = mockSnapshotAggFiniteNum(row.from_52w_low_pct);
    // Session-touch NH/NL (mirrors snapshot.py _breadth): when the row
    // carries day extremes they decide; the close/gap rule is the fallback.
    const dayHigh = mockSnapshotAggFiniteNum(row.high);
    const dayLow = mockSnapshotAggFiniteNum(row.low);
    if (rawHigh || toHigh !== null) {
      high52Covered += 1;
      if (!inverted && dayHigh !== null) {
        if (high52 !== null && dayHigh >= high52) {
          newHighs += 1;
        }
      } else if ((rawHigh && close !== null && high52 !== null && close >= high52) || (toHigh !== null && toHigh >= 0)) {
        newHighs += 1;
      }
    }
    if (rawLow || fromLow !== null) {
      low52Covered += 1;
      if (!inverted && dayLow !== null) {
        if (low52 !== null && dayLow <= low52) {
          newLows += 1;
        }
      } else if ((rawLow && close !== null && low52 !== null && close <= low52) || (fromLow !== null && fromLow <= 0)) {
        newLows += 1;
      }
    }
    const volume = mockSnapshotAggFiniteNum(row.volume);
    const avgVolume = mockSnapshotAggFiniteNum(row.avg_volume);
    if (volume !== null && avgVolume !== null) {
      volumeCovered += 1;
      if (change !== null && volume >= avgVolume) {
        if (change > 0) upVolumeCount += 1;
        else if (change < 0) downVolumeCount += 1;
      }
    }
  }
  const changeCoverage = mockSnapshotAggCoverage(
    eligible.filter((row) => mockSnapshotAggFiniteNum(row.change) !== null).length,
    total,
  );
  const high52Coverage = mockSnapshotAggCoverage(high52Covered, total);
  const low52Coverage = mockSnapshotAggCoverage(low52Covered, total);
  const volumeCoverage = mockSnapshotAggCoverage(volumeCovered, total);
  const changeReliable = changeCoverage.reliable;
  const medianChange = mockSnapshotAggMedianOf(changes);
  const changeSum = changes.reduce((sum, value) => sum + value, 0);
  return {
    total,
    loaded_rows: snapshot.length,
    etfs_excluded: snapshot.length - total,
    advances: total === 0 ? 0 : changeReliable ? advances : null,
    declines: total === 0 ? 0 : changeReliable ? declines : null,
    unchanged: total === 0 ? 0 : changeReliable ? total - advances - declines : null,
    change_coverage: changeCoverage,
    new_highs: high52Coverage.reliable ? newHighs : null,
    new_lows: low52Coverage.reliable ? newLows : null,
    high52_coverage: high52Coverage,
    low52_coverage: low52Coverage,
    avg_change: changeReliable && changes.length > 0 ? mockSnapshotAggRound4(changeSum / changes.length) : null,
    median_change: changeReliable && medianChange !== null ? mockSnapshotAggRound4(medianChange) : null,
    up_volume_count: volumeCoverage.reliable ? upVolumeCount : null,
    down_volume_count: volumeCoverage.reliable ? downVolumeCount : null,
    volume_coverage: volumeCoverage,
  };
}

function mockSnapshotAggTreemapMcap(row: MockSnapshotAggRow): number | null {
  const usdB = mockSnapshotAggFiniteNum(row.marketCapUsdB);
  if (row.currency === "USD") return usdB !== null ? usdB * 1e9 : null;
  const cr = mockSnapshotAggFiniteNum(row.market_cap_cr);
  if (cr !== null) return cr * 1e7;
  return usdB !== null ? usdB * 1e9 : null;
}

function computeMockSnapshotAggregates(rows: readonly unknown[]) {
  const rowList = rows.filter(mockSnapshotAggIsRow);
  const metrics: ReadonlyArray<readonly [string, string | null, boolean]> = [
    ["change_pct", "change", true],
    ["relative_volume", "relative_volume", false],
    ["rsi", "rsi", false],
    ["pos_52w", "pos_52w", false],
    ["market_cap", null, false],
    ["adx", "adx", false],
    ["perf_w", "perf_w", true],
    ["perf_1m", "perf_1m", true],
    ["pe_ratio", "pe_ratio", false],
    ["pb_ratio", "pb_ratio", false],
    ["roe", "roe", false],
    ["dividend_yield", "dividend_yield", false],
  ];
  const colorDomains: Record<string, ReturnType<typeof mockSnapshotAggColorDomain>> = {};
  for (const [metric, field, signed] of metrics) {
    const values: number[] = [];
    for (const row of rowList) {
      const value = field === null ? mockSnapshotAggTreemapMcap(row) : mockSnapshotAggFiniteNum(row[field]);
      if (value !== null) values.push(value);
    }
    colorDomains[metric] = mockSnapshotAggColorDomain(values, signed);
  }
  return {
    color_domains: colorDomains,
    sector_period: mockSnapshotAggSectorPeriod(rowList),
    sector_flow: mockSnapshotAggSectorFlow(rowList),
    sector_52w: mockSnapshotAggSector52w(rowList),
    breadth: mockSnapshotAggBreadth(rowList),
  };
}

export interface MarketSnapshotMockOptions {
  /**
   * Rows served instead of the fixture rows. Filter params apply to these
   * rows; `total` follows the filtered count and `total_before_filter`
   * defaults to this array's length. Facets/aggregates are NOT recomputed
   * from `rows` by default — they stay at base-fixture values unless the
   * caller passes `sectors`/`capTierCounts`/`aggregates` overrides (or
   * `recomputeFacets`/`recomputeAggregates: true`, see below).
   */
  rows?: unknown[];
  /** Fulfillment status (default 200). The snapshot body is served unchanged. */
  status?: number;
  /** Finite positive delay awaited before fulfilling (delay/block variants). */
  delayMs?: number;
  /** `total_before_filter` override; defaults to the effective row count when rows are overridden. */
  totalBeforeFilter?: number;
  /** `sectors` facet override; wins over `recomputeFacets` and the base fixture. */
  sectors?: string[];
  /** `cap_tier_counts` facet override; wins over `recomputeFacets` and the base fixture. */
  capTierCounts?: Record<string, number>;
  /**
   * `aggregates` block override (`undefined` keeps the base fixture block,
   * or the `recomputeAggregates` result when that option is on). Explicit
   * value always wins over recomputation.
   */
  aggregates?: unknown;
  /** Raw fulfill body: when not `undefined`, short-circuits after gate/delay — `JSON.stringify(body)` is sent verbatim, skipping filtering/envelope/recompute (`status` still applies; explicit `null` fulfills `"null"`). */
  body?: unknown;
  /** Promise awaited before fulfilling (held-gate variants), before `delayMs` when both are supplied. */
  gate?: Promise<unknown>;
  /**
   * Per-universe rows selected by the `?universe=` param (e.g. `us` -> USD
   * rows). A matching entry wins over `rows` for that request and the
   * response `universe` echoes the param; a miss falls back to `rows`, then
   * the base fixture.
   */
  universeRows?: Record<string, unknown[]>;
  /**
   * When true, `sectors`/`cap_tier_counts` are recomputed from the effective
   * pre-filter rows (sorted unique sectors; non-empty string cap tiers only).
   * Explicit `sectors`/`capTierCounts` still win.
   */
  recomputeFacets?: boolean;
  /** Envelope `as_of` override (evidence specs pin a fixed timestamp). */
  asOf?: string;
  /** Envelope `update_mode` override (e.g. `"intraday"` vs fixture `"streaming"`). */
  updateMode?: string;
  /** Called with the request URL for every snapshot request, before gate/delay/filtering. Default no-op. */
  onRequest?: (url: URL) => void;
  /**
   * When true, aggregates are computed from the effective pre-filter rows
   * (after `rows`/`universeRows` selection), mirroring backend
   * `compute_aggregates`: robust `color_domains` (12 metrics, treemap-scaled
   * market cap), `sector_period`, `sector_flow`, `sector_52w`, `breadth`.
   * Explicit `aggregates` still wins.
   */
  recomputeAggregates?: boolean;
}

/**
 * Serves the static snapshot unchanged unless the request carries snapshot
 * filter params (`buildSnapshotFilterParams` wire names), in which case the
 * supported filters apply with AND semantics and `total_before_filter`,
 * facets and aggregates stay at their full-fixture values. Non-filter params
 * (`universe`/`limit`/`force`/`format`) never trigger filtering.
 *
 * With no `options` this is byte-identical to the historical behaviour.
 * Option precedence: explicit facet/aggregate/`totalBeforeFilter` overrides
 * win over `recomputeFacets`/`recomputeAggregates` and over row-derived
 * defaults; `universeRows[universe]` wins over `rows`, which wins over the
 * fixture. Per request: `onRequest` fires first, then `gate`, then `delayMs`;
 * a raw `body` option then short-circuits to fulfill verbatim, skipping all
 * filtering/envelope/recompute work below.
 */
export async function setupMarketSnapshotMocks(
  page: import("@playwright/test").Page,
  options?: MarketSnapshotMockOptions,
) {
  await page.route(apiRoute("market/snapshot"), async (route) => {
    const requestUrl = new URL(route.request().url());
    options?.onRequest?.(requestUrl);
    if (options?.gate !== undefined) {
      await options.gate;
    }
    if (options?.delayMs !== undefined && Number.isFinite(options.delayMs) && options.delayMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, options.delayMs));
    }
    if (options?.body !== undefined) {
      await route.fulfill({
        status: options?.status ?? 200,
        contentType: "application/json",
        body: JSON.stringify(options.body),
      });
      return;
    }
    const params = requestUrl.searchParams;
    const list = (key: string): string[] =>
      (params.get(key)?.split(",") ?? []).map((s) => s.trim()).filter(Boolean);
    const num = (key: string): number | undefined => {
      const raw = params.get(key);
      if (raw == null || raw.trim() === "") return undefined;
      const value = Number(raw);
      return Number.isFinite(value) ? value : undefined;
    };
    const inRange = (value: number | null, lo?: number, hi?: number): boolean => {
      if (lo === undefined && hi === undefined) return true;
      if (value == null || !Number.isFinite(value)) return false;
      return (lo === undefined || value >= lo) && (hi === undefined || value <= hi);
    };
    const capTiers = list("cap_tiers").map((s) => s.toLowerCase());
    const sectors = list("sectors");
    const symbols = list("symbols").map((s) => s.toUpperCase());
    const q = (params.get("q") ?? "").trim().toLowerCase();
    const boundKeys = [
      "price_min", "price_max", "change_min", "change_max", "mcap_min", "mcap_max",
      "rsi_min", "rsi_max", "relvol_min", "relvol_max", "to_52w_high_min", "to_52w_high_max",
      "from_52w_low_min", "from_52w_low_max", "volume_min", "value_traded_min",
      "pe_max", "pb_max", "roe_min", "div_yield_min",
    ];
    const hasFilters =
      capTiers.length > 0 ||
      sectors.length > 0 ||
      symbols.length > 0 ||
      q !== "" ||
      boundKeys.some((key) => num(key) !== undefined) ||
      params.get("above_sma20") === "true" ||
      params.get("above_sma50") === "true" ||
      params.get("above_sma200") === "true" ||
      params.get("fno_only") === "true";
    const universe = params.get("universe");
    const universeRowsForRequest =
      universe == null ? undefined : options?.universeRows?.[universe];
    // Override rows are treated as snapshot-shaped for filtering; missing
    // numeric fields fall through `inRange` (no bound -> pass, bound -> fail).
    const sourceRows = (universeRowsForRequest ??
      options?.rows ??
      mockMarketSnapshotResponse.rows) as unknown as typeof mockMarketSnapshotResponse.rows;
    const hasRowOverride = universeRowsForRequest !== undefined || options?.rows !== undefined;
    const rows = hasFilters
      ? sourceRows.filter(
          (row) =>
            (q === "" ||
              `${String(row.symbol ?? "")} ${String(row.name ?? "")} ${String(row.sector ?? "")}`
                .toLowerCase()
                .includes(q)) &&
            (capTiers.length === 0 || capTiers.includes(String(row.cap_tier ?? "").toLowerCase())) &&
            (sectors.length === 0 || sectors.includes(row.sector)) &&
            (symbols.length === 0 || symbols.includes(String(row.symbol ?? "").toUpperCase())) &&
            inRange(row.close, num("price_min"), num("price_max")) &&
            inRange(row.change, num("change_min"), num("change_max")) &&
            inRange(row.market_cap_cr, num("mcap_min"), num("mcap_max")) &&
            inRange(row.rsi, num("rsi_min"), num("rsi_max")) &&
            inRange(row.relative_volume, num("relvol_min"), num("relvol_max")) &&
            inRange(row.to_52w_high_pct, num("to_52w_high_min"), num("to_52w_high_max")) &&
            inRange(row.from_52w_low_pct, num("from_52w_low_min"), num("from_52w_low_max")) &&
            inRange(row.volume, num("volume_min")) &&
            inRange(row.value_traded, num("value_traded_min")) &&
            inRange(row.pe_ratio, undefined, num("pe_max")) &&
            inRange(row.pb_ratio, undefined, num("pb_max")) &&
            inRange(row.roe, num("roe_min")) &&
            inRange(row.dividend_yield, num("div_yield_min")) &&
            (params.get("above_sma20") !== "true" || row.above_sma20) &&
            (params.get("above_sma50") !== "true" || row.above_sma50) &&
            (params.get("above_sma200") !== "true" || row.above_sma200) &&
            (params.get("fno_only") !== "true" || row.fno),
        )
      : sourceRows;
    const recomputedSectors =
      options?.recomputeFacets === true && options.sectors === undefined
        ? [
            ...new Set(
              sourceRows
                .map((row) => row.sector)
                .filter((sector) => typeof sector === "string" && sector.trim() !== ""),
            ),
          ].sort((a, b) => a.localeCompare(b))
        : undefined;
    const recomputedCapTierCounts =
      options?.recomputeFacets === true && options.capTierCounts === undefined
        ? sourceRows.reduce<Record<string, number>>((acc, row) => {
            if (typeof row.cap_tier === "string" && row.cap_tier !== "") {
              acc[row.cap_tier] = (acc[row.cap_tier] ?? 0) + 1;
            }
            return acc;
          }, {})
        : undefined;
    const recomputedAggregates =
      options?.recomputeAggregates === true && options.aggregates === undefined
        ? computeMockSnapshotAggregates(sourceRows)
        : undefined;
    const hasBodyOverride =
      hasRowOverride ||
      options?.totalBeforeFilter !== undefined ||
      options?.sectors !== undefined ||
      options?.capTierCounts !== undefined ||
      options?.aggregates !== undefined ||
      options?.recomputeFacets === true ||
      options?.asOf !== undefined ||
      options?.updateMode !== undefined ||
      options?.recomputeAggregates === true;
    const body =
      hasFilters || hasBodyOverride
        ? {
            ...mockMarketSnapshotResponse,
            ...(universeRowsForRequest !== undefined && universe != null ? { universe } : {}),
            ...(options?.asOf !== undefined ? { as_of: options.asOf } : {}),
            ...(options?.updateMode !== undefined ? { update_mode: options.updateMode } : {}),
            total: hasFilters || hasRowOverride ? rows.length : mockMarketSnapshotResponse.total,
            total_before_filter:
              options?.totalBeforeFilter ??
              (hasRowOverride ? sourceRows.length : mockMarketSnapshotResponse.total_before_filter),
            sectors: options?.sectors ?? recomputedSectors ?? mockMarketSnapshotResponse.sectors,
            cap_tier_counts:
              options?.capTierCounts ??
              recomputedCapTierCounts ??
              mockMarketSnapshotResponse.cap_tier_counts,
            aggregates:
              options?.aggregates === undefined
                ? (recomputedAggregates ?? mockMarketSnapshotResponse.aggregates)
                : options.aggregates,
            rows,
          }
        : mockMarketSnapshotResponse;
    await route.fulfill({
      status: options?.status ?? 200,
      contentType: "application/json",
      body: JSON.stringify(body),
    });
  });
}
