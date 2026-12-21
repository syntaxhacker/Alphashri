// @vitest-environment happy-dom
import { createSignal, type JSX } from "solid-js";
import { describe, expect, test, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@solidjs/testing-library";
import { UIProvider } from "@/ui";
import * as palette from "@/ui/palette";
import type { Trade } from "../../types/backtest";
import { BacktestEdgePanel } from "./BacktestEdgePanel";
import "@testing-library/jest-dom/vitest";

afterEach(() => cleanup());

function makeTrade(over: Partial<Trade> = {}): Trade {
  return {
    entry_price: 100,
    exit_price: 102,
    entry_time: "2026-02-16T09:30:00+05:30",
    exit_time: "2026-02-16T10:00:00+05:30",
    quantity: 10,
    gross_pnl: 20,
    gross_pnl_pct: 1,
    trading_costs: 2,
    net_pnl: 18,
    net_pnl_pct: 1.8,
    exit_reason: "TP",
    hold_duration_minutes: 30,
    date: "2026-02-16",
    ...over,
  } as Trade;
}

const Wrapper = ({ children }: { children: JSX.Element }) => <UIProvider>{children}</UIProvider>;

describe("BacktestEdgePanel", () => {
  test("shows a prompt when there are no trades", () => {
    render(() => <BacktestEdgePanel symbol="NETWEB" trades={[]} />, { wrapper: Wrapper });
    expect(screen.queryByTestId("edge-panel")).toBeNull();
    expect(screen.getByTestId("edge-empty")).toBeInTheDocument();
    expect(screen.getByText(/Select a symbol with trades/)).toBeInTheDocument();
  });

  test("shows the filtered empty state when every trade is filtered out", () => {
    const trades = [makeTrade({ net_pnl: -20, exit_reason: "SL" })];
    render(
      () => <BacktestEdgePanel symbol="NETWEB" trades={trades} filters={{ side: "ALL", result: "WIN", reason: "ALL" }} />,
      { wrapper: Wrapper },
    );
    expect(screen.queryByTestId("edge-panel")).toBeNull();
    expect(screen.getByTestId("edge-filtered-empty")).toHaveTextContent("No trades match the current filters.");
  });

  test("renders the three dense sections with side folded into header chips", () => {
    const trades = [
      makeTrade({ entry_time: "2026-02-16T09:30:00+05:30", net_pnl: 30, exit_reason: "TP" }),
      makeTrade({
        entry_time: "2026-02-17T13:30:00+05:30",
        net_pnl: -20,
        exit_reason: "SL",
        hold_duration_minutes: 200,
        side: "SHORT",
      } as never),
    ];
    render(() => <BacktestEdgePanel symbol="NETWEB" trades={trades} />, { wrapper: Wrapper });

    const panel = screen.getByTestId("edge-panel");
    expect(panel).toBeInTheDocument();
    // The collapsible body owns vertical scrolling (and its scroll cue); the
    // edge content must not create a nested scroll region.
    expect(panel.className).not.toContain("overflow-auto");
    expect(screen.getByTestId("edge-section-time-of-day")).toBeInTheDocument();
    expect(screen.getByTestId("edge-section-weekday")).toBeInTheDocument();
    expect(screen.getByTestId("edge-section-hold")).toBeInTheDocument();
    // Side is a header chip pair; exit reason is the mix bar (no stats here).
    expect(screen.getByTestId("edge-side-chips")).toHaveTextContent("Long 1");
    expect(screen.getByTestId("edge-side-chips")).toHaveTextContent("Short 1");
    expect(screen.queryByTestId("edge-section-side")).not.toBeInTheDocument();
    expect(screen.queryByTestId("edge-section-exit-reason")).not.toBeInTheDocument();
    // No meta subline anywhere: PF/expectancy live in the row title.
    expect(screen.queryAllByTestId(/^edge-row-meta-/)).toHaveLength(0);
  });

  test("uses backend stats.edge hour buckets on the unfiltered payload", () => {
    const trades = [makeTrade({ entry_time: "2026-02-16T09:30:00+05:30", net_pnl: 30 })];
    const stats = {
      edge: {
        byHour: [
          { key: "10", label: "10–11", count: 5, wins: 4, losses: 1, net_pnl: 500, profit_factor: null, expectancy: 100 },
          { key: "14", label: "14–15", count: 3, wins: 0, losses: 3, net_pnl: -90, profit_factor: 0, expectancy: -30 },
        ],
      },
    };
    render(() => <BacktestEdgePanel symbol="NETWEB" trades={trades} stats={stats} />, { wrapper: Wrapper });
    // Scale and best/worst windows are printed once, in the section title.
    const title = screen.getByTestId("edge-section-time-of-day").querySelector("p")!;
    expect(title).toHaveTextContent("scale ±₹500");
    expect(title).toHaveAttribute("title", expect.stringContaining("Best 10–11"));
    expect(title).toHaveAttribute("title", expect.stringContaining("Worst 14–15"));
    // Backend PF/expectancy are preserved in the row title, not a second line.
    expect(screen.getByTestId("edge-row-10")).toHaveAttribute("title", expect.stringContaining("PF ∞"));
    expect(screen.getByTestId("edge-row-14")).toHaveAttribute("title", expect.stringContaining("PF 0.0"));
    expect(screen.queryByTestId("edge-row-meta-10")).not.toBeInTheDocument();
  });

  test("header chips + exit mix carry the pooled side and exit stats", () => {
    const trades = [makeTrade({ net_pnl: 30 })];
    const stats = {
      exits: { TP: 3, SL: 4, EOD: 20, TRAILING_STOP: 1 },
      edge: {
        by_side: [
          { key: "LONG", label: "Long", count: 12, wins: 7, losses: 5, net_pnl: 1234 },
          { key: "SHORT", label: "Short", count: 3, wins: 1, losses: 2, net_pnl: -456 },
        ],
      },
    };
    const pooledTrades = [
      { symbol: "NETWEB", net_pnl: 100 },
      { symbol: "NETWEB", net_pnl: 50 },
      { symbol: "SBILIFE", net_pnl: -100 },
    ] as never[];
    render(
      () => <BacktestEdgePanel symbol="NETWEB" trades={trades} stats={stats} pooledTrades={pooledTrades} />,
      { wrapper: Wrapper },
    );
    // Symbol contributor insights are kept as the header tooltip, no extra line.
    expect(screen.getByTestId("edge-header")).toHaveAttribute(
      "title",
      expect.stringContaining("Best by symbol: NETWEB"),
    );
    expect(screen.getByTestId("edge-header")).toHaveAttribute(
      "title",
      expect.stringContaining("Worst by symbol: SBILIFE"),
    );
    const chips = screen.getByTestId("edge-side-chips");
    expect(chips).toHaveTextContent("Long 12");
    expect(chips).toHaveTextContent("Short 3");
    expect(chips).toHaveAttribute("title", "Long +₹1234 (12 trades) · Short ₹-456 (3 trades)");
    expect(chips).toHaveAttribute("aria-label", expect.stringContaining("Long 12"));
    const mix = screen.getByTestId("edge-exits-mix");
    expect(mix).toHaveTextContent("TP 3 · SL 4 · EOD 20 · Trailing stop 1");
    expect(mix).toHaveAttribute(
      "title",
      "Exits: TP 3 · SL 4 · EOD 20 · Trailing stop 1",
    );
    const segments = [...screen.getByTestId("edge-exits-bar").children] as HTMLElement[];
    expect(segments).toHaveLength(4);
    // Exit-family inks must not reuse the P&L fill used by the mean bars.
    const pnlFill = [...screen.getByTestId("edge-row-09").querySelectorAll<HTMLElement>("div")].find(
      (d) => d.style.position === "absolute" && d.style.width.endsWith("%"),
    );
    expect(pnlFill?.style.backgroundColor).toBeTruthy();
    expect(segments[0].style.backgroundColor).not.toBe(pnlFill!.style.backgroundColor);
    expect(segments[1].style.backgroundColor).not.toBe(segments[0].style.backgroundColor);
  });

  test("D3: side chips spell the side and keep net ₹ in the tooltip", () => {
    const trades = [makeTrade({ net_pnl: 30 })];
    const stats = {
      edge: {
        by_side: [
          { key: "LONG", label: "Long", count: 20, wins: 11, losses: 9, net_pnl: -84 },
          { key: "SHORT", label: "Short", count: 3, wins: 1, losses: 2, net_pnl: -12 },
        ],
      },
    };
    render(() => <BacktestEdgePanel symbol="NETWEB" trades={trades} stats={stats} />, { wrapper: Wrapper });
    const chips = screen.getByTestId("edge-side-chips");
    // The chip text itself must be readable; "L 20" hid its meaning in a title.
    expect(chips).toHaveTextContent("Long 20");
    expect(chips).toHaveTextContent("Short 3");
    expect(chips).not.toHaveTextContent("L 20");
    // Net ₹ per side stays available in the chip tooltip.
    const longChip = chips.querySelector<HTMLElement>('[title^="Long:"]')!;
    expect(longChip).toHaveAttribute("title", "Long: 20 trades · ₹-84 net");
    expect(chips).toHaveAttribute("title", "Long ₹-84 (20 trades) · Short ₹-12 (3 trades)");
  });

  test("D10: bucket rows carry one compact column header", () => {
    render(() => <BacktestEdgePanel symbol="NETWEB" trades={[makeTrade()]} />, { wrapper: Wrapper });
    const header = screen.getByTestId("edge-columns-header");
    expect(header).toHaveTextContent("net · n · win");
    expect(header).toHaveAttribute("title", "Right columns: net ₹ · trades · win rate");
    // One header serves all three sections and sits above the first one.
    const panel = screen.getByTestId("edge-panel");
    const order = [
      ...panel.querySelectorAll('[data-testid="edge-columns-header"], [data-testid^="edge-section-"]'),
    ].map((el) => el.getAttribute("data-testid"));
    expect(order[0]).toBe("edge-columns-header");
    expect(order.filter((id) => id === "edge-columns-header")).toHaveLength(1);
    // The key is exactly as wide as the row's three numeric cells: 56+4+24+4+32.
    expect(header.querySelector("p")!.style.width).toBe("120px");
    // No bucket rows → no header to explain.
    cleanup();
    render(
      () => (
        <BacktestEdgePanel
          symbol="NETWEB"
          trades={[makeTrade({ entry_time: undefined, hold_duration_minutes: undefined } as never)]}
        />
      ),
      { wrapper: Wrapper },
    );
    expect(screen.queryByTestId("edge-columns-header")).not.toBeInTheDocument();
  });

  test("under filters the mix falls back to the filtered exit buckets", () => {
    const trades = [makeTrade({ net_pnl: 30, exit_reason: "TP" })];
    const stats = { exits: { TP: 3, SL: 4, EOD: 20 } };
    render(
      () =>
        <BacktestEdgePanel symbol="NETWEB" trades={trades} stats={stats} filters={{ side: "ALL", result: "WIN", reason: "ALL" }} />,
      { wrapper: Wrapper },
    );
    const mix = screen.getByTestId("edge-exits-mix");
    expect(mix).toHaveTextContent("TP 1");
    expect(mix).toHaveAttribute("title", expect.stringContaining("Exits (filtered)"));
  });

  test("labels the exits source from explicit provenance when the caller knows it", () => {
    const trades = [makeTrade({ net_pnl: 30 })];
    const stats = { trades: 9, exits: { TP: 3 }, edge: { by_side: [{ key: "LONG", label: "Long", count: 9, wins: 5, losses: 4, net_pnl: 10 }] } };
    render(
      () => <BacktestEdgePanel symbol="NETWEB" trades={trades} stats={stats} statsScope="run" />,
      { wrapper: Wrapper },
    );
    expect(screen.getByTestId("edge-exits-mix")).toHaveAttribute("title", expect.stringContaining("Exits (run): TP 3"));
    expect(screen.getByTestId("edge-scope-pooled")).toHaveTextContent("Pooled run stats");
    cleanup();
    render(
      () => <BacktestEdgePanel symbol="NETWEB" trades={trades} stats={stats} statsScope="symbol" />,
      { wrapper: Wrapper },
    );
    expect(screen.getByTestId("edge-exits-mix")).toHaveAttribute("title", expect.stringContaining("Exits (symbol): TP 3"));
    expect(screen.queryByTestId("edge-scope-pooled")).not.toBeInTheDocument();
  });

  test("header omits the pooled tooltip and mix when stats are absent", () => {
    render(() => <BacktestEdgePanel symbol="NETWEB" trades={[makeTrade()]} />, { wrapper: Wrapper });
    expect(screen.getByTestId("edge-header")).not.toHaveAttribute("title");
    // Side chips still come from the client fallback.
    expect(screen.getByTestId("edge-side-chips")).toBeInTheDocument();
    expect(screen.queryByTestId("edge-exits-mix")).not.toBeInTheDocument();
  });

  test("falls back to filtered bucketBy when a filter is active (backend buckets ignored)", () => {
    const trades = [
      makeTrade({ entry_time: "2026-02-16T09:30:00+05:30", net_pnl: 30 }),
      makeTrade({ entry_time: "2026-02-16T13:30:00+05:30", net_pnl: -20 }),
    ];
    const stats = {
      edge: { byHour: [{ key: "10", label: "10–11", count: 5, wins: 4, losses: 1, net_pnl: 500 }] },
    };
    render(
      () => <BacktestEdgePanel symbol="NETWEB" trades={trades} stats={stats} filters={{ side: "ALL", result: "WIN", reason: "ALL" }} />,
      { wrapper: Wrapper },
    );
    // WIN filter leaves only the 09:30 trade; backend 10–11 bucket must not appear.
    expect(screen.getByTestId("edge-row-09")).toBeInTheDocument();
    expect(screen.queryByTestId("edge-row-10")).not.toBeInTheDocument();
  });

  test("shows best and worst time-of-day windows in the section title", () => {
    const trades = [
      makeTrade({ entry_time: "2026-02-16T09:30:00+05:30", net_pnl: 30 }),
      makeTrade({ entry_time: "2026-02-16T13:30:00+05:30", net_pnl: -20 }),
    ];
    render(() => <BacktestEdgePanel symbol="NETWEB" trades={trades} />, { wrapper: Wrapper });
    expect(screen.getByTestId("edge-insight-best")).toHaveTextContent("09–10");
    expect(screen.getByTestId("edge-insight-worst")).toHaveTextContent("13–14");
    // Both stay on the 12px section title line, not a stacked header line.
    const title = screen.getByTestId("edge-section-time-of-day").querySelector("p")!;
    expect(title).toContainElement(screen.getByTestId("edge-insight-best"));
    expect(title).toContainElement(screen.getByTestId("edge-insight-worst"));
  });

  test("orders the three sections time of day → weekday → hold", () => {
    const trades = [
      makeTrade({ entry_time: "2026-02-16T09:30:00+05:30", net_pnl: 30, exit_reason: "TP" }),
      makeTrade({ entry_time: "2026-02-17T13:30:00+05:30", net_pnl: -20, exit_reason: "SL", hold_duration_minutes: 200 }),
    ];
    render(() => <BacktestEdgePanel symbol="NETWEB" trades={trades} />, { wrapper: Wrapper });
    const panel = screen.getByTestId("edge-panel");
    const order = [...panel.querySelectorAll('[data-testid^="edge-section-"]')].map((el) =>
      el.getAttribute("data-testid"),
    );
    expect(order).toEqual([
      "edge-section-time-of-day",
      "edge-section-weekday",
      "edge-section-hold",
    ]);
    // No descendant may introduce its own scrollport: the CollapsiblePanel body
    // is the only scroller, so its scroll cue always matches real overflow.
    const nested = [...panel.querySelectorAll<HTMLElement>("*")].filter((el) => {
      const cls = el.getAttribute("class") ?? "";
      return /overflow-(auto|scroll)/.test(cls) || /(auto|scroll)/.test(el.style.overflowY) || /(auto|scroll)/.test(el.style.overflowX);
    });
    expect(nested).toEqual([]);
  });

  test("bucket row geometry: 16px row, 8px bar and fixed truncating cells", () => {
    render(() => <BacktestEdgePanel symbol="NETWEB" trades={[makeTrade()]} />, { wrapper: Wrapper });
    const row = screen.getByTestId("edge-row-09");
    expect(row.style.height).toBe("16px");
    const cells = [...row.querySelectorAll<HTMLElement>("p")];
    expect(cells).toHaveLength(4);
    // label 56 · ₹ 56 · n 24 · WR 32 (bar takes the remaining width).
    expect(cells.map((cell) => cell.style.width)).toEqual(["56px", "56px", "24px", "32px"]);
    for (const cell of cells) {
      expect(cell.style.overflow).toBe("hidden");
      expect(cell.style.textOverflow).toBe("ellipsis");
      expect(cell.style.whiteSpace).toBe("nowrap");
      expect(cell.style.minWidth).toMatch(/^0(px)?$/);
    }
    const bar = row.querySelector<HTMLElement>("div.relative");
    expect(bar).not.toBeNull();
    expect(bar!.style.height).toBe("8px");
    expect(bar!.style.minWidth).toMatch(/^0(px)?$/);
  });

  test("bar track and zero axis keep a neutral >= 3:1 boundary", () => {
    render(() => <BacktestEdgePanel symbol="NETWEB" trades={[makeTrade()]} />, { wrapper: Wrapper });
    const track = screen.getByTestId("edge-row-09").querySelector<HTMLElement>("div.relative")!;
    // The track tint (SURFACE_ALT on SURFACE) is 1.16:1; the inset ring is the cue.
    expect(track.style.boxShadow).toContain("inset");
    const axis = track.children[0] as HTMLElement;
    // BROWN (1.28:1) read as "no data"; the axis is the neutral control edge.
    expect(axis.style.backgroundColor).toBe(palette.BORDER_CONTROL);
  });

  test("exit mix track shares the >= 3:1 boundary", () => {
    const trades = [makeTrade({ net_pnl: 30 })];
    const stats = { exits: { TP: 3, SL: 4 } };
    render(() => <BacktestEdgePanel symbol="NETWEB" trades={trades} stats={stats} />, { wrapper: Wrapper });
    expect(screen.getByTestId("edge-exits-bar").style.boxShadow).toContain("inset");
  });

  test("caps each section at four rows and expands the rest", () => {
    const stats = {
      edge: {
        byHour: [0, 1, 2, 3, 4].map((h) => ({
          key: String(h).padStart(2, "0"),
          label: `${String(h).padStart(2, "0")}–${String(h + 1).padStart(2, "0")}`,
          count: 1,
          wins: 1,
          losses: 0,
          net_pnl: 10,
        })),
      },
    };
    render(() => <BacktestEdgePanel symbol="NETWEB" trades={[makeTrade()]} stats={stats} />, { wrapper: Wrapper });
    const section = screen.getByTestId("edge-section-time-of-day");
    expect(section.querySelectorAll('[data-testid^="edge-row-"]')).toHaveLength(4);
    const more = screen.getByTestId("edge-section-more-time-of-day");
    expect(more).toHaveTextContent("1 more");
    // A+ regrade: the disclosure keeps a >=24px hit target while its text stays 12px.
    expect(parseInt(more.style.height, 10)).toBeGreaterThanOrEqual(24);
    fireEvent.click(more);
    expect(section.querySelectorAll('[data-testid^="edge-row-"]')).toHaveLength(5);
    expect(more).toHaveTextContent("less");
  });

  test("header is one 16px line with an ellipsized symbol", () => {
    const trades = [makeTrade({ entry_time: "2026-02-16T09:30:00+05:30", net_pnl: 30 })];
    render(() => <BacktestEdgePanel symbol="NETWEB-LONG-SYMBOL-NAME" trades={trades} />, { wrapper: Wrapper });
    const header = screen.getByTestId("edge-header");
    expect(header.style.height).toBe("16px");
    const line = header.querySelector("p")!;
    expect(line).toHaveTextContent("NETWEB-LONG-SYMBOL-NAME");
    expect(line.style.overflow).toBe("hidden");
    expect(line.style.textOverflow).toBe("ellipsis");
    expect(line.style.whiteSpace).toBe("nowrap");
    // The old stacked pooled-side line is gone (side lives in the header chips).
    expect(screen.queryByTestId("edge-pooled-side-line")).not.toBeInTheDocument();
  });

  test("a zero-P&L bucket is neutral: no plus sign, no positive colour", () => {
    const trades = [makeTrade({ net_pnl: 0 })];
    render(() => <BacktestEdgePanel symbol="NETWEB" trades={trades} />, { wrapper: Wrapper });
    const row = screen.getByTestId("edge-row-09");
    expect(row).not.toHaveTextContent("+₹0");
    const amount = row.querySelectorAll<HTMLElement>("p")[1];
    expect(amount.textContent).toBe("₹0");
    // Neutral tone is the muted class, not the positive literal colour.
    expect(amount.style.color).toBe("");
    expect(amount.className).toContain("text-fin-text-muted");
  });

  test("header net follows canonical stats net when the stats cover the trade set", () => {
    const trades = [makeTrade({ net_pnl: 18 })];
    render(
      () => <BacktestEdgePanel symbol="NETWEB" trades={trades} stats={{ trades: 1, net_pnl: 20, include_costs: false }} />,
      { wrapper: Wrapper },
    );
    const header = screen.getByText(/NETWEB · 1 trades/).closest("p");
    // Bucket rows are gross when costs are off; the header says so and matches.
    expect(header).toHaveTextContent("gross +₹20");
    cleanup();
    render(
      () => <BacktestEdgePanel symbol="NETWEB" trades={trades} stats={{ trades: 1, net_pnl: 20, include_costs: true }} />,
      { wrapper: Wrapper },
    );
    expect(screen.getByText(/NETWEB · 1 trades/).closest("p")).toHaveTextContent("net +₹20");
  });

  test("header keeps the stored net when the stats describe another trade set", () => {
    const trades = [makeTrade({ net_pnl: 18 })];
    render(
      () => <BacktestEdgePanel symbol="NETWEB" trades={trades} stats={{ trades: 5, net_pnl: 100 }} />,
      { wrapper: Wrapper },
    );
    expect(screen.getByText(/NETWEB · 1 trades/).closest("p")).toHaveTextContent("net +₹18");
  });

  test("header net skips a trade with no finite net instead of showing ₹NaN", () => {
    const trades = [
      makeTrade({ net_pnl: null as never }),
      makeTrade({ net_pnl: undefined as never }),
      makeTrade({ net_pnl: 18 }),
    ];
    render(() => <BacktestEdgePanel symbol="NETWEB" trades={trades} />, { wrapper: Wrapper });
    const header = screen.getByText(/NETWEB · 3 trades/).closest("p");
    expect(header).toHaveTextContent("net +₹18");
    expect(header).not.toHaveTextContent("NaN");
  });

  test("header ignores the stats net while filters are active", () => {
    const trades = [makeTrade({ net_pnl: 30 }), makeTrade({ net_pnl: -20 })];
    render(
      () => (
        <BacktestEdgePanel
          symbol="NETWEB"
          trades={trades}
          stats={{ trades: 1, net_pnl: 999 }}
          filters={{ side: "ALL", result: "WIN", reason: "ALL" }}
        />
      ),
      { wrapper: Wrapper },
    );
    expect(screen.getByText(/NETWEB · 1 trades/).closest("p")).toHaveTextContent("net +₹30");
    expect(screen.getByText(/NETWEB · 1 trades/).closest("p")).not.toHaveTextContent("₹999");
  });

  test("scope notice comes from the stats trade count, never a bucket sum", () => {
    const trades = [makeTrade({ entry_time: "2026-02-16T09:30:00+05:30" })];
    // Dimension buckets can drop trades (e.g. undated entries) or describe a pool;
    // summing them is not provenance.
    const buckets = { byHour: [{ key: "09", label: "09–10", count: 8, wins: 6, losses: 2, net_pnl: 500 }] };
    render(() => <BacktestEdgePanel symbol="NETWEB" trades={trades} stats={{ edge: buckets }} />, { wrapper: Wrapper });
    expect(screen.queryByTestId("edge-scope-pooled")).not.toBeInTheDocument();
    cleanup();
    render(
      () => <BacktestEdgePanel symbol="NETWEB" trades={trades} stats={{ trades: 8, edge: buckets }} />,
      { wrapper: Wrapper },
    );
    expect(screen.getByTestId("edge-scope-pooled")).toHaveTextContent("Stats cover 8 trades");
  });

  test("an unrelated parent notify does not re-run the bucket computations", () => {
    // Count net_pnl reads: every bucket pass (plus header WR and total) reads
    // it once per trade, so a re-run is observable without module mocking.
    let netReads = 0;
    const counted = (over: Partial<Trade> = {}): Trade => {
      const base = makeTrade(over);
      return Object.defineProperty({ ...base }, "net_pnl", {
        enumerable: true,
        get() {
          netReads += 1;
          return base.net_pnl;
        },
      }) as Trade;
    };
    const [source, setSource] = createSignal<Trade[]>([
      counted({ net_pnl: 30 }),
      counted({ net_pnl: -20 }),
    ]);
    const [tick, setTick] = createSignal(0);
    let sliceRuns = 0;
    const currentTrades = () => {
      sliceRuns += 1;
      return tick() >= 0 ? source().slice() : source();
    };
    render(() => <BacktestEdgePanel symbol="NETWEB" trades={currentTrades()} />, { wrapper: Wrapper });
    const afterMount = netReads;
    const slicesAfterMount = sliceRuns;
    expect(afterMount).toBeGreaterThan(0);
    // The unrelated notify re-creates the slice (fresh array identity)...
    setTick(1);
    expect(sliceRuns).toBeGreaterThan(slicesAfterMount);
    // ...but no bucket pass re-runs.
    expect(netReads).toBe(afterMount);
    // A real content change still flows through.
    setSource([counted({ net_pnl: 99 })]);
    expect(netReads).toBeGreaterThan(afterMount);
  });

  test("win rate is a dash when unknowable and prefers backend win_rate_pct", () => {
    const trades = [makeTrade()];
    const stats = {
      edge: {
        byHour: [
          { key: "09", label: "09–10", net_pnl: 10 },
          { key: "10", label: "10–11", count: 5, wins: 1, losses: 4, net_pnl: 10, win_rate_pct: 40 },
        ],
      },
    };
    render(() => <BacktestEdgePanel symbol="NETWEB" trades={trades} stats={stats} />, { wrapper: Wrapper });
    expect(screen.getByTestId("edge-row-09")).toHaveAttribute("title", expect.stringContaining("WR —"));
    expect(screen.getByTestId("edge-row-10")).toHaveAttribute("title", expect.stringContaining("WR 40%"));
  });

  test("the Edge stage is a focusable region with at least one tab stop", () => {
    render(() => <BacktestEdgePanel symbol="NETWEB" trades={[makeTrade()]} />, { wrapper: Wrapper });
    const panel = screen.getByTestId("edge-panel");
    expect(panel).toHaveAttribute("role", "region");
    expect(panel).toHaveAttribute("aria-label", "Edge profile");
    expect(panel.tabIndex).toBe(0);
    expect(panel.className).toContain("focus-visible:outline-2");
    // Rows expose their full stats (PF/expectancy/exact net) to keyboard and AT,
    // not only as a native title on a non-focusable div.
    const rows = [...panel.querySelectorAll<HTMLElement>('[data-testid^="edge-row-"]')];
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row.tabIndex).toBe(0);
      expect(row.getAttribute("aria-label")).toBeTruthy();
    }
    expect(panel.querySelectorAll('[tabindex="0"]').length).toBeGreaterThan(0);
  });
});
