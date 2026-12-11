/**
 * Sector Dashboard Types
 */
import type { RotationKind, RotationPeriod } from "./rotation";

export interface SectorItem {
  sector: string;
  avg_change: number;
  stock_count: number;
  advances: number;
  declines: number;
  avg_rsi: number;
  avg_adx: number;
  top_movers: string;
  /**
   * Backend snapshot delta (main /api/sector list only): rounded to 2dp,
   * null on first sight. Absent on groups items and stale cached payloads.
   */
  avg_change_delta?: number | null;
  /** Backend flag verbatim: |avg_change_delta| >= 0.3 on the rounded delta. */
  surging?: boolean;
}

export interface StockMover {
  symbol: string;
  change: number;
  prev_change?: number;
  delta?: number;
}

export interface SectorResponse {
  sectors: SectorItem[];
  top_stock_movers: StockMover[];
  last_updated: string;
  market: string;
}

// Sector Correlation types
export interface SectorCorrelationSector {
  name: string;
  beta_vs_index: number;
  relative_strength_5d: number;
  relative_strength_1m: number;
  relative_strength_3m: number;
  rank_current: number;
  rank_change_1m: number;
}

export interface SectorCorrelationResponse {
  sectors: SectorCorrelationSector[];
  correlation_matrix: number[][];
  sector_names: string[];
  last_updated: string;
  cached?: boolean;
}

export interface SectorState {
  data: SectorResponse | null;
  loading: boolean;
  error: string | null;
  market: "india" | "america";
}

// Groups performance (StockEdge-style panel on the Screener page)
// Aliases of the rotation descriptors (audit #10): one union definition each.
export type SectorClassify = RotationKind;

export type SectorPeriod = RotationPeriod;

export interface SectorGroup {
  name: string;
  change: number;
  stock_count: number;
  advances: number;
  declines: number;
  /** Stable key for /api/sector/themes/{slug}; absent on sector/industry groups. */
  slug?: string | null;
  /** 52-week breadth percentages (0–100); null when the scan has no coverage. */
  near_high_pct?: number | null;
  near_low_pct?: number | null;
  median_pos_52w?: number | null;
}

export interface SectorGroupsPayload {
  classify: SectorClassify;
  period: SectorPeriod;
  market: string;
  last_updated: string;
  groups: SectorGroup[];
}
