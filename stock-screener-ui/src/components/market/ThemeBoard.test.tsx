// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, screen, within } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import { contrastRatio, parseColor } from "@/utils/contrast";
import {
  NEGATIVE,
  POSITIVE,
  PRIMARY,
  TEXT,
  VIZ_BG,
  VIZ_DOWN,
  VIZ_MUTED,
  VIZ_PANEL,
  VIZ_TEXT,
  VIZ_UP,
} from "@/ui/palette";
import { marketTileColor } from "./marketTreemap";
import type { SectorGroupsPayload, SectorPeriod } from "@/types/sector";
import type { MarketRow } from "@/types/marketScreener";
import type { CurrencyCode } from "@/config/currency";
import { ThemeBoard, themeBarColor, themeBarTransform, themeExtent } from "./ThemeBoard";

const THEME_NAMES = [
  "AI Infrastructure",
  "Semiconductors",
  "Cloud Computing",
  "Electric Vehicles",
  "Renewable Energy",
  "Defence",
  "Banking",
  "Fintech",
  "Pharma",
  "Biotech",
  "FMCG",
  "Agri Inputs",
  "Metals",
  "Mining",
  "Oil and Gas",
  "Chemicals",
  "Textiles",
  "Autos",
  "Railways",
  "Logistics",
  "Construction",
  "Real Estate",
  "Power",
  "Telecom",
] as const;

const viewport = vi.hoisted(() => ({ narrow: false, reducedMotion: false }));
vi.stubGlobal("matchMedia", (query: string) => ({
  matches: query.includes("min-width: 900px")
    ? !viewport.narrow
    : query.includes("prefers-reduced-motion")
      ? viewport.reducedMotion
      : false,
  media: query,
  onchange: null,
  addListener: () => {},
  removeListener: () => {},
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: () => false,
}) as unknown as MediaQueryList);

interface Deferred<T> {
  promise: Promise<T>;
  resolve: (value: T) => void;
  reject: (reason: unknown) => void;
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

/** Flush only microtasks — no sleeps, so an out-of-order assertion is stable. */
async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
}

function setBoardMetrics(el: HTMLElement, scrollHeight: number, clientHeight: number, scrollTop = 0) {
  Object.defineProperty(el, "scrollHeight", { configurable: true, value: scrollHeight });
  Object.defineProperty(el, "clientHeight", { configurable: true, value: clientHeight });
  Object.defineProperty(el, "scrollTop", { configurable: true, writable: true, value: scrollTop });
}

/** Member tiles carry no decorative box/accent border: separation is the grid gap. */
function expectNoTileBorder(tile: HTMLElement): void {
  expect(tile.className.split(/\s+/).filter((name) => name.startsWith("border"))).toEqual([]);
  for (const property of ["border", "border-color", "border-left-color", "border-left-width"]) {
    expect(tile.style.getPropertyValue(property), property).toBe("");
  }
}

type GroupHandler = (params: {
  period?: string;
  classify?: string;
  market?: string;
}) => Promise<SectorGroupsPayload>;
type DetailHandler = (slug: string) => Promise<{
  theme: { slug: string; name: string; category: string | null; description: string; member_count: number };
  constituents: string[];
  members?: Array<{
    symbol: string;
    name?: string | null;
    price?: number | null;
    change?: number | null;
    relative_volume?: number | null;
    logoid?: string | null;
  }>;
}>;

const state = vi.hoisted(() => ({
  calls: [] as Array<{ classify?: string; period?: string; market?: string; signal?: AbortSignal }>,
  detailCalls: [] as Array<{ slug: string; signal?: AbortSignal }>,
  groupsHandler: null as GroupHandler | null,
  detailHandler: null as DetailHandler | null,
}));

vi.mock("@/api/sector", () => ({
  fetchSectorGroups: (params: { classify?: string; period?: string; market?: string; signal?: AbortSignal } = {}) => {
    state.calls.push({
      classify: params.classify,
      period: params.period,
      market: params.market,
      signal: params.signal,
    });
    return state.groupsHandler
      ? state.groupsHandler(params)
      : Promise.resolve(groupPayload((params.period as SectorPeriod) ?? "1D"));
  },
}));

vi.mock("@/api/rotation", () => ({
  fetchThemeDetail: (slug: string, signal?: AbortSignal) => {
    state.detailCalls.push({ slug, signal });
    return state.detailHandler ? state.detailHandler(slug) : Promise.resolve(detailPayload(slug));
  },
}));

function groupPayload(period: SectorPeriod = "1D", prefix = ""): SectorGroupsPayload {
  return {
    classify: "theme",
    period,
    market: "india",
    last_updated: "2026-11-28T00:00:00Z",
    groups: THEME_NAMES.map((name, index) => ({
      name: `${prefix}${name}`,
      change: Number(((index % 2 === 0 ? 1 : -1) * (0.5 + index * 0.1)).toFixed(2)),
      stock_count: 5 + index * 3,
      advances: 3 + index,
      declines: 2 + (index % 3),
      slug: `theme-${index + 1}`,
      near_high_pct: index === 0 ? 58 : index === 1 ? null : 40 + index,
      near_low_pct: index === 0 ? 0 : index === 1 ? null : index % 5,
      median_pos_52w: index === 0 ? 42 : index === 1 ? null : 30 + index,
    })) as SectorGroupsPayload["groups"],
  };
}

function detailPayload(slug: string) {
  return {
    theme: {
      slug,
      name: slug === "theme-1" ? THEME_NAMES[0] : slug,
      category: "Technology",
      description: "Test theme",
      member_count: 3,
    },
    constituents: ["AAA", "BBB", "CCC"],
  };
}

function memberRow(
  symbol: string,
  change: number | null,
  marketCapCr: number | null,
  relativeVolume: number | null,
): MarketRow {
  return {
    symbol,
    name: `${symbol} Full Name`,
    sector: "Technology",
    exchange: "NSE",
    close: 100,
    change,
    relativeVolume,
    marketCapCr,
    capTier: "mid",
    rsi: 50,
    adx: 20,
    sma20: null,
    sma50: null,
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
    fno: false,
    etf: false,
    volume: null,
    avgVolume: null,
    gap: null,
    atr: null,
    high: null,
    low: null,
    valueTraded: null,
    to52wHighPct: null,
    from52wLowPct: null,
    rangeVsAtr: null,
  };
}

const quotedRows = () => [
  memberRow("AAA", 3.35, 1000, 3),
  memberRow("BBB", -1.2, 500, null),
  memberRow("CCC", 0.5, 200, 1.4),
];

/** Snapshot row carrying 52W fields and a sector, for the no-fallback empty-state test. */
function rangeRow(
  symbol: string,
  sector: string,
  close: number | null,
  high52w: number | null,
  low52w: number | null,
  change = 1,
): MarketRow {
  return { ...memberRow(symbol, change, 100, 1), sector, close, high52w, low52w };
}

function renderBoard(
  onSymbolClick = vi.fn(),
  overallRows: MarketRow[] = [],
  rows: MarketRow[] = overallRows,
  currency?: CurrencyCode,
) {
  renderWithProviders(() => (
    <ThemeBoard
      rows={rows}
      overallRows={overallRows}
      onSymbolClick={onSymbolClick}
      currency={currency}
    />
  ));
  return onSymbolClick;
}

const periodSelect = () =>
  screen.getByTestId("theme-board-period").querySelector("select") as HTMLSelectElement;
const pctOf = (row: HTMLElement): number =>
  Number.parseFloat(row.textContent?.match(/[+-]?\d+\.\d+%/)?.[0] ?? "NaN");
/** The compositor-only scale a half-bar currently paints. */
const scaleOf = (bar: HTMLElement): number => {
  const match = /scaleX\(([-\d.]+)\)/.exec(bar.style.getPropertyValue("transform"));
  return match ? Number.parseFloat(match[1]!) : Number.NaN;
};

beforeEach(() => {
  viewport.narrow = false;
  viewport.reducedMotion = false;
  state.calls.length = 0;
  state.detailCalls.length = 0;
  state.groupsHandler = (params) =>
    Promise.resolve(
      groupPayload(
        (params.period as SectorPeriod) ?? "1D",
        params.period === "1W" ? "NEW " : "",
      ),
    );
  state.detailHandler = null;
});

afterEach(cleanup);

describe("ThemeBoard — sorted diverging bar chart", () => {
  test("renders 24 rows, every full name, sorted change, zero-centred green/red bars", async () => {
    renderBoard();
    await screen.findByTestId("theme-board");
    const rows = screen.getAllByTestId(/^theme-board-row-/);
    expect(rows).toHaveLength(24);

    // One shared grid template keeps every row's numeric columns aligned.
    for (const row of rows) {
      expect(row.className).toContain("grid");
      // Rows are content-height and never stretch: a short board stays
      // compact instead of tall rows with a large empty centre, and long
      // boards scroll inside the board region rather than spilling.
      expect(row.className).not.toContain("flex-1");
      expect(row.className).toContain("flex-shrink-0");
      expect(row.className).not.toContain("gap-2");
      expect(row.style.getPropertyValue("grid-template-columns")).toBe(
        "160px minmax(0,1fr) 56px 72px 112px",
      );
      const numeric = Array.from(row.children).slice(2);
      expect(numeric).toHaveLength(3);
      for (const cell of numeric) {
        expect(cell.className).toContain("min-w-0");
        expect(cell.className).toContain("text-right");
        expect(cell.className).toContain("tabular-nums");
      }
    }

    // Coverage / truncation proof: every full theme name is present in the DOM,
    // with no ellipsis style or truncate class on any label.
    for (const name of THEME_NAMES) {
      const index = THEME_NAMES.indexOf(name);
      const label = screen.getByTestId(`theme-board-name-theme-${index + 1}`);
      expect(label).toHaveTextContent(name);
      expect(label.className).not.toContain("truncate");
      expect(label.style.getPropertyValue("text-overflow")).not.toBe("ellipsis");
    }

    const breadth = screen.getByTestId("theme-board-breadth-theme-1");
    expect(breadth).toHaveTextContent("H 58% · L 0%");
    expect(breadth).toHaveAttribute("title", "median 42% of 52W range");
    expect(screen.getByTestId("theme-board-row-theme-1").getAttribute("title")).toContain(
      "58% near 52W high · 0% near 52W low",
    );
    expect(screen.getByTestId("theme-board-breadth-theme-2")).toHaveTextContent("52W n/a");
    expect(screen.getByTestId("theme-board-breadth-theme-2")).not.toHaveTextContent("H —");
    expect(screen.getByTestId("theme-board-breadth-theme-2")).toHaveAttribute(
      "title",
      "median — of 52W range",
    );
    expect(screen.getByTestId("theme-board-row-theme-2").getAttribute("title")).toContain("52W n/a");
    expect(screen.getByTestId("theme-board-legend")).toHaveTextContent(
      "H/L = % within 5% of 52W high / 10% of 52W low",
    );
    expect(rows.every((row) => !row.className.includes("overflow-x"))).toBe(true);

    const changes = rows.map((row) => pctOf(row as HTMLElement));
    expect(changes).toHaveLength(24);
    expect(changes).toEqual([...changes].sort((a, b) => b - a));

    const up = screen.getByTestId("theme-board-bar-positive-theme-1");
    const down = screen.getByTestId("theme-board-bar-negative-theme-2");
    expect(scaleOf(up)).toBeGreaterThan(0);
    expect(scaleOf(up)).toBeLessThan(1);
    expect(scaleOf(down)).toBeGreaterThan(0);
    expect(scaleOf(down)).toBeLessThan(1);
    // Only the signed half paints: the opposite half stays collapsed.
    expect(scaleOf(screen.getByTestId("theme-board-bar-negative-theme-1"))).toBe(0);
    expect(scaleOf(screen.getByTestId("theme-board-bar-positive-theme-2"))).toBe(0);
    // Length stays linear in |change|: the 2.8% extreme fills its half-track.
    expect(scaleOf(screen.getByTestId("theme-board-bar-negative-theme-24"))).toBe(1);
    expect(scaleOf(up)).toBeCloseTo(0.5 / 2.8, 2);

    const upRgb = parseColor(up.style.getPropertyValue("background-color"));
    const downRgb = parseColor(down.style.getPropertyValue("background-color"));
    expect(upRgb.g, `gain ${JSON.stringify(upRgb)} must read green`).toBeGreaterThan(upRgb.r);
    expect(downRgb.r, `loss ${JSON.stringify(downRgb)} must read red`).toBeGreaterThan(downRgb.g);

    expect(rows[0]!.getAttribute("title")).toContain("advances");
    expect(rows[0]!.getAttribute("title")).toContain("declines");
    expect(screen.getByTestId("theme-board-legend-text")).toHaveTextContent("loss ← 0 → gain");
    expect(screen.getByTestId("theme-board-asof")).toHaveTextContent("as of 05:30");
  });

  test("a theme with no change prints a dash, not a fabricated 0.00%", async () => {
    state.groupsHandler = () =>
      Promise.resolve({
        ...groupPayload(),
        groups: groupPayload().groups.map((group, index) =>
          index === 0
            ? {
                ...group,
                name: "No Change Theme",
                slug: "no-change",
                change: null as unknown as number,
              }
            : index === 1
              ? { ...group, name: "Flat Theme", slug: "flat", change: 0 }
              : group,
        ),
      });
    renderBoard();
    await screen.findByTestId("theme-board");

    const missing = screen.getByTestId("theme-board-row-no-change");
    expect(missing).toHaveTextContent("—");
    expect(missing.textContent).not.toContain("0.00%");
    expect(missing.getAttribute("title")).toContain("No Change Theme · —");
    const bar = screen.getByTestId("theme-board-bar-negative-no-change");
    expect(scaleOf(bar)).toBe(0);
    expect(scaleOf(screen.getByTestId("theme-board-bar-positive-no-change"))).toBe(0);
    expect(screen.getByTestId("theme-board-row-flat")).toHaveTextContent("0.00%");

    fireEvent.click(missing);
    expect(await screen.findByTestId("theme-board-detail-change")).toHaveTextContent("—");
  });

  test("changing the period refetches with the new period and renders its payload", async () => {
    renderBoard();
    await screen.findByTestId("theme-board");
    expect(state.calls[0]).toMatchObject({ classify: "theme", period: "1D" });

    fireEvent.input(periodSelect(), { target: { value: "1W" } });
    await vi.waitFor(() => expect(state.calls[1]?.period).toBe("1W"));
    expect(periodSelect().value).toBe("1W");
    expect(screen.getByTestId("theme-board-name-theme-1")).toHaveTextContent("NEW AI Infrastructure");
    expect(state.calls).toHaveLength(2);
  });

  test("a period switch with rows on screen keeps the board mounted and retargets on arrival", async () => {
    const pending = deferred<SectorGroupsPayload>();
    state.groupsHandler = (params) =>
      params.period === "1W" ? pending.promise : Promise.resolve(groupPayload("1D"));
    renderBoard();
    await screen.findByTestId("theme-board");
    const board = screen.getByTestId("theme-board");
    expect(screen.queryByTestId("theme-board-loading")).not.toBeInTheDocument();
    expect(screen.getByTestId("theme-board-board-region")).toHaveAttribute("aria-busy", "false");

    fireEvent.input(periodSelect(), { target: { value: "1W" } });
    await vi.waitFor(() => expect(state.calls.at(-1)?.period).toBe("1W"));

    // Refetch in flight: no skeleton, the same board node, stale rows kept.
    expect(screen.queryByTestId("theme-board-loading")).not.toBeInTheDocument();
    expect(screen.getByTestId("theme-board")).toBe(board);
    expect(screen.getByTestId("theme-board-board-region")).toHaveAttribute("aria-busy", "true");
    expect(screen.getByTestId("theme-board-legend")).toBeInTheDocument();
    expect(screen.getByTestId("theme-board-count")).toHaveTextContent("24 themes");
    expect(screen.getByTestId("theme-board-name-theme-1")).toHaveTextContent("AI Infrastructure");

    pending.resolve(groupPayload("1W", "NEW "));
    await vi.waitFor(() =>
      expect(screen.getByTestId("theme-board-name-theme-1")).toHaveTextContent(
        "NEW AI Infrastructure",
      ),
    );
    expect(screen.getByTestId("theme-board")).toBe(board);
    expect(screen.getByTestId("theme-board-board-region")).toHaveAttribute("aria-busy", "false");
  });

  test("detail renders one member tile per quoted member, sorted by change with sign-correct text and rel vol", async () => {
    renderBoard(vi.fn(), quotedRows());
    await screen.findByTestId("theme-board");
    fireEvent.click(screen.getByTestId("theme-board-row-theme-1"));

    expect(await screen.findByTestId("theme-board-detail")).toBeInTheDocument();
    expect(screen.getByTestId("theme-board-detail-name")).toHaveTextContent("AI Infrastructure");
    expect(screen.getByTestId("theme-board-detail-count")).toHaveTextContent("3 members");
    // One canonical as-of per frame: the toolbar stamp only. The detail
    // repeats no second stamp (same or different) beside it.
    expect(screen.queryByTestId("theme-board-detail-asof")).not.toBeInTheDocument();
    expect(screen.getAllByTestId(/asof/)).toHaveLength(1);
    expect(screen.getByTestId("theme-board-asof")).toHaveTextContent("as of 05:30");
    expect(screen.getByTestId("theme-board-detail-breadth")).toHaveTextContent(
      "58% near high · 0% near low · median 42% of range",
    );
    const tiles = screen.getAllByTestId(/^theme-board-member-[A-Z]/);
    expect(tiles).toHaveLength(3);
    expect(tiles.map((tile) => tile.getAttribute("data-testid"))).toEqual([
      "theme-board-member-AAA",
      "theme-board-member-CCC",
      "theme-board-member-BBB",
    ]);

    const aaa = screen.getByTestId("theme-board-member-AAA");
    expect(aaa).toHaveTextContent("AAA");
    expect(aaa).toHaveTextContent("+3.35%");
    expect(aaa).toHaveTextContent("3.0×");
    expect(aaa.getAttribute("title")).toContain("AAA Full Name");
    expect(aaa.getAttribute("title")).toContain("AI Infrastructure");
    expect(aaa.getAttribute("title")).toContain("rel vol 3.0×");
    // Two rows: avatar + symbol text on row 1 alone, mono numbers on row 2,
    // so the numbers can never starve the symbol of width again.
    expect(aaa.tagName).toBe("BUTTON");
    const aaaLabel = screen.getByTestId("theme-board-member-label-AAA");
    expect(aaaLabel.className).toContain("flex");
    expect(aaaLabel.className).toContain("flex-col");
    expect(aaaLabel.className).not.toContain("grid");
    expect(aaaLabel.style.getPropertyValue("grid-template-columns")).toBe("");
    expect(aaaLabel.children).toHaveLength(2);
    const [aaaRow1, aaaRow2] = Array.from(aaaLabel.children);
    expect(aaaRow1!.className).toContain("items-center");
    expect(aaaRow1!.querySelectorAll("span")).toHaveLength(0);
    expect(aaaRow1!.textContent).toBe("AAA");
    expect(aaaRow2!.textContent).toBe("+3.35%3.0×");
    const aaaAvatar = aaa.querySelector('[data-testid="symbol-avatar"]');
    expect(aaaAvatar).not.toBeNull();
    expect(aaaAvatar!.getAttribute("title")).toBe("AAA");
    const aaaImg = aaa.querySelector("img");
    expect(aaaImg?.getAttribute("src")).toContain("/api/logos/symbol/AAA");
    const aaaSymbol = screen.getByTestId("theme-board-member-symbol-AAA");
    expect(aaaSymbol).toHaveTextContent("AAA");
    // Single activation path: the tile is the only interactive element; the
    // symbol is presentation text inside it.
    expect(aaa.querySelectorAll("button, a")).toHaveLength(0);
    expect(aaaSymbol.closest("button")).toBe(aaa);
    const aaaNumbers = Array.from(aaaLabel.querySelectorAll("span"));
    expect(aaaNumbers).toHaveLength(2);
    expect(aaaNumbers[0]).toHaveTextContent(/^\+3\.35%$/);
    expect(aaaNumbers[1]).toHaveTextContent(/^3\.0×$/);
    for (const numeric of aaaNumbers) {
      expect(numeric.className).toContain("text-right");
      expect(numeric.className).toContain("tabular-nums");
      expect(numeric.className).toContain("font-mono");
    }

    // Neutral surface, no fill and no scrim: the signed text carries the value
    // in tones that clear 4.5:1, and the tile draws no decorative border.
    expect(aaa.style.getPropertyValue("background-color")).toBe(VIZ_PANEL);
    expectNoTileBorder(aaa);
    expect(aaaLabel.style.getPropertyValue("background-color")).toBe("");
    expect(parseColor(aaaNumbers[0]!.style.color)).toEqual(parseColor(POSITIVE));
    expect(parseColor(aaaNumbers[1]!.style.color)).toEqual(parseColor(VIZ_MUTED));

    const bbb = screen.getByTestId("theme-board-member-BBB");
    // Missing rel vol is spelled out in the tile itself, not as a bare dash
    // that only the footnote explains.
    expect(bbb).toHaveTextContent("no rel vol");
    expect(bbb.getAttribute("title")).toContain("rel vol n/a");
    // Direction and magnitude are double-encoded in the signed text: + green,
    // − red, no-change dash neutral.
    const bbbChange = screen
      .getByTestId("theme-board-member-label-BBB")
      .querySelectorAll("span")[0]!;
    expect(parseColor(bbbChange.style.color)).toEqual(parseColor(NEGATIVE));
    expectNoTileBorder(bbb);
    // The ramp legend lives only in the board footer; tiles are borderless
    // neutral surfaces, so a second ramp swatch here would duplicate it and
    // imply a tile fill that no longer exists.
    expect(screen.queryByTestId("theme-board-member-scale-note")).not.toBeInTheDocument();
    expect(screen.getByTestId("theme-board-relvol-note")).toHaveTextContent("× = rel vol");
    const tilesBox = screen.getByTestId("theme-board-member-tiles");
    expect(tilesBox.className).toContain("grid");
    expect(tilesBox.className).toContain("grid-cols-2");
    expect(tilesBox.className).not.toContain("max-h-");
    expect(tilesBox.className).not.toContain("overflow-auto");
    expect(tilesBox.style.getPropertyValue("grid-auto-rows")).toBe("minmax(60px, auto)");
    const scroll = screen.getByTestId("theme-board-member-scroll");
    expect(scroll.className).toContain("overflow-auto");
    expect(scroll.className).not.toContain("max-h-");
    expect(state.detailCalls[0]?.slug).toBe("theme-1");
    expect(screen.queryByTestId("theme-board-no-quote")).not.toBeInTheDocument();
  });

  test("member tile text clears 4.5:1 on the neutral surface for representative changes", async () => {
    // No text sits on the ramp any more (the accent is gone), so contrast
    // must hold on VIZ_PANEL for every representative change, saturated or not.
    for (const change of [-3, -1.4, -0.5, 0, 0.5, 1.4, 3]) {
      expect(themeBarColor(change, 3)).toBeTruthy();
      const tone = change > 0 ? POSITIVE : change < 0 ? NEGATIVE : VIZ_TEXT;
      expect(contrastRatio(tone, VIZ_PANEL), `tone for ${change}`).toBeGreaterThanOrEqual(4.5);
      // The symbol renders fin-text; rel vol renders VIZ_MUTED.
      expect(contrastRatio(TEXT, VIZ_PANEL)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(VIZ_MUTED, VIZ_PANEL)).toBeGreaterThanOrEqual(4.5);
    }

    renderBoard(vi.fn(), quotedRows());
    await screen.findByTestId("theme-board");
    fireEvent.click(screen.getByTestId("theme-board-row-theme-1"));
    await screen.findByTestId("theme-board-member-heatmap");

    const cases: Array<[string, string]> = [
      ["AAA", POSITIVE],
      ["CCC", POSITIVE],
      ["BBB", NEGATIVE],
    ];
    for (const [symbol, tone] of cases) {
      const tile = screen.getByTestId(`theme-board-member-${symbol}`);
      const bg = tile.style.getPropertyValue("background-color");
      expect(bg).toBe(VIZ_PANEL);
      expectNoTileBorder(tile);
      const symbolText = screen.getByTestId(`theme-board-member-symbol-${symbol}`);
      expect(symbolText.className).toContain("text-fin-text");
      expect(contrastRatio(TEXT, bg)).toBeGreaterThanOrEqual(4.5);
      const numbers = Array.from(
        screen.getByTestId(`theme-board-member-label-${symbol}`).querySelectorAll("span"),
      );
      expect(numbers).toHaveLength(2);
      expect(parseColor(numbers[0]!.style.color)).toEqual(parseColor(tone));
      expect(contrastRatio(numbers[0]!.style.color, bg)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(numbers[1]!.style.color, bg)).toBeGreaterThanOrEqual(4.5);
    }
  });

  test("an 8-char symbol keeps the whole first row to itself (OPTIEMUS)", async () => {
    state.detailHandler = () =>
      Promise.resolve({ ...detailPayload("theme-1"), constituents: ["OPTIEMUS"] });
    renderBoard(vi.fn(), [memberRow("OPTIEMUS", -1.8, 900, 12.5)]);
    await screen.findByTestId("theme-board");
    fireEvent.click(screen.getByTestId("theme-board-row-theme-1"));

    const tile = await screen.findByTestId("theme-board-member-OPTIEMUS");
    expect(tile.style.getPropertyValue("background-color")).toBe(VIZ_PANEL);
    expectNoTileBorder(tile);
    expect(tile.getAttribute("title")).toContain("(OPTIEMUS)");
    const label = screen.getByTestId("theme-board-member-label-OPTIEMUS");
    expect(label.children).toHaveLength(2);
    const [row1, row2] = Array.from(label.children);
    // Row 1 is avatar + symbol only: the numbers physically cannot take its width.
    expect(row1!.textContent).toBe("OPTIEMUS");
    expect(row1!.querySelectorAll("span")).toHaveLength(0);
    expect(screen.getByTestId("theme-board-member-symbol-OPTIEMUS")).toHaveTextContent("OPTIEMUS");
    const symbolWrap = screen
      .getByTestId("theme-board-member-symbol-OPTIEMUS")
      .parentElement!.parentElement!.parentElement!;
    expect(symbolWrap.className).toContain("min-w-0");
    expect(symbolWrap.className).toContain("flex-1");
    expect(symbolWrap.getAttribute("title")).toBe("OPTIEMUS");
    expect(row2!.textContent).toBe("-1.80%12.5×");
  });

  test("detail breadth reads 52W n/a when both 52W sides are null", async () => {
    renderBoard();
    await screen.findByTestId("theme-board");
    fireEvent.click(screen.getByTestId("theme-board-row-theme-2"));
    await screen.findByTestId("theme-board-detail");
    const breadth = screen.getByTestId("theme-board-detail-breadth");
    expect(breadth).toHaveTextContent("52W n/a");
    expect(breadth).not.toHaveTextContent("H —");
    expect(breadth).not.toHaveTextContent("NaN");
  });

  test("the whole member tile forwards the symbol to onSymbolClick exactly once per click", async () => {
    const onSymbolClick = renderBoard(vi.fn(), quotedRows());
    await screen.findByTestId("theme-board");
    fireEvent.click(screen.getByTestId("theme-board-row-theme-1"));
    const tile = await screen.findByTestId("theme-board-member-AAA");
    // One interactive element for the whole card: a native button.
    expect(tile.tagName).toBe("BUTTON");
    expect(tile.getAttribute("type")).toBe("button");

    // A non-symbol part of the card (the signed change text) opens the chart.
    const change = screen
      .getByTestId("theme-board-member-label-AAA")
      .querySelectorAll("span")[0]!;
    fireEvent.click(change);
    expect(onSymbolClick).toHaveBeenCalledTimes(1);
    expect(onSymbolClick).toHaveBeenLastCalledWith("AAA");

    // The symbol is presentation text inside the same button, never a second
    // control, so clicking it cannot fire twice.
    fireEvent.click(screen.getByTestId("theme-board-member-symbol-AAA"));
    expect(onSymbolClick).toHaveBeenCalledTimes(2);
    expect(onSymbolClick).toHaveBeenLastCalledWith("AAA");
  });

  test("the member tile is keyboard operable as a native button", async () => {
    const onSymbolClick = renderBoard(vi.fn(), quotedRows());
    await screen.findByTestId("theme-board");
    fireEvent.click(screen.getByTestId("theme-board-row-theme-1"));
    const tile = await screen.findByTestId("theme-board-member-AAA");

    tile.focus();
    expect(tile).toHaveFocus();
    expect(tile.tagName).toBe("BUTTON");
    expect(tile).toHaveAttribute("type", "button");
    // Native tab order: no explicit tabindex and no role override.
    expect(tile).not.toHaveAttribute("tabindex");
    expect(tile).not.toHaveAttribute("role");
    // Native <button>: the browser turns Enter/Space into a click, so there is
    // deliberately no JS key handler that could fire the action twice.
    // (user-event is banned by the no-react guard; happy-dom has no default
    // keyboard action, so the platform's click is what we can assert here.)
    fireEvent.keyDown(tile, { key: "Enter" });
    fireEvent.keyDown(tile, { key: " " });
    expect(onSymbolClick).not.toHaveBeenCalled();
    fireEvent.click(tile);
    expect(onSymbolClick).toHaveBeenCalledTimes(1);
    expect(onSymbolClick).toHaveBeenLastCalledWith("AAA");
  });

  test("member tile puts avatar and symbol text on row 1, numbers on row 2, with no nested interactives", async () => {
    const onSymbolClick = renderBoard(vi.fn(), quotedRows());
    await screen.findByTestId("theme-board");
    fireEvent.click(screen.getByTestId("theme-board-row-theme-1"));
    const tile = await screen.findByTestId("theme-board-member-BBB");
    expect(tile.tagName).toBe("BUTTON");
    expect(tile.querySelector("img")?.getAttribute("src")).toContain("/api/logos/symbol/BBB");
    expect(tile.querySelector('[data-testid="symbol-avatar"]')?.getAttribute("title")).toBe("BBB");
    const symbolText = screen.getByTestId("theme-board-member-symbol-BBB");
    expect(symbolText.tagName).not.toBe("BUTTON");
    expect(symbolText).toHaveTextContent("BBB");
    const label = screen.getByTestId("theme-board-member-label-BBB");
    expect(label.children).toHaveLength(2);
    const [row1, row2] = Array.from(label.children);
    expect(row1!.contains(symbolText)).toBe(true);
    expect(row2!.contains(symbolText)).toBe(false);
    expect(row2!.textContent).toBe("-1.20%no rel vol");
    // No nested controls, no stray anchor/chart/options affordance: the tile
    // button is the only interactive element and owns every hit area.
    expect(tile.querySelectorAll("button, a")).toHaveLength(0);
    expect(tile.querySelector("button button")).toBeNull();
    expect(tile).toHaveTextContent("-1.20%");
    expect(tile).toHaveTextContent("no rel vol");
    fireEvent.click(symbolText);
    expect(onSymbolClick).toHaveBeenCalledTimes(1);
    expect(onSymbolClick).toHaveBeenCalledWith("BBB");
  });

  test("member logos prefer a stored logoid and fall back to the symbol endpoint; theme rows carry no avatar", async () => {
    state.detailHandler = () =>
      Promise.resolve({ ...detailPayload("theme-1"), constituents: ["AAA", "BBB"] });
    renderBoard(vi.fn(), [
      { ...memberRow("AAA", 1, 100, 1), logoid: "aaa-co" },
      { ...memberRow("BBB", 2, 100, 1), logoid: null },
    ]);
    await screen.findByTestId("theme-board");
    // Board rows are theme aggregates with no single symbol: no fake logo.
    expect(document.querySelector('[data-testid="symbol-avatar"]')).toBeNull();

    fireEvent.click(screen.getByTestId("theme-board-row-theme-1"));
    const aaa = await screen.findByTestId("theme-board-member-AAA");
    const aaaImg = aaa.querySelector("img");
    expect(aaaImg?.getAttribute("src")).toContain("/api/logos/aaa-co.svg");
    expect(aaaImg?.getAttribute("src")).not.toContain("/api/logos/symbol/");
    expect(aaaImg?.getAttribute("width")).toBe("18");
    expect(aaa.querySelector('[data-testid="symbol-avatar"]')?.getAttribute("title")).toBe("AAA");
    const bbb = screen.getByTestId("theme-board-member-BBB");
    expect(bbb.querySelector("img")?.getAttribute("src")).toContain("/api/logos/symbol/BBB.svg");
  });

  test("a prefixed raw member symbol displays bare but reaches the click handler unchanged", async () => {
    state.detailHandler = () =>
      Promise.resolve({ ...detailPayload("theme-1"), constituents: ["NSE:RELIANCE"] });
    const onSymbolClick = renderBoard(vi.fn(), [memberRow("NSE:RELIANCE", 2, 1000, 2)]);
    await screen.findByTestId("theme-board");
    fireEvent.click(screen.getByTestId("theme-board-row-theme-1"));

    const tile = await screen.findByTestId("theme-board-member-NSE:RELIANCE");
    expect(tile.textContent).toContain("RELIANCE");
    expect(tile.textContent).not.toContain("NSE:RELIANCE");
    expect(tile.getAttribute("title") ?? "").toContain("(RELIANCE)");
    expect(tile).toHaveAccessibleName(/RELIANCE/);
    expect(screen.getByTestId("theme-board-member-symbol-NSE:RELIANCE")).toHaveTextContent(
      "RELIANCE",
    );
    // The logo lookup strips the exchange prefix too, not just the label.
    const img = tile.querySelector("img");
    expect(img?.getAttribute("src")).toContain("/api/logos/symbol/RELIANCE.svg");
    expect(img?.getAttribute("src")).not.toContain("NSE");

    fireEvent.click(screen.getByTestId("theme-board-member-symbol-NSE:RELIANCE"));
    expect(onSymbolClick).toHaveBeenCalledTimes(1);
    expect(onSymbolClick).toHaveBeenCalledWith("NSE:RELIANCE");
  });

  test("closing the detail returns to the chart without refetching", async () => {
    renderBoard();
    await screen.findByTestId("theme-board");
    fireEvent.click(screen.getByTestId("theme-board-row-theme-1"));
    await screen.findByTestId("theme-board-detail");
    fireEvent.click(screen.getByTestId("theme-board-detail-close"));
    expect(await screen.findByTestId("theme-board")).toBeInTheDocument();
    expect(screen.queryByTestId("theme-board-detail")).not.toBeInTheDocument();
    expect(state.calls).toHaveLength(1);
  });

  test("an error shows fixed human copy (never the raw upstream string) and retry recovers the chart", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    state.groupsHandler = () => Promise.reject(new Error("theme feed down at upstream.internal:8765"));
    renderBoard();
    const error = await screen.findByTestId("theme-board-error");
    expect(error).toHaveTextContent("Themes could not be loaded. Try again.");
    expect(error.textContent).not.toContain("upstream.internal");
    expect(error.textContent).not.toContain("theme feed down");
    // The raw detail is logged for diagnosis, not rendered.
    expect(errSpy).toHaveBeenCalled();
    expect(screen.queryByTestId("theme-board-count")).not.toBeInTheDocument();
    expect(screen.queryByTestId("theme-board-asof")).not.toBeInTheDocument();
    expect(screen.queryByTestId("theme-board-legend")).not.toBeInTheDocument();

    errSpy.mockClear();
    state.groupsHandler = () => Promise.resolve(groupPayload());
    fireEvent.click(screen.getByTestId("theme-board-retry"));
    expect(await screen.findByTestId("theme-board")).toBeInTheDocument();
    expect(screen.queryByTestId("theme-board-error")).not.toBeInTheDocument();
    expect(screen.getByTestId("theme-board-count")).toBeInTheDocument();
    errSpy.mockRestore();
  });

  test("a detail failure shows fixed human copy instead of the raw error", async () => {
    const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    state.detailHandler = () => Promise.reject(new Error("rotation exploded internally"));
    renderBoard(vi.fn(), quotedRows());
    await screen.findByTestId("theme-board");
    fireEvent.click(screen.getByTestId("theme-board-row-theme-1"));
    const error = await screen.findByTestId("theme-board-detail-error");
    expect(error).toHaveTextContent("Theme details could not be loaded. Try again.");
    expect(error.textContent).not.toContain("rotation exploded");
    expect(errSpy).toHaveBeenCalled();
    errSpy.mockRestore();
  });

  test("loading shows a visible label and suppresses count, as-of and legend", async () => {
    const pending = deferred<SectorGroupsPayload>();
    state.groupsHandler = () => pending.promise;
    renderBoard();
    const loading = screen.getByTestId("theme-board-loading");
    expect(screen.getByTestId("theme-board-loading-label")).toHaveTextContent("Loading themes...");
    expect(loading).toHaveTextContent("Loading themes");
    expect(screen.queryByTestId("theme-board-count")).not.toBeInTheDocument();
    expect(screen.queryByTestId("theme-board-asof")).not.toBeInTheDocument();
    expect(screen.queryByTestId("theme-board-legend")).not.toBeInTheDocument();
    pending.resolve(groupPayload());
    await flush();
    expect(screen.getByTestId("theme-board-count")).toHaveTextContent("24 themes");
    expect(screen.getByTestId("theme-board-asof")).toBeInTheDocument();
    expect(screen.getByTestId("theme-board-legend")).toBeInTheDocument();
  });

  test("a single theme reads '1 theme', never '1 themes'", async () => {
    state.groupsHandler = () =>
      Promise.resolve({ ...groupPayload(), groups: groupPayload().groups.slice(0, 1) });
    renderBoard();
    await screen.findByTestId("theme-board");
    expect(screen.getByTestId("theme-board-count")).toHaveTextContent("1 theme");
    expect(screen.getByTestId("theme-board-count").textContent).not.toContain("1 themes");
  });

  test("a late response from an older period never overwrites the newer one", async () => {
    const slow = deferred<SectorGroupsPayload>();
    const fast = deferred<SectorGroupsPayload>();
    state.groupsHandler = (params) => (params.period === "1D" ? slow.promise : fast.promise);
    renderBoard();
    await vi.waitFor(() => expect(state.calls).toHaveLength(1));
    expect(screen.getByTestId("theme-board-loading")).toBeInTheDocument();

    fireEvent.input(periodSelect(), { target: { value: "1W" } });
    await vi.waitFor(() => expect(state.calls).toHaveLength(2));
    expect(state.calls[0]!.signal!.aborted).toBe(true);

    fast.resolve(groupPayload("1W", "NEW "));
    await vi.waitFor(() =>
      expect(screen.getByTestId("theme-board-name-theme-1")).toHaveTextContent("NEW AI Infrastructure"),
    );
    slow.resolve(groupPayload("1D", "OLD "));
    await flush();

    expect(screen.getByTestId("theme-board-name-theme-1")).toHaveTextContent("NEW AI Infrastructure");
    expect(screen.queryByText("OLD AI Infrastructure")).not.toBeInTheDocument();
  });

  test("an in-flight request is aborted on unmount", async () => {
    const pending = deferred<SectorGroupsPayload>();
    state.groupsHandler = () => pending.promise;
    renderBoard();
    await vi.waitFor(() => expect(state.calls).toHaveLength(1));
    cleanup();
    expect(state.calls[0]!.signal!.aborted).toBe(true);
    pending.resolve(groupPayload());
    await flush();
    expect(screen.queryByTestId("theme-board")).not.toBeInTheDocument();
  });

  test("shows a visible skeleton list while loading and an explicit empty state", async () => {
    const pending = deferred<SectorGroupsPayload>();
    state.groupsHandler = () => pending.promise;
    renderBoard();
    const skeleton = screen.getByTestId("theme-board-loading");
    // Visible loading label + 12 skeleton rows.
    expect(screen.getByTestId("theme-board-loading-label")).toHaveTextContent("Loading themes...");
    expect(skeleton.children.length).toBe(13);
    cleanup();

    state.groupsHandler = () => Promise.resolve({ ...groupPayload(), groups: [] });
    renderBoard();
    expect(await screen.findByTestId("theme-board-empty")).toHaveTextContent("No themes");
  });

  test("groups without a slug render non-clickable rows that never fetch detail", async () => {
    const base = groupPayload().groups[0]!;
    const nullSlug = { ...base, name: "Null Slug Theme", stock_count: 20, slug: null };
    const { slug: _omitted, ...absentSlug } = {
      ...base,
      name: "Absent Slug Theme",
      stock_count: 10,
    };
    state.groupsHandler = () =>
      Promise.resolve({ ...groupPayload(), groups: [nullSlug, absentSlug] });

    renderBoard();
    await screen.findByTestId("theme-board");
    const rows = ["no-slug-0", "no-slug-1"].map((key) =>
      screen.getByTestId(`theme-board-row-${key}`),
    );
    // Both changes tie, so name ordering puts "Absent" first.
    expect(rows[0]).toHaveTextContent("Absent Slug Theme");
    expect(rows[1]).toHaveTextContent("Null Slug Theme");

    for (const row of rows) {
      expect(row.tagName).toBe("DIV");
      expect(row).not.toHaveAttribute("role");
      expect(row).not.toHaveAttribute("tabindex");
      expect(row).not.toHaveAttribute("aria-label");
      expect(row.className).toContain("cursor-default");
      expect(row.className).not.toContain("cursor-pointer");
      fireEvent.click(row);
    }

    expect(state.detailCalls).toHaveLength(0);
    expect(screen.queryByTestId("theme-board-detail")).not.toBeInTheDocument();
  });

  test("member heatmap appears once a delayed theme-detail response resolves", async () => {
    const detail = deferred<ReturnType<typeof detailPayload>>();
    state.detailHandler = () => detail.promise;
    renderBoard(vi.fn(), quotedRows());
    await screen.findByTestId("theme-board");
    fireEvent.click(screen.getByTestId("theme-board-row-theme-1"));
    expect(await screen.findByTestId("theme-board-detail-loading")).toBeInTheDocument();

    detail.resolve(detailPayload("theme-1"));
    const heatmap = await screen.findByTestId("theme-board-member-heatmap");
    expect(heatmap).toBeInTheDocument();
    expect(screen.getAllByTestId(/^theme-board-member-[A-Z]/)).toHaveLength(3);
    expect(screen.queryByTestId("theme-board-detail-loading")).not.toBeInTheDocument();
  });

  test("member tiles are borderless and sign-coded: +1.4% green text, -1.4% red, ~0 neutral", async () => {
    state.detailHandler = () =>
      Promise.resolve({
        ...detailPayload("theme-1"),
        constituents: ["UP", "DOWN", "FLAT"],
      });
    renderBoard(vi.fn(), [
      memberRow("UP", 1.4, 100, 1),
      memberRow("DOWN", -1.4, 100, 1),
      memberRow("FLAT", 0, 100, 1),
    ]);
    await screen.findByTestId("theme-board");
    fireEvent.click(screen.getByTestId("theme-board-row-theme-1"));
    await screen.findByTestId("theme-board-member-heatmap");

    const toneOf = (symbol: string) => {
      const tile = screen.getByTestId(`theme-board-member-${symbol}`);
      expectNoTileBorder(tile);
      return parseColor(
        screen
          .getByTestId(`theme-board-member-label-${symbol}`)
          .querySelectorAll("span")[0]!.style.color,
      );
    };
    expect(screen.getByTestId("theme-board-member-UP").style.getPropertyValue("background-color")).toBe(VIZ_PANEL);
    const up = toneOf("UP");
    const down = toneOf("DOWN");
    const flat = toneOf("FLAT");
    expect(up).toEqual(parseColor(POSITIVE));
    expect(down).toEqual(parseColor(NEGATIVE));
    expect(flat).toEqual(parseColor(VIZ_TEXT));
    expect(up.g).toBeGreaterThan(up.r);
    expect(down.r).toBeGreaterThan(down.g);
    expect(Math.abs(flat.r - flat.g)).toBeLessThan(12);
    expect(screen.queryByTestId("theme-board-member-scale-note")).not.toBeInTheDocument();
  });

  test("sqrt red-green ramp keeps small gains green beside a 15% extreme", () => {
    // The ramp now lives only on the bar board; the tile no longer draws it.
    const rgb = (change: number) => parseColor(themeBarColor(change, 15));
    const up = rgb(1.4);
    const small = rgb(0.5);
    const down = rgb(-0.8);
    const flat = rgb(0);
    expect(up.g).toBeGreaterThan(up.r);
    expect(small.g).toBeGreaterThan(small.r);
    expect(small.r).toBeLessThan(small.g);
    expect(down.r).toBeGreaterThan(down.g);
    expect(Math.abs(flat.r - flat.g)).toBeLessThan(12);
    expect(rgb(15)).toEqual(parseColor(marketTileColor(15, -15, 15)));
  });

  test("desktop member grid is uniform two columns with aligned label cells", async () => {
    const symbols = Array.from({ length: 13 }, (_, index) => `M${String(index).padStart(2, "0")}`);
    state.detailHandler = () =>
      Promise.resolve({ ...detailPayload("theme-1"), constituents: symbols });
    renderBoard(
      vi.fn(),
      symbols.map((symbol, index) => memberRow(symbol, index - 6, 10 * (index + 1), 1)),
    );
    await screen.findByTestId("theme-board");
    fireEvent.click(screen.getByTestId("theme-board-row-theme-1"));

    expect(await screen.findByTestId("theme-board-member-heatmap")).toBeInTheDocument();
    const tiles = screen.getAllByTestId(/^theme-board-member-[A-Z]/);
    expect(tiles).toHaveLength(13);
    const grid = screen.getByTestId("theme-board-member-tiles");
    expect(grid.className).toContain("grid-cols-2");
    expect(grid.className).not.toContain("grid-cols-3");
    expect(grid.className).not.toContain("max-h-");
    expect(grid.className).not.toContain("overflow-auto");
    expect(grid.style.getPropertyValue("grid-auto-rows")).toContain("60px");
    expect(tiles.every((tile) => tile.style.getPropertyValue("grid-column") === "")).toBe(true);
    const labels = screen.getAllByTestId(/^theme-board-member-label-/);
    expect(labels).toHaveLength(13);
    for (const label of labels) {
      expect(label.className).toContain("flex");
      expect(label.className).toContain("flex-col");
      expect(label.className).toContain("min-w-0");
      expect(label.className).not.toContain("grid");
      expect(label.style.getPropertyValue("grid-template-columns")).toBe("");
      // Row 1: avatar + symbol text alone. Row 2: the two mono numbers.
      expect(label.children).toHaveLength(2);
      const [row1, row2] = Array.from(label.children);
      expect(row1!.className).toContain("items-center");
      expect(row1!.querySelector("img")).not.toBeNull();
      expect(row1!.querySelectorAll("button, a")).toHaveLength(0);
      expect(row2!.querySelectorAll("button, a")).toHaveLength(0);
      expect(label.querySelector("img")).not.toBeNull();
      expect(label.querySelectorAll("button, a")).toHaveLength(0);
      const numerics = Array.from(row2!.querySelectorAll("span"));
      expect(numerics).toHaveLength(2);
      expect(numerics[1]).toHaveTextContent(/^1\.0×$/);
      for (const numeric of numerics) {
        expect(numeric.className).toContain("text-right");
        expect(numeric.className).toContain("tabular-nums");
        expect(numeric.className).toContain("font-mono");
        expect(numeric.className).toContain("min-w-0");
      }
    }
    expect(screen.getByTestId("theme-board-relvol-note")).toHaveTextContent("× = rel vol");
  });

  test("board header labels every numeric column on the rows' own grid (wide and narrow)", async () => {
    renderBoard();
    await screen.findByTestId("theme-board");
    const header = screen.getByTestId("theme-board-col-header");
    expect(header).toHaveTextContent("Theme");
    expect(header).toHaveTextContent("1D change");
    expect(header).toHaveTextContent("n · A/D");
    expect(header).toHaveTextContent("52W H/L %");
    expect(screen.getByTestId("theme-board-col-count")).toHaveAttribute(
      "title",
      "stocks · advances/declines",
    );
    expect(screen.getByTestId("theme-board-col-breadth")).toHaveAttribute(
      "title",
      "H/L = % within 5% of 52W high / 10% of 52W low",
    );
    const row = screen.getByTestId("theme-board-row-theme-1");
    expect(header.style.getPropertyValue("grid-template-columns")).toBe(
      row.style.getPropertyValue("grid-template-columns"),
    );
    cleanup();

    viewport.narrow = true;
    renderBoard();
    await screen.findByTestId("theme-board");
    const narrowHeader = screen.getByTestId("theme-board-col-header");
    // Narrow rows hide the breadth column; its per-row line under the name is
    // labelled in the header's theme cell instead of vanishing from the read.
    expect(narrowHeader).toHaveTextContent("52W H/L %");
    expect(screen.queryByTestId("theme-board-col-breadth")).not.toBeInTheDocument();
    const narrowRow = screen.getByTestId("theme-board-row-theme-1");
    expect(narrowHeader.style.getPropertyValue("grid-template-columns")).toBe(
      narrowRow.style.getPropertyValue("grid-template-columns"),
    );
  });

  test("change column carries ±extent scale labels and each bar track carries quarter ticks", async () => {
    renderBoard();
    await screen.findByTestId("theme-board");
    // Extent over the fixture payload is 2.8% (|change| of theme-24).
    const scale = screen.getByTestId("theme-board-change-scale");
    expect(screen.getByTestId("theme-board-scale-min")).toHaveTextContent("-2.8%");
    expect(screen.getByTestId("theme-board-scale-zero")).toHaveTextContent("0");
    expect(screen.getByTestId("theme-board-scale-max")).toHaveTextContent("+2.8%");
    expect(scale).toHaveTextContent("-2.8%");
    expect(scale).toHaveTextContent("+2.8%");

    const track = screen.getByTestId("theme-board-bar-track-theme-1");
    const tickLefts = Array.from(track.querySelectorAll(".theme-board-bar-tick")).map(
      (tick) => (tick as HTMLElement).style.getPropertyValue("left"),
    );
    expect(tickLefts).toEqual(["25%", "50%", "75%"]);
  });

  test("one outlier theme caps the shared scale; a normal board keeps the exact extent", async () => {
    // Normal board: no domination, so the robust ceiling is the plain maximum.
    expect(themeExtent(groupPayload().groups ?? [])).toBe(2.8);

    // Ten flat themes plus one +100% theme: the ceiling lands on p90 (1%), so a
    // normal bar keeps its full half-track instead of a ~0.5% sliver.
    const dominated = [
      ...Array.from({ length: 10 }, () => ({ change: 1 })),
      { change: 100 },
    ];
    expect(themeExtent(dominated)).toBe(1);
    expect(themeBarTransform(1, themeExtent(dominated)).positive).toBe(1);

    state.groupsHandler = () =>
      Promise.resolve({
        ...groupPayload(),
        groups: [
          ...(groupPayload().groups ?? []),
          { ...groupPayload().groups![0]!, name: "Outlier Theme", slug: "outlier", change: 100 },
        ],
      });
    renderBoard();
    await screen.findByTestId("theme-board");
    expect(screen.getByTestId("theme-board-scale-capped")).toHaveTextContent(
      "scale capped at ±2.6%",
    );
    // Only the drawn extent is capped: the row still prints the exact change.
    expect(screen.getByTestId("theme-board-row-outlier")).toHaveTextContent("+100.00%");
  });

  test("scroll cue is overflow-conditioned at every width: desktop overflow shows it, a fitting board hides it, bottom clears it", async () => {
    // Desktop width (viewport.narrow defaults false): the old heuristic
    // (!desktop && rows>7) could never show the cue here, however tall
    // the board grew — the same affordance gap Range52View just fixed.
    renderBoard();
    await screen.findByTestId("theme-board");
    const board = screen.getByTestId("theme-board");
    // Fitting board (happy-dom 0/0 metrics): no cue reserved.
    expect(screen.queryByTestId("theme-board-scroll-cue")).not.toBeInTheDocument();
    setBoardMetrics(board, 1000, 200, 0);
    fireEvent.scroll(board);
    await vi.waitFor(() => expect(screen.getByTestId("theme-board-scroll-cue")).toBeInTheDocument());
    // Scrolled to the end (796 + 200 >= 1000 - 4): cue clears.
    setBoardMetrics(board, 1000, 200, 796);
    fireEvent.scroll(board);
    await vi.waitFor(() => expect(screen.queryByTestId("theme-board-scroll-cue")).not.toBeInTheDocument());
  });

  test("only the toolbar carries an as-of stamp when the detail is open", async () => {
    renderBoard(vi.fn(), quotedRows());
    await screen.findByTestId("theme-board");
    fireEvent.click(screen.getByTestId("theme-board-row-theme-1"));
    await screen.findByTestId("theme-board-detail");
    expect(screen.getAllByTestId(/asof/)).toHaveLength(1);
    expect(screen.getByTestId("theme-board-asof")).toHaveTextContent("as of 05:30");
  });

  test("a member with a rel vol but no change explains the missing change inline in its tile", async () => {
    state.detailHandler = () =>
      Promise.resolve({ ...detailPayload("theme-1"), constituents: ["AAA"] });
    renderBoard(vi.fn(), [memberRow("AAA", null, 900, 1.4)]);
    await screen.findByTestId("theme-board");
    fireEvent.click(screen.getByTestId("theme-board-row-theme-1"));
    const tile = await screen.findByTestId("theme-board-member-AAA");
    expect(tile).toHaveTextContent("no change1.4×");
    expect(screen.getByTestId("theme-board-relvol-note")).toHaveTextContent("× = rel vol");
    expect(tile.getAttribute("title")).toContain("no change");
    expect(tile.getAttribute("title")).toContain("rel vol 1.4×");
    const spans = Array.from(
      screen.getByTestId("theme-board-member-label-AAA").querySelectorAll("span"),
    );
    expect(spans[0]).toHaveTextContent(/^no change$/);
    expect(spans[1]).toHaveTextContent(/^1\.4×$/);
  });

  test("a tile missing both change and rel vol explains both amounts inline, still two rows", async () => {
    state.detailHandler = () =>
      Promise.resolve({ ...detailPayload("theme-1"), constituents: ["PARAS", "ZENTEC"] });
    renderBoard(vi.fn(), [
      memberRow("PARAS", null, 1900, null),
      memberRow("ZENTEC", null, 4600, 1.4),
    ]);
    await screen.findByTestId("theme-board");
    fireEvent.click(screen.getByTestId("theme-board-row-theme-1"));

    const paras = await screen.findByTestId("theme-board-member-PARAS");
    const parasLabel = screen.getByTestId("theme-board-member-label-PARAS");
    expect(parasLabel.children).toHaveLength(2);
    expect(Array.from(parasLabel.children)[1]!.textContent).toBe("no changeno rel vol");
    expect(paras).toHaveTextContent("no change");
    expect(paras).toHaveTextContent("no rel vol");
    expect(paras.textContent).not.toContain("--");
    expect(paras.getAttribute("title")).toContain("no change");
    expect(paras.getAttribute("title")).toContain("rel vol n/a");

    const zentec = screen.getByTestId("theme-board-member-ZENTEC");
    expect(
      Array.from(screen.getByTestId("theme-board-member-label-ZENTEC").children)[1]!.textContent,
    ).toBe("no change1.4×");
    expect(zentec).toHaveTextContent("no change");
    expect(zentec.className).not.toContain("border");
  });

  test("selecting a theme moves focus to the All themes control", async () => {
    renderBoard(vi.fn(), quotedRows());
    await screen.findByTestId("theme-board");
    expect(screen.queryByTestId("theme-board-detail-close")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("theme-board-row-theme-1"));
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(screen.getByTestId("theme-board-detail-close")),
    );
  });

  test("constituents without a quote render as dash tiles, not dropped", async () => {
    renderBoard(vi.fn(), [memberRow("AAA", 1.5, 900, 2.2)]);
    await screen.findByTestId("theme-board");
    fireEvent.click(screen.getByTestId("theme-board-row-theme-1"));
    await screen.findByTestId("theme-board-member-AAA");

    for (const symbol of ["BBB", "CCC"]) {
      const tile = screen.getByTestId(`theme-board-member-${symbol}`);
      expect(tile).toHaveTextContent("—");
      expect(tile.textContent).not.toContain("no change");
      // Each unquoted symbol still gets its own logo beside its name.
      expect(tile.querySelectorAll('[data-testid="symbol-avatar"]')).toHaveLength(1);
      expect(tile.querySelector("img")?.getAttribute("src")).toContain(
        `/api/logos/symbol/${symbol}.svg`,
      );
    }
    expect(screen.queryByTestId("theme-board-no-quote")).not.toBeInTheDocument();
    expect(screen.queryByTestId("theme-board-members-empty")).not.toBeInTheDocument();
  });

  test("every missing member is listed as its own dash tile", async () => {
    state.detailHandler = () =>
      Promise.resolve({
        ...detailPayload("theme-1"),
        constituents: ["AAA", "IDEAFORGE", "ASTRAMICRO", "PARAS"],
      });
    renderBoard(vi.fn(), [memberRow("AAA", 1.5, 900, 2.2)]);
    await screen.findByTestId("theme-board");
    fireEvent.click(screen.getByTestId("theme-board-row-theme-1"));
    await screen.findByTestId("theme-board-member-AAA");

    expect(screen.getAllByTestId(/^theme-board-member-[A-Z]/)).toHaveLength(4);
    for (const symbol of ["IDEAFORGE", "ASTRAMICRO", "PARAS"]) {
      expect(screen.getByTestId(`theme-board-member-${symbol}`)).toHaveTextContent("—");
    }
  });

  test("backend-enriched members render without any snapshot rows (drones regression)", async () => {
    state.detailHandler = () =>
      Promise.resolve({
        ...detailPayload("theme-1"),
        constituents: ["ASTRAMICRO", "IDEAFORGE", "PARAS"],
        members: [
          { symbol: "IDEAFORGE", name: "Ideaforge Technology Ltd", price: 512.4, change: 1.25, relative_volume: null, logoid: "ideaforge-technology" },
          { symbol: "ASTRAMICRO", name: "Astra Microwave Products (India) Ltd", price: 88.1, change: -0.75, relative_volume: 1.9 },
          { symbol: "PARAS", name: null, price: null, change: null, relative_volume: null },
        ],
      });
    // No snapshot rows at all: the default NIFTY50 universe case.
    renderBoard(vi.fn(), []);
    await screen.findByTestId("theme-board");
    fireEvent.click(screen.getByTestId("theme-board-row-theme-1"));

    const ideaforge = await screen.findByTestId("theme-board-member-IDEAFORGE");
    expect(ideaforge).toHaveTextContent("+1.25%");
    expect(ideaforge.getAttribute("title")).toContain("Ideaforge Technology Ltd");
    // Backend logoid drives the avatar logo even with no snapshot row.
    expect(ideaforge.querySelector("img")?.getAttribute("src")).toContain(
      "/api/logos/ideaforge-technology.svg",
    );
    expect(screen.getByTestId("theme-board-member-ASTRAMICRO")).toHaveTextContent("-0.75%");
    // Genuinely unpriced member stays listed with a dash quote.
    expect(screen.getByTestId("theme-board-member-PARAS")).toHaveTextContent("—");
    expect(screen.getAllByTestId(/^theme-board-member-[A-Z]/)).toHaveLength(3);
  });

  test("a snapshot row overrides the backend-enriched quote when present", async () => {
    state.detailHandler = () =>
      Promise.resolve({
        ...detailPayload("theme-1"),
        constituents: ["AAA"],
        members: [{ symbol: "AAA", name: "Backend Name", price: 999, change: 9.9, relative_volume: 9.9 }],
      });
    renderBoard(vi.fn(), [memberRow("AAA", 1.5, 900, 2.2)]);
    await screen.findByTestId("theme-board");
    fireEvent.click(screen.getByTestId("theme-board-row-theme-1"));

    const tile = await screen.findByTestId("theme-board-member-AAA");
    expect(tile).toHaveTextContent("+1.50%");
    expect(tile).toHaveTextContent("2.2×");
    expect(tile.getAttribute("title")).toContain("AAA Full Name");
  });

  test("out-of-universe members are found in overallRows without a second quote lookup", async () => {
    const outside = [
      memberRow("ASTRAMICRO", -0.75, 300, 1.1),
      memberRow("IDEAFORGE", 1.25, 400, 1.2),
      memberRow("PARAS", null, 500, null),
    ];
    state.groupsHandler = () =>
      Promise.resolve({
        ...groupPayload(),
        groups: groupPayload().groups.map((group, index) =>
          index === 0 ? { ...group, name: "Drones & Space", slug: "drones-space" } : group,
        ),
      });
    state.detailHandler = () =>
      Promise.resolve({
        theme: { ...detailPayload("drones-space").theme, name: "Drones & Space", member_count: 6 },
        constituents: ["AAA", "BBB", "CCC", "ASTRAMICRO", "IDEAFORGE", "PARAS"],
      });

    // `overallRows` is the panel's all-equity snapshot: the three theme members
    // outside the selected rail universe are present there; `rows` is empty.
    renderBoard(vi.fn(), [...quotedRows(), ...outside], []);
    await screen.findByTestId("theme-board");
    fireEvent.click(screen.getByTestId("theme-board-row-drones-space"));
    await screen.findByTestId("theme-board-member-AAA");
    expect(screen.getByTestId("theme-board-detail-name")).toHaveTextContent("Drones & Space");
    expect(state.detailCalls[0]?.slug).toBe("drones-space");

    expect(screen.queryByTestId("theme-board-no-quote")).not.toBeInTheDocument();
    expect(
      screen.getAllByTestId(/^theme-board-member-[A-Z]/).map((tile) => tile.getAttribute("data-testid")),
    ).toEqual([
      "theme-board-member-AAA",
      "theme-board-member-IDEAFORGE",
      "theme-board-member-CCC",
      "theme-board-member-ASTRAMICRO",
      "theme-board-member-BBB",
      "theme-board-member-PARAS",
    ]);
    expect(screen.getByTestId("theme-board-member-IDEAFORGE")).toHaveTextContent("+1.25%");
    expect(screen.getByTestId("theme-board-member-PARAS")).toHaveTextContent("no change");
    expect(screen.getByTestId("theme-board-member-PARAS")).toHaveTextContent("no rel vol");
    expect(screen.getByTestId("theme-board-member-PARAS").textContent).not.toContain("0.00%");
  });

  test("a late detail response is dropped when the theme is switched", async () => {
    const stale = deferred<ReturnType<typeof detailPayload>>();
    state.detailHandler = (slug) =>
      slug === "theme-1"
        ? stale.promise
        : Promise.resolve({ ...detailPayload(slug), constituents: ["BBB"] });

    renderBoard(vi.fn(), [memberRow("AAA", 1, 100, 1), memberRow("BBB", 2, 100, 1)]);
    await screen.findByTestId("theme-board");
    fireEvent.click(screen.getByTestId("theme-board-row-theme-1"));
    await vi.waitFor(() => expect(state.detailCalls).toHaveLength(1));
    expect(state.detailCalls[0]!.signal!.aborted).toBe(false);

    fireEvent.click(screen.getByTestId("theme-board-detail-close"));
    fireEvent.click(screen.getByTestId("theme-board-row-theme-2"));
    expect(await screen.findByTestId("theme-board-member-BBB")).toBeInTheDocument();
    expect(state.detailCalls[0]!.signal!.aborted).toBe(true);

    stale.resolve({ ...detailPayload("theme-1"), constituents: ["AAA"] });
    await flush();
    expect(screen.queryByTestId("theme-board-member-AAA")).not.toBeInTheDocument();
    expect(screen.queryByTestId("theme-board-no-quote")).not.toBeInTheDocument();
  });

  test("an in-flight detail request is aborted on unmount", async () => {
    const pending = deferred<ReturnType<typeof detailPayload>>();
    state.detailHandler = () => pending.promise;

    renderBoard(vi.fn(), quotedRows());
    await screen.findByTestId("theme-board");
    fireEvent.click(screen.getByTestId("theme-board-row-theme-1"));
    await vi.waitFor(() => expect(state.detailCalls).toHaveLength(1));
    const signal = state.detailCalls[0]!.signal!;
    expect(signal.aborted).toBe(false);
    cleanup();
    expect(signal.aborted).toBe(true);
    pending.resolve(detailPayload("theme-1"));
    await flush();
    expect(screen.queryByTestId("theme-board-member-heatmap")).not.toBeInTheDocument();
  });

  test("a present row with a null change renders a dash, not +0.00%", async () => {
    state.detailHandler = () =>
      Promise.resolve({ ...detailPayload("theme-1"), constituents: ["AAA", "ZERO"] });
    renderBoard(vi.fn(), [memberRow("AAA", null, 900, 2.2), memberRow("ZERO", 0, 100, 1)]);
    await screen.findByTestId("theme-board");
    fireEvent.click(screen.getByTestId("theme-board-row-theme-1"));

    const aaa = await screen.findByTestId("theme-board-member-AAA");
    expect(aaa).toHaveTextContent("no change");
    expect(aaa.textContent).not.toContain("0.00%");
    expect(aaa.textContent).not.toContain("NaN");
    expect(aaa.getAttribute("title")).toContain("AAA Full Name");
    const zero = screen.getByTestId("theme-board-member-ZERO");
    expect(zero).toHaveTextContent("0.00%");
    expect(screen.queryByTestId("theme-board-no-quote")).not.toBeInTheDocument();
  });

  test("member join uses overallRows when a rail filter truncates rows", async () => {
    const symbols = Array.from({ length: 13 }, (_, index) => `M${String(index).padStart(2, "0")}`);
    const all = symbols.map((symbol, index) => memberRow(symbol, index - 6, 100 + index, 1));
    state.detailHandler = () =>
      Promise.resolve({
        ...detailPayload("theme-1"),
        constituents: [...symbols, "ZZZZ"],
      });
    // Only one row survives the rail filter; the all-equity snapshot has all 13.
    renderBoard(vi.fn(), all, [all[0]!]);
    await screen.findByTestId("theme-board");
    fireEvent.click(screen.getByTestId("theme-board-row-theme-1"));

    await screen.findByTestId("theme-board-member-heatmap");
    // 13 snapshot-quoted members + ZZZZ as a dash tile (never dropped).
    expect(screen.getAllByTestId(/^theme-board-member-[A-Z]/)).toHaveLength(14);
    expect(screen.getByTestId("theme-board-member-ZZZZ")).toHaveTextContent("—");
    expect(screen.queryByTestId("theme-board-no-quote")).not.toBeInTheDocument();
  });

  test("empty rows and zero constituents produce no NaN geometry", async () => {
    state.detailHandler = () =>
      Promise.resolve({ ...detailPayload("theme-1"), constituents: [] });
    renderBoard();
    await screen.findByTestId("theme-board");
    fireEvent.click(screen.getByTestId("theme-board-row-theme-1"));

    expect(await screen.findByTestId("theme-board-member-heatmap")).toBeInTheDocument();
    expect(screen.queryAllByTestId(/^theme-board-member-[A-Z]/)).toHaveLength(0);
    expect(screen.getByTestId("theme-board-members-empty")).toHaveTextContent(
      "No members in this theme.",
    );
    expect(document.body.textContent).not.toContain("NaN");
    expect(document.body.getAttribute("style") ?? "").not.toContain("NaN");
  });

  test("wide layout keeps the chart mounted beside the detail and marks the selection", async () => {
    renderBoard();
    const board = await screen.findByTestId("theme-board");
    fireEvent.click(screen.getByTestId("theme-board-row-theme-1"));

    expect(await screen.findByTestId("theme-board-detail-pane")).toBeInTheDocument();
    expect(screen.getByTestId("theme-board")).toBe(board);
    expect(board).toBeInTheDocument();
    expect(screen.getByTestId("theme-board-count")).toHaveTextContent("24 themes");
    expect(screen.getByTestId("theme-board-row-theme-1").className).toContain("ring-fin-primary");
  });

  test("wide footer stays one row", async () => {
    renderBoard();
    await screen.findByTestId("theme-board");
    const wideFooter = screen.getByTestId("theme-board-legend");
    expect(wideFooter.className).toContain("flex-nowrap");
    expect(wideFooter.className).not.toContain("flex-col");
    expect(wideFooter).toHaveTextContent("H/L = % within 5% of 52W high / 10% of 52W low");
  });

  test("a poll (rows prop change) does not blur the focused member tile", async () => {
    const [rows, setRows] = createSignal<MarketRow[]>(quotedRows());
    renderWithProviders(() => (
      <ThemeBoard rows={rows()} overallRows={rows()} onSymbolClick={vi.fn()} />
    ));
    await screen.findByTestId("theme-board");
    fireEvent.click(screen.getByTestId("theme-board-row-theme-1"));

    const member = await screen.findByTestId("theme-board-member-AAA");
    member.focus();
    expect(document.activeElement).toBe(member);

    // A fresh snapshot is what the 5s poll delivers: new objects, same symbols.
    setRows(quotedRows());
    await flush();
    expect(screen.getByTestId("theme-board-member-AAA")).toBe(member);
    expect(document.activeElement).toBe(member);
  });

  test("empty backend groups show the empty state — snapshot rows are never aggregated client-side", async () => {
    state.groupsHandler = () => Promise.resolve({ ...groupPayload(), groups: [] });
    // Rows carry sectors and 52W fields; a client fallback would happily
    // fabricate Alpha/Beta rows from them. The board must stay empty.
    renderBoard(vi.fn(), [
      rangeRow("A1", "Alpha", 95, 100, 50, 3),
      rangeRow("A2", "Alpha", 55, 100, 50, 2),
      rangeRow("B1", "Beta", 60, 150, 50, 1),
      rangeRow("B2", "Beta", 150, 150, 50, 1),
    ]);
    expect(await screen.findByTestId("theme-board-empty")).toHaveTextContent("No themes");
    expect(screen.queryByText("Alpha")).not.toBeInTheDocument();
    expect(screen.queryByText("Beta")).not.toBeInTheDocument();
    expect(screen.queryByTestId("theme-board")).not.toBeInTheDocument();
    expect(screen.queryByTestId("theme-board-legend")).not.toBeInTheDocument();
  });

  test("empty groups in the USA universe use the generic copy, not India-only guidance", async () => {
    state.groupsHandler = () => Promise.resolve({ ...groupPayload(), groups: [] });
    renderBoard(vi.fn(), [], [], "USD");
    const empty = await screen.findByTestId("theme-board-empty");
    expect(empty.textContent?.trim()).toBe("No themes for this period.");
    expect(empty).not.toHaveTextContent("Themes are available for the India universe");
    expect(screen.queryByTestId("theme-board")).not.toBeInTheDocument();
  });

  test("the USA universe requests america theme groups", async () => {
    renderBoard(vi.fn(), [], [], "USD");
    await screen.findByTestId("theme-board");
    expect(state.calls[0]).toMatchObject({ classify: "theme", market: "america" });
  });

  test("the India universe requests india theme groups", async () => {
    renderBoard();
    await screen.findByTestId("theme-board");
    expect(state.calls[0]).toMatchObject({ classify: "theme", market: "india" });
  });

  test("empty groups in the India universe keep the exact period copy", async () => {
    state.groupsHandler = () => Promise.resolve({ ...groupPayload(), groups: [] });
    renderBoard(vi.fn(), [], [], "INR");
    const empty = await screen.findByTestId("theme-board-empty");
    expect(empty.textContent?.trim()).toBe("No themes for this period.");
    expect(empty).not.toHaveTextContent("Themes are available for the India universe");
    expect(screen.queryByTestId("theme-board")).not.toBeInTheDocument();
  });

  test("empty groups with the default (India) universe keep the exact period copy", async () => {
    state.groupsHandler = () => Promise.resolve({ ...groupPayload(), groups: [] });
    renderBoard();
    const empty = await screen.findByTestId("theme-board-empty");
    expect(empty.textContent?.trim()).toBe("No themes for this period.");
  });

  test("non-empty groups in the USA universe still render the board unchanged", async () => {
    renderBoard(vi.fn(), [], [], "USD");
    await screen.findByTestId("theme-board");
    expect(screen.getAllByTestId(/^theme-board-row-/)).toHaveLength(24);
    expect(screen.queryByTestId("theme-board-empty")).not.toBeInTheDocument();
    expect(
      screen.queryByText("Themes are available for the India universe"),
    ).not.toBeInTheDocument();
  });

  test("a single null breadth side keeps its dash on the board, tooltip and detail", async () => {
    const base = groupPayload().groups[0]!;
    state.groupsHandler = () =>
      Promise.resolve({
        ...groupPayload(),
        groups: [
          {
            ...base,
            name: "Half High",
            slug: "half-high",
            near_high_pct: 58,
            near_low_pct: null,
            median_pos_52w: 42,
          },
          {
            ...base,
            name: "Half Low",
            slug: "half-low",
            near_high_pct: null,
            near_low_pct: 7,
            median_pos_52w: 42,
          },
        ] as SectorGroupsPayload["groups"],
      });
    renderBoard();
    await screen.findByTestId("theme-board");

    expect(screen.getByTestId("theme-board-breadth-half-high")).toHaveTextContent("H 58% · L —");
    const highTitle = screen.getByTestId("theme-board-row-half-high").getAttribute("title") ?? "";
    expect(highTitle).toContain("58% near 52W high");
    expect(highTitle).not.toContain("near 52W low");

    expect(screen.getByTestId("theme-board-breadth-half-low")).toHaveTextContent("H — · L 7%");
    const lowTitle = screen.getByTestId("theme-board-row-half-low").getAttribute("title") ?? "";
    expect(lowTitle).toContain("7% near 52W low");
    expect(lowTitle).not.toContain("near 52W high");

    fireEvent.click(screen.getByTestId("theme-board-row-half-high"));
    await screen.findByTestId("theme-board-detail");
    expect(screen.getByTestId("theme-board-detail-breadth")).toHaveTextContent(
      "58% near high · L — · median 42% of range",
    );
  });
});

describe("ThemeBoard — accessibility contract", () => {
  test("board rows carry theme + change in their name and expose their expanded state", async () => {
    renderBoard();
    await screen.findByTestId("theme-board");
    const row = screen.getByTestId("theme-board-row-theme-1");
    expect(row.tagName).toBe("BUTTON");
    expect(row).toHaveAttribute("type", "button");
    expect(row).not.toHaveAttribute("tabindex");
    expect(row).not.toHaveAttribute("role");
    expect(within(row).queryAllByRole("button")).toHaveLength(0);
    expect(within(row).queryAllByRole("link")).toHaveLength(0);
    expect(row).toHaveAccessibleName(/AI Infrastructure/);
    expect(row).toHaveAccessibleName(/\+0\.50%/);
    // No aria-label override: the accessible name comes from the visible
    // content (theme name, change, counts) plus the sr-only detail, so it
    // contains the visible text (axe label-content-name-mismatch fix) —
    // the long string stays on `title` as the tooltip only.
    expect(row).not.toHaveAttribute("aria-label");
    expect(row).toHaveAccessibleName(/Opens theme details/);
    expect(row).toHaveAttribute("aria-expanded", "false");
    expect(row).not.toHaveAttribute("aria-controls");

    fireEvent.click(row);
    await screen.findByTestId("theme-board-detail");
    expect(row).toHaveAttribute("aria-expanded", "true");
    const controls = row.getAttribute("aria-controls");
    expect(controls).toBeTruthy();
    expect(screen.getByTestId("theme-board-detail").id).toBe(controls);
  });

  test("the period filter is a named combobox", async () => {
    renderBoard();
    await screen.findByTestId("theme-board");
    expect(screen.getByRole("combobox", { name: "Theme period" })).toBe(periodSelect());
  });

  test("the member tile is one control whose name carries symbol, theme, change and rel vol", async () => {
    renderBoard(vi.fn(), quotedRows());
    await screen.findByTestId("theme-board");
    fireEvent.click(screen.getByTestId("theme-board-row-theme-1"));
    const tile = await screen.findByTestId("theme-board-member-AAA");

    expect(tile).toHaveAccessibleName(/\(?AAA\)?/);
    expect(tile).toHaveAccessibleName(/AI Infrastructure/);
    expect(tile).toHaveAccessibleName(/\+3\.35%/);
    expect(tile).toHaveAccessibleName(/rel vol 3\.0×/);
    expect(within(tile).queryAllByRole("button")).toHaveLength(0);
    expect(within(tile).queryAllByRole("link")).toHaveLength(0);
    expect(tile.querySelectorAll("[tabindex]")).toHaveLength(0);
    // The avatar's alt is the symbol too; it is hidden from the name while the
    // visible symbol text stays in the tile.
    const avatar = tile.querySelector('[data-testid="symbol-avatar"]');
    expect(avatar?.closest('[aria-hidden="true"]')).not.toBeNull();
  });

  test("a poll keeps each theme's row node across fresh snapshot objects", async () => {
    const [rows, setRows] = createSignal<MarketRow[]>(quotedRows());
    renderWithProviders(() => (
      <ThemeBoard rows={rows()} overallRows={rows()} onSymbolClick={vi.fn()} />
    ));
    await screen.findByTestId("theme-board");
    const row = screen.getByTestId("theme-board-row-theme-1");

    // A fresh snapshot is what the poll delivers: new objects, same symbols.
    // Backend groups are not refetched, and the row DOM node must survive.
    setRows(quotedRows());
    await flush();

    expect(screen.getByTestId("theme-board-row-theme-1")).toBe(row);
    expect(row).toHaveAccessibleName(/AI Infrastructure/);
  });

  test("closing the detail returns focus to its row, and Escape closes it", async () => {
    renderBoard();
    await screen.findByTestId("theme-board");
    const row = screen.getByTestId("theme-board-row-theme-1");
    row.focus();
    fireEvent.click(row);
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(screen.getByTestId("theme-board-detail-close")),
    );

    fireEvent.keyDown(screen.getByTestId("theme-board-detail-close"), { key: "Escape" });
    await vi.waitFor(() =>
      expect(screen.queryByTestId("theme-board-detail")).not.toBeInTheDocument(),
    );
    expect(document.activeElement).toBe(row);

    row.focus();
    fireEvent.click(row);
    await vi.waitFor(() =>
      expect(document.activeElement).toBe(screen.getByTestId("theme-board-detail-close")),
    );
    fireEvent.click(screen.getByTestId("theme-board-detail-close"));
    await vi.waitFor(() =>
      expect(screen.queryByTestId("theme-board-detail")).not.toBeInTheDocument(),
    );
    expect(document.activeElement).toBe(row);
  });

  test("loading is announced as a status instead of a stack of hidden skeletons", async () => {
    const pending = deferred<SectorGroupsPayload>();
    state.groupsHandler = () => pending.promise;
    renderBoard();
    const loading = screen.getByTestId("theme-board-loading");
    expect(loading).toHaveAttribute("role", "status");
    expect(loading).toHaveAccessibleName(/loading themes/i);
    pending.resolve(groupPayload());
    await flush();
  });

  test("interactive rows and tiles keep the shared focus-visible outline", async () => {
    renderBoard(vi.fn(), quotedRows());
    await screen.findByTestId("theme-board");
    const row = screen.getByTestId("theme-board-row-theme-1");
    expect(row.className).not.toContain("focus-visible:outline-none");
    fireEvent.click(row);
    const tile = await screen.findByTestId("theme-board-member-AAA");
    expect(tile.className).not.toContain("focus-within");

    // The shared :focus-visible outline is the text token (2px). Both
    // interactive surfaces clear the 3:1 UI-graphic floor.
    expect(contrastRatio(TEXT, VIZ_BG)).toBeGreaterThanOrEqual(3);
    expect(contrastRatio(TEXT, VIZ_PANEL)).toBeGreaterThanOrEqual(3);
    // The selected-row ring is the amber primary on the board surface.
    expect(contrastRatio(PRIMARY, VIZ_BG)).toBeGreaterThanOrEqual(3);
    // Signed board text stays >= 4.5:1 on the board surface.
    expect(contrastRatio(VIZ_UP, VIZ_BG)).toBeGreaterThanOrEqual(4.5);
    expect(contrastRatio(VIZ_DOWN, VIZ_BG)).toBeGreaterThanOrEqual(4.5);
  });
});

describe("ThemeBoard — bar motion", () => {
  test("themeBarTransform splits a signed change into per-half 0..1 scales", () => {
    expect(themeBarTransform(2.8, 2.8)).toEqual({ negative: 0, positive: 1 });
    expect(themeBarTransform(-2.8, 2.8)).toEqual({ negative: 1, positive: 0 });
    expect(themeBarTransform(0, 2.8)).toEqual({ negative: 0, positive: 0 });
    expect(themeBarTransform(1.4, 2.8).positive).toBeCloseTo(0.5, 6);
    expect(themeBarTransform(-1.4, 2.8).negative).toBeCloseTo(0.5, 6);
    // Magnitudes past the extent clamp to the half-track rail.
    expect(themeBarTransform(99, 2.8)).toEqual({ negative: 0, positive: 1 });
    // A missing/zero extent falls back to 1 instead of dividing by zero.
    expect(themeBarTransform(0.5, 0).positive).toBe(0.5);
    expect(themeBarTransform(Number.NaN, Number.NaN)).toEqual({ negative: 0, positive: 0 });
  });

  test("bars animate transform only: no inline left/width, origins at the zero line", async () => {
    renderBoard();
    await screen.findByTestId("theme-board");
    for (const bar of screen.getAllByTestId(/^theme-board-bar-(negative|positive)-/)) {
      expect(bar.style.getPropertyValue("width")).toBe("");
      expect(bar.style.getPropertyValue("left")).toBe("");
      expect(bar.style.getPropertyValue("transform")).toMatch(/^scaleX\(/);
      expect(bar.className).toContain("w-1/2");
      expect(bar.className).toContain("inset-y-1");
    }
    const negative = screen.getByTestId("theme-board-bar-negative-theme-1");
    const positive = screen.getByTestId("theme-board-bar-positive-theme-1");
    expect(negative.className).toContain("left-0");
    expect(negative.className).toContain("origin-right");
    expect(positive.className).toContain("left-1/2");
    expect(positive.className).toContain("origin-left");
  });

  test("prefers-reduced-motion snaps every bar to its target instead of animating", async () => {
    viewport.reducedMotion = true;
    state.groupsHandler = (params) =>
      Promise.resolve({
        ...groupPayload((params.period as SectorPeriod) ?? "1D"),
        groups: groupPayload((params.period as SectorPeriod) ?? "1D").groups.map((group) => ({
          ...group,
          change: params.period === "1W" ? 2.8 : group.change,
        })),
      });
    renderBoard();
    await screen.findByTestId("theme-board");
    expect(scaleOf(screen.getByTestId("theme-board-bar-positive-theme-1"))).toBeCloseTo(0.179, 3);

    fireEvent.input(periodSelect(), { target: { value: "1W" } });
    await vi.waitFor(() =>
      expect(scaleOf(screen.getByTestId("theme-board-bar-positive-theme-1"))).toBe(1),
    );
  });
});
