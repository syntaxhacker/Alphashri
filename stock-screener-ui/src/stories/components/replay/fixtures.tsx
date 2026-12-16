import type { JSX } from "solid-js";
import { Box, UIProvider } from "@/ui";
import type {
  ReplayCandle,
  ReplayChartOptions,
  ReplayOpenPosition,
  ReplaySummary,
  ReplayTrade,
} from "@/types/replay";
import type { Bar, ReplayTrade as TickTrade } from "@/components/replay/tick";
import { DemoPanel, DemoStack } from "../app/StoryFrame";

/**
 * Replay story frame, matching the StoryFrame exemplar framing
 * (DemoStack width + DemoPanel) used by the sector/app story lanes.
 * The dark UIProvider stays: replay surfaces read @/ui colour-scheme,
 * so the frame pins it deterministic. `width` is a deliberately chosen
 * surface width (1180 page-level, 880 panel-level, component-native
 * for triggers); `height` bounds fill-height flex chains that would
 * otherwise collapse in a Storybook canvas.
 */
export function Frame(props: {
  width?: number;
  height?: number;
  title?: string;
  detail?: string;
  testId?: string;
  children: JSX.Element;
}): JSX.Element {
  return (
    <UIProvider forceColorScheme="dark">
      <DemoStack width={props.width ?? 1180}>
        <DemoPanel
          title={props.title ?? "Replay"}
          detail={props.detail}
          testId={props.testId ?? "story-replay-frame"}
          flush
        >
          {props.height != null ? (
            <Box style={{ height: `${props.height}px`, "min-height": 0, display: "flex", "flex-direction": "column" }}>
              {props.children}
            </Box>
          ) : (
            props.children
          )}
        </DemoPanel>
      </DemoStack>
    </UIProvider>
  );
}

/** Frozen 12-bar NETWEB session, 2026-05-07 09:15–09:26. */
export const REPLAY_CANDLES: ReplayCandle[] = Array.from({ length: 12 }, (_, i) => ({
  time: `2026-05-07 09:${String(15 + i).padStart(2, "0")}`,
  open: 2500 + i * 4,
  high: 2512 + i * 4,
  low: 2496 + i * 4,
  close: 2508 + i * 4,
  volume: 18000 + i * 900,
}));

export const REPLAY_TRADES: ReplayTrade[] = [
  {
    id: 1, strategy: "ORB", symbol: "NETWEB", side: "LONG",
    entry_price: 2508, exit_price: 2548, entry_time: "2026-05-07T09:20:00+05:30", exit_time: "2026-05-07T09:45:00+05:30",
    pnl: 400, net_pnl: 372, costs: 28, exit_reason: "TP", quantity: 10,
  },
  {
    id: 2, strategy: "EMA Cross", symbol: "NETWEB", side: "SHORT",
    entry_price: 2540, exit_price: 2552, entry_time: "2026-05-07T10:05:00+05:30", exit_time: "2026-05-07T10:20:00+05:30",
    pnl: -120, net_pnl: -142, costs: 22, exit_reason: "SL", quantity: 10,
  },
];

export const REPLAY_POSITIONS: ReplayOpenPosition[] = [
  { id: 1, strategy: "ORB", symbol: "NETWEB", side: "LONG", entry_price: 2508, sl: 2492, tp: 2548, entry_time: "2026-05-07T09:20:00+05:30", quantity: 10 },
  { id: 2, strategy: "52W Chaser", symbol: "RELIANCE", side: "SHORT", entry_price: 2980, sl: 3010, tp: 2920, entry_time: "2026-05-07T09:35:00+05:30", quantity: 25 },
];

export const REPLAY_SUMMARY: ReplaySummary = {
  total_trades: 8,
  winners: 5,
  losers: 3,
  win_rate: 62.5,
  profit_factor: 1.8,
  gross_pnl: 2000,
  total_costs: 100,
  net_pnl: 1900,
  strategy_breakdown: {
    ORB: { trades: 3, win_rate: 66.7, net_pnl: 600, profit_factor: 2 },
    "EMA Cross": { trades: 5, win_rate: 60, net_pnl: 1300, profit_factor: 1.7 },
  },
};

export const REPLAY_CHART_OPTIONS: ReplayChartOptions = {
  show_orb_zones: true,
  show_pivot_levels: true,
  show_52w_high: false,
  show_ema: true,
  show_markers: true,
  show_all_trades: true,
};

/** Tick-replay bars: 30 one-minute bars from 2026-09-10 09:15 IST (epoch seconds). */
export const TICK_T0 = 1789000000;

export const TICK_BARS: Bar[] = Array.from({ length: 30 }, (_, i) => ({
  time: TICK_T0 + i * 60,
  open: 2862 + i,
  high: 2870 + i,
  low: 2855 + i,
  close: 2866 + i,
  volume: 9000 + i * 300,
}));

export const TICK_TRADES: TickTrade[] = [
  {
    time: TICK_T0 + 600, exit_time: TICK_T0 + 2400, side: "LONG", kind: "inv",
    entry: 2872, sl: 2844, tp: 2888, exit: 2888, result: "TP", pnl: 16, rr: 0.57,
  },
  {
    time: TICK_T0 + 7200, exit_time: TICK_T0 + 9000, side: "SHORT", kind: "inv",
    entry: 2892, sl: 2922, tp: 2862, exit: 0, result: "TP", pnl: 0, rr: 0,
  },
];
