// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent, within } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import { PremiumTrackerPanel } from "./PremiumTrackerPanel";
import { loadPaperTrades, tradePnl } from "./paperTrades";
import { setupBrowserMocks } from "../../../test-utils/setupBrowser";

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});

vi.mock("../../../api/premiumTracker", () => ({
  fetchPremiumTracker: vi.fn(),
}));

vi.mock("./PayoffChart", () => ({
  PayoffChart: () => <div data-testid="mock-payoff-chart">chart</div>,
}));

import { fetchPremiumTracker } from "../../../api/premiumTracker";

const snapshot = {
  legs: [
    {
      underlying: "NIFTY",
      spot: 23140,
      atm_strike: 23150,
      ce_ltp: 90,
      pe_ltp: 106,
      straddle_price: 196,
      straddle_pct: 0.847,
      ce_iv_pct: 25.2,
      pe_iv_pct: 15.3,
      dte_days: 1,
      hv20_ann_pct: 9.2,
      hv20_daily_pct: 0.58,
      avg_range20_pct: 0.71,
      iv_hv_ratio: 2.73,
      verdict: "EXPENSIVE",
      error: null,
    },
  ],
  as_of: "2026-09-27T00:00:00+00:00",
  cached: false,
};

const matrix = [
  { strike: 23150, ce: { market_data: { ltp: 95 } }, pe: { market_data: { ltp: 100 } } },
];

function stubWidth(width: number) {
  vi.stubGlobal("matchMedia", ((query: string) => {
    const max = /max-width:\s*(\d+)px/.exec(query);
    return {
      matches: max ? width <= Number(max[1]) : false,
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    } as unknown as MediaQueryList;
  }) as typeof window.matchMedia);
}

beforeEach(() => {
  setupBrowserMocks();
  localStorage.clear();
  vi.mocked(fetchPremiumTracker).mockResolvedValue(snapshot);
});

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("PremiumTrackerPanel v2", () => {
  it("renders snapshot, both strategy rows, and diary", async () => {
    render(() => <PremiumTrackerPanel strikeMatrix={matrix} selectedUnderlying="NIFTY" />);
    expect(await screen.findByTestId("premium-leg-NIFTY")).toBeInTheDocument();
    expect(screen.getByTestId("strategy-row-BUY")).toBeInTheDocument();
    expect(screen.getByTestId("strategy-row-SELL")).toBeInTheDocument();
    expect(screen.getByTestId("diary-strip")).toBeInTheDocument();
  });

  it("adds a setup and paper-fills it into the diary", async () => {
    const { container } = render(() => (
      <PremiumTrackerPanel strikeMatrix={matrix} selectedUnderlying="NIFTY" />
    ));
    await screen.findByTestId("strategy-row-BUY");
    fireEvent.click(screen.getByTestId("strategy-row-add-BUY"));
    await waitFor(() => {
      expect(container.querySelector("[data-testid^='setup-card-']")).toBeInTheDocument();
    });
    const fillBtn = container.querySelector("[data-testid^='setup-fill-']");
    expect(fillBtn).toBeInTheDocument();
    fireEvent.click(fillBtn as Element);
    expect(await screen.findByText("No closed trades yet")).toBeInTheDocument();
  });

  it("fills a SELL leg into the diary as a sell with flipped PnL sign", async () => {
    localStorage.setItem(
      "premium-paper-setups",
      JSON.stringify([
        {
          id: "s-sell",
          templateId: "bull-put-spread",
          name: "Bull Put Spread",
          underlying: "NIFTY",
          createdAt: "2026-09-28",
          closedAt: null,
          legs: [
            { legId: "l-sell", strike: 23100, optionType: "PE", action: "SELL", qty: 65, entry: 100 },
            { legId: "l-buy", strike: 23000, optionType: "PE", action: "BUY", qty: 65, entry: 25 },
          ],
        },
      ]),
    );
    render(() => <PremiumTrackerPanel strikeMatrix={matrix} selectedUnderlying="NIFTY" />);
    await screen.findByTestId("setup-card-s-sell");
    fireEvent.click(screen.getByTestId("setup-fill-s-sell"));
    expect(await screen.findByText("PE sell")).toBeInTheDocument();

    await waitFor(() => {
      expect(loadPaperTrades()).toHaveLength(2);
    });
    const trades = loadPaperTrades();
    const sellTrade = trades.find((t) => t.strike === 23100);
    const buyTrade = trades.find((t) => t.strike === 23000);
    expect(sellTrade).toMatchObject({ direction: "sell", side: "PE", qty: 65, entry: 100 });
    expect(buyTrade).toMatchObject({ direction: "buy", side: "PE", qty: 65, entry: 25 });
    // Premium collected decays 100 -> 80: a sell profits (a buy would lose).
    expect(tradePnl({ ...sellTrade!, exit: 80 })).toBe(1300);
    expect(tradePnl({ ...buyTrade!, exit: 40 })).toBe(975);
  });

  it("keeps the snapshot time and risk caveat, drops the how-to-read wall", async () => {
    render(() => <PremiumTrackerPanel strikeMatrix={matrix} selectedUnderlying="NIFTY" />);
    await screen.findByTestId("premium-leg-NIFTY");

    expect(screen.getByText("Snapshot 27 Sep, 05:30 IST")).toBeInTheDocument();
    expect(screen.getByText("Long premium — max loss is the debit you pay")).toBeInTheDocument();
    expect(screen.getByText("Short premium, always hedged — never naked")).toBeInTheDocument();
    expect(screen.queryByText(/Straddle vs avg range/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Buying rows bet the run/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Pick a day, set exits/)).not.toBeInTheDocument();
  });

  it("wraps the BANKNIFTY setup header so its badge and delete stay on screen at 390", async () => {
    stubWidth(390);
    const { container } = render(() => <PremiumTrackerPanel strikeMatrix={matrix} selectedUnderlying="NIFTY" />);
    await screen.findByTestId("strategy-row-BUY");

    const rowHeader = screen.getByTestId("strategy-row-header-BUY");
    expect(rowHeader.style.flexWrap).toBe("wrap");
    const underlying = screen.getByTestId("strategy-row-underlying-BUY");
    expect(underlying.style.width).toBe("100%");
    fireEvent.change(within(underlying).getByRole("combobox"), { target: { value: "BANKNIFTY" } });
    expect(within(underlying).getByRole("combobox")).toHaveValue("BANKNIFTY");

    fireEvent.click(screen.getByTestId("strategy-row-add-BUY"));
    await waitFor(() => {
      expect(container.querySelector("[data-testid^='setup-card-']")).toBeInTheDocument();
    });
    const card = container.querySelector("[data-testid^='setup-card-']") as HTMLElement;
    expect(card.style.width).toBe("100%");
    expect(card.style.flexShrink).toBe("1");

    const setupHeader = container.querySelector("[data-testid^='setup-header-']") as HTMLElement;
    expect(setupHeader.style.flexWrap).toBe("wrap");
    expect(within(setupHeader).getByText("BANKNIFTY")).toBeInTheDocument();
    const del = container.querySelector("[data-testid^='setup-delete-']");
    expect(del).toBeInTheDocument();
    expect(setupHeader.contains(del)).toBe(true);
  });

  it("shows an error when the snapshot fails", async () => {
    vi.mocked(fetchPremiumTracker).mockRejectedValueOnce(new Error("no token"));
    render(() => <PremiumTrackerPanel />);
    expect(await screen.findByTestId("premium-error")).toHaveTextContent("no token");
  });
});
