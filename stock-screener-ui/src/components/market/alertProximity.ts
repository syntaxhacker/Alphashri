import type { WatchlistAlert } from "@/api/watchlist";

export type AlertProximityBand = "far" | "near" | "close";

export interface AlertProximityQuote {
  close?: number | null;
  change?: number | null;
  change1m?: number | null;
  change5m?: number | null;
  change_1m?: number | null;
  change_5m?: number | null;
  sma20?: number | null;
  sma50?: number | null;
  sma200?: number | null;
}

export interface AlertProximityRuleInput {
  kind: string;
  params?: {
    threshold?: number | null;
    threshold_pct?: number | null;
    direction?: string | null;
    period?: number | null;
    timeframe?: string | null;
  } | null;
}

export type AlertProximityRule = AlertProximityRuleInput;

export interface AlertProximity {
  distancePct: number;
  progress: number;
  band: AlertProximityBand;
  displayPctPoints: number | null;
  absoluteDistance: number | null;
}

const PCT_MOVE_DEFAULT_THRESHOLD_PCT: Record<string, number> = {
  pct_move_1m: 0.5,
  pct_move_5m: 3,
  pct_move_day: 5,
};

const SMA_FIELD_BY_PERIOD: Record<number, "sma20" | "sma50" | "sma200"> = {
  20: "sma20",
  50: "sma50",
  200: "sma200",
};

function finitePositive(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

function finiteNumber(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function bandForRemaining(remainingPct: number): AlertProximityBand {
  if (remainingPct < 1) return "close";
  if (remainingPct < 3) return "near";
  return "far";
}

function priceProximity(distancePct: number, absoluteDistance: number): AlertProximity {
  const remainingPct = Math.max(distancePct, 0);
  return {
    distancePct,
    progress: clamp01(1 - remainingPct / 10),
    band: bandForRemaining(remainingPct),
    displayPctPoints: null,
    absoluteDistance,
  };
}

export function alertProximity(
  rule: AlertProximityRuleInput | WatchlistAlert | null | undefined,
  quote: AlertProximityQuote | null | undefined,
): AlertProximity | null {
  if (!rule || !quote) return null;
  const params = (rule.params ?? {}) as AlertProximityRuleInput["params"] & object;
  const kind = rule.kind === "sma20_daily_cross" ? "sma_cross" : rule.kind;

  if (kind === "price_above" || kind === "price_below") {
    const threshold = params.threshold;
    if (!finitePositive(threshold) || !finitePositive(quote.close)) return null;
    const distancePct =
      kind === "price_above"
        ? ((threshold - quote.close) / quote.close) * 100
        : ((quote.close - threshold) / quote.close) * 100;
    return priceProximity(distancePct, Math.abs(threshold - quote.close));
  }

  if (kind === "price_crosses") {
    const threshold = params.threshold;
    if (!finitePositive(threshold) || !finitePositive(quote.close)) return null;
    const distancePct = (Math.abs(quote.close - threshold) / quote.close) * 100;
    return priceProximity(distancePct, Math.abs(threshold - quote.close));
  }

  if (kind === "pct_move_1m" || kind === "pct_move_5m" || kind === "pct_move_day") {
    const defaultThresholdPct = PCT_MOVE_DEFAULT_THRESHOLD_PCT[kind];
    const rawThresholdPct = params.threshold_pct;
    const thresholdPct =
      rawThresholdPct == null ? defaultThresholdPct : rawThresholdPct;
    if (!finitePositive(thresholdPct)) return null;
    const move =
      kind === "pct_move_1m"
        ? (quote.change1m ?? quote.change_1m)
        : kind === "pct_move_5m"
          ? (quote.change5m ?? quote.change_5m)
          : quote.change;
    if (!finiteNumber(move)) return null;
    const directionalMove =
      params.direction === "down" ? -move : params.direction === "up" ? move : Math.abs(move);
    const distancePct = ((thresholdPct - directionalMove) / thresholdPct) * 100;
    return {
      distancePct,
      progress: clamp01(directionalMove / thresholdPct),
      band: bandForRemaining(Math.max(distancePct, 0)),
      displayPctPoints: thresholdPct - directionalMove,
      absoluteDistance: null,
    };
  }

  if (kind === "sma_cross") {
    if (params.timeframe != null && params.timeframe !== "1D") return null;
    const period = params.period ?? 20;
    const field = SMA_FIELD_BY_PERIOD[period];
    if (!field || !finitePositive(quote.close)) return null;
    const sma = quote[field];
    if (!finitePositive(sma)) return null;
    const distancePct = (Math.abs(quote.close - sma) / sma) * 100;
    return priceProximity(distancePct, Math.abs(quote.close - sma));
  }

  return null;
}

export function isPastAlertProximity(proximity: AlertProximity): boolean {
  return proximity.distancePct < 0 || proximity.progress >= 1;
}

export function closestAlertProximity<T extends AlertProximityRuleInput>(
  rules: readonly (T | WatchlistAlert)[] | null | undefined,
  quote: AlertProximityQuote | null | undefined,
): { rule: T | WatchlistAlert; proximity: AlertProximity } | null {
  if (!rules || rules.length === 0) return null;
  let closest: { rule: T | WatchlistAlert; proximity: AlertProximity } | null = null;
  let firstPast: { rule: T | WatchlistAlert; proximity: AlertProximity } | null = null;
  for (const rule of rules) {
    const proximity = alertProximity(rule, quote);
    if (!proximity) continue;
    if (isPastAlertProximity(proximity)) {
      firstPast ??= { rule, proximity };
      continue;
    }
    if (!closest || proximity.distancePct < closest.proximity.distancePct) {
      closest = { rule, proximity };
    }
  }
  return closest ?? firstPast;
}
