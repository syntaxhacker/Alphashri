export type RotationKind = "sector" | "industry" | "theme";
export type RotationPeriod = "1D" | "1W" | "1M" | "3M" | "6M" | "YTD" | "1Y";
export type RotationStatus = "booming" | "heating" | "cooling" | "dumping" | "neutral";
export type RotationQuadrant = "leading" | "weakening" | "lagging" | "improving";

/** Group kinds in display order. Single source (audit #10): SectorClassify aliases RotationKind. */
export const ROTATION_KINDS: RotationKind[] = ["sector", "theme", "industry"];

export const ROTATION_KIND_OPTIONS: { label: string; value: RotationKind }[] = [
  { label: "Sectors", value: "sector" },
  { label: "Themes", value: "theme" },
  { label: "Industries", value: "industry" },
];

export const ROTATION_PERIODS: RotationPeriod[] = ["1D", "1W", "1M", "3M", "6M", "YTD", "1Y"];

export const ROTATION_PERIOD_OPTIONS: { label: string; value: RotationPeriod }[] =
  ROTATION_PERIODS.map((value) => ({ label: value, value }));

export const ROTATION_STATUS_ORDER: RotationStatus[] = [
  "booming",
  "heating",
  "cooling",
  "dumping",
  "neutral",
];

export interface RotationMover {
  symbol: string;
  change: number;
}

export interface RotationTrailPoint {
  period: string;
  rs: number;
  momentum: number;
}

export interface RotationRow {
  id: string;
  name: string;
  kind: RotationKind;
  slug?: string | null;
  category?: string | null;
  members: number;
  covered: number;
  returns: Record<RotationPeriod, number>;
  rs_1m: number;
  rs_1w: number;
  rs_pct: number;
  mom_pct: number;
  rank: number;
  rank_delta: number;
  breadth: number;
  rel_volume: number;
  quadrant: RotationQuadrant;
  status: RotationStatus;
  top_movers: RotationMover[];
  trail?: RotationTrailPoint[];
}

export interface RotationRegime {
  benchmark: string;
  benchmark_change: number;
  benchmark_1m: number;
  vix: number | null;
  vix_change: number | null;
  breadth: number;
  label: string;
}

export interface RotationOverviewResponse {
  market: string;
  kind: RotationKind;
  period: RotationPeriod;
  benchmark: string;
  last_updated: string;
  regime: RotationRegime;
  counts: Record<RotationStatus, number>;
  rows: RotationRow[];
}

export interface ThemeMemberDetail {
  symbol: string;
  name?: string | null;
  price?: number | null;
  change?: number | null;
  relative_volume?: number | null;
  logoid?: string | null;
}

export interface ThemeDetailResponse {
  theme: {
    slug: string;
    name: string;
    category?: string | null;
    description: string;
    member_count: number;
  };
  constituents: string[];
  members?: ThemeMemberDetail[];
}
