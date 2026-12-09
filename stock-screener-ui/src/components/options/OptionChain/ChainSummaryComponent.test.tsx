// @vitest-environment happy-dom
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { render, screen, cleanup } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});
import { ChainSummary } from "./ChainSummary";
import { setupBrowserMocks } from "../../../test-utils/setupBrowser";

beforeEach(() => setupBrowserMocks());
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

describe("ChainSummary component rendering", () => {
  it("renders PCR value", () => {
    render(() => <ChainSummary
        strikeMatrix={[]}
        spotPrice={24500}
        selectedExpiry="25MAY"
        summary={{ pcr: 1.5, max_pain: 24500, expected_move: null, total_ce_oi: 5000, total_pe_oi: 10000 }}
      />);
    expect(screen.getByText("1.50")).toBeInTheDocument();
  });

  it("renders PCR bias bullish when pcr > 1", () => {
    render(() => <ChainSummary
        strikeMatrix={[]}
        spotPrice={24500}
        selectedExpiry="25MAY"
        summary={{ pcr: 1.5, max_pain: 24500, expected_move: null, total_ce_oi: 5000, total_pe_oi: 10000 }}
      />);
    expect(screen.getByText("Bullish bias")).toBeInTheDocument();
  });

  it("renders PCR bias bearish when pcr < 1", () => {
    render(() => <ChainSummary
        strikeMatrix={[]}
        spotPrice={24500}
        selectedExpiry="25MAY"
        summary={{ pcr: 0.5, max_pain: 24500, expected_move: null, total_ce_oi: 10000, total_pe_oi: 5000 }}
      />);
    expect(screen.getByText("Bearish bias")).toBeInTheDocument();
  });

  it("renders a neutral bias when PCR is between the shared cutoffs", () => {
    render(() => <ChainSummary
        strikeMatrix={[]}
        spotPrice={24500}
        selectedExpiry="25MAY"
        summary={{ pcr: 1.0, max_pain: 24500, expected_move: null, total_ce_oi: 10000, total_pe_oi: 10000 }}
      />);
    expect(screen.getByText("Neutral")).toBeInTheDocument();
    expect(screen.queryByText("Bullish bias")).not.toBeInTheDocument();
  });

  it("renders Max Pain value", () => {
    render(() => <ChainSummary
        strikeMatrix={[]}
        spotPrice={24500}
        selectedExpiry="25MAY"
        summary={{ pcr: 1.0, max_pain: 24500, expected_move: null, total_ce_oi: 0, total_pe_oi: 0 }}
      />);
    expect(screen.getByText("24500")).toBeInTheDocument();
  });

  it("renders market range when expected move is available", () => {
    render(() => <ChainSummary
        strikeMatrix={[]}
        spotPrice={24500}
        selectedExpiry="25MAY"
        summary={{
          pcr: 1.0,
          max_pain: 24500,
          expected_move: { lower: 24000, upper: 25000, range: 500 },
          total_ce_oi: 0,
          total_pe_oi: 0,
        }}
      />);
    expect(screen.getByText("24000 - 25000")).toBeInTheDocument();
  });

  it("renders support and resistance strikes", () => {
    const strikeMatrix = [
      { strike: 24000, ce: { market_data: { oi: 1000 } }, pe: { market_data: { oi: 500 } } },
      { strike: 24500, ce: { market_data: { oi: 5000 } }, pe: { market_data: { oi: 200 } } },
      { strike: 25000, ce: { market_data: { oi: 3000 } }, pe: { market_data: { oi: 800 } } },
    ];
    render(() => <ChainSummary
        strikeMatrix={strikeMatrix}
        spotPrice={24500}
        selectedExpiry="25MAY"
        summary={{ pcr: 1.0, max_pain: 24500, expected_move: null, total_ce_oi: 9000, total_pe_oi: 1500 }}
      />);
    expect(screen.getByText("RES 24500")).toBeInTheDocument();
    expect(screen.getByText("SUP 25000")).toBeInTheDocument();
  });

  it("renders — instead of 0.00 when PCR and max pain are backend nulls", () => {
    render(() => <ChainSummary
        strikeMatrix={[]}
        spotPrice={24500}
        selectedExpiry="25MAY"
        summary={{ pcr: null, max_pain: null, expected_move: null, total_ce_oi: 0, total_pe_oi: 0 }}
      />);
    const dashes = screen.getAllByText("—");
    expect(dashes.length).toBeGreaterThanOrEqual(2);
    expect(screen.queryByText("0.00")).not.toBeInTheDocument();
    expect(screen.queryByText(/bias/i)).not.toBeInTheDocument();
  });

  // Argmax CE strike is 24500 / PE 25000; backend walls say 25000 / 24000.
  it("reads RES/SUP from backend levels walls, not the argmax OI strikes", () => {
    const strikeMatrix = [
      { strike: 24000, ce: { market_data: { oi: 1000 } }, pe: { market_data: { oi: 500 } } },
      { strike: 24500, ce: { market_data: { oi: 9000 } }, pe: { market_data: { oi: 200 } } },
      { strike: 25000, ce: { market_data: { oi: 3000 } }, pe: { market_data: { oi: 8000 } } },
    ];
    render(() => <ChainSummary
        strikeMatrix={strikeMatrix}
        spotPrice={24500}
        selectedExpiry="25MAY"
        summary={{ pcr: 1.0, max_pain: 24500, expected_move: null, total_ce_oi: 13000, total_pe_oi: 800 }}
        levels={{ call_walls: [{ strike: 25000 }], put_walls: [{ strike: 24000 }] }}
      />);
    expect(screen.getByText("RES 25000")).toBeInTheDocument();
    expect(screen.getByText("SUP 24000")).toBeInTheDocument();
    expect(screen.queryByText("RES 24500")).not.toBeInTheDocument();
  });

  it("renders data pending when no expected move", () => {
    render(() => <ChainSummary strikeMatrix={[]} spotPrice={24500} selectedExpiry="25MAY" />,
    );
    expect(screen.getByText("Data pending")).toBeInTheDocument();
  });

  it("renders ring progress chart for CE/Put OI ratio", () => {    const strikeMatrix = [
      { strike: 24000, ce: { market_data: { oi: 1000 } }, pe: { market_data: { oi: 500 } } },
      { strike: 24500, ce: { market_data: { oi: 5000 } }, pe: { market_data: { oi: 200 } } },
    ];
    render(() => <ChainSummary
        strikeMatrix={strikeMatrix}
        spotPrice={24500}
        selectedExpiry="25MAY"
        summary={{ pcr: 0.5, max_pain: 24500, expected_move: null, total_ce_oi: 6000, total_pe_oi: 700 }}
      />);
    const pcrCard = screen.getByTestId("options-chain-summary-pcr");
    expect(pcrCard.querySelector("svg")).toBeInTheDocument();
  });

  it("compresses summary into one compact stat row", () => {
    render(() => <ChainSummary
        strikeMatrix={[]}
        spotPrice={24500}
        selectedExpiry="25MAY"
        summary={{ pcr: 1.0, max_pain: 24500, expected_move: null, total_ce_oi: 0, total_pe_oi: 0 }}
      />);
    const row = screen.getByTestId("chain-summary-compact-row");
    expect(row).toBeInTheDocument();
    // All three sections live inside the single row
    expect(row.querySelector('[data-testid="options-chain-summary-pcr"]')).toBeInTheDocument();
    expect(row.querySelector('[data-testid="options-chain-summary-range"]')).toBeInTheDocument();
    expect(row.querySelector('[data-testid="options-chain-summary-max-pain"]')).toBeInTheDocument();
  });
});
