import type { JSX } from "solid-js";
import { Box, UIProvider } from "@/ui";
import type { StrategyConfig, StrategyPerformance } from "@/types/strategies";
import { DEFAULT_VALUES } from "@/components/strategies/strategyDefaults";
import type { StrategiesPageProps } from "@/components/strategies/types";

/** Dark provider frame: @/ui colour-scheme reads stay deterministic. */
export function Frame(props: { width?: number; height?: number; children: JSX.Element }): JSX.Element {
  return (
    <UIProvider forceColorScheme="dark">
      <Box
        style={{
          width: `${props.width ?? 880}px`,
          "max-width": "100%",
          "min-width": 0,
          ...(props.height != null ? { height: `${props.height}px`, "min-height": 0 } : {}),
          "overflow-x": "auto",
        }}
      >
        {props.children}
      </Box>
    </UIProvider>
  );
}

/** Form values for the param panels: the real DEFAULT_VALUES with a named strategy. */
export const STORY_FORM_VALUES = { ...DEFAULT_VALUES, name: "ORB Morning", description: "Opening-range breakout, 09:15–09:30" };

export function makeStrategyConfig(overrides: Partial<StrategyConfig> = {}): StrategyConfig {
  return {
    id: "cfg-orb-1",
    internal_id: 1,
    name: "ORB Strategy",
    strategy_type: "ORB",
    parent_id: null,
    is_template: true,
    is_active: true,
    is_default: true,
    description: "Opening range breakout template",
    or_minutes: 15,
    sl_pct: 1,
    tp_pct: 1.5,
    min_or_range_pct: 0.8,
    max_or_range_pct: 5,
    max_positions: 5,
    max_capital_per_trade_pct: 20,
    max_daily_loss_pct: 2,
    max_total_exposure_pct: 80,
    risk_per_trade_pct: 1,
    min_trade_value: 10000,
    max_trade_value: 500000,
    cooldown_minutes: 75,
    max_distance_from_or_pct: 0.5,
    entry_threshold_pct: 3,
    min_breakout_pct: 0.5,
    enable_trailing_stop: false,
    trailing_stop_pct: 2,
    trailing_activation_pct: 2,
    max_holding_days: 30,
    cooldown_days: 1,
    enable_filters: true,
    near_high_threshold_pct: 0.5,
    min_bars_since_52w_high: 5,
    ema_fast_period: 9,
    ema_slow_period: 21,
    pivot_type: "classic",
    breakout_buffer_pct: 0.3,
    screener_profiles: [],
    brokerage_pct: 0.03,
    min_brokerage: 20,
    stt_pct: 0.1,
    exchange_pct: 0.00345,
    sebi_pct: 0.0001,
    stamp_pct: 0.003,
    gst_pct: 18,
    created_at: "2026-03-02T09:15:00+05:30",
    updated_at: null,
    enable_shorts: false,
    eod_exit_hour: 15,
    eod_exit_minute: 30,
    custom_watchlist: [],
    ...overrides,
  };
}

export const STORY_TEMPLATES: StrategyConfig[] = [
  makeStrategyConfig({}),
  makeStrategyConfig({
    id: "cfg-sr-2",
    internal_id: 2,
    name: "S/R Breakout",
    strategy_type: "SR_BREAKOUT",
    is_default: false,
    sl_pct: 1.2,
    tp_pct: 2.4,
    max_positions: 4,
    pivot_type: "fibonacci",
  }),
  makeStrategyConfig({
    id: "cfg-52w-3",
    internal_id: 3,
    name: "52W Chaser",
    strategy_type: "52W_CHASER",
    is_default: false,
    sl_pct: 4,
    tp_pct: 9,
    max_positions: 3,
  }),
];

export const STORY_STRATEGIES: StrategyConfig[] = [
  makeStrategyConfig({
    id: "cfg-orb-var1",
    internal_id: 11,
    name: "ORB Morning",
    parent_id: 1,
    is_template: false,
    is_default: false,
    sl_pct: 0.8,
    tp_pct: 1.6,
    max_positions: 3,
  }),
  makeStrategyConfig({
    id: "cfg-orb-var2",
    internal_id: 12,
    name: "ORB Midday",
    parent_id: 1,
    is_template: false,
    is_default: false,
    strategy_type: "ORB",
    sl_pct: 1.1,
    tp_pct: 2,
    max_positions: 4,
  }),
  makeStrategyConfig({
    id: "cfg-sr-var1",
    internal_id: 13,
    name: "SR Fibonacci",
    parent_id: 2,
    is_template: false,
    is_default: false,
    strategy_type: "SR_BREAKOUT",
    sl_pct: 1.5,
    tp_pct: 3,
    max_positions: 2,
  }),
];

export const STORY_PERFORMANCE: StrategyPerformance[] = [
  {
    strategy_id: 11,
    strategy_name: "ORB Morning",
    total_trades: 42,
    winners: 26,
    losers: 16,
    win_rate: 61.9,
    total_pnl: 31800,
    net_pnl: 29450,
  },
  {
    strategy_id: 13,
    strategy_name: "SR Fibonacci",
    total_trades: 18,
    winners: 7,
    losers: 11,
    win_rate: 38.9,
    total_pnl: -6400,
    net_pnl: -7120,
  },
];

export function makeStrategiesPageProps(overrides: Partial<StrategiesPageProps> = {}): StrategiesPageProps {
  const noop = () => undefined;
  return {
    strategies: STORY_STRATEGIES,
    templates: STORY_TEMPLATES,
    performance: STORY_PERFORMANCE,
    bots: [],
    isLoading: false,
    error: null,
    activeView: "tree",
    showCreateModal: false,
    showEditModal: false,
    editingStrategy: null,
    parentTemplate: null,
    onViewChange: noop,
    onEditTemplate: noop,
    onSyncVariations: noop,
    onCreateStrategy: noop,
    onEditStrategy: noop,
    onDeleteStrategy: noop,
    onOpenCreateModal: noop,
    onOpenEditModal: noop,
    onCloseCreateModal: noop,
    onCloseEditModal: noop,
    onCreateFromTemplate: noop,
    onSelectStrategy: noop,
    onUpdate: async () => undefined,
    onRefresh: noop,
    onClearError: noop,
    isAnyBotRunning: false,
    ...overrides,
  };
}
