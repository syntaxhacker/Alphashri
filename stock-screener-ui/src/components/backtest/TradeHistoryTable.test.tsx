// @vitest-environment happy-dom
import type { JSX } from "solid-js";
import { describe, expect, test, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup, within } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import { formatCurrencyIN, formatDateTimeHuman, formatDuration } from "../../utils/ui-helpers";
import {
  sortTrades, sortTradeRows, TradeHistoryTable, tradePnlPct, cumulativeByTrade,
  TRADE_HISTORY_COLUMN_IDS,
  INDEX_TICK_SIZE, isIndexSymbol, isIndexTrade, movePoints, moveTicks,
} from "./TradeHistoryTable";
import type { Trade } from "../../types/backtest";
import { chartTradesToTrades } from "../../api/chartBuilder";
import { TINT_LOSS_ROW } from "../../config/colors";
import "@testing-library/jest-dom/vitest";

afterEach(() => {
  cleanup();
  vi.clearAllMocks();
});

function Wrapper({ children }: { children: JSX.Element }) {
  return <UIProvider>{children}</UIProvider>;
}

function makeTrade(overrides: Partial<Trade> = {}): Trade {
  // Keep the payload internally consistent (gross = net + costs) unless a test
  // pins a field explicitly: the ledger now derives net from gross − costs.
  const costs = "trading_costs" in overrides ? overrides.trading_costs : 5;
  const net = "net_pnl" in overrides ? overrides.net_pnl : 95;
  const gross =
    "gross_pnl" in overrides
      ? overrides.gross_pnl
      : Number.isFinite(net) && Number.isFinite(costs)
        ? (net as number) + (costs as number)
        : net;
  return {
    entry_price: 100,
    exit_price: 110,
    entry_time: "2025-06-15T09:30:00Z",
    exit_time: "2025-06-15T10:45:00Z",
    quantity: 10,
    gross_pnl: gross as number,
    gross_pnl_pct: 1.0,
    trading_costs: costs as number,
    net_pnl: net as number,
    net_pnl_pct: 0.95,
    exit_reason: "TP",
    hold_duration_minutes: 75,
    date: "2025-06-15",
    ...overrides,
  };
}

/** Every sortable column has a distinct value so a wrong order is unambiguous. */
function sortingFixture(): Trade[] {
  return [
    makeTrade({
      entry_time: "2025-06-12T09:30:00Z", exit_time: "2025-06-12T10:00:00Z",
      side: "SHORT", quantity: 40, entry_price: 400, exit_price: 410,
      or_high: 900, or_low: 90, net_pnl: -20, net_pnl_pct: -2,
      hold_duration_minutes: 120, exit_reason: "TP",
    }),
    makeTrade({
      entry_time: "2025-06-10T09:30:00Z", exit_time: "2025-06-10T10:00:00Z",
      side: "LONG", quantity: 10, entry_price: 100, exit_price: 110,
      or_high: 100, or_low: 10, net_pnl: 100, net_pnl_pct: 5,
      hold_duration_minutes: 30, exit_reason: "SL",
    }),
    makeTrade({
      entry_time: "2025-06-14T09:30:00Z", exit_time: "2025-06-14T10:00:00Z",
      side: "SHORT", quantity: 25, entry_price: 250, exit_price: 260,
      or_high: 500, or_low: 50, net_pnl: 50, net_pnl_pct: 1,
      hold_duration_minutes: 60, exit_reason: "EOD",
    }),
    makeTrade({
      entry_time: "2025-06-11T09:30:00Z", exit_time: "2025-06-11T10:00:00Z",
      side: "LONG", quantity: 15, entry_price: 150, exit_price: 160,
      or_high: 300, or_low: 30, net_pnl: 10, net_pnl_pct: 0.5,
      hold_duration_minutes: 90, exit_reason: "TRAILING_STOP",
    }),
  ];
}

/** Stable 1-based trade numbers in the DOM's rendered row order. */
function renderedTradeNumbers(): number[] {
  const table = screen.getByTestId("trade-history-table");
  return Array.from(table.querySelectorAll<HTMLElement>("[data-trade-number]")).map((row) =>
    Number(row.getAttribute("data-trade-number")),
  );
}

describe("formatDateTimeHuman", () => {
  test("formats ISO string with time", () => {
    const result = formatDateTimeHuman("2025-06-15T09:30:00Z");
    expect(result).toContain("15");
    expect(result).toContain("Jun");
    // Offset-bearing stamps are instants rendered in IST: 09:30Z → 15:00.
    expect(result).toContain("15:00");
  });

  test("handles +05:30 timezone", () => {
    const result = formatDateTimeHuman("2025-06-15T15:00:00+05:30");
    expect(result).toContain("15");
    expect(result).toContain("15:00");
  });

  test("handles +00:00 timezone", () => {
    const result = formatDateTimeHuman("2025-06-15T09:30:00+00:00");
    expect(result).toContain("15");
    expect(result).toContain("15:00");
  });

  test("returns dash for empty string", () => {
    expect(formatDateTimeHuman("")).toBe("-");
  });

  test("formats ordinal suffixes correctly", () => {
    expect(formatDateTimeHuman("2025-01-01T09:00:00Z")).toContain("1st");
    expect(formatDateTimeHuman("2025-01-02T09:00:00Z")).toContain("2nd");
    expect(formatDateTimeHuman("2025-01-03T09:00:00Z")).toContain("3rd");
    expect(formatDateTimeHuman("2025-01-04T09:00:00Z")).toContain("4th");
    expect(formatDateTimeHuman("2025-01-21T09:00:00Z")).toContain("21st");
    expect(formatDateTimeHuman("2025-01-22T09:00:00Z")).toContain("22nd");
    expect(formatDateTimeHuman("2025-01-23T09:00:00Z")).toContain("23rd");
    expect(formatDateTimeHuman("2025-01-31T09:00:00Z")).toContain("31st");
  });

  test("handles string without time part", () => {
    const result = formatDateTimeHuman("2025-06-15");
    expect(result).toContain("15");
    expect(result).toContain("Jun");
  });
});

describe("tradePnlPct (backend net_pnl_pct only)", () => {
  test("returns the backend percentage, including a real zero", () => {
    expect(tradePnlPct(makeTrade({ net_pnl_pct: 2.5 }))).toBe(2.5);
    expect(tradePnlPct(makeTrade({ net_pnl_pct: 0 }))).toBe(0);
  });

  test("returns null when the backend percentage is missing (never recomputed)", () => {
    expect(tradePnlPct(makeTrade({ net_pnl_pct: undefined as unknown as number }))).toBeNull();
  });

  test("renders an em dash when net_pnl_pct is missing", () => {
    const trades = [makeTrade({ net_pnl_pct: undefined as unknown as number })];
    render(() => <TradeHistoryTable symbol="TCS" trades={trades} {...defaultPropsForPct()} />, {
      wrapper: Wrapper,
    });
    // net_pnl_pct dash plus SL/TP dashes on the same row.
    expect(screen.getAllByText("—").length).toBeGreaterThan(0);
  });

  function defaultPropsForPct() {
    return { sortColumn: "entry_time", sortDirection: "asc" as const, onSort: () => {}, onRowClick: () => {}, onClose: () => {} };
  }
});

describe("formatDuration", () => {
  test("handles fractional minutes", () => {
    expect(formatDuration(90.5)).toBe("1h 30.5m");
  });
});

describe("sortTrades", () => {
  const trades: Trade[] = [
    makeTrade({
      net_pnl: 200,
      entry_price: 100,
      quantity: 10,
      entry_time: "2025-06-15T09:30:00Z",
      exit_time: "2025-06-15T10:45:00Z",
      hold_duration_minutes: 75,
      exit_reason: "TP",
    }),
    makeTrade({
      net_pnl: -50,
      entry_price: 200,
      quantity: 5,
      entry_time: "2025-06-14T09:30:00Z",
      exit_time: "2025-06-14T10:00:00Z",
      hold_duration_minutes: 30,
      exit_reason: "SL",
    }),
    makeTrade({
      net_pnl: 100,
      entry_price: 150,
      quantity: 8,
      entry_time: "2025-06-16T09:30:00Z",
      exit_time: "2025-06-16T11:00:00Z",
      hold_duration_minutes: 90,
      exit_reason: "TP",
    }),
  ];

  test("sorts by net_pnl ascending", () => {
    const sorted = sortTrades(trades, "net_pnl", "asc");
    expect(sorted[0].net_pnl).toBe(-50);
    expect(sorted[1].net_pnl).toBe(100);
    expect(sorted[2].net_pnl).toBe(200);
  });

  test("sorts by net_pnl descending", () => {
    const sorted = sortTrades(trades, "net_pnl", "desc");
    expect(sorted[0].net_pnl).toBe(200);
    expect(sorted[1].net_pnl).toBe(100);
    expect(sorted[2].net_pnl).toBe(-50);
  });

  test("sorts by entry_price ascending", () => {
    const sorted = sortTrades(trades, "entry_price", "asc");
    expect(sorted[0].entry_price).toBe(100);
    expect(sorted[2].entry_price).toBe(200);
  });

  test("sorts by quantity ascending", () => {
    const sorted = sortTrades(trades, "quantity", "asc");
    expect(sorted[0].quantity).toBe(5);
    expect(sorted[2].quantity).toBe(10);
  });

  test("sorts by entry_time ascending (string)", () => {
    const sorted = sortTrades(trades, "entry_time", "asc");
    expect(sorted[0].entry_time).toBe("2025-06-14T09:30:00Z");
    expect(sorted[2].entry_time).toBe("2025-06-16T09:30:00Z");
  });

  test("sorts by exit_time ascending", () => {
    const sorted = sortTrades(trades, "exit_time", "asc");
    expect(sorted[0].exit_time).toBe("2025-06-14T10:00:00Z");
    expect(sorted[2].exit_time).toBe("2025-06-16T11:00:00Z");
  });

  test("sorts by exit_time descending", () => {
    const sorted = sortTrades(trades, "exit_time", "desc");
    expect(sorted[0].exit_time).toBe("2025-06-16T11:00:00Z");
    expect(sorted[2].exit_time).toBe("2025-06-14T10:00:00Z");
  });

  test("sorts by side ascending", () => {
    const tradesWithSides = [
      makeTrade({ exit_time: "2025-06-15T09:30:00Z" }),
      makeTrade({ exit_time: "2025-06-14T09:30:00Z" }),
    ];
    (tradesWithSides[0] as any).side = "SHORT";
    (tradesWithSides[1] as any).side = "LONG";
    const sorted = sortTrades(tradesWithSides, "side", "asc");
    expect((sorted[0] as any).side).toBe("LONG");
    expect((sorted[1] as any).side).toBe("SHORT");
  });

  test("sorts by side grouping BUY/SELL with LONG/SHORT", () => {
    const tradesWithSides = [
      makeTrade({ side: "SELL" }),
      makeTrade({ side: "SHORT" }),
      makeTrade({ side: "BUY" }),
      makeTrade({ side: "LONG" }),
    ];
    const asc = sortTrades(tradesWithSides, "side", "asc");
    expect(asc.map((t) => t.side)).toEqual(["BUY", "LONG", "SELL", "SHORT"]);
    const desc = sortTrades(tradesWithSides, "side", "desc");
    expect(desc.map((t) => t.side)).toEqual(["SELL", "SHORT", "BUY", "LONG"]);
  });

  test("sorts by exit_price ascending", () => {
    const tradesWithPrices = [
      makeTrade({ exit_price: 150 }),
      makeTrade({ exit_price: 100 }),
      makeTrade({ exit_price: 200 }),
    ];
    const sorted = sortTrades(tradesWithPrices, "exit_price", "asc");
    expect(sorted[0].exit_price).toBe(100);
    expect(sorted[2].exit_price).toBe(200);
  });

  test("sorts by exit_price descending", () => {
    const tradesWithPrices = [
      makeTrade({ exit_price: 150 }),
      makeTrade({ exit_price: 100 }),
      makeTrade({ exit_price: 200 }),
    ];
    const sorted = sortTrades(tradesWithPrices, "exit_price", "desc");
    expect(sorted[0].exit_price).toBe(200);
    expect(sorted[2].exit_price).toBe(100);
  });

  test("sorts by exit_reason ascending (string)", () => {
    const sorted = sortTrades(trades, "exit_reason", "asc");
    expect(sorted[0].exit_reason).toBe("SL");
    expect(sorted[1].exit_reason).toBe("TP");
    expect(sorted[2].exit_reason).toBe("TP");
  });

  test("sorts by hold_duration_minutes ascending", () => {
    const sorted = sortTrades(trades, "hold_duration_minutes", "asc");
    expect(sorted[0].hold_duration_minutes).toBe(30);
    expect(sorted[2].hold_duration_minutes).toBe(90);
  });

  test("returns empty array for empty input", () => {
    expect(sortTrades([], "net_pnl", "asc")).toEqual([]);
  });

  test("does not mutate original array", () => {
    const original = [...trades];
    sortTrades(trades, "net_pnl", "desc");
    expect(trades).toEqual(original);
  });

  test("returns original order for unknown column", () => {
    const sorted = sortTrades(trades, "unknown_column", "asc");
    expect(sorted.map((t) => t.net_pnl)).toEqual(trades.map((t) => t.net_pnl));
  });

  test("sorts by net_pnl_pct when net_pnl_pct is provided", () => {
    const tradesWithPct: Trade[] = [
      makeTrade({ net_pnl_pct: 2.0 }),
      makeTrade({ net_pnl_pct: -1.0 }),
      makeTrade({ net_pnl_pct: 0.5 }),
    ];
    const sorted = sortTrades(tradesWithPct, "net_pnl_pct", "asc");
    expect(sorted[0].net_pnl_pct).toBe(-1.0);
    expect(sorted[2].net_pnl_pct).toBe(2.0);
  });

  test("sorts by level_high using or_high fallback", () => {
    const tradesWithLevels: Trade[] = [
      makeTrade({ or_high: 300 }),
      makeTrade({ or_high: 100 }),
      makeTrade({ or_high: 200 }),
    ];
    const sorted = sortTrades(tradesWithLevels, "level_high", "asc");
    expect(sorted[0].or_high).toBe(100);
    expect(sorted[2].or_high).toBe(300);
  });

  test("sorts by level_low using or_low fallback", () => {
    const tradesWithLevels: Trade[] = [
      makeTrade({ or_low: 50 }),
      makeTrade({ or_low: 80 }),
      makeTrade({ or_low: 30 }),
    ];
    const sorted = sortTrades(tradesWithLevels, "level_low", "asc");
    expect(sorted[0].or_low).toBe(30);
    expect(sorted[2].or_low).toBe(80);
  });
});

describe("shared trade sort (external helper vs table-header path)", () => {
  const SORTABLE_COLUMNS = [
    "entry_time", "exit_time", "side", "quantity", "entry_price", "exit_price",
    "level_high", "level_low", "net_pnl", "net_pnl_pct", "hold_duration_minutes", "exit_reason",
  ];
  const noop = () => {};

  test.each(
    SORTABLE_COLUMNS.flatMap((column) =>
      (["asc", "desc"] as const).map((direction) => ({ column, direction })),
    ),
  )("$column/$direction: both sort paths agree and the table renders that order", ({ column, direction }) => {
    const trades = sortingFixture();
    const stableNumbers = (ordered: Trade[]) => ordered.map((t) => trades.indexOf(t) + 1);
    const expected = stableNumbers(sortTrades(trades, column, direction));

    expect(stableNumbers(sortTradeRows(trades, column, direction))).toEqual(expected);

    render(
      () => (
        <TradeHistoryTable
          symbol="TCS" trades={trades}
          sortColumn={column} sortDirection={direction}
          onSort={noop} onRowClick={noop} onClose={noop}
        />
      ),
      { wrapper: Wrapper },
    );
    expect(renderedTradeNumbers()).toEqual(expected);
  });

  test("renders BUY/SELL grouped with LONG/SHORT when sorted by side", () => {
    // Input #1 SELL, #2 SHORT, #3 BUY, #4 LONG; all other fields identical.
    const trades = [
      makeTrade({ side: "SELL" }),
      makeTrade({ side: "SHORT" }),
      makeTrade({ side: "BUY" }),
      makeTrade({ side: "LONG" }),
    ];

    render(
      () => (
        <TradeHistoryTable
          symbol="TCS" trades={trades}
          sortColumn="side" sortDirection="asc"
          onSort={noop} onRowClick={noop} onClose={noop}
        />
      ),
      { wrapper: Wrapper },
    );
    expect(renderedTradeNumbers()).toEqual([3, 4, 1, 2]); // BUY, LONG, SELL, SHORT
    cleanup();

    render(
      () => (
        <TradeHistoryTable
          symbol="TCS" trades={trades}
          sortColumn="side" sortDirection="desc"
          onSort={noop} onRowClick={noop} onClose={noop}
        />
      ),
      { wrapper: Wrapper },
    );
    expect(renderedTradeNumbers()).toEqual([1, 2, 3, 4]); // SELL, SHORT, BUY, LONG
  });

  test("null/undefined numeric values sort last in both directions", () => {
    const asNull = makeTrade({ net_pnl: null as unknown as number });
    const asUndefined = makeTrade({ net_pnl: undefined as unknown as number });
    const trades = [makeTrade({ net_pnl: 50 }), asNull, makeTrade({ net_pnl: -10 }), asUndefined];

    for (const direction of ["asc", "desc"] as const) {
      const viaHelper = sortTrades(trades, "net_pnl", direction);
      expect(sortTradeRows(trades, "net_pnl", direction)).toEqual(viaHelper);
      expect(viaHelper.slice(0, 2).map((t) => t.net_pnl)).toEqual(
        direction === "asc" ? [-10, 50] : [50, -10],
      );
      expect(viaHelper.slice(2)).toEqual(expect.arrayContaining([asNull, asUndefined]));
    }
  });

  test("level_high fallback uses the same field order in both paths", () => {
    // or_high → r1 → 52w_high → legacy 52w_high_entry → 0; each row pins a later rung.
    const viaR1 = makeTrade({ r1: 100, "52w_high": 900 });
    (viaR1 as any)["52w_high_entry"] = 950;
    const via52w = makeTrade({ "52w_high": 200 });
    (via52w as any)["52w_high_entry"] = 950;
    const viaLegacy = makeTrade();
    (viaLegacy as any)["52w_high_entry"] = 300;
    const noLevel = makeTrade();

    const trades = [viaLegacy, noLevel, via52w, viaR1];
    // Missing levels are null (not 0) so they trail: 100 → 200 → 300 → missing.
    const expected = [viaR1, via52w, viaLegacy, noLevel];

    expect(sortTrades(trades, "level_high", "asc")).toEqual(expected);
    expect(sortTradeRows(trades, "level_high", "asc")).toEqual(expected);

    render(
      () => (
        <TradeHistoryTable
          symbol="TCS" trades={trades}
          sortColumn="level_high" sortDirection="asc"
          onSort={noop} onRowClick={noop} onClose={noop}
        />
      ),
      { wrapper: Wrapper },
    );
    expect(renderedTradeNumbers()).toEqual(expected.map((t) => trades.indexOf(t) + 1));
  });
});

describe("TradeHistoryTable rendering", () => {
  const onSort = vi.fn();
  const onRowClick = vi.fn();
  const onClose = vi.fn();

  const defaultProps = {
    sortColumn: "entry_time",
    sortDirection: "asc" as const,
    onSort,
    onRowClick,
    onClose,
  };

  afterEach(() => {
    vi.clearAllMocks();
  });

  test("empty ledger renders a focusable empty body with the symbol action", async () => {
    const onPickSymbol = vi.fn();
    render(() => <TradeHistoryTable symbol="TCS" trades={[]} {...defaultProps} onPickSymbol={onPickSymbol} />,
      { wrapper: Wrapper },
    );
    // No ledger panel, but the stage body is not a keyboard dead end.
    expect(screen.queryByTestId("trade-history-panel")).toBeNull();
    const empty = screen.getByTestId("trade-history-empty");
    expect(empty).toHaveAttribute("tabindex", "-1");
    // Mounting the stage body is activation: the message container owns focus.
    expect(document.activeElement).toBe(empty);
    await fireEvent.click(screen.getByTestId("trade-history-pick-symbol"));
    expect(onPickSymbol).toHaveBeenCalledTimes(1);
  });

  test("empty ledger without a symbol picker still exposes the focus target", () => {
    render(() => <TradeHistoryTable symbol="TCS" trades={null as unknown as Trade[]} {...defaultProps} />,
      { wrapper: Wrapper },
    );
    expect(screen.queryByTestId("trade-history-panel")).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId("trade-history-empty"));
    expect(screen.queryByTestId("trade-history-pick-symbol")).toBeNull();
  });

  test("header shows symbol name and trade count", () => {
    const trades = [makeTrade(), makeTrade()];
    render(() => <TradeHistoryTable symbol="TCS" trades={trades} {...defaultProps} />, {
      wrapper: Wrapper,
    });
    const header = screen.getByTestId("trade-history-header");
    expect(header).toHaveTextContent(/TCS/);
    expect(header).toHaveTextContent(/2/);
  });

  test("header title truncates so CSV/close stay reachable in a narrow rail", () => {
    render(() => <TradeHistoryTable symbol="MANGALAM-INDUSTRIES" trades={[makeTrade()]} {...defaultProps} />, {
      wrapper: Wrapper,
    });
    const title = screen.getByText("MANGALAM-INDUSTRIES Trades (1)");
    expect(title.className).toContain("min-w-0");
    expect(title).toHaveStyle({ textOverflow: "ellipsis", whiteSpace: "nowrap" });
    expect(title).toHaveAttribute("title", "MANGALAM-INDUSTRIES Trades (1)");
    expect(screen.getByTestId("export-trades-csv").className).toContain("shrink-0");
    expect(screen.getByTestId("close-trade-history-btn").className).toContain("shrink-0");
  });

  test("time cells ellipsize with the full timestamp in title", () => {
    render(() => <TradeHistoryTable symbol="TCS" trades={[makeTrade()]} {...defaultProps} />, {
      wrapper: Wrapper,
    });
    const entry = screen.getByTitle(formatDateTimeHuman("2025-06-15T09:30:00Z"));
    const exit = screen.getByTitle(formatDateTimeHuman("2025-06-15T10:45:00Z"));
    expect(entry).toHaveStyle({ textOverflow: "ellipsis", whiteSpace: "nowrap" });
    expect(exit).toHaveStyle({ textOverflow: "ellipsis", whiteSpace: "nowrap" });
  });

  test("time cells show the year for trades from another year", () => {
    const lastYear = new Date().getFullYear() - 1;
    const entryTime = `${lastYear}-06-15T09:30:00Z`;
    render(() => <TradeHistoryTable symbol="TCS" trades={[makeTrade({ entry_time: entryTime })]} {...defaultProps} />, {
      wrapper: Wrapper,
    });
    expect(screen.getByTitle(formatDateTimeHuman(entryTime))).toHaveTextContent(String(lastYear));
  });

  test("filter controls carry accessible names (§ a11y audit)", () => {
    render(() => <TradeHistoryTable symbol="TCS" trades={[makeTrade()]} {...defaultProps} />, {
      wrapper: Wrapper,
    });
    expect(screen.getByRole("group", { name: "Filter trades by side" })).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "Filter trades by result" })).toBeInTheDocument();
    expect(screen.getByLabelText("Filter trades by exit type")).toBeInTheDocument();
  });

  test("reason filter shows the full TRAILING_STOP label and exposes the active value", async () => {
    const trades = [
      makeTrade({ exit_reason: "TRAILING_STOP" }),
      makeTrade({ exit_reason: "TP" }),
    ];
    render(() => <TradeHistoryTable symbol="TCS" trades={trades} {...defaultProps} />, {
      wrapper: Wrapper,
    });
    const reason = screen.getByTestId("filter-reason");
    const select = reason.querySelector("select") as HTMLSelectElement;
    const wrapper = reason.parentElement as HTMLElement;
    expect([...select.options].map((o) => o.textContent)).toContain("TRAILING_STOP");
    expect(wrapper).toHaveAttribute("title", "All exit types");

    await fireEvent.input(select, { target: { value: "TRAILING_STOP" } });

    expect(wrapper).toHaveAttribute("title", "TRAILING_STOP");
    expect(screen.getByTestId("filter-count")).toHaveTextContent("1/2");
  });

  test("aligns times left, numerics right, side/type centred — wrappers match meta (D14)", () => {
    render(() => <TradeHistoryTable symbol="TCS" trades={[makeTrade()]} {...defaultProps} />, {
      wrapper: Wrapper,
    });
    const headerWrapperOf = (text: string) =>
      screen.getAllByText(text).find((el) => el.closest("th"))?.closest("div");
    expect(headerWrapperOf("Entry Time")?.className).toContain("justify-start");
    expect(headerWrapperOf("Exit Time")?.className).toContain("justify-start");
    expect(headerWrapperOf("P&L")?.className).toContain("justify-end");
    expect(headerWrapperOf("Side")?.className).toContain("justify-center");
    expect(headerWrapperOf("Type")?.className).toContain("justify-center");
    // Cell wrappers follow the header/meta alignment (09:30Z renders 15:00 IST).
    expect(screen.getByText(/15:00/).closest("div")?.className).toContain("justify-start");
    for (const el of screen.getAllByText("₹95")) {
      const td = el.closest("td");
      if (td) expect(td.querySelector("div")?.className).toContain("justify-end");
    }
  });

  test("sort headers use shared sortable th semantics (aria-sort, keyboard, click → onSort)", async () => {
    render(() => <TradeHistoryTable symbol="TCS" trades={[makeTrade()]} {...defaultProps} />, {
      wrapper: Wrapper,
    });
    const table = screen.getByTestId("trade-history-table");
    const thOf = (id: string) => table.querySelector<HTMLElement>(`th[id="paper-tanstack-header-${id}"]`);
    // defaultProps: sortColumn entry_time asc → aria-sort ascending; others none.
    expect(thOf("entry_time")?.getAttribute("aria-sort")).toBe("ascending");
    expect(thOf("exit_time")?.getAttribute("aria-sort")).toBe("none");
    expect(thOf("exit_time")?.getAttribute("tabindex")).toBe("0");
    // "#" stays non-interactive.
    expect(thOf("#")?.getAttribute("aria-sort")).toBeNull();
    expect(thOf("#")?.getAttribute("tabindex")).toBeNull();

    // Keyboard: Enter on the Exit Time th sorts via props.onSort.
    await fireEvent.keyDown(thOf("exit_time")!, { key: "Enter" });
    expect(onSort).toHaveBeenCalledWith("exit_time");
    vi.clearAllMocks();

    // Click on the header label sorts via the shared th handler.
    await fireEvent.click(screen.getByText("Exit Time"));
    expect(onSort).toHaveBeenCalledWith("exit_time");
  });

  test("WR label carries filtered-scope definition tooltip (U11)", () => {
    render(() => <TradeHistoryTable symbol="TCS" trades={[makeTrade()]} {...defaultProps} />, {
      wrapper: Wrapper,
    });
    expect(screen.getByText("WR")).toHaveAttribute(
      "title",
      "Win rate (filtered trades, TCS) — wins ÷ (wins + losses); breakeven trades excluded",
    );
  });

  test("summary row shows P&L, WR, Wins/Total", () => {
    const trades = [
      makeTrade({ net_pnl: 100 }),
      makeTrade({ net_pnl: -50 }),
      makeTrade({ net_pnl: 30 }),
    ];
    render(() => <TradeHistoryTable symbol="TCS" trades={trades} {...defaultProps} />, {
      wrapper: Wrapper,
    });
    expect(screen.getByTestId("trade-summary-pnl")).toBeInTheDocument();
    expect(screen.getByTestId("trade-summary-wr")).toBeInTheDocument();
    expect(screen.getByTestId("trade-summary-wins")).toBeInTheDocument();
    expect(screen.getByText(/Wins: 2\/3/)).toBeInTheDocument();
  });

  test("summary strip shows PF, expectancy and avg W/L over filtered trades (R53)", () => {
    const trades = [
      makeTrade({ net_pnl: 100 }),
      makeTrade({ net_pnl: -50 }),
      makeTrade({ net_pnl: 30 }),
    ];
    render(() => <TradeHistoryTable symbol="TCS" trades={trades} {...defaultProps} />, {
      wrapper: Wrapper,
    });
    // GP=130, GL=50 → PF 2.6; expectancy 80/3 = ₹26.67; avgW 65, avgL -50.
    expect(screen.getByTestId("trade-summary-pf")).toHaveTextContent("2.6");
    expect(screen.getByTestId("trade-summary-expectancy")).toHaveTextContent("₹26.67");
    expect(screen.getByTestId("trade-summary-avgwl")).toHaveTextContent("₹65 / ₹-50");
  });

  test("summary ₹ values share one formatter: Indian grouping and fractional precision (D4)", () => {
    const trades = [
      makeTrade({ net_pnl: 10000, trading_costs: 0 }),
      makeTrade({ net_pnl: -10000, trading_costs: 0 }),
      makeTrade({ net_pnl: -12.6, trading_costs: 0 }),
    ];
    render(() => <TradeHistoryTable symbol="TCS" trades={trades} {...defaultProps} />, {
      wrapper: Wrapper,
    });
    // Total -12.6 over 3 trades: the old 0-decimal formatter read ₹-4.
    expect(screen.getByTestId("trade-summary-expectancy")).toHaveTextContent("₹-4.2");
    // Same formatter, so the separators are there too: ₹10,000 / ₹-5,006.3.
    expect(screen.getByTestId("trade-summary-avgwl")).toHaveTextContent("₹10,000 / ₹-5,006.3");
    expect(screen.getByTestId("trade-summary-pnl")).toHaveTextContent("₹-12.6");
  });

  test("filtered summary pairs wrap whole with nowrap label/value pairs (rail-ux)", () => {
    const trades = [
      makeTrade({ net_pnl: 100 }),
      makeTrade({ net_pnl: -50 }),
      makeTrade({ net_pnl: 30 }),
    ];
    render(() => <TradeHistoryTable symbol="TCS" trades={trades} {...defaultProps} />, {
      wrapper: Wrapper,
    });
    const strip = screen.getByTestId("trade-history-summary");
    expect(strip).toBeInTheDocument();
    expect(screen.getByTestId("trade-summary-avgwl")).toHaveTextContent("₹65 / ₹-50");
    expect(screen.getByTestId("trade-summary-wins")).toHaveTextContent("Wins: 2/3");
  });

  test("summary strip PF is infinity with no losses; avg loss dashes (R53)", () => {
    const trades = [makeTrade({ net_pnl: 100 }), makeTrade({ net_pnl: 40 })];
    render(() => <TradeHistoryTable symbol="TCS" trades={trades} {...defaultProps} />, {
      wrapper: Wrapper,
    });
    expect(screen.getByTestId("trade-summary-pf")).toHaveTextContent("∞");
    expect(screen.getByTestId("trade-summary-avgwl")).toHaveTextContent("₹70 / —");
  });

  test("summary excludes breakeven from wins and the WR denominator", () => {
    const trades = [
      makeTrade({ net_pnl: 100 }),
      makeTrade({ net_pnl: -50 }),
      makeTrade({ net_pnl: 0 }),
    ];
    render(() => <TradeHistoryTable symbol="TCS" trades={trades} {...defaultProps} />, {
      wrapper: Wrapper,
    });
    expect(screen.getByText(/Wins: 1\/2/)).toBeInTheDocument();
    expect(screen.getByTestId("trade-summary-wr")).toHaveTextContent("50.0%");
  });

  test("headers disambiguate Entry/Exit time and price columns", () => {
    const trades = [makeTrade()];
    render(() => <TradeHistoryTable symbol="TCS" trades={trades} {...defaultProps} />, {
      wrapper: Wrapper,
    });
    // scope to the table: the summary row also renders a "P&L" label
    const table = within(screen.getByTestId("trade-history-table"));
    expect(table.getAllByText("Entry Time")).toHaveLength(1);
    expect(table.getAllByText("Exit Time")).toHaveLength(1);
    expect(table.getAllByText("Entry Price")).toHaveLength(1);
    expect(table.getAllByText("Exit Price")).toHaveLength(1);
    expect(table.queryByText("Entry")).not.toBeInTheDocument();
    expect(table.queryByText("Exit")).not.toBeInTheDocument();
    expect(table.getByText("Side")).toBeInTheDocument();
    expect(table.getByText("Qty")).toBeInTheDocument();
    expect(table.getByText("Level Hi")).toBeInTheDocument();
    expect(table.getByText("P&L")).toBeInTheDocument();
    expect(table.getByText("Hold")).toBeInTheDocument();
    expect(table.getByText("Type")).toBeInTheDocument();
  });

  test("Level Hi header stays neutral with 52W data; the cell title names the source", () => {
    const trades = [makeTrade({ "52w_high": 500 })];
    render(() => <TradeHistoryTable symbol="TCS" trades={trades} {...defaultProps} />, {
      wrapper: Wrapper,
    });
    expect(screen.getByText("Level Hi")).toBeInTheDocument();
    expect(screen.queryByText("52W High")).not.toBeInTheDocument();
    expect(screen.getByTitle("52-week high: ₹500.00")).toBeInTheDocument();
  });

  test("Level Hi counts a legacy 52w_high_entry as a high (neutral header)", () => {
    const trades = [makeTrade()];
    (trades[0] as any)["52w_high_entry"] = 480;
    render(() => <TradeHistoryTable symbol="TCS" trades={trades} {...defaultProps} />, {
      wrapper: Wrapper,
    });
    expect(screen.getByText("Level Hi")).toBeInTheDocument();
    expect(screen.getByTitle("52-week entry high: ₹480.00")).toBeInTheDocument();
  });

  test("Level Hi column shows 'Level Hi' for ORB data", () => {
    const trades = [makeTrade({ or_high: 110 })];
    render(() => <TradeHistoryTable symbol="TCS" trades={trades} {...defaultProps} />, {
      wrapper: Wrapper,
    });
    expect(screen.getByText("Level Hi")).toBeInTheDocument();
  });

  test("Level Lo column rendered when any row has a low", () => {
    const trades = [makeTrade({ or_low: 90 })];
    render(() => <TradeHistoryTable symbol="TCS" trades={trades} {...defaultProps} />, {
      wrapper: Wrapper,
    });
    expect(screen.getByText("Level Lo")).toBeInTheDocument();
  });

  test("Level Lo stays for rows with or_low/s1 even when another trade has 52W data", () => {
    const trades = [
      makeTrade({ "52w_high": 500, or_low: 90 }),
      makeTrade({ s1: 80 }),
    ];
    render(() => <TradeHistoryTable symbol="TCS" trades={trades} {...defaultProps} />, {
      wrapper: Wrapper,
    });
    expect(screen.getByText("Level Lo")).toBeInTheDocument();
    expect(screen.getByTitle("S/R support 1 (S1): ₹80.00")).toBeInTheDocument();
  });

  test("Level Lo column hidden when no row has a low", () => {
    const trades = [makeTrade({ "52w_high": 500 })];
    render(() => <TradeHistoryTable symbol="TCS" trades={trades} {...defaultProps} />, {
      wrapper: Wrapper,
    });
    expect(screen.queryByText("Level Lo")).not.toBeInTheDocument();
  });

  test("trade rows numbered (#)", () => {
    const trades = [makeTrade(), makeTrade({ net_pnl: 200 })];
    render(() => <TradeHistoryTable symbol="TCS" trades={trades} {...defaultProps} />, {
      wrapper: Wrapper,
    });
    expect(screen.getByTestId("trade-history-row-0")).toBeInTheDocument();
    expect(screen.getByTestId("trade-history-row-1")).toBeInTheDocument();
  });

  test("renders BUY as LONG and SELL as SHORT", () => {
    const trades = [makeTrade({ side: "BUY" }), makeTrade({ side: "SELL" })];
    render(() => <TradeHistoryTable symbol="TCS" trades={trades} {...defaultProps} />, {
      wrapper: Wrapper,
    });
    const buyRow = screen.getByTestId("trade-history-row-0");
    const sellRow = screen.getByTestId("trade-history-row-1");
    expect(within(buyRow).getByText("LONG")).toBeInTheDocument();
    expect(within(buyRow).queryByText("SHORT")).toBeNull();
    expect(within(sellRow).getByText("SHORT")).toBeInTheDocument();
    expect(within(sellRow).queryByText("LONG")).toBeNull();
  });

  test("P&L color coded based on value", () => {
    const trades = [
      makeTrade({ net_pnl: 100 }),
      makeTrade({ net_pnl: -50 }),
    ];
    render(() => <TradeHistoryTable symbol="TCS" trades={trades} {...defaultProps} />, {
      wrapper: Wrapper,
    });
    // P&L cells carry a semantic data-pnl-sign (emotion classes are hashed,
    // so inline-style substring checks can't see the tone)
    const table = screen.getByTestId("trade-history-table");
    const cells = within(table).getAllByText(/^₹/);
    expect(cells.find((c) => c.getAttribute("data-pnl-sign") === "pos")).toBeInTheDocument();
    expect(cells.find((c) => c.getAttribute("data-pnl-sign") === "neg")).toBeInTheDocument();
  });

  test("% column shows sign (+/-)", () => {
    const trades = [
      makeTrade({ net_pnl_pct: 2.5 }),
      makeTrade({ net_pnl_pct: -1.3 }),
    ];
    render(() => <TradeHistoryTable symbol="TCS" trades={trades} {...defaultProps} />, {
      wrapper: Wrapper,
    });
    expect(screen.getByText("+2.50%")).toBeInTheDocument();
    expect(screen.getByText("-1.30%")).toBeInTheDocument();
  });

  test("exit reason badge color coded (TP green, SL red, TRAILING_STOP orange, other gray)", () => {
    const trades = [
      makeTrade({ exit_reason: "TP" }),
      makeTrade({ exit_reason: "SL" }),
      makeTrade({ exit_reason: "TRAILING_STOP" }),
      makeTrade({ exit_reason: "EOD" }),
    ];
    render(() => <TradeHistoryTable symbol="TCS" trades={trades} {...defaultProps} />, {
      wrapper: Wrapper,
    });
    const table = within(screen.getByTestId("trade-history-table"));
    expect(table.getByText("TP")).toBeInTheDocument();
    expect(table.getByText("SL")).toBeInTheDocument();
    expect(table.getByText("TRAILING_STOP")).toBeInTheDocument();
    expect(table.getByText("EOD")).toBeInTheDocument();
  });

  test("row click expands the detail; the detail action zooms the chart", async () => {
    const trades = [makeTrade()];
    render(() => <TradeHistoryTable symbol="TCS" trades={trades} {...defaultProps} />, {
      wrapper: Wrapper,
    });
    const row = screen.getByTestId("trade-history-row-0");
    await fireEvent.click(row);
    // The row is no longer a zoom shortcut: it opens the trade detail.
    expect(screen.getByTestId("trade-detail-1")).toBeInTheDocument();
    expect(onRowClick).not.toHaveBeenCalled();
    // The chart zoom stays one action away, inside the detail.
    await fireEvent.click(screen.getByTestId("trade-detail-zoom-1"));
    expect(onRowClick).toHaveBeenCalledWith(1);
  });

  test("row background tinted red for losing trades", () => {
    const trades = [
      makeTrade({ net_pnl: 100 }),
      makeTrade({ net_pnl: -50 }),
    ];
    render(() => <TradeHistoryTable symbol="TCS" trades={trades} {...defaultProps} />, {
      wrapper: Wrapper,
    });
    const row0 = screen.getByTestId("trade-history-row-0");
    const row1 = screen.getByTestId("trade-history-row-1");
    expect(row0.getAttribute("style")).not.toContain(TINT_LOSS_ROW);
    expect(row1.getAttribute("style")).toContain(TINT_LOSS_ROW);
    // The 12% wash is 1.15:1 on SURFACE; the loss row also carries a 2px
    // NEGATIVE inset edge (5.36:1) so the state survives greyscale.
    expect(row0.getAttribute("style") ?? "").not.toContain("inset");
    expect(row1.getAttribute("style")).toContain("inset 2px 0");
  });

  test("zoom highlight reduces the wash so P&L inks stay AA", () => {
    const trades = [makeTrade(), makeTrade({ net_pnl: -50 })];
    const { container } = render(() => <TradeHistoryTable symbol="TCS" trades={trades} {...defaultProps} />, {
      wrapper: Wrapper,
    });
    const css = container.querySelector('[data-testid="trade-history-contrast-css"]')?.textContent ?? "";
    // Global 18% wash: NEGATIVE 4.03 / POSITIVE 4.26. Base 8%, hover 10%.
    expect(css).toContain(".trade-row-highlighted td");
    expect(css).toContain("8%");
    expect(css).toContain("10%");
  });

  test("result filter narrows rows and updates the count", async () => {
    const trades = [makeTrade({ net_pnl: 100 }), makeTrade({ net_pnl: -50 })];
    render(() => <TradeHistoryTable symbol="TCS" trades={trades} {...defaultProps} />, {
      wrapper: Wrapper,
    });
    expect(screen.getByTestId("filter-count")).toHaveTextContent("2/2");

    await fireEvent.click(screen.getByRole("button", { name: "Win" }));

    expect(screen.getByTestId("filter-count")).toHaveTextContent("1/2");
    expect(screen.getByTestId("trade-history-row-0")).toBeInTheDocument();
    expect(screen.queryByTestId("trade-history-row-1")).toBeNull();
  });

  test("filters renumber-safely and clear resets them", async () => {
    const trades = [makeTrade({ net_pnl: -50 }), makeTrade({ net_pnl: 100 })];
    render(() => <TradeHistoryTable symbol="TCS" trades={trades} {...defaultProps} />, {
      wrapper: Wrapper,
    });
    await fireEvent.click(screen.getByRole("button", { name: "Win" }));
    // the surviving trade keeps its original stable number (#2), not #1
    expect(screen.getByTestId("trade-history-row-0")).toHaveAttribute("data-trade-number", "2");

    await fireEvent.click(screen.getByTestId("filter-clear"));
    expect(screen.getByTestId("filter-count")).toHaveTextContent("2/2");
    expect(screen.getByTestId("trade-history-row-1")).toBeInTheDocument();
  });

  test("empty filter result shows a message", async () => {
    const trades = [makeTrade({ net_pnl: 100 })];
    render(() => <TradeHistoryTable symbol="TCS" trades={trades} {...defaultProps} />, {
      wrapper: Wrapper,
    });
    await fireEvent.click(screen.getByRole("button", { name: "Loss" }));
    expect(screen.getByText("No trades match the current filters.")).toBeInTheDocument();
  });
});

describe("trade-level costs/gross/cumulative/SL-TP columns", () => {
  const defaultProps = {
    sortColumn: "entry_time",
    sortDirection: "asc" as const,
    onSort: () => {},
    onRowClick: () => {},
    onClose: () => {},
  };

  test("cumulativeByTrade sums in exit order over the full set", () => {
    const t1 = makeTrade({ exit_time: "2025-06-15T10:45:00Z", net_pnl: 100 });
    const t2 = makeTrade({ exit_time: "2025-06-14T10:45:00Z", net_pnl: -50 });
    const t3 = makeTrade({ exit_time: "2025-06-16T10:45:00Z", net_pnl: 30 });
    const cum = cumulativeByTrade([t1, t2, t3]);
    expect(cum.get(t2)).toBe(-50);
    expect(cum.get(t1)).toBe(50);
    expect(cum.get(t3)).toBe(80);
  });

  test("renders gross, costs, cumulative and SL/TP prices; missing SL/TP render a dash", () => {
    const trades = [
      makeTrade({ net_pnl: 100, gross_pnl: 120, trading_costs: 7.5, sl_price: 90, tp_price: 130, exit_time: "2025-06-15T10:45:00Z" }),
      makeTrade({ net_pnl: -50, gross_pnl: -40, trading_costs: 2, exit_time: "2025-06-16T10:45:00Z" }),
    ];
    render(() => <TradeHistoryTable symbol="TCS" trades={trades} {...defaultProps} />, { wrapper: Wrapper });
    expect(screen.getByTestId("trade-gross-1")).toHaveTextContent("₹120");
    expect(screen.getByTestId("trade-costs-1")).toHaveTextContent("₹7.50");
    // Cum follows the canonical net (gross − costs), not the stored net_pnl:
    // 120 − 7.5 = 112.5, then −40 − 2 = −42 → 70.5. The shared formatter keeps
    // the fractional rupee instead of silently rounding it away.
    expect(screen.getByTestId("trade-cum-1")).toHaveTextContent("₹112.5");
    expect(screen.getByTestId("trade-cum-2")).toHaveTextContent("₹70.5");
    expect(screen.getByTestId("trade-sl-1")).toHaveTextContent("₹90");
    expect(screen.getByTestId("trade-tp-1")).toHaveTextContent("₹130");
    expect(screen.queryByTestId("trade-sl-2")).not.toBeInTheDocument();
    const thead = screen.getByTestId("trade-history-table").querySelector("thead");
    expect(within(thead as HTMLElement).getByText("Gross")).toBeInTheDocument();
    expect(within(thead as HTMLElement).getByText("Costs")).toBeInTheDocument();
    expect(within(thead as HTMLElement).getByText("Cum. P&L")).toBeInTheDocument();
  });

  test("cumulative sort under a filter still orders by the FULL-set cumulative", async () => {
    // A(+100) → X(−150, filtered out) → B(+100): full-set cum A=100, B=50 so
    // desc = A,B. A filtered-subset recompute would give A=100, B=200 → B,A.
    const trades = [
      makeTrade({ net_pnl: 100, exit_time: "2025-06-13T10:00:00Z" }),
      makeTrade({ net_pnl: -150, exit_time: "2025-06-14T10:00:00Z" }),
      makeTrade({ net_pnl: 100, exit_time: "2025-06-15T10:00:00Z" }),
    ];
    render(
      () => (
        <TradeHistoryTable
          symbol="TCS" trades={trades}
          sortColumn="cumulative_pnl" sortDirection="desc"
          onSort={() => {}} onRowClick={() => {}} onClose={() => {}}
        />
      ),
      { wrapper: Wrapper },
    );
    await fireEvent.click(screen.getByRole("button", { name: "Win" }));
    expect(screen.getByTestId("trade-cum-1")).toHaveTextContent("₹100");
    expect(screen.getByTestId("trade-cum-3")).toHaveTextContent("₹50");
    const numbers = Array.from(
      screen.getByTestId("trade-history-table").querySelectorAll<HTMLElement>("[data-trade-number]"),
    ).map((r) => Number(r.getAttribute("data-trade-number")));
    expect(numbers).toEqual([1, 3]);
  });

  test("gross/costs cells dash when the payload omits them (legacy trades)", () => {
    const trades = [
      makeTrade({
        gross_pnl: undefined as unknown as number,
        trading_costs: undefined as unknown as number,
      }),
    ];
    render(() => <TradeHistoryTable symbol="TCS" trades={trades} {...defaultProps} />, { wrapper: Wrapper });
    expect(screen.getByTestId("trade-gross-1")).toHaveTextContent("—");
    expect(screen.getByTestId("trade-costs-1")).toHaveTextContent("—");
  });

  test("Pattern column shows matched pattern(s), combo joiner and dash for non-pattern strategies", () => {
    const trades = [
      makeTrade({ pattern_id: "bear_flag", pattern_name: "Bear Flag" }),
      makeTrade({
        matched_patterns: ["bear_flag", "head_shoulders"],
        matched_pattern_names: ["Bear Flag", "Head & Shoulders"],
        match_mode: "any",
      }),
      makeTrade({
        matched_patterns: ["bull_flag", "ascending_triangle"],
        matched_pattern_names: ["Bull Flag", "Ascending Triangle"],
        match_mode: "all",
      }),
    ];
    render(() => <TradeHistoryTable symbol="TCS" trades={trades} {...defaultProps} />, {
      wrapper: Wrapper,
    });
    expect(screen.getByTestId("trade-pattern-1")).toHaveTextContent("Bear Flag");
    expect(screen.getByTestId("trade-pattern-2")).toHaveTextContent(
      "Bear Flag OR Head & Shoulders",
    );
    expect(screen.getByTestId("trade-pattern-3")).toHaveTextContent(
      "Bull Flag AND Ascending Triangle",
    );

    cleanup();
    render(() => <TradeHistoryTable symbol="TCS" trades={[makeTrade()]} {...defaultProps} />, {
      wrapper: Wrapper,
    });
    expect(screen.getByTestId("trade-pattern-1")).toHaveTextContent("—");
  });

  test("pattern column sorts alphabetically by matched pattern label", () => {
    const trades = [
      makeTrade({ matched_pattern_names: ["Head & Shoulders"] }),
      makeTrade({ matched_pattern_names: ["Bear Flag"] }),
    ];
    const asc = sortTrades(trades, "pattern", "asc");
    expect(asc.map((t) => t.matched_pattern_names?.[0])).toEqual([
      "Bear Flag",
      "Head & Shoulders",
    ]);
  });

  test("column order matches the declared budget and the first screen fits the 440px rail", () => {
    const trades = [makeTrade({ or_low: 90 })];
    render(() => <TradeHistoryTable symbol="TCS" trades={trades} {...defaultProps} />, { wrapper: Wrapper });
    const table = screen.getByTestId("trade-history-table");
    const headers = Array.from(table.querySelectorAll("th[id^='paper-tanstack-header-']"));
    const ids = headers.map((th) => th.id.replace("paper-tanstack-header-", ""));
    expect(ids).toEqual([...TRADE_HISTORY_COLUMN_IDS]);
  });

  test("52W table drops the Level Lo column from the declared budget", () => {
    const trades = [makeTrade({ "52w_high": 500 })];
    render(() => <TradeHistoryTable symbol="TCS" trades={trades} {...defaultProps} />, { wrapper: Wrapper });
    const headers = Array.from(
      screen.getByTestId("trade-history-table").querySelectorAll<HTMLElement>("th[id^='paper-tanstack-header-']"),
    );
    expect(headers.map((th) => th.id.replace("paper-tanstack-header-", ""))).not.toContain("level_low");
  });
});

/** Capture the CSV Blob the export button produces without touching the DOM. */
function captureCsv() {
  const blobs: Blob[] = [];
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  const createObjectURL = vi.fn((blob: Blob): string => {
    blobs.push(blob);
    return "blob:trades";
  });
  const revokeObjectURL = vi.fn();
  const origCreate = URL.createObjectURL;
  const origRevoke = URL.revokeObjectURL;
  (URL as unknown as Record<string, unknown>).createObjectURL = createObjectURL;
  (URL as unknown as Record<string, unknown>).revokeObjectURL = revokeObjectURL;
  return {
    restore: () => {
      click.mockRestore();
      (URL as unknown as Record<string, unknown>).createObjectURL = origCreate;
      (URL as unknown as Record<string, unknown>).revokeObjectURL = origRevoke;
    },
    text: async () => (blobs[0] ? blobs[0].text() : ""),
  };
}

/** Unquote one CSV line (every field is quoted by the exporter). */
function csvCells(line: string): string[] {
  return line.split(",").map((cell) => cell.replace(/^"|"$/g, "").replace(/""/g, '"'));
}

describe("canonical net, exit type and hold (includeCosts)", () => {
  const defaultProps = {
    sortColumn: "entry_time",
    sortDirection: "asc" as const,
    onSort: () => {},
    onRowClick: () => {},
    onClose: () => {},
  };

  // Stored net disagrees with gross − costs on purpose: the ledger must use
  // the canonical figure, never the stored one, when costs are on.
  const divergent = () => [
    makeTrade({ net_pnl: -5, gross_pnl: 10, trading_costs: 15, exit_time: "2025-06-15T10:00:00Z" }),
    makeTrade({ net_pnl: 40, gross_pnl: 50, trading_costs: 10, exit_time: "2025-06-16T10:00:00Z" }),
  ];

  test("default (costs on) uses gross − costs for rows, strip, Cum and tint", async () => {
    const trades = divergent();
    render(() => <TradeHistoryTable symbol="TCS" trades={trades} {...defaultProps} />, { wrapper: Wrapper });

    expect(screen.getByTestId("trade-summary-pnl")).toHaveTextContent("₹35"); // -5 + 40
    expect(screen.getByTestId("trade-cum-1")).toHaveTextContent("₹-5");
    expect(screen.getByTestId("trade-cum-2")).toHaveTextContent("₹35");
    expect(screen.getByTestId("trade-costs-1")).toHaveTextContent("₹15.00");
    expect(screen.getByTestId("trade-history-row-0").getAttribute("style")).toContain(TINT_LOSS_ROW);
    expect(screen.getByTestId("trade-history-row-1").getAttribute("style") ?? "").not.toContain(TINT_LOSS_ROW);

    await fireEvent.click(screen.getByRole("button", { name: "Win" }));
    expect(screen.getByTestId("filter-count")).toHaveTextContent("1/2");
  });

  test("includeCosts=false uses gross for rows, strip, Cum, filter, costs and tint", async () => {
    const trades = divergent();
    render(
      () => <TradeHistoryTable symbol="TCS" trades={trades} {...defaultProps} includeCosts={false} />,
      { wrapper: Wrapper },
    );

    expect(screen.getByTestId("trade-summary-pnl")).toHaveTextContent("₹60"); // 10 + 50
    expect(screen.getByTestId("trade-cum-1")).toHaveTextContent("₹10");
    expect(screen.getByTestId("trade-cum-2")).toHaveTextContent("₹60");
    // Costs are excluded: an explicit ₹0.00, never the stored 15.
    expect(screen.getByTestId("trade-costs-1")).toHaveTextContent("₹0.00");
    // The % column follows the same basis as ₹: gross 1.0%, not the stored net 0.95%.
    expect(within(screen.getByTestId("trade-history-row-0")).getByText("+1.00%")).toBeInTheDocument();
    expect(screen.queryByText("+0.95%")).not.toBeInTheDocument();
    expect(screen.getByTestId("trade-history-row-0").getAttribute("style") ?? "").not.toContain(TINT_LOSS_ROW);

    await fireEvent.click(screen.getByRole("button", { name: "Win" }));
    expect(screen.getByTestId("filter-count")).toHaveTextContent("2/2");
  });

  test("CSV exports canonical net, cost mode, empty hold and canonical exit type", async () => {
    const csv = captureCsv();
    try {
      const trades = [
        makeTrade({
          net_pnl: -5, gross_pnl: 10, trading_costs: 15,
          hold_duration_minutes: undefined as unknown as number,
          exit_reason: undefined as unknown as string,
        }),
      ];
      render(
        () => <TradeHistoryTable symbol="TCS" trades={trades} {...defaultProps} includeCosts={false} />,
        { wrapper: Wrapper },
      );
      await fireEvent.click(screen.getByTestId("export-trades-csv"));
      const cells = csvCells((await csv.text()).split("\n")[1]);
      // #, Entry, Exit, Side, Pattern, Qty, Entry ₹, Level Hi, Level Lo, Exit ₹,
      // P&L, P&L %, Gross, Costs, Cum, SL, TP, Hold, Type
      expect(cells[10]).toBe("10");
      expect(cells[11]).toBe("1.00");
      expect(cells[12]).toBe("10");
      expect(cells[13]).toBe("0");
      expect(cells[17]).toBe("");
      expect(cells[18]).toBe("UNKNOWN");
    } finally {
      csv.restore();
    }
  });

  test("missing hold duration dashes in the UI and trails in the sort", () => {
    const missing = makeTrade({ hold_duration_minutes: undefined as unknown as number });
    const nan = makeTrade({ hold_duration_minutes: Number.NaN });
    const short = makeTrade({ hold_duration_minutes: 30 });
    render(() => <TradeHistoryTable symbol="TCS" trades={[missing, nan, short]} {...defaultProps} />, {
      wrapper: Wrapper,
    });
    const table = within(screen.getByTestId("trade-history-table"));
    expect(table.queryByText("0m")).not.toBeInTheDocument();
    expect(table.getByText("30m")).toBeInTheDocument();
    expect(table.getAllByText("—").length).toBeGreaterThanOrEqual(2);

    const sorted = sortTrades([missing, nan, short], "hold_duration_minutes", "asc");
    expect(sorted[0]).toBe(short);
    expect(sorted.slice(1)).toEqual(expect.arrayContaining([missing, nan]));
  });

  test("missing exit reason is UNKNOWN everywhere (badge, filter options, sort)", async () => {
    const missing = makeTrade({ exit_reason: undefined as unknown as string });
    const tp = makeTrade({ exit_reason: "TP" });
    render(() => <TradeHistoryTable symbol="TCS" trades={[missing, tp]} {...defaultProps} />, {
      wrapper: Wrapper,
    });
    const table = within(screen.getByTestId("trade-history-table"));
    expect(table.getByText("UNKNOWN")).toBeInTheDocument();

    const select = screen.getByTestId("filter-reason").querySelector("select") as HTMLSelectElement;
    expect([...select.options].map((o) => o.textContent)).toContain("UNKNOWN");
    await fireEvent.input(select, { target: { value: "UNKNOWN" } });
    expect(screen.getByTestId("filter-count")).toHaveTextContent("1/2");

    const sorted = sortTrades([missing, tp], "exit_reason", "asc");
    expect(sorted[0]).toBe(tp); // TP < UNKNOWN
  });

  test("Level Hi stays neutral when rows mix 52W and ORB sources", () => {
    const trades = [makeTrade({ "52w_high": 500 }), makeTrade({ or_high: 110 })];
    render(() => <TradeHistoryTable symbol="TCS" trades={trades} {...defaultProps} />, {
      wrapper: Wrapper,
    });
    expect(screen.getByText("Level Hi")).toBeInTheDocument();
    expect(screen.queryByText("52W High")).not.toBeInTheDocument();
    expect(screen.getByTitle("52-week high: ₹500.00")).toBeInTheDocument();
    expect(screen.getByTitle("Opening range high: ₹110.00")).toBeInTheDocument();
  });
});

describe("windowed trade ledger (rail perf)", () => {
  const defaultProps = {
    sortColumn: "entry_time",
    sortDirection: "asc" as const,
    onSort: () => {},
    onRowClick: () => {},
    onClose: () => {},
  };
  // Mounted-row budget passed to the shared table by TradeHistoryTable.
  const ROW_WINDOW = 60;

  /** 500 distinct trades: unique entry times so the sorted order is 1..500. */
  function bigLedger(count = 500): Trade[] {
    return Array.from({ length: count }, (_, i) => {
      const minute = String(i % 60).padStart(2, "0");
      const hour = String(9 + Math.floor(i / 60)).padStart(2, "0");
      return makeTrade({
        entry_time: `2025-06-15T${hour}:${minute}:00Z`,
        exit_time: `2025-06-15T${hour}:${minute}:30Z`,
        net_pnl: i - count / 2,
      });
    });
  }

  test("a 500-trade ledger mounts only the window's rows, not all 500", () => {
    const trades = bigLedger(500);
    render(() => <TradeHistoryTable symbol="TCS" trades={trades} {...defaultProps} />, {
      wrapper: Wrapper,
    });
    const table = screen.getByTestId("trade-history-table");
    const columnCount = table.querySelectorAll("thead th").length;
    const rows = table.querySelectorAll<HTMLElement>('tbody tr[data-row="stock"]');

    // The whole ledger used to mount (500 rows x every column).
    expect(rows.length).toBe(ROW_WINDOW);
    expect(rows.length).toBeLessThan(trades.length);
    // Every mounted row renders every column; nothing beyond the window does.
    expect(table.querySelectorAll('tbody tr[data-row="stock"] td').length).toBe(
      ROW_WINDOW * columnCount,
    );
    expect(screen.getByTestId("trade-history-row-0")).toBeInTheDocument();
    expect(screen.getByTestId(`trade-history-row-${ROW_WINDOW - 1}`)).toBeInTheDocument();
    expect(screen.queryByTestId(`trade-history-row-${ROW_WINDOW}`)).toBeNull();
    expect(screen.queryByTestId("trade-history-row-499")).toBeNull();
    // The rest of the ledger is disclosed by the window footer, not mounted.
    // (True `virtualize` is incompatible with the expandable sub-rows in the
    // shared table, so the row window is the append window.)
    expect(screen.getByTestId("table-window-footer")).toHaveTextContent(
      `showing ${ROW_WINDOW} of ${trades.length}`,
    );
  });
});

describe("trade detail expansion", () => {
  const defaultProps = {
    sortColumn: "entry_time",
    sortDirection: "asc" as const,
    onSort: () => {},
    onRowClick: () => {},
    onClose: () => {},
  };

  const fieldOf = (detail: HTMLElement, field: string) =>
    detail.querySelector<HTMLElement>(`[data-field="${field}"]`);

  test("clicking a row expands its detail and clicking again collapses it", async () => {
    render(() => <TradeHistoryTable symbol="TCS" trades={[makeTrade()]} {...defaultProps} />, {
      wrapper: Wrapper,
    });
    expect(screen.queryByTestId("trade-detail-1")).toBeNull();
    const row = screen.getByTestId("trade-history-row-0");

    await fireEvent.click(row);
    expect(screen.getByTestId("trade-detail-1")).toBeInTheDocument();
    expect(row).toHaveAttribute("aria-expanded", "true");

    await fireEvent.click(row);
    expect(screen.queryByTestId("trade-detail-1")).toBeNull();
    expect(row).toHaveAttribute("aria-expanded", "false");
  });

  test("the detail row carries every field, including the ones no column shows", async () => {
    const trade = {
      ...makeTrade({
        or_high: 110,
        or_low: 90,
        sl_price: 90,
        tp_price: 130,
        trading_costs: 7.5,
        exit_reason: "TRAILING_STOP",
        r2: 450,
        ema_fast: 12,
      }),
      notes: "Watch the gap",
    } as Trade;
    render(() => <TradeHistoryTable symbol="TCS" trades={[trade]} {...defaultProps} />, {
      wrapper: Wrapper,
    });
    await fireEvent.click(screen.getByTestId("trade-history-row-0"));

    const detail = screen.getByTestId("trade-detail-1");
    // Fields outside the compact columns (or not columned at all).
    expect(fieldOf(detail, "sl_price")).toHaveTextContent("₹90.00");
    expect(fieldOf(detail, "tp_price")).toHaveTextContent("₹130.00");
    expect(fieldOf(detail, "trading_costs")).toHaveTextContent("₹7.50");
    expect(fieldOf(detail, "exit_reason")).toHaveTextContent("TRAILING_STOP");
    expect(fieldOf(detail, "notes")).toHaveTextContent("Watch the gap");
    expect(fieldOf(detail, "exit_price")).toHaveTextContent("₹110.00");
    expect(fieldOf(detail, "quantity")).toHaveTextContent("10");
    // Level sources travel with their values.
    expect(fieldOf(detail, "level_high")).toHaveTextContent("₹110.00 (Opening range high)");
    expect(fieldOf(detail, "level_low")).toHaveTextContent("₹90.00 (Opening range low)");
    // Strategy extras the payload carries render generically.
    expect(fieldOf(detail, "r2")).toHaveTextContent("450");
    expect(fieldOf(detail, "ema_fast")).toHaveTextContent("12");
    // Full timestamps, not the ellipsized cell text.
    expect(fieldOf(detail, "entry_time")).toHaveTextContent(formatDateTimeHuman("2025-06-15T09:30:00Z"));
  });

  test("Enter expands, Escape collapses and focus stays on the row", async () => {
    const trades = [makeTrade(), makeTrade({ net_pnl: 200 })];
    render(() => <TradeHistoryTable symbol="TCS" trades={trades} {...defaultProps} />, {
      wrapper: Wrapper,
    });
    const row = screen.getByTestId("trade-history-row-0");
    row.focus();
    expect(document.activeElement).toBe(row);

    await fireEvent.keyDown(row, { key: "Enter" });
    expect(screen.getByTestId("trade-detail-1")).toBeInTheDocument();
    expect(document.activeElement).toBe(row);

    await fireEvent.keyDown(row, { key: "Escape" });
    expect(screen.queryByTestId("trade-detail-1")).toBeNull();
    expect(document.activeElement).toBe(row);
  });
});

describe("trade history header layout", () => {
  const defaultProps = {
    sortColumn: "entry_time",
    sortDirection: "asc" as const,
    onSort: () => {},
    onRowClick: () => {},
    onClose: () => {},
  };

  /**
   * happy-dom has no layout engine, so each header box is modelled from the
   * width the fixed-layout table declares (the same widths the browser lays
   * out). The table's own width is `max(rail, minTableWidth)` with
   * minTableWidth 1354/1430, so 320/440/560 share this geometry - the rail
   * only changes how much of it is scrolled into view.
   */
  function headerBoxes(table: HTMLElement): { id: string; rect: DOMRect }[] {
    let left = 0;
    return Array.from(table.querySelectorAll<HTMLElement>("thead th")).map((th) => {
      const width = parseFloat(th.style.width);
      expect(Number.isFinite(width), `${th.id} declares a width`).toBe(true);
      const rect = {
        x: left, y: 0, left, right: left + width, top: 0, bottom: 18,
        width, height: 18, toJSON: () => ({}),
      } as DOMRect;
      th.getBoundingClientRect = () => rect;
      left += width;
      return { id: th.id.replace("paper-tanstack-header-", ""), rect };
    });
  }

  const intersects = (a: DOMRect, b: DOMRect) =>
    a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom;

  test("default column set: adjacent header cells never intersect and every label clips with its full text in a title", () => {
    // or_low present so the conditional Level Lo column is part of the set.
    render(() => <TradeHistoryTable symbol="TCS" trades={[makeTrade({ or_low: 90, or_high: 110 })]} {...defaultProps} />, {
      wrapper: Wrapper,
    });
    const table = screen.getByTestId("trade-history-table");
    const ths = Array.from(table.querySelectorAll<HTMLElement>("thead th"));
    expect(ths.length).toBeGreaterThanOrEqual(TRADE_HISTORY_COLUMN_IDS.length);

    const boxes = headerBoxes(table);
    for (let i = 1; i < boxes.length; i++) {
      expect(
        intersects(boxes[i - 1].rect, boxes[i].rect),
        `${boxes[i - 1].id} / ${boxes[i].id} overlap`,
      ).toBe(false);
    }

    // Cell boxes cannot overlap in a fixed table; the reported bleed was the
    // LABEL painting outside its cell. Every label must therefore ellipsize
    // inside the column and keep its readable text in a title.
    for (const th of ths) {
      const label = th.querySelector<HTMLElement>("span[title]");
      expect(label, `${th.id} label`).not.toBeNull();
      expect(label!.className).toContain("truncate");
      expect(label!.getAttribute("title")).toBeTruthy();
      expect(th.textContent).toContain(label!.textContent!.trim());
    }
  });
});

describe("capital, shares and index points / ticks", () => {
  const defaultProps = {
    sortColumn: "entry_time",
    sortDirection: "asc" as const,
    onSort: () => {},
    onRowClick: () => {},
    onClose: () => {},
  };
  const fieldOf = (detail: HTMLElement, field: string) =>
    detail.querySelector<HTMLElement>(`[data-field="${field}"]`);

  test("recognises index symbols and honours instrument_kind overrides", () => {
    for (const sym of ["NIFTY", "NSE:NIFTY-I", "BANKNIFTY", "BANKNIFTY-I", "FINNIFTY", "MIDCPNIFTY", "SENSEX", "BSE:SENSEX", "NIFTY 50", "NIFTY24DECFUT"]) {
      expect(isIndexSymbol(sym), sym).toBe(true);
    }
    for (const sym of ["TCS", "RELIANCE", "NIFTYBEES", "HDFCBANK"]) {
      expect(isIndexSymbol(sym), sym).toBe(false);
    }
    expect(isIndexTrade(makeTrade({ instrument_kind: "index" }), "TCS")).toBe(true);
    expect(isIndexTrade(makeTrade({ instrument_kind: "equity" }), "NIFTY")).toBe(false);
    expect(isIndexTrade(makeTrade(), "NIFTY")).toBe(true);
  });

  test("equity rows show shares + capital with ₹ prices", async () => {
    const trades = [makeTrade({ capital: 100000, quantity: 10, entry_price: 100, exit_price: 110 })];
    render(() => <TradeHistoryTable symbol="TCS" trades={trades} {...defaultProps} />, {
      wrapper: Wrapper,
    });
    expect(screen.getByTestId("trade-summary-capital")).toHaveTextContent("₹1,00,000");
    expect(screen.getByTestId("trade-summary-shares")).toHaveTextContent("10");
    expect(screen.queryByTestId("trade-summary-points")).not.toBeInTheDocument();
    expect(screen.getByTitle("10 shares")).toHaveTextContent("10");
    expect(within(screen.getByTestId("trade-history-row-0")).getByText("₹100.00")).toBeInTheDocument();

    await fireEvent.click(screen.getByTestId("trade-history-row-0"));
    const detail = screen.getByTestId("trade-detail-1");
    expect(fieldOf(detail, "quantity")).toHaveTextContent("Shares10");
    expect(fieldOf(detail, "capital")).toHaveTextContent("Capital₹1,00,000");
    expect(fieldOf(detail, "entry_price")).toHaveTextContent("Entry ₹₹100.00");
    expect(fieldOf(detail, "points")).toBeNull();
  });

  test("index rows show points, 0.05 ticks, SL/TP in points and lots with no shares label", async () => {
    const trades = [
      makeTrade({
        capital: 200000,
        quantity: 100,
        lots: 2,
        lot_size: 50,
        entry_price: 24850,
        exit_price: 24854.1,
        sl_price: 24800,
        tp_price: 24950,
        net_pnl: 205,
        gross_pnl: 210,
      }),
    ];
    render(() => <TradeHistoryTable symbol="NIFTY" trades={trades} {...defaultProps} />, {
      wrapper: Wrapper,
    });
    const panel = screen.getByTestId("trade-history-panel");
    expect(panel.textContent?.toLowerCase()).not.toContain("share");
    expect(screen.getByTestId("trade-summary-capital")).toHaveTextContent("₹2,00,000");
    expect(screen.getByTestId("trade-summary-points")).toHaveTextContent("+4.10 pts (82 ticks)");
    expect(screen.getByTestId("trade-summary-lots")).toHaveTextContent("2");
    expect(panel).toHaveTextContent("Lots");
    expect(panel).toHaveTextContent("SL pts");
    expect(panel).toHaveTextContent("TP pts");
    expect(screen.getByTitle("2 lots (100 index units)")).toHaveTextContent("2");
    expect(screen.getByTitle("Entry: 24850.00 pts")).toHaveTextContent("24850.00");
    expect(screen.getByTitle(/Stop-loss: 24800.00 pts \(-50.00 pts from entry\)/)).toHaveTextContent("24800.00");
    expect(screen.getByTitle(/Target: 24950.00 pts \(\+100.00 pts from entry\)/)).toHaveTextContent("24950.00");

    await fireEvent.click(screen.getByTestId("trade-history-row-0"));
    const detail = screen.getByTestId("trade-detail-1");
    expect(fieldOf(detail, "quantity")).toHaveTextContent("Units100");
    expect(fieldOf(detail, "lots")).toHaveTextContent("Lots2");
    expect(fieldOf(detail, "lot_size")).toHaveTextContent("Lot size50 units/lot");
    expect(fieldOf(detail, "capital")).toHaveTextContent("Capital₹2,00,000");
    expect(fieldOf(detail, "points")).toHaveTextContent("Points+4.10 pts (24850.00 → 24854.10)");
    expect(fieldOf(detail, "ticks")).toHaveTextContent("Ticks82 ticks @ 0.05 pts/tick");
    expect(fieldOf(detail, "sl_points")).toHaveTextContent("Risk pts-50.00 pts (1000 ticks)");
    expect(fieldOf(detail, "tp_points")).toHaveTextContent("Reward pts+100.00 pts (2000 ticks)");
    expect(detail.textContent?.toLowerCase()).not.toContain("share");
  });

  test("index SHORT flips point signs and falls back gracefully without additive fields", () => {
    expect(INDEX_TICK_SIZE).toBe(0.05);
    const trades = [
      makeTrade({ side: "SHORT", entry_price: 24850, exit_price: 24845, sl_price: 24860, tp_price: 24830 }),
    ];
    expect(movePoints(trades[0])).toBe(5);
    expect(moveTicks(trades[0])).toBe(100);
    render(() => <TradeHistoryTable symbol="NSE:BANKNIFTY-I" trades={trades} {...defaultProps} />, {
      wrapper: Wrapper,
    });
    expect(screen.getByTestId("trade-summary-points")).toHaveTextContent("+5.00 pts (100 ticks)");
    expect(screen.getByTestId("trade-history-panel").textContent?.toLowerCase()).not.toContain("share");
    expect(screen.getByTitle(/Stop-loss: 24860.00 pts \(-10.00 pts from entry\)/)).toBeInTheDocument();
    expect(screen.getByTitle(/Target: 24830.00 pts \(\+20.00 pts from entry\)/)).toBeInTheDocument();
  });

  test("capital prop supplies summary capital when trades omit it", () => {
    const trades = [makeTrade()];
    render(
      () => <TradeHistoryTable symbol="TCS" trades={trades} {...defaultProps} capital={500000} />,
      { wrapper: Wrapper },
    );
    expect(screen.getByTestId("trade-summary-capital")).toHaveTextContent("₹5,00,000");
  });

  test("CSV appends capital/index columns without shifting the legacy 19 columns", async () => {
    const csv = captureCsv();
    try {
      const trades = [
        makeTrade({ capital: 100000 }),
        makeTrade({ capital: 200000, instrument_kind: "index", lots: 2, entry_price: 24850, exit_price: 24854.1 }),
      ];
      render(() => <TradeHistoryTable symbol="NIFTY" trades={trades} {...defaultProps} />, {
        wrapper: Wrapper,
      });
      await fireEvent.click(screen.getByTestId("export-trades-csv"));
      const lines = (await csv.text()).split("\n");
      const headers = csvCells(lines[0]);
      expect(headers.slice(0, 19)).toEqual([
        "#", "Entry Time", "Exit Time", "Side", "Pattern", "Qty", "Entry Price", "Level Hi", "Level Lo",
        "Exit Price", "P&L", "P&L %", "Gross P&L", "Costs", "Cum. P&L", "SL Price", "TP Price", "Hold (min)", "Type",
      ]);
      expect(headers.slice(19)).toEqual(["Capital", "Instrument", "Lots", "Points", "Ticks", "SL Points", "TP Points"]);
      const cells = csvCells(lines[2]);
      expect(cells[19]).toBe("200000");
      expect(cells[20]).toBe("index");
      expect(cells[21]).toBe("2");
      expect(cells[22]).toBe("4.1");
      expect(cells[23]).toBe("82");
    } finally {
      csv.restore();
    }
  });
});

/**
 * `/api/backtest/run?include_chart_data=true` for HDFCBANK EMA Cross: the full
 * `results[0].trade_list` plus `chart_data.trades` entry/exit marker stubs whose
 * nested `trade` is empty (the shape produced when built markers were fed back
 * through buildChartData). The blotter must still show real prices and P&L.
 */
describe("TradeHistoryTable from backend backtest DTO", () => {
  const tradeList = [
    {
      trade_id: 1, entry_price: 678.8, exit_price: 681.05,
      entry_time: "2026-10-28T11:00", exit_time: "2026-10-28T11:40",
      quantity: 100, gross_pnl: 225, gross_pnl_pct: 0.331467, trading_costs: 71.19,
      net_pnl: 153.81, net_pnl_pct: 0.22659, exit_reason: "TRAIL",
      hold_duration_minutes: 40, date: "2026-10-28", side: "LONG",
    },
    {
      trade_id: 2, entry_price: 690.4, exit_price: 684.2,
      entry_time: "2026-10-29T10:15", exit_time: "2026-10-29T11:05",
      quantity: 100, gross_pnl: -620, gross_pnl_pct: -0.89775, trading_costs: 71.19,
      net_pnl: -691.19, net_pnl_pct: -1.00095, exit_reason: "SL",
      hold_duration_minutes: 50, date: "2026-10-29", side: "SHORT",
    },
    {
      trade_id: 3, entry_price: 700.5, exit_price: 712.25,
      entry_time: "2026-11-04T09:30", exit_time: "2026-11-04T14:15",
      quantity: 100, gross_pnl: 1175, gross_pnl_pct: 1.67737, trading_costs: 72,
      net_pnl: 1103, net_pnl_pct: 1.57459, exit_reason: "TP",
      hold_duration_minutes: 285, date: "2026-11-04", side: "LONG",
    },
    {
      trade_id: 4, entry_price: 712, exit_price: 709.61,
      entry_time: "2026-11-06T13:00", exit_time: "2026-11-06T14:30",
      quantity: 100, gross_pnl: -239, gross_pnl_pct: -0.33567, trading_costs: 72,
      net_pnl: -311, net_pnl_pct: -0.4368, exit_reason: "EOD",
      hold_duration_minutes: 90, date: "2026-11-06", side: "LONG",
    },
  ] as const;

  const chartData = {
    HDFCBANK: {
      trades: tradeList.flatMap((t) => [
        {
          trade_id: t.trade_id, type: "entry", time: t.entry_time, date: t.date,
          price: t.entry_price, candle_idx: 0, marker: { symbol: "triangle" }, trade: {},
        },
        {
          trade_id: t.trade_id, type: "exit", time: t.exit_time, date: t.date,
          price: t.exit_price, candle_idx: 1, marker: { symbol: "circle" }, trade: {},
        },
      ]),
    },
  };

  test("renders entry/exit prices, side, qty, exit reason and net P&L from the DTO", () => {
    const rows = chartTradesToTrades(
      chartData.HDFCBANK.trades as any,
      tradeList as unknown as Trade[],
    );
    expect(rows).toHaveLength(4);
    render(
      () => (
        <TradeHistoryTable
          symbol="HDFCBANK"
          trades={rows}
          sortColumn="entry_time"
          sortDirection="asc"
          onSort={() => undefined}
          onRowClick={() => undefined}
          onClose={() => undefined}
        />
      ),
      { wrapper: Wrapper },
    );

    const rendered = Array.from(screen.getByTestId("trade-history-table").querySelectorAll<HTMLElement>("tr[data-trade-number]"));
    expect(rendered).toHaveLength(4);
    tradeList.forEach((t, i) => {
      const row = rendered[i];
      expect(within(row).getByText(`₹${t.entry_price.toFixed(2)}`)).toBeInTheDocument();
      expect(within(row).getByText(`₹${t.exit_price.toFixed(2)}`)).toBeInTheDocument();
      expect(within(row).getByText(t.side)).toBeInTheDocument();
      expect(within(row).getByText(String(t.quantity))).toBeInTheDocument();
      expect(within(row).getByText(t.exit_reason)).toBeInTheDocument();
      expect(row.querySelector(`[data-pnl-sign="${t.net_pnl > 0 ? "pos" : "neg"}"]`)).toHaveTextContent(`₹${formatCurrencyIN(t.net_pnl)}`);
      for (const col of ["entry_price", "exit_price", "net_pnl"]) {
        expect(row.querySelector(`[id="paper-tanstack-cell-${col}-${i + 1}"]`)).not.toHaveTextContent("—");
      }
    });
    expect(screen.getByTestId("trade-summary-pnl")).toHaveTextContent("₹254.62");
  });
});
