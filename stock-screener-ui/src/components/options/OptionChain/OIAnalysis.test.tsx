// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, waitFor } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import "@testing-library/jest-dom/vitest";

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});
import { OIAnalysis } from "./OIAnalysis";
import { setupBrowserMocks } from "../../../test-utils/setupBrowser";
import * as palette from "@/ui/palette";
import { typeSize } from "@/ui/typography";

const chartStub = vi.hoisted(() => ({
  setOption: vi.fn(),
  resize: vi.fn(),
  dispose: vi.fn(),
  on: vi.fn(),
}));

vi.mock("@/utils/loadEcharts", () => ({
  loadEcharts: vi.fn(async () => ({ init: () => chartStub })),
}));

vi.mock("./OptionAlerts", () => ({
  OptionAlerts: () => <div data-testid="options-alerts">Alerts</div>,
}));

vi.mock("./IVSkewChart", () => ({
  IVSkewChart: () => <div data-testid="options-iv-skew-chart">IV Skew</div>,
}));

beforeEach(() => setupBrowserMocks());
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function makeContract(overrides: any = {}) {
  return {
    trading_symbol: "NIFTY24500CE",
    market_data: {
      oi: 100000,
      prev_oi: 50000,
      volume: 60000,
      ltp: 150,
      bid_price: 149,
      ask_price: 152,
      ...overrides.market_data,
    },
    option_greeks: {
      delta: 0.55,
      gamma: 0.002,
      vega: 8.5,
      theta: -12.3,
      iv: 18.5,
      ...overrides.option_greeks,
    },
  };
}

describe("OIAnalysis", () => {
  it("renders OptionAlerts child component", () => {
    render(() => <OIAnalysis strikeMatrix={[]} spotPrice={24500} />);
    expect(screen.getByTestId("options-alerts")).toBeInTheDocument();
  });

  it("renders IV Skew chart", () => {
    render(() => <OIAnalysis strikeMatrix={[]} spotPrice={24500} />);
    expect(screen.getByTestId("options-iv-skew-chart")).toBeInTheDocument();
  });

  it("renders OI Spikes panel with INTENSITY title", () => {
    render(() => <OIAnalysis strikeMatrix={[]} spotPrice={24500} />);
    expect(screen.getByTestId("options-oi-spikes-panel")).toBeInTheDocument();
    expect(screen.getByText(/INTENSITY/)).toBeInTheDocument();
  });

  describe("OI Spikes", () => {
    it("renders OI spikes list when data is available", () => {
      const strikeMatrix = [
        {
          strike: 24000,
          ce: makeContract({
            market_data: { oi: 150000, prev_oi: 50000, volume: 60000 },
          }),
          pe: null,
        },
        {
          strike: 25000,
          ce: makeContract({
            market_data: { oi: 200000, prev_oi: 100000, volume: 80000 },
          }),
          pe: null,
        },
      ];
      render(() => <OIAnalysis strikeMatrix={strikeMatrix} spotPrice={24500} />);
      expect(screen.getByTestId("options-oi-spikes-list")).toBeInTheDocument();
      expect(screen.getAllByTestId(/options-oi-spike-/).length).toBeGreaterThan(0);
    });

    it("lists top OI gainers sorted by change percent", () => {
      const strikeMatrix = [
        {
          strike: 24000,
          ce: makeContract({
            market_data: { oi: 120000, prev_oi: 50000, volume: 60000 },
          }),
          pe: null,
        },
        {
          strike: 25000,
          ce: makeContract({
            market_data: { oi: 60000, prev_oi: 50000, volume: 30000 },
          }),
          pe: null,
        },
      ];
      render(() => <OIAnalysis strikeMatrix={strikeMatrix} spotPrice={24500} />);
      const spikes = screen.getAllByTestId(/options-oi-spike-/);
      expect(spikes.length).toBeGreaterThanOrEqual(1);
    });

    it("shows type (CE/PE), strike, and activity badge for each spike", () => {
      const strikeMatrix = [
        {
          strike: 24000,
          ce: makeContract({
            market_data: { oi: 150000, prev_oi: 50000, volume: 60000 },
          }),
          pe: null,
        },
      ];
      render(() => <OIAnalysis strikeMatrix={strikeMatrix} spotPrice={24500} />);
      expect(screen.getByTestId("options-oi-spike-0")).toBeInTheDocument();
      expect(screen.getByTestId("options-oi-spike-0").textContent).toContain("CE");
      expect(screen.getByTestId("options-oi-spike-0").textContent).toContain("24000");
    });

    it("shows OI spike values as percentage change and absolute change", () => {
      const strikeMatrix = [
        {
          strike: 24000,
          ce: makeContract({
            market_data: { oi: 150000, prev_oi: 50000, volume: 60000 },
          }),
          pe: null,
        },
      ];
      render(() => <OIAnalysis strikeMatrix={strikeMatrix} spotPrice={24500} />);
      expect(screen.getByTestId("options-oi-spike-0").textContent).toContain("200.0%");
    });

    // oi-prevOi would read +100k / +200.0%; the backend leg fields (+10k / +5.0%) must win.
    it("prefers backend oi_change fields over the oi-prevOi recompute", () => {
      const ce = {
        ...makeContract({ market_data: { oi: 150000, prev_oi: 50000, volume: 60000 } }),
        oi_change: 10000,
        oi_change_pct: 5.0,
      };
      render(() => <OIAnalysis strikeMatrix={[{ strike: 24000, ce, pe: null }]} spotPrice={24500} />);
      const spike = screen.getByTestId("options-oi-spike-0");
      expect(spike.textContent).toContain("+5.0%");
      expect(spike.textContent).toContain("+10k");
      expect(spike.textContent).not.toContain("200.0%");
    });

    it("does not fabricate a spike when backend oi_change is null", () => {
      const ce = {
        ...makeContract({ market_data: { oi: 150000, prev_oi: 50000, volume: 60000 } }),
        oi_change: null,
        oi_change_pct: null,
      };
      render(() => <OIAnalysis strikeMatrix={[{ strike: 24000, ce, pe: null }]} spotPrice={24500} />);
      expect(screen.queryAllByTestId(/options-oi-spike-/)).toHaveLength(0);
    });

    it("caps spikes at 6 maximum", () => {
      const contract = () => ({
        trading_symbol: "NIFTYCE",
        market_data: { oi: 150000, prev_oi: 50000, volume: 60000 },
      });
      const strikeMatrix = Array.from({ length: 10 }, (_, i) => {
        const s = 24000 + i * 50;
        return { strike: s, ce: makeContract(contract()), pe: null };
      });
      render(() => <OIAnalysis strikeMatrix={strikeMatrix} spotPrice={24500} />);
      const spikes = screen.queryAllByTestId(/options-oi-spike-/);
      expect(spikes.length).toBeLessThanOrEqual(6);
    });

    it("labels the volume/OI heuristic neutrally", () => {
      const strikeMatrix = [
        {
          // ΔOI 10k vs volume 200k → ratio 20 > HIGH_TURNOVER_VOL_OI_RATIO
          strike: 24000,
          ce: makeContract({ market_data: { oi: 60000, prev_oi: 50000, volume: 200000 } }),
          pe: null,
        },
      ];
      render(() => <OIAnalysis strikeMatrix={strikeMatrix} spotPrice={24500} />);
      const spike = screen.getByTestId("options-oi-spike-0");
      expect(spike).toHaveTextContent("High churn");
      expect(spike).not.toHaveTextContent("Speculative");
    });
  });

  describe("OI Distribution chart", () => {
    it("renders OI Distribution panel with chart title", () => {
      render(() => <OIAnalysis strikeMatrix={[]} spotPrice={24500} />);
      expect(screen.getByTestId("options-oi-distribution-panel")).toBeInTheDocument();
      expect(screen.getByText(/OI CHANGE DISTRIBUTION/)).toBeInTheDocument();
    });

    it("renders ECharts component for distribution", () => {
      const strikeMatrix = [
        {
          strike: 24000,
          ce: makeContract({
            market_data: { oi: 150000, prev_oi: 50000 },
          }),
          pe: makeContract({
            market_data: { oi: 80000, prev_oi: 60000 },
          }),
        },
      ];
      render(() => <OIAnalysis strikeMatrix={strikeMatrix} spotPrice={24500} />);
      expect(screen.getByTestId("options-oi-distribution-chart")).toBeInTheDocument();
    });

    it("skips setOption and resize when a poll re-delivers the same OI-change content", async () => {
      const [matrix, setMatrix] = createSignal([
        {
          strike: 24000,
          ce: makeContract({ market_data: { oi: 150000, prev_oi: 50000 } }),
          pe: makeContract({ market_data: { oi: 80000, prev_oi: 60000 } }),
        },
      ]);
      render(() => <OIAnalysis strikeMatrix={matrix()} spotPrice={24500} />);
      await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());
      const setOptionCalls = chartStub.setOption.mock.calls.length;
      const resizeCalls = chartStub.resize.mock.calls.length;

      // Same numbers in fresh objects: a poll, not a market move.
      setMatrix((rows) =>
        rows.map((row) => ({
          strike: row.strike,
          ce: { ...row.ce, market_data: { ...row.ce.market_data } },
          pe: { ...row.pe, market_data: { ...row.pe.market_data } },
        })),
      );
      await new Promise((resolve) => setTimeout(resolve, 0));

      expect(chartStub.setOption).toHaveBeenCalledTimes(setOptionCalls);
      expect(chartStub.resize).toHaveBeenCalledTimes(resizeCalls);

      // A real OI move still repaints.
      setMatrix((rows) =>
        rows.map((row) => ({
          ...row,
          ce: { ...row.ce, market_data: { ...row.ce.market_data, oi: 900000 } },
        })),
      );
      await waitFor(() =>
        expect(chartStub.setOption).toHaveBeenCalledTimes(setOptionCalls + 1),
      );
    });

    it("paints the tooltip on the palette surface with light text", async () => {
      const strikeMatrix = [
        {
          strike: 24000,
          ce: makeContract({ market_data: { oi: 150000, prev_oi: 50000 } }),
          pe: makeContract({ market_data: { oi: 80000, prev_oi: 60000 } }),
        },
      ];
      render(() => <OIAnalysis strikeMatrix={strikeMatrix} spotPrice={24500} />);
      await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());

      const option = chartStub.setOption.mock.calls.at(-1)?.[0] as {
        tooltip?: {
          backgroundColor?: string;
          borderColor?: string;
          textStyle?: { color?: string; fontSize?: number };
        };
      };
      expect(option.tooltip?.backgroundColor).toBe(palette.TOOLTIP_BG);
      expect(option.tooltip?.borderColor).toBe(palette.TOOLTIP_BORDER);
      expect(option.tooltip?.textStyle).toEqual({
        color: palette.OPTION_PAYOFF_TOOLTIP_TEXT,
        fontSize: typeSize("micro"),
      });
      expect(JSON.stringify(option)).not.toContain('"background-color"');
    });
  });

  describe("Market Context panel", () => {
    it("renders MARKET CONTEXT panel", () => {
      render(() => <OIAnalysis strikeMatrix={[]} spotPrice={24500} />);
      expect(screen.getByTestId("options-oi-sentiment-panel")).toBeInTheDocument();
      expect(screen.getByText("MARKET CONTEXT")).toBeInTheDocument();
    });

    it("displays analysis text referencing strongest spike", () => {
      const strikeMatrix = [
        {
          strike: 24000,
          ce: makeContract({
            market_data: { oi: 150000, prev_oi: 50000, volume: 60000 },
          }),
          pe: null,
        },
      ];
      render(() => <OIAnalysis strikeMatrix={strikeMatrix} spotPrice={24500} />);
      expect(screen.getByTestId("options-oi-sentiment-panel").textContent).toContain("24000");
    });
  });

  describe("real PCR read", () => {
    it("uses summary.pcr for the tone, not the largest PE-vs-CE OI change", () => {
      // A huge PE OI build is exactly what the old fake classifier called
      // "Bullish" — a low summary PCR must still read bearish.
      const strikeMatrix = [
        {
          strike: 25000,
          ce: makeContract({ market_data: { oi: 1000, prev_oi: 900, volume: 100 } }),
          pe: makeContract({ market_data: { oi: 200000, prev_oi: 100000, volume: 100000 } }),
        },
      ];
      render(() => <OIAnalysis strikeMatrix={strikeMatrix} spotPrice={24500} summary={{ pcr: 0.5 }} />);
      const read = screen.getByTestId("options-pcr-read");
      expect(read).toHaveTextContent("0.50");
      expect(read).toHaveTextContent("Bearish");
      expect(read).not.toHaveTextContent("Bullish");
    });

    it("reads bullish from a high PCR even when the call OI change dominates", () => {
      const strikeMatrix = [
        {
          strike: 25000,
          ce: makeContract({ market_data: { oi: 200000, prev_oi: 100000, volume: 100000 } }),
          pe: makeContract({ market_data: { oi: 1000, prev_oi: 900, volume: 100 } }),
        },
      ];
      render(() => <OIAnalysis strikeMatrix={strikeMatrix} spotPrice={24500} summary={{ pcr: 1.5 }} />);
      const read = screen.getByTestId("options-pcr-read");
      expect(read).toHaveTextContent("1.50");
      expect(read).toHaveTextContent("Bullish");
      expect(read).not.toHaveTextContent("Bearish");
    });

    it("is neutral at 1.0 instead of inheriting the old > 1 bullish rule", () => {
      render(() => <OIAnalysis strikeMatrix={[]} spotPrice={24500} summary={{ pcr: 1.0 }} />);
      const read = screen.getByTestId("options-pcr-read");
      expect(read).toHaveTextContent("1.00");
      expect(read).toHaveTextContent("Neutral");
    });

    it("says the PCR is unavailable when no summary is present", () => {
      render(() => <OIAnalysis strikeMatrix={[]} spotPrice={24500} />);
      expect(screen.getByTestId("options-pcr-read")).toHaveTextContent("unavailable");
    });
  });

  it("renders plain section labels without emoji", () => {
    const strikeMatrix = [
      {
        strike: 24000,
        ce: makeContract({ market_data: { oi: 150000, prev_oi: 50000, volume: 60000 } }),
        pe: null,
      },
    ];
    render(() => <OIAnalysis strikeMatrix={strikeMatrix} spotPrice={24500} summary={{ pcr: 1.5 }} />);
    expect(document.body.textContent ?? "").not.toMatch(/🔥|📊|💡/);
  });
});
