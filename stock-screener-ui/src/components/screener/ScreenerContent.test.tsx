// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, cleanup } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import { UIProvider } from "@/ui";
import { ScreenerContent } from "./ScreenerContent";
import type { JSX } from "solid-js";
import type { Stock } from "../../types";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

const renderWithProvider = (ui: JSX.Element) =>
  render(() => <UIProvider>{ui}</UIProvider>);

vi.mock("./ScreenerSection", () => ({
  ScreenerSection: ({ title, description, stocks, action, tableId }: any) => (
    <div
      data-testid="screener-section"
      data-title={title}
      data-description={description || ""}
      data-symbols={(stocks || []).map((s: any) => s.symbol).join(",")}
      data-table-id={tableId}
    >
      {action}
      {title}
    </div>
  ),
}));

vi.mock("./ScreenerLoading", () => ({
  ScreenerLoading: () => <div data-testid="screener-loading">Loading</div>,
}));

vi.mock("./ScreenerEmpty", () => ({
  ScreenerEmpty: () => <div data-testid="screener-empty">Empty</div>,
}));

vi.mock("./ScreenerErrorPanel", () => ({
  ScreenerErrorPanel: ({ error, onRefresh }: any) => (
    <div data-testid="screener-error">
      Error: {error}
      <button data-testid="retry-btn" onClick={onRefresh}>Retry</button>
    </div>
  ),
}));

vi.mock("../../state", () => ({
  subscribe: vi.fn(() => vi.fn()),
  screenerOptions: [
    { id: "trending", label: "Trending" },
    { id: "buyer_interest", label: "Buyer Interest" },
  ],
  profileMetaById: {
    "trending": { section_labels: { primary: "Approaching", secondary: "Touched" } },
    "buyer_interest": { section_labels: { primary: "Buyer Interest", secondary: "Stronger Setups" } },
  },
}));

const mockStock = (symbol: string): Stock => ({
  symbol,
  score: 0,
  tv_price: 0,
  upstox_price: 0,
  broker_diff: 0,
  high_52w: 0,
  to_52w_high: 0,
  recent_return_5d: 0,
  perf_w: 0,
  sector: "",
  touched_52w: false,
});

const defaultProps = {
  approachingStocks: [] as Stock[],
  touchedStocks: [] as Stock[],
  isLoading: false,
  error: null as string | null,
  onRefresh: vi.fn(),
  onSymbolClick: vi.fn(),
  onSymbolHover: vi.fn(),
  activeScreener: "trending",
};

describe("ScreenerContent", () => {
  beforeEach(() => {
    cleanup();
  });

  it("shows loading when isLoading is true", () => {
    renderWithProvider(<ScreenerContent {...defaultProps} isLoading />);
    expect(screen.getByTestId("screener-loading")).toBeInTheDocument();
  });

  it("retains loaded sections during a background refresh", () => {
    renderWithProvider(
      <ScreenerContent
        {...defaultProps}
        isLoading
        approachingStocks={[mockStock("A")]}
      />,
    );
    expect(screen.getByTestId("screener-section")).toHaveAttribute("data-title", "Approaching (1)");
    expect(screen.queryByTestId("screener-loading")).not.toBeInTheDocument();
  });

  it("shows error panel when error is set", () => {
    renderWithProvider(<ScreenerContent {...defaultProps} error="Failed to fetch" />);
    expect(screen.getByTestId("screener-error")).toBeInTheDocument();
    expect(screen.getByTestId("screener-error")).toHaveTextContent("Failed to fetch");
  });

  it("shows empty state when there are no rows", () => {
    renderWithProvider(<ScreenerContent {...defaultProps} />);
    expect(screen.getByTestId("screener-empty")).toBeInTheDocument();
  });

  it("fills its tab slot without becoming a page-level scroller", () => {
    renderWithProvider(
      <ScreenerContent
        {...defaultProps}
        approachingStocks={[mockStock("A")]}
      />,
    );
    const sections = screen.getByTestId("screener-sections");
    for (const cls of ["flex-1", "min-h-0", "overflow-hidden"]) {
      expect(sections).toHaveClass(cls);
    }
  });

  it("renders section with dynamic labels from screenerOptions", () => {
    renderWithProvider(
      <ScreenerContent
        {...defaultProps}
        approachingStocks={[
          mockStock("A"),
          mockStock("B"),
          mockStock("C"),
        ]}
      />,
    );
    const section = screen.getByTestId("screener-section");
    expect(section).toHaveAttribute("data-title", "Approaching (3)");
  });

  it("renders section with buyer interest label when activeScreener matches", () => {
    renderWithProvider(
      <ScreenerContent
        {...defaultProps}
        activeScreener="buyer_interest"
        approachingStocks={[
          mockStock("A"),
          mockStock("B"),
          mockStock("C"),
          mockStock("D"),
          mockStock("E"),
        ]}
      />,
    );
    const section = screen.getByTestId("screener-section");
    expect(section).toHaveAttribute("data-title", "Buyer Interest (5)");
  });

  it("renders touched section when touched stocks exist", () => {
    renderWithProvider(
      <ScreenerContent
        {...defaultProps}
        approachingStocks={[
          mockStock("A"),
          mockStock("B"),
        ]}
        touchedStocks={[
          mockStock("C"),
        ]}
      />,
    );
    const sections = screen.getAllByTestId("screener-section");
    expect(sections).toHaveLength(2);
    expect(sections[0]).toHaveAttribute("data-title", "Approaching (2)");
    expect(sections[1]).toHaveAttribute("data-title", "Touched (1)");
  });

  it("hides touched section when empty", () => {
    renderWithProvider(
      <ScreenerContent
        {...defaultProps}
        approachingStocks={[mockStock("A"), mockStock("B")]}
        touchedStocks={[]}
      />,
    );
    const sections = screen.getAllByTestId("screener-section");
    expect(sections).toHaveLength(1);
    expect(sections[0]).toHaveAttribute("data-title", "Approaching (2)");
  });

  it("sorts approaching fresh-first, retest last", () => {
    const retest = { ...mockStock("R"), approach_type: "retest" as const, approach_rank: 2 };
    const fresh = { ...mockStock("F"), approach_type: "fresh" as const, approach_rank: 0 };
    const plain = { ...mockStock("P"), approach_rank: 1 };
    renderWithProvider(
      <ScreenerContent
        {...defaultProps}
        approachingStocks={[retest, plain, fresh]}
      />,
    );
    expect(screen.getByTestId("screener-section")).toHaveAttribute("data-symbols", "F,P,R");
  });

  it("sorts by the backend approach_rank, not the approach_type token", () => {
    const retestRank0 = { ...mockStock("R"), approach_type: "retest" as const, approach_rank: 0 };
    const freshRank2 = { ...mockStock("F"), approach_type: "fresh" as const, approach_rank: 2 };
    renderWithProvider(
      <ScreenerContent
        {...defaultProps}
        approachingStocks={[freshRank2, retestRank0]}
      />,
    );
    expect(screen.getByTestId("screener-section")).toHaveAttribute("data-symbols", "R,F");
  });

  it("keeps backend order when approach_rank is absent (old payload)", () => {
    const retest = { ...mockStock("R"), approach_type: "retest" as const };
    const fresh = { ...mockStock("F"), approach_type: "fresh" as const };
    renderWithProvider(
      <ScreenerContent
        {...defaultProps}
        approachingStocks={[retest, mockStock("P"), fresh]}
      />,
    );
    expect(screen.getByTestId("screener-section")).toHaveAttribute("data-symbols", "R,P,F");
  });

  it("separates stacked sections with the 8px inner gap", () => {
    renderWithProvider(
      <ScreenerContent
        {...defaultProps}
        approachingStocks={[mockStock("A")]}
        touchedStocks={[mockStock("B")]}
      />,
    );
    const stack = screen.getAllByTestId("screener-section")[0].parentElement as HTMLElement;
    expect(stack.style.getPropertyValue("gap")).toBe("8px");
  });

  it("gives each section a distinct tableId with the profile id and section key", () => {
    renderWithProvider(
      <ScreenerContent
        {...defaultProps}
        activeScreener="trending"
        approachingStocks={[mockStock("A")]}
        touchedStocks={[mockStock("B")]}
      />,
    );
    const sections = screen.getAllByTestId("screener-section");
    expect(sections[0]).toHaveAttribute("data-table-id", "screener.trending.approaching");
    expect(sections[1]).toHaveAttribute("data-table-id", "screener.trending.touched");
    expect(sections[0].getAttribute("data-table-id")).not.toBe(sections[1].getAttribute("data-table-id"));
  });

  it("scopes tableIds to the active profile", () => {
    renderWithProvider(
      <ScreenerContent
        {...defaultProps}
        activeScreener="52w_high"
        approachingStocks={[mockStock("A")]}
      />,
    );
    expect(screen.getByTestId("screener-section")).toHaveAttribute(
      "data-table-id",
      "screener.52w_high.approaching",
    );
  });

});
