// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, screen } from "@solidjs/testing-library";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import type { MarketRow } from "@/types/marketScreener";
import { QuadrantView } from "./QuadrantView";

// The quadrant is a preset dispatcher: it owns no scale itself, it renders the
// child Vis view that does. The canvas lifecycle is not under test here.
vi.mock("@/utils/loadEcharts", () => ({
  loadEcharts: async () => ({
    init: () => ({
      setOption: () => {},
      dispatchAction: () => {},
      on: () => {},
      resize: () => {},
      dispose: () => {},
    }),
  }),
}));

const row = (symbol: string, marketCapCr: number): MarketRow => ({
  symbol,
  name: `${symbol} Ltd`,
  sector: "Energy",
  exchange: "NSE",
  close: 100,
  change: 1,
  relativeVolume: 1,
  marketCapCr,
  capTier: "mid",
  rsi: 50,
  adx: 25,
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
  volume: null,
  avgVolume: null,
  gap: null,
  atr: null,
  high: null,
  low: null,
  valueTraded: null,
  to52wHighPct: null,
  from52wLowPct: null,
  rangeVsAtr: null,
  fno: false,
  etf: false,
});

afterEach(cleanup);

describe("QuadrantView", () => {
  test("has no scale of its own: its presets draw the child view's capped scale", () => {
    const rows = [
      ...Array.from({ length: 10 }, (_, index) => row(`S${index}`, index + 1)),
      row("BIG", 1_000_000),
    ];
    renderWithProviders(() => (
      <QuadrantView rows={rows} quadrantPreset="momentum" onQuadrantPresetChange={vi.fn()} />
    ));
    // The wrapper renders the preset's child frame (no scale of its own)...
    expect(screen.getByTestId("market-quadrant-view")).toBeInTheDocument();
    // ...and the plotted scale belongs to the child: one mega-cap is capped,
    // so every other bubble keeps a usable radius.
    expect(screen.getByTestId("rsi-adx-size-note")).toHaveTextContent(
      "area ∝ √market cap (scale capped)",
    );
  });
});
