import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal, onCleanup } from "solid-js";
import type { MarketRow } from "@/types/marketScreener";
import { BarRaceView, type RaceMetricId } from "@/components/market/BarRaceView";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";
import { ChartStage } from "./ChartStage";

type RaceArgs = {
  metric: RaceMetricId;
  scenario: "live" | "empty";
};

const meta: Meta<RaceArgs> = {
  title: "App/Components/BarRaceView",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "PROTOTYPE for Market → Vis 'Bar race' (docs/BAR_RACE_LIVE_PLAN.md, approach A — not yet " +
          "registered in VIS_OPTIONS). ECharts realtimeSort horizontal bars: the top-20 of a 40-name " +
          "candidate pool, tweened over 1.6s between snapshots then held. The Live story ticks a " +
          "seeded mock sequence every 1.4s (the real poll is 5s). Reduced-motion variant forces " +
          "instant swaps via the component's reducedMotion prop; in the app it follows the OS setting. " +
          "Hover/focus or the Pause chip freezes the applied frame.",
      },
    },
  },
  args: { metric: "relvol", scenario: "live" },
  argTypes: {
    metric: {
      control: "inline-radio",
      options: ["relvol", "change", "turnover"],
      description: "Race metric the prototype opens on (selector stays live in the story).",
    },
    scenario: {
      control: "inline-radio",
      options: ["live", "empty"],
      description: "Seeded live sequence or the empty state.",
    },
  },
};
export default meta;
type Story = StoryObj<RaceArgs>;

/** Deterministic PRNG so every viewer sees the same race. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a += 0x6d2b79f5;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const UNIVERSE: ReadonlyArray<readonly [string, string]> = [
  ["RELIANCE", "Energy"], ["HDFCBANK", "Financials"], ["TCS", "IT"], ["INFY", "IT"],
  ["SBIN", "Financials"], ["TATAMOTORS", "Auto"], ["ADANIPORTS", "Infra"],
  ["AXISBANK", "Financials"], ["BAJFINANCE", "Financials"], ["SUNPHARMA", "Pharma"],
  ["TITAN", "Consumer"], ["MARUTI", "Auto"], ["NTPC", "Energy"], ["ITC", "FMCG"],
  ["HINDALCO", "Metals"], ["BHARTIARTL", "Telecom"], ["LT", "Capital Goods"],
  ["ONGC", "Energy"], ["KOTAKBANK", "Financials"], ["TATAPOWER", "Energy"],
  ["CIPLA", "Pharma"], ["GRASIM", "Cement"], ["JSWSTEEL", "Metals"], ["HCLTECH", "IT"],
  ["WIPRO", "IT"], ["ADANIENT", "Conglomerate"], ["TATASTEEL", "Metals"], ["HEROMOTOCO", "Auto"],
  ["EICHERMOT", "Auto"], ["BRITANNIA", "FMCG"], ["NESTLEIND", "FMCG"], ["ULTRACEMCO", "Cement"],
  ["COALINDIA", "Energy"], ["INDUSINDBK", "Financials"], ["BAJAJFINSV", "Financials"],
  ["DIVISLAB", "Pharma"], ["DRREDDY", "Pharma"], ["APOLLOHOSP", "Healthcare"],
  ["SHRIRAMFIN", "Financials"], ["TRENT", "Retail"], ["VBL", "FMCG"],
  ["PIDILITIND", "Chemicals"], ["ASIANPAINT", "Consumer"], ["DMART", "Retail"],
  ["HAVELLS", "Consumer Durables"], ["SIEMENS", "Capital Goods"], ["BEL", "Defence"],
  ["HAL", "Defence"],
];

interface WalkState {
  symbol: string;
  sector: string;
  relVol: number;
  change: number;
  valueTraded: number;
  velocity: number;
}

function seedUniverse(): WalkState[] {
  const rng = mulberry32(20261206);
  return UNIVERSE.map(([symbol, sector], i) => ({
    symbol,
    sector,
    relVol: 0.8 + rng() * 3.4 + (i % 7 === 0 ? 1.6 : 0),
    change: (rng() - 0.42) * 5,
    valueTraded: (0.4 + rng() * 9) * 10_00_00_000,
    velocity: (rng() - 0.5) * 0.5,
  }));
}

function nextFrame(state: WalkState[], rng: () => number): WalkState[] {
  return state.map((s) => {
    s.velocity += (rng() - 0.5) * 0.34;
    s.velocity *= 0.86;
    const relVol = Math.min(9.5, Math.max(0.3, s.relVol + s.velocity + (rng() - 0.5) * 0.5));
    const change = Math.min(7, Math.max(-6, s.change + (rng() - 0.47) * 1.1));
    const valueTraded = Math.max(1_00_00_000, s.valueTraded * (1 + (rng() - 0.44) * 0.1));
    return { ...s, relVol, change, valueTraded };
  });
}

function toRows(state: WalkState[]): MarketRow[] {
  return state.map((s) => ({
    symbol: s.symbol,
    name: `${s.symbol} Ltd`,
    sector: s.sector,
    exchange: "NSE",
    close: 100,
    change: s.change,
    relativeVolume: s.relVol,
    marketCapCr: 5000,
    capTier: "large",
    rsi: null,
    adx: null,
    sma20: null,
    sma50: null,
    sma200: null,
    perfW: null,
    perf1m: null,
    high52w: null,
    low52w: null,
    pos52w: null,
    peRatio: null,
    pbRatio: null,
    dividendYield: null,
    roe: null,
    psRatio: null,
    fcfYield: null,
    revenue: null,
    netIncome: null,
    debtToEquity: null,
    currentRatio: null,
    grossMargin: null,
    operatingMargin: null,
    revYoy: null,
    epsYoy: null,
    volume: 100000,
    avgVolume: 100000,
    gap: null,
    atr: null,
    high: null,
    low: null,
    valueTraded: s.valueTraded,
    to52wHighPct: null,
    from52wLowPct: null,
    rangeVsAtr: null,
    fno: false,
    etf: false,
  }));
}

const raceStory = (args: RaceArgs, opts: { reducedMotion?: boolean; note: string }) =>
  solidStory(() => {
    const rng = mulberry32(987654321);
    const [rows, setRows] = createSignal<MarketRow[]>(
      args.scenario === "empty" ? [] : toRows(seedUniverse()),
    );
    if (args.scenario !== "empty") {
      let state = seedUniverse();
      // Story-only cadence: the app polls every 5s; 1.4s keeps the demo moving.
      const timer = window.setInterval(() => {
        state = nextFrame(state, rng);
        setRows(toRows(state));
      }, 1400);
      onCleanup(() => window.clearInterval(timer));
    }
    return (
      <DemoStack width={1024}>
        <DemoPanel
          title="Bar race · live prototype"
          detail="48 seeded names · frames every 1.4s (app polls 5s) · top-20 of a 40 pool"
          meta={opts.note}
          testId="story-bar-race-frame"
        >
          <ChartStage height={640}>
            <BarRaceView
              rows={rows()}
              currency="INR"
              initialMetric={args.metric}
              reducedMotion={opts.reducedMotion}
              tweenMs={500}
            />
          </ChartStage>
        </DemoPanel>
      </DemoStack>
    );
  });

export const LiveRace: Story = {
  render: (args) =>
    raceStory(args, { note: "app tween 1.6s (0.5s in this demo) then hold · hover/focus or Pause freezes" }),
};

/** Instant swaps only — the prototype's reduced-motion override (OS setting in the app). */
export const ReducedMotion: Story = {
  render: (args) =>
    raceStory(
      { ...args, scenario: "live" },
      { reducedMotion: true, note: "reduced motion forced: frames swap instantly, labels never count" },
    ),
};

/** No eligible rows: explicit empty state instead of an empty canvas. */
export const Empty: Story = {
  render: (args) => raceStory({ ...args, scenario: "empty" }, { note: "no race data in this view" }),
};
