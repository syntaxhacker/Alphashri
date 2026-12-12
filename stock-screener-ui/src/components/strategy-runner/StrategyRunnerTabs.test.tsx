// @vitest-environment happy-dom
/**
 * Viewport contract: the strategy-runner tab body fills the space left by the
 * fixed config/stats bands and owns vertical scroll. A `min-h-[300px]` panel
 * used to push the trade log past the route's hidden overflow on short screens.
 */
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import { StrategyRunnerTabs } from "./StrategyRunnerTabs";
import type { StrategyRunnerTrade } from "../../types/strategyRunner";

// Guard only: expanding a trade row would mount the ECharts chart in happy-dom.
vi.mock("./TradeChart", () => ({
  TradeChart: () => <div data-testid="mock-trade-chart" />,
}));

function makeTrade(over: Partial<StrategyRunnerTrade> = {}): StrategyRunnerTrade {
  return {
    bot_name: "BotOne",
    bot_uuid: "bot-1",
    symbol: "RELIANCE",
    side: "LONG",
    entry_price: 100,
    exit_price: 101,
    pnl: 100,
    net_pnl: 90,
    reason: "TP",
    entry_time: "2026-02-16T09:30:00+05:30",
    exit_time: "2026-02-16T10:00:00+05:30",
    ...over,
  };
}

afterEach(cleanup);

describe("StrategyRunnerTabs trade chart toggle glyph", () => {
  it("renders an SVG icon, not a glyph, with a Show/Hide accessible name", async () => {
    render(() => (
      <UIProvider>
        <StrategyRunnerTabs trades={[makeTrade()]} summary={null} bots={[]} />
      </UIProvider>
    ));
    await fireEvent.click(screen.getByTestId("sr-tab-trades"));

    const toggle = screen.getByRole("button", { name: "Show trade chart" });
    const collapsedSvg = toggle.querySelector("svg");
    expect(collapsedSvg).not.toBeNull();
    expect(collapsedSvg).toHaveAttribute("aria-hidden", "true");
    expect(toggle.textContent?.trim()).toBe("");
    expect(toggle.textContent).not.toContain("+");

    fireEvent.click(toggle);

    const hideToggle = screen.getByRole("button", { name: "Hide trade chart" });
    const expandedSvg = hideToggle.querySelector("svg");
    expect(expandedSvg).not.toBeNull();
    expect(expandedSvg).toHaveAttribute("aria-hidden", "true");
    expect(hideToggle.textContent?.trim()).toBe("");
    expect(hideToggle.textContent).not.toContain("−");
  });
});

describe("StrategyRunnerTabs scroll contract", () => {
  it("fills the remaining height and marks the active panel as the content region", () => {
    render(() => (
      <UIProvider>
        <div class="flex h-[700px] flex-col">
          <StrategyRunnerTabs trades={[]} summary={null} bots={[]} />
        </div>
      </UIProvider>
    ));

    const tabs = screen.getByTestId("sr-tabs-content");
    expect(tabs).toHaveClass("flex", "h-full", "min-h-0", "flex-col");

    const panel = document.querySelector('[role="tabpanel"]') as HTMLElement;
    expect(panel).toHaveClass("flex", "min-h-0", "flex-1", "flex-col");
    expect(panel).not.toHaveStyle({ "min-height": "300px" });
  });
});

// A zero-P&L trade is neither a winner nor a loser: with no canonical losses
// the PF gate takes the no-losses branch (Infinity / 0), which formatPF
// renders as "—", and win rate counts only the genuine winner.
describe("StrategyRunnerTabs breakeven handling", () => {
  it("By Bot: a winner plus a breakeven trade shows 50.0% WR and no finite PF", () => {
    render(() => (
      <UIProvider>
        <StrategyRunnerTabs
          trades={[makeTrade(), makeTrade({ pnl: 0, net_pnl: 0, exit_price: 100, reason: "EOD" })]}
          summary={null}
          bots={[]}
        />
      </UIProvider>
    ));
    expect(screen.getByText("50.0%")).toBeInTheDocument();
    expect(screen.getAllByText("—").length).toBeGreaterThan(0);
  });

  it("By Symbol: a breakeven-only book shows 0.0% WR and no finite PF", async () => {
    render(() => (
      <UIProvider>
        <StrategyRunnerTabs
          trades={[makeTrade({ pnl: 0, net_pnl: 0, exit_price: 100, reason: "EOD" })]}
          summary={null}
          bots={[]}
        />
      </UIProvider>
    ));
    await fireEvent.click(screen.getByTestId("sr-tab-bysymbol"));
    expect(screen.getByText("0.0%")).toBeInTheDocument();
    expect(screen.getAllByText("—").length).toBeGreaterThan(0);
  });
});
