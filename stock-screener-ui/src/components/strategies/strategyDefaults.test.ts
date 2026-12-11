import { describe, expect, test } from "vitest";
import { DEFAULT_VALUES, getInitialValues } from "./strategyDefaults";
import type { StrategyConfig } from "../../types/strategies";

// A strategy payload from an older server: only the legacy "days" key present.
function legacyStrategy(overrides: Record<string, unknown> = {}): StrategyConfig {
  return {
    ...DEFAULT_VALUES,
    id: "strat-1",
    name: "Blind Legacy",
    strategy_type: "BLIND_52W",
    internal_id: 7,
    parent_id: null,
    is_template: false,
    is_active: true,
    is_default: false,
    description: null,
    max_daily_loss_pct: 0.02,
    max_total_exposure_pct: 0.5,
    max_trade_value: 100000,
    min_trade_value: 5000,
    cooldown_minutes: 30,
    max_distance_from_or_pct: 1.5,
    max_distance_from_r1_pct: 2,
    brokerage_pct: 0,
    min_brokerage: 0,
    stt_pct: 0,
    exchange_pct: 0,
    sebi_pct: 0,
    stamp_pct: 0,
    gst_pct: 0,
    created_at: null,
    updated_at: null,
    // Legacy-only payload: no canonical key (DEFAULT_VALUES spread adds one).
    min_bars_since_52w_high: undefined,
    min_days_since_52w_high: 33,
    ...overrides,
  } as unknown as StrategyConfig;
}

describe("strategyDefaults 52W bars naming", () => {
  test("DEFAULT_VALUES carries the canonical bars field at the calibrated 20", () => {
    expect(DEFAULT_VALUES.min_bars_since_52w_high).toBe(20);
  });

  test("edit mode normalises a legacy-only payload to the canonical field", () => {
    const values = getInitialValues({ mode: "edit", strategy: legacyStrategy() });
    expect(values.min_bars_since_52w_high).toBe(33);
  });

  test("canonical field wins when both keys are present", () => {
    const values = getInitialValues({
      mode: "edit",
      strategy: legacyStrategy({ min_bars_since_52w_high: 41 }),
    });
    expect(values.min_bars_since_52w_high).toBe(41);
  });

  test("template mode normalises a legacy-only payload", () => {
    const values = getInitialValues({ mode: "create", template: legacyStrategy() });
    expect(values.min_bars_since_52w_high).toBe(33);
  });
});
