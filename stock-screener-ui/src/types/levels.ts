export interface LevelBookTouch {
  count?: number | null;
  first_as_of?: string | null;
  last_as_of?: string | null;
  bars_since?: number | null;
  last_price?: number | null;
}

export interface LevelBookLevel {
  id: string;
  level_key?: string | null;
  symbol: string;
  timeframe: string;
  as_of: string;
  kind: string;
  source: string;
  geometry: "horizontal" | "zone" | "segment";
  side?: string | null;
  strength?: number | null;
  touches?: number | null;
  touch?: LevelBookTouch | null;
  price?: number | null;
  bottom?: number | null;
  top?: number | null;
  start_price?: number | null;
  end_price?: number | null;
  start_as_of?: string | null;
  end_as_of?: string | null;
  evidence?: Record<string, unknown>;
  detector_version?: string | null;
  role?: string | null;
  label?: string | null;
  distance_pct?: number | null;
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
  /** Backend-chosen strongest-per-kind zones; authoritative when present. */
  display_zones?: LevelBookLevel[] | null;
  snapshot?: {
    as_of: string;
    computed_at: string | null;
    source: string;
    source_hash?: string | null;
  } | null;
}
