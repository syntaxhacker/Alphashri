// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, within, waitFor, fireEvent } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import { SymbolDockContext } from "../common/symbolDockContext";
import { FnoScreenerTab } from "./FnoScreenerTab";
import { buildFnoScreenerUrl, type FnoScreenerParams } from "../../api/fnoScreener";
import * as palette from "@/ui/palette";

type PayoffOption = {
  xAxis?: { data?: string[] };
  series?: { name?: string; lineStyle?: { color?: string }; data?: (number | null)[] }[];
  graphic?: { style?: { text?: string } }[];
};
const lastPayoffOption = () =>
  (chartStub.setOption.mock.calls.at(-1)?.[0] ?? {}) as PayoffOption;

const mockFetchFnoScreener = vi.hoisted(() => vi.fn());
const routerMocks = vi.hoisted(() => ({ navigate: vi.fn() }));
const dockMocks = vi.hoisted(() => ({ open: vi.fn(), close: vi.fn() }));

vi.mock("../../api/fnoScreener", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/fnoScreener")>();
  return { ...actual, fetchFnoScreener: mockFetchFnoScreener };
});

// SymbolAutocomplete search is stubbed: tests commit via Enter, not suggestion clicks.
vi.mock("@/api/symbols", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/symbols")>();
  return { ...actual, searchSymbols: vi.fn(async () => []) };
});

// The router mock keeps the tab renderable without a full Router and proves the
// symbol actions never navigate to `/chart/:symbol` themselves.
vi.mock("@solidjs/router", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, useNavigate: () => routerMocks.navigate };
});

// The row detail now renders the shared ECharts payoff core. Stub the loader so
// happy-dom never loads a real canvas and the test can assert the series it paints.
const { chartStub } = vi.hoisted(() => ({
  chartStub: {
    setOption: vi.fn(),
    resize: vi.fn(),
    dispose: vi.fn(),
    on: vi.fn(),
    off: vi.fn(),
  },
}));
vi.mock("@/utils/loadEcharts", () => ({
  loadEcharts: vi.fn(async () => ({ init: vi.fn(() => chartStub) })),
}));

const baseResponse = {
  status: "ok" as const,
  as_of: "2026-11-10T14:30:00+05:30",
  expiry: "2026-11-20",
  expiries: [
    { date: "2026-11-13", days_to_expiry: 3 },
    { date: "2026-11-20", days_to_expiry: 10 },
    { date: "2026-12-18", days_to_expiry: 38 },
  ],
  preset: "cheap_momentum",
  scanned: 120,
  stale: false,
  warnings: [],
  errors: [],
  rows: [
    {
      symbol: "RELIANCE",
      spot: 2946,
      d1: 1.25,
      d5: 4.6,
      vol_ratio: 1.4,
      above20: 1,
      setup: "BREAKOUT",
      call: "CE",
      side: "call",
      strike: 3000,
      otm_pct: 1.83,
      premium: 45.5,
      cost_lot: 9100,
      breakeven: 3045.5,
      pop: 62,
      delta: 0.55,
      gamma: 0.012,
      theta: -18.5,
      vega: 0.42,
      iv: 22.5,
      oi: 125000,
      volume: 45000,
      spread_pct: 0.8,
      move_2pct_est: 3.4,
    },
    {
      symbol: "TCS",
      spot: 4150,
      d1: -0.5,
      d5: 2.1,
      vol_ratio: 0.9,
      above20: 0,
      setup: "BASE",
      call: "PE",
      side: "put",
      strike: 4200,
      otm_pct: 1.2,
      premium: 32,
      cost_lot: 6400,
      breakeven: 4168,
      pop: 48,
      delta: -0.4,
      gamma: 0.008,
      theta: -12,
      vega: 0.31,
      iv: 19,
      oi: 98000,
      volume: 30000,
      spread_pct: 1.1,
      move_2pct_est: 1.2,
    },
    {
      symbol: "NMDC",
      spot: 145,
      d1: 0.8,
      d5: 3.2,
      vol_ratio: 1.1,
      above20: 1,
      setup: "NEAR HIGH",
      call: "CE",
      side: "call",
      strike: 150,
      otm_pct: 3.4,
      premium: 18,
      cost_lot: 3600,
      breakeven: 168,
      pop: 55,
      delta: 0.45,
      gamma: 0.02,
      theta: -12,
      vega: 0.3,
      iv: 25,
      oi: 80000,
      volume: 20000,
      spread_pct: 1.2,
      move_2pct_est: 2.0,
    },
    {
      symbol: "LT",
      spot: 3800,
      d1: -1.0,
      d5: 1.5,
      vol_ratio: 0.8,
      above20: 0,
      setup: "WEAK",
      call: "PE",
      side: "put",
      strike: 3900,
      otm_pct: 2.6,
      premium: 89,
      cost_lot: 17800,
      breakeven: 3811,
      pop: 40,
      delta: -0.3,
      gamma: 0.015,
      theta: -22,
      vega: 0.5,
      iv: 28,
      oi: 110000,
      volume: 35000,
      spread_pct: 0.9,
      move_2pct_est: 0.8,
    },
    {
      symbol: "IRFC",
      spot: 162,
      d1: 3.1,
      d5: 9.4,
      vol_ratio: 1.6,
      above20: 1,
      setup: "BREAKOUT",
      call: "CE",
      side: "call",
      strike: 90,
      otm_pct: 2.5,
      premium: 5.4,
      cost_lot: 3240,
      breakeven: 95.4,
      pop: 58,
      delta: 0.6,
      gamma: 0.03,
      theta: -9,
      vega: 0.18,
      iv: 31,
      oi: 420000,
      volume: 180000,
      spread_pct: 1.5,
      move_2pct_est: 4.2,
    },
    {
      symbol: "IRFC",
      spot: 162,
      d1: 3.1,
      d5: 9.4,
      vol_ratio: 1.6,
      above20: 1,
      setup: "BREAKOUT",
      call: "CE",
      side: "call",
      strike: 91,
      otm_pct: 3.4,
      premium: 3.9,
      cost_lot: 2340,
      breakeven: 94.9,
      pop: 52,
      delta: 0.52,
      gamma: 0.028,
      theta: -8.5,
      vega: 0.16,
      iv: 30,
      oi: 310000,
      volume: 95000,
      spread_pct: 1.2,
      move_2pct_est: 3.1,
    },
  ],
  matched: 6,
};

const renderTab = () =>
  render(() => (
    <UIProvider>
      <SymbolDockContext.Provider
        value={{
          open: dockMocks.open,
          close: dockMocks.close,
          preview: vi.fn(),
          endPreview: vi.fn(),
          pinned: false,
          setOutlet: vi.fn(),
        }}
      >
        <FnoScreenerTab />
      </SymbolDockContext.Provider>
    </UIProvider>
  ));

beforeEach(() => {
  vi.clearAllMocks();
  // The mock reflects its args: cost/POP bounds filter the fixture rows and
  // `matched` is the filtered total, mirroring the backend contract so a
  // missing param (or a local-only filter) fails the range tests below.
  mockFetchFnoScreener.mockImplementation(async (params: FnoScreenerParams) => {
    const filtered = baseResponse.rows.filter(
      (r) =>
        (params.min_cost === undefined || r.cost_lot >= params.min_cost) &&
        (params.max_cost === undefined || r.cost_lot <= params.max_cost) &&
        (params.min_pop === undefined || r.pop >= params.min_pop) &&
        (params.max_pop === undefined || r.pop <= params.max_pop),
    );
    return { ...baseResponse, rows: filtered, matched: filtered.length };
  });
});

describe("FnoScreenerTab", () => {
  it("renders the toolbar and fetches defaults on mount", async () => {
    renderTab();

    expect(screen.getByTestId("fno-toolbar")).toBeInTheDocument();
    expect(screen.getByTestId("fno-title")).toHaveTextContent("F&O MOMENTUM");
    expect(screen.getByTestId("fno-preset-cheap_momentum")).toBeInTheDocument();
    expect(screen.getByTestId("fno-preset-breakout")).toBeInTheDocument();
    expect(mockFetchFnoScreener).toHaveBeenCalledTimes(1);

    const firstParams = mockFetchFnoScreener.mock.calls[0][0] as FnoScreenerParams;
    expect(firstParams).toMatchObject({ preset: "cheap_momentum", limit: 50 });
    expect(firstParams.min_cost).toBeUndefined();
    expect(firstParams.max_cost).toBeUndefined();
    expect(firstParams.expiry).toBeUndefined();
    expect(firstParams.min_pop).toBeUndefined();
    expect(firstParams.max_pop).toBeUndefined();
    expect(buildFnoScreenerUrl(firstParams)).toContain("/api/options/screener?");
    expect(buildFnoScreenerUrl(firstParams)).not.toContain("expiry=");
    expect(buildFnoScreenerUrl(firstParams)).not.toContain("min_pop");

    expect(screen.getByTestId("fno-loading")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByTestId("fno-row-RELIANCE")).toBeInTheDocument());
    const fnoTable = screen.getByTestId("fno-table") as HTMLElement;
    expect(fnoTable).toBeInTheDocument();
    expect(fnoTable.style.getPropertyValue("--tbl-row-h")).toBe("18px");
    expect(fnoTable.style.getPropertyValue("--tbl-cell-pad")).toBe("1px 6px");
    expect(fnoTable.querySelector("thead th")!.style.position).toBe("sticky");
  });

  it("symbol search refetches with the symbol param and clearing restores unfiltered", async () => {
    renderTab();
    await waitFor(() => expect(screen.getByTestId("fno-row-RELIANCE")).toBeInTheDocument());
    expect(mockFetchFnoScreener).toHaveBeenCalledTimes(1);

    const input = screen.getByLabelText("Symbol");
    await fireEvent.input(input, { target: { value: "reliance" } });
    await fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => {
      const calls = mockFetchFnoScreener.mock.calls;
      expect((calls[calls.length - 1][0] as FnoScreenerParams).symbol).toBe("RELIANCE");
    });

    await fireEvent.input(input, { target: { value: "" } });
    await fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() => {
      const calls = mockFetchFnoScreener.mock.calls;
      expect((calls[calls.length - 1][0] as FnoScreenerParams).symbol).toBeUndefined();
    });
  });

  it("surfaces the backend unknown-symbol warning instead of the generic empty copy", async () => {
    renderTab();
    await waitFor(() => expect(screen.getByTestId("fno-row-RELIANCE")).toBeInTheDocument());

    mockFetchFnoScreener.mockResolvedValueOnce({
      ...baseResponse,
      rows: [],
      matched: 0,
      warnings: ["symbol 'LTIM' is not in the F&O universe"],
    });
    const input = screen.getByLabelText("Symbol");
    await fireEvent.input(input, { target: { value: "LTIM" } });
    await fireEvent.keyDown(input, { key: "Enter" });

    await waitFor(() =>
      expect(screen.getByTestId("fno-upstream-warning")).toHaveTextContent(
        "symbol 'LTIM' is not in the F&O universe",
      ),
    );
    expect(screen.queryByTestId("fno-empty")).not.toBeInTheDocument();
  });

  it("renders credential errors as friendly prose, never the serialized backend object", async () => {
    mockFetchFnoScreener.mockResolvedValueOnce({
      ...baseResponse,
      rows: [],
      matched: 0,
      errors: [
        {
          error:
            "{'code':'upstox_credential_missing','detail':'Upstox credential not configured'}",
        },
      ],
    });
    renderTab();

    const alert = await waitFor(() => screen.getByTestId("fno-upstream-warning"));
    expect(alert).toHaveTextContent(
      "Upstox isn't connected. Connect Upstox in Settings → Brokers, then retry.",
    );
    expect(alert.textContent).not.toContain("{'");
    expect(screen.queryByTestId("fno-empty")).not.toBeInTheDocument();
  });

  it("keeps the side switch whole and lets the preset strip scroll at 390", async () => {
    renderTab();

    const side = screen.getByTestId("fno-side");
    expect(side.className).toContain("shrink-0");
    expect([...side.querySelectorAll("button")].map((b) => b.textContent)).toEqual([
      "Calls",
      "Puts",
    ]);

    const presetScroll = screen.getByTestId("fno-preset-scroll");
    expect(presetScroll.className).toContain("overflow-x-auto");
    expect(presetScroll.className).toContain("max-w-full");
    expect(presetScroll.className).toContain("flex-shrink-0");
    expect(presetScroll.className).not.toContain("overflow-visible");
  });

  it("clicking the symbol opens the dock once and never navigates to /chart/:symbol", async () => {
    renderTab();
    await waitFor(() => expect(screen.getByTestId("fno-cell-symbol-RELIANCE")).toBeInTheDocument());

    const symbol = screen.getByTestId("fno-cell-symbol-RELIANCE");
    expect(symbol.tagName).toBe("BUTTON");
    await fireEvent.click(symbol);

    expect(dockMocks.open).toHaveBeenCalledTimes(1);
    expect(dockMocks.open).toHaveBeenCalledWith("RELIANCE");
    expect(routerMocks.navigate).not.toHaveBeenCalled();
    // The symbol click must not also fire a row-level detail action.
    expect(screen.queryByTestId("fno-row-detail")).not.toBeInTheDocument();
  });

  it("the chart icon opens the dock and never navigates to /chart/:symbol", async () => {
    renderTab();
    await waitFor(() => expect(screen.getByTestId("symbol-chart-RELIANCE")).toBeInTheDocument());

    const chart = screen.getByTestId("symbol-chart-RELIANCE");
    expect(chart.tagName).toBe("BUTTON");
    await fireEvent.click(chart);

    expect(dockMocks.open).toHaveBeenCalledTimes(1);
    expect(dockMocks.open).toHaveBeenCalledWith("RELIANCE");
    expect(routerMocks.navigate).not.toHaveBeenCalled();
  });

  it("the options action still opens the dock in options mode", async () => {
    renderTab();
    await waitFor(() => expect(screen.getByTestId("symbol-options-RELIANCE")).toBeInTheDocument());

    await fireEvent.click(screen.getByTestId("symbol-options-RELIANCE"));

    expect(dockMocks.open).toHaveBeenCalledTimes(1);
    expect(dockMocks.open).toHaveBeenCalledWith("RELIANCE", "options");
    expect(routerMocks.navigate).not.toHaveBeenCalled();
  });

  it("renders rows with formatted cells once data resolves", async () => {
    renderTab();
    await waitFor(() => expect(screen.getByTestId("fno-row-RELIANCE")).toBeInTheDocument());

    expect(screen.getByTestId("fno-cell-symbol-RELIANCE")).toHaveTextContent("RELIANCE");
    expect(screen.getByTestId("fno-cell-setup-RELIANCE")).toHaveTextContent("BRK");
    expect(screen.getByTestId("fno-cell-call-RELIANCE")).toHaveTextContent("CE");
    expect(screen.getByTestId("fno-cell-spot-RELIANCE")).toHaveTextContent("₹2,946.00");
    expect(screen.getByTestId("fno-cell-d1-RELIANCE")).toHaveTextContent("+1.25%");
    expect(screen.getByTestId("fno-cell-pop-RELIANCE")).toHaveTextContent("62.00%");
    expect(screen.getByTestId("fno-cell-iv-RELIANCE")).toHaveTextContent("22.50%");
    expect(screen.getByTestId("fno-cell-move-RELIANCE")).toHaveTextContent("+3.40%");
    expect(screen.getByTestId("fno-cell-oi-RELIANCE")).toHaveTextContent("1.3L");
    expect(screen.getByTestId("fno-cell-vol-TCS")).toHaveTextContent("0.90×");

    // Numeric cells must be mono + tabular or the columns stop lining up.
    for (const cell of [
      "spot",
      "d1",
      "d5",
      "vol",
      "otm",
      "premium",
      "cost",
      "pop",
      "delta",
      "gamma",
      "theta",
      "vega",
      "iv",
      "oi",
      "spread",
      "move",
    ]) {
      const el = screen.getByTestId(`fno-cell-${cell}-RELIANCE`);
      expect(el.className, cell).toContain("font-mono");
      expect(el.className, cell).toContain("tabular-nums");
      expect(el.className, cell).toContain("text-right");
    }
    expect(screen.getByTestId("fno-cell-call-RELIANCE").className).toContain("text-left");
  });

  it("preset switch triggers a refetch and aborts the previous request", async () => {
    renderTab();
    await waitFor(() => expect(screen.getByTestId("fno-row-RELIANCE")).toBeInTheDocument());
    expect(mockFetchFnoScreener).toHaveBeenCalledTimes(1);
    const firstSignal = mockFetchFnoScreener.mock.calls[0][1]?.signal as AbortSignal;

    fireEvent.click(screen.getByTestId("fno-preset-max_torque"));

    await waitFor(() => expect(mockFetchFnoScreener).toHaveBeenCalledTimes(2));
    const lastParams = mockFetchFnoScreener.mock.calls.at(-1)![0] as FnoScreenerParams;
    expect(lastParams.preset).toBe("max_torque");
    expect(firstSignal.aborted).toBe(true);
    const lastSignal = mockFetchFnoScreener.mock.calls.at(-1)![1]?.signal as AbortSignal;
    expect(lastSignal).toBeInstanceOf(AbortSignal);
    expect(lastSignal).not.toBe(firstSignal);
    expect(lastSignal.aborted).toBe(false);
  });

  it("expiry change refetches with the selected expiry", async () => {
    renderTab();
    await waitFor(() => expect(screen.getByTestId("fno-row-RELIANCE")).toBeInTheDocument());

    fireEvent.input(within(screen.getByTestId("fno-expiry-select")).getByRole("combobox"), {
      target: { value: "2026-11-13" },
    });

    await waitFor(() => {
      const lastParams = mockFetchFnoScreener.mock.calls.at(-1)![0] as FnoScreenerParams;
      expect(lastParams.expiry).toBe("2026-11-13");
    });
  });

  it("min POP change refetches with the entered value", async () => {
    renderTab();
    await waitFor(() => expect(screen.getByTestId("fno-row-RELIANCE")).toBeInTheDocument());
    const callsBefore = mockFetchFnoScreener.mock.calls.length;

    const input = screen.getByTestId("fno-min-pop-min-input") as HTMLInputElement;
    fireEvent.input(input, { target: { value: "" } });
    fireEvent.input(input, { target: { value: "40" } });

    await waitFor(() => {
      const lastParams = mockFetchFnoScreener.mock.calls.at(-1)![0] as FnoScreenerParams;
      expect(lastParams.min_pop).toBe(40);
    });
    expect(mockFetchFnoScreener.mock.calls.length).toBeGreaterThan(callsBefore);
    expect(screen.getByTestId("fno-row-RELIANCE")).toBeInTheDocument();
  });

  it("renders both filter pairs as dual-thumb ranges", async () => {
    renderTab();
    await waitFor(() => expect(screen.getByTestId("fno-row-RELIANCE")).toBeInTheDocument());

    // Two ranges × two thumbs each.
    expect(screen.getAllByRole("slider")).toHaveLength(4);
    expect(screen.getByTestId("fno-max-cost-select-slider-min")).toBeInTheDocument();
    expect(screen.getByTestId("fno-max-cost-select-slider-max")).toBeInTheDocument();
    expect(screen.getByTestId("fno-min-pop-slider-min")).toBeInTheDocument();
    expect(screen.getByTestId("fno-min-pop-slider-max")).toBeInTheDocument();
  });

  it("cost range sends both bounds to the backend and refetches on either thumb", async () => {
    renderTab();
    await waitFor(() => expect(screen.getByTestId("fno-row-LT")).toBeInTheDocument());
    expect(mockFetchFnoScreener).toHaveBeenCalledTimes(1);

    fireEvent.input(screen.getByTestId("fno-max-cost-select-max-input"), {
      target: { value: "8000" },
    });

    await waitFor(() => {
      const lastParams = mockFetchFnoScreener.mock.calls.at(-1)![0] as FnoScreenerParams;
      expect(lastParams.max_cost).toBe(8000);
    });
    expect(mockFetchFnoScreener.mock.calls.length).toBeGreaterThan(1);
    // The mock reflected the cap: LT (₹17,800) is gone, TCS (₹6,400) remains.
    await waitFor(() => expect(screen.queryByTestId("fno-row-LT")).not.toBeInTheDocument());
    expect(screen.getByTestId("fno-row-TCS")).toBeInTheDocument();

    // The floor is a backend param too: changing it refetches with both bounds.
    const callsBeforeFloor = mockFetchFnoScreener.mock.calls.length;
    fireEvent.input(screen.getByTestId("fno-max-cost-select-min-input"), {
      target: { value: "5000" },
    });

    await waitFor(() => {
      const lastParams = mockFetchFnoScreener.mock.calls.at(-1)![0] as FnoScreenerParams;
      expect(lastParams.min_cost).toBe(5000);
      expect(lastParams.max_cost).toBe(8000);
    });
    expect(mockFetchFnoScreener.mock.calls.length).toBeGreaterThan(callsBeforeFloor);
    // ₹5,000–₹8,000 leaves only TCS; NMDC (₹3,600) drops out via the refetch.
    await waitFor(() => expect(screen.queryByTestId("fno-row-NMDC")).not.toBeInTheDocument());
    expect(screen.getByTestId("fno-row-TCS")).toBeInTheDocument();
    expect(screen.queryByTestId("fno-row-RELIANCE")).not.toBeInTheDocument();
    expect(screen.getByTestId("fno-row-count")).toHaveTextContent(/1 symbols \/ 1 contracts/);
  });

  it("POP range sends both bounds to the backend and refetches on either thumb", async () => {
    renderTab();
    await waitFor(() => expect(screen.getByTestId("fno-row-RELIANCE")).toBeInTheDocument());
    expect(mockFetchFnoScreener).toHaveBeenCalledTimes(1);

    fireEvent.input(screen.getByTestId("fno-min-pop-max-input"), {
      target: { value: "50" },
    });

    await waitFor(() => {
      const lastParams = mockFetchFnoScreener.mock.calls.at(-1)![0] as FnoScreenerParams;
      expect(lastParams.max_pop).toBe(50);
    });
    expect(mockFetchFnoScreener.mock.calls.length).toBeGreaterThan(1);
    // POP ≤ 50 leaves TCS (48) and LT (40) via the refetched payload.
    await waitFor(() => expect(screen.queryByTestId("fno-row-RELIANCE")).not.toBeInTheDocument());
    expect(screen.getByTestId("fno-row-TCS")).toBeInTheDocument();
    expect(screen.getByTestId("fno-row-LT")).toBeInTheDocument();
    expect(screen.getByTestId("fno-row-count")).toHaveTextContent(/2 symbols \/ 2 contracts/);

    const callsBeforeFloor = mockFetchFnoScreener.mock.calls.length;
    fireEvent.input(screen.getByTestId("fno-min-pop-min-input"), {
      target: { value: "45" },
    });

    await waitFor(() => {
      const lastParams = mockFetchFnoScreener.mock.calls.at(-1)![0] as FnoScreenerParams;
      expect(lastParams.min_pop).toBe(45);
      expect(lastParams.max_pop).toBe(50);
    });
    expect(mockFetchFnoScreener.mock.calls.length).toBeGreaterThan(callsBeforeFloor);
    // 45–50 leaves only TCS (48); LT (40) drops out via the refetch.
    await waitFor(() => expect(screen.queryByTestId("fno-row-LT")).not.toBeInTheDocument());
    expect(screen.getByTestId("fno-row-TCS")).toBeInTheDocument();
    expect(screen.getByTestId("fno-row-count")).toHaveTextContent(/1 symbols \/ 1 contracts/);
  });

  it("coalesces a rapid range-thumb burst into one request carrying the final bounds", async () => {
    renderTab();
    await waitFor(() => expect(screen.getByTestId("fno-row-RELIANCE")).toBeInTheDocument());
    const before = mockFetchFnoScreener.mock.calls.length;

    const input = screen.getByTestId("fno-max-cost-select-max-input");
    for (const value of ["2000", "3000", "4000", "5000"]) {
      fireEvent.input(input, { target: { value } });
    }

    await waitFor(() => expect(mockFetchFnoScreener.mock.calls.length).toBe(before + 1));
    const lastParams = mockFetchFnoScreener.mock.calls.at(-1)![0] as FnoScreenerParams;
    expect(lastParams.max_cost).toBe(5000);
  });

  it("refresh action icon refetches with refresh=true", async () => {
    renderTab();
    await waitFor(() => expect(screen.getByTestId("fno-row-RELIANCE")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("fno-refresh"));

    await waitFor(() => expect(mockFetchFnoScreener).toHaveBeenCalledTimes(2));
    const lastParams = mockFetchFnoScreener.mock.calls.at(-1)![0] as FnoScreenerParams;
    expect(lastParams.refresh).toBe(true);
  });

  it("renders the as-of and STALE badge when the backend marks data stale", async () => {
    mockFetchFnoScreener.mockResolvedValueOnce({ ...baseResponse, stale: true });
    renderTab();
    await waitFor(() => expect(screen.getByTestId("fno-row-RELIANCE")).toBeInTheDocument());
    expect(screen.getByTestId("fno-as-of")).toHaveTextContent("as of 14:30");
    expect(screen.getByTestId("fno-stale-badge")).toHaveTextContent("STALE");
  });

  it("survives a degraded payload without printing undefined or NaN", async () => {
    mockFetchFnoScreener.mockResolvedValueOnce({
      ...baseResponse,
      as_of: undefined,
      expiries: undefined,
      errors: undefined,
      warnings: undefined,
    } as never);
    renderTab();
    await waitFor(() => expect(screen.getByTestId("fno-row-RELIANCE")).toBeInTheDocument());
    expect(screen.getByTestId("fno-as-of")).toHaveTextContent("as of —");
    expect(screen.getByTestId("fno-expiry-select")).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/undefined|NaN/);
  });

  it("renders non-finite money cells as a dash, not ₹NaN", async () => {
    mockFetchFnoScreener.mockResolvedValueOnce({
      ...baseResponse,
      rows: [{
        ...baseResponse.rows[0],
        premium: Number.NaN,
        cost_lot: Number.NaN,
        breakeven: Number.NaN,
      }],
    });
    renderTab();
    await waitFor(() => expect(screen.getByTestId("fno-row-RELIANCE")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("fno-expand-RELIANCE"));
    await waitFor(() => expect(screen.getByTestId("fno-detail-premium")).toBeInTheDocument());

    for (const id of [
      "fno-detail-premium",
      "fno-detail-cost",
      "fno-detail-breakeven",
      "fno-detail-max-loss",
    ]) {
      expect(screen.getByTestId(id)).toHaveTextContent("—");
    }
    expect(screen.getByTestId("fno-row-detail").textContent).not.toMatch(/NaN|undefined/);
  });

  it("renders the empty state when there are no matches", async () => {
    mockFetchFnoScreener.mockResolvedValueOnce({ ...baseResponse, rows: [], matched: 0 });
    renderTab();
    await waitFor(() => expect(screen.getByTestId("fno-empty")).toBeInTheDocument());
    expect(screen.queryByTestId("fno-table")).not.toBeInTheDocument();
  });

  it("renders the error state and does not crash", async () => {
    mockFetchFnoScreener.mockRejectedValueOnce(new Error("upstream down"));
    renderTab();
    await waitFor(() => expect(screen.getByTestId("fno-error")).toBeInTheDocument());
    expect(screen.getByText(/F&O screener failed: upstream down/)).toBeInTheDocument();
    expect(screen.queryByTestId("fno-table")).not.toBeInTheDocument();
  });

  it("expands a row to show the Greeks/payoff detail", async () => {
    renderTab();
    await waitFor(() => expect(screen.getByTestId("fno-row-RELIANCE")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("fno-expand-RELIANCE"));
    await waitFor(() => expect(screen.getByTestId("fno-detail-breakeven")).toBeInTheDocument());

    expect(screen.getByTestId("fno-row-detail")).toBeInTheDocument();
    expect(screen.getByTestId("fno-detail-premium")).toHaveTextContent("₹45.50");
    expect(screen.getByTestId("fno-detail-cost")).toHaveTextContent("₹9,100");
    expect(screen.getByTestId("fno-detail-breakeven")).toHaveTextContent("₹3,045.50");
    expect(screen.getByTestId("fno-detail-pop")).toHaveTextContent("+62.00%");
    expect(screen.getByTestId("fno-detail-d1")).toHaveTextContent("+1.25%");
    expect(screen.getByTestId("fno-detail-d5")).toHaveTextContent("+4.60%");
    expect(screen.getByTestId("fno-detail-move2")).toHaveTextContent("+3.40%");
  });

  it("renders the shared payoff core on row expand, not the old single-line chart", async () => {
    renderTab();
    await waitFor(() => expect(screen.getByTestId("fno-row-RELIANCE")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("fno-expand-RELIANCE"));
    await waitFor(() => expect(screen.getByTestId("fno-detail-breakeven")).toBeInTheDocument());
    await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());

    expect(screen.getByTestId("fno-payoff-RELIANCE")).toBeInTheDocument();
    expect(screen.queryByTestId("payoff-chart")).not.toBeInTheDocument();
    expect(screen.queryByTestId("mock-payoff-chart")).not.toBeInTheDocument();
    expect(screen.getByTestId("options-payoff-footer")).toBeInTheDocument();
  });

  it("prices a long call with a bounded max loss and green profit above the strike", async () => {
    // Integer premium keeps the expected -₹40 loss exact after the chart rounds.
    const call = { ...baseResponse.rows[0], premium: 40, iv: 22.5 };
    mockFetchFnoScreener.mockResolvedValueOnce({ ...baseResponse, rows: [call], matched: 1 });
    renderTab();
    await waitFor(() => expect(screen.getByTestId("fno-row-RELIANCE")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("fno-expand-RELIANCE"));
    await waitFor(() => expect(screen.getByTestId("fno-payoff-RELIANCE")).toBeInTheDocument());
    await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());

    const option = lastPayoffOption();
    const profit = option.series!.find((s) => s.lineStyle?.color === palette.POSITIVE)!;
    const loss = option.series!.find((s) => s.lineStyle?.color === palette.NEGATIVE)!;
    expect(profit).toBeDefined();
    expect(loss).toBeDefined();

    const spots = option.xAxis!.data!.map(Number);
    spots.forEach((spot, i) => {
      if (spot > call.strike + call.premium) {
        expect(profit.data![i]).not.toBeNull();
        expect(loss.data![i]).toBeNull();
      } else if (spot < call.strike + call.premium) {
        expect(loss.data![i]).not.toBeNull();
        expect(profit.data![i]).toBeNull();
      }
    });
    // A single long call loses exactly the premium at every spot below breakeven.
    const losses = loss.data!.filter((v): v is number => v !== null);
    expect(Math.min(...losses)).toBe(-call.premium);
    expect(screen.getByTestId("options-max-pnl-value")).toHaveTextContent("∞");
    expect(screen.getByTestId("options-max-pnl-value")).toHaveTextContent("−40");

    // 22.5 is vol points on the API row; the core reads a 0.225 decimal.
    expect(option.graphic?.[0]?.style?.text).toBe("flat vol 22.5%");
  });

  it("prices a PE row as a long put, not a long call", async () => {
    // TCS is a PE row; booking it as a CE paints a mirrored payoff.
    const put = { ...baseResponse.rows[1], premium: 40, iv: 19 };
    mockFetchFnoScreener.mockResolvedValueOnce({ ...baseResponse, rows: [put], matched: 1 });
    renderTab();
    await waitFor(() => expect(screen.getByTestId("fno-row-TCS")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("fno-expand-TCS"));
    await waitFor(() => expect(screen.getByTestId("fno-payoff-TCS")).toBeInTheDocument());
    await waitFor(() => expect(chartStub.setOption).toHaveBeenCalled());

    const option = lastPayoffOption();
    const profit = option.series!.find((s) => s.lineStyle?.color === palette.POSITIVE)!;
    const loss = option.series!.find((s) => s.lineStyle?.color === palette.NEGATIVE)!;
    const spots = option.xAxis!.data!.map(Number);
    spots.forEach((spot, i) => {
      if (spot < put.strike - put.premium) {
        expect(profit.data![i]).not.toBeNull();
        expect(loss.data![i]).toBeNull();
      } else if (spot > put.strike - put.premium) {
        expect(loss.data![i]).not.toBeNull();
        expect(profit.data![i]).toBeNull();
      }
    });
    // A long put tops out at (strike − premium) × lot and loses the premium above the strike.
    expect(Math.min(...loss.data!.filter((v): v is number => v !== null))).toBe(-put.premium);
    expect(screen.getByTestId("options-max-pnl-value")).toHaveTextContent("−40");
  });

  it("preserves backend order by default and sorts only on a header click", async () => {
    renderTab();
    await waitFor(() => expect(screen.getByTestId("fno-row-RELIANCE")).toBeInTheDocument());

    // Row testids are unique per rendered row (the symbol cell testid repeats).
    const symbolsInOrder = () =>
      screen.getAllByTestId(/^fno-row-[A-Z]/).map((el) => el.getAttribute("data-testid")!.slice("fno-row-".length));

    // No universal initial sort: rows render in the backend's given order
    // (move_2pct_est descending would put IRFC first — it must not).
    expect(symbolsInOrder()).toEqual(["RELIANCE", "TCS", "NMDC", "LT", "IRFC"]);

    const clickPremiumHeader = () => fireEvent.click(screen.getByText(/PREMIUM/));
    clickPremiumHeader();
    // Manual sorting is still the user's choice: first click biggest-first.
    expect(symbolsInOrder()[0]).toBe("LT");

    clickPremiumHeader();
    // Second click flips to ascending → IRFC (₹5.40 deduped row) first.
    expect(symbolsInOrder()[0]).toBe("IRFC");
  });

  it("renders mock rows in the exact order given (backend preset order preserved)", async () => {
    const ordered = [baseResponse.rows[2], baseResponse.rows[0], baseResponse.rows[1]];
    mockFetchFnoScreener.mockResolvedValueOnce({
      ...baseResponse,
      rows: ordered,
      matched: ordered.length,
    });
    renderTab();
    await waitFor(() => expect(screen.getByTestId("fno-row-NMDC")).toBeInTheDocument());

    expect(
      screen
        .getAllByTestId(/^fno-row-[A-Z]/)
        .map((el) => el.getAttribute("data-testid")!.slice("fno-row-".length)),
    ).toEqual(["NMDC", "RELIANCE", "TCS"]);
  });

  it("header count shows backend matched when present, else the fetched row count", async () => {
    mockFetchFnoScreener.mockResolvedValueOnce({ ...baseResponse, matched: 42 });
    renderTab();
    await waitFor(() => expect(screen.getByTestId("fno-row-RELIANCE")).toBeInTheDocument());
    // 6 rows fetched, but `matched` (42) is the backend total — shown truthfully.
    expect(screen.getByTestId("fno-row-count")).toHaveTextContent(/5 symbols \/ 42 contracts/);
  });

  it("header count falls back to fetched rows when matched is absent", async () => {
    mockFetchFnoScreener.mockResolvedValueOnce({
      ...baseResponse,
      matched: undefined,
    } as never);
    renderTab();
    await waitFor(() => expect(screen.getByTestId("fno-row-RELIANCE")).toBeInTheDocument());
    expect(screen.getByTestId("fno-row-count")).toHaveTextContent(/5 symbols \/ 6 contracts/);
  });

  it("shows one row per symbol by default, keeping the first (backend-best) contract", async () => {
    renderTab();
    await waitFor(() => expect(screen.getByTestId("fno-row-IRFC")).toBeInTheDocument());

    // Two IRFC contracts exist in the payload; symbol mode keeps the first
    // occurrence — strike 90 (₹5.40), not strike 91 (₹3.90).
    expect(screen.getAllByTestId("fno-row-IRFC")).toHaveLength(1);
    expect(screen.getByTestId("fno-cell-premium-IRFC")).toHaveTextContent("₹5.40");
    expect(screen.getByTestId("fno-row-count")).toHaveTextContent(/5 symbols \/ 6 contracts/);
    expect(mockFetchFnoScreener).toHaveBeenCalledTimes(1);
  });

  it("switching to All contracts shows every contract row in backend order", async () => {
    renderTab();
    await waitFor(() => expect(screen.getByTestId("fno-row-IRFC")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "All contracts" }));

    expect(screen.getAllByTestId("fno-row-IRFC")).toHaveLength(2);
    expect(
      screen.getAllByTestId("fno-cell-premium-IRFC").map((el) => el.textContent),
    ).toEqual(["₹5.40", "₹3.90"]);
    expect(screen.getByTestId("fno-row-count")).toHaveTextContent(/5 symbols \/ 6 contracts/);
    // Client-side only — no refetch.
    expect(mockFetchFnoScreener).toHaveBeenCalledTimes(1);
  });

  it("switching back to Best per symbol collapses to one row per symbol", async () => {
    renderTab();
    await waitFor(() => expect(screen.getByTestId("fno-row-IRFC")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "All contracts" }));
    await waitFor(() => expect(screen.getAllByTestId("fno-row-IRFC")).toHaveLength(2));

    fireEvent.click(screen.getByRole("button", { name: "Best per symbol" }));
    await waitFor(() => expect(screen.getAllByTestId("fno-row-IRFC")).toHaveLength(1));
    expect(screen.getByTestId("fno-row-count")).toHaveTextContent(/5 symbols \/ 6 contracts/);
  });

  it("switching to Puts swaps the preset list and refetches with side=put and the put default", async () => {
    renderTab();
    await waitFor(() => expect(screen.getByTestId("fno-row-RELIANCE")).toBeInTheDocument());
    expect(screen.getByTestId("fno-preset-cheap_momentum")).toBeInTheDocument();
    const firstSignal = mockFetchFnoScreener.mock.calls[0][1]?.signal as AbortSignal;

    fireEvent.click(screen.getByRole("button", { name: "Puts" }));

    await waitFor(() => expect(mockFetchFnoScreener).toHaveBeenCalledTimes(2));
    const putParams = mockFetchFnoScreener.mock.calls.at(-1)![0] as FnoScreenerParams;
    expect(putParams).toMatchObject({ side: "put", preset: "put_momentum", limit: 50 });
    expect(buildFnoScreenerUrl(putParams)).toContain("side=put&preset=put_momentum");
    expect(firstSignal.aborted).toBe(true);

    for (const id of ["put_momentum", "put_breakdown", "put_value", "put_high_pop"]) {
      expect(screen.getByTestId(`fno-preset-${id}`)).toBeInTheDocument();
    }
    expect(screen.queryByTestId("fno-preset-cheap_momentum")).not.toBeInTheDocument();
  });

  it("switching back to Calls restores the call presets and the call default", async () => {
    renderTab();
    await waitFor(() => expect(screen.getByTestId("fno-row-RELIANCE")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "Puts" }));
    await waitFor(() => expect(screen.getByTestId("fno-preset-put_momentum")).toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "Calls" }));

    await waitFor(() => {
      const lastParams = mockFetchFnoScreener.mock.calls.at(-1)![0] as FnoScreenerParams;
      expect(lastParams).toMatchObject({ side: "call", preset: "cheap_momentum" });
    });
    expect(screen.getByTestId("fno-preset-cheap_momentum")).toBeInTheDocument();
    expect(screen.getByTestId("fno-preset-breakout")).toBeInTheDocument();
    expect(screen.queryByTestId("fno-preset-put_momentum")).not.toBeInTheDocument();
  });

  it("renders put-side contract and OI columns once the put response resolves", async () => {
    mockFetchFnoScreener.mockResolvedValue({
      ...baseResponse,
      side: "put",
      rows: baseResponse.rows.map((r) => ({
        ...r,
        side: "put" as const,
        contract: `${r.strike} PE`,
        pcr: 1.12,
        pe_oi_doi: 2400,
        pe_vol_share: 0.35,
      })),
    });
    renderTab();
    await waitFor(() => expect(screen.getByTestId("fno-row-RELIANCE")).toBeInTheDocument());
    expect(within(screen.getByTestId("fno-table")).getByText("CALL")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Puts" }));
    await waitFor(() => expect(within(screen.getByTestId("fno-table")).getByText("PUT")).toBeInTheDocument());

    expect(screen.getByTestId("fno-cell-call-RELIANCE")).toHaveTextContent("3000 PE");
    expect(screen.getByTestId("fno-cell-pcr-RELIANCE")).toHaveTextContent("1.12");
    expect(screen.getByTestId("fno-cell-pe-oi-doi-RELIANCE")).toHaveTextContent("+2,400");
    expect(screen.getByTestId("fno-cell-put-vol-RELIANCE")).toHaveTextContent("35.0%");
  });

  it("renders put-only metric cells as a dash when the backend omits them", async () => {
    mockFetchFnoScreener.mockResolvedValue({
      ...baseResponse,
      side: "put",
      rows: baseResponse.rows.map((r) => ({
        ...r,
        side: "put" as const,
        contract: `${r.strike} PE`,
        pcr: undefined,
        pe_oi_doi: undefined,
        pe_vol_share: undefined,
      })),
    });
    renderTab();
    await waitFor(() => expect(screen.getByTestId("fno-row-RELIANCE")).toBeInTheDocument());

    fireEvent.click(screen.getByRole("button", { name: "Puts" }));
    await waitFor(() => expect(within(screen.getByTestId("fno-table")).getByText("PUT")).toBeInTheDocument());

    expect(screen.getByTestId("fno-cell-pcr-RELIANCE")).toHaveTextContent("–");
    expect(screen.getByTestId("fno-cell-pe-oi-doi-RELIANCE")).toHaveTextContent("–");
    expect(screen.getByTestId("fno-cell-put-vol-RELIANCE")).toHaveTextContent("–");
    expect(document.body.textContent).not.toMatch(/undefined|NaN/);
  });
});
