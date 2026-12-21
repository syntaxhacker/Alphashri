/** Saved user pattern-combo strategies (Backtest → Pattern Strategy Builder). */

import type { PatternDirection } from "./chartPatterns";

/** Re-exported from the chart-pattern DTOs: one owner for the direction union. */
export type { PatternDirection };

export type PatternRuleStatus = "confirmed" | "forming" | "any";
export type PatternComboMode = "any" | "all";
export type PatternTradeSide = "auto" | "long" | "short";
/** Candle timeframe the pattern rules are evaluated on. */
export type PatternTimeframe = "1D" | "60m" | "30m" | "15m" | "5m";
/** `hold` exits at session close; `bracket` also arms the reward:risk target. */
export type PatternExitMode = "hold" | "bracket";

/** One pattern condition inside a combo strategy. */
export interface PatternRule {
  pattern_id: string;
  status: PatternRuleStatus;
  min_confidence: number;
}

/**
 * Shared execution / exit settings for every pattern in the combo.
 *
 * `timeframe`, `exit_mode` and `rr_target` are optional so strategies saved
 * before they existed stay valid: every reader resolves them through the
 * normalizers in `config/patternStrategy`, which fill the defaults.
 */
export interface PatternTradePlan {
  side: PatternTradeSide;
  holding_bars: number;
  stop_loss_pct: number;
  take_profit_pct: number;
  trade_size: number;
  /** Defaults to "1D". */
  timeframe?: PatternTimeframe;
  /** Defaults to "hold". */
  exit_mode?: PatternExitMode;
  /** Bracket reward:risk target, clamped 0.5–5; defaults to 2 (1:2). */
  rr_target?: number;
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
