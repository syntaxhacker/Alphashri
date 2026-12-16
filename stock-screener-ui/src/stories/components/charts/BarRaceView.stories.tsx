import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal, onCleanup } from "solid-js";
import type { MarketRow } from "@/types/marketScreener";
import { BarRaceView } from "@/components/market/BarRaceView";
import { solidStory } from "@/stories/solidStory";
import { ChartStoryFrame } from "./chartStoryFrame";
import { ChartStage } from "./ChartStage";

const meta: Meta = {
  title: "App/Charts/BarRaceView",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "PROTOTYPE for Market → Vis 'Bar race' (docs/BAR_RACE_LIVE_PLAN.md, approach A — not yet " +
          "registered in VIS_OPTIONS). ECharts realtimeSort horizontal bars: the top-20 of a 48-name " +
          "candidate pool, tweened between snapshots then held. The live stories tick a seeded mock " +
          "sequence every 1.4s (the real poll is 5s); the metric selector inside the view stays live " +
          "and `initialMetric` (a genuine prop) chooses the opening metric. Reduced-motion forces " +
          "instant swaps via the component's reducedMotion prop; in the app it follows the OS " +
          "setting. Hover/focus or the Pause chip freezes the applied frame. Rows-only: the only " +
          "non-live state is empty.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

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

const raceStory = (opts: {
  live: boolean;
  initialMetric?: "relvol" | "change" | "turnover";
  reducedMotion?: boolean;
  title: string;
  detail: string;
}) =>
  solidStory(() => {
    const rng = mulberry32(987654321);
    const [rows, setRows] = createSignal<MarketRow[]>(opts.live ? toRows(seedUniverse()) : []);
    if (opts.live) {
      let state = seedUniverse();
      // Story-only cadence: the app polls every 5s; 1.4s keeps the demo moving.
      const timer = window.setInterval(() => {
        state = nextFrame(state, rng);
        setRows(toRows(state));
      }, 1400);
      onCleanup(() => window.clearInterval(timer));
    }
    return (
      <ChartStoryFrame title={opts.title} detail={opts.detail}>
        <ChartStage height={640}>
          <BarRaceView
            rows={rows()}
            currency="INR"
            initialMetric={opts.initialMetric ?? "relvol"}
            reducedMotion={opts.reducedMotion}
            tweenMs={500}
          />
        </ChartStage>
      </ChartStoryFrame>
    );
  });

/** Live seeded race on relative volume; app tween is 1.6s (0.5s here) then hold. */
export const LiveRace: Story = {
  name: "Populated · live race (relative volume)",
  render: () =>
    raceStory({
      live: true,
      title: "Bar race · live prototype",
      detail: "48 seeded rows · frames every 1.4s (app polls 5s) · top 20 shown · hover/focus or Pause freezes",
    }),
};

/** Same seeded sequence opening on turnover — the in-view metric selector is live. */
export const TurnoverRace: Story = {
  name: "Populated · live race (turnover)",
  render: () =>
    raceStory({
      live: true,
      initialMetric: "turnover",
      title: "Bar race · turnover",
      detail: "initialMetric=turnover · ₹ value traded · selector inside the view stays live",
    }),
};

/** Instant swaps only — the prototype's reduced-motion override (OS setting in the app). */
export const ReducedMotion: Story = {
  name: "Populated · reduced motion",
  render: () =>
    raceStory({
      live: true,
      reducedMotion: true,
      title: "Bar race · reduced motion",
      detail: "reduced motion forced: frames swap instantly, labels never count",
    }),
};

/** No eligible rows: explicit empty state instead of an empty canvas. */
export const Empty: Story = {
  name: "Empty · no race data",
  render: () =>
    raceStory({ live: false, title: "Bar race · empty", detail: "no race data in this view" }),
};
