// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import { UIProvider } from "@/ui";
import { ReplayChart } from "./ReplayChart";
import { setupBrowserMocks } from "../../test-utils/setupBrowser";
import { aggregateCandles } from "./ReplayChart";
import type { ReplayChartHandle } from "./ReplayChart";

vi.mock("../chart/TradingChart", () => ({
  TradingChart: (_props: any) => <div data-testid="trading-chart">TradingChart</div>,
}));

const mockSetChartOption = vi.fn();
const mockEChartsInstance = {
  setOption: mockSetChartOption,
  resize: vi.fn(),
  dispose: vi.fn(),
  on: vi.fn(),
};

beforeEach(() => {
  setupBrowserMocks();
  (window as any).echarts = {
    init: vi.fn(() => mockEChartsInstance),
  };
});

afterEach(() => {
  delete (window as any).echarts;
  cleanup();
  vi.clearAllMocks();
});

const baseProps = {
  candlesBySymbol: {},
  trades: [],
  orLevels: [],
  pivotLevels: [],
  high52wLevels: [],
  emaData: {},
  selectedSymbol: "",
  setSelectedSymbol: vi.fn(),
  chartOptions: {
    show_orb_zones: false,
    show_pivot_levels: false,
    show_52w_high: false,
    show_ema: false,
    show_markers: false,
    show_all_trades: false,
  },
  setChartOptions: vi.fn(),
  highlightedTradeId: null,
  onTradeClick: vi.fn(),
};

const hhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

// 1m bars from `startMin`, volume 100 each so bucket volume / 100 = bar count.
function minuteBars(startMin: number, count: number, date?: string) {
  return Array.from({ length: count }, (_, i) => ({
    time: date ? `${date} ${hhmm(startMin + i)}` : hhmm(startMin + i),
    open: 100 + i,
    high: 105 + i,
    low: 95 + i,
    close: 102 + i,
    volume: 100,
  }));
}

// Pre-anchor clock-floor implementation, kept as the 15m identity reference.
function legacyClockFloor(candles: ReturnType<typeof minuteBars>, intervalMin: number) {
  if (intervalMin <= 1 || candles.length === 0) return candles;
  const groups = new Map<string, { open: number; high: number; low: number; close: number; volume: number; time: string }>();
  for (const c of candles) {
    const timeStr = c.time.includes(" ") ? c.time.split(" ")[1] : c.time;
    const parts = timeStr.split(":");
    const totalMin = parseInt(parts[0], 10) * 60 + parseInt(parts[1], 10);
    const groupMin = Math.floor(totalMin / intervalMin) * intervalMin;
    const dateStr = c.time.includes(" ") ? c.time.split(" ")[0] : "";
    const key = `${dateStr} ${hhmm(groupMin)}`;
    const existing = groups.get(key);
    if (existing) {
      existing.high = Math.max(existing.high, c.high);
      existing.low = Math.min(existing.low, c.low);
      existing.close = c.close;
      existing.volume += c.volume;
    } else {
      groups.set(key, { open: c.open, high: c.high, low: c.low, close: c.close, volume: c.volume, time: key });
    }
  }
  return Array.from(groups.values()).sort((a, b) => a.time.localeCompare(b.time));
}

describe("aggregateCandles", () => {
  it("returns raw candles unchanged for 1m interval", () => {
    const candles = [
      { time: "09:15", open: 100, high: 105, low: 98, close: 103, volume: 1000 },
      { time: "09:16", open: 103, high: 106, low: 102, close: 104, volume: 500 },
    ];
    const result = aggregateCandles(candles, 1);
    expect(result).toEqual(candles);
  });

  it("groups candles into interval buckets", () => {
    const candles = [
      { time: "09:15", open: 100, high: 105, low: 98, close: 103, volume: 1000 },
      { time: "09:18", open: 103, high: 107, low: 102, close: 106, volume: 500 },
      { time: "09:22", open: 106, high: 108, low: 104, close: 107, volume: 300 },
    ];
    const result = aggregateCandles(candles, 5);
    expect(result).toHaveLength(2);
  });

  it("sorts aggregated groups by time", () => {
    const candles = [
      { time: "2025-05-09 09:25", open: 110, high: 112, low: 109, close: 111, volume: 400 },
      { time: "2025-05-09 09:10", open: 100, high: 105, low: 98, close: 103, volume: 1000 },
      { time: "2025-05-09 09:15", open: 103, high: 107, low: 102, close: 106, volume: 500 },
    ];
    const result = aggregateCandles(candles, 5);
    expect(result[0].time).toBe("2025-05-09 09:10");
    expect(result[1].time).toBe("2025-05-09 09:15");
    expect(result[2].time).toBe("2025-05-09 09:25");
  });

  it("aggregates OHLCV correctly", () => {
    const candles = [
      { time: "09:15", open: 100, high: 105, low: 98, close: 103, volume: 1000 },
      { time: "09:18", open: 103, high: 107, low: 102, close: 106, volume: 500 },
    ];
    const result = aggregateCandles(candles, 5);
    expect(result).toHaveLength(1);
    expect(result[0].open).toBe(100);
    expect(result[0].high).toBe(107);
    expect(result[0].low).toBe(98);
    expect(result[0].close).toBe(106);
    expect(result[0].volume).toBe(1500);
  });

  it("returns empty array for empty input", () => {
    const result = aggregateCandles([], 5);
    expect(result).toEqual([]);
  });

  it("anchors 60m buckets at the first bar 09:15, first bucket holds 60 bars", () => {
    const result = aggregateCandles(minuteBars(555, 180, "2025-05-09"), 60);
    expect(result.map((c) => c.time)).toEqual([
      "2025-05-09 09:15",
      "2025-05-09 10:15",
      "2025-05-09 11:15",
    ]);
    expect(result[0].volume).toBe(6000);
    expect(result[0].open).toBe(100);
    expect(result[0].high).toBe(164);
    expect(result[0].low).toBe(95);
    expect(result[0].close).toBe(161);
  });

  it("anchors 30m buckets at 09:15 and 09:45", () => {
    const result = aggregateCandles(minuteBars(555, 120, "2025-05-09"), 30);
    expect(result.map((c) => c.time)).toEqual([
      "2025-05-09 09:15",
      "2025-05-09 09:45",
      "2025-05-09 10:15",
      "2025-05-09 10:45",
    ]);
  });

  it("keeps 15m output identical to the previous clock-floor implementation", () => {
    const candles = minuteBars(555, 75, "2025-05-09");
    expect(aggregateCandles(candles, 15)).toEqual(legacyClockFloor(candles, 15));
  });

  it("resets the anchor per calendar day on a multi-day tape", () => {
    const tape = [...minuteBars(555, 120, "2025-05-09"), ...minuteBars(555, 120, "2025-05-10")];
    const result = aggregateCandles(tape, 60);
    expect(result.map((c) => c.time)).toEqual([
      "2025-05-09 09:15",
      "2025-05-09 10:15",
      "2025-05-10 09:15",
      "2025-05-10 10:15",
    ]);
  });

  it("anchors a late-start day at its first bar, not the session grid", () => {
    const tape = [...minuteBars(555, 60, "2025-05-09"), ...minuteBars(647, 60, "2025-05-10")];
    const result = aggregateCandles(tape, 60);
    expect(result.map((c) => c.time)).toEqual(["2025-05-09 09:15", "2025-05-10 10:47"]);
  });

  it("resets the anchor when a bare HH:MM tape wraps to the next day", () => {
    const tape = [...minuteBars(555, 60), ...minuteBars(555, 60)];
    const result = aggregateCandles(tape, 60);
    expect(result.map((c) => c.time)).toEqual(["09:15", "09:15"]);
    expect(result.map((c) => c.volume)).toEqual([6000, 6000]);
  });

  it("merges a trailing stub under 25% of the bucket into the previous bucket", () => {
    const stubbed = aggregateCandles(minuteBars(555, 65, "2025-05-09"), 60);
    expect(stubbed.map((c) => c.time)).toEqual(["2025-05-09 09:15"]);
    expect(stubbed[0].volume).toBe(6500);

    const full = aggregateCandles(minuteBars(555, 75, "2025-05-09"), 60);
    expect(full.map((c) => c.time)).toEqual(["2025-05-09 09:15", "2025-05-09 10:15"]);
    expect(full[1].volume).toBe(1500);
  });

  it("labels ISO-T stamps in IST and converts explicit offsets to IST", () => {
    const isoT = minuteBars(555, 60, "2025-05-09").map((c) => ({
      ...c,
      time: `${c.time.replace(" ", "T")}:00`,
    }));
    expect(aggregateCandles(isoT, 60)[0].time).toBe("2025-05-09T09:15");

    const utc = [
      { time: "2025-05-09T03:45:00Z", open: 100, high: 105, low: 95, close: 102, volume: 100 },
      { time: "2025-05-09T03:46:00Z", open: 101, high: 106, low: 96, close: 103, volume: 100 },
    ];
    const result = aggregateCandles(utc, 5);
    expect(result).toHaveLength(1);
    expect(result[0].time).toBe("2025-05-09T09:15");
  });
});

describe("ReplayChart", () => {
  it("shows empty state message when no symbols available", () => {
    render(() => <UIProvider>
        <ReplayChart {...baseProps} />
      </UIProvider>,
    );
    expect(screen.getByTestId("replay-chart-empty")).toBeInTheDocument();
    expect(screen.getByText("Run a replay to see chart")).toBeInTheDocument();
  });

  it("renders symbol badges for each symbol in candlesBySymbol", () => {
    const props = {
      ...baseProps,
      candlesBySymbol: {
        TCS: [{ time: "09:15", open: 100, high: 105, low: 98, close: 103, volume: 1000 }],
        INFY: [{ time: "09:15", open: 2000, high: 2050, low: 1990, close: 2020, volume: 500 }],
      },
    };
    render(() => <UIProvider>
        <ReplayChart {...props} />
      </UIProvider>,
    );
    expect(screen.getByTestId("symbol-badge-TCS")).toBeInTheDocument();
    expect(screen.getByTestId("symbol-badge-INFY")).toBeInTheDocument();
  });

  it("renders TF preset buttons: 1m, 5m, 15m, 1h, 1D", () => {
    const props = {
      ...baseProps,
      candlesBySymbol: {
        TCS: [{ time: "09:15", open: 100, high: 105, low: 98, close: 103, volume: 1000 }],
      },
    };
    render(() => <UIProvider>
        <ReplayChart {...props} />
      </UIProvider>,
    );
    expect(screen.getByTestId("tf-btn-1m")).toBeInTheDocument();
    expect(screen.getByTestId("tf-btn-5m")).toBeInTheDocument();
    expect(screen.getByTestId("tf-btn-15m")).toBeInTheDocument();
    expect(screen.getByTestId("tf-btn-1h")).toBeInTheDocument();
    expect(screen.getByTestId("tf-btn-1D")).toBeInTheDocument();
  });

  it("renders all switch toggles", () => {
    const props = {
      ...baseProps,
      candlesBySymbol: {
        TCS: [{ time: "09:15", open: 100, high: 105, low: 98, close: 103, volume: 1000 }],
      },
    };
    render(() => <UIProvider>
        <ReplayChart {...props} />
      </UIProvider>,
    );
    expect(screen.getByTestId("replay-show-all-trades")).toBeInTheDocument();
    expect(screen.getByTestId("replay-show-markers")).toBeInTheDocument();
    expect(screen.getByTestId("replay-show-orb")).toBeInTheDocument();
    expect(screen.getByTestId("replay-show-pivot")).toBeInTheDocument();
    expect(screen.getByTestId("replay-show-52w")).toBeInTheDocument();
    expect(screen.getByTestId("replay-show-ema")).toBeInTheDocument();
  });

  it("Show Markers switch is disabled", () => {
    const props = {
      ...baseProps,
      candlesBySymbol: {
        TCS: [{ time: "09:15", open: 100, high: 105, low: 98, close: 103, volume: 1000 }],
      },
    };
    render(() => <UIProvider>
        <ReplayChart {...props} />
      </UIProvider>,
    );
    const markersSwitch = screen.getByTestId("replay-show-markers");
    expect(markersSwitch).toBeDisabled();
  });

  it("active symbol badge renders with symbol text", () => {
    const props = {
      ...baseProps,
      candlesBySymbol: {
        TCS: [{ time: "09:15", open: 100, high: 105, low: 98, close: 103, volume: 1000 }],
        INFY: [{ time: "09:15", open: 2000, high: 2050, low: 1990, close: 2020, volume: 500 }],
      },
      selectedSymbol: "TCS",
    };
    render(() => <UIProvider>
        <ReplayChart {...props} />
      </UIProvider>,
    );
    expect(screen.getByTestId("symbol-badge-TCS")).toBeInTheDocument();
    expect(screen.getByTestId("symbol-badge-INFY")).toBeInTheDocument();
    expect(screen.getByText("TCS")).toBeInTheDocument();
    expect(screen.getByText("INFY")).toBeInTheDocument();
  });

  it("clicking TF preset renders chart", async () => {
    const props = {
      ...baseProps,
      candlesBySymbol: {
        TCS: [
          { time: "09:15", open: 100, high: 105, low: 98, close: 103, volume: 1000 },
          { time: "09:20", open: 103, high: 107, low: 102, close: 106, volume: 500 },
        ],
      },
      selectedSymbol: "TCS",
    };
    render(() => <UIProvider>
        <ReplayChart {...props} />
      </UIProvider>,
    );
    const btn5m = screen.getByTestId("tf-btn-5m");
    await fireEvent.click(btn5m);
    expect(screen.getByTestId("trading-chart")).toBeInTheDocument();
  });

  it("setTimeframe imperative handle is callable", () => {
    const ref = { current: null as ReplayChartHandle | null };
    const props = {
      ...baseProps,
      candlesBySymbol: {
        TCS: [{ time: "09:15", open: 100, high: 105, low: 98, close: 103, volume: 1000 }],
      },
      selectedSymbol: "TCS",
    };
    render(() => <UIProvider>
        <ReplayChart {...props} ref={ref} />
      </UIProvider>,
    );
    expect(ref.current).toBeTruthy();
    ref.current!.setTimeframe(60);
    expect(screen.getByTestId("trading-chart")).toBeInTheDocument();
  });
});
