// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { render, cleanup, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, test, vi } from "vitest";
import { PaperPortfolioCard, type Portfolio } from "./PaperPortfolioCard";

afterEach(() => {
  cleanup();

  vi.clearAllMocks();
});

const renderWithPortfolio = (overrides: Partial<Portfolio> = {}) => {
  const portfolio = mockPortfolio(overrides);
  return render(() => <PaperPortfolioCard portfolio={portfolio} />);
};

const mockPortfolio = (overrides: Partial<Portfolio> = {}): Portfolio => ({
  total_value: 100000,
  cash: 50000,
  margin_used: 50000,
  daily_pnl: 0,
  positions_count: 0,
  ...overrides,
});

describe("PaperPortfolioCard", () => {
  describe("null/loading state", () => {
    test("shows Loading... text when portfolio is null", () => {
      const { container } = render(() => 
        <PaperPortfolioCard portfolio={null} />,
      );
      expect(container.textContent).toContain("Loading...");
    });

    test("renders with data-testid for null portfolio", () => {
      const { getByTestId } = render(() => 
        <PaperPortfolioCard portfolio={null} />,
      );
      expect(getByTestId("portfolio-card")).toBeInTheDocument();
    });
  });

  describe("P&L formatting", () => {
    test.each([
      { name: "positive P&L shows + prefix", daily_pnl: 5000, expected: /\+₹5\.0K/ },
      {
        name: "negative P&L shows no + prefix",
        daily_pnl: -5000,
        expected: /₹-5\.0K/,
        notExpected: /\+₹5\.0K/,
      },
      { name: "zero P&L shows 0", daily_pnl: 0, expected: /₹0/ },
      { name: "large P&L in L format", daily_pnl: 100000, expected: /\+₹1\.0L/ },
    ])("$name", ({ daily_pnl, expected, notExpected }) => {
      const result = renderWithPortfolio({ daily_pnl });
      if (notExpected) {
        expect(result.container.textContent).not.toMatch(notExpected);
      }
      expect(screen.getByText(expected)).toBeInTheDocument();
    });
  });

  describe("backend daily_pnl field", () => {
    // Live bug: card read the nonexistent `day_pnl` and always showed ₹0.
    test("renders backend daily_pnl verbatim (non-zero)", () => {
      renderWithPortfolio({ daily_pnl: 3400 });
      expect(screen.getByText(/\+₹3\.4K/)).toBeInTheDocument();
      expect(screen.queryByText(/₹0(?![\d.])/)).toBeNull();
    });
  });

  describe("compact value formatting", () => {
    test("formats values in K/L/Cr", () => {
      const portfolio = mockPortfolio({ total_value: 100000, cash: 50000, margin_used: 50000 });
      render(() => <PaperPortfolioCard portfolio={portfolio} />);
      expect(screen.getByText(/1\.0L/)).toBeInTheDocument();
      expect(screen.getAllByText(/50\.0K/)).toHaveLength(2);
    });

    test("formats large P&L in L format", () => {
      const portfolio = mockPortfolio({ daily_pnl: 100000 });
      render(() => <PaperPortfolioCard portfolio={portfolio} />);
      expect(screen.getByText(/\+₹1\.0L/)).toBeInTheDocument();
    });
  });

  describe("portfolio labels", () => {
    test("displays readable stat labels", () => {
      renderWithPortfolio();
      expect(screen.getByText(/Value/)).toBeInTheDocument();
      expect(screen.getByText(/Cash/)).toBeInTheDocument();
      expect(screen.getByText(/Margin/)).toBeInTheDocument();
      expect(screen.queryByText(/Mrgn/)).toBeNull();
    });

    test("labels the day P&L value", () => {
      renderWithPortfolio({ daily_pnl: 3400 });
      expect(screen.getByText("Day P&L")).toBeInTheDocument();
      expect(screen.getByText(/\+₹3\.4K/)).toBeInTheDocument();
    });
  });
});
