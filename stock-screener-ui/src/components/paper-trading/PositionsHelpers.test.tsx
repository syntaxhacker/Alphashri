// @vitest-environment happy-dom
import { afterEach, describe, it, expect, test, vi } from "vitest";
import { createSignal } from "solid-js";
import { render, screen } from "@solidjs/testing-library";
import {
  formatNear,
  groupPositionsByStrategy,
  calcStrategySummary,
  PositionsTableBody,
  PnLDisplay,
  PNL_COLUMN_SIZE,
} from "./PositionsHelpers";
import type { PaperPosition, PaperScanItem } from "../../types/paperTrading";
import { mockPosition } from "./testFixtures";

// `near_pct` is not on PaperScanItem yet (F14a owns the types refill).
type ItemWithNear = PaperScanItem & { near_pct?: number };

vi.mock("../common/useTablePrefs", () => ({
  useTablePrefs: () => ({
    prefs: () => ({ sorting: [], order: [], hidden: [] }),
    status: () => "ready",
    error: () => null,
    hydrated: () => true,
    setSorting: vi.fn(),
    setColumnPrefs: vi.fn(),
    retry: vi.fn(),
  }),
}));

describe("PositionsHelpers", () => {
  describe("formatNear", () => {
    // Backend near_pct is canonical; 9.99 deliberately differs from the 1.75%
    // an OR-range recompute would produce for price 2800 / or_high 2850 / or_low 2750.
    it("renders backend near_pct verbatim", () => {
      const item: ItemWithNear = { symbol: "TEST", status: "watching", price: 2800, or_high: 2850, or_low: 2750, near_pct: 9.99 };
      expect(formatNear(item)).toBe("9.99%");
    });

    it("renders signed near_pct verbatim", () => {
      const item: ItemWithNear = { symbol: "TEST", status: "watching", near_pct: -0.5 };
      expect(formatNear(item)).toBe("-0.50%");
    });

    it("formats near_pct to two decimals", () => {
      const item: ItemWithNear = { symbol: "TEST", status: "watching", near_pct: 1.756 };
      expect(formatNear(item)).toBe("1.76%");
    });

    it("returns em dash when near_pct absent even if OR levels present", () => {
      const item: ItemWithNear = { symbol: "TEST", status: "watching", price: 2800, or_high: 2850, or_low: 2750 };
      expect(formatNear(item)).toBe("—");
    });

    it("returns em dash for non-finite near_pct", () => {
      const item: ItemWithNear = { symbol: "TEST", status: "watching", near_pct: NaN };
      expect(formatNear(item)).toBe("—");
    });
  });

  describe("groupPositionsByStrategy", () => {
    it("groups positions by strategy_id", () => {
      const positions = [
        mockPosition({ symbol: "TCS", order_id: "1", quantity: 10, entry_price: 4000, current_price: 4100, pnl: 1000, pnl_pct: 2.5, stop_loss: 3950, take_profit: 4100, margin_used: 40000 }),
        mockPosition({ symbol: "INFY", order_id: "2", quantity: 20, entry_price: 1800, current_price: 1850, pnl: 1000, pnl_pct: 2.78, stop_loss: 1780, take_profit: 1900, margin_used: 36000 }),
        mockPosition({ symbol: "RELIANCE", order_id: "3", quantity: 15, entry_price: 2800, current_price: 2900, pnl: 1500, pnl_pct: 3.57, stop_loss: 2750, take_profit: 3000, margin_used: 42000, strategy_id: 2 }),
      ];

      const result = groupPositionsByStrategy(positions);

      expect(result.size).toBe(2);
      expect(result.get(1)?.length).toBe(2);
      expect(result.get(2)?.length).toBe(1);
    });

    it("handles empty array", () => {
      const result = groupPositionsByStrategy([]);
      expect(result.size).toBe(0);
    });

    it("groups same symbol from different strategies separately", () => {
      const positions = [
        mockPosition({ order_id: "1", strategy_id: 1 }),
        mockPosition({ order_id: "2", strategy_id: 2 }),
      ];

      const result = groupPositionsByStrategy(positions);

      expect(result.size).toBe(2);
      expect(result.get(1)?.length).toBe(1);
      expect(result.get(2)?.length).toBe(1);
      expect(result.get(1)?.[0].symbol).toBe("RELIANCE");
      expect(result.get(2)?.[0].symbol).toBe("RELIANCE");
    });

    it("groups same symbol from same strategy together", () => {
      const positions = [
        mockPosition({ order_id: "1" }),
        mockPosition({ order_id: "2", side: "SELL", quantity: 15, entry_price: 2850, current_price: 2800, pnl: 750, pnl_pct: 1.75, stop_loss: 2900, take_profit: 2700, margin_used: 42750 }),
      ];

      const result = groupPositionsByStrategy(positions);

      expect(result.size).toBe(1);
      expect(result.get(1)?.length).toBe(2);
    });

    it("groups positions with null strategy_id under key 0", () => {
      const positions = [
        mockPosition({ symbol: "TCS", strategy_id: undefined as any, order_id: "1" }),
      ];

      const result = groupPositionsByStrategy(positions);

      expect(result.size).toBe(1);
      expect(result.get(0)?.length).toBe(1);
    });
  });

  describe("calcStrategySummary", () => {
    it("calculates total P&L correctly", () => {
      const positions = [
        mockPosition({ symbol: "TCS", order_id: "1", quantity: 10, entry_price: 4000, current_price: 4100, pnl: 1000, pnl_pct: 2.5, stop_loss: 3950, take_profit: 4100, margin_used: 40000 }),
        mockPosition({ symbol: "INFY", order_id: "2", quantity: 20, entry_price: 1800, current_price: 1700, pnl: -2000, pnl_pct: -5.56, stop_loss: 1780, take_profit: 1900, margin_used: 36000 }),
      ];

      const result = calcStrategySummary(positions);

      expect(result.totalPnl).toBe(-1000);
      expect(result.marginUsed).toBe(76000);
      expect(result.count).toBe(2);
    });

    it("handles empty positions array", () => {
      const positions: PaperPosition[] = [];

      const result = calcStrategySummary(positions);

      expect(result.totalPnl).toBe(0);
      expect(result.marginUsed).toBe(0);
      expect(result.count).toBe(0);
    });

    it("handles positions without pnl or margin values", () => {
      const positions = [
        mockPosition({ pnl: 0, margin_used: 0, pnl_pct: 0 }) as PaperPosition,
      ];

      const result = calcStrategySummary(positions);

      expect(result.totalPnl).toBe(0);
      expect(result.marginUsed).toBe(0);
      expect(result.count).toBe(1);
    });

    it("handles positions with null pnl or undefined margin_used", () => {
      const positions = [
        mockPosition({ pnl: null as any, margin_used: undefined as any, pnl_pct: 2.5 }) as any,
      ];

      const result = calcStrategySummary(positions);

      expect(result.totalPnl).toBe(0);
      expect(result.marginUsed).toBe(0);
      expect(result.count).toBe(1);
    });
    it("prefers backend pnl_net_unrealized over gross pnl", () => {
      const positions = [
        mockPosition({ order_id: "1", pnl: 1000, pnl_net_unrealized: 940 }),
        mockPosition({ order_id: "2", pnl: -2000, pnl_net_unrealized: -2060 }),
      ];

      const result = calcStrategySummary(positions);

      expect(result.totalPnl).toBe(-1120);
      expect(result.count).toBe(2);
    });

    it("falls back to pnl when pnl_net_unrealized absent", () => {
      const positions = [mockPosition({ order_id: "1", pnl: 1000 })];

      const result = calcStrategySummary(positions);

      expect(result.totalPnl).toBe(1000);
    });
  });
});

describe("PnLDisplay", () => {
  test("tracks a changing pnl prop instead of snapshotting it", () => {
    const [pnl, setPnl] = createSignal(100);
    render(() => <PnLDisplay pnl={pnl()} pnlPct={1} flashKey="k" />);
    expect(screen.getByTestId("paper-pnl-amount")).toHaveTextContent("100");

    setPnl(-250);
    expect(screen.getByTestId("paper-pnl-amount")).toHaveTextContent("250");
    expect(screen.getByTestId("paper-pnl-amount")).not.toHaveTextContent("100");
  });
});

describe("P&L cell — full signed amount and % stay visible", () => {  const FULL_AMOUNT = "₹-848";
  const FULL_PCT = "(-11.48%)";
  // Measured 12px monospace advance is ~6.5px; the shared table pads a sized
  // cell 8px on each side. The whole single-line string must fit the column.
  const MONO_ADVANCE_PX = 6.5;
  const CELL_PADDING_PX = 16;
  const MIN_CELL_PX = Math.ceil(`${FULL_AMOUNT} ${FULL_PCT}`.length * MONO_ADVANCE_PX + CELL_PADDING_PX);

  const originalWidth = window.innerWidth;
  afterEach(() => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: originalWidth });
  });

  const renderPnlCell = (width: number) => {
    Object.defineProperty(window, "innerWidth", { configurable: true, value: width });
    const { container } = render(() => (
      <PositionsTableBody
        positions={[mockPosition({ order_id: "pnl-row", symbol: "RELIANCE", pnl: -848, pnl_pct: -11.48 })]}
      />
    ));
    const cell = container.querySelector('[id^="paper-tanstack-cell-pnl"]') as HTMLElement | null;
    expect(cell).not.toBeNull();
    return cell!;
  };

  test.each([1600, 390])("at %ipx the full amount and percent render with no ellipsis", (width) => {
    const cell = renderPnlCell(width);

    // geometry: the sized cell is wide enough for the whole string, and the
    // shared table actually applies that width to the rendered <td>.
    expect(PNL_COLUMN_SIZE).toBeGreaterThanOrEqual(MIN_CELL_PX);
    expect(cell.style.width).toBe(`${PNL_COLUMN_SIZE}px`);

    // structure: both halves are present as separate, untruncated rows.
    const amount = screen.getByTestId("paper-pnl-amount");
    const pct = screen.getByTestId("paper-pnl-pct");
    expect(amount).toHaveTextContent(FULL_AMOUNT);
    expect(pct).toHaveTextContent(FULL_PCT);
    expect(cell.textContent).toContain(FULL_AMOUNT);
    expect(cell.textContent).toContain(FULL_PCT);
    expect(screen.getByTestId("paper-pnl-cell")).toHaveClass("flex-col");
    expect(amount.className).not.toContain("truncate");
    expect(pct.className).not.toContain("truncate");
    expect(amount.style.textOverflow || "").not.toBe("ellipsis");
    expect(pct.style.textOverflow || "").not.toBe("ellipsis");
  });

  test("entry→curr stays on the 12px floor so AGE and close remain inside the panel", () => {
    const { container } = render(() => (
      <PositionsTableBody
        positions={[mockPosition({ order_id: "price-row", symbol: "RELIANCE", quantity: 10, entry_price: 3750, current_price: 3800 })]}
      />
    ));
    const price = container.querySelector(".paper-price-cell");
    expect(price).not.toBeNull();
    expect(price!.className).toContain("text-ui-micro");
  });
});
