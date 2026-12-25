import { describe, expect, it } from "vitest";
import {
  BACKEND_STRATEGY_PARAM_SCHEMA,
  strategyParamKeys,
  getStrategyDefaults,
} from "./backtestDefaults";

// Expected values are backend `get_params()` defaults (backtest/strategies/*),
// the single source now mirrored by scripts/gen_backtest_defaults.py into
// backtestDefaults.generated.ts. Orb: sl_pct 1.0 / take_profit_pct 1.2 /
// breakout_buffer_pct 0.3 (orb.py get_params).
describe("strategyParamKeys", () => {
  it("has keys for all strategies", () => {
    expect(strategyParamKeys).toHaveProperty("orb");
    expect(strategyParamKeys).toHaveProperty("sr_breakout");
    expect(strategyParamKeys).toHaveProperty("52w_chaser");
    expect(strategyParamKeys).toHaveProperty("52w_target");
    expect(strategyParamKeys).toHaveProperty("ema_cross");
    expect(strategyParamKeys).toHaveProperty("ema_cross_daily");
    expect(strategyParamKeys).toHaveProperty("smc");
  });

  it("orb keys are the backend get_params keys incl breakout_buffer_pct", () => {
    expect(strategyParamKeys.orb).toEqual([
      "or_minutes",
      "timeframe",
      "sl_pct",
      "take_profit_pct",
      "trade_size",
      "cooldown_bars",
      "enable_shorts",
      "breakout_buffer_pct",
    ]);
  });

  it("sr_breakout keys are the backend get_params keys", () => {
    expect(strategyParamKeys.sr_breakout).toEqual([
      "pivot_type",
      "breakout_buffer_pct",
      "timeframe",
      "stop_loss_pct",
      "take_profit_pct",
      "trade_size",
      "cooldown_bars",
      "enable_shorts",
    ]);
  });

  it("52w_chaser keys are the backend get_params keys", () => {
    expect(strategyParamKeys["52w_chaser"]).toEqual([
      "entry_threshold_pct",
      "stop_loss_pct",
      "take_profit_pct",
      "enable_trailing_stop",
      "trailing_stop_pct",
      "trailing_activation_pct",
      "max_holding_days",
      "cooldown_days",
      "trade_size",
      "enable_filters",
    ]);
  });

  it("52w_target keys are the backend get_params keys (no take_profit_pct)", () => {
    expect(strategyParamKeys["52w_target"]).toEqual([
      "entry_threshold_pct",
      "stop_loss_pct",
      "trailing_stop_pct",
      "max_holding_days",
      "cooldown_days",
      "trade_size",
    ]);
  });

  it("ema_cross keys are the backend get_params keys incl C04 rules", () => {
    expect(strategyParamKeys.ema_cross).toEqual([
      "ema_fast_period",
      "ema_slow_period",
      "stop_loss_pct",
      "take_profit_pct",
      "timeframe",
      "trade_size",
      "enable_shorts",
      "cooldown_bars",
      "include_costs",
      "min_day_return_pct",
      "exit_on_reverse_cross",
      "trail_arm_pct",
      "trail_giveback_pct",
      "no_entry_after_min",
    ]);
  });

  // The QA seed ships EMA 9/21 and 8/20 crossover presets; both pairs must be
  // editable in the strategy form, i.e. inside the backend param schema bounds.
  it("ema_cross schema accepts the seeded 9/21 and 8/20 preset pairs", () => {
    const schema = BACKEND_STRATEGY_PARAM_SCHEMA.ema_cross;
    const fast = schema.find((param) => param.key === "ema_fast_period");
    const slow = schema.find((param) => param.key === "ema_slow_period");

    for (const [fastPeriod, slowPeriod] of [
      [9, 21],
      [8, 20],
    ]) {
      expect(fastPeriod).toBeGreaterThanOrEqual(fast?.min ?? 0);
      expect(fastPeriod).toBeLessThanOrEqual(fast?.max ?? Infinity);
      expect(slowPeriod).toBeGreaterThanOrEqual(slow?.min ?? 0);
      expect(slowPeriod).toBeLessThanOrEqual(slow?.max ?? Infinity);
      expect(fastPeriod).toBeLessThan(slowPeriod);
    }
  });

  it("ema_cross_daily keys are the backend get_params keys (1D long-hold)", () => {
    expect(strategyParamKeys.ema_cross_daily).toEqual([
      "ema_fast_period",
      "ema_slow_period",
      "stop_loss_pct",
      "take_profit_pct",
      "risk_reward",
      "trail_arm_pct",
      "trail_giveback_pct",
      "exit_on_reverse_cross",
      "cooldown_bars",
      "max_hold_bars",
      "enable_shorts",
      "timeframe",
      "trade_size",
      "include_costs",
    ]);
  });

  // First-class 1D strategy id (not in INTRADAY_ONLY_IDS), so its own schema
  // carries the verified long-hold bounds without widening intraday ema_cross.
  it("ema_cross_daily schema bounds cover the locked 1D long-hold parameters", () => {
    const byKey = Object.fromEntries(
      BACKEND_STRATEGY_PARAM_SCHEMA.ema_cross_daily.map((param) => [param.key, param]),
    );
    for (const [key, value] of Object.entries({
      ema_fast_period: 9,
      ema_slow_period: 21,
      stop_loss_pct: 3.0,
      take_profit_pct: 6.0,
      cooldown_bars: 6,
      max_hold_bars: 20,
      trail_arm_pct: 2.0,
      trail_giveback_pct: 1.0,
      timeframe: 1440,
    })) {
      const param = byKey[key];
      expect(param).toBeDefined();
      expect(value).toBeGreaterThanOrEqual(param?.min ?? -Infinity);
      expect(value).toBeLessThanOrEqual(param?.max ?? Infinity);
    }
    expect(byKey.risk_reward.default).toBe("1:2");
    expect(byKey.exit_on_reverse_cross.default).toBe(true);
    expect(byKey.enable_shorts.default).toBe(false);
  });
});

describe("getStrategyDefaults", () => {
  it("orb returns backend get_params defaults", () => {
    expect(getStrategyDefaults("orb")).toEqual({
      or_minutes: 45,
      timeframe: "5",
      sl_pct: 1.0,
      take_profit_pct: 1.2,
      trade_size: 100,
      cooldown_bars: 3,
      enable_shorts: false,
      breakout_buffer_pct: 0.3,
    });
  });

  it("sr_breakout returns backend get_params defaults", () => {
    expect(getStrategyDefaults("sr_breakout")).toEqual({
      pivot_type: "classic",
      breakout_buffer_pct: 0.1,
      timeframe: "5",
      stop_loss_pct: 0.5,
      take_profit_pct: 1.5,
      trade_size: 100,
      cooldown_bars: 3,
      enable_shorts: false,
    });
  });

  // Canonical values live in trading/week52/defaults.py (via the backend
  // strategies' get_params); parity is guarded by
  // tests/test_week52_defaults_parity.py.
  it("52w_chaser returns backend get_params defaults", () => {
    expect(getStrategyDefaults("52w_chaser")).toEqual({
      entry_threshold_pct: 3.0,
      stop_loss_pct: 2.0,
      take_profit_pct: 3.0,
      enable_trailing_stop: false,
      trailing_stop_pct: 2.0,
      trailing_activation_pct: 3.0,
      max_holding_days: 30,
      cooldown_days: 30,
      trade_size: 100,
      enable_filters: false,
    });
  });

  it("52w_target returns backend get_params defaults", () => {
    expect(getStrategyDefaults("52w_target")).toEqual({
      entry_threshold_pct: 2.0,
      stop_loss_pct: 2.0,
      trailing_stop_pct: 2.0,
      max_holding_days: 15,
      cooldown_days: 7,
      trade_size: 100,
    });
  });

  it("ema_cross returns backend get_params defaults (C04 RR 1:2 rule set)", () => {
    expect(getStrategyDefaults("ema_cross")).toEqual({
      ema_fast_period: 9,
      ema_slow_period: 21,
      stop_loss_pct: 1.0,
      take_profit_pct: 2.0,
      timeframe: 5,
      trade_size: 100,
      enable_shorts: false,
      cooldown_bars: 3,
      include_costs: true,
      min_day_return_pct: 1.0,
      exit_on_reverse_cross: false,
      trail_arm_pct: 0.2,
      trail_giveback_pct: 0.1,
      no_entry_after_min: 925,
    });
  });

  it("ema_cross_daily returns the locked 1D long-hold defaults", () => {
    expect(getStrategyDefaults("ema_cross_daily")).toEqual({
      ema_fast_period: 9,
      ema_slow_period: 21,
      stop_loss_pct: 3.0,
      take_profit_pct: 6.0,
      risk_reward: "1:2",
      trail_arm_pct: 2.0,
      trail_giveback_pct: 1.0,
      exit_on_reverse_cross: true,
      cooldown_bars: 6,
      max_hold_bars: 20,
      enable_shorts: false,
      timeframe: 1440,
      trade_size: 100,
      include_costs: true,
    });
  });

  it("returns empty object for unknown strategy", () => {
    expect(getStrategyDefaults("unknown_strategy")).toEqual({});
  });

  it("returns empty object for empty string", () => {
    expect(getStrategyDefaults("")).toEqual({});
  });

  it("handles case sensitivity", () => {
    expect(getStrategyDefaults("ORB")).toEqual({});
  });

  it("returns a copy callers cannot mutate into the generated table", () => {
    const first = getStrategyDefaults("orb");
    first.sl_pct = 999;
    expect(getStrategyDefaults("orb").sl_pct).toBe(1.0);
  });

  it("all defaults contain non-zero trade_size", () => {
    expect(getStrategyDefaults("orb").trade_size).toBeGreaterThan(0);
    expect(getStrategyDefaults("sr_breakout").trade_size).toBeGreaterThan(0);
    expect(getStrategyDefaults("52w_chaser").trade_size).toBeGreaterThan(0);
    expect(getStrategyDefaults("52w_target").trade_size).toBeGreaterThan(0);
    expect(getStrategyDefaults("ema_cross").trade_size).toBeGreaterThan(0);
    expect(getStrategyDefaults("ema_cross_daily").trade_size).toBeGreaterThan(0);
  });

  it("strategies with SL/TP have positive values", () => {
    expect(getStrategyDefaults("orb").sl_pct).toBeGreaterThan(0);
    expect(getStrategyDefaults("orb").take_profit_pct).toBeGreaterThan(0);
    expect(getStrategyDefaults("sr_breakout").stop_loss_pct).toBeGreaterThan(0);
    expect(getStrategyDefaults("sr_breakout").take_profit_pct).toBeGreaterThan(0);
  });
});
