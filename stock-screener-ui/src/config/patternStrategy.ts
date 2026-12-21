import { PATTERN_FAMILIES } from "./patternCatalog";
import type {
  PatternComboMode,
  PatternDirection,
  PatternExitMode,
  PatternMeta,
  PatternRule,
  PatternRuleStatus,
  PatternStrategiesPayload,
  PatternTimeframe,
  PatternTradePlan,
  PatternTradeSide,
  SavedPatternStrategy,
} from "../types/patternStrategy";
import {
  BACKEND_STRATEGY_DEFAULTS,
  BACKEND_STRATEGY_PARAM_SCHEMA,
  type BacktestParamValue,
} from "./backtestDefaults.generated";

export const PATTERN_STRATEGIES_SCOPE = "backtest.pattern_strategies";
export const PATTERN_STRATEGIES_VERSION = 1;
export const MAX_PATTERN_RULES = 20;

/**
 * Synthetic id for the running Backtest combo when its params carry no
 * explicit `pattern_strategy_id`. It is not a saved-strategy identity: a saved
 * combo may legitimately share the string, so callers must match content too.
 */
export const CURRENT_PATTERN_COMBO_ID = "current-pattern-combo";

/**
 * Pattern-trade plan bounds, options and defaults come from the backend
 * `get_params()` artifact (`backtestDefaults.generated.ts`), never restated
 * here: the same numbers drive the UI clamps and the backend validation.
 */
type PatternTradeParam = (typeof BACKEND_STRATEGY_PARAM_SCHEMA)[string][number];

const PATTERN_TRADE_PARAMS: readonly PatternTradeParam[] =
  BACKEND_STRATEGY_PARAM_SCHEMA.pattern_trade ?? [];
const PATTERN_TRADE_DEFAULTS: Readonly<Record<string, BacktestParamValue>> =
  BACKEND_STRATEGY_DEFAULTS.pattern_trade ?? {};

function patternTradeNumber(key: string, field: "min" | "max" | "default"): number {
  const param = PATTERN_TRADE_PARAMS.find((entry) => entry.key === key);
  const value = field === "default" ? param?.default : param?.[field];
  if (typeof value !== "number") {
    throw new Error(`pattern_trade.${key}.${field} missing from the generated backend schema`);
  }
  return value;
}

function patternTradeString(key: string): string {
  const value = PATTERN_TRADE_DEFAULTS[key];
  if (typeof value !== "string") {
    throw new Error(`pattern_trade.${key} missing from the generated backend defaults`);
  }
  return value;
}

export const DEFAULT_PATTERN_TIMEFRAME = patternTradeString("timeframe") as PatternTimeframe;
export const DEFAULT_PATTERN_EXIT_MODE = patternTradeString("exit_mode") as PatternExitMode;
export const DEFAULT_PATTERN_RR_TARGET = patternTradeNumber("rr_target", "default");
export const MIN_PATTERN_RR_TARGET = patternTradeNumber("rr_target", "min");
export const MAX_PATTERN_RR_TARGET = patternTradeNumber("rr_target", "max");

/** Trade-plan bounds shared by normalization (clamp) and validation (messages). */
const PLAN_LIMITS = {
  holdingBars: {
    min: patternTradeNumber("holding_bars", "min"),
    max: patternTradeNumber("holding_bars", "max"),
  },
  stopLossPct: {
    min: patternTradeNumber("stop_loss_pct", "min"),
    max: patternTradeNumber("stop_loss_pct", "max"),
  },
  takeProfitPct: {
    min: patternTradeNumber("take_profit_pct", "min"),
    max: patternTradeNumber("take_profit_pct", "max"),
  },
  tradeSize: {
    min: patternTradeNumber("trade_size", "min"),
    max: patternTradeNumber("trade_size", "max"),
  },
} as const;

export const PATTERN_TIMEFRAME_OPTIONS: Array<{ value: PatternTimeframe; label: string }> = [
  { value: "1D", label: "1D (daily)" },
  { value: "60m", label: "60m" },
  { value: "30m", label: "30m" },
  { value: "15m", label: "15m" },
  { value: "5m", label: "5m" },
];

export const PATTERN_EXIT_MODE_OPTIONS: Array<{ value: PatternExitMode; label: string }> = [
  { value: "hold", label: "Hold to close" },
  { value: "bracket", label: "Bracket" },
];

export const DEFAULT_PATTERN_TRADE_PLAN: PatternTradePlan = {
  side: patternTradeString("side") as PatternTradeSide,
  holding_bars: patternTradeNumber("holding_bars", "default"),
  stop_loss_pct: patternTradeNumber("stop_loss_pct", "default"),
  take_profit_pct: patternTradeNumber("take_profit_pct", "default"),
  trade_size: patternTradeNumber("trade_size", "default"),
  timeframe: DEFAULT_PATTERN_TIMEFRAME,
  exit_mode: DEFAULT_PATTERN_EXIT_MODE,
  rr_target: DEFAULT_PATTERN_RR_TARGET,
};

/** One-click W/M entry-rule preset; the side is left untouched (auto flags mixed direction). */
export interface PatternQuickPreset {
  id: string;
  label: string;
  patternIds: string[];
}

export const PATTERN_QUICK_PRESETS: PatternQuickPreset[] = [
  { id: "w", label: "W Pattern (bullish)", patternIds: ["w_pattern"] },
  { id: "m", label: "Inverse W / M (bearish)", patternIds: ["inverse_w"] },
  { id: "wm", label: "W or M combo", patternIds: ["w_pattern", "inverse_w"] },
];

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
    trade_plan: {
      ...strategy.trade_plan,
      timeframe: patternTimeframeOf(strategy.trade_plan),
      exit_mode: patternExitModeOf(strategy.trade_plan),
      rr_target: patternRrTargetOf(strategy.trade_plan),
    },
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
  const timeframe = patternTimeframeOf(strategy.trade_plan);
  const exitMode = patternExitModeOf(strategy.trade_plan);
  const rrTarget = patternRrTargetOf(strategy.trade_plan);
  const hold = strategy.trade_plan.holding_bars;
  const holdText = hold === 1 ? "same-day close" : `close of session ${hold}`;
  const riskBits: string[] = [];
  if (strategy.trade_plan.stop_loss_pct > 0) riskBits.push(`SL ${strategy.trade_plan.stop_loss_pct}%`);
  if (strategy.trade_plan.take_profit_pct > 0) riskBits.push(`TP ${strategy.trade_plan.take_profit_pct}%`);
  const riskText = riskBits.length ? `; ${riskBits.join(" / ")} when touched` : "";
  const execBits: string[] = [];
  if (timeframe !== DEFAULT_PATTERN_TIMEFRAME) execBits.push(timeframe);
  if (exitMode === "bracket") execBits.push(`bracket ${formatPatternRr(rrTarget)}`);
  const execText = execBits.length ? ` · ${execBits.join(" · ")}` : "";
  const statuses = new Set(strategy.patterns.map((rule) => rule.status));
  const trigger =
    statuses.size === 1 && statuses.has("confirmed")
      ? "confirms a breakout"
      : statuses.size === 1 && statuses.has("forming")
        ? "is forming (pre-breakout)"
        : "is active (includes pre-breakout forming)";
  return `${sideWord} when ${matchWord} ${expression} ${trigger} on a completed ${timeframe} bar. Enter next session open; exit at ${holdText}${riskText}${execText}. Costs included.`;
}

/**
 * True when two strategies describe the same combo, ignoring the id.
 *
 * Ids alone cannot identify the running combo: `paramsToPatternStrategy`
 * falls back to `CURRENT_PATTERN_COMBO_ID`, which a legacy saved combo may
 * also carry. Comparing name, rules and the (normalized) trade plan keeps an
 * edited current combo from being mistaken for that saved one.
 */
export function patternStrategiesMatchContent(
  a: SavedPatternStrategy,
  b: SavedPatternStrategy,
): boolean {
  if (a.name.trim() !== b.name.trim()) return false;
  if (a.match_mode !== b.match_mode) return false;
  if (a.patterns.length !== b.patterns.length) return false;
  for (let i = 0; i < a.patterns.length; i += 1) {
    const left = a.patterns[i]!;
    const right = b.patterns[i]!;
    if (
      left.pattern_id !== right.pattern_id ||
      left.status !== right.status ||
      left.min_confidence !== right.min_confidence
    ) {
      return false;
    }
  }
  const leftPlan = a.trade_plan;
  const rightPlan = b.trade_plan;
  return (
    leftPlan.side === rightPlan.side &&
    leftPlan.holding_bars === rightPlan.holding_bars &&
    leftPlan.stop_loss_pct === rightPlan.stop_loss_pct &&
    leftPlan.take_profit_pct === rightPlan.take_profit_pct &&
    leftPlan.trade_size === rightPlan.trade_size &&
    patternTimeframeOf(leftPlan) === patternTimeframeOf(rightPlan) &&
    patternExitModeOf(leftPlan) === patternExitModeOf(rightPlan) &&
    patternRrTargetOf(leftPlan) === patternRrTargetOf(rightPlan)
  );
}

export interface PatternLibraryErrorInfo {
  title: string;
  detail: string;
  /** Only transient/network failures are worth retrying. */
  retryable: boolean;
}

/**
 * Turn a raw library-load error string into copy a user can act on.
 *
 * The store only keeps `Error.message` (for API failures that is the server's
 * `detail`, e.g. `invalid_config`), so classify on the message text.
 */
export function describePatternLibraryError(
  raw: string | null | undefined,
): PatternLibraryErrorInfo | null {
  if (!raw || !raw.trim()) return null;
  const message = raw.trim();
  const lower = message.toLowerCase();
  if (/invalid[_\s-]*(saved[_\s-]*)?config|validation|schema|422|version mismatch/.test(lower)) {
    return {
      title: "Saved strategies can't be loaded",
      detail:
        "The saved strategy library contains an invalid configuration. Repair or clear it, then reload.",
      retryable: false,
    };
  }
  if (/unauthor|forbidden|session|token|401|403/.test(lower)) {
    return {
      title: "Saved strategies can't be loaded",
      detail: "Your session may have expired. Sign in again to load your saved strategies.",
      retryable: false,
    };
  }
  if (
    /network|fetch|timeout|timed out|offline|connection|socket|econn|rate limit|429|500|502|503|504|server|internal|unavailable/.test(
      lower,
    )
  ) {
    return {
      title: "Couldn't load saved strategies",
      detail: "The library service couldn't be reached. Check your connection and try again.",
      retryable: true,
    };
  }
  return {
    title: "Couldn't load saved strategies",
    detail: message,
    retryable: false,
  };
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
  const { holdingBars, stopLossPct, takeProfitPct, tradeSize } = PLAN_LIMITS;
  if (
    !Number.isInteger(strategy.trade_plan.holding_bars) ||
    strategy.trade_plan.holding_bars < holdingBars.min ||
    strategy.trade_plan.holding_bars > holdingBars.max
  ) {
    errors.push(`Hold sessions must be ${holdingBars.min}–${holdingBars.max}.`);
  }
  if (
    strategy.trade_plan.stop_loss_pct < stopLossPct.min ||
    strategy.trade_plan.stop_loss_pct > stopLossPct.max
  ) {
    errors.push(`Stop loss % must be ${stopLossPct.min}–${stopLossPct.max}.`);
  }
  if (
    strategy.trade_plan.take_profit_pct < takeProfitPct.min ||
    strategy.trade_plan.take_profit_pct > takeProfitPct.max
  ) {
    errors.push(`Take profit % must be ${takeProfitPct.min}–${takeProfitPct.max}.`);
  }
  if (
    !Number.isInteger(strategy.trade_plan.trade_size) ||
    strategy.trade_plan.trade_size < tradeSize.min ||
    strategy.trade_plan.trade_size > tradeSize.max
  ) {
    errors.push(`Trade size must be ${tradeSize.min}–${tradeSize.max}.`);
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

function _clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function _normalizeStatus(value: unknown): PatternRuleStatus {
  return value === "confirmed" || value === "forming" || value === "any" ? value : "confirmed";
}

function _normalizeSide(value: unknown): PatternTradeSide {
  return value === "long" || value === "short" || value === "auto" ? value : "auto";
}

const TIMEFRAME_ALIASES: Record<string, PatternTimeframe> = {
  "1d": "1D",
  d: "1D",
  day: "1D",
  daily: "1D",
  "1440": "1D",
  "60m": "60m",
  "1h": "60m",
  "60": "60m",
  "30m": "30m",
  "30": "30m",
  "15m": "15m",
  "15": "15m",
  "5m": "5m",
  "5": "5m",
};

/** Canonical timeframe, tolerating legacy minute values and case variants. */
export function normalizePatternTimeframe(value: unknown): PatternTimeframe {
  if (value == null) return DEFAULT_PATTERN_TIMEFRAME;
  const text = typeof value === "number" ? String(Math.round(value)) : String(value).trim();
  if (!text) return DEFAULT_PATTERN_TIMEFRAME;
  return TIMEFRAME_ALIASES[text.toLowerCase()] ?? DEFAULT_PATTERN_TIMEFRAME;
}

export function normalizePatternExitMode(value: unknown): PatternExitMode {
  return value === "bracket" || value === "hold" ? value : DEFAULT_PATTERN_EXIT_MODE;
}

/** Bracket target clamped to 0.5–5; empty/invalid input falls back to 1:2. */
export function normalizePatternRrTarget(value: unknown): number {
  if (value === null || value === undefined || value === "") return DEFAULT_PATTERN_RR_TARGET;
  const num = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(num)) return DEFAULT_PATTERN_RR_TARGET;
  return Math.min(MAX_PATTERN_RR_TARGET, Math.max(MIN_PATTERN_RR_TARGET, num));
}

/** One trade-plan normalizer shared by saved-config parsing and param conversion. */
function _normalizeTradePlan(source: Record<string, unknown>): PatternTradePlan {
  const { holdingBars, stopLossPct, takeProfitPct, tradeSize } = PLAN_LIMITS;
  return {
    side: _normalizeSide(source.side),
    holding_bars: _clamp(_toInt(source.holding_bars, 1), holdingBars.min, holdingBars.max),
    stop_loss_pct: _clamp(_toNumber(source.stop_loss_pct, 0), stopLossPct.min, stopLossPct.max),
    take_profit_pct: _clamp(
      _toNumber(source.take_profit_pct, 0),
      takeProfitPct.min,
      takeProfitPct.max,
    ),
    trade_size: _clamp(_toInt(source.trade_size, 100), tradeSize.min, tradeSize.max),
    timeframe: normalizePatternTimeframe(source.timeframe),
    exit_mode: normalizePatternExitMode(source.exit_mode),
    rr_target: normalizePatternRrTarget(source.rr_target),
  };
}

/** Deduped, known-only pattern rules from a raw saved/param list. */
function _patternRulesFromItems(items: readonly unknown[], max = Infinity): PatternRule[] {
  const seen = new Set<string>();
  const rules: PatternRule[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const patternId = typeof rec.pattern_id === "string" ? rec.pattern_id.trim() : "";
    if (!patternId || !PATTERN_META[patternId] || seen.has(patternId)) continue;
    seen.add(patternId);
    rules.push({
      pattern_id: patternId,
      status: _normalizeStatus(rec.status),
      min_confidence: Math.min(100, Math.max(0, _toNumber(rec.min_confidence, 0))),
    });
    if (rules.length >= max) break;
  }
  return rules;
}

export function patternTimeframeOf(plan: Pick<PatternTradePlan, "timeframe">): PatternTimeframe {
  return normalizePatternTimeframe(plan.timeframe);
}

export function patternExitModeOf(plan: Pick<PatternTradePlan, "exit_mode">): PatternExitMode {
  return normalizePatternExitMode(plan.exit_mode);
}

export function patternRrTargetOf(plan: Pick<PatternTradePlan, "rr_target">): number {
  return normalizePatternRrTarget(plan.rr_target);
}

/** `1:2` / `1:1.5` display for the bracket reward:risk target. */
export function formatPatternRr(rrTarget: number): string {
  const value = normalizePatternRrTarget(rrTarget);
  return `1:${Number(value.toFixed(2))}`;
}

/** Tolerant parser for untrusted saved config (unknown patterns are dropped). */
export function normalizePatternStrategy(raw: unknown): SavedPatternStrategy | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  const id = typeof record.id === "string" ? record.id.trim() : "";
  if (!id) return null;
  const patternsRaw = Array.isArray(record.patterns) ? record.patterns : [];
  const patterns = _patternRulesFromItems(patternsRaw, MAX_PATTERN_RULES);
  if (patterns.length === 0) return null;
  const planRaw = record.trade_plan && typeof record.trade_plan === "object"
    ? (record.trade_plan as Record<string, unknown>)
    : {};
  const trade_plan = _normalizeTradePlan(planRaw);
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
      patterns = Array.isArray(parsed) ? _patternRulesFromItems(parsed) : [];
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
  const trade_plan = _normalizeTradePlan(params);
  const id = typeof params.pattern_strategy_id === "string" && params.pattern_strategy_id.trim()
    ? params.pattern_strategy_id.trim()
    : CURRENT_PATTERN_COMBO_ID;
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
    timeframe: patternTimeframeOf(strategy.trade_plan),
    exit_mode: patternExitModeOf(strategy.trade_plan),
    rr_target: patternRrTargetOf(strategy.trade_plan),
    pattern_strategy_id: strategy.id,
    pattern_strategy_name: strategy.name,
  };
}
