/** Synced 52-week range used by chart reference lines. */
export interface Week52Range {
  symbol: string;
  high: number | null;
  low: number | null;
  close?: number | null;
  days_ago?: number | null;
}

export interface LevelBookLevel {
  id: string;
  symbol: string;
  timeframe: string;
  as_of: string;
  kind: string;
  source: string;
  geometry: "horizontal" | "zone" | "segment";
  side?: string | null;
  strength?: number | null;
  touches?: number | null;
  price?: number | null;
  bottom?: number | null;
  top?: number | null;
  start_price?: number | null;
  end_price?: number | null;
  start_as_of?: string | null;
  end_as_of?: string | null;
  evidence?: Record<string, unknown>;
}

export interface LevelBookPayload {
  schema_version: number;
  symbol: string;
  timeframe: string;
  as_of: string;
  spot: number | null;
  candle_count?: number | null;
  sources: string[];
  levels: LevelBookLevel[];
  snapshot?: {
    as_of: string;
    computed_at: string | null;
    source: string;
    source_hash?: string | null;
  } | null;
}
