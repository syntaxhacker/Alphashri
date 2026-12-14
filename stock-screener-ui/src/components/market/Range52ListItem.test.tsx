// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, screen } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { render } from "solid-js/web";
import { POSITIVE, VIZ_BG, VIZ_TEXT } from "@/ui/palette";
import { compositeOver, contrastRatio, parseColor } from "@/utils/contrast";
import { logoUrl, symbolLogoUrl } from "@/config/logos";
import { Range52ListItem } from "./Range52ListItem";
import { range52RowDisplay, type Range52Row } from "./range52Metrics";

function makeRow(overrides: Partial<Range52Row> = {}): Range52Row {
  return {
    symbol: "TEST",
    name: "Test Corp",
    sector: "Technology",
    exchange: "NSE",
    close: 100,
    change: 1,
    relativeVolume: 1,
    marketCapCr: 1000,
    capTier: "mid",
    rsi: 50,
    adx: 20,
    sma20: null,
    sma50: null,
    sma200: null,
    perfW: null,
    perf1m: null,
    high52w: 120,
    low52w: 80,
    pos52w: 50,
    peRatio: null,
    pbRatio: null,
    dividendYield: null,
    roe: null,
    psRatio: null,
    fcfYield: null,
    revenue: null,
    netIncome: null,
    debtToEquity: null,
    currentRatio: null,
    grossMargin: null,
    operatingMargin: null,
    revYoy: null,
    epsYoy: null,
    volume: 1000,
    avgVolume: 1000,
    gap: null,
    atr: null,
    high: null,
    low: null,
    valueTraded: null,
    // Shipped distances stay null so geometry-driven fixtures recompute
    // from close/high/low (shipped-first would override those overrides).
    to52wHighPct: null,
    from52wLowPct: null,
    rangeVsAtr: null,
    fno: false,
    etf: false,
    currency: "INR",
    logoid: null,
    highDaysAgo: null,
    lowDaysAgo: null,
    highTouches: null,
    lowTouches: null,
    highLastTouch: null,
    lowLastTouch: null,
    ...overrides,
  };
}

beforeEach(() => {
  document.body.innerHTML = "";
});

afterEach(cleanup);

function renderItem(row: Range52Row, side: "high" | "low" = "high", asOf: string | null = "2026-12-05", showBothTouches = false) {
  const container = document.createElement("div");
  container.style.width = "100%";
  container.style.minWidth = "320px";
  document.body.appendChild(container);
  render(() => <Range52ListItem row={row} display={range52RowDisplay(row, side, asOf)} rowKey="0-TEST" side={side} extent={5} showBothTouches={showBothTouches} />, container);
  return container;
}

describe("Range52ListItem plain-language row", () => {
  test("one recency statement from the selected side's touch date; tooltip keeps full technical detail", () => {
    const row = makeRow({
      highDaysAgo: 5,
      highLastTouch: "2026-11-25",
      highTouches: 3,
      lowDaysAgo: 171,
      lowLastTouch: "2026-03-23",
      lowTouches: 1,
    });
    renderItem(row, "high");

    expect(screen.getByTestId("range52-recency-TEST")).toHaveTextContent("High last touched 25 Nov");
    const button = screen.getByTestId("range52-row-TEST");
    expect(button.getAttribute("title")).toContain("H 5 days · 2026-11-25 · 3 touches");
    expect(button.getAttribute("title")).toContain("L 171 days · 2026-03-23 · 1 touches");
    expect(button.getAttribute("title")).toContain("16.7% below high");
  });

  test("low side states the low touch date", () => {
    const row = makeRow({
      highDaysAgo: 20,
      highLastTouch: "2026-10-15",
      lowDaysAgo: 12,
      lowLastTouch: "2026-11-18",
    });
    renderItem(row, "low");
    expect(screen.getByTestId("range52-recency-TEST")).toHaveTextContent("Low last touched 18 Nov");
    expect(screen.getByTestId("range52-distance-TEST")).toHaveTextContent("25.0% above low");
  });

  test("DRREDDY regression: days_ago=0 beside a Jun exact touch never reads as touched today", () => {
    const row = makeRow({
      symbol: "DRREDDY",
      close: 1392,
      high52w: 1414.9,
      low52w: 1101,
      highDaysAgo: 0,
      highLastTouch: "2026-06-29",
      lowDaysAgo: 92,
      lowLastTouch: "2026-07-23",
    });
    renderItem(row, "high");
    const recency = screen.getByTestId("range52-recency-DRREDDY");
    expect(recency).toHaveTextContent("High last touched 29 Jun");
    expect(recency.textContent).not.toContain("at close");
    expect(recency.textContent).not.toContain("0 days");
    expect(screen.getByTestId("range52-distance-DRREDDY")).toHaveTextContent("1.6% below high");
  });

  test("touch date equal to as-of reads 'last touched' (the close can be away from the level)", () => {
    const row = makeRow({ highDaysAgo: 0, highLastTouch: "2026-12-05" });
    renderItem(row, "high", "2026-12-05");
    const recency = screen.getByTestId("range52-recency-TEST");
    expect(recency).toHaveTextContent("High last touched · 5 Dec");
    expect(recency.textContent).not.toContain("at close");
  });

  test("both-ends segment shows BOTH touch dates per row so >10d on both sides decodes", () => {
    const row = makeRow({
      highDaysAgo: 20,
      highLastTouch: "2026-10-15",
      lowDaysAgo: 12,
      lowLastTouch: "2026-11-18",
    });
    renderItem(row, "low", "2026-12-02", true);
    const recency = screen.getByTestId("range52-recency-TEST");
    expect(recency).toHaveTextContent("H 15 Oct · L 18 Nov");
    expect(recency.getAttribute("title")).toBe("H 15 Oct · L 18 Nov");
    // Outside the both-ends segment the selected side alone is stated.
    cleanup();
    renderItem(makeRow({ symbol: "TEST2", highLastTouch: "2026-10-15", lowLastTouch: "2026-11-18" }), "low");
    expect(screen.getByTestId("range52-recency-TEST2")).toHaveTextContent("Low last touched 18 Nov");
  });

  test("missing dates fall back to 'No dated … touch' per side", () => {
    renderItem(makeRow({ highDaysAgo: null, lowDaysAgo: null }), "high");
    expect(screen.getByTestId("range52-recency-TEST")).toHaveTextContent("No dated high touch");
    cleanup();
    renderItem(makeRow({ symbol: "TEST2", highDaysAgo: null, lowDaysAgo: null }), "low");
    expect(screen.getByTestId("range52-recency-TEST2")).toHaveTextContent("No dated low touch");
  });

  test("duplicate recency columns are gone (chip, bare days, high-set, touch line)", () => {
    renderItem(makeRow({ highDaysAgo: 5, highLastTouch: "2026-11-25" }), "high");
    expect(screen.queryByTestId("range52-latest-TEST")).not.toBeInTheDocument();
    expect(screen.queryByTestId("range52-touched-TEST")).not.toBeInTheDocument();
    expect(screen.queryByTestId("range52-high-set-TEST")).not.toBeInTheDocument();
    expect(screen.queryByTestId("range52-touch-TEST")).not.toBeInTheDocument();
  });

  test("symbol appears once in the row text; avatar is aria-hidden pictorial identity", () => {
    renderItem(makeRow({ symbol: "TECHM", name: "Tech Mahindra Limited" }), "high");
    const button = screen.getByTestId("range52-row-TECHM");
    const occurrences = button.textContent?.split("TECHM").length ?? 0;
    expect(occurrences - 1).toBe(1);
    expect(button.querySelector('[aria-hidden="true"] [data-testid="symbol-avatar"]')).not.toBeNull();
    // Company name stays in the tooltip/title only — a visible name can itself repeat the raw symbol.
    expect(button.getAttribute("title")).toContain("Tech Mahindra Limited");
    expect(screen.queryByTestId("range52-name-TECHM")).not.toBeInTheDocument();
  });

  test("logo renders from the stored logoid when the row carries one", () => {
    const container = renderItem(makeRow({ symbol: "RELIANCE", logoid: "reliance-industries" }), "high");
    const avatar = container.querySelector('[data-testid="symbol-avatar"]');
    const img = avatar?.querySelector("img");
    expect(avatar).not.toBeNull();
    expect(img?.getAttribute("src")).toBe(logoUrl("reliance-industries"));
    expect(img?.getAttribute("width")).toBe("18");
    expect(img?.getAttribute("height")).toBe("18");
  });

  test("logo falls back to the symbol endpoint (prefix stripped) when no logoid is stored", () => {
    const container = renderItem(makeRow({ symbol: "NSE:INFY", logoid: null }), "high");
    const img = container.querySelector('[data-testid="symbol-avatar"] img');
    expect(img?.getAttribute("src")).toBe(symbolLogoUrl("INFY"));
  });

  test("distance is in words, side-aware and signed", () => {
    renderItem(makeRow({ close: 124, high52w: 120 }), "high");
    expect(screen.getByTestId("range52-distance-TEST")).toHaveTextContent("3.3% above high");
    cleanup();
    renderItem(makeRow({ symbol: "TEST2", close: 100, high52w: 120 }), "high");
    expect(screen.getByTestId("range52-distance-TEST2")).toHaveTextContent("16.7% below high");
  });

  test("verifier: distance/recency are fixed columns matching the header; symbol fits 10 chars; narrow track is a full-width single line", () => {
    renderItem(makeRow({ symbol: "AUROPHARMA" }), "high");
    const distance = screen.getByTestId("range52-distance-AUROPHARMA");
    expect(distance.className).toContain("w-28");
    expect(distance.className).toContain("sm:w-36");
    const recency = screen.getByTestId("range52-recency-AUROPHARMA");
    expect(recency.className).toContain("sm:w-44");
    expect(recency.getAttribute("title")).toBe(recency.textContent);
    // 10-char symbols need the full cell; w-16/w-20 ellipsis-clipped them (84px of glyphs in 64/80px).
    expect(screen.getByText("AUROPHARMA").className).toContain("w-24");
    const track = screen.getByTestId("range52-track-AUROPHARMA");
    // Narrow: the track leaves the symbol line and spans the row on its own
    // line at the desktop height — a ~50px square with stacked L/H chips
    // made the fill proportion unreadable at 390px. The L/H prices flank
    // the track on that line (outside labels) instead of sitting in the fill.
    expect(track.className).not.toContain("basis-full");
    expect(track.className).toContain("order-5");
    expect(track.className).toContain("h-4");
    expect(track.className).not.toContain("h-13");
    expect(track.className).toContain("sm:h-4");
    expect(track.className).toContain("sm:flex-1");
    // Intrinsic-size fallback tracks the stacked narrow row (3 lines).
    expect(screen.getByTestId("range52-row-AUROPHARMA").className).toContain(
      "[contain-intrinsic-size:auto_66px]",
    );
    // No in-bar L/H labels at any width: they flank the track outside it.
    expect(track.querySelector('[data-testid="range52-low-AUROPHARMA"]')).toBeNull();
    expect(track.querySelector('[data-testid="range52-high-AUROPHARMA"]')).toBeNull();
    expect(screen.getByTestId("range52-low-outside-AUROPHARMA")).toBeInTheDocument();
    expect(screen.getByTestId("range52-high-outside-AUROPHARMA")).toBeInTheDocument();
  });

  test("n/a range keeps distance n/a and the n/a track fallback", () => {
    renderItem(makeRow({ close: null, high52w: null, low52w: null }), "high");
    expect(screen.getByTestId("range52-distance-TEST")).toHaveTextContent("n/a");
    expect(screen.getByTestId("range52-na-TEST")).toBeInTheDocument();
    expect(screen.getByTestId("range52-recency-TEST")).toHaveTextContent("No dated high touch");
  });

  test("the row's accessible name carries symbol, distance and recency, and it nests no interactive", () => {
    renderItem(makeRow({ highDaysAgo: 5, highLastTouch: "2026-11-25" }), "high");
    const button = screen.getByTestId("range52-row-TEST");

    expect(button).toHaveAccessibleName(/TEST/);
    expect(button).toHaveAccessibleName(/16\.7% below high/);
    expect(button).toHaveAccessibleName(/High last touched 25 Nov/);
    // Native button: one tab stop, no role override, no nested interactive.
    expect(button).not.toHaveAttribute("role");
    expect(button).not.toHaveAttribute("tabindex");
    expect(button.querySelector("button, a, input, select, textarea, [role='button']")).toBeNull();
  });

  test("distance words carry the direction, so their colour never encodes the day change", () => {
    renderItem(makeRow({ symbol: "UPDAY", change: 4.2 }), "high");
    const up = screen.getByTestId("range52-distance-UPDAY");
    expect(up).toHaveTextContent("16.7% below high");
    expect(parseColor(up.style.color)).toEqual(parseColor(VIZ_TEXT));
    cleanup();

    renderItem(makeRow({ symbol: "DOWNDAY", change: -4.2 }), "high");
    const down = screen.getByTestId("range52-distance-DOWNDAY");
    expect(down).toHaveTextContent("16.7% below high");
    expect(parseColor(down.style.color)).toEqual(parseColor(VIZ_TEXT));
  });

  test("L/H labels sit outside the track at every width (narrow and wide), flanking it instead of fusing with the fill and marker", () => {
    renderItem(makeRow({ close: 100, high52w: 153985, low52w: 28610 }), "high");
    const track = screen.getByTestId("range52-track-TEST");
    // The outside labels flank the track on its line at all widths, so no
    // fill or marker line ever sits behind their glyphs (390px and 1600px).
    expect(track.className).not.toContain("basis-full");
    expect(track.className).toContain("flex-1");
    const lowOutside = screen.getByTestId("range52-low-outside-TEST");
    const highOutside = screen.getByTestId("range52-high-outside-TEST");
    expect(lowOutside).toHaveTextContent("L₹28,610");
    expect(highOutside).toHaveTextContent("H₹1,53,985");
    for (const label of [lowOutside, highOutside]) {
      expect(label.className).not.toContain("sm:hidden");
      expect(label.className).toContain("sm:order-none");
      expect(label.className).toContain("whitespace-nowrap");
      expect(label.className).toContain("flex-shrink-0");
      expect(track.contains(label)).toBe(false);
    }
    // DOM order flanks the track: low label, then track, then high label.
    expect(
      lowOutside.compareDocumentPosition(track) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    expect(
      track.compareDocumentPosition(highOutside) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    // No in-bar labels remain at any width.
    expect(screen.queryByTestId("range52-low-TEST")).not.toBeInTheDocument();
    expect(screen.queryByTestId("range52-high-TEST")).not.toBeInTheDocument();
  });

  test("outside track price labels cannot wrap or shrink into the track, and the marker stays decorative", () => {
    renderItem(makeRow({ close: 100, high52w: 153985, low52w: 28610 }), "high");
    for (const testId of ["range52-low-outside-TEST", "range52-high-outside-TEST"]) {
      const label = screen.getByTestId(testId);
      expect(label.className).toContain("whitespace-nowrap");
      expect(label.className).toContain("flex-shrink-0");
      expect(label.className).toContain("font-mono");
    }
    const dot = screen.getByTestId("range52-dot-TEST");
    expect(dot.getAttribute("aria-hidden")).toBe("true");
  });

  test("gap chip shows the compact gap to the high with the full level in its title", () => {
    // 119.04 vs 120 = 0.8% below the high.
    renderItem(makeRow({ close: 119.04, high52w: 120 }), "high");
    const chip = screen.getByTestId("range52-gap-TEST");
    expect(chip).toHaveTextContent("0.8% to high");
    expect(chip.getAttribute("title")).toBe("0.8% below 52-week high of ₹120");
    expect(chip.className).toContain("tabular-nums");
    // The plain distance column still carries the direction words.
    expect(screen.getByTestId("range52-distance-TEST")).toHaveTextContent("0.8% below high");
  });

  test("gap chip on the low side reads above the low", () => {
    renderItem(makeRow(), "low");
    const chip = screen.getByTestId("range52-gap-TEST");
    expect(chip).toHaveTextContent("25.0% above low");
    expect(chip.getAttribute("title")).toBe("25.0% above 52-week low of ₹80");
  });

  test("no gap chip when the distance is n/a", () => {
    renderItem(makeRow({ close: null, high52w: null, low52w: null }), "high");
    expect(screen.queryByTestId("range52-gap-TEST")).not.toBeInTheDocument();
  });

  test("new-high badge renders for a touch on the snapshot (as-of) date, even when the close fell away", () => {
    renderItem(makeRow({ close: 100, highLastTouch: "2026-12-05" }), "high", "2026-12-05");
    const badge = screen.getByTestId("range52-new-high-TEST");
    expect(badge).toHaveTextContent("New high today");
    expect(badge.getAttribute("title")).toContain("5 Dec");
    expect(badge.getAttribute("title")).toContain("snapshot date");
    // sr text names the date; the visible label stays compact.
    expect(badge.querySelector(".sr-only")?.textContent).toContain("5 Dec");
    // POSITIVE ink on its 12% tint over the row background clears AA text.
    expect(contrastRatio(POSITIVE, compositeOver(POSITIVE, VIZ_BG, 0.12))).toBeGreaterThanOrEqual(4.5);
  });

  test("new-high badge also renders at a 0.0% gap with an old touch", () => {
    renderItem(makeRow({ close: 120, high52w: 120, highLastTouch: "2026-01-01" }), "high", "2026-12-05");
    expect(screen.getByTestId("range52-new-high-TEST")).toHaveTextContent("New high today");
    expect(screen.getByTestId("range52-new-high-TEST").getAttribute("title")).toContain("0.0% gap");
  });

  test("no new-high badge for a yesterday touch, and none on the low side", () => {
    renderItem(makeRow({ close: 100, highLastTouch: "2026-12-04" }), "high", "2026-12-05");
    expect(screen.queryByTestId("range52-new-high-TEST")).not.toBeInTheDocument();
    cleanup();
    renderItem(makeRow({ symbol: "TEST2", lowLastTouch: "2026-12-05", highLastTouch: "2026-12-05" }), "low", "2026-12-05");
    expect(screen.queryByTestId("range52-new-high-TEST2")).not.toBeInTheDocument();
  });

  test("DRREDDY regression: days_ago=0 beside a Jun exact touch gets no badge", () => {
    renderItem(
      makeRow({ symbol: "DRREDDY", close: 1392, high52w: 1414.9, low52w: 1101, highDaysAgo: 0, highLastTouch: "2026-06-29" }),
      "high",
      "2026-12-05",
    );
    expect(screen.queryByTestId("range52-new-high-DRREDDY")).not.toBeInTheDocument();
  });

  test("the row keeps the shared focus-visible outline, which clears the 3:1 graphic floor", () => {
    renderItem(makeRow());
    const button = screen.getByTestId("range52-row-TEST");

    expect(button.className).not.toContain("focus-visible:outline-none");
    expect(contrastRatio(VIZ_TEXT, VIZ_BG)).toBeGreaterThanOrEqual(3);
  });
});
