import type { AgriFluctuationMatrixRow } from "@/pages/agri/AgriFluctuationMatrix";
import type { AgriGroupSummary } from "@/pages/agri/AgriGroupOverview";
import type { AgriSparkRow } from "@/pages/agri/agriRedesignData";

export const AGRI_AS_OF = "2026-11-21";

/** Verbatim rows from AgriFluctuationMatrix.test.tsx: signed, gap and Tier B/C reads. */
export const MATRIX_ROWS: AgriFluctuationMatrixRow[] = [
  {
    key: "onion",
    label: "Onion",
    group: "vegetables",
    chg_1w_pct: 2.4,
    chg_1m_pct: -1.2,
    chg_3m_pct: 0,
    chg_6m_pct: null,
    markets: 42,
    dates: 120,
    coverage_pct: 88.5,
    tier: "B",
    as_of: AGRI_AS_OF,
    sparkline: [100, 102, 101, 104],
  },
  {
    key: "wheat",
    label: "Wheat",
    group: "cereals",
    chg_1w_pct: null,
    chg_1m_pct: 4.1,
    chg_3m_pct: null,
    chg_6m_pct: -3.5,
    markets: 8,
    dates: 60,
    coverage_pct: 40,
    as_of: AGRI_AS_OF,
  },
  {
    key: "tomato",
    label: "",
    group: "vegetables",
    chg_1w_pct: Number.NaN,
    chg_1m_pct: undefined,
    chg_3m_pct: Number.POSITIVE_INFINITY,
    chg_6m_pct: null,
    markets: null,
    coverage_pct: null,
    as_of: AGRI_AS_OF,
  },
];

/** Verbatim cereals card from AgriGroupOverview.test.tsx (Tier A, no badge). */
export const CEREALS_GROUP: AgriGroupSummary = {
  group: "cereals",
  index: 104.2,
  breadth_pct: 66.7,
  up_count: 4,
  total_count: 6,
  median_volatility_pct: 2.4,
  best: { key: "wheat", label: "Wheat", chg_pct: 3.2 },
  worst: { key: "rice", label: "Rice", chg_pct: -1.1 },
  tier: "A",
  mandis: 140,
  coverage_pct: 92,
  as_of: AGRI_AS_OF,
};

/** Loaded overview: Tier A cereals, a null-field pulses card, and thin Tier C spices. */
export const GROUP_SUMMARIES: AgriGroupSummary[] = [
  CEREALS_GROUP,
  {
    group: "pulses",
    index: null,
    breadth_pct: null,
    best: null,
    worst: null,
    tier: null,
    mandis: null,
    coverage_pct: null,
    as_of: null,
  },
  {
    group: "spices",
    index: 99.6,
    breadth_pct: 25,
    mandis: 8,
    coverage_pct: 40,
    as_of: AGRI_AS_OF,
  },
];

/** Verbatim rows from AgriSparkGrid.test.tsx: up, down and no-path cells. */
export const SPARK_ROWS: AgriSparkRow[] = [
  { key: "onion", label: "Onion", modal: 2150, change: -3.4, points: [2200, 2180, 2150] },
  { key: "wheat", label: "Wheat", modal: 2450, change: 2.1, points: [2400, 2450] },
  { key: "groundnut", label: "Groundnut", modal: null, change: null, points: [] },
];
