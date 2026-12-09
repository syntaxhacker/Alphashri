import {
  BACKEND_STRATEGY_DEFAULTS,
  BACKEND_STRATEGY_PARAM_KEYS,
  BACKEND_STRATEGY_PARAM_SCHEMA,
  type BacktestParamValue,
} from "./backtestDefaults.generated";

export { BACKEND_STRATEGY_PARAM_SCHEMA };

/** One generated param-schema entry: nullable min/max/step/options for absent optionals. */
export type BackendStrategyParam = (typeof BACKEND_STRATEGY_PARAM_SCHEMA)[string][number];

// Backend get_params() is the single source for backtest defaults, param
// keys and the param schema: all tables are generated from it by scripts/gen_backtest_defaults.py
// (mirrors the valuePresets.generated.ts precedent), so the defaults used for
// state seeding and URL stripping can never drift from the backend again.
// Keys are the backend run vocabulary verbatim (e.g. orb `sl_pct`); the DB
// variation field names (sl_pct/tp_pct) are mapped onto them in
// state/backtest.ts.
export const strategyParamKeys: Record<string, string[]> = BACKEND_STRATEGY_PARAM_KEYS;

export function getStrategyDefaults(strategyId: string): Record<string, BacktestParamValue> {
  const defaults = BACKEND_STRATEGY_DEFAULTS[strategyId];
  return defaults ? { ...defaults } : {};
}
