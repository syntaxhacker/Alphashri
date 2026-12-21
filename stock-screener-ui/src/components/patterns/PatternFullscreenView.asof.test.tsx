// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  return { ...mockSolidUi(), typeSize };
});
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import type { PatternHitDTO } from "@/types/chartPatterns";
import { PatternFullscreenView } from "./PatternFullscreenView";

vi.mock("@/api/levels", () => ({
  fetchLevelBook: vi.fn(async () => null),
  fetchWeek52Range: vi.fn(async () => null),
}));

vi.mock("./PatternTradingViewChart", () => ({
  PatternTradingViewChart: () => <div data-testid="patterns-tv-chart" />,
  patternChartDataSignature: (data: unknown) => JSON.stringify(data),
}));

const HIT: PatternHitDTO = {
  id: 1,
  symbol: "IRCON",
  name: null,
  timeframe: "1D",
  pattern_id: "falling_wedge",
  pattern_name: "Falling Wedge",
  family: "reversal",
  direction: "bullish",
  status: "confirmed",
  quality: "strong",
  confidence: 78.4,
  start_date: "2026-04-26",
  end_date: "2026-09-26",
  start_price: 100,
  end_price: 112.6,
  breakout_level: 112.6,
  target: 129.6,
  stop: 102.5,
  rr: 1.7,
  bars_ago: 2,
  volume_confirmed: true,
  trendlines: [],
  notes: "",
};


describe("PatternFullscreenView as-of replay", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => cleanup());

  test("hides replay inputs when no onAsOfChange handler is provided", () => {
    render(() => <PatternFullscreenView opened onClose={vi.fn()} hit={HIT} candles={[]} />);
    expect(screen.queryByTestId("patterns-fullscreen-asof-from")).not.toBeInTheDocument();
    expect(screen.queryByTestId("patterns-fullscreen-asof-to")).not.toBeInTheDocument();
    expect(screen.queryByTestId("patterns-fullscreen-asof-banner")).not.toBeInTheDocument();
  });

  test("docked: replay editors withheld even when wired, applied as-of still banners", () => {
    render(() =>       <PatternFullscreenView
        opened
        docked
        onClose={vi.fn()}
        hit={HIT}
        candles={[]}
        asOf="2026-09-30T14:30"
        fromDate={null}
        onAsOfChange={vi.fn()}
      />);
    expect(screen.queryByTestId("patterns-fullscreen-asof-controls")).not.toBeInTheDocument();
    expect(screen.queryByTestId("patterns-fullscreen-asof-from")).not.toBeInTheDocument();
    expect(screen.queryByTestId("patterns-fullscreen-asof-to")).not.toBeInTheDocument();
    expect(screen.getByTestId("patterns-fullscreen-asof-banner")).toHaveTextContent("Viewing as of 30 Sep, 14:30");
  });

  test("renders From/To datetime inputs when replay is wired", () => {
    render(() =>       <PatternFullscreenView
        opened
        onClose={vi.fn()}
        hit={HIT}
        candles={[]}
        asOf={null}
        fromDate={null}
        onAsOfChange={vi.fn()}
      />);
    expect(screen.getByTestId("patterns-fullscreen-asof-from")).toHaveAttribute(
      "type",
      "datetime-local",
    );
    expect(screen.getByTestId("patterns-fullscreen-asof-to")).toHaveAttribute(
      "type",
      "datetime-local",
    );
    expect(screen.queryByTestId("patterns-fullscreen-asof-banner")).not.toBeInTheDocument();
  });

  test("shows the as-of banner when a cutoff is set", () => {
    render(() =>       <PatternFullscreenView
        opened
        onClose={vi.fn()}
        hit={HIT}
        candles={[]}
        asOf="2026-09-30T14:30"
        fromDate={null}
        onAsOfChange={vi.fn()}
      />);
    const banner = screen.getByTestId("patterns-fullscreen-asof-banner");
    expect(banner).toHaveTextContent("Viewing as of 30 Sep, 14:30");
  });

  test("forwards appliedAsOf so a pending replay shows the loading form", () => {
    render(() =>       <PatternFullscreenView
        opened
        onClose={vi.fn()}
        hit={HIT}
        candles={[]}
        asOf="2026-09-30T14:30"
        appliedAsOf="2026-09-01T09:15"
        fromDate={null}
        loading
        onAsOfChange={vi.fn()}
      />);
    const banner = screen.getByTestId("patterns-fullscreen-asof-banner");
    expect(banner).toHaveTextContent("Loading as-of 30 Sep, 14:30");
    expect(banner).not.toHaveTextContent("Viewing as of");
  });

  test("changing the To input reports (asOf, fromDate)", () => {
    const onAsOfChange = vi.fn();
    render(() =>       <PatternFullscreenView
        opened
        onClose={vi.fn()}
        hit={HIT}
        candles={[]}
        asOf={null}
        fromDate="2026-06-01T09:15"
        onAsOfChange={onAsOfChange}
      />);
    fireEvent.input(screen.getByTestId("patterns-fullscreen-asof-to"), {
      target: { value: "2026-09-30T14:30" },
    });
    fireEvent.blur(screen.getByTestId("patterns-fullscreen-asof-to"));
    expect(onAsOfChange).toHaveBeenCalledWith("2026-09-30T14:30", "2026-06-01T09:15");
  });

  test("changing the From input reports (asOf, fromDate)", () => {
    const onAsOfChange = vi.fn();
    render(() =>       <PatternFullscreenView
        opened
        onClose={vi.fn()}
        hit={HIT}
        candles={[]}
        asOf="2026-09-30T14:30"
        fromDate={null}
        onAsOfChange={onAsOfChange}
      />);
    fireEvent.input(screen.getByTestId("patterns-fullscreen-asof-from"), {
      target: { value: "2026-06-01T09:15" },
    });
    fireEvent.blur(screen.getByTestId("patterns-fullscreen-asof-from"));
    expect(onAsOfChange).toHaveBeenCalledWith("2026-09-30T14:30", "2026-06-01T09:15");
  });
});
