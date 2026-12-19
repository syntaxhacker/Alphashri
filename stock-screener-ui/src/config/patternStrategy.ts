import { PATTERN_FAMILIES } from "./patternCatalog";
import type {
  PatternComboMode,
  PatternDirection,
  PatternMeta,
  PatternRule,
  PatternRuleStatus,
  PatternStrategiesPayload,
  PatternTradePlan,
  PatternTradeSide,
  SavedPatternStrategy,
} from "../types/patternStrategy";
import type { BacktestParamValue } from "./backtestDefaults.generated";

export const PATTERN_STRATEGIES_SCOPE = "backtest.pattern_strategies";
export const PATTERN_STRATEGIES_VERSION = 1;
export const MAX_PATTERN_RULES = 20;

export const DEFAULT_PATTERN_TRADE_PLAN: PatternTradePlan = {
  side: "auto",
  holding_bars: 1,
  stop_loss_pct: 0,
  take_profit_pct: 0,
  trade_size: 100,
};

const STATUS_LABELS: Record<PatternRuleStatus, string> = {
  confirmed: "Confirmed breakout",
  forming: "Forming (pre-breakout)",
  any: "Any active (includes forming)",
};

export const PATTERN_RULE_STATUS_OPTIONS: Array<{ value: PatternRuleStatus; label: string }> = [
  { value: "confirmed", label: STATUS_LABELS.confirmed },
  { value: "forming", label: STATUS_LABELS.forming },
  { value: "any", label: STATUS_LABELS.any },
];

export const PATTERN_MATCH_MODE_OPTIONS: Array<{ value: PatternComboMode; label: string }> = [
  { value: "any", label: "ANY (OR)" },
  { value: "all", label: "ALL (AND)" },
];

export const PATTERN_SIDE_OPTIONS: Array<{ value: PatternTradeSide; label: string }> = [
  { value: "auto", label: "Auto (pattern direction)" },
  { value: "long", label: "Long" },
  { value: "short", label: "Short" },
];

const BULLISH_PATTERNS = new Set([
  "falling_wedge",
  "diamond_bottom",
  "triple_bottom",
  "double_bottom",
  "w_pattern",
  "inverse_head_shoulders",
  "rounding_bottom",
  "v_bottom",
  "ascending_channel",
  "bull_flag",
  "pennant",
  "ascending_triangle",
  "cup_handle",
  "hammer",
  "bullish_engulfing",
  "morning_star",
  "bullish_harami",
  "piercing_line",
  "three_white_soldiers",
]);

const BEARISH_PATTERNS = new Set([
  "rising_wedge",
  "inverse_w",
  "head_shoulders",
  "triple_top",
  "diamond_top",
  "v_top",
  "descending_channel",
  "bear_flag",
  "descending_triangle",
  "curve_bearish",
  "inverse_cup_handle",
  "shooting_star",
  "bearish_engulfing",
  "evening_star",
  "bearish_harami",
  "dark_cloud_cover",
  "black_crows",
]);

export function patternDirection(patternId: string): PatternDirection {
  if (BULLISH_PATTERNS.has(patternId)) return "bullish";
  if (BEARISH_PATTERNS.has(patternId)) return "bearish";
  return "neutral";
}

export const PATTERN_META: Record<string, PatternMeta> = Object.fromEntries(
  PATTERN_FAMILIES.flatMap((family) =>
    family.patterns.map((pattern) => [
      pattern.id,
      {
        id: pattern.id,
        name: pattern.name,
        family: pattern.family,
        familyLabel: family.label,
        direction: patternDirection(pattern.id),
      },
    ]),
  ),
);

export const PATTERN_META_LIST: PatternMeta[] = Object.values(PATTERN_META);

export function patternName(patternId: string): string {
  return PATTERN_META[patternId]?.name ?? patternId;
}

export function patternDirectionLabel(direction: PatternDirection): string {
  if (direction === "bullish") return "Bullish";
  if (direction === "bearish") return "Bearish";
  return "Neutral";
}

export function createPatternStrategyId(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
  } catch {
    // older runtimes/tests without crypto.randomUUID fall through
  }
  return `ps_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

export function newPatternStrategyDraft(): SavedPatternStrategy {
  return {
    id: createPatternStrategyId(),
    name: "",
    description: "",
    match_mode: "any",
    patterns: [],
    trade_plan: { ...DEFAULT_PATTERN_TRADE_PLAN },
  };
}

export function clonePatternStrategy(strategy: SavedPatternStrategy): SavedPatternStrategy {
  return {
    id: strategy.id,
    name: strategy.name,
    description: strategy.description,
    match_mode: strategy.match_mode,
    patterns: strategy.patterns.map((rule) => ({ ...rule })),
    trade_plan: { ...strategy.trade_plan },
  };
}

export function defaultPatternRule(patternId: string): PatternRule {
  return { pattern_id: patternId, status: "confirmed", min_confidence: 0 };
}

/** Human readable expression e.g. `Bear Flag OR Descending Triangle`. */
export function patternComboExpression(
  strategy: Pick<SavedPatternStrategy, "patterns" | "match_mode">,
): string {
  const joiner = strategy.match_mode === "all" ? " AND " : " OR ";
  return strategy.patterns.map((rule) => patternName(rule.pattern_id)).join(joiner);
}

/** Resolved direction for display; null means auto needs an explicit side. */
export function resolvedPatternDirection(
  strategy: Pick<SavedPatternStrategy, "patterns" | "trade_plan">,
): "long" | "short" | null {
  if (strategy.trade_plan.side === "long") return "long";
  if (strategy.trade_plan.side === "short") return "short";
  if (strategy.patterns.length === 0) return null;
  const directions = new Set(
    strategy.patterns.map((rule) => patternDirection(rule.pattern_id)),
  );
  if (directions.size === 1) {
    const only = [...directions][0];
    if (only === "bullish") return "long";
    if (only === "bearish") return "short";
  }
  return null;
}

export function patternSideAutoAmbiguous(
  strategy: Pick<SavedPatternStrategy, "patterns" | "trade_plan">,
): boolean {
  return strategy.patterns.length > 0 && resolvedPatternDirection(strategy) === null;
}

export function patternSideLabel(strategy: Pick<SavedPatternStrategy, "patterns" | "trade_plan">): string {
  const resolved = resolvedPatternDirection(strategy);
  if (resolved === "long") return "Long";
  if (resolved === "short") return "Short";
  if (strategy.patterns.length === 0) return "Choose a side";
  return "Mixed — choose Long or Short";
}

export function patternStrategyTriggerLabel(
  strategy: Pick<SavedPatternStrategy, "patterns">,
): string {
  const statuses = new Set(strategy.patterns.map((rule) => rule.status));
  if (statuses.size === 1 && statuses.has("confirmed")) return "Confirmed breakout";
  if (statuses.size === 1 && statuses.has("forming")) return "Forming (pre-breakout)";
  return "Any active (includes forming)";
}

export function describePatternStrategy(
  strategy: Pick<SavedPatternStrategy, "patterns" | "match_mode" | "trade_plan">,
): string {
  if (strategy.patterns.length === 0) return "Add at least one pattern to build a combo.";
  const expression = patternComboExpression(strategy);
  const side = patternSideLabel(strategy);
  const sideWord = side === "Long" || side === "Short" ? side : "Trade";
  const matchWord = strategy.match_mode === "all" ? "all of" : "any of";
  const hold = strategy.trade_plan.holding_bars;
  const holdText = hold === 1 ? "same-day close" : `close of session ${hold}`;
  const riskBits: string[] = [];
  if (strategy.trade_plan.stop_loss_pct > 0) riskBits.push(`SL ${strategy.trade_plan.stop_loss_pct}%`);
  if (strategy.trade_plan.take_profit_pct > 0) riskBits.push(`TP ${strategy.trade_plan.take_profit_pct}%`);
  const riskText = riskBits.length ? `; ${riskBits.join(" / ")} when touched` : "";
  const statuses = new Set(strategy.patterns.map((rule) => rule.status));
  const trigger =
    statuses.size === 1 && statuses.has("confirmed")
      ? "confirms a breakout"
      : statuses.size === 1 && statuses.has("forming")
        ? "is forming (pre-breakout)"
        : "is active (includes pre-breakout forming)";
  return `${sideWord} when ${matchWord} ${expression} ${trigger} on a completed 1D bar. Enter next session open; exit at ${holdText}${riskText}. Costs included.`;
}

export function patternStrategyErrors(strategy: SavedPatternStrategy): string[] {
  const errors: string[] = [];
  const name = strategy.name.trim();
  if (!name) errors.push("Give this strategy a name.");
  if (name.length > 80) errors.push("Name must be 80 characters or fewer.");
  if (strategy.patterns.length === 0) errors.push("Add at least one pattern.");
  if (strategy.patterns.length > MAX_PATTERN_RULES) {
    errors.push(`Use at most ${MAX_PATTERN_RULES} patterns.`);
  }
  const ids = strategy.patterns.map((rule) => rule.pattern_id);
  if (new Set(ids).size !== ids.length) errors.push("A pattern can only appear once in a combo.");
  for (const rule of strategy.patterns) {
    if (!PATTERN_META[rule.pattern_id]) errors.push(`Unknown pattern: ${rule.pattern_id}`);
  }
  if (patternSideAutoAmbiguous(strategy)) {
    errors.push("These patterns don't share one direction. Choose Long or Short.");
  }
  if (!Number.isInteger(strategy.trade_plan.holding_bars) || strategy.trade_plan.holding_bars < 1 || strategy.trade_plan.holding_bars > 60) {
    errors.push("Hold sessions must be 1–60.");
  }
  if (strategy.trade_plan.stop_loss_pct < 0 || strategy.trade_plan.stop_loss_pct > 50) {
    errors.push("Stop loss % must be 0–50.");
  }
  if (strategy.trade_plan.take_profit_pct < 0 || strategy.trade_plan.take_profit_pct > 100) {
    errors.push("Take profit % must be 0–100.");
  }
  if (!Number.isInteger(strategy.trade_plan.trade_size) || strategy.trade_plan.trade_size < 1 || strategy.trade_plan.trade_size > 5000) {
    errors.push("Trade size must be 1–5000.");
  }
  return errors;
}

function _toNumber(value: unknown, fallback: number): number {
  const num = typeof value === "number" ? value : Number(value);
  return Number.isFinite(num) ? num : fallback;
}

function _toInt(value: unknown, fallback: number): number {
  return Math.trunc(_toNumber(value, fallback));
}

function _normalizeStatus(value: unknown): PatternRuleStatus {
  return value === "confirmed" || value === "forming" || value === "any" ? value : "confirmed";
}

function _normalizeSide(value: unknown): PatternTradeSide {
  return value === "long" || value === "short" || value === "auto" ? value : "auto";
}

/** Tolerant parser for untrusted saved config (unknown patterns are dropped). */
export function normalizePatternStrategy(raw: unknown): SavedPatternStrategy | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const id = typeof record.id === "string" ? record.id.trim() : "";
  if (!id) return null;
  const patternsRaw = Array.isArray(record.patterns) ? record.patterns : [];
  const seen = new Set<string>();
  const patterns: PatternRule[] = [];
  for (const item of patternsRaw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const patternId = typeof rec.pattern_id === "string" ? rec.pattern_id.trim() : "";
    if (!patternId || !PATTERN_META[patternId] || seen.has(patternId)) continue;
    seen.add(patternId);
    patterns.push({
      pattern_id: patternId,
      status: _normalizeStatus(rec.status),
      min_confidence: Math.min(100, Math.max(0, _toNumber(rec.min_confidence, 0))),
    });
    if (patterns.length >= MAX_PATTERN_RULES) break;
  }
  if (patterns.length === 0) return null;
  const planRaw = record.trade_plan && typeof record.trade_plan === "object"
    ? (record.trade_plan as Record<string, unknown>)
    : {};
  const trade_plan: PatternTradePlan = {
    side: _normalizeSide(planRaw.side),
    holding_bars: Math.min(60, Math.max(1, _toInt(planRaw.holding_bars, 1))),
    stop_loss_pct: Math.min(50, Math.max(0, _toNumber(planRaw.stop_loss_pct, 0))),
    take_profit_pct: Math.min(100, Math.max(0, _toNumber(planRaw.take_profit_pct, 0))),
    trade_size: Math.min(5000, Math.max(1, _toInt(planRaw.trade_size, 100))),
  };
  return {
    id,
    name: typeof record.name === "string" ? record.name.trim().slice(0, 80) : "Untitled strategy",
    description: typeof record.description === "string" ? record.description.trim().slice(0, 300) : "",
    match_mode: record.match_mode === "all" ? "all" : "any",
    patterns,
    trade_plan,
  };
}

export function normalizePatternStrategiesPayload(raw: unknown): SavedPatternStrategy[] {
  const payload = raw && typeof raw === "object" ? (raw as Partial<PatternStrategiesPayload>) : null;
  const list = payload && Array.isArray(payload.strategies) ? payload.strategies : [];
  const out: SavedPatternStrategy[] = [];
  const ids = new Set<string>();
  for (const item of list) {
    const normalized = normalizePatternStrategy(item);
    if (!normalized || ids.has(normalized.id)) continue;
    ids.add(normalized.id);
    out.push(normalized);
    if (out.length >= 50) break;
  }
  return out;
}

/** Convert the running Backtest params to the editable combo model. */
export function paramsToPatternStrategy(
  params: Record<string, unknown>,
): SavedPatternStrategy {
  const rawRules = params.pattern_rules;
  let patterns: PatternRule[] = [];
  if (typeof rawRules === "string" && rawRules.trim() !== "") {
    try {
      const parsed = JSON.parse(rawRules);
      if (Array.isArray(parsed)) {
        const seen = new Set<string>();
        for (const item of parsed) {
          if (!item || typeof item !== "object") continue;
          const rec = item as Record<string, unknown>;
          const patternId = typeof rec.pattern_id === "string" ? rec.pattern_id.trim() : "";
          if (!patternId || !PATTERN_META[patternId] || seen.has(patternId)) continue;
          seen.add(patternId);
          patterns.push({
            pattern_id: patternId,
            status: _normalizeStatus(rec.status),
            min_confidence: Math.min(100, Math.max(0, _toNumber(rec.min_confidence, 0))),
          });
        }
      }
    } catch {
      patterns = [];
    }
  }
  if (patterns.length === 0) {
    const rawId = typeof params.pattern_id === "string" ? params.pattern_id : "bear_flag";
    const status = _normalizeStatus(params.signal_status);
    const ids = rawId.split(",").map((part) => part.trim()).filter((part) => part && PATTERN_META[part]);
    const unique = [...new Set(ids)].slice(0, MAX_PATTERN_RULES);
    patterns = unique.map((id) => ({ pattern_id: id, status, min_confidence: 0 }));
  }
  const trade_plan: PatternTradePlan = {
    side: _normalizeSide(params.side),
    holding_bars: Math.min(60, Math.max(1, _toInt(params.holding_bars, 1))),
    stop_loss_pct: Math.min(50, Math.max(0, _toNumber(params.stop_loss_pct, 0))),
    take_profit_pct: Math.min(100, Math.max(0, _toNumber(params.take_profit_pct, 0))),
    trade_size: Math.min(5000, Math.max(1, _toInt(params.trade_size, 100))),
  };
  const id = typeof params.pattern_strategy_id === "string" && params.pattern_strategy_id.trim()
    ? params.pattern_strategy_id.trim()
    : "current-pattern-combo";
  const name = typeof params.pattern_strategy_name === "string" && params.pattern_strategy_name.trim()
    ? params.pattern_strategy_name.trim()
    : "";
  return {
    id,
    name,
    description: "",
    match_mode: params.match_mode === "all" ? "all" : "any",
    patterns,
    trade_plan,
  };
}

/** Flatten a combo strategy into the scalar params wire shape the Backtest API uses. */
export function patternStrategyToParams(
  strategy: SavedPatternStrategy,
): Record<string, BacktestParamValue> {
  const first = strategy.patterns[0];
  return {
    pattern_id: first?.pattern_id ?? "bear_flag",
    pattern_rules: JSON.stringify(
      strategy.patterns.map((rule) => ({
        pattern_id: rule.pattern_id,
        status: rule.status,
        min_confidence: rule.min_confidence,
      })),
    ),
    match_mode: strategy.match_mode,
    signal_status: first?.status ?? "confirmed",
    side: strategy.trade_plan.side,
    holding_bars: strategy.trade_plan.holding_bars,
    stop_loss_pct: strategy.trade_plan.stop_loss_pct,
    take_profit_pct: strategy.trade_plan.take_profit_pct,
    trade_size: strategy.trade_plan.trade_size,
    pattern_strategy_id: strategy.id,
    pattern_strategy_name: strategy.name,
  };
}
