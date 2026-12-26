import {
  SWING_52W_HIGH_SECTION,
  SWING_52W_LOW_SECTION,
} from "../../../api/screener";

export const HIGH_SECTION_LABEL = SWING_52W_HIGH_SECTION;
export const LOW_SECTION_LABEL = SWING_52W_LOW_SECTION;

export const HIGH_DEFAULT_EXPRESSION = "SL 2% / TP 3% / max 30 bars";
export const HIGH_DEFAULT_GATE_RULE =
  "dist_low_pct >= 100 + vol_ratio20 >= 1.5 + gap_pct >= 0.5 + turnover20 >= 10000000";
export const HIGH_EXPECTANCY_LABEL = "Train / held-out expectancy";

export const LOW_OPTIONS_ONLY_BANNER = "Options only — no cash long, no short stock";
export const LOW_PROXY_CAVEAT =
  "Proxy evidence only: 6Y option chains are unavailable, so the long ATM CE proxy is the sole evidence; PE continuation was rejected. No realized option-chain P&L is shown.";

/** Informational label: ADX14 is display-only and never participates in a pass/fail gate. */
export const ADX_INFO_COLUMN_LABEL = "ADX14 (info)";
