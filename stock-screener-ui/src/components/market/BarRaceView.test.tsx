// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@solidjs/testing-library";
import { batch, createSignal } from "solid-js";
import { UIProvider } from "@/ui";
import type { MarketRow } from "@/types/marketScreener";
import { logoUrl, symbolLogoUrl } from "@/config/logos";
import {
  BarRaceView,
  buildBarRaceOption,
  raceScale,
  RACE_LOGO_SIZE_PX,
  RACE_METRICS,
  rankOf,
  selectRaceFrame,
  type RaceFrame,
} from "./BarRaceView";

const captured = vi.hoisted(() => ({
  option: null as any,
  calls: [] as any[],
  clickHandler: null as ((params: any) => void) | null,
}));
vi.mock("@/utils/loadEcharts", () => ({
  loadEcharts: async () => ({
    init: () => ({
      setOption: (option: any) => {
        captured.option = option;
        captured.calls.push(option);
      },
      on: (event: string, handler: (params: any) => void) => {
        if (event === "click") captured.clickHandler = handler;
      },
      resize: () => {},
      dispose: () => {},
    }),
  }),
}));

const row = (
  symbol: string,
  patch: Partial<MarketRow> = {},
): MarketRow => ({
  symbol,
  name: `${symbol} Ltd`,
  sector: "Energy",
  exchange: "NSE",
  close: 100,
  change: 1,
  relativeVolume: 1,
  marketCapCr: 1000,
  capTier: "mid",
  rsi: null,
  adx: null,
  sma20: null,
  sma200: null,
  perfW: null,
  perf1m: null,
  high52w: null,
  low52w: null,
  pos52w: null,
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
  volume: null,
  avgVolume: null,
  gap: null,
  atr: null,
  high: null,
  low: null,
  valueTraded: 1000,
  to52wHighPct: null,
  from52wLowPct: null,
  rangeVsAtr: null,
  fno: false,
  etf: false,
  ...patch,
});

/** relvol AAA 5, BBB 4, CCC 3, DDD 2, EEE 1; changes deliberately cross-signed. */
const fixture = () => [
  row("AAA", { relativeVolume: 5, change: -2, valueTraded: 500 }),
  row("BBB", { relativeVolume: 4, change: 3.5, valueTraded: 900 }),
  row("CCC", { relativeVolume: 3, change: -4, valueTraded: 100 }),
  row("DDD", { relativeVolume: 2, change: 1, valueTraded: 300 }),
  row("EEE", { relativeVolume: 1, change: 0.5, valueTraded: 200 }),
];

describe("selectRaceFrame — pure ranking", () => {
  test("ranks by relativeVolume desc and excludes missing/non-finite metric values", () => {
    const frame = selectRaceFrame(
      [...fixture(), row("NOREL", { relativeVolume: null }), row("NANREL", { relativeVolume: Number.NaN })],
      "relvol",
      20,
    );
    expect(frame.displayed.map((e) => e.symbol)).toEqual(["AAA", "BBB", "CCC", "DDD", "EEE"]);
    expect(rankOf(frame, "CCC")).toBe(3);
    expect(rankOf(frame, "NOREL")).toBeNull();
  });

  test("ties break by symbol so order is stable between identical polls", () => {
    const frame = selectRaceFrame(
      [row("ZZZ", { relativeVolume: 2 }), row("AAA", { relativeVolume: 2 })],
      "relvol",
      20,
    );
    expect(frame.displayed.map((e) => e.symbol)).toEqual(["AAA", "ZZZ"]);
  });

  test("day-change metric races on |change| but keeps the signed value", () => {
    const frame = selectRaceFrame(fixture(), "change", 20);
    expect(frame.displayed.map((e) => e.symbol)).toEqual(["CCC", "BBB", "AAA", "DDD", "EEE"]);
    expect(frame.displayed[0]).toMatchObject({ symbol: "CCC", value: -4, sortValue: 4 });
  });

  test("day-change metric label says magnitude; relvol label unchanged", () => {
    // The race sorts on |change|, so the shared label must say so wherever
    // it is named (metric selector and legend both read RACE_METRICS).
    expect(RACE_METRICS.find((m) => m.value === "change")?.label).toBe("Day change (magnitude)");
    expect(RACE_METRICS.find((m) => m.value === "change")?.label).toContain("(magnitude)");
    expect(RACE_METRICS.find((m) => m.value === "relvol")?.label).toBe("Rel vol");
  });

  test("turnover metric ranks by valueTraded", () => {
    const frame = selectRaceFrame(fixture(), "turnover", 20);
    expect(frame.displayed.map((e) => e.symbol)).toEqual(["BBB", "AAA", "DDD", "EEE", "CCC"]);
  });

  test("metric switch re-ranks from the same rows", () => {
    expect(selectRaceFrame(fixture(), "relvol", 20).displayed[0]?.symbol).toBe("AAA");
    expect(selectRaceFrame(fixture(), "turnover", 20).displayed[0]?.symbol).toBe("BBB");
  });

  test("pool holds 2x topN candidates below the fold", () => {
    const rows = Array.from({ length: 30 }, (_, i) =>
      row(`S${String(i).padStart(2, "0")}`, { relativeVolume: 30 - i }),
    );
    const frame = selectRaceFrame(rows, "relvol", 15);
    expect(frame.pool).toHaveLength(30);
    expect(frame.displayed).toHaveLength(15);
    expect(frame.pool[29]?.symbol).toBe("S29");
  });
});

describe("selectRaceFrame — hysteresis and deltas", () => {
  const prevOf = (frame: RaceFrame) => ({
    symbols: frame.displayed.map((e) => e.symbol),
    ranks: new Map(frame.displayed.map((e) => [e.symbol, e.rank ?? 0])),
    categories: frame.categories,
    poolSymbols: frame.pool.map((e) => e.symbol),
    categoryMisses: frame.categoryMisses,
  });

  test("incumbent at the fold is retained when challenger is within the 3% margin", () => {
    const before = selectRaceFrame(fixture(), "relvol", 2); // AAA, BBB displayed
    // EEE (1.9) nearly catches BBB (2.0->1.95): within 3% of the fold value? BBB 1.95, EEE 1.9 < 1.95*1.03 -> retained set stays AAA,BBB... CCC drops out below them.
    const next = selectRaceFrame(
      [
        row("AAA", { relativeVolume: 5 }),
        row("BBB", { relativeVolume: 1.95 }),
        row("CCC", { relativeVolume: 1.92 }),
        row("EEE", { relativeVolume: 1.9 }),
      ],
      "relvol",
      2,
      prevOf(before),
    );
    expect(next.displayed.map((e) => e.symbol)).toEqual(["AAA", "BBB"]);
  });

  test("challenger beyond the margin displaces the incumbent", () => {
    const before = selectRaceFrame(fixture(), "relvol", 2);
    const next = selectRaceFrame(
      [
        row("AAA", { relativeVolume: 5 }),
        row("CCC", { relativeVolume: 3 }),
        row("BBB", { relativeVolume: 1 }),
      ],
      "relvol",
      2,
      prevOf(before),
    );
    expect(next.displayed.map((e) => e.symbol)).toEqual(["AAA", "CCC"]);
  });

  test("categories keep first-seen order across frames (realtimeSort identity slots)", () => {
    const before = selectRaceFrame(fixture(), "relvol", 20);
    expect(before.categories).toEqual(["AAA", "BBB", "CCC", "DDD", "EEE"]);
    const next = selectRaceFrame([...fixture()].reverse(), "relvol", 20, prevOf(before));
    expect(next.categories).toEqual(before.categories);
    const grown = selectRaceFrame(
      [...fixture(), row("FFF", { relativeVolume: 9 })],
      "relvol",
      20,
      prevOf(next),
    );
    expect(grown.categories).toEqual(["AAA", "BBB", "CCC", "DDD", "EEE", "FFF"]);
  });

  test("trailing category absent for K=3 frames is pruned; displayed order untouched", () => {
    const withoutE = () => fixture().filter((r) => r.symbol !== "EEE");
    const f1 = selectRaceFrame(fixture(), "relvol", 20);
    const f2 = selectRaceFrame(withoutE(), "relvol", 20, prevOf(f1));
    expect(f2.categories).toContain("EEE"); // miss 1: retained
    const f3 = selectRaceFrame(withoutE(), "relvol", 20, prevOf(f2));
    expect(f3.categories).toContain("EEE"); // miss 2: retained
    const f4 = selectRaceFrame(withoutE(), "relvol", 20, prevOf(f3));
    expect(f4.categories).toEqual(["AAA", "BBB", "CCC", "DDD"]); // miss 3: pruned (tail)
    expect(f4.displayed.map((e) => e.symbol)).toEqual(["AAA", "BBB", "CCC", "DDD"]);
  });

  test("stale middle category is NOT pruned (suffix-only keeps indices stable)", () => {
    const withoutC = () => fixture().filter((r) => r.symbol !== "CCC");
    let frame = selectRaceFrame(fixture(), "relvol", 20);
    for (let i = 0; i < 3; i++) frame = selectRaceFrame(withoutC(), "relvol", 20, prevOf(frame));
    expect(frame.categories).toContain("CCC"); // absent 3 frames but mid-order: retained
    expect(frame.categoryMisses.get("CCC")).toBe(3);
  });

  test("universe jump (pool overlap <50%) resets categories, deltas and context", () => {
    const before = selectRaceFrame(fixture(), "relvol", 20);
    const next = selectRaceFrame(
      [row("X1", { relativeVolume: 3 }), row("X2", { relativeVolume: 2 })],
      "relvol",
      20,
      prevOf(before),
    );
    expect(next.contextReset).toBe(true);
    expect(next.categories).toEqual(["X1", "X2"]);
    expect(next.displayed.every((e) => e.delta === null)).toBe(true);
    const same = selectRaceFrame(fixture(), "relvol", 20, prevOf(before));
    expect(same.contextReset).toBe(false);
  });

  test("delta reports places gained/lost vs previous displayed rank", () => {
    const before = selectRaceFrame(fixture(), "relvol", 20);
    const next = selectRaceFrame(
      [
        row("EEE", { relativeVolume: 9 }),
        row("AAA", { relativeVolume: 5 }),
        row("BBB", { relativeVolume: 4 }),
        row("CCC", { relativeVolume: 3 }),
        row("DDD", { relativeVolume: 2 }),
      ],
      "relvol",
      20,
      prevOf(before),
    );
    expect(next.displayed.find((e) => e.symbol === "EEE")).toMatchObject({ rank: 1, delta: 4 });
    expect(next.displayed.find((e) => e.symbol === "AAA")).toMatchObject({ rank: 2, delta: -1 });
  });
});

describe("buildBarRaceOption", () => {
  test("uses realtimeSort with an inverse, capped category axis", () => {
    const frame = selectRaceFrame(fixture(), "relvol", 3);
    const option: any = buildBarRaceOption(frame, { animate: true, reducedMotion: false });
    expect(option.series[0]).toMatchObject({ realtimeSort: true, type: "bar", id: "race-bars" });
    expect(option.yAxis).toMatchObject({ inverse: true, max: 2 });
    expect(option.yAxis.data).toEqual(frame.categories);
    expect(option.series[0].data).toHaveLength(frame.categories.length);
    expect(option.animationDurationUpdate).toBe(1600);
    expect(option.series[0].label).toMatchObject({ valueAnimation: true, position: "right" });
  });

  test("logo overlay badges resolve per symbol; pool, tiny and narrow bars stay clean", () => {
    const rows = [
      row("AAA", { relativeVolume: 5, logoid: "aaa-co" }),
      row("BBB", { relativeVolume: 4 }),
      row("NSE:CCC", { relativeVolume: 3 }),
      row("TINY", { relativeVolume: 0.2 }),
    ];
    const frame = selectRaceFrame(rows, "relvol", 3); // TINY waits in the pool below the fold
    const option: any = buildBarRaceOption(frame, { animate: false, reducedMotion: false });
    const overlay = option.series[1];
    expect(overlay).toMatchObject({ id: "race-logos", type: "bar", silent: true, realtimeSort: true, barGap: "-100%" });
    expect(overlay.data.map((d: any) => d.symbol)).toEqual(frame.categories);
    const bySymbol = new Map(overlay.data.map((d: any) => [d.symbol, d]));
    // Stored logoid wins at the shared badge size; symbol endpoint otherwise,
    // with the exchange prefix stripped before resolving.
    expect(bySymbol.get("AAA")!.label).toEqual({
      show: true,
      position: "insideLeft",
      padding: [0, 4, 0, 4],
      formatter: "{logo|}",
      rich: { logo: { backgroundColor: { image: logoUrl("aaa-co") }, width: RACE_LOGO_SIZE_PX, height: RACE_LOGO_SIZE_PX } },
    });
    expect(bySymbol.get("BBB")!.label.rich.logo.backgroundColor.image).toBe(symbolLogoUrl("BBB"));
    expect(bySymbol.get("NSE:CCC")!.label.rich.logo.backgroundColor.image).toBe(symbolLogoUrl("CCC"));
    expect(option.series[0].data.find((d: any) => d.symbol === "AAA").logoid).toBe("aaa-co");
    // Below-fold pool entry gets no badge, and neither does a displayed bar
    // too short to hold one (0.2 / 5 = 4% of the leader).
    expect(bySymbol.get("TINY")!.label.show).toBe(false);
    const wideOption: any = buildBarRaceOption(selectRaceFrame(rows, "relvol", 4), { animate: false, reducedMotion: false });
    expect(wideOption.series[1].data.find((d: any) => d.symbol === "TINY").label.show).toBe(false);
    const narrowOption: any = buildBarRaceOption(frame, { animate: false, reducedMotion: false, narrow: true });
    expect(narrowOption.series[1].data.every((d: any) => d.label.show === false)).toBe(true);
  });

  test("custom tweenMs shrinks both tweens; axis ticks are formatted, not raw floats", () => {
    const frame = selectRaceFrame(fixture(), "relvol", 20);
    const option: any = buildBarRaceOption(frame, { animate: true, reducedMotion: false, tweenMs: 800 });
    expect(option.animationDurationUpdate).toBe(800);
    expect(option.yAxis.animationDurationUpdate).toBe(600);
    expect(option.xAxis.axisLabel.formatter(5.790828707604018)).toBe("5.8");
    // Label formatter must count with the animated value ECharts passes in.
    const datum = option.series[0].data[0];
    expect(
      option.series[0].label.formatter({ value: datum.value - 1, data: datum }),
    ).toContain("4.0×");
  });

  test("one outlier racer caps the axis and colour scale; ordinary frames keep dataMax", () => {
    const ordinaryRows = Array.from({ length: 10 }, (_, index) =>
      row(`R${index}`, { relativeVolume: index + 1, change: index + 1 }),
    );
    const ordinary = selectRaceFrame(ordinaryRows, "relvol", 20);
    // No domination: today's exact scales (dataMax axis, plain colour extent).
    expect(raceScale(ordinary)).toMatchObject({
      axisCapped: false,
      colorCapped: false,
      xMax: null,
      extent: 10,
    });
    const ordinaryOption: any = buildBarRaceOption(ordinary, {
      animate: false,
      reducedMotion: true,
    });
    expect(ordinaryOption.xAxis.max).toBe("dataMax");

    const dominated = selectRaceFrame(
      [...ordinaryRows, row("BIG", { relativeVolume: 1000, change: 1000 })],
      "relvol",
      20,
    );
    const scale = raceScale(dominated);
    expect(scale.axisCapped).toBe(true);
    expect(scale.xMax).toBe(10);
    expect(scale.colorCapped).toBe(true);
    expect(scale.extent).toBe(10);
    const option: any = buildBarRaceOption(dominated, { animate: false, reducedMotion: true });
    expect(option.xAxis.max).toBe(10);
    // Only the drawn scale is clamped; the raced value stays exact.
    expect(option.series[0].data.find((d: any) => d.symbol === "BIG").value).toBe(1000);
    // A capped axis snaps instead of tweening (animated layout blanks at
    // extreme ratios); the true values and ranks are still exact.
    const animatedCapped: any = buildBarRaceOption(dominated, {
      animate: true,
      reducedMotion: false,
    });
    expect(animatedCapped.animation).toBe(false);
    expect(animatedCapped.animationDurationUpdate).toBe(0);
  });

  test("context-reset frame snaps even when animation is requested", () => {    const before = selectRaceFrame(fixture(), "relvol", 20);
    const frame = selectRaceFrame([row("X1", { relativeVolume: 3 })], "relvol", 20, {
      symbols: before.displayed.map((e) => e.symbol),
      ranks: new Map(before.displayed.map((e) => [e.symbol, e.rank ?? 0])),
      categories: before.categories,
      poolSymbols: before.pool.map((e) => e.symbol),
      categoryMisses: before.categoryMisses,
    });
    expect(frame.contextReset).toBe(true);
    const option: any = buildBarRaceOption(frame, { animate: true, reducedMotion: false });
    expect(option).toMatchObject({ animation: false, animationDurationUpdate: 0 });
  });

  test("reduced motion snaps: zero durations and no label counting", () => {
    const frame = selectRaceFrame(fixture(), "relvol", 20);
    const option: any = buildBarRaceOption(frame, { animate: true, reducedMotion: true });
    expect(option).toMatchObject({ animation: false, animationDurationUpdate: 0 });
    expect(option.yAxis.animationDurationUpdate).toBe(0);
    expect(option.series[0].label.valueAnimation).toBe(false);
  });

  test("first frame does not animate (animationDuration 0, no grow)", () => {
    const frame = selectRaceFrame(fixture(), "relvol", 20);
    const option: any = buildBarRaceOption(frame, { animate: false, reducedMotion: false });
    expect(option.animationDuration).toBe(0);
    expect(option.animationDurationUpdate).toBe(0);
  });
});

describe("BarRaceView — composed render", () => {
  beforeEach(() => {
    captured.option = null;
    captured.calls = [];
    captured.clickHandler = null;
  });
  afterEach(() => cleanup());

  async function renderRace(rows: MarketRow[], props: Record<string, unknown> = {}) {
    render(() => (
      <UIProvider>
        <BarRaceView rows={rows} {...props} />
      </UIProvider>
    ));
    await waitFor(() => expect(captured.option).toBeTruthy());
  }

  test("renders the race chrome, top-N accessible bars and the canvas option", async () => {
    await renderRace(fixture());
    expect(screen.getByTestId("race-view")).toBeInTheDocument();
    expect(screen.getByTestId("race-metric-select")).toBeInTheDocument();
    expect(screen.getByTestId("race-canvas")).toBeInTheDocument();
    expect(screen.getByTestId("race-bar-AAA")).toHaveTextContent("5.0×");
    expect(screen.getByTestId("race-bar-EEE")).toBeInTheDocument();
    expect(captured.option.series[0].realtimeSort).toBe(true);
    expect(captured.option.series[1].data[0].label.rich.logo.backgroundColor.image).toContain("/api/logos/");
  });

  test("footer clock shows the snapshot as-of in IST, never the browser-local apply time", async () => {
    // 08:41 UTC is 14:11 IST; a UTC headless box applying the frame at its
    // own 08:41 local must not leak that clock into the footer.
    await renderRace(fixture(), { asOf: "2026-12-11T08:41:00Z" });
    expect(screen.getByTestId("race-asof")).toHaveTextContent("as of 14:11");

    fireEvent.click(screen.getByTestId("race-pause-toggle"));
    await waitFor(() => expect(screen.getByTestId("race-held")).toHaveTextContent("Held · as of 14:11"));
  });

  test("without a snapshot stamp the footer stays blank rather than inventing a clock", async () => {
    await renderRace(fixture());
    expect(screen.getByTestId("race-asof")).toHaveTextContent("");
  });

  test("empty rows show the empty state, not a canvas", async () => {
    render(() => (
      <UIProvider>
        <BarRaceView rows={[]} />
      </UIProvider>
    ));
    await waitFor(() => expect(screen.getByTestId("race-empty")).toBeInTheDocument());
    expect(screen.queryByTestId("race-canvas")).not.toBeInTheDocument();
  });

  test("pause toggle and hover/focus hold surface the held chip", async () => {
    await renderRace(fixture());
    fireEvent.click(screen.getByTestId("race-pause-toggle"));
    await waitFor(() => expect(screen.getByTestId("race-held")).toBeInTheDocument());
    fireEvent.click(screen.getByTestId("race-pause-toggle"));
    await waitFor(() => expect(screen.queryByTestId("race-held")).not.toBeInTheDocument());

    const group = document.querySelector("[data-race-paused]") as Element;
    fireEvent.mouseEnter(group);
    await waitFor(() => expect(screen.getByTestId("race-held")).toBeInTheDocument());
    fireEvent.mouseLeave(group);
    await waitFor(() => expect(screen.queryByTestId("race-held")).not.toBeInTheDocument());
    fireEvent.focusIn(group);
    await waitFor(() => expect(screen.getByTestId("race-held")).toBeInTheDocument());
    // Focus moving between controls inside the panel must not release the hold.
    fireEvent.focusOut(group, { relatedTarget: screen.getByTestId("race-pause-toggle") });
    expect(screen.getByTestId("race-held")).toBeInTheDocument();
    // Focus leaving the panel entirely releases it.
    fireEvent.focusOut(group, { relatedTarget: document.body });
    await waitFor(() => expect(screen.queryByTestId("race-held")).not.toBeInTheDocument());
  });

  test("metric switch applies immediately even while held (context switch, not a poll)", async () => {
    await renderRace(fixture());
    fireEvent.click(screen.getByTestId("race-pause-toggle"));
    await waitFor(() => expect(screen.getByTestId("race-held")).toBeInTheDocument());
    fireEvent.click(within(screen.getByTestId("race-metric-select")).getByText("Day change (magnitude)"));
    // Day-change leader by |change| is CCC (-4%); the held relvol frame is replaced.
    await waitFor(() => expect(screen.getByTestId("race-bar-CCC")).toHaveTextContent("-4.00%"));
    expect(screen.getByTestId("race-legend")).toHaveTextContent("raced metric: Day change (magnitude)");
    expect(screen.getByTestId("race-held")).toBeInTheDocument();
  });

  test("currency change (universe context) snaps instead of tweening", async () => {
    const [rows, setRows] = createSignal<MarketRow[]>(fixture());
    const [currency, setCurrency] = createSignal<"INR" | "USD">("INR");
    render(() => (
      <UIProvider>
        <BarRaceView rows={rows()} currency={currency()} />
      </UIProvider>
    ));
    await waitFor(() => expect(captured.option).toBeTruthy());
    // Ordinary poll-to-poll transition tweens (values change, same universe).
    setRows(fixture().map((r) => (r.symbol === "AAA" ? { ...r, relativeVolume: 1 } : r.symbol === "EEE" ? { ...r, relativeVolume: 5 } : r)));
    await waitFor(() => expect(captured.option.animation).toBe(true));
    const callsBefore = captured.calls.length;
    // Universe context change (currency flip + new rows) must snap.
    batch(() => {
      setCurrency("USD");
      setRows([row("ZZZ", { relativeVolume: 9, currency: "USD" }), row("YYY", { relativeVolume: 8, currency: "USD" })]);
    });
    await waitFor(() => expect(captured.calls.length).toBeGreaterThan(callsBefore));
    expect(captured.option.animation).toBe(false);
    expect(captured.option.animationDurationUpdate).toBe(0);
  });

  test("a new poll while held is buffered and applied on resume", async () => {
    const [rows, setRows] = createSignal<MarketRow[]>(fixture());
    render(() => (
      <UIProvider>
        <BarRaceView rows={rows()} />
      </UIProvider>
    ));
    await waitFor(() => expect(captured.option).toBeTruthy());
    const callsBefore = captured.calls.length;

    fireEvent.click(screen.getByTestId("race-pause-toggle"));
    await waitFor(() => expect(screen.getByTestId("race-held")).toBeInTheDocument());
    setRows([row("ZZZ", { relativeVolume: 9 }), ...fixture()]);
    // Give effects a tick; held frame must not reach the chart.
    await new Promise((r) => setTimeout(r, 30));
    expect(captured.calls.length).toBe(callsBefore);
    expect(screen.getByTestId("race-bar-AAA")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("race-pause-toggle"));
    await waitFor(() =>
      expect(screen.getByTestId("race-bar-ZZZ")).toHaveTextContent("9.0×"),
    );
  });
});

describe("bar race tooltip escaping", () => {
  test("escapes the sector name (tooltip content is innerHTML)", () => {
    const frame = selectRaceFrame([row("AAA", { relativeVolume: 5, sector: `<img src=x onerror="alert(1)">` })], "relvol", 3);
    const option: any = buildBarRaceOption(frame, { animate: false, reducedMotion: false });
    const html = option.tooltip.formatter({ data: option.series[0].data[0] });
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img");
  });
});
