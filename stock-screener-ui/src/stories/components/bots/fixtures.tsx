import type { JSX } from "solid-js";
import { Box, Stack, Text, UIProvider } from "@/ui";
import type {
  AvailableStrategy,
  BotConfig,
  BotPosition,
  BotStatus,
  BotTrade,
  PortfolioSummary,
  StrategyStatus,
} from "@/types/bots";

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

/**
 * Visible labelled section painted into the canvas. StoryFrame's DemoPanel /
 * Specimen no longer paint their title/label, so sections here always paint
 * their heading + note above the specimen.
 */
export function Section(props: {
  label: string;
  note?: string;
  children: JSX.Element;
}): JSX.Element {
  return (
    <Box
      style={{
        width: "100%",
        "max-width": "100%",
        "min-width": 0,
        border: "1px solid var(--color-fin-border)",
        "border-radius": "4px",
        background: "var(--color-fin-surface)",
        padding: "12px",
        "box-sizing": "border-box",
        "overflow-x": "auto",
      }}
    >
      <Stack gap="sm">
        <Stack gap="xs">
          <Text size="xs" fw={700} tt="uppercase" c="primary">{props.label}</Text>
          {props.note ? (
            <Text size="xs" c="dimmed" style={{ "line-height": 1.5 }}>{props.note}</Text>
          ) : null}
        </Stack>
        {props.children}
      </Stack>
    </Box>
  );
}

export function makeBot(overrides: Partial<BotConfig> = {}): BotConfig {
  return {
    id: "bot-orb-1",
    uuid: "uuid-orb-1",
    name: "ORB Morning",
    is_active: true,
    max_total_positions: 10,
    max_total_capital_pct: 0.8,
    max_daily_loss_pct: 0.03,
    live_trading: false,
    strategies: [
      {
        id: "s-orb",
        name: "ORB Strategy",
        strategy_type: "ORB",
        max_positions: 3,
        capital_allocation_pct: 0.5,
        enable_shorts: false,
      },
      {
        id: "s-sr",
        name: "SR Breakout",
        strategy_type: "SR_BREAKOUT",
        max_positions: 2,
        capital_allocation_pct: 0.3,
        enable_shorts: true,
      },
    ],
    created_at: "2026-03-02T09:15:00+05:30",
    updated_at: null,
    running: false,
    pid: null,
    ...overrides,
  };
}

export const BOT_RUNNING = makeBot({ id: "bot-live-1", uuid: "uuid-live-1", name: "SR Intraday", running: true, pid: 4821, live_trading: true });
export const BOT_INACTIVE = makeBot({
  id: "bot-paused-1",
  uuid: "uuid-paused-1",
  name: "52W Chaser",
  is_active: false,
  running: false,
  max_total_positions: 6,
  max_total_capital_pct: 0.5,
  strategies: [
    {
      id: "s-52w",
      name: "52W Chaser",
      strategy_type: "52W_CHASER",
      max_positions: 4,
      capital_allocation_pct: 0.5,
      enable_shorts: false,
    },
  ],
});
export const STORY_BOTS: BotConfig[] = [BOT_RUNNING, makeBot(), BOT_INACTIVE];

export const STORY_PORTFOLIO: PortfolioSummary = {
  initial_capital: 500000,
  cash: 212500,
  margin_used: 85000,
  total_value: 512400,
  total_pnl: 12400,
  total_pnl_pct: 2.48,
  daily_pnl: 1800,
  total_positions: 3,
};

export const STORY_PORTFOLIO_LOSS: PortfolioSummary = {
  ...STORY_PORTFOLIO,
  cash: 480000,
  total_value: 491500,
  total_pnl: -8500,
  total_pnl_pct: -1.7,
  total_positions: 2,
};

export function makeStrategyStatus(overrides: Partial<StrategyStatus> = {}): StrategyStatus {
  return {
    strategy_id: "s-orb",
    strategy_name: "ORB Strategy",
    status: "running",
    active_positions: 2,
    positions_count: 2,
    max_positions: 5,
    allocated_capital: 250000,
    capital_used: 125000,
    capital_used_pct: 50,
    total_pnl: 3400,
    trades_count: 14,
    portfolio_status: null,
    ...overrides,
  };
}

export const STORY_POSITIONS: BotPosition[] = [
  {
    strategy_id: "s-orb",
    strategy_name: "ORB Strategy",
    symbol: "RELIANCE",
    side: "BUY",
    quantity: 40,
    entry_price: 2485,
    current_price: 2512.5,
    unrealized_pnl: 1100,
    unrealized_pnl_pct: 1.11,
    stop_loss: 2450,
    take_profit: 2560,
    entry_time: "2026-03-20T09:32:00+05:30",
  },
  {
    strategy_id: "s-sr",
    strategy_name: "SR Breakout",
    symbol: "TCS",
    side: "SELL",
    quantity: 12,
    entry_price: 4020,
    current_price: 4058,
    unrealized_pnl: -456,
    unrealized_pnl_pct: -0.95,
    stop_loss: 4090,
    take_profit: 3920,
    entry_time: "2026-03-20T10:05:00+05:30",
  },
];

export const STORY_TRADES: BotTrade[] = [
  {
    id: "trade-1",
    symbol: "NETWEB",
    side: "BUY",
    quantity: 25,
    entry_price: 2840,
    exit_price: 2912.5,
    pnl: 1812.5,
    pnl_pct: 2.55,
    net_pnl: 1769,
    realized_pnl: 1812.5,
    strategy_id: "s-orb",
    strategy_name: "ORB Strategy",
    entry_time: "2026-03-20T09:31:00+05:30",
    exit_time: "2026-03-20T11:12:00+05:30",
    exit_reason: "TP",
    is_test: false,
    is_test_data: false,
  },
  {
    id: "trade-2",
    symbol: "TATASTEEL",
    side: "BUY",
    quantity: 300,
    entry_price: 172.4,
    exit_price: 170.1,
    pnl: -690,
    pnl_pct: -1.33,
    net_pnl: -728,
    realized_pnl: -690,
    strategy_id: "s-sr",
    strategy_name: "SR Breakout",
    entry_time: "2026-03-20T10:02:00+05:30",
    exit_time: "2026-03-20T10:47:00+05:30",
    exit_reason: "SL",
    is_test: true,
    is_test_data: false,
  },
];

export const STORY_BOT_STATUS: BotStatus = {
  bot_id: "bot-live-1",
  running: true,
  pid: 4821,
  status: "running",
  portfolio: STORY_PORTFOLIO,
  strategies: {
    "s-orb": makeStrategyStatus(),
    "s-sr": makeStrategyStatus({
      strategy_id: "s-sr",
      strategy_name: "SR Breakout",
      status: "stopped",
      positions_count: 1,
      max_positions: 3,
      allocated_capital: 150000,
      capital_used: 48000,
      capital_used_pct: 32,
      total_pnl: -850,
      trades_count: 6,
    }),
  },
  positions: STORY_POSITIONS,
  last_update: "2026-03-20T11:20:00+05:30",
};

export const STORY_BOT_STATUS_IDLE: BotStatus = {
  bot_id: "bot-orb-1",
  running: false,
  pid: null,
  status: "stopped",
  portfolio: null,
  strategies: {},
  positions: [],
};

function makeAvailableStrategy(overrides: Partial<AvailableStrategy>): AvailableStrategy {
  return {
    id: "s-orb",
    name: "ORB Strategy",
    strategy_type: "ORB",
    is_template: false,
    is_default: false,
    sl_pct: 1,
    tp_pct: 1.5,
    max_positions: 5,
    or_minutes: 15,
    min_or_range_pct: 0.8,
    max_or_range_pct: 5,
    max_distance_from_or_pct: 0.5,
    cooldown_minutes: 75,
    enable_shorts: false,
    eod_exit_hour: 15,
    eod_exit_minute: 15,
    pivot_type: "classic",
    breakout_buffer_pct: 0.3,
    entry_threshold_pct: 3,
    min_breakout_pct: 0.5,
    enable_trailing_stop: false,
    trailing_stop_pct: 2,
    max_holding_days: 30,
    cooldown_days: 1,
    ema_fast_period: 9,
    ema_slow_period: 21,
    ...overrides,
  };
}

export const STORY_AVAILABLE_STRATEGIES: AvailableStrategy[] = [
  makeAvailableStrategy({}),
  makeAvailableStrategy({
    id: "s-sr",
    name: "SR Breakout",
    strategy_type: "SR_BREAKOUT",
    enable_shorts: true,
    pivot_type: "fibonacci",
  }),
  makeAvailableStrategy({
    id: "s-ema",
    name: "EMA Cross",
    strategy_type: "EMA_CROSS",
    eod_exit_minute: 30,
  }),
  makeAvailableStrategy({
    id: "s-tpl",
    name: "ORB Template",
    strategy_type: "ORB",
    is_template: true,
  }),
];
