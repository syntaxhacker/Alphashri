// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { describe, it, expect } from "vitest";
import { createSignal } from "solid-js";
import { render, screen, fireEvent, waitFor } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import { FnoRowDetail } from "./FnoScreenerTab";
import type { FnoScreenerRow } from "../../api/fnoScreener";

// Mock the shared core so happy-dom never loads ECharts. Captures the props it
// is called with so the test can assert which row's legs were rendered.
const { captured } = vi.hoisted(() => ({ captured: { props: null as any } }));
vi.mock("@/components/options-dock/PayoffChartCore", () => ({
  PayoffChartCore: (props: any) => {
    captured.props = props;
    return <div data-testid={props["data-testid"]}>{props.legs?.[0]?.strike ?? "-"}</div>;
  },
}));

const rowA: FnoScreenerRow = {
  symbol: "RELIANCE", spot: 2946, d1: 1.25, d5: 4.6, vol_ratio: 1.4, above20: 1,
  setup: "BREAKOUT", call: "CE", strike: 3000, otm_pct: 1.83, premium: 45.5,
  cost_lot: 9100, breakeven: 3045.5, pop: 62, delta: 0.55, gamma: 0.012, theta: -18.5,
  vega: 0.42, iv: 22.5, oi: 125000, volume: 45000, spread_pct: 0.8, move_2pct_est: 3.4,
};
const rowB: FnoScreenerRow = {
  ...rowA,
  symbol: "TCS", spot: 4150, setup: "BASE", call: "PE", strike: 4200, premium: 32,
  cost_lot: 6400, breakeven: 4168, pop: 48, move_2pct_est: 1.2,
};

describe("FnoRowDetail", () => {
  it("rebuilds payoff legs when the row prop changes instead of pinning the first row", async () => {
    function TestHost() {
      const [row, setRow] = createSignal<FnoScreenerRow>(rowA);
      return (
        <>
          <FnoRowDetail row={row()} />
          <button data-testid="switch-row" onClick={() => setRow(rowB)}>
            switch
          </button>
        </>
      );
    }
    render(() => <UIProvider><TestHost /></UIProvider>);

    // Initial render: one long-CE leg built from rowA (strike 3000).
    await waitFor(() => expect(screen.getByTestId("fno-payoff-RELIANCE")).toHaveTextContent("3000"));
    expect(captured.props.legs).toHaveLength(1);
    expect(captured.props.legs[0]).toMatchObject({
      key: "fno-RELIANCE-CE-3000", side: "buy", type: "CE", strike: 3000,
      premium: 45.5, lots: 1, lotSize: 1,
    });

    fireEvent.click(screen.getByTestId("switch-row"));

    // Same `FnoRowDetail` instance, new `props.row`: legs must be rebuilt from
    // rowB (strike 4200). When `legs` is read at body level it stays pinned to
    // rowA forever and this assertion times out.
    await waitFor(() => expect(screen.getByTestId("fno-payoff-TCS")).toHaveTextContent("4200"));
    expect(captured.props.legs[0]).toMatchObject({
      key: "fno-TCS-PE-4200", type: "PE", strike: 4200, premium: 32,
    });
  });

  it("books a PE row as a put, not a call", async () => {
    render(() => (
      <UIProvider>
        <FnoRowDetail row={rowB} />
      </UIProvider>
    ));

    await waitFor(() => expect(captured.props.legs[0].strike).toBe(4200));
    expect(captured.props.legs[0]).toMatchObject({
      key: "fno-TCS-PE-4200", side: "buy", type: "PE", strike: 4200,
    });
  });

  it("reads the type out of the API's strike label, not just the bare token", async () => {
    // The endpoint emits `"4200 PE"` (api/options_screener.py); a bare `=== "PE"`
    // check would silently book this as a call.
    render(() => (
      <UIProvider>
        <FnoRowDetail row={{ ...rowB, call: "4200 PE" }} />
      </UIProvider>
    ));

    await waitFor(() => expect(captured.props.legs[0].strike).toBe(4200));
    expect(captured.props.legs[0].type).toBe("PE");
    expect(captured.props.legs[0].key).toBe("fno-TCS-PE-4200");
  });

  it("prefers wire side=call over a PE contract string (side is authoritative)", async () => {
    render(() => (
      <UIProvider>
        <FnoRowDetail row={{ ...rowB, side: "call", contract: "4200 PE" }} />
      </UIProvider>
    ));

    await waitFor(() => expect(captured.props.legs[0].strike).toBe(4200));
    expect(captured.props.legs[0].type).toBe("CE");
    expect(captured.props.legs[0].key).toBe("fno-TCS-CE-4200");
  });

  it("prefers wire side=put over a CE call string", async () => {
    render(() => (
      <UIProvider>
        <FnoRowDetail row={{ ...rowA, side: "put" }} />
      </UIProvider>
    ));

    await waitFor(() => expect(captured.props.legs[0].strike).toBe(3000));
    expect(captured.props.legs[0].type).toBe("PE");
    expect(captured.props.legs[0].key).toBe("fno-RELIANCE-PE-3000");
  });

  it("accepts CE/PE-encoded side values from the wire", async () => {
    // Parallel lane may emit `side: "PE"` rather than `"put"`; both encodings
    // must book the same leg. Cast until the row type pins the encoding.
    const row = { ...rowA, side: "PE" } as unknown as FnoScreenerRow;
    render(() => (
      <UIProvider>
        <FnoRowDetail row={row} />
      </UIProvider>
    ));

    await waitFor(() => expect(captured.props.legs[0].strike).toBe(3000));
    expect(captured.props.legs[0].type).toBe("PE");
  });

  it("scales the payoff leg by the row's lot_size when present", async () => {
    const row = { ...rowA, lot_size: 250 };
    render(() => (
      <UIProvider>
        <FnoRowDetail row={row} />
      </UIProvider>
    ));

    await waitFor(() => expect(captured.props.legs[0].strike).toBe(3000));
    expect(captured.props.legs[0].lotSize).toBe(250);
  });

  it("uses backend days_to_expiry for the selected expiry over the UTC calc", async () => {
    render(() => (
      <UIProvider>
        <FnoRowDetail
          row={rowA}
          expiry="2026-12-20"
          expiries={[
            { date: "2026-12-13", days_to_expiry: 4 },
            { date: "2026-12-20", days_to_expiry: 5 },
          ]}
        />
      </UIProvider>
    ));

    await waitFor(() => expect(captured.props.legs[0].strike).toBe(3000));
    // 5 backend days, not the ~11 calendar days the UTC calc would derive.
    expect(captured.props.dteYears).toBeCloseTo(5 / 365, 10);
  });

  it("falls back to the UTC calc when expiries lack the selected date", async () => {
    // Future-relative on the component's UTC basis (`expiryYearsFrom` truncates
    // to UTC midnight): a fixed date decays into the decoy's 4 days. UTC+11 for
    // the selected expiry vs a UTC+4 decoy stays distinct at any run date.
    const now = new Date();
    const utcPlusDays = (days: number) =>
      new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) + days * 86_400_000)
        .toISOString()
        .slice(0, 10);
    render(() => (
      <UIProvider>
        <FnoRowDetail
          row={rowA}
          expiry={utcPlusDays(11)}
          expiries={[{ date: utcPlusDays(4), days_to_expiry: 4 }]}
        />
      </UIProvider>
    ));

    await waitFor(() => expect(captured.props.legs[0].strike).toBe(3000));
    expect(captured.props.dteYears).toBeGreaterThan(0);
    expect(captured.props.dteYears).not.toBeCloseTo(4 / 365, 10);
  });

  it("converts vol-point IV to a decimal and derives DTE from the expiry", async () => {
    render(() => (
      <UIProvider>
        <FnoRowDetail row={rowA} expiry="2026-12-20" />
      </UIProvider>
    ));

    await waitFor(() => expect(captured.props.legs[0].strike).toBe(3000));
    expect(captured.props.iv).toBeCloseTo(0.225, 6);
    expect(captured.props.dteYears).toBeGreaterThan(0);
    expect(captured.props.dteYears).toBeLessThanOrEqual(1);
  });

  it("omits DTE when there is no expiry so the core hides ±1σ", async () => {
    render(() => (
      <UIProvider>
        <FnoRowDetail row={rowA} />
      </UIProvider>
    ));

    await waitFor(() => expect(captured.props.legs[0].strike).toBe(3000));
    expect(captured.props.dteYears).toBeUndefined();
  });

  it("renders the professional header with symbol, strike badge and greeks", async () => {
    render(() => (
      <UIProvider>
        <FnoRowDetail row={rowA} expiry="2026-12-20" />
      </UIProvider>
    ));

    await waitFor(() => expect(screen.getByTestId("fno-row-detail")).toBeInTheDocument());
    expect(screen.getByTestId("fno-detail-header")).toBeInTheDocument();
    expect(screen.getByTestId("fno-detail-greeks")).toBeInTheDocument();
    expect(screen.getByTestId("fno-detail-metrics")).toBeInTheDocument();

    // Key metrics are present in the right panel
    expect(screen.getByTestId("fno-detail-premium")).toBeInTheDocument();
    expect(screen.getByTestId("fno-detail-cost")).toBeInTheDocument();
    expect(screen.getByTestId("fno-detail-breakeven")).toBeInTheDocument();
    expect(screen.getByTestId("fno-detail-max-loss")).toBeInTheDocument();
    expect(screen.getByTestId("fno-detail-pop")).toBeInTheDocument();
    expect(screen.getByTestId("fno-detail-d1")).toBeInTheDocument();
    expect(screen.getByTestId("fno-detail-d5")).toBeInTheDocument();
    expect(screen.getByTestId("fno-detail-move2")).toBeInTheDocument();
  });

  it("displays IV and OI in the detail panel", async () => {
    render(() => (
      <UIProvider>
        <FnoRowDetail row={rowA} />
      </UIProvider>
    ));

    await waitFor(() => expect(screen.getByTestId("fno-detail-iv")).toBeInTheDocument());
    expect(screen.getByTestId("fno-detail-oi")).toBeInTheDocument();
  });
});
