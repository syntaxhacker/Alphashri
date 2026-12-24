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
import { createSignal } from "solid-js";
import { cleanup, render, screen, fireEvent, within } from "@solidjs/testing-library";
import type { PatternHitDTO } from "@/types/chartPatterns";
import { LIVE_GLOW_MS, PatternCard } from "./PatternCard";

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
  trigger_upper: 130,
  trigger_lower: 100,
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

  test("identity row keeps the symbol unshrunk and the pattern name available", () => {
    render(() => <PatternCard hit={HIT} />);
    const name = screen.getByText("Falling Wedge");
    expect(name).toHaveAttribute("title", "Falling Wedge");
    expect(name.className).toContain("min-w-0");
    expect(name.className).toContain("flex-1");
    // The name must never ellipsize at four grid columns: it wraps instead,
    // so a long pattern name stays fully readable (status text lives below).
    expect(name.className).not.toContain("truncate");
    expect(name.className).toContain("break-words");

    const symbol = screen.getByTestId("patterns-card-tv-IRCON-falling_wedge-wrap");
    expect(symbol.className).toContain("shrink-0");
    expect(symbol.style.minWidth).toBe("72px");

    // Status/score/Details live on the next line, not in the identity row.
    const identityRow = symbol.parentElement!;
    expect(identityRow).toContainElement(name);
    expect(identityRow).not.toContainElement(screen.getByTestId("patterns-status-confirmed"));
    expect(identityRow).not.toContainElement(
      screen.getByTestId("patterns-card-details-toggle-IRCON-falling_wedge"),
    );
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
    expect(screen.getByTestId("patterns-card-age-IRCON")).toHaveTextContent("just formed · 2d");
    const dot = screen.getByTestId("patterns-card-freshness-IRCON");
    expect(dot).toHaveAttribute("data-freshness", "fresh");
    expect(dot).toHaveTextContent("formed 2 days ago");
  });

  test("a fresh raw-failed hit reads failed with a muted dot, matching list/dock", () => {
    render(() => <PatternCard hit={{ ...HIT, status: "failed" }} />);
    expect(screen.getByTestId("patterns-card-age-IRCON")).toHaveTextContent("failed · 2d");
    expect(screen.getByTestId("patterns-card-age-IRCON")).not.toHaveTextContent("just formed");
    const dot = screen.getByTestId("patterns-card-freshness-IRCON");
    expect(dot).toHaveAttribute("data-freshness", "failed");
    expect(dot).toHaveTextContent("failed 2 days ago");
  });

  test("null bars_ago renders an unknown age, never fresh", () => {
    render(() => <PatternCard hit={{ ...HIT, bars_ago: null }} />);
    expect(screen.getByTestId("patterns-card-age-IRCON")).toHaveTextContent("—");
    const dot = screen.getByTestId("patterns-card-freshness-IRCON");
    expect(dot).toHaveAttribute("data-freshness", "unknown");
    expect(dot).toHaveTextContent("formation time unknown");
  });

  describe("live hit badge", () => {
    afterEach(() => {
      cleanup();
      vi.useRealTimers();
    });

    test("a fresh hit in live scope shows dot + TF + age and a one-shot glow", () => {
      vi.useFakeTimers();
      render(() => <PatternCard hit={{ ...HIT, timeframe: "5m", bars_ago: 1 }} live />);

      const badge = screen.getByTestId("patterns-card-live-IRCON");
      expect(badge).toHaveTextContent("5m");
      expect(badge).toHaveTextContent("just formed · 1 bar");
      // Dot is decorative; the TF and age text carry the value.
      expect(badge.querySelector('[aria-hidden="true"]')).not.toBeNull();

      const glow = screen.getByTestId("patterns-card-live-glow-IRCON");
      expect(glow.className).toContain("animate-pulse");
      expect(glow.className).toContain("motion-reduce:animate-none");

      // One-shot: the ring unmounts after the glow window, the badge stays.
      vi.advanceTimersByTime(LIVE_GLOW_MS);
      expect(screen.queryByTestId("patterns-card-live-glow-IRCON")).not.toBeInTheDocument();
      expect(screen.getByTestId("patterns-card-live-IRCON")).toBeInTheDocument();
    });

    test("ages out with the hit's freshness", () => {
      const [hit, setHit] = createSignal<PatternHitDTO>({ ...HIT, timeframe: "5m", bars_ago: 2 });
      render(() => <PatternCard hit={hit()} live />);
      expect(screen.getByTestId("patterns-card-live-IRCON")).toBeInTheDocument();

      setHit((prev) => ({ ...prev, bars_ago: 16 }));
      expect(screen.queryByTestId("patterns-card-live-IRCON")).not.toBeInTheDocument();

      setHit((prev) => ({ ...prev, bars_ago: 1 }));
      expect(screen.getByTestId("patterns-card-live-IRCON")).toBeInTheDocument();
    });

    test("never shows outside live scope, nor for a failed hit", () => {
      render(() => <PatternCard hit={{ ...HIT, bars_ago: 1 }} />);
      expect(screen.queryByTestId("patterns-card-live-IRCON")).not.toBeInTheDocument();
      cleanup();

      render(() => <PatternCard hit={{ ...HIT, bars_ago: 1, status: "failed" }} live />);
      expect(screen.queryByTestId("patterns-card-live-IRCON")).not.toBeInTheDocument();
    });
  });

  test("missing or unknown quality renders — on the card, matching list/dock", () => {
    const view = render(() => <PatternCard hit={{ ...HIT, quality: null }} />);
    expect(view.getByTestId("patterns-quality-unknown")).toHaveTextContent("—");
    view.unmount();
    const unknown = render(() => <PatternCard hit={{ ...HIT, quality: "sideways" as never }} />);
    expect(unknown.getByTestId("patterns-quality-sideways")).toHaveTextContent("—");
  });

  test("PROVISIONAL chip renders only when hit.provisional is true", () => {
    const view = render(() => <PatternCard hit={{ ...HIT, provisional: true }} />);
    const chip = view.getByTestId("patterns-card-provisional-IRCON");
    expect(chip).toHaveTextContent("PROVISIONAL");
    expect(chip.className).toContain("text-ui-micro");
    view.unmount();
    const off = render(() => <PatternCard hit={{ ...HIT, provisional: false }} />);
    expect(off.queryByTestId("patterns-card-provisional-IRCON")).not.toBeInTheDocument();
    off.unmount();
    render(() => <PatternCard hit={HIT} />);
    expect(screen.queryByTestId("patterns-card-provisional-IRCON")).not.toBeInTheDocument();
  });

  // Fixed clock for the ageing tests: end_date instants below are Z-suffixed
  // so they parse to exact instants regardless of host timezone.
  const NOW_MS = Date.parse("2026-12-15T10:00:00Z");

  test("AGED tag + dimmed chart when the last bar is older than the timeframe window (5m, 2h old)", () => {
    const view = render(() => (
      <PatternCard hit={{ ...HIT, timeframe: "5m", end_date: "2026-12-15T08:00:00Z" }} nowMs={NOW_MS} />
    ));
    const tag = view.getByTestId("patterns-card-aged-IRCON");
    expect(tag).toHaveTextContent("AGED");
    expect(tag.className).toContain("text-ui-micro");
    const slot = view.getByTestId("mini-stub").parentElement!;
    expect(slot.className).toContain("opacity-60");
    expect(slot).toHaveAttribute("data-aged", "true");
  });

  test("no AGED tag and no dimming for a fresh last bar (5m, 1 min old)", () => {
    const view = render(() => (
      <PatternCard hit={{ ...HIT, timeframe: "5m", end_date: "2026-12-15T09:59:00Z" }} nowMs={NOW_MS} />
    ));
    expect(view.queryByTestId("patterns-card-aged-IRCON")).not.toBeInTheDocument();
    const slot = view.getByTestId("mini-stub").parentElement!;
    expect(slot.className).not.toContain("opacity-60");
    expect(slot).not.toHaveAttribute("data-aged");
  });

  test("ageing window scales with timeframe (15m: 30 min old is still fresh, threshold 45 min)", () => {
    const view = render(() => (
      <PatternCard hit={{ ...HIT, timeframe: "15m", end_date: "2026-12-15T09:30:00Z" }} nowMs={NOW_MS} />
    ));
    expect(view.queryByTestId("patterns-card-aged-IRCON")).not.toBeInTheDocument();
  });

  test("1D hits are never aged intraday, however old end_date is", () => {
    const view = render(() => (
      <PatternCard hit={{ ...HIT, timeframe: "1D", end_date: "2026-09-26" }} nowMs={NOW_MS} />
    ));
    expect(view.queryByTestId("patterns-card-aged-IRCON")).not.toBeInTheDocument();
    expect(view.getByTestId("mini-stub").parentElement!.className).not.toContain("opacity-60");
  });

  test("1M hits are never aged: the M suffix is a month, not a minute", () => {
    const view = render(() => (
      <PatternCard hit={{ ...HIT, timeframe: "1M", end_date: "2026-08-01" }} nowMs={NOW_MS} />
    ));
    expect(view.queryByTestId("patterns-card-aged-IRCON")).not.toBeInTheDocument();
    expect(view.getByTestId("mini-stub").parentElement!.className).not.toContain("opacity-60");
  });

  test("unparseable end_date leaves the card unchanged (never aged)", () => {
    const view = render(() => (
      <PatternCard hit={{ ...HIT, timeframe: "5m", end_date: "not-a-date" }} nowMs={NOW_MS} />
    ));
    expect(view.queryByTestId("patterns-card-aged-IRCON")).not.toBeInTheDocument();
    expect(view.getByTestId("mini-stub").parentElement!.className).not.toContain("opacity-60");
  });

  test("trigger distance bar is full at ~0% distance (pct -0.2 -> 99.8% fill)", () => {
    render(() => <PatternCard hit={{ ...CONSOLIDATION, pct_to_trigger: -0.2 }} />);
    const fill = screen.getByTestId("patterns-card-trigger-bar-CONS");
    expect(fill.getAttribute("style") ?? "").toContain("width: 99.8%");
    expect(fill.className).toContain("bg-fin-primary");
    const track = fill.parentElement!;
    expect(track.className).toContain("h-1");
    expect(track.className).toContain("bg-fin-border");
    expect(track.getAttribute("title") ?? "").toMatch(/trigger/i);
  });

  test("trigger distance bar fill shrinks with distance (pct -40 -> 60% fill)", () => {
    render(() => <PatternCard hit={{ ...CONSOLIDATION, pct_to_trigger: -40 }} />);
    expect(screen.getByTestId("patterns-card-trigger-bar-CONS").getAttribute("style") ?? "").toContain("width: 60%");
  });

  test("no trigger distance bar when pct_to_trigger is absent", () => {
    render(() => <PatternCard hit={HIT} />);
    expect(screen.queryByTestId("patterns-card-trigger-bar-IRCON")).not.toBeInTheDocument();
  });

  test("clicking the card passes the hit to onClick", async () => {
    const onClick = vi.fn();
    render(() => <PatternCard hit={HIT} onClick={onClick} />);
    fireEvent.click(screen.getByTestId("patterns-card-IRCON-falling_wedge"));
    expect(onClick).toHaveBeenCalledWith(HIT);
  });

  test("card is not itself interactive; keyboard activation is the labelled chart-overlay button", async () => {
    const onClick = vi.fn();
    render(() => <PatternCard hit={HIT} onClick={onClick} />);
    const card = screen.getByTestId("patterns-card-IRCON-falling_wedge");
    // No role=button/tabIndex on the card: it would nest the focusable
    // SymbolLink/expand/Members controls inside an interactive element
    // (axe nested-interactive).
    expect(card).not.toHaveAttribute("role");
    expect(card).not.toHaveAttribute("tabIndex");

    const open = screen.getByTestId("patterns-card-open-IRCON-falling_wedge");
    expect(open).toHaveAttribute("aria-label", "Open IRCON Falling Wedge chart");
    open.focus();
    expect(open).toHaveFocus();
    // Native button: Enter/Space activation is the click event.
    fireEvent.click(open);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onClick).toHaveBeenCalledWith(HIT);
  });

  test("card without onClick has no button role and no overlay button", () => {
    render(() => <PatternCard hit={HIT} />);
    expect(screen.getByTestId("patterns-card-IRCON-falling_wedge")).not.toHaveAttribute("role");
    expect(screen.queryByTestId("patterns-card-open-IRCON-falling_wedge")).not.toBeInTheDocument();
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

  test("bounds values stack on separate lines and never truncate mid-number", () => {
    render(() => <PatternCard hit={{ ...CONSOLIDATION, trigger_upper: 1337, trigger_lower: 1294.71 }} />);
    const range = screen.getByTestId("patterns-card-range-CONS");
    const breakout = screen.getByTestId("patterns-card-breakout-both-CONS");
    // Stacked footer: range and breakout are siblings in a column, not one row.
    expect(range.parentElement).toBe(breakout.parentElement);
    expect(range.parentElement?.className).toContain("flex-col");
    const rangeValue = within(range).getByText("₹1294.71 – ₹1337.00");
    expect(rangeValue.className).toContain("whitespace-nowrap");
    expect(rangeValue.className).toContain("shrink-0");
    expect(rangeValue.className).not.toContain("truncate");
    for (const level of ["↑ ₹1337.00", "↓ ₹1294.71"]) {
      const value = within(breakout).getByText(level);
      expect(value.className).toContain("whitespace-nowrap");
      expect(value.className).toContain("shrink-0");
      expect(value.className).not.toContain("truncate");
    }
  });

  test("backend trigger levels render the range layout (no trendline derivation)", () => {
    render(() => (
      <PatternCard hit={{ ...HIT, base_days: 60, trigger_upper: 112.6, trigger_lower: 102.5 }} />
    ));
    const range = screen.getByTestId("patterns-card-range-IRCON");
    expect(range).toHaveTextContent("₹102.50 – ₹112.60");
    expect(screen.getByTestId("patterns-card-breakout-both-IRCON")).toHaveTextContent("↓ ₹102.50");
    expect(screen.queryByText("Target")).toBeNull();
  });

  test("range row reads trigger_upper/trigger_lower verbatim, ignoring pivots", () => {
    render(() => (
      <PatternCard
        hit={{
          ...CONSOLIDATION,
          trendlines: [],
          trigger_upper: 128,
          trigger_lower: 105,
          pivots: [
            { t: "2026-02-01", price: 112, kind: "low" },
            { t: "2026-04-01", price: 140, kind: "high" },
          ],
        }}
      />
    ));
    expect(screen.getByTestId("patterns-card-range-CONS")).toHaveTextContent("₹105.00 – ₹128.00");
  });

  describe("status pill (backend display_status, formatted only)", () => {
    test("renders display_status verbatim incl. pct_to_trigger below the trigger", () => {
      render(() => (
        <PatternCard hit={{ ...CONSOLIDATION, display_status: "armed", pct_to_trigger: -7.7 }} />
      ));
      expect(screen.getByTestId("patterns-status-forming")).toHaveTextContent("FORMED · WAITING");
      const trigger = screen.getByTestId("patterns-card-to-trigger-CONS");
      expect(trigger).toHaveTextContent("−7.7% to trigger");
      expect(trigger).toHaveAttribute("title", "−7.7% to trigger");
      expect(trigger).not.toHaveClass("truncate");
      expect(trigger).toHaveClass("whitespace-normal", "break-words", "min-w-0");
    });

    test("positive pct_to_trigger renders verbatim with a + sign", () => {
      render(() => (
        <PatternCard hit={{ ...CONSOLIDATION, display_status: "breakout", pct_to_trigger: 2.5, last_close: 120 }} />
      ));
      expect(screen.getByTestId("patterns-status-forming")).toHaveTextContent("BREAKOUT");
      expect(screen.getByTestId("patterns-card-to-trigger-CONS")).toHaveTextContent("+2.5% to trigger");
    });

    test("EXTENDED/INVALID pass through regardless of last_close (no derivation)", () => {
      render(() => <PatternCard hit={{ ...CONSOLIDATION, display_status: "extended", last_close: 90 }} />);
      expect(screen.getByTestId("patterns-status-forming")).toHaveTextContent("EXTENDED");
    });

    test("INVALID passes through even when price is above the box", () => {
      render(() => <PatternCard hit={{ ...CONSOLIDATION, display_status: "invalid", last_close: 140 }} />);
      expect(screen.getByTestId("patterns-status-forming")).toHaveTextContent("INVALID");
    });

    test("missing display_status falls back to the raw DB status", () => {
      render(() => <PatternCard hit={{ ...CONSOLIDATION, last_close: 90 }} />);
      expect(screen.getByTestId("patterns-status-forming")).toHaveTextContent("FORMING");
      expect(screen.queryByTestId("patterns-card-to-trigger-CONS")).toBeNull();
    });

    test("non-base patterns keep the raw DB status when display_status is absent", () => {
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
    // happy-dom does not activate buttons on keydown; no ancestor handler
    // may turn an Enter/Space keydown on an inner control into a selection.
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

  test("the age label is the freshness bucket; the date rides the tooltip", () => {
    const latest = render(() => <PatternCard hit={{ ...HIT, bars_ago: 0 }} />);
    expect(latest.getByTestId("patterns-card-age-IRCON")).toHaveTextContent("just formed");
    expect(latest.getByTestId("patterns-card-age-IRCON")).not.toHaveTextContent("26 Sep");
    latest.unmount();

    const one = render(() => <PatternCard hit={{ ...HIT, bars_ago: 1 }} />);
    expect(one.getByTestId("patterns-card-age-IRCON")).toHaveTextContent("just formed · 1d");
  });

  test("renders the direction glyph with a title for each direction", () => {
    const bullish = render(() => <PatternCard hit={{ ...HIT, direction: "bullish" }} />);
    const bull = bullish.getByTestId("patterns-card-direction-IRCON");
    expect(bull).toHaveTextContent("▲");
    expect(bull).toHaveAttribute("title", "Bullish");
    // aria-label is prohibited on a generic span (axe aria-prohibited-attr):
    // the label rides sr-only text and the glyph is aria-hidden.
    expect(bull).not.toHaveAttribute("aria-label");
    expect(bull.querySelector(".sr-only")).toHaveTextContent("Bullish");
    expect(bull.querySelector('[aria-hidden="true"]')).toHaveTextContent("▲");
    expect(bull.getAttribute("style") ?? "").toContain("var(--ui-badge-positive-text)");
    bullish.unmount();

    const bearish = render(() => <PatternCard hit={{ ...HIT, direction: "bearish" }} />);
    const bear = bearish.getByTestId("patterns-card-direction-IRCON");
    expect(bear).toHaveTextContent("▼");
    expect(bear).toHaveAttribute("title", "Bearish");
    expect(bear.querySelector(".sr-only")).toHaveTextContent("Bearish");
    expect(bear.getAttribute("style") ?? "").toContain("var(--ui-badge-negative-text)");
    bearish.unmount();

    const neutral = render(() => <PatternCard hit={{ ...HIT, direction: "neutral" }} />);
    const flat = neutral.getByTestId("patterns-card-direction-IRCON");
    expect(flat).toHaveTextContent("◆");
    expect(flat).toHaveAttribute("title", "Neutral");
    expect(flat.querySelector(".sr-only")).toHaveTextContent("Neutral");
    expect(flat.getAttribute("style") ?? "").toContain("var(--ui-badge-muted-text)");
    neutral.unmount();

    const unknown = render(() => <PatternCard hit={{ ...HIT, direction: "sideways" }} />);
    const odd = unknown.getByTestId("patterns-card-direction-IRCON");
    expect(odd).toHaveTextContent("◆");
    expect(odd).toHaveAttribute("title", "Unknown");
    expect(odd).not.toHaveAttribute("aria-label");
    expect(odd.querySelector(".sr-only")).toHaveTextContent("Unknown");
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
    const strip = screen.getByText("Pos").closest("span")!.parentElement!.parentElement!;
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

  test("the chart slot dominates the card (>=70% of the card height, min 96px)", () => {
    render(() => <PatternCard hit={HIT} />);
    const slot = screen.getByTestId("mini-stub").parentElement!;
    expect(slot.className).toContain("flex-1");
    const chartMin = Number.parseFloat(slot.style.minHeight);
    const chartMax = Number.parseFloat(slot.style.maxHeight);
    const card = screen.getByTestId("patterns-card-IRCON-falling_wedge");
    const cardMin = Number.parseFloat(card.style.minHeight);
    expect(chartMin).toBeGreaterThanOrEqual(96);
    // Bounded at the floor: an unbounded flex-1 slot absorbs the space the
    // Details panel frees on close and ratchets the card taller each toggle.
    expect(chartMax).toBe(chartMin);
    expect(cardMin).toBeGreaterThan(0);
    expect(chartMin / cardMin).toBeGreaterThanOrEqual(0.7);
    expect(screen.getByTestId("patterns-card").className).toContain("flex-1");
  });

  test("verbose metadata starts collapsed behind the identity-line toggle", () => {
    render(() => (
      <PatternCard
        hit={{ ...HIT, base_days: 60, range_pct: 5, trigger_upper: 110, trigger_lower: 95 }}
      />
    ));
    const panel = screen.getByTestId("patterns-card-details-IRCON-falling_wedge");
    const toggle = screen.getByTestId("patterns-card-details-toggle-IRCON-falling_wedge");
    expect(panel.className).toContain("hidden");
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    // axe label-content-name-mismatch: the accessible name must contain the
    // visible label ("Details"), and the chevron stays decorative.
    expect(toggle).toHaveTextContent("Details");
    expect(toggle).toHaveAccessibleName(/Show pattern details/i);
    expect(toggle.getAttribute("aria-label")?.toLowerCase()).toContain("details");
    expect(toggle.querySelector('[aria-hidden="true"]')).not.toBeNull();
    // Metadata stays mounted (test ids intact) while collapsed.
    expect(screen.getByTestId("patterns-card-base-IRCON-falling_wedge")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-card-range-IRCON")).toBeInTheDocument();

    fireEvent.click(toggle);
    expect(panel.className).not.toContain("hidden");
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(toggle).toHaveAccessibleName(/Hide pattern details/i);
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

// One crafted row with a distinctive value in every field: every rendered
// number must be the formatted payload value, never the raw float/ISO date.
const PROBE_HIT: PatternHitDTO = {
  id: 987654,
  symbol: "ZZPRO",
  name: "Zzprobe Distinctive Co Ltd",
  timeframe: "15m",
  pattern_id: "consolidation",
  pattern_name: "Consolidation",
  family: "continuation",
  direction: "bearish",
  status: "forming",
  quality: "textbook",
  confidence: 87.346,
  start_date: "2026-01-15",
  end_date: "2026-09-26T04:05:00Z",
  start_price: 1111.111,
  end_price: 2222.222,
  breakout_level: 2600.123,
  target: 2999.999,
  stop: 1999.999,
  rr: 2.3456,
  trigger_upper: 2567.891,
  trigger_lower: 2109.876,
  pct_to_trigger: -7.654,
  display_status: "armed",
  bars_ago: 3,
  volume_confirmed: true,
  base_days: 97,
  range_pct: 12.26,
  range_pos: 68.4,
  to_52w_high: -4.26,
  breakout_score: 91.234,
  last_close: 2345.6789,
  day_change_pct: -3.4567,
  tags: ["F&O"],
  notes: "PROBE NOTE XYZ",
  trendlines: [],
  candles: [{ t: "2026-09-26T04:05:00Z", o: 2300, h: 2400, l: 2250, c: 2345.6789, v: 12345 }],
};

describe("PatternCard crafted-row field fidelity", () => {
  afterEach(() => cleanup());

  test("every displayed value is the formatted payload value (IST time, 2dp prices, 1dp scores)", () => {
    const { container } = render(() => <PatternCard hit={PROBE_HIT} />);
    expect(screen.getByText("ZZPRO")).toBeInTheDocument();
    const tf = screen.getByTestId("patterns-card-tf-ZZPRO-consolidation");
    expect(tf).toHaveTextContent("15m");
    expect(tf).toHaveAttribute("title", "15m");
    const dir = screen.getByTestId("patterns-card-direction-ZZPRO");
    expect(dir).toHaveTextContent("▼");
    expect(dir).toHaveAttribute("title", "Bearish");
    expect(screen.getByText("Consolidation")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-quality-textbook")).toHaveTextContent("Textbook");
    expect(screen.getByTestId("patterns-status-forming")).toHaveTextContent("FORMED · WAITING");
    // Bucket text on the card; the IST bar time (04:05Z = 09:35) rides the tooltip.
    expect(screen.getByTestId("patterns-card-age-ZZPRO")).toHaveTextContent("formed 3 bars ago");
    expect(screen.getByTestId("patterns-card-age-ZZPRO")).not.toHaveTextContent("09:35");
    const dot = screen.getByTestId("patterns-card-freshness-ZZPRO");
    expect(dot).toHaveAttribute("data-freshness", "recent");
    expect(dot).toHaveTextContent("formed 3 bars ago");
    expect(screen.getByText("₹2345.68")).toBeInTheDocument();
    expect(screen.getByText("-3.46%")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-card-to-trigger-ZZPRO")).toHaveTextContent("−7.7% to trigger");
    expect(screen.getByTestId("patterns-card-range-ZZPRO")).toHaveTextContent("₹2109.88 – ₹2567.89");
    expect(screen.getByTestId("patterns-card-breakout-both-ZZPRO")).toHaveTextContent("↑ ₹2567.89");
    expect(screen.getByTestId("patterns-card-breakout-both-ZZPRO")).toHaveTextContent("↓ ₹2109.88");
    expect(screen.getByText("Base 97d · 12.3%")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-card-52w-gap")).toHaveTextContent("52W: -4.3%");
    expect(screen.getByText("87.3%")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-card-pos-ZZPRO")).toHaveTextContent("68%");
    const text = container.textContent ?? "";
    expect(text).not.toContain("2026-09-26T04:05");
    expect(text).not.toContain("2345.6789");
    expect(text).not.toContain("87.346");
    expect(text).not.toContain("2567.891");
    expect(text).not.toContain("-3.4567");
  });

  test("card anatomy keeps status, % confidence and fixed tabular price/change slots", () => {
    render(() => (
      <PatternCard hit={{ ...HIT, last_close: 120, day_change_pct: 2.5, confidence: 78.4 }} />
    ));

    expect(screen.getByTestId("patterns-status-confirmed")).toHaveTextContent("CONFIRMED");
    const confidence = screen.getByTestId("patterns-card-confidence-IRCON");
    expect(confidence).toHaveTextContent("78.4%");
    expect(confidence).toHaveAttribute("title", expect.stringContaining("Confidence 78.4% —"));
    const price = screen.getByTestId("patterns-card-price-IRCON");
    expect(price).toHaveTextContent("₹120.00");
    const change = screen.getByTestId("patterns-card-change-IRCON");
    expect(change).toHaveTextContent("+2.50%");

    for (const [element, width] of [
      [confidence, "w-11"],
      [price, "w-20"],
      [change, "w-14"],
    ] as const) {
      expect(element.className).toContain("tabular-nums");
      expect(element.className).toContain(width);
      expect(element.className).toContain("text-right");
    }
  });
});
