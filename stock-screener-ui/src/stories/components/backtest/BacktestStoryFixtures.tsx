import type { JSX } from "solid-js";
import { Box, Notifications, UIProvider } from "@/ui";
import { NEGATIVE, POSITIVE } from "@/ui/palette";
import type {
  BacktestHistoryItem,
  BacktestResponse,
  BacktestResult,
  BacktestStats,
  BacktestTotals,
  PooledRawTrade,
  Strategy,
  StrategyVariation,
  SymbolChartData,
  Trade,
} from "@/types/backtest";
import type { WalkForwardResponse, WalkForwardWindowSummary } from "@/types/walkforward";
import { RAIL_DEFAULT_WIDTH } from "@/components/backtest/useBacktestLayout";

// ---------------------------------------------------------------------------
// Deliberate frames. Every backtest story mounts at the width the component
// really occupies in BacktestPage (src/components/backtest/BacktestPage.tsx):
// rail panels (Config / Results / Trades / Edge AI / Walk-forward) at the
// 440px default rail width, chart surfaces in the ~960px chart column left
// of the rail on a 1440px page, and the page itself full-bleed at 1440×900.
// The frame paints only the page surface (bg-fin-bg) + padding — no chrome,
// no stray scrollbars; inner scrollports stay the components' own.
// ---------------------------------------------------------------------------

export const STORY_RAIL_WIDTH = RAIL_DEFAULT_WIDTH; // 440
export const STORY_CHART_WIDTH = 960;
export const STORY_PAGE_WIDTH = 1440;
export const STORY_PAGE_HEIGHT = 900;

export function BacktestFrame(props: {
  width: number;
  height?: number;
  padded?: boolean;
  children: JSX.Element;
}): JSX.Element {
  // `width` is the SPECIMEN width (the component's real mount width); the
  // 16px frame padding goes OUTSIDE it, so rail specimens stay a true 440px
  // instead of shrinking to 408px (the D1 summary-clipping root cause).
  const pad = props.padded === false ? 0 : 16;
  return (
    <UIProvider forceColorScheme="dark">
      <Box
        className="bg-fin-bg"
        style={{
          width: `min(${props.width + pad * 2}px, 100%)`,
          "max-width": "100%",
          "min-width": 0,
          padding: `${pad}px`,
          "box-sizing": "border-box",
          overflow: "hidden",
          ...(props.height != null ? { height: `${props.height}px`, "min-height": 0 } : {}),
        }}
      >
        {/* Flex column when height is fixed: CollapsiblePanel/table children
            size by flex share (flex: 1 1 0) and need a definite-height flex
            parent, otherwise they collapse to their header strip (D2). */}
        <Box
          style={
            props.height != null
              ? { height: "100%", "min-height": 0, "min-width": 0, display: "flex", "flex-direction": "column" }
              : { "min-width": 0 }
          }
        >
          {props.children}
        </Box>
      </Box>
    </UIProvider>
  );
}

/** Full-page frame: the backtest route at 1440×900, full-bleed (no padding). */
export function BacktestPageFrame(props: { children: JSX.Element }): JSX.Element {
  return (
    <BacktestFrame width={STORY_PAGE_WIDTH} height={STORY_PAGE_HEIGHT} padded={false}>
      {/* The app root mounts the toast host (main.tsx); without it the run
          failure path's showError throws "No toasters registered" and that
          becomes the displayed page error instead of the run failure (D5). */}
      <Notifications>{props.children}</Notifications>
    </BacktestFrame>
  );
}

// ---------------------------------------------------------------------------
// One coherent frozen run, reused across the groups so numbers agree between
// stories: ORB Breakout over NETWEB + SBILIFE + RELIANCE, 90 days, costs on.
// Per-symbol rows sum to the totals (trades 83, net +₹16,800).
// ---------------------------------------------------------------------------

export const STORY_RESULTS: BacktestResult[] = [
  { symbol: "NETWEB", trades: 42, wins: 28, losses: 14, win_rate: 66.7, gross_pnl: 18200, total_costs: 3200, net_pnl: 15000, pf: 1.8, tp_exits: 10, sl_exits: 32, eod_exits: 0 },
  { symbol: "SBILIFE", trades: 18, wins: 11, losses: 7, win_rate: 61.1, gross_pnl: 5600, total_costs: 1100, net_pnl: 4500, pf: 1.6, tp_exits: 7, sl_exits: 11, eod_exits: 0 },
  { symbol: "RELIANCE", trades: 23, wins: 9, losses: 14, win_rate: 39.1, gross_pnl: -1200, total_costs: 1500, net_pnl: -2700, pf: 0.7, tp_exits: 4, sl_exits: 17, eod_exits: 2 },
];

export const STORY_TOTALS_POSITIVE: BacktestTotals = {
  gross_pnl: 22600,
  total_costs: 5800,
  net_pnl: 16800,
  trades: 83,
  win_rate: 57.8,
  pf: 1.6,
  expectancy: 202,
  wins: 48,
  losses: 35,
};

/** Losing single-symbol run (TCS leg of STORY_RESULTS-shaped rows, standalone). */
export const STORY_TOTALS_NEGATIVE: BacktestTotals = {
  gross_pnl: -5100,
  total_costs: 900,
  net_pnl: -6000,
  trades: 18,
  win_rate: 27.8,
  pf: 0.4,
  expectancy: -333,
  wins: 5,
  losses: 13,
};

// NETWEB ORB trades with coherent prices/P&L (gross = Δprice × qty, net = gross − costs).
export const STORY_TRADES: Trade[] = [
  {
    entry_price: 2528.4, exit_price: 2548.1, entry_time: "2026-05-07T09:32:00+05:30", exit_time: "2026-05-07T09:44:00+05:30",
    quantity: 10, gross_pnl: 197, gross_pnl_pct: 0.78, trading_costs: 31, net_pnl: 166, net_pnl_pct: 0.66,
    exit_reason: "TP", hold_duration_minutes: 12, date: "2026-05-07", or_high: 2524.1, or_low: 2496.85, side: "LONG",
  },
  {
    entry_price: 2561.3, exit_price: 2535.6, entry_time: "2026-05-08T09:31:00+05:30", exit_time: "2026-05-08T10:02:00+05:30",
    quantity: 10, gross_pnl: -257, gross_pnl_pct: -1.0, trading_costs: 33, net_pnl: -290, net_pnl_pct: -1.13,
    exit_reason: "SL", hold_duration_minutes: 31, date: "2026-05-08", or_high: 2568.2, or_low: 2541.5, side: "LONG",
  },
  {
    entry_price: 2491.8, exit_price: 2455.2, entry_time: "2026-05-11T09:47:00+05:30", exit_time: "2026-05-11T11:05:00+05:30",
    quantity: 15, gross_pnl: 549, gross_pnl_pct: 1.47, trading_costs: 36, net_pnl: 513, net_pnl_pct: 1.38,
    exit_reason: "TP", hold_duration_minutes: 78, date: "2026-05-11", or_high: 2502.3, or_low: 2478.9, side: "SHORT",
  },
  {
    entry_price: 2519.65, exit_price: 2530.45, entry_time: "2026-05-12T13:05:00+05:30", exit_time: "2026-05-12T15:00:00+05:30",
    quantity: 10, gross_pnl: 108, gross_pnl_pct: 0.43, trading_costs: 29, net_pnl: 79, net_pnl_pct: 0.31,
    exit_reason: "EOD", hold_duration_minutes: 115, date: "2026-05-12", or_high: 2522.7, or_low: 2501.2, side: "LONG",
  },
];

export const STORY_STRATEGIES: Strategy[] = [
  {
    id: "orb",
    name: "ORB Breakout",
    description: "Opening range breakout (15-min OR, long-biased)",
    params: [
      { key: "sl_pct", label: "SL %", type: "number", default: 1, min: 0.1, max: 10, step: 0.1 },
      { key: "tp_pct", label: "TP %", type: "number", default: 2, min: 0.1, max: 20, step: 0.1 },
      { key: "mode", label: "Mode", type: "select", default: "long", options: ["long", "both"] },
      { key: "include_costs", label: "Costs", type: "boolean", default: true },
    ],
  },
  { id: "ema_cross", name: "EMA Cross", description: "9/21 EMA crossover", params: [] },
  { id: "sr_breakout", name: "SR Breakout", description: "Prior-day pivot breakout", params: [] },
  { id: "52w_chaser", name: "52W Chaser", description: "Near 52-week high momentum", params: [] },
];

export const STORY_VARIATIONS: StrategyVariation[] = [
  { id: "var-orb-base", internal_id: 1, name: "ORB Base", strategy_type: "ORB", description: "Base ORB template", is_template: true, is_default: true },
  { id: "var-orb-best", internal_id: 2, name: "ORB Best", strategy_type: "ORB", description: "Auto-research tuned ORB (PF 1.61 on 5-min benchmark)", is_template: true, is_default: false },
];

// ---------------------------------------------------------------------------
// Frozen chart sessions. NETWEB: 30 × 1-min bars 09:15–09:44 on 2026-05-07,
// OR 2496.85–2524.10, breakout entry 09:32 at 2528.40, TP exit 2548.10 at
// 09:44 (STORY_TRADES[0]). SBILIFE: base ~₹412, SL trade 09:20→09:25.
// ---------------------------------------------------------------------------

type CandleTuple = [number, number, number, number, number];

const NETWEB_BARS: CandleTuple[] = [
  [2502.1, 2510.4, 2498.6, 2506.8, 21400], [2506.8, 2512.9, 2501.2, 2503.4, 16800],
  [2503.4, 2518.2, 2500.5, 2514.6, 24100], [2514.6, 2520.3, 2508.1, 2511.9, 19500],
  [2511.9, 2516.4, 2502.8, 2519.3, 22300], [2519.3, 2524.1, 2512.6, 2515.7, 20700],
  [2515.7, 2521.8, 2510.4, 2518.9, 18400], [2518.9, 2523.6, 2513.2, 2516.2, 17200],
  [2516.2, 2522.4, 2511.8, 2520.8, 19900], [2520.8, 2524.0, 2515.1, 2517.4, 17600],
  [2517.4, 2522.9, 2514.3, 2521.1, 20100], [2521.1, 2523.8, 2516.6, 2519.5, 18300],
  [2519.5, 2524.1, 2518.0, 2522.6, 19800], [2522.6, 2523.9, 2518.7, 2520.3, 17100],
  [2520.3, 2524.1, 2519.2, 2523.8, 20500], [2523.8, 2526.2, 2520.6, 2525.9, 26400],
  [2525.9, 2529.7, 2523.1, 2528.4, 31200], [2528.4, 2531.2, 2525.5, 2529.8, 28600],
  [2529.8, 2534.6, 2527.4, 2533.1, 33400], [2533.1, 2536.8, 2530.2, 2534.5, 30100],
  [2534.5, 2539.2, 2532.1, 2537.6, 34800], [2537.6, 2541.3, 2535.0, 2539.4, 31900],
  [2539.4, 2543.8, 2536.7, 2542.1, 35600], [2542.1, 2545.6, 2539.8, 2543.7, 32700],
  [2543.7, 2547.9, 2541.2, 2546.3, 36900], [2546.3, 2549.5, 2543.9, 2547.8, 34200],
  [2547.8, 2550.4, 2545.1, 2548.6, 35800], [2548.6, 2551.2, 2546.3, 2549.4, 33100],
  [2549.4, 2552.0, 2547.0, 2550.1, 30400], [2550.1, 2552.6, 2547.8, 2548.1, 28700],
];

const SBILIFE_BARS: CandleTuple[] = [
  [411.2, 413.6, 409.8, 412.9, 18200], [412.9, 415.1, 411.4, 414.6, 21500],
  [414.6, 415.8, 412.7, 413.1, 19800], [413.1, 414.9, 411.9, 414.2, 20600],
  [414.2, 415.4, 413.0, 414.8, 18900], [414.8, 415.8, 413.6, 415.2, 22400],
  [415.2, 415.6, 412.9, 413.4, 20100], [413.4, 414.1, 411.8, 412.2, 21300],
  [412.2, 413.0, 410.4, 410.9, 23800], [410.9, 411.7, 409.1, 409.6, 26100],
  [409.6, 410.8, 408.3, 408.9, 28400], [408.9, 410.2, 408.6, 409.8, 22900],
  [409.8, 411.3, 409.4, 410.7, 20400], [410.7, 412.4, 410.1, 411.9, 21600],
  [411.9, 412.8, 410.6, 411.2, 19300], [411.2, 412.1, 410.8, 411.6, 18700],
  [411.6, 412.9, 411.0, 412.4, 20200], [412.4, 413.3, 411.7, 412.8, 19800],
  [412.8, 413.9, 412.2, 413.5, 21100], [413.5, 414.4, 412.9, 413.1, 17600],
  [413.1, 414.0, 412.5, 413.8, 19400], [413.8, 414.6, 413.2, 414.1, 20800],
  [414.1, 414.9, 413.6, 414.4, 20100], [414.4, 415.2, 413.9, 414.7, 21500],
  [414.7, 415.5, 414.2, 415.0, 22300], [415.0, 415.7, 414.4, 414.6, 19700],
  [414.6, 415.3, 414.1, 414.9, 18900], [414.9, 415.6, 414.5, 415.2, 20400],
  [415.2, 415.9, 414.8, 415.4, 21200], [415.4, 416.1, 415.0, 415.7, 21800],
];

function barsFrom(tuples: CandleTuple[]) {
  return tuples.map(([open, high, low, close, volume], i) => ({
    time: `2026-05-07T09:${String(15 + i).padStart(2, "0")}:00`,
    date: "2026-05-07",
    date_raw: "2026-05-07",
    time_str: `09:${String(15 + i).padStart(2, "0")}`,
    open, high, low, close, volume,
  }));
}

/** Frozen chart session per symbol, with one marked trade (see header above). */
export function storyChartData(symbol = "NETWEB"): SymbolChartData {
  const isSbilife = symbol === "SBILIFE";
  const candles = barsFrom(isSbilife ? SBILIFE_BARS : NETWEB_BARS);
  const tradeBody = isSbilife
    ? {
        entry_price: 414.2, exit_price: 408.9, quantity: 25, gross_pnl: -132.5, gross_pnl_pct: -1.28,
        trading_costs: 9.4, net_pnl: -141.9, net_pnl_pct: -1.37, exit_reason: "SL" as const,
        hold_duration_minutes: 5, or_high: 415.8, or_low: 408.3,
        entry_time: "2026-05-07T09:20:00", exit_time: "2026-05-07T09:25:00", side: "LONG",
      }
    : {
        entry_price: 2528.4, exit_price: 2548.1, quantity: 10, gross_pnl: 197, gross_pnl_pct: 0.78,
        trading_costs: 31, net_pnl: 166, net_pnl_pct: 0.66, exit_reason: "TP" as const,
        hold_duration_minutes: 12, or_high: 2524.1, or_low: 2496.85,
        entry_time: "2026-05-07T09:32:00", exit_time: "2026-05-07T09:44:00", side: "LONG",
      };
  return {
    symbol,
    candles,
    orb_zones: [{
      date: "2026-05-07", date_raw: "2026-05-07",
      or_high: isSbilife ? 415.8 : 2524.1, or_low: isSbilife ? 408.3 : 2496.85,
      or_end_time: "2026-05-07T09:30:00",
    }],
    pivot_levels: [],
    week52_levels: [],
    trades: [
      { trade_id: 1, type: "entry", time: tradeBody.entry_time, date: "2026-05-07", candle_idx: isSbilife ? 5 : 17, price: tradeBody.entry_price, marker: { symbol: "triangle", color: POSITIVE, size: 10 }, trade: tradeBody },
      { trade_id: 1, type: "exit", time: tradeBody.exit_time, date: "2026-05-07", candle_idx: isSbilife ? 10 : 29, price: tradeBody.exit_price, marker: { symbol: "triangle", color: NEGATIVE, size: 10 }, trade: tradeBody },
    ],
    date_range: { start: "2026-05-07", end: "2026-05-07" },
    total_candles: candles.length,
    total_trades: 1,
  } as unknown as SymbolChartData;
}

// ---------------------------------------------------------------------------
// Pooled trades for the equity curve (exit-ordered nets across symbols).
// Rising: +166/+513/+79/+240/+310 → equity 0 → +₹1,308, no drawdown.
// Drawdown: +900/−350/−620/+180/+840/−420 → peak +900, trough −70 under it
// (Max DD ₹970 = 107.8% of peak), final equity +₹530.
// ---------------------------------------------------------------------------

function pooled(symbol: string, exitTime: string, netPnl: number): PooledRawTrade {
  return { symbol, entry_time: exitTime, exit_time: exitTime, net_pnl: netPnl };
}

export const STORY_POOLED_RISING: PooledRawTrade[] = [
  pooled("NETWEB", "2026-05-07T09:44:00+05:30", 166),
  pooled("SBILIFE", "2026-05-07T11:20:00+05:30", 513),
  pooled("RELIANCE", "2026-05-08T10:15:00+05:30", 79),
  pooled("NETWEB", "2026-05-11T11:05:00+05:30", 240),
  pooled("SBILIFE", "2026-05-12T14:40:00+05:30", 310),
];

export const STORY_POOLED_DRAWDOWN: PooledRawTrade[] = [
  pooled("NETWEB", "2026-05-07T09:44:00+05:30", 900),
  pooled("RELIANCE", "2026-05-08T11:20:00+05:30", -350),
  pooled("NETWEB", "2026-05-11T09:50:00+05:30", -620),
  pooled("SBILIFE", "2026-05-12T13:05:00+05:30", 180),
  pooled("RELIANCE", "2026-05-13T14:40:00+05:30", 840),
  pooled("NETWEB", "2026-05-14T10:15:00+05:30", -420),
];

// ---------------------------------------------------------------------------
// Edge panel stats (backend-canonical shape from BacktestEdgePanel.test.tsx):
// hour 10–11 has no losses → profit_factor null → "PF ∞"; 14–15 all losses.
// ---------------------------------------------------------------------------

export const STORY_EDGE_STATS: BacktestStats = {
  edge: {
    byHour: [
      { key: "10", label: "10–11", count: 5, wins: 4, losses: 1, net_pnl: 500, profit_factor: null, expectancy: 100 },
      { key: "14", label: "14–15", count: 3, wins: 0, losses: 3, net_pnl: -90, profit_factor: 0, expectancy: -30 },
    ],
    bySide: [
      { key: "LONG", label: "Long", count: 6, wins: 4, losses: 2, net_pnl: 650, profit_factor: 2.1, expectancy: 108 },
      { key: "SHORT", label: "Short", count: 2, wins: 0, losses: 2, net_pnl: -240, profit_factor: 0, expectancy: -120 },
    ],
  },
  exits: { TP: 3, SL: 4, EOD: 1 },
};

export const STORY_EDGE_POOLED_PNL: PooledRawTrade[] = [
  { symbol: "NETWEB", net_pnl: 166 },
  { symbol: "NETWEB", net_pnl: -290 },
  { symbol: "SBILIFE", net_pnl: -142 },
  { symbol: "SBILIFE", net_pnl: 310 },
];

// ---------------------------------------------------------------------------
// Saved-run history rows (BacktestHistory.test.tsx shape): populated metrics,
// null Sharpe/MaxDD (dashes), and a null timestamp (date dash).
// ---------------------------------------------------------------------------

export const STORY_HISTORY_ROWS: BacktestHistoryItem[] = [
  {
    id: "bt-1", user_id: 1, strategy_id: "orb", strategy_name: "ORB Best",
    parameters: { days: 90 }, symbols: ["NETWEB", "SBILIFE"],
    metrics: { total_pnl: 12500, total_pnl_pct: 8.4, win_rate: 62.5, total_trades: 16, sharpe_ratio: 1.25, max_drawdown_pct: -12.34 },
    created_at: "2026-05-08T10:30:00.000Z",
  },
  {
    id: "bt-2", user_id: 1, strategy_id: "ema_cross", strategy_name: "EMA Cross",
    parameters: { days: 180 }, symbols: ["NETWEB", "INFY", "SBILIFE", "POWERGRID"],
    metrics: { total_pnl: -4200, total_pnl_pct: -3.1, win_rate: 44.0, total_trades: 27, sharpe_ratio: null, max_drawdown_pct: null },
    created_at: "2026-05-11T09:15:00.000Z",
  },
  {
    id: "bt-3", user_id: 1, strategy_id: "52w_chaser", strategy_name: "52W Chaser",
    parameters: { days: 365 }, symbols: ["NETWEB"],
    metrics: { total_pnl: 6800, total_pnl_pct: 5.2, win_rate: 58.3, total_trades: 12, sharpe_ratio: 0.86, max_drawdown_pct: -8.2 },
    created_at: null,
  },
];

// ---------------------------------------------------------------------------
// Walk-forward: strategies include a week-42 id the panel must filter out of
// its select; the frozen response has window 2 with sanitised-null score/PnL.
// ---------------------------------------------------------------------------

export const STORY_WFO_STRATEGIES: Strategy[] = [
  { id: "orb", name: "ORB Breakout", description: "Opening range breakout", params: [] },
  { id: "ema_cross", name: "EMA Cross", description: "EMA crossover", params: [] },
  { id: "sr_breakout", name: "SR Breakout", description: "Support/resistance breakout", params: [] },
  { id: "accum_breakout", name: "Accum Breakout (week42)", description: "Week-42 strategy, excluded from walk-forward v1", params: [] },
];

function wfoWindow(windowIdx: number, overrides: Partial<WalkForwardWindowSummary> = {}): WalkForwardWindowSummary {
  return {
    window_idx: windowIdx,
    train_start: 0, train_end: 0, test_start: 0, test_end: 0,
    train_start_time: "2026-01-05T09:15:00",
    test_start_time: "2026-01-19T09:15:00",
    chosen_params: { sl_pct: 1, take_profit_pct: 1.5 },
    train_score: 2460,
    test_trade_count: 2,
    test_net_pnl: 612,
    test_dropped_count: 0,
    ...overrides,
  };
}

export const STORY_WFO_RESPONSE: WalkForwardResponse = {
  strategy: "orb",
  requested_strategy: "orb",
  variation_id: null,
  config: {
    strategy: "orb", requested_strategy: "orb",
    symbols: ["NETWEB", "SBILIFE"], days: 90, start: null, end: null,
    params: {}, param_grid: [{ sl_pct: 1, take_profit_pct: 1.5 }],
    window_mode: "days", train_days: 10, test_days: 5, step_days: 5,
    warmup_bars: 0, warmup_days: null, include_costs: true,
    timeframe: 5, score: "net_pnl",
  },
  per_symbol: {
    NETWEB: {
      windows: [
        wfoWindow(0),
        wfoWindow(1, {
          train_start_time: "2026-01-19T09:15:00", test_start_time: "2026-02-02T09:15:00",
          train_score: null, test_trade_count: 0, test_net_pnl: null,
        }),
      ],
      oos_trades: [], oos_trade_count: 2, total_oos_net_pnl: 612,
      oos_gross_pnl: 714, window_count: 2, bars: 1000, sessions: 40,
    },
    SBILIFE: {
      windows: [wfoWindow(0, {
        train_start_time: "2026-01-06T09:15:00", test_start_time: "2026-01-20T09:15:00",
        train_score: 1780, test_trade_count: 3, test_net_pnl: -214,
      })],
      oos_trades: [], oos_trade_count: 3, total_oos_net_pnl: -214,
      oos_gross_pnl: -98, window_count: 1, bars: 980, sessions: 40,
    },
  },
  oos_trades: [],
  totals: {
    oos_net_pnl: 398, oos_gross_pnl: 616, oos_trades: 5, windows: 3,
    symbols_tested: 2, symbols_succeeded: 2, symbols_skipped: 0,
  },
  skipped_symbols: [],
  cache_key: "storybook-fixture",
  run_time: "2026-02-20T00:00:00+05:30",
};

// ---------------------------------------------------------------------------
// Page-level frozen run (BacktestPage story): NETWEB + SBILIFE legs of
// STORY_RESULTS; totals are their exact sums (60 trades, net +₹19,500).
// ---------------------------------------------------------------------------

export const STORY_PAGE_SYMBOLS = ["NETWEB", "SBILIFE"] as const;

export const STORY_PAGE_RESULTS: BacktestResult[] = [STORY_RESULTS[0]!, STORY_RESULTS[1]!];

export const STORY_PAGE_TOTALS: BacktestTotals = {
  gross_pnl: 23800, total_costs: 4300, net_pnl: 19500, trades: 60, win_rate: 65, pf: 1.7,
};

export function pageRunResponse(): BacktestResponse & { chart_data: Record<string, SymbolChartData> } {
  return {
    strategy: "orb",
    variation_id: null,
    config: { symbols: [...STORY_PAGE_SYMBOLS], days: 90, params: {}, include_costs: true },
    run_time: "2026-05-08T10:30:00+05:30",
    results: STORY_PAGE_RESULTS,
    totals: STORY_PAGE_TOTALS,
    skipped_stocks: [],
    chart_data: {
      NETWEB: storyChartData("NETWEB"),
      SBILIFE: storyChartData("SBILIFE"),
    },
  };
}

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

export type BacktestFetchScenario = "immediate" | "pending" | "failing";

/**
 * Network-boundary fetch stub for the composed BacktestPage: every /api/* path
 * the shell can fire is answered with frozen payloads ("pending" never settles
 * the run request; "failing" 500s it). Non-/api requests delegate.
 */
export function stubBacktestPageFetch(runScenario: BacktestFetchScenario): () => void {
  const original = window.fetch;
  const savedConfigs = new Map<string, unknown>();
  const stub: typeof fetch = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method ?? "GET").toUpperCase();

    if (url.includes("/api/backtest/run")) {
      if (runScenario === "pending") return new Promise<Response>(() => {});
      if (runScenario === "failing") return Promise.resolve(jsonResponse({ detail: "Backtest engine unavailable" }, 500));
      return Promise.resolve(jsonResponse(pageRunResponse()));
    }
    if (url.includes("/api/backtest/strategies")) return Promise.resolve(jsonResponse({ strategies: STORY_STRATEGIES }));
    if (url.includes("/api/strategies/variations")) return Promise.resolve(jsonResponse(STORY_VARIATIONS));
    if (url.includes("/api/backtest/history")) return Promise.resolve(jsonResponse({ history: [] }));
    if (url.includes("/api/backtest/chart/")) {
      const segment = url.split("/api/backtest/chart/")[1] ?? "";
      const symbol = decodeURIComponent(segment.split(/[/ ?]/)[0] ?? "");
      return Promise.resolve(jsonResponse(storyChartData(symbol || "NETWEB")));
    }
    if (url.includes("/api/holidays")) return Promise.resolve(jsonResponse({ holidays: [] }));
    if (url.includes("/api/user-configs/")) {
      const scope = decodeURIComponent(url.split("/api/user-configs/")[1]?.split("?")[0] ?? "");
      if (method === "PUT") {
        let config: unknown = { sorting: [], order: [], hidden: [] };
        try {
          const body = JSON.parse(String(init?.body ?? "{}")) as { config?: unknown };
          if (body.config !== undefined) config = body.config;
        } catch {
          // Keep the default config; the echo envelope is all the store reads.
        }
        savedConfigs.set(scope, config);
        return Promise.resolve(jsonResponse({ scope, version: 1, saved: true, updated_at: "2026-05-08T10:30:00+05:30", config }));
      }
      if (method === "DELETE") {
        savedConfigs.delete(scope);
        return Promise.resolve(jsonResponse({ scope, deleted: true }));
      }
      const saved = savedConfigs.get(scope);
      return Promise.resolve(jsonResponse({
        scope, version: 1, saved: saved !== undefined,
        updated_at: saved !== undefined ? "2026-05-08T10:30:00+05:30" : null,
        config: saved ?? { sorting: [], order: [], hidden: [] },
      }));
    }
    if (url.includes("/api/symbols/search")) return Promise.resolve(jsonResponse({ results: [], query: "", total: 0 }));
    if (url.includes("/api/")) {
      return Promise.resolve(jsonResponse({ detail: "Not stubbed in the BacktestPage story" }, 404));
    }
    return original(input, init);
  };
  window.fetch = stub;
  return () => {
    window.fetch = original;
  };
}
