// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});
import { OptionAlerts } from "./OptionAlerts";
import { setupBrowserMocks } from "../../../test-utils/setupBrowser";

beforeEach(() => setupBrowserMocks());
afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function makeContract(overrides: any = {}) {
  return {
    market_data: {
      oi: 0,
      prev_oi: 0,
      volume: 0,
      ltp: 0,
      bid_price: 0,
      ask_price: 0,
      ...overrides,
    },
  };
}

describe("OptionAlerts", () => {
  it("renders LIVE SMART MONEY ALERTS header", () => {
    render(() => <OptionAlerts strikeMatrix={[]} spotPrice={24500} />);
    expect(screen.getByText("LIVE SMART MONEY ALERTS")).toBeInTheDocument();
  });

  it("shows Scanning Live status badge", () => {
    render(() => <OptionAlerts strikeMatrix={[]} spotPrice={24500} />);
    expect(screen.getByText("Scanning Live")).toBeInTheDocument();
  });

  it("shows empty state with waiting message when no alerts", () => {
    render(() => <OptionAlerts strikeMatrix={[]} spotPrice={24500} />);
    expect(screen.getByTestId("options-alerts-empty")).toBeInTheDocument();
    expect(screen.getByText("Waiting for unusual activity patterns...")).toBeInTheDocument();
  });

  it("shows empty state when spotPrice is null", () => {
    const strikeMatrix = [
      {
        strike: 24500,
        ce: makeContract({ oi: 100000, prev_oi: 50000, volume: 200000 }),
        pe: makeContract({ oi: 100000, prev_oi: 50000 }),
      },
    ];
    render(() => <OptionAlerts strikeMatrix={strikeMatrix} spotPrice={null} />);
    expect(screen.getByText("Waiting for unusual activity patterns...")).toBeInTheDocument();
  });

  it("renders the alert-meaning tip box at bottom", () => {
    render(() => <OptionAlerts strikeMatrix={[]} spotPrice={24500} />);
    expect(screen.getByTestId("options-alerts-meaning-tip")).toBeInTheDocument();
    expect(screen.getByText(/ALERT MEANING/)).toBeInTheDocument();
  });

  it("renders the alert-meaning tip with a plain label instead of an emoji", () => {
    render(() => <OptionAlerts strikeMatrix={[]} spotPrice={24500} />);
    const tip = screen.getByTestId("options-alerts-meaning-tip");
    expect(tip.textContent ?? "").toContain("ALERT MEANING");
    expect(document.body.textContent ?? "").not.toMatch(/🔥|📊|💡/);
  });

  it("describes both alert types without giving trade advice", () => {
    render(() => <OptionAlerts strikeMatrix={[]} spotPrice={24500} />);
    const copy = (screen.getByTestId("options-alerts-meaning-tip").textContent ?? "").toLowerCase();

    const forbidden = [
      "how to profit",
      "profit",
      "buy",
      "sell",
      "go long",
      "bullish",
      "expect the price to",
      "consider",
      "trade",
      "should",
    ];
    for (const phrase of forbidden) {
      expect(copy, `tip contains forbidden phrase: ${phrase}`).not.toContain(phrase);
    }
    expect(copy).toContain("squeeze");
    expect(copy).toContain("wall");
    expect(copy).toContain("spot price");
  });

  describe("Wall alert detection", () => {
    it("triggers Wall alert when OI change > 40% and change > 50000 contracts", () => {
      const strikeMatrix = [
        {
          strike: 24000,
          ce: makeContract({ oi: 150000, prev_oi: 50000, volume: 60000 }),
          pe: makeContract({ oi: 100, prev_oi: 100 }),
        },
      ];
      render(() => <OptionAlerts strikeMatrix={strikeMatrix} spotPrice={24500} />);
      expect(screen.getByText(/New CE Wall at 24000/)).toBeInTheDocument();
    });

    it("triggers Wall alert for PE side when conditions met", () => {
      const strikeMatrix = [
        {
          strike: 25000,
          ce: makeContract({ oi: 100, prev_oi: 100 }),
          pe: makeContract({ oi: 200000, prev_oi: 50000, volume: 60000 }),
        },
      ];
      render(() => <OptionAlerts strikeMatrix={strikeMatrix} spotPrice={24500} />);
      expect(screen.getByText(/New PE Wall at 25000/)).toBeInTheDocument();
    });

    it("does not trigger Wall when OI change is below 40%", () => {
      const strikeMatrix = [
        {
          strike: 24000,
          ce: makeContract({ oi: 65000, prev_oi: 50000, volume: 60000 }),
          pe: makeContract({ oi: 100, prev_oi: 100 }),
        },
      ];
      render(() => <OptionAlerts strikeMatrix={strikeMatrix} spotPrice={24500} />);
      expect(screen.queryByText(/New CE Wall at 24000/)).not.toBeInTheDocument();
      expect(screen.getByText("Waiting for unusual activity patterns...")).toBeInTheDocument();
    });

    it("does not trigger Wall when change is <= 50000", () => {
      const strikeMatrix = [
        {
          strike: 24000,
          ce: makeContract({ oi: 70001, prev_oi: 50000, volume: 60000 }),
          pe: makeContract({ oi: 100, prev_oi: 100 }),
        },
      ];
      render(() => <OptionAlerts strikeMatrix={strikeMatrix} spotPrice={24500} />);
      expect(screen.queryByText(/New/)).not.toBeInTheDocument();
    });
  });

  describe("Squeeze alert detection", () => {
    it("triggers Squeeze alert when price rises above prev close and CE OI drops > 20000 above spot", () => {
      const strikeMatrix = [
        {
          strike: 25000,
          ce: makeContract({ oi: 50000, prev_oi: 80000, volume: 30000, ltp: 150, bid_price: 100, close_price: 120 }),
          pe: makeContract({ oi: 100, prev_oi: 100 }),
        },
      ];
      render(() => <OptionAlerts strikeMatrix={strikeMatrix} spotPrice={24500} />);
      expect(screen.getByText(/Call Squeeze Alert: 25000/)).toBeInTheDocument();
    });

    // ltp (130) is above bid (100) — just the spread — but below prev close (140): no squeeze.
    it("does not fire Squeeze on the bid spread alone (ltp < close_price but > bid)", () => {
      const strikeMatrix = [
        {
          strike: 25000,
          ce: makeContract({ oi: 50000, prev_oi: 80000, volume: 30000, ltp: 130, bid_price: 100, close_price: 140 }),
          pe: makeContract({ oi: 100, prev_oi: 100 }),
        },
      ];
      render(() => <OptionAlerts strikeMatrix={strikeMatrix} spotPrice={24500} />);
      expect(screen.queryByText(/Call Squeeze Alert/)).not.toBeInTheDocument();
      expect(screen.getByText("Waiting for unusual activity patterns...")).toBeInTheDocument();
    });

    it("does not fire Squeeze when close_price is unavailable, even if ltp > bid", () => {
      const strikeMatrix = [
        {
          strike: 25000,
          ce: makeContract({ oi: 50000, prev_oi: 80000, volume: 30000, ltp: 150, bid_price: 100 }),
          pe: makeContract({ oi: 100, prev_oi: 100 }),
        },
      ];
      render(() => <OptionAlerts strikeMatrix={strikeMatrix} spotPrice={24500} />);
      expect(screen.queryByText(/Call Squeeze Alert/)).not.toBeInTheDocument();
    });

    it("does not trigger Squeeze for PE contracts", () => {
      const strikeMatrix = [
        {
          strike: 25000,
          ce: makeContract({ oi: 100, prev_oi: 100 }),
          pe: makeContract({ oi: 50000, prev_oi: 80000, ltp: 150, bid_price: 100 }),
        },
      ];
      render(() => <OptionAlerts strikeMatrix={strikeMatrix} spotPrice={24500} />);
      expect(screen.queryByText(/Call Squeeze Alert/)).not.toBeInTheDocument();
    });
  });

  describe("backend oi_change preference", () => {
    // oi-prevOi would read +10k / +20% (no Wall); the backend leg fields must win.
    it("fires the Wall from backend oi_change fields, not the recompute", () => {
      const ce = {
        ...makeContract({ oi: 60000, prev_oi: 50000, volume: 60000 }),
        oi_change: 60000,
        oi_change_pct: 60,
      };
      render(() => <OptionAlerts strikeMatrix={[{ strike: 24000, ce, pe: makeContract({ oi: 100, prev_oi: 100 }) }]} spotPrice={24500} />);
      expect(screen.getByText(/New CE Wall at 24000/)).toBeInTheDocument();
    });
  });

  describe("Volume spike alert detection", () => {
    it("triggers Volume spike alert when volume > 100000 and OI change > 20%", () => {
      const strikeMatrix = [
        {
          strike: 24500,
          ce: makeContract({ oi: 150000, prev_oi: 100000, volume: 200000 }),
          pe: makeContract({ oi: 100, prev_oi: 100 }),
        },
      ];
      render(() => <OptionAlerts strikeMatrix={strikeMatrix} spotPrice={24500} />);
      expect(screen.getByText(/Aggressive CE Entry/)).toBeInTheDocument();
    });

    it("does not trigger Volume spike when volume is below threshold", () => {
      const strikeMatrix = [
        {
          strike: 24500,
          ce: makeContract({ oi: 130000, prev_oi: 100000, volume: 50000 }),
          pe: makeContract({ oi: 100, prev_oi: 100 }),
        },
      ];
      render(() => <OptionAlerts strikeMatrix={strikeMatrix} spotPrice={24500} />);
      expect(screen.queryByText(/Aggressive/)).not.toBeInTheDocument();
    });
  });

  describe("Alert sorting and capping", () => {
    it("sorts alerts with Squeeze type first", () => {
      const strikeMatrix = [
        {
          strike: 25000,
          ce: makeContract({
            oi: 50000, prev_oi: 80000, volume: 60000, ltp: 150, bid_price: 100, close_price: 120,
          }),
          pe: makeContract({ oi: 100, prev_oi: 100 }),
        },
        {
          strike: 24000,
          ce: makeContract({
            oi: 200000, prev_oi: 50000, volume: 250000,
          }),
          pe: makeContract({ oi: 100, prev_oi: 100 }),
        },
      ];
      render(() => <OptionAlerts strikeMatrix={strikeMatrix} spotPrice={24500} />);
      const items = screen.getAllByTestId(/options-alert-item-/);
      expect(items[0]).toHaveTextContent(/Squeeze/);
    });

    it("caps alerts at 5 maximum", () => {
      const contract = (_strike: number) => ({
        oi: 150000,
        prev_oi: 50000,
        volume: 60000,
        ltp: 100,
        bid_price: 50,
      });
      const strikeMatrix = Array.from({ length: 10 }, (_, i) => {
        const s = 24000 + i * 50;
        return {
          strike: s,
          ce: makeContract(contract(s)),
          pe: makeContract({ oi: 100, prev_oi: 100 }),
        };
      });
      render(() => <OptionAlerts strikeMatrix={strikeMatrix} spotPrice={24500} />);
      const items = screen.queryAllByTestId(/options-alert-item-/);
      expect(items.length).toBeLessThanOrEqual(5);
    });
  });

  describe("Timeline rendering", () => {
    it("renders Timeline when alerts exist", () => {
      const strikeMatrix = [
        {
          strike: 24000,
          ce: makeContract({ oi: 150000, prev_oi: 50000, volume: 60000 }),
          pe: makeContract({ oi: 100, prev_oi: 100 }),
        },
      ];
      render(() => <OptionAlerts strikeMatrix={strikeMatrix} spotPrice={24500} />);
      expect(screen.getByTestId("options-alerts-timeline")).toBeInTheDocument();
    });

    it("renders alert items with title, intensity badge, and description", () => {
      const strikeMatrix = [
        {
          strike: 24000,
          ce: makeContract({ oi: 150000, prev_oi: 50000, volume: 60000 }),
          pe: makeContract({ oi: 100, prev_oi: 100 }),
        },
      ];
      render(() => <OptionAlerts strikeMatrix={strikeMatrix} spotPrice={24500} />);
      expect(screen.getByTestId("options-alert-item-0")).toBeInTheDocument();
      expect(screen.getByText(/New CE Wall at 24000/)).toBeInTheDocument();
      expect(screen.getByText("High")).toBeInTheDocument();
    });
  });
});
