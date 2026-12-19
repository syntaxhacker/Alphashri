/** Saved user pattern-combo strategies (Backtest → Pattern Strategy Builder). */

export type PatternRuleStatus = "confirmed" | "forming" | "any";
export type PatternComboMode = "any" | "all";
export type PatternTradeSide = "auto" | "long" | "short";
export type PatternDirection = "bullish" | "bearish" | "neutral";

/** One pattern condition inside a combo strategy. */
export interface PatternRule {
  pattern_id: string;
  status: PatternRuleStatus;
  min_confidence: number;
}

/** Shared execution / exit settings for every pattern in the combo. */
export interface PatternTradePlan {
  side: PatternTradeSide;
  holding_bars: number;
  stop_loss_pct: number;
  take_profit_pct: number;
  trade_size: number;
}

/** A named strategy persisted in `backtest.pattern_strategies`. */
export interface SavedPatternStrategy {
  id: string;
  name: string;
  description: string;
  match_mode: PatternComboMode;
  patterns: PatternRule[];
  trade_plan: PatternTradePlan;
}

/** Wire payload for GET/PUT `/api/user-configs/backtest.pattern_strategies`. */
export interface PatternStrategiesPayload {
  v: number;
  strategies: SavedPatternStrategy[];
}

/** Catalogue metadata used by rule cards / summary. */
export interface PatternMeta {
  id: string;
  name: string;
  family: string;
  familyLabel: string;
  direction: PatternDirection;
}
