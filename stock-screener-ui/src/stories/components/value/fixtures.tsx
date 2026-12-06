import type { JSX } from "solid-js";
import { Box, UIProvider } from "@/ui";
import type { ValueFilters, ValueRow } from "@/api/valueScan";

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

export function makeValueRow(overrides: Partial<ValueRow> = {}): ValueRow {
  return {
    symbol: "RELIANCE",
    name: "Reliance Industries",
    exchange: "NSE",
    currency: "INR",
    price: 2450.5,
    change: 1.25,
    mcap_bn: 1650000,
    rev_bn: 102000,
    pe: 9.1,
    ps: 1.2,
    pb: 1.8,
    fcf_yield: 5.4,
    div_yield: 1.1,
    roe: 14.2,
    gross_margin: 32,
    op_margin: 18.5,
    rev_yoy: 8.3,
    eps_yoy: 6.1,
    debt_to_equity: 0.4,
    current_ratio: 1.6,
    rsi: 42,
    vs_200dma: 3.2,
    off_52w_high: -14,
    score: 78,
    subscores: { value: 20, quality: 19, growth: 17, health: 22 },
    peer: { bucket: "Refining & Marketing", pe_median: 11.2, roe_median: 12, fcf_yield_median: 4.1 },
    flags: ["LOW_PE", "HIGH_FCF_YIELD"],
    derived: {
      fcf_yield: 5.4,
      earnings_yield: 11,
      vs_200dma: 3.2,
      off_52w_high: -14,
      distorted_pe: false,
    },
    ...overrides,
  };
}

export const STORY_VALUE_ROWS: ValueRow[] = [
  makeValueRow(),
  makeValueRow({
    symbol: "TCS",
    name: "Tata Consultancy Services",
    price: 3985.25,
    change: -0.85,
    pe: 24.6,
    ps: 6.1,
    fcf_yield: 4.8,
    roe: 44.5,
    off_52w_high: -18.5,
    score: 63,
    subscores: { value: 10, quality: 24, growth: 15, health: 14 },
    peer: { bucket: "IT Services", pe_median: 26.1, roe_median: 38, fcf_yield_median: 5.2 },
    flags: ["HIGH_ROE", "ABOVE_200DMA", "LOW_LEVERAGE"],
  }),
  makeValueRow({
    symbol: "PARTIAL",
    name: "Partial Fundamentals Ltd",
    price: 320,
    change: 0,
    pe: null,
    ps: null,
    pb: null,
    fcf_yield: null,
    roe: null,
    rev_yoy: null,
    off_52w_high: null,
    score: 41,
    subscores: { value: 14, quality: 8, growth: 7, health: 12 },
    peer: { bucket: "Smallcap Industrials", pe_median: null, roe_median: null, fcf_yield_median: null },
    flags: [],
    derived: { fcf_yield: null, earnings_yield: null, vs_200dma: null, off_52w_high: null, distorted_pe: true },
  }),
];

export const STORY_VALUE_FILTERS: ValueFilters = {
  market: "india",
  limit: 100,
  sort: "score",
  max_pe: 15,
  max_ps: 3,
  min_roe: 10,
  min_fcf_yield: 3,
  above_200dma: true,
  sectors: ["Refining & Marketing"],
};

export const STORY_VALUE_SECTORS = ["Refining & Marketing", "IT Services", "Private Banks", "Pharmaceuticals"];
