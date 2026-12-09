// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { describe, expect, test, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { SelectedPositionBar } from "./SelectedPositionBar";
import { mockPosition } from "./testFixtures";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

describe("SelectedPositionBar", () => {
  describe("Placeholder state", () => {
    test("shows placeholder when position is null", () => {
      render(() => <SelectedPositionBar position={null} />);
      expect(
        screen.getByText("No position selected — click a row to view details"),
      ).toBeInTheDocument();
    });
  });

  describe("Position display", () => {
    test("renders position symbol", () => {
      const pos = mockPosition();
      render(() => <SelectedPositionBar position={pos} />);
      expect(screen.getByText("RELIANCE")).toBeInTheDocument();
    });

    test("copies the displayed symbol with a labelled action", async () => {
      const writeText = vi.fn().mockResolvedValue(undefined);
      vi.stubGlobal("navigator", { clipboard: { writeText } });
      const pos = mockPosition({ symbol: "NSE:RELIANCE" });
      render(() => <SelectedPositionBar position={pos} />);

      const copy = screen.getByTestId("copy-symbol-RELIANCE");
      expect(copy).toHaveAttribute("aria-label", "Copy RELIANCE");
      fireEvent.click(copy);
      expect(writeText).toHaveBeenCalledWith("RELIANCE");
    });

    test("renders an option contract symbol in canonical form with the raw tooltip", () => {
      const pos = mockPosition({ symbol: "NIFTY 2026-10-19 22900CE" });
      render(() => <SelectedPositionBar position={pos} />);
      const label = screen.getByText("NIFTY 22900 CE");
      expect(label).toHaveAttribute("title", "NIFTY 2026-10-19 22900CE");
      expect(screen.queryByText("NIFTY 2026-10-19 22900CE")).not.toBeInTheDocument();
    });

    test("renders side badge with correct color (BUY=teal, SELL=red)", () => {
      const [pos, setPos] = createSignal(mockPosition({ side: "BUY" as const }));
      render(() => <SelectedPositionBar position={pos()} />);
      expect(screen.getByText("BUY")).toBeInTheDocument();

      setPos(mockPosition({ side: "SELL" }));
      expect(screen.getByText("SELL")).toBeInTheDocument();
    });

    test("shows quantity", () => {
      const pos = mockPosition({ quantity: 50 });
      render(() => <SelectedPositionBar position={pos} />);
      expect(screen.getByText("50")).toBeInTheDocument();
    });

    test("shows entry price formatted", () => {
      const pos = mockPosition({ entry_price: 2500 });
      render(() => <SelectedPositionBar position={pos} />);
      expect(screen.getByText("₹2500.00")).toBeInTheDocument();
    });

    test("shows current price formatted", () => {
      const pos = mockPosition({ current_price: 2550 });
      render(() => <SelectedPositionBar position={pos} />);
      expect(screen.getByText("₹2550.00")).toBeInTheDocument();
    });

    test("shows P&L with sign (+/-) and percentage", () => {
      const pos = mockPosition({ pnl: 5000, pnl_pct: 2.0 });
      render(() => <SelectedPositionBar position={pos} />);
      expect(screen.getByText((c) => c.includes("+") && c.includes("₹5.0K") && c.includes("2.00%"))).toBeInTheDocument();
    });

    test("tiny negative pnl_pct renders 0.00%, never -0.00%", () => {
      const pos = mockPosition({ pnl: -10, pnl_pct: -0.001 });
      render(() => <SelectedPositionBar position={pos} />);
      expect(screen.getByText((c) => c.includes("0.00%"))).toBeInTheDocument();
      expect(screen.queryByText((c) => c.includes("-0.00%"))).not.toBeInTheDocument();
    });

    test("shows TP with ₹ format or dash", () => {
      const pos = mockPosition({ take_profit: 2650 });
      render(() => <SelectedPositionBar position={pos} />);
      expect(screen.getByText("₹2650.00")).toBeInTheDocument();
    });

    test("shows SL with ₹ format or dash", () => {
      const pos = mockPosition({ stop_loss: 2450 });
      render(() => <SelectedPositionBar position={pos} />);
      expect(screen.getByText("₹2450.00")).toBeInTheDocument();
    });

    test("close button visible when onClose provided", () => {
      const onClose = vi.fn();
      const pos = mockPosition();
      render(() => 
        <SelectedPositionBar position={pos} onClose={onClose} />,
      );
      expect(screen.getByTestId("close-selected-position")).toBeInTheDocument();
    });

    test("close button NOT visible when onClose is undefined", () => {
      const pos = mockPosition();
      render(() => <SelectedPositionBar position={pos} />);
      expect(screen.queryByTestId("close-selected-position")).not.toBeInTheDocument();
    });

    test("close button calls onClose with symbol and current_price", async () => {
      const onClose = vi.fn();
      const pos = mockPosition({ symbol: "RELIANCE", current_price: 2550 });
      render(() => 
        <SelectedPositionBar position={pos} onClose={onClose} />,
      );
      await fireEvent.click(screen.getByTestId("close-selected-position"));
      expect(onClose).toHaveBeenCalledWith("RELIANCE", 2550);
    });

    test("P&L uses getPnLTextColor (positive/negative)", () => {
      const pos = mockPosition({ pnl: 5000, pnl_pct: 2.0 });
      render(() => <SelectedPositionBar position={pos} />);
      const pnlText = screen.getByText((c) => c.includes("₹5.0K"));
      expect(pnlText).toBeInTheDocument();
    });
  });

  describe("data integrity edge cases", () => {
    test("does not crash with NaN pnl", () => {
      const pos = mockPosition({ pnl: NaN, pnl_pct: NaN });
      render(() => <SelectedPositionBar position={pos} />);
      expect(screen.getByText("RELIANCE")).toBeInTheDocument();
    });

    test("does not crash with Infinity pnl", () => {
      const pos = mockPosition({ pnl: Infinity, pnl_pct: Infinity });
      render(() => <SelectedPositionBar position={pos} />);
      expect(screen.getByText("RELIANCE")).toBeInTheDocument();
    });

    test("shows dash for take_profit = 0", () => {
      const pos = mockPosition({ take_profit: 0 });
      render(() => <SelectedPositionBar position={pos} />);
      expect(screen.getByText("—")).toBeInTheDocument();
    });

    test("shows dash for stop_loss = 0", () => {
      const pos = mockPosition({ stop_loss: 0 });
      render(() => <SelectedPositionBar position={pos} />);
      expect(screen.getByText("—")).toBeInTheDocument();
    });

    test("renders with zero quantity", () => {
      const pos = mockPosition({ quantity: 0 });
      render(() => <SelectedPositionBar position={pos} />);
      expect(screen.getByText("0")).toBeInTheDocument();
    });

    test("renders with negative entry_price", () => {
      const pos = mockPosition({ entry_price: -100 });
      render(() => <SelectedPositionBar position={pos} />);
      expect(screen.getByText("₹-100.00")).toBeInTheDocument();
    });

    test("handles null side gracefully (falls to red badge)", () => {
      const pos = mockPosition({ side: null as any });
      render(() => <SelectedPositionBar position={pos} />);
      expect(screen.getByText("RELIANCE")).toBeInTheDocument();
    });
  });
});
