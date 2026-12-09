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
import { ThemeBoard, themeBarColor } from "./ThemeBoard";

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

const viewport = vi.hoisted(() => ({ narrow: false }));
vi.stubGlobal("matchMedia", (query: string) => ({
  matches: query.includes("min-width: 900px") ? !viewport.narrow : false,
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

type GroupHandler = (params: { period?: string; classify?: string }) => Promise<SectorGroupsPayload>;
type DetailHandler = (slug: string) => Promise<{
  theme: { slug: string; name: string; category: string | null; description: string; member_count: number };
  constituents: string[];
}>;

const state = vi.hoisted(() => ({
  calls: [] as Array<{ classify?: string; period?: string; signal?: AbortSignal }>,
  detailCalls: [] as Array<{ slug: string; signal?: AbortSignal }>,
  groupsHandler: null as GroupHandler | null,
  detailHandler: null as DetailHandler | null,
}));

vi.mock("@/api/sector", () => ({
  fetchSectorGroups: (params: { classify?: string; period?: string; signal?: AbortSignal } = {}) => {
    state.calls.push({ classify: params.classify, period: params.period, signal: params.signal });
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

/** Snapshot row carrying 52W fields, for the fallback aggregation tests. */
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
) {
  renderWithProviders(() => (
    <ThemeBoard rows={rows} overallRows={overallRows} onSymbolClick={onSymbolClick} />
  ));
  return onSymbolClick;
}

const periodSelect = () =>
  screen.getByTestId("theme-board-period").querySelector("select") as HTMLSelectElement;
const pctOf = (row: HTMLElement): number =>
  Number.parseFloat(row.textContent?.match(/[+-]?\d+\.\d+%/)?.[0] ?? "NaN");

beforeEach(() => {
  viewport.narrow = false;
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

    const up = screen.getByTestId("theme-board-bar-theme-1");
    const down = screen.getByTestId("theme-board-bar-theme-2");
    expect(up.style.getPropertyValue("left")).toBe("50%");
    expect(Number.parseFloat(down.style.getPropertyValue("left"))).toBeLessThan(50);
    expect(Number.parseFloat(up.style.getPropertyValue("width"))).toBeGreaterThan(0);
    expect(Number.parseFloat(down.style.getPropertyValue("width"))).toBeGreaterThan(0);
    // Length stays linear in |change|: the 2.8% extreme fills its half-track.
    expect(screen.getByTestId("theme-board-bar-theme-24").style.getPropertyValue("width")).toBe(
      "50.000%",
    );
    expect(Number.parseFloat(up.style.getPropertyValue("width"))).toBeCloseTo(8.929, 2);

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
    const bar = screen.getByTestId("theme-board-bar-no-change");
    expect(bar.style.getPropertyValue("left")).toBe("50%");
    expect(Number.parseFloat(bar.style.getPropertyValue("width"))).toBe(0);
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
    expect(aaaAvatar!.getAttribute("title")).toBe("AAA Full Name");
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
    expect(tile.querySelector('[data-testid="symbol-avatar"]')?.getAttribute("title")).toBe(
      "BBB Full Name",
    );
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

  test("narrow change scale drops the colliding endpoints and keeps only 0", async () => {
    viewport.narrow = true;
    renderBoard();
    await screen.findByTestId("theme-board");
    const scale = screen.getByTestId("theme-board-change-scale");
    expect(screen.queryByTestId("theme-board-scale-min")).not.toBeInTheDocument();
    expect(screen.queryByTestId("theme-board-scale-max")).not.toBeInTheDocument();
    expect(screen.getByTestId("theme-board-scale-zero")).toHaveTextContent("0");
    expect(scale.textContent).not.toContain("2.8%");
    // The legend still names the ramp direction at narrow widths.
    expect(screen.getByTestId("theme-board-legend-text")).toHaveTextContent("loss");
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

  test("narrow detail is a single surface: the board region hides beneath it (no clipped row), legend stays in flow when the board is shown", async () => {
    viewport.narrow = true;
    renderBoard(vi.fn(), quotedRows());
    await screen.findByTestId("theme-board");

    const region = screen.getByTestId("theme-board-board-region");
    expect(region.className).toContain("flex");
    expect(region.className).toContain("flex-col");
    expect(region.className).toContain("min-h-0");
    const board = screen.getByTestId("theme-board");
    const legend = screen.getByTestId("theme-board-legend");
    // Legend is a later in-flow sibling of the scroll region inside the same
    // bounded column: the scroll region clips rows, the legend cannot paint
    // over the first row, and its opaque surface hides nothing behind it.
    expect(board.parentElement).toBe(region);
    expect(legend.parentElement).toBe(region);
    expect(board.compareDocumentPosition(legend) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(legend.className).toContain("flex-shrink-0");
    expect(legend.style.getPropertyValue("background-color")).toBe(VIZ_BG);
    expect(board.className).toContain("min-h-0");
    expect(board.className).toContain("overflow-y-auto");
    expect(board.className).toContain("overflow-x-hidden");
    // F11 policy: the scrollport shrinks to content (basis auto + shrink,
    // capped at max-h-full, scrolling only past the cap) instead of
    // stretching rows over an empty panel.
    expect(board.className).toContain("max-h-full");
    expect(board.className).toContain("shrink");
    expect(board.className).not.toContain("flex-1");
    // Rows are content-height and never stretch to fill the panel.
    for (const row of screen.getAllByTestId(/^theme-board-row-/)) {
      expect(row.className).not.toContain("flex-1");
      expect(row.className).toContain("flex-shrink-0");
    }

    fireEvent.click(screen.getByTestId("theme-board-row-theme-1"));
    await screen.findByTestId("theme-board-detail");
    const wrap = screen.getByTestId("theme-board-narrow-board-wrap");
    // Single surface: the whole board region (rows + legend) is hidden under
    // the detail instead of leaving a clipped row visible beneath it. The
    // board stays mounted (same node) so closing restores it in place.
    expect(wrap.className).toContain("hidden");
    expect(wrap.contains(board)).toBe(true);
    const card = screen.getByTestId("theme-board-detail-card");
    expect(card.className).not.toContain("max-h-[55vh]");
    expect(card.className).toContain("flex-1");
    expect(card.className).toContain("min-h-0");

    fireEvent.click(screen.getByTestId("theme-board-detail-close"));
    await vi.waitFor(() => expect(screen.queryByTestId("theme-board-detail-card")).not.toBeInTheDocument());
    expect(wrap.className).not.toContain("hidden");
    expect(screen.getByTestId("theme-board")).toBe(board);
  });

  test("narrow rows tighten so a 7-theme board fits, and an overflowing board carries an in-flow scroll cue", async () => {
    viewport.narrow = true;
    state.groupsHandler = () =>
      Promise.resolve({ ...groupPayload(), groups: groupPayload().groups.slice(0, 7) });
    renderBoard();
    await screen.findByTestId("theme-board");
    const board = screen.getByTestId("theme-board");
    expect(board.className).toContain("gap-0.5");
    expect(board.className).toContain("min-[900px]:gap-1");
    expect(board.className).toContain("py-1");
    const row = screen.getByTestId("theme-board-row-theme-1");
    expect(row.className).toContain("py-0.5");
    expect(row.className).toContain("min-[900px]:py-1");
    expect(screen.getByTestId("theme-board-breadth-narrow-theme-1").className).toContain(
      "leading-tight",
    );
    // Exactly 7 rows: tightened to fit, so no cue strip is reserved.
    expect(screen.queryByTestId("theme-board-scroll-cue")).not.toBeInTheDocument();
    cleanup();

    // Overflowing board: an in-flow cue strip below the scrollport (never
    // an overlay over a row), cleared once scrolled to its end. The cue is
    // overflow-measured now (was a >7-row narrow-only heuristic), so stub
    // the scrollport metrics before scrolling.
    state.groupsHandler = () => Promise.resolve(groupPayload());
    renderBoard();
    await screen.findByTestId("theme-board");
    const board2 = screen.getByTestId("theme-board");
    setBoardMetrics(board2, 1000, 200, 0);
    fireEvent.scroll(board2);
    const cue = await screen.findByTestId("theme-board-scroll-cue");
    expect(cue).toHaveTextContent("Scroll for more");
    expect(cue.className).not.toContain("absolute");
    expect(cue.className).toContain("flex-shrink-0");
    expect(board2.compareDocumentPosition(cue) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    setBoardMetrics(board2, 1000, 200, 796);
    fireEvent.scroll(board2);
    await vi.waitFor(() => expect(screen.queryByTestId("theme-board-scroll-cue")).not.toBeInTheDocument());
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

  test("narrow detail card sizes to all 13 members with no nested scroll", async () => {
    viewport.narrow = true;
    const symbols = Array.from({ length: 13 }, (_, index) => `M${String(index).padStart(2, "0")}`);
    state.detailHandler = () =>
      Promise.resolve({ ...detailPayload("theme-1"), constituents: symbols });
    renderBoard(
      vi.fn(),
      symbols.map((symbol, index) => memberRow(symbol, index - 6, 100 + index, 1)),
    );
    await screen.findByTestId("theme-board");
    fireEvent.click(screen.getByTestId("theme-board-row-theme-1"));

    const card = await screen.findByTestId("theme-board-detail-card");
    // Single narrow surface (F7): the card fills the frame (flex-1/min-h-0)
    // and the board beneath it is hidden, so the member scroll is the one
    // scroll surface and no clipped board row shows under the detail.
    expect(card.className).not.toContain("max-h-[55vh]");
    expect(card.className).not.toContain("max-h-[45vh]");
    expect(card.className).toContain("flex-1");
    expect(card.className).toContain("min-h-0");
    expect(screen.getByTestId("theme-board-narrow-board-wrap").className).toContain("hidden");
    expect(card.className).not.toContain("overflow-auto");
    expect(screen.getByTestId("theme-board-detail").className).not.toContain("overflow-auto");
    const tiles = screen.getAllByTestId(/^theme-board-member-[A-Z]/);
    expect(tiles).toHaveLength(13);
    const grid = screen.getByTestId("theme-board-member-tiles");
    expect(grid.className).toContain("grid-cols-2");
    expect(grid.className).not.toContain("grid-cols-3");
    expect(grid.className).not.toContain("max-h-");
    expect(grid.className).not.toContain("overflow-auto");
    expect(grid.style.getPropertyValue("grid-auto-rows")).toBe("minmax(44px, auto)");
    expect(tiles.every((tile) => tile.className.includes("min-h-[44px]"))).toBe(true);
    const scroll = screen.getByTestId("theme-board-member-scroll");
    expect(scroll.className).toContain("overflow-auto");
    expect(scroll.className).toContain("min-h-0");
    expect(scroll.className).toContain("flex-1");
    expect(scroll.className).not.toContain("max-h-[45vh]");
    expect(tiles.every((tile) => tile.style.getPropertyValue("grid-column") === "")).toBe(true);
    const labels = screen.getAllByTestId(/^theme-board-member-label-/);
    expect(labels).toHaveLength(13);
    for (const label of labels) {
      expect(label.className).toContain("flex");
      expect(label.className).toContain("flex-col");
      expect(label.className).toContain("min-w-0");
      expect(label.className).not.toContain("grid");
      expect(label.style.getPropertyValue("grid-template-columns")).toBe("");
      expect(label.children).toHaveLength(2);
      const [row1, row2] = Array.from(label.children);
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
      }
    }
  });

  test("narrow long symbols render in the symbol text beside the numbers", async () => {
    viewport.narrow = true;
    const symbols = ["DATAPATTNS", "MTARTECH"];
    state.detailHandler = () =>
      Promise.resolve({ ...detailPayload("theme-1"), constituents: symbols });
    renderBoard(
      vi.fn(),
      symbols.map((symbol, index) => memberRow(symbol, 1 + index, 100, 2)),
    );
    await screen.findByTestId("theme-board");
    fireEvent.click(screen.getByTestId("theme-board-row-theme-1"));

    const tiles = await screen.findAllByTestId(/^theme-board-member-[A-Z]/);
    expect(tiles).toHaveLength(2);
    expect(screen.getByTestId("theme-board-member-tiles").className).toContain("grid-cols-2");
    const label = screen.getByTestId("theme-board-member-label-DATAPATTNS");
    expect(label.className).toContain("flex");
    expect(label.className).toContain("flex-col");
    expect(label.style.getPropertyValue("grid-template-columns")).toBe("");
    // The 10-char symbol owns row 1; the numbers sit on row 2 and cannot clip it.
    expect(label.children).toHaveLength(2);
    expect(Array.from(label.children)[0]!.textContent).toBe("DATAPATTNS");
    expect(screen.getByTestId("theme-board-member-symbol-DATAPATTNS")).toHaveTextContent(
      "DATAPATTNS",
    );
    expect(screen.getByTestId("theme-board-member-DATAPATTNS").getAttribute("title")).toContain(
      "DATAPATTNS",
    );
    const numerics = Array.from(label.querySelectorAll("span"));
    expect(numerics).toHaveLength(2);
    expect(numerics[0]).toHaveTextContent(/^\+1\.00%$/);
    expect(numerics[1]).toHaveTextContent(/^2\.0×$/);
  });

  test("constituents without a quote appear in a muted no-quote row", async () => {
    renderBoard(vi.fn(), [memberRow("AAA", 1.5, 900, 2.2)]);
    await screen.findByTestId("theme-board");
    fireEvent.click(screen.getByTestId("theme-board-row-theme-1"));
    await screen.findByTestId("theme-board-member-AAA");

    const noQuote = screen.getByTestId("theme-board-no-quote");
    expect(noQuote).toHaveTextContent("no quote: BBB, CCC");
    expect(screen.queryByTestId("theme-board-member-BBB")).not.toBeInTheDocument();
    // The line is a flow sibling after the grid inside the one scroll surface,
    // so it can never paint over a tile row.
    const scroll = screen.getByTestId("theme-board-member-scroll");
    expect(noQuote.parentElement).toBe(scroll);
    expect(noQuote.previousElementSibling).toBe(screen.getByTestId("theme-board-member-tiles"));
    expect(noQuote.className).toContain("flex-shrink-0");
    expect(scroll.className).toContain("overflow-auto");
  });

  test("no-quote line separates every missing symbol with comma-space", async () => {
    state.detailHandler = () =>
      Promise.resolve({
        ...detailPayload("theme-1"),
        constituents: ["AAA", "IDEAFORGE", "ASTRAMICRO", "PARAS"],
      });
    renderBoard(vi.fn(), [memberRow("AAA", 1.5, 900, 2.2)]);
    await screen.findByTestId("theme-board");
    fireEvent.click(screen.getByTestId("theme-board-row-theme-1"));
    await screen.findByTestId("theme-board-member-AAA");

    // Exact textContent (not the whitespace-normalising matcher): a bare
    // "," join drops the space after every comma, this keeps all of them.
    expect(screen.getByTestId("theme-board-no-quote").textContent).toBe(
      "no quote: IDEAFORGE, ASTRAMICRO, PARAS",
    );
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
    expect(screen.getAllByTestId(/^theme-board-member-[A-Z]/)).toHaveLength(13);
    const noQuote = screen.getByTestId("theme-board-no-quote");
    expect(noQuote).toHaveTextContent("no quote: ZZZZ");
    expect(noQuote).not.toHaveTextContent("M00");
  });

  test("empty rows and zero constituents produce no NaN geometry", async () => {
    state.detailHandler = () =>
      Promise.resolve({ ...detailPayload("theme-1"), constituents: [] });
    renderBoard();
    await screen.findByTestId("theme-board");
    fireEvent.click(screen.getByTestId("theme-board-row-theme-1"));

    expect(await screen.findByTestId("theme-board-member-heatmap")).toBeInTheDocument();
    expect(screen.queryAllByTestId(/^theme-board-member-[A-Z]/)).toHaveLength(0);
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

  test("narrow layout keeps all 24 full names and a row click opens the detail", async () => {
    viewport.narrow = true;
    renderBoard(vi.fn(), quotedRows());
    await screen.findByTestId("theme-board");
    expect(screen.getAllByTestId(/^theme-board-row-/)).toHaveLength(24);
    const narrowRow = screen.getByTestId("theme-board-row-theme-1");
    expect(narrowRow.style.getPropertyValue("grid-template-columns")).toBe(
      "110px minmax(0,1fr) 56px 72px",
    );
    expect(Array.from(narrowRow.children).slice(2)).toHaveLength(2);
    for (const name of THEME_NAMES) {
      const index = THEME_NAMES.indexOf(name);
      const label = screen.getByTestId(`theme-board-name-theme-${index + 1}`);
      expect(label).toHaveTextContent(name);
      expect(label.className).not.toContain("truncate");
    }
    expect(screen.getByTestId("theme-board-row-theme-1")).toHaveTextContent("+0.50%");
    expect(screen.getByTestId("theme-board-breadth-narrow-theme-1")).toHaveTextContent(
      "H 58% · L 0%",
    );
    expect(screen.queryByTestId("theme-board-breadth-theme-1")).not.toBeInTheDocument();
    expect(screen.getByTestId("theme-board-period")).toBeInTheDocument();

    const board = screen.getByTestId("theme-board");
    fireEvent.click(screen.getByTestId("theme-board-row-theme-1"));
    expect(await screen.findByTestId("theme-board-member-AAA")).toHaveTextContent("3.0×");
    expect(screen.getByTestId("theme-board")).toBe(board);
  });

  test("narrow detail hides the chart beneath it without unmounting it, and closing restores the same node", async () => {
    viewport.narrow = true;
    renderBoard();
    const board = await screen.findByTestId("theme-board");
    fireEvent.click(screen.getByTestId("theme-board-row-theme-1"));

    await screen.findByTestId("theme-board-detail-card");
    const wrap = screen.getByTestId("theme-board-narrow-board-wrap");
    // Single surface while open: board mounted but hidden under the detail.
    expect(wrap.className).toContain("hidden");
    expect(wrap.contains(board)).toBe(true);
    expect(screen.getByTestId("theme-board")).toBe(board);
    expect(screen.getByTestId("theme-board-row-theme-1").className).toContain("ring-fin-primary");
    fireEvent.click(screen.getByTestId("theme-board-detail-close"));
    expect(screen.queryByTestId("theme-board-detail-card")).not.toBeInTheDocument();
    expect(wrap.className).not.toContain("hidden");
    expect(screen.getByTestId("theme-board")).toBe(board);
  });

  test("narrow footer stacks a nowrap legend above the note; wide footer stays one row", async () => {
    viewport.narrow = true;
    renderBoard();
    await screen.findByTestId("theme-board");
    const narrowFooter = screen.getByTestId("theme-board-legend");
    expect(narrowFooter.className).toContain("flex-col");
    const label = screen.getByTestId("theme-board-legend-text");
    expect(label.className).toContain("text-ui-micro");
    expect(label.className).toContain("whitespace-nowrap");
    expect(label.parentElement!.className).toContain("items-center");
    expect(narrowFooter).toHaveTextContent("bar = 1D change · length = |change|");
    expect(screen.getByTestId("theme-board-breadth-legend")).toHaveTextContent(
      "H/L = % within 5% of 52W high / 10% of 52W low",
    );
    cleanup();

    viewport.narrow = false;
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

  test("narrow H/L line titles both breadth and the median it does not show", async () => {
    viewport.narrow = true;
    renderBoard();
    await screen.findByTestId("theme-board");
    const breadth = screen.getByTestId("theme-board-breadth-narrow-theme-1");
    expect(breadth).toHaveTextContent("H 58% · L 0%");
    expect(breadth).toHaveAttribute(
      "title",
      "H 58% · L 0% · median 42% of 52W range",
    );
  });

  test("narrow detail uses a divider and surface step, not a nested bordered card", async () => {
    viewport.narrow = true;
    renderBoard();
    await screen.findByTestId("theme-board");
    fireEvent.click(screen.getByTestId("theme-board-row-theme-1"));
    const card = await screen.findByTestId("theme-board-detail-card");

    expect(card.className.split(/\s+/)).not.toContain("border");
    expect(card.className).toContain("border-t");
    expect(card.className).not.toContain("rounded-fin");
    expect(card.className).not.toContain("m-2");
    expect(card.style.getPropertyValue("background-color")).toBe(VIZ_PANEL);
  });

  test("fallback groups compute 52W breadth from snapshot rows (backend bounds, invalid excluded)", async () => {
    state.groupsHandler = () => Promise.resolve({ ...groupPayload(), groups: [] });
    const rows = [
      // Alpha: 3 valid of 7 — boundary high (95 = 0.95·100), boundary low
      // (55 = 1.10·50), one mid; the rest are invalid and leave the denominator.
      rangeRow("A1", "Alpha", 95, 100, 50, 3),
      rangeRow("A2", "Alpha", 55, 100, 50, 2),
      rangeRow("A3", "Alpha", 75, 100, 50, 1),
      rangeRow("A4", "Alpha", null, 100, 50, 0),
      rangeRow("A5", "Alpha", 100, null, 50, 0),
      rangeRow("A6", "Alpha", 0, 100, 50, 0),
      rangeRow("A7", "Alpha", 80, 50, 50, 0),
      // Beta: 4 valid, positions 10/20/30/100 -> even-count median 25.
      rangeRow("B1", "Beta", 60, 150, 50, 1),
      rangeRow("B2", "Beta", 70, 150, 50, 1),
      rangeRow("B3", "Beta", 80, 150, 50, 1),
      rangeRow("B4", "Beta", 150, 150, 50, 1),
      // Gamma: no valid rows -> all three stats null.
      rangeRow("G1", "Gamma", null, null, null, 1),
      rangeRow("G2", "Gamma", 10, 10, 10, 1),
    ];
    renderBoard(vi.fn(), rows);
    await screen.findByTestId("theme-board");

    // Fallback rows are slug-less, ordered Beta/Gamma (both +1.00%) then Alpha.
    expect(screen.getByTestId("theme-board-name-no-slug-0")).toHaveTextContent("Beta");
    expect(screen.getByTestId("theme-board-name-no-slug-1")).toHaveTextContent("Gamma");
    expect(screen.getByTestId("theme-board-name-no-slug-2")).toHaveTextContent("Alpha");

    const alpha = screen.getByTestId("theme-board-breadth-no-slug-2");
    expect(alpha).toHaveTextContent("H 33% · L 33%");
    expect(alpha).toHaveAttribute("title", "median 50% of 52W range");
    expect(screen.getByTestId("theme-board-row-no-slug-2").getAttribute("title")).toContain(
      "33% near 52W high · 33% near 52W low",
    );

    const beta = screen.getByTestId("theme-board-breadth-no-slug-0");
    expect(beta).toHaveTextContent("H 25% · L 0%");
    expect(beta).toHaveAttribute("title", "median 25% of 52W range");

    const gamma = screen.getByTestId("theme-board-breadth-no-slug-1");
    expect(gamma).toHaveTextContent("52W n/a");
    expect(gamma).not.toHaveTextContent("H —");
    expect(screen.getByTestId("theme-board-row-no-slug-1").getAttribute("title")).toContain(
      "52W n/a",
    );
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

  test("a poll keeps each theme's row node when the ranking reorders", async () => {
    state.groupsHandler = () => Promise.resolve({ ...groupPayload(), groups: [] });
    const [rows, setRows] = createSignal<MarketRow[]>([
      rangeRow("A1", "Alpha", 100, 110, 90, 2),
      rangeRow("B1", "Beta", 100, 110, 90, 1),
    ]);
    renderWithProviders(() => (
      <ThemeBoard rows={rows()} overallRows={rows()} onSymbolClick={vi.fn()} />
    ));
    await screen.findByTestId("theme-board");
    const rowFor = (name: string) =>
      screen.getByText(name).closest('[data-testid^="theme-board-row-"]') as HTMLElement;
    const alpha = rowFor("Alpha");

    // A fresh snapshot: new objects, and Alpha drops below Beta in the ranking.
    setRows([
      rangeRow("A1", "Alpha", 100, 110, 90, -1),
      rangeRow("B1", "Beta", 100, 110, 90, 5),
    ]);
    await flush();

    expect(rowFor("Alpha")).toBe(alpha);
    expect(alpha).toHaveAccessibleName(/-1\.00%/);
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
