import type { HeatmapStock } from "@/api/heatmap";
import type { RotationRow } from "@/types/rotation";
import type { SectorCorrelationSector, SectorItem } from "@/types/sector";
import type {
  SectorHistoryPersistence,
  SectorHistoryPersistenceBand,
  SectorHistoryPersistenceBandTransition,
  SectorHistoryRisk,
  SectorHistorySeasonality,
  SectorHistorySeries,
} from "@/types/sectorHistory";
import type { InternalStockMover, SectorAlert } from "@/components/sector/sectorUtils";

/** Frozen session label shared by every sector story — no feed, no clock. */
export const SECTOR_SNAPSHOT_LABEL = "frozen NSE snapshot · 2026-11-20 15:30 IST";

/**
 * Six sector rows spanning positive/negative change, Strong/Neutral/Weak ADX
 * bands, and both top-mover spellings the table parses ("SYM(+1.20%)" and the
 * plain comma list on Utilities).
 */
export const SECTOR_ITEMS: SectorItem[] = [
  {
    sector: "Finance",
    avg_change: 1.86,
    stock_count: 42,
    advances: 28,
    declines: 14,
    avg_rsi: 61.4,
    avg_adx: 29.5,
    top_movers: "HDFCBANK(+0.42%) ICICIBANK(+1.86%)",
  },
  {
    sector: "Technology Services",
    avg_change: -0.86,
    stock_count: 38,
    advances: 12,
    declines: 26,
    avg_rsi: 47.2,
    avg_adx: 18.3,
    top_movers: "TCS(-0.86%) INFY(-1.12%)",
  },
  {
    sector: "Energy Minerals",
    avg_change: 1.24,
    stock_count: 24,
    advances: 16,
    declines: 8,
    avg_rsi: 58.9,
    avg_adx: 26.8,
    top_movers: "RELIANCE(+1.24%)",
  },
  {
    sector: "Health Technology",
    avg_change: 2.12,
    stock_count: 19,
    advances: 15,
    declines: 4,
    avg_rsi: 66.1,
    avg_adx: 32.4,
    top_movers: "SUNPHARMA(+2.12%)",
  },
  {
    sector: "Consumer Non-Durables",
    avg_change: -0.34,
    stock_count: 21,
    advances: 8,
    declines: 13,
    avg_rsi: 44.8,
    avg_adx: 12.6,
    top_movers: "HINDUNILVR(-0.34%) ITC(+0.92%)",
  },
  {
    sector: "Utilities",
    avg_change: 0.44,
    stock_count: 12,
    advances: 7,
    declines: 5,
    avg_rsi: 52.3,
    avg_adx: 20.1,
    top_movers: "NTPC, TATAPOWER",
  },
];

/** Sector-filter options for the heatmap controls, in fixture order. */
export const SECTOR_FILTER_OPTIONS = SECTOR_ITEMS.map((sector) => ({
  value: sector.sector,
  label: sector.sector,
}));

/** Stock-layer rows coloured by `change_pct`; sector names match SECTOR_ITEMS. */
export const HEATMAP_STOCKS: HeatmapStock[] = [
  {
    symbol: "RELIANCE",
    name: "Reliance Industries",
    sector: "Energy Minerals",
    market_cap: 1_934_000,
    pe_ratio: 24.8,
    pb_ratio: 2.6,
    dividend_yield: 0.7,
    perf_1y: 18.4,
    roe: 9.6,
    high_52w: 1520,
    low_52w: 1120.5,
    price: 1428.6,
    change_pct: 1.24,
  },
  {
    symbol: "HDFCBANK",
    name: "HDFC Bank",
    sector: "Finance",
    market_cap: 1_284_000,
    pe_ratio: 18.6,
    pb_ratio: 2.4,
    dividend_yield: 1.1,
    perf_1y: 6.2,
    roe: 16.2,
    high_52w: 1742,
    low_52w: 1480.2,
    price: 1682.35,
    change_pct: 0.42,
  },
  {
    symbol: "ICICIBANK",
    name: "ICICI Bank",
    sector: "Finance",
    market_cap: 958_000,
    pe_ratio: 16.8,
    pb_ratio: 2.9,
    dividend_yield: 0.8,
    perf_1y: 14.6,
    roe: 18.4,
    high_52w: 1362,
    low_52w: 1012.4,
    price: 1345.8,
    change_pct: 1.86,
  },
  {
    symbol: "SBIN",
    name: "State Bank of India",
    sector: "Finance",
    market_cap: 752_000,
    pe_ratio: 11.2,
    pb_ratio: 1.6,
    dividend_yield: 1.7,
    perf_1y: 11.8,
    roe: 14.8,
    high_52w: 920,
    low_52w: 684.5,
    price: 842.15,
    change_pct: 0.68,
  },
  {
    symbol: "TCS",
    name: "Tata Consultancy Services",
    sector: "Technology Services",
    market_cap: 1_502_000,
    pe_ratio: 22.4,
    pb_ratio: 8.1,
    dividend_yield: 1.3,
    perf_1y: -4.2,
    roe: 28.6,
    high_52w: 4560,
    low_52w: 3450,
    price: 4128.7,
    change_pct: -0.86,
  },
  {
    symbol: "INFY",
    name: "Infosys",
    sector: "Electronic Technology",
    market_cap: 778_000,
    pe_ratio: 20.2,
    pb_ratio: 5.4,
    dividend_yield: 2.1,
    perf_1y: -7.6,
    roe: 27.8,
    high_52w: 2120,
    low_52w: 1618.6,
    price: 1876.25,
    change_pct: -1.12,
  },
  {
    symbol: "SUNPHARMA",
    name: "Sun Pharmaceutical Industries",
    sector: "Health Technology",
    market_cap: 438_000,
    pe_ratio: 34.2,
    pb_ratio: 4.2,
    dividend_yield: 0.9,
    perf_1y: 22.8,
    roe: 17.6,
    high_52w: 1842,
    low_52w: 1382,
    price: 1824.4,
    change_pct: 2.12,
  },
  {
    symbol: "NTPC",
    name: "NTPC",
    sector: "Utilities",
    market_cap: 319_000,
    pe_ratio: 12.8,
    pb_ratio: 1.4,
    dividend_yield: 3.1,
    perf_1y: 8.4,
    roe: 12.8,
    high_52w: 356,
    low_52w: 286.4,
    price: 328.65,
    change_pct: 0.44,
  },
];

/** Consecutive-poll sector alerts: two surges framing one drop. */
export const SECTOR_ALERTS: SectorAlert[] = [
  { timestamp: "10:30:00", sector: "Finance", direction: "SURGING", delta: 0.42 },
  { timestamp: "10:31:00", sector: "Technology Services", direction: "DROPPING", delta: -0.35 },
  { timestamp: "10:32:00", sector: "Health Technology", direction: "SURGING", delta: 0.31 },
];

/** One-minute interval movers, including one decorated feed symbol. */
export const INTERVAL_MOVERS: InternalStockMover[] = [
  { symbol: "RELIANCE", change: 1.44, prev_change: 1.24, delta: 0.2 },
  { symbol: "NSE:SBIN", change: 0.68, prev_change: 0.91, delta: -0.23 },
  { symbol: "TCS", change: -0.86, prev_change: -0.41, delta: -0.45 },
];

/**
 * Rotation rows across all four quadrants and five statuses. The Defence theme
 * row carries the slug that unlocks the members affordance in RotationDetail;
 * Utilities carries a flat 1D return so the zero bar reads neutral.
 */
export const ROTATION_ROWS: RotationRow[] = [
  {
    id: "sector:finance",
    name: "Finance",
    kind: "sector",
    category: "Finance",
    members: 42,
    covered: 42,
    returns: { "1D": 0.68, "1W": 2.4, "1M": 5.6, "3M": 9.2, "6M": 12.8, YTD: 11.4, "1Y": 18.6 },
    rs_1m: 3.62,
    rs_1w: 1.48,
    rs_pct: 82,
    mom_pct: 74,
    rank: 1,
    rank_delta: 2,
    breadth: 67,
    rel_volume: 1.6,
    quadrant: "leading",
    status: "booming",
    top_movers: [
      { symbol: "ICICIBANK", change: 1.86 },
      { symbol: "HDFCBANK", change: 0.42 },
    ],
  },
  {
    id: "sector:technology",
    name: "Technology Services",
    kind: "sector",
    category: "Technology Services",
    members: 38,
    covered: 38,
    returns: { "1D": -0.86, "1W": -1.8, "1M": 2.2, "3M": -3.4, "6M": 1.2, YTD: -2.6, "1Y": -5.8 },
    rs_1m: 0.94,
    rs_1w: -0.62,
    rs_pct: 58,
    mom_pct: 44,
    rank: 3,
    rank_delta: -1,
    breadth: 32,
    rel_volume: 0.9,
    quadrant: "improving",
    status: "heating",
    top_movers: [{ symbol: "TCS", change: -0.86 }],
  },
  {
    id: "theme:defence",
    name: "Defence",
    kind: "theme",
    slug: "defence",
    category: "Industrials",
    members: 25,
    covered: 25,
    returns: { "1D": 1.2, "1W": 1.8, "1M": 3.4, "3M": 6.1, "6M": 4.2, YTD: 7.8, "1Y": 12.4 },
    rs_1m: 2.18,
    rs_1w: 1.02,
    rs_pct: 68,
    mom_pct: 36,
    rank: 2,
    rank_delta: 4,
    breadth: 72,
    rel_volume: 1.8,
    quadrant: "weakening",
    status: "cooling",
    top_movers: [
      { symbol: "HAL", change: 2.4 },
      { symbol: "BEL", change: 1.8 },
    ],
  },
  {
    id: "sector:energy",
    name: "Energy Minerals",
    kind: "sector",
    category: "Energy Minerals",
    members: 24,
    covered: 24,
    returns: { "1D": 1.24, "1W": 2.6, "1M": -2.8, "3M": -4.4, "6M": -6.2, YTD: -3.8, "1Y": 2.4 },
    rs_1m: -4.06,
    rs_1w: 1.12,
    rs_pct: 34,
    mom_pct: 58,
    rank: 5,
    rank_delta: -3,
    breadth: 33,
    rel_volume: 1.1,
    quadrant: "lagging",
    status: "dumping",
    top_movers: [{ symbol: "RELIANCE", change: 1.24 }],
  },
  {
    id: "sector:utilities",
    name: "Utilities",
    kind: "sector",
    category: "Utilities",
    members: 12,
    covered: 12,
    returns: { "1D": 0, "1W": 0.4, "1M": 0.8, "3M": 1.1, "6M": -0.6, YTD: 0.9, "1Y": 3.2 },
    rs_1m: -0.44,
    rs_1w: -0.08,
    rs_pct: 50,
    mom_pct: 50,
    rank: 4,
    rank_delta: 0,
    breadth: 58,
    rel_volume: 1,
    quadrant: "lagging",
    status: "neutral",
    top_movers: [{ symbol: "NTPC", change: 0.44 }],
  },
];

/**
 * Correlation sectors spanning betas below, at and above the 1.0 benchmark rail,
 * with rank changes that rose, fell and stayed flat.
 */
export const CORRELATION_SECTORS: SectorCorrelationSector[] = [
  {
    name: "NIFTY BANK",
    beta_vs_index: 1.24,
    relative_strength_5d: 1.84,
    relative_strength_1m: 3.62,
    relative_strength_3m: 5.48,
    rank_current: 1,
    rank_change_1m: 2,
  },
  {
    name: "NIFTY IT",
    beta_vs_index: 0.92,
    relative_strength_5d: 0.96,
    relative_strength_1m: 2.18,
    relative_strength_3m: -1.24,
    rank_current: 2,
    rank_change_1m: 4,
  },
  {
    name: "NIFTY FMCG",
    beta_vs_index: 0.64,
    relative_strength_5d: 0.42,
    relative_strength_1m: 0.88,
    relative_strength_3m: 2.36,
    rank_current: 3,
    rank_change_1m: -1,
  },
  {
    name: "NIFTY PHARMA",
    beta_vs_index: 1,
    relative_strength_5d: -0.28,
    relative_strength_1m: -0.64,
    relative_strength_3m: 1.12,
    rank_current: 4,
    rank_change_1m: 0,
  },
  {
    name: "NIFTY AUTO",
    beta_vs_index: 0.81,
    relative_strength_5d: 1.12,
    relative_strength_1m: -2.04,
    relative_strength_3m: -3.58,
    rank_current: 5,
    rank_change_1m: -3,
  },
];

/** Symmetric 90-day correlation matrix for CORRELATION_SECTORS, in fixture order. */
export const CORRELATION_NAMES = CORRELATION_SECTORS.map((sector) => sector.name);

export const CORRELATION_MATRIX: number[][] = [
  [1, 0.78, 0.52, 0.44, 0.61],
  [0.78, 1, 0.38, 0.29, 0.47],
  [0.52, 0.38, 1, 0.33, 0.41],
  [0.44, 0.29, 0.33, 1, 0.36],
  [0.61, 0.47, 0.41, 0.36, 1],
];

/** Eighteen month-end stamps, 2025-01 → 2026-06. */
export const HISTORY_MONTHS: string[] = Array.from({ length: 18 }, (_, index) => {
  const year = 2025 + Math.floor(index / 12);
  const month = String((index % 12) + 1).padStart(2, "0");
  return `${year}-${month}`;
});

export const HISTORY_UNIVERSE = ["Technology", "Banking", "Energy", "Pharma"] as const;

const BENCHMARK_RANKS: (number | null)[] = Array.from({ length: 18 }, () => null);

/**
 * Monthly index history: Technology ends latest-rank #1 (the lab's default
 * sector), carries one missing return month, and every sector keeps both
 * gains and losses so drawdown, RS and sankey surfaces all paint.
 * `compounded_index` is the backend base-100 compounding of `monthly_returns`
 * (factor starts at 100, each return clamped at -100, a null month emits null
 * and pauses the factor, values rounded to 2dp) — drawdown/RS consumers read
 * it directly and never recompute it.
 */
export const HISTORY_SERIES: SectorHistorySeries[] = [
  {
    name: "NIFTY 50",
    is_benchmark: true,
    monthly_returns: [
      1.1, -0.5, 0.8, 0.2, 1.4, 0.7, -0.3, 0.9, 1.2, 0.4, -0.6, 1, 0.8, -0.4, 1.3, 0.6, -0.2, 0.9,
    ],
    compounded_index: [
      101.1, 100.59, 101.4, 101.6, 103.02, 103.75, 103.43, 104.37, 105.62, 106.04, 105.4, 106.46,
      107.31, 106.88, 108.27, 108.92, 108.7, 109.68,
    ],
    ranks: BENCHMARK_RANKS,
  },
  {
    name: "Technology",
    is_benchmark: false,
    monthly_returns: [
      2.1,
      -1.2,
      0.8,
      1.6,
      2.4,
      null,
      3,
      1.1,
      -0.4,
      2.2,
      1.8,
      0.5,
      2.6,
      -0.9,
      1.4,
      2,
      0.7,
      1.9,
    ],
    compounded_index: [
      102.1,
      100.87,
      101.68,
      103.31,
      105.79,
      null,
      108.96,
      110.16,
      109.72,
      112.13,
      114.15,
      114.72,
      117.71,
      116.65,
      118.28,
      120.64,
      121.49,
      123.8,
    ],
    ranks: [2, 1, 2, 3, 1, 2, 1, 2, 3, 2, 1, 2, 1, 2, 1, 2, 2, 1],
  },
  {
    name: "Banking",
    is_benchmark: false,
    monthly_returns: [
      -0.8, 1.9, 2.6, 0.4, -1.1, 2.2, 1.7, 2.9, -0.6, 0.8, 2.4, 1.2, -1.4, 2, 0.9, 2.8, 1.5, -0.5,
    ],
    compounded_index: [
      99.2, 101.08, 103.71, 104.13, 102.98, 105.25, 107.04, 110.14, 109.48, 110.36, 113, 114.36,
      112.76, 115.02, 116.05, 119.3, 121.09, 120.48,
    ],
    ranks: [1, 2, 1, 2, 2, 1, 2, 1, 1, 3, 2, 1, 2, 1, 3, 1, 1, 2],
  },
  {
    name: "Energy",
    is_benchmark: false,
    monthly_returns: [
      0.6, -2.1, 1.2, -0.7, 2.8, -1.6, 0.9, -2.4, 3.1, 0.4, -1.2, 0.7, -0.9, 1.8, -2, 0.5, -1.1,
      0.3,
    ],
    compounded_index: [
      100.6, 98.49, 99.67, 98.97, 101.74, 100.11, 101.02, 98.59, 101.65, 102.05, 100.83, 101.54,
      100.62, 102.43, 100.38, 100.89, 99.78, 100.08,
    ],
    ranks: [3, 4, 3, 4, 4, 3, 3, 4, 2, 1, 3, 4, 3, 3, 2, 3, 3, 4],
  },
  {
    name: "Pharma",
    is_benchmark: false,
    monthly_returns: [
      -1.4, 0.7, -0.9, 2.2, 0.5, -0.8, 1.9, 0.3, -1.7, 1.1, 2.6, -0.4, 0.9, -1.2, 1.6, 0.2, -0.6,
      1.4,
    ],
    compounded_index: [
      98.6, 99.29, 98.4, 100.56, 101.06, 100.26, 102.16, 102.47, 100.73, 101.83, 104.48, 104.06,
      105, 103.74, 105.4, 105.61, 104.98, 106.45,
    ],
    ranks: [4, 3, 4, 1, 3, 4, 4, 3, 4, 4, 4, 3, 4, 4, 4, 4, 4, 3],
  },
];

/**
 * Calendar-month seasonality for the four-sector universe. `hit_rate` is
 * backend percent (35–75 here). One Pharma cell is explicitly missing
 * (null average and hit rate) so the no-data cell paints.
 */
export const HISTORY_SEASONALITY: SectorHistorySeasonality[] = HISTORY_UNIVERSE.flatMap(
  (name, sectorIndex) =>
    Array.from({ length: 12 }, (_, monthIndex) => {
      const month = monthIndex + 1;
      const missing = name === "Pharma" && month === 7;
      return {
        name,
        month,
        avg_return: missing ? null : (((month * 7 + sectorIndex * 3) % 11) - 5) / 2,
        hit_rate: missing ? null : 35 + ((month + sectorIndex) % 5) * 10,
        n: 3 + ((month + sectorIndex) % 3),
      };
    }),
);

/** Rank-band transition shares (backend percent 0–100); each row sums to 100. */
export const HISTORY_PERSISTENCE_MATRIX: (number | null)[][] = [
  [55, 25, 12, 8],
  [20, 50, 20, 10],
  [10, 20, 45, 25],
  [8, 12, 30, 50],
];

/** 4 sectors × 17 adjacent month pairs in the fixture series. */
export const HISTORY_TRANSITION_N = 68;

/** Backend `_persistence_bands(4)`: top ranks 1–3 plus the lone rank-4 mid band. */
export const HISTORY_PERSISTENCE_BANDS: SectorHistoryPersistenceBand[] = [
  { id: "top", label: "Top 3", min_rank: 1, max_rank: 3 },
  { id: "mid", label: "Mid 4", min_rank: 4, max_rank: 4 },
];

/**
 * Band-to-band counts over the fixture ranks' 68 adjacent pairs (backend
 * source-then-target order), so the counts sum to `HISTORY_TRANSITION_N`.
 */
export const HISTORY_PERSISTENCE_BAND_TRANSITIONS: SectorHistoryPersistenceBandTransition[] = [
  { source_band: "top", target_band: "top", count: 42 },
  { source_band: "top", target_band: "mid", count: 9 },
  { source_band: "mid", target_band: "top", count: 9 },
  { source_band: "mid", target_band: "mid", count: 8 },
];

/**
 * Backend-shaped `persistence` payload for the fixture universe. `by_sector`
 * follows the backend formulae over the fixture ranks; the matrix keeps its
 * illustrative shares, now in backend percent.
 */
export const HISTORY_PERSISTENCE: SectorHistoryPersistence = {
  by_sector: [
    {
      name: "Technology",
      top3_months: 18,
      top3_stayed: 17,
      top3_persistence_pct: 100,
      avg_next_rank: 1.71,
    },
    {
      name: "Banking",
      top3_months: 18,
      top3_stayed: 17,
      top3_persistence_pct: 100,
      avg_next_rank: 1.65,
    },
    {
      name: "Energy",
      top3_months: 12,
      top3_stayed: 7,
      top3_persistence_pct: 58.33,
      avg_next_rank: 3.12,
    },
    {
      name: "Pharma",
      top3_months: 6,
      top3_stayed: 1,
      top3_persistence_pct: 20,
      avg_next_rank: 3.53,
    },
  ],
  transition_matrix: HISTORY_PERSISTENCE_MATRIX,
  transition_n: HISTORY_TRANSITION_N,
  bands: HISTORY_PERSISTENCE_BANDS,
  band_transitions: HISTORY_PERSISTENCE_BAND_TRANSITIONS,
};

/** Risk rows covering a null drawdown and a true zero volatility. */
export const HISTORY_RISK: SectorHistoryRisk[] = [
  {
    name: "Banking",
    max_drawdown: -12.2,
    current_drawdown: 0,
    recovery_days: null,
    sharpe: null,
    volatility: null,
  },
  {
    name: "Energy",
    max_drawdown: -9.6,
    current_drawdown: -4.8,
    recovery_days: 41,
    sharpe: 0.32,
    volatility: 17.9,
  },
  {
    name: "Pharma",
    max_drawdown: null,
    current_drawdown: null,
    recovery_days: 12,
    sharpe: -0.4,
    volatility: 0,
  },
  {
    name: "Technology",
    max_drawdown: -18.4,
    current_drawdown: -2.1,
    recovery_days: 96,
    sharpe: 0.84,
    volatility: 21.3,
  },
];

/** Monthly returns with one gap for the standalone sparkline specimen. */
export const SPARK_VALUES: (number | null)[] = [
  -3.2,
  -1,
  2.1,
  null,
  3.4,
  -0.5,
  1.8,
  2.2,
  -0.9,
  0.4,
  1.1,
  0.7,
];

/**
 * Precomputed cumulative percent for `SPARK_VALUES` (backend compounded index
 * minus 100, same base-100/clamp/gap semantics; null gap breaks the line).
 * MiniSparkline plots this as-is and never compounds returns itself.
 */
export const SPARK_CUMULATIVE_VALUES: (number | null)[] = [
  -3.2, -4.17, -2.16, null, 1.17, 0.67, 2.48, 4.73, 3.79, 4.2, 5.35, 6.09,
];
