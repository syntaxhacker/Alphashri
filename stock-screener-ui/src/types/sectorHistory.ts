export type SectorHistoryMarket = "india" | "america";

export interface SectorHistorySeries {
  name: string;
  is_benchmark: boolean;
  monthly_returns: (number | null)[];
  ranks: (number | null)[];
  /**
   * Backend-compounded index aligned to `months`. Optional only for old-cache
   * tolerance: when absent, consumers render empty/nulls — never recompute it
   * client-side from `monthly_returns`.
   */
  compounded_index?: (number | null)[];
}

export interface SectorHistoryRisk {
  name: string;
  max_drawdown: number | null;
  current_drawdown: number | null;
  recovery_days: number | null;
  sharpe: number | null;
  volatility: number | null;
}

export interface SectorHistorySeasonality {
  name: string;
  month: number;
  avg_return: number | null;
  /** Percent in 0–100 (not a 0–1 fraction), or null when there are no observations. */
  hit_rate: number | null;
  n: number;
}

export interface SectorHistoryPersistenceItem {
  name: string;
  top3_months: number;
  top3_stayed: number;
  top3_persistence_pct: number | null;
  avg_next_rank: number | null;
}

export interface SectorHistoryPersistenceBand {
  id: string;
  label: string;
  min_rank: number;
  max_rank: number;
}

export interface SectorHistoryPersistenceBandTransition {
  source_band: string;
  target_band: string;
  count: number;
}

export interface SectorHistoryPersistence {
  by_sector: SectorHistoryPersistenceItem[];
  transition_matrix: (number | null)[][];
  transition_n: number;
  /** Rank bands behind `band_transitions`; absent on old caches (render empty). */
  bands?: SectorHistoryPersistenceBand[];
  /** Aggregate sector counts per band move; absent on old caches (render empty). */
  band_transitions?: SectorHistoryPersistenceBandTransition[];
}

export interface SectorHistoryResponse {
  market: SectorHistoryMarket;
  years: number;
  cached: boolean;
  months: string[];
  as_of: string;
  last_updated: string;
  source: string;
  disclaimer: string;
  universe: string[];
  series: SectorHistorySeries[];
  risk: SectorHistoryRisk[];
  seasonality: SectorHistorySeasonality[];
  persistence: SectorHistoryPersistence;
}
