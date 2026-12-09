// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";

vi.mock("@/ui", async () => {
  const { mockSolidUi } = await import("@/test-utils/solidUiMock");
  const { typeSize } = await import("@/ui/typography");
  const ui = mockSolidUi();
  // The shared stub drops `c`; map tones to the same classes the real Text
  // renders so the card's tone contract is observable in this suite.
  const TONE_CLASS: Record<string, string> = {
    success: "text-fin-positive",
    error: "text-fin-negative",
    dimmed: "text-fin-text-muted",
  };
  const Text = (props: Record<string, unknown>) => {
    const tone = TONE_CLASS[String(props.c ?? "")];
    const cls = [props.class, props.className, tone].filter(Boolean).join(" ");
    return ui.Text({ ...props, className: cls } as never);
  };
  return { ...ui, typeSize, Text };
});
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, render, screen, fireEvent, within } from "@solidjs/testing-library";
import type { PatternHitDTO } from "@/types/chartPatterns";
import { PatternCard } from "./PatternCard";

vi.mock("./PatternMiniChart", () => ({
  PatternMiniChart: () => <div data-testid="mini-stub" />,
}));

const HIT: PatternHitDTO = {
  id: 1,
  symbol: "IRCON",
  name: "IRCON International Ltd.",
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
  trendlines: [
    [{ t: "2026-04-26", price: 112.6 }],
    [{ t: "2026-04-26", price: 102.5 }],
  ],
  notes: "",
};

const CONSOLIDATION: PatternHitDTO = {
  ...HIT,
  symbol: "CONS",
  pattern_id: "consolidation",
  pattern_name: "Consolidation",
  family: "continuation",
  direction: "neutral",
  status: "forming",
  breakout_level: 130,
  target: 150,
  stop: 110,
  rr: 1.5,
  base_days: 120,
  range_pct: 13,
  trendlines: [
    [
      { t: "2026-01-01", price: 130 },
      { t: "2026-06-01", price: 130 },
    ],
    [
      { t: "2026-01-01", price: 100 },
      { t: "2026-06-01", price: 100 },
    ],
  ],
};


describe("PatternCard", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => cleanup());

  test("marks missing candles neutrally (no error tone, no red border)", () => {
    render(() => <PatternCard hit={HIT} />);
    const marker = screen.getByTestId("patterns-card-no-data-IRCON");
    expect(marker).toHaveTextContent("No candles");
    expect(marker.getAttribute("title")).toMatch(/No candle data/);
    expect(marker.getAttribute("title")).not.toMatch(/failed to load/i);
    const card = screen.getByTestId("patterns-card-IRCON-falling_wedge");
    expect(card.className).not.toContain("border-fin-negative");
    expect(card.className).toContain("border-fin-border");
  });

  test("keeps the full pattern name available when the label truncates", () => {
    render(() => <PatternCard hit={HIT} />);
    const name = screen.getByText("Falling Wedge");
    expect(name).toHaveAttribute("title", "Falling Wedge");
    expect(name.className).toContain("min-w-0");
  });

  test("no flag when candles are present", () => {
    render(() => <PatternCard hit={{ ...HIT, candles: [{ t: "2026-09-26", o: 100, h: 110, l: 99, c: 108, v: 1000 }] }} />);
    expect(screen.queryByTestId("patterns-card-no-data-IRCON")).not.toBeInTheDocument();
  });


  test("renders symbol, pattern, status and meta", () => {
    render(() => <PatternCard hit={HIT} />);
    expect(screen.getByTestId("patterns-card-IRCON-falling_wedge")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-card")).toBeInTheDocument();
    expect(screen.getByText("Falling Wedge")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-status-confirmed")).toHaveTextContent("CONFIRMED");
    expect(screen.getByTestId("patterns-quality-strong")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-card-age-IRCON")).toHaveTextContent("26 Sep · 2d ago");
  });

  test("missing or unknown quality renders — on the card, matching list/dock", () => {
    const view = render(() => <PatternCard hit={{ ...HIT, quality: null }} />);
    expect(view.getByTestId("patterns-quality-unknown")).toHaveTextContent("—");
    view.unmount();
    const unknown = render(() => <PatternCard hit={{ ...HIT, quality: "sideways" as never }} />);
    expect(unknown.getByTestId("patterns-quality-sideways")).toHaveTextContent("—");
  });

  test("clicking the card passes the hit to onClick", async () => {
    const onClick = vi.fn();
    render(() => <PatternCard hit={HIT} onClick={onClick} />);
    fireEvent.click(screen.getByTestId("patterns-card-IRCON-falling_wedge"));
    expect(onClick).toHaveBeenCalledWith(HIT);
  });

  test("card is keyboard-operable with role=button", async () => {
    const onClick = vi.fn();
    render(() => <PatternCard hit={HIT} onClick={onClick} />);
    const card = screen.getByTestId("patterns-card-IRCON-falling_wedge");
    expect(card).toHaveAttribute("role", "button");
    expect(card).toHaveAttribute("tabIndex", "0");

    card.focus();
    expect(card).toHaveFocus();
    fireEvent.keyDown(card, { key: "Enter" });
    expect(onClick).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(card, { key: " " });
    expect(onClick).toHaveBeenCalledTimes(2);
  });

  test("card without onClick has no button role", () => {
    render(() => <PatternCard hit={HIT} />);
    expect(screen.getByTestId("patterns-card-IRCON-falling_wedge")).not.toHaveAttribute("role");
  });

  test("renders the base length line when base_days is present", () => {
    render(() => <PatternCard hit={{ ...HIT, base_days: 120, range_pct: 13 }} />);
    expect(screen.getByText("Base 120d · 13%")).toBeInTheDocument();
  });

  test("omits the base length line when base_days is absent", () => {
    render(() => <PatternCard hit={HIT} />);
    expect(screen.queryByText(/Base \d+d/)).toBeNull();
  });

  test("non-consolidation shows — for Pos instead of a fabricated 0%", () => {
    render(() => <PatternCard hit={{ ...HIT, range_pos: 0 }} />);
    expect(screen.getByTestId("patterns-card-pos-IRCON")).toHaveTextContent("—");
  });

  test("consolidation shows the real position within its base", () => {
    render(() => <PatternCard hit={{ ...CONSOLIDATION, range_pos: 40 }} />);
    expect(screen.getByTestId("patterns-card-pos-CONS")).toHaveTextContent("40%");
  });

  test("non-consolidation omits the breakout/target/stop/rr row", () => {
    render(() => <PatternCard hit={HIT} />);
    expect(screen.queryByText("Breakout")).toBeNull();
    expect(screen.queryByText("Target")).toBeNull();
    expect(screen.queryByText("Stop")).toBeNull();
    expect(screen.queryByText("R:R")).toBeNull();
    expect(screen.queryByTestId("patterns-card-range-IRCON")).toBeNull();
    expect(screen.queryByTestId("patterns-card-breakout-both-IRCON")).toBeNull();
  });

  test("consolidation shows both range edges and a two-sided breakout", () => {
    render(() => <PatternCard hit={CONSOLIDATION} />);
    const range = screen.getByTestId("patterns-card-range-CONS");
    expect(range).toHaveTextContent("Range");
    expect(range).toHaveTextContent("₹100.00 – ₹130.00");

    const breakout = screen.getByTestId("patterns-card-breakout-both-CONS");
    expect(breakout).toHaveTextContent("↑ ₹130.00");
    expect(breakout).toHaveTextContent("↓ ₹100.00");
    const up = within(breakout).getByText(/↑/);
    const down = within(breakout).getByText(/↓/);
    expect(up.className).toContain("text-fin-positive");
    expect(down.className).toContain("text-fin-negative");
    expect(up.getAttribute("style") ?? "").not.toMatch(/color\s*:/);
    expect(down.getAttribute("style") ?? "").not.toMatch(/color\s*:/);

    expect(screen.queryByText("Target")).toBeNull();
    expect(screen.queryByText("Stop")).toBeNull();
    expect(screen.queryByText("R:R")).toBeNull();
    expect(screen.getByText("Base 120d · 13%")).toBeInTheDocument();
  });

  test("base_days alone triggers the consolidation range layout", () => {
    render(() => <PatternCard hit={{ ...HIT, base_days: 60 }} />);
    const range = screen.getByTestId("patterns-card-range-IRCON");
    expect(range).toHaveTextContent("₹102.50 – ₹112.60");
    expect(screen.getByTestId("patterns-card-breakout-both-IRCON")).toHaveTextContent("↓ ₹102.50");
    expect(screen.queryByText("Target")).toBeNull();
  });

  test("consolidation range row falls back to pivot lows when trendlines are absent", () => {
    render(() =>       <PatternCard
        hit={{
          ...CONSOLIDATION,
          trendlines: [],
          stop: 0,
          pivots: [
            { t: "2026-02-01", price: 112, kind: "low" },
            { t: "2026-03-01", price: 105, kind: "low" },
            { t: "2026-04-01", price: 128, kind: "high" },
          ],
        }}
      />);
    expect(screen.getByTestId("patterns-card-range-CONS")).toHaveTextContent("₹105.00 – ₹128.00");
  });

  describe("status pill (derived display status)", () => {
    test("consolidation below the trigger but inside the box shows ARMED", () => {
      render(() => <PatternCard hit={{ ...CONSOLIDATION, last_close: 120 }} />);
      expect(screen.getByTestId("patterns-status-forming")).toHaveTextContent("ARMED");
      expect(screen.getByTestId("patterns-card-to-trigger-CONS")).toHaveTextContent("−7.7% to trigger");
    });

    test("consolidation at the lower box edge is still ARMED", () => {
      render(() => <PatternCard hit={{ ...CONSOLIDATION, last_close: 100 }} />);
      expect(screen.getByTestId("patterns-status-forming")).toHaveTextContent("ARMED");
    });

    test("consolidation closed above the trigger within 5% shows BREAKOUT", () => {
      render(() => <PatternCard hit={{ ...CONSOLIDATION, last_close: 133 }} />);
      expect(screen.getByTestId("patterns-status-forming")).toHaveTextContent("BREAKOUT");
    });

    test("consolidation exactly 5% above the trigger shows BREAKOUT", () => {
      render(() => <PatternCard hit={{ ...CONSOLIDATION, last_close: 136.5 }} />);
      expect(screen.getByTestId("patterns-status-forming")).toHaveTextContent("BREAKOUT");
    });

    test("consolidation more than 5% above the trigger shows EXTENDED", () => {
      render(() => <PatternCard hit={{ ...CONSOLIDATION, last_close: 140 }} />);
      expect(screen.getByTestId("patterns-status-forming")).toHaveTextContent("EXTENDED");
    });

    test("consolidation below the box shows INVALID", () => {
      render(() => <PatternCard hit={{ ...CONSOLIDATION, last_close: 90 }} />);
      expect(screen.getByTestId("patterns-status-forming")).toHaveTextContent("INVALID");
    });

    test("consolidation without a live price falls back to the raw DB status", () => {
      render(() => <PatternCard hit={{ ...CONSOLIDATION, last_close: null }} />);
      expect(screen.getByTestId("patterns-status-forming")).toHaveTextContent("FORMING");
    });

    test("consolidation with a non-positive price falls back to the raw DB status", () => {
      render(() => <PatternCard hit={{ ...CONSOLIDATION, last_close: 0 }} />);
      expect(screen.getByTestId("patterns-status-forming")).toHaveTextContent("FORMING");
    });

    test("non-base patterns keep the raw DB status even with a live price", () => {
      render(() => <PatternCard hit={{ ...HIT, status: "marginal", last_close: 50 }} />);
      expect(screen.getByTestId("patterns-status-marginal")).toHaveTextContent("MARGINAL");
    });
  });

  test("shows the options icon only for F&O-tagged signs", () => {
    const tagged = { ...HIT, tags: ["F&O"] } as unknown as PatternHitDTO;
    render(() => <PatternCard hit={tagged} />);
    expect(screen.getByTestId("symbol-options-IRCON")).toBeInTheDocument();
  });

  test("hides the options icon for a symbol without the F&O tag", () => {
    render(() => <PatternCard hit={HIT} />);
    expect(screen.queryByTestId("symbol-options-IRCON")).not.toBeInTheDocument();
  });

  test("hovering the chart icon prefetches that symbol", () => {
    const onChartPrefetch = vi.fn();
    render(() => <PatternCard hit={HIT} onChartPrefetch={onChartPrefetch} />);
    fireEvent.mouseEnter(screen.getByTestId("patterns-card-chart-IRCON-falling_wedge"));
    expect(onChartPrefetch).toHaveBeenCalledWith("IRCON");
  });
});

describe("PatternCard missing coverage", () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => cleanup());

  test("shows Members for a broad index and calls onShowMembers", async () => {
    const onShowMembers = vi.fn();
    render(() => <PatternCard hit={{ ...HIT, symbol: "NIFTY" }} onShowMembers={onShowMembers} />);
    fireEvent.click(screen.getByTestId("patterns-card-members-NIFTY"));
    expect(onShowMembers).toHaveBeenCalledWith("NIFTY");
  });

  test("omits Members for a normal stock", () => {
    render(() => <PatternCard hit={HIT} onShowMembers={vi.fn()} />);
    expect(screen.queryByTestId("patterns-card-members-IRCON")).not.toBeInTheDocument();
  });

  test("renders a TradingView chart link", () => {
    render(() => <PatternCard hit={HIT} />);
    const link = screen.getByTestId("patterns-card-tv-IRCON-falling_wedge");
    expect(link).toHaveAttribute(
      "href",
      "https://www.tradingview.com/chart/?symbol=NSE%3AIRCON",
    );
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
  });

  test("expand button calls onExpand without triggering onClick", async () => {
    const onClick = vi.fn();
    const onExpand = vi.fn();
    render(() => <PatternCard hit={HIT} onClick={onClick} onExpand={onExpand} />);
    fireEvent.click(screen.getByTestId("patterns-card-expand-IRCON-falling_wedge"));
    expect(onExpand).toHaveBeenCalledTimes(1);
    expect(onExpand).toHaveBeenCalledWith(HIT);
    expect(onClick).not.toHaveBeenCalled();
  });

  test("Enter on the expand button does not also select the card", async () => {
    const onClick = vi.fn();
    const onExpand = vi.fn();
    render(() => <PatternCard hit={HIT} onClick={onClick} onExpand={onExpand} />);
    const expand = screen.getByTestId("patterns-card-expand-IRCON-falling_wedge");
    expand.focus();
    // happy-dom does not activate buttons on keydown; the card's own
    // onKeyDown must ignore events whose target is an inner control.
    fireEvent.keyDown(expand, { key: "Enter" });
    expect(onClick).not.toHaveBeenCalled();
    fireEvent.keyDown(expand, { key: " " });
    expect(onClick).not.toHaveBeenCalled();
    fireEvent.click(expand);
    expect(onExpand).toHaveBeenCalledTimes(1);
  });

  test("renders no expand button when onExpand is omitted", () => {
    render(() => <PatternCard hit={HIT} onClick={vi.fn()} />);
    expect(
      screen.queryByTestId("patterns-card-expand-IRCON-falling_wedge"),
    ).not.toBeInTheDocument();
  });

  test("selected card renders a different border treatment than unselected", () => {
    const selected = render(() => <PatternCard hit={HIT} selected />);
    const selectedCard = selected.container.querySelector(
      '[data-testid="patterns-card-IRCON-falling_wedge"]',
    );
    const plain = render(() => <PatternCard hit={HIT} />);
    const plainCard = plain.container.querySelector(
      '[data-testid="patterns-card-IRCON-falling_wedge"]',
    );
    expect(selectedCard).toBeInTheDocument();
    expect(plainCard).toBeInTheDocument();
    expect(selectedCard!.className).not.toBe(plainCard!.className);
  });

  test("shows the last close and signed day change", () => {
    const view = render(() => <PatternCard hit={{ ...HIT, last_close: 120, day_change_pct: 2.5 }} />);
    expect(view.getByText("₹120.00")).toBeInTheDocument();
    expect(view.getByText("+2.50%")).toBeInTheDocument();
  });

  test("falls back to end price and shows — when the day change is missing", () => {
    // Without enrichment there is no day change; a pattern-window move must
    // never be presented as today's move.
    const view = render(() => <PatternCard hit={{ ...HIT, end_price: 115.4 }} />);
    expect(view.getByText("₹115.40")).toBeInTheDocument();
    expect(view.queryByText("+15.40%")).not.toBeInTheDocument();
    expect(view.getAllByText("—").length).toBeGreaterThanOrEqual(1);
  });

  test("gain and loss day-change render with different color treatments", () => {
    const gain = render(() => <PatternCard hit={{ ...HIT, last_close: 120, day_change_pct: 2.5 }} />);
    const gainEl = gain.getByText("+2.50%");
    gain.unmount();
    const loss = render(() => <PatternCard hit={{ ...HIT, last_close: 118, day_change_pct: -1.25 }} />);
    const lossEl = loss.getByText("-1.25%");
    expect(lossEl).toBeInTheDocument();
    expect(gainEl.className).toContain("text-fin-positive");
    expect(lossEl.className).toContain("text-fin-negative");
    expect(gainEl.getAttribute("style") ?? "").not.toMatch(/\bcolor\s*:/);
    expect(lossEl.getAttribute("style") ?? "").not.toMatch(/\bcolor\s*:/);
  });

  test("the age label anchors a daily hit to its date and uses the 'latest' wording", () => {
    const latest = render(() => <PatternCard hit={{ ...HIT, bars_ago: 0 }} />);
    expect(latest.getByTestId("patterns-card-age-IRCON")).toHaveTextContent("latest");
    expect(latest.getByTestId("patterns-card-age-IRCON")).toHaveTextContent("26 Sep");
    latest.unmount();

    const one = render(() => <PatternCard hit={{ ...HIT, bars_ago: 1 }} />);
    expect(one.getByTestId("patterns-card-age-IRCON")).toHaveTextContent("26 Sep · 1d ago");
  });

  test("renders the direction glyph with a title for each direction", () => {
    const bullish = render(() => <PatternCard hit={{ ...HIT, direction: "bullish" }} />);
    const bull = bullish.getByTestId("patterns-card-direction-IRCON");
    expect(bull).toHaveTextContent("▲");
    expect(bull).toHaveAttribute("title", "Bullish");
    expect(bull).toHaveAttribute("aria-label", "Bullish");
    expect(bull.className).toContain("text-fin-positive");
    bullish.unmount();

    const bearish = render(() => <PatternCard hit={{ ...HIT, direction: "bearish" }} />);
    const bear = bearish.getByTestId("patterns-card-direction-IRCON");
    expect(bear).toHaveTextContent("▼");
    expect(bear).toHaveAttribute("title", "Bearish");
    expect(bear.className).toContain("text-fin-negative");
    bearish.unmount();

    const neutral = render(() => <PatternCard hit={{ ...HIT, direction: "neutral" }} />);
    const flat = neutral.getByTestId("patterns-card-direction-IRCON");
    expect(flat).toHaveTextContent("◆");
    expect(flat).toHaveAttribute("title", "Neutral");
    expect(flat.className).toContain("text-fin-text-muted");
    neutral.unmount();

    const unknown = render(() => <PatternCard hit={{ ...HIT, direction: "sideways" }} />);
    const odd = unknown.getByTestId("patterns-card-direction-IRCON");
    expect(odd).toHaveTextContent("◆");
    expect(odd).toHaveAttribute("title", "Unknown");
    expect(odd).toHaveAttribute("aria-label", "Unknown");
  });

  test("trims a fractional range_pct to one decimal", () => {
    const view = render(() => <PatternCard hit={{ ...HIT, base_days: 45, range_pct: 13.26 }} />);
    expect(view.getByText("Base 45d · 13.3%")).toBeInTheDocument();
  });

  test("omits the range share when range_pct is absent", () => {
    const view = render(() => <PatternCard hit={{ ...HIT, base_days: 60 }} />);
    expect(
      view.getByTestId("patterns-card-base-IRCON-falling_wedge"),
    ).toHaveTextContent("Base 60d");
    expect(
      view.getByTestId("patterns-card-base-IRCON-falling_wedge"),
    ).not.toHaveTextContent("·");
  });

  test("renders the 52W gap stat when to_52w_high is present", () => {
    render(() => <PatternCard hit={{ ...HIT, to_52w_high: 1.7 }} />);
    expect(screen.getByTestId("patterns-card-52w-gap")).toHaveTextContent("52W: 1.7%");
  });

  test("renders nothing for the 52W gap when to_52w_high is null", () => {
    render(() => <PatternCard hit={{ ...HIT, to_52w_high: null }} />);
    expect(screen.queryByTestId("patterns-card-52w-gap")).toBeNull();
  });
});

describe("PatternCard single-border shell", () => {
  afterEach(() => cleanup());

  function allTokens(card: HTMLElement): string[] {
    return [card, ...card.querySelectorAll("*")]
      .flatMap((el) => (el.getAttribute("class") ?? "").split(/\s+/))
      .filter(Boolean);
  }

  test("the card paints one border and no inner rules", () => {
    const { container } = render(() => <PatternCard hit={HIT} onExpand={vi.fn()} />);
    const card = container.querySelector<HTMLElement>('[data-testid="patterns-card-IRCON-falling_wedge"]')!;
    expect(card.className).toMatch(/\bborder-fin-(border|primary|negative)\b/);
    expect(allTokens(card).filter((t) => /^border-[tlrbx]-/.test(t) || t.startsWith("divide-"))).toEqual([]);
  });

  test("the stat strip is a background shift, not a hairline", () => {
    render(() => <PatternCard hit={HIT} />);
    const strip = screen.getByText("Score").closest("span")!.parentElement!.parentElement!;
    expect(strip.className).toContain("bg-fin-surface-alt");
    expect(strip.className).toContain("h-[18px]");
    expect(strip.className).not.toMatch(/\bborder|\bdivide/);
  });

  test("no uppercase tracking on labels inside the card", () => {
    const { container } = render(() => <PatternCard hit={HIT} onShowMembers={vi.fn()} />);
    const card = container.querySelector<HTMLElement>('[data-testid="patterns-card-IRCON-falling_wedge"]')!;
    for (const el of [card, ...card.querySelectorAll("*")]) {
      // The shared `Badge` ships uppercase/tracking classes; the card neutralises
      // them inline, so only the computed style matters here.
      expect(el.getAttribute("style") ?? "").not.toMatch(/text-transform:\s*uppercase/);
      expect(el.getAttribute("style") ?? "").not.toMatch(/letter-spacing:\s*0\.(06|5)em/);
    }
  });

  test("the chart slot fills its parent instead of a fixed height", () => {
    render(() => <PatternCard hit={HIT} />);
    const slot = screen.getByTestId("mini-stub").parentElement!;
    expect(slot.className).toContain("flex-1");
    expect(slot.getAttribute("style")).toBeNull();
    expect(screen.getByTestId("patterns-card").className).toContain("flex-1");
  });
});

describe("PatternCard offscreen containment", () => {
  afterEach(() => cleanup());

  test("content-visibility containment adds no wrapper and keeps every testid", () => {
    const { container } = render(() => <PatternCard hit={HIT} />);
    expect(container.children).toHaveLength(1);
    const card = container.children[0];
    expect(card).not.toBeNull();
    expect(card).toHaveAttribute("data-testid", "patterns-card-IRCON-falling_wedge");
    expect(screen.getByTestId("patterns-card")).toBeInTheDocument();
    expect(screen.getByTestId("mini-stub")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-status-confirmed")).toBeInTheDocument();
  });
});
