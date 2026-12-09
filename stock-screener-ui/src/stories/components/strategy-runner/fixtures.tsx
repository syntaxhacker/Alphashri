import type { JSX } from "solid-js";
import { Box, UIProvider } from "@/ui";
import type {
  BotInfo,
  StrategyRunnerConfig as StrategyRunnerConfigT,
  StrategyRunnerSummary,
  StrategyRunnerTrade,
} from "@/types/strategyRunner";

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

export const STORY_BOTS: BotInfo[] = [
  { uuid: "bot-orb-1", name: "ORB Morning", strategy_name: "ORB Strategy", strategy_type: "ORB", sl_pct: 1, tp_pct: 1.5, watchlist: ["RELIANCE", "TCS", "NETWEB"] },
  { uuid: "bot-sr-1", name: "SR Fibonacci", strategy_name: "SR Breakout", strategy_type: "SR_BREAKOUT", sl_pct: 1.2, tp_pct: 2.4, watchlist: ["TATASTEEL", "INFY"] },
];

export const STORY_CONFIG_IDLE: StrategyRunnerConfigT = {
  bot_uuids: [],
  date: "",
  end_date: "",
  symbols: [],
};

export const STORY_CONFIG_SELECTED: StrategyRunnerConfigT = {
  bot_uuids: ["bot-orb-1", "bot-sr-1"],
  date: "2026-03-19",
  end_date: "2026-03-20",
  symbols: ["RELIANCE", "TCS", "NETWEB", "TATASTEEL"],
};

export const STORY_TRADES: StrategyRunnerTrade[] = [
  {
    bot_name: "ORB Morning",
    bot_uuid: "bot-orb-1",
    symbol: "RELIANCE",
    side: "LONG",
    entry_price: 2485,
    exit_price: 2512.5,
    pnl: 1100,
    net_pnl: 1042,
    reason: "TP",
    entry_time: "2026-03-20T09:32:00+05:30",
    exit_time: "2026-03-20T11:12:00+05:30",
  },
  {
    bot_name: "ORB Morning",
    bot_uuid: "bot-orb-1",
    symbol: "NETWEB",
    side: "LONG",
    entry_price: 2840,
    exit_price: 2912.5,
    pnl: 1812.5,
    net_pnl: 1769,
    reason: "TP",
    entry_time: "2026-03-20T09:45:00+05:30",
    exit_time: "2026-03-20T12:02:00+05:30",
  },
  {
    bot_name: "SR Fibonacci",
    bot_uuid: "bot-sr-1",
    symbol: "RELIANCE",
    side: "SHORT",
    entry_price: 2508,
    exit_price: 2521,
    pnl: -520,
    net_pnl: -566,
    reason: "SL",
    entry_time: "2026-03-20T10:05:00+05:30",
    exit_time: "2026-03-20T10:41:00+05:30",
  },
  {
    bot_name: "SR Fibonacci",
    bot_uuid: "bot-sr-1",
    symbol: "TCS",
    side: "LONG",
    entry_price: 4012,
    exit_price: 4001,
    pnl: -440,
    net_pnl: -483,
    reason: "EOD",
    entry_time: "2026-03-20T13:10:00+05:30",
    exit_time: "2026-03-20T15:15:00+05:30",
  },
];

export const STORY_SUMMARY: StrategyRunnerSummary = {
  total_trades: 4,
  winners: 2,
  losers: 2,
  win_rate: 50,
  net_pnl: 1762,
  profit_factor: 1.95,
  total_costs: 190.5,
  by_bot: {
    "ORB Morning": {
      trades: STORY_TRADES.slice(0, 2),
      summary: { total_trades: 2, winners: 2, losers: 0, win_rate: 100, net_pnl: 2811, profit_factor: 4.1 },
    },
    "SR Fibonacci": {
      trades: STORY_TRADES.slice(2),
      summary: { total_trades: 2, winners: 0, losers: 2, win_rate: 0, net_pnl: -1049, profit_factor: 0 },
    },
  },
  by_symbol: {
    RELIANCE: { total_trades: 2, winners: 1, losers: 1, win_rate: 50, net_pnl: 476, profit_factor: 1.84, bots_traded: 2, total_bots: 2, best_bot: "ORB Morning" },
    NETWEB: { total_trades: 1, winners: 1, losers: 0, win_rate: 100, net_pnl: 1769, profit_factor: 3.4, bots_traded: 1, total_bots: 2, best_bot: "ORB Morning" },
    TCS: { total_trades: 1, winners: 0, losers: 1, win_rate: 0, net_pnl: -483, profit_factor: 0, bots_traded: 1, total_bots: 2, best_bot: "SR Fibonacci" },
  },
};
