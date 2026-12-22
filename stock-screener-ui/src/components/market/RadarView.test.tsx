// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import { typeSize } from "@/ui";
import type { SectorGroupsMultiPeriodPayload } from "@/api/sector";
import type { VisRenderProps } from "./MarketMapView";
import {
  clearRadarCache,
  formatAxisMax,
  RADAR_CACHE_TTL_MS,
  RADAR_PERIODS,
  RADAR_SERIES_DASH,
  RADAR_SERIES_INKS,
  radarAxisMaxima,
  radarRadius,
  radarSectorSeries,
  RadarView,
} from "./RadarView";

const sectorMock = vi.hoisted(() => ({ fetchSectorGroupsMultiPeriod: vi.fn() }));

vi.mock("@/api/sector", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/api/sector")>();
  return {
    ...actual,
    fetchSectorGroupsMultiPeriod: sectorMock.fetchSectorGroupsMultiPeriod,
  };
});

const mockedFetchGroups = sectorMock.fetchSectorGroupsMultiPeriod;

// The component reads the OS preference through matchMedia (useMediaQuery).
const media = vi.hoisted(() => ({ reducedMotion: false }));
vi.stubGlobal("matchMedia", (query: string) => ({
  matches: query.includes("prefers-reduced-motion") ? media.reducedMotion : false,
  media: query,
  onchange: null,
  addListener: () => {},
  removeListener: () => {},
  addEventListener: () => {},
  removeEventListener: () => {},
  dispatchEvent: () => false,
}) as unknown as MediaQueryList);

/** Per-sector change by period. |1D| ranks: Finance 3.2, Tech 2.4, Energy 1.8, Pharma 1.5, Auto 0.9, Metal 0.4. */
const SECTOR_RETURNS: Record<string, Record<string, number>> = {
  Technology: { "1D": 2.4, "1W": 3.1, "1M": 6.2, "3M": 9.5, "6M": 14.2, "1Y": 22.0 },
  Finance: { "1D": -3.2, "1W": -1.4, "1M": 0.8, "3M": 4.4, "6M": 7.8, "1Y": 12.5 },
  Energy: { "1D": 1.8, "1W": -2.2, "1M": -4.5, "3M": -1.2, "6M": 2.6, "1Y": 5.1 },
  Pharma: { "1D": -1.5, "1W": 0.6, "1M": 2.3, "3M": 5.5, "6M": 9.9, "1Y": 16.4 },
  Auto: { "1D": 0.9, "1W": 1.2, "1M": 1.9, "3M": 3.3, "6M": 5.7, "1Y": 8.8 },
  Metal: { "1D": -0.4, "1W": -0.9, "1M": -1.1, "3M": -2.2, "6M": -3.3, "1Y": -4.4 },
};

function defaultGroups(period: string): SectorGroupsMultiPeriodPayload["groups_by_period"][string] {
  return Object.entries(SECTOR_RETURNS).map(([name, returns]) => ({
    name,
    change: returns[period] ?? 0,
    stock_count: 10,
    advances: 5,
    declines: 5,
  }));
}

function multiPayload(
  market: string,
  periods: readonly string[],
  groupsFor: (period: string) => ReturnType<typeof defaultGroups> = defaultGroups,
): SectorGroupsMultiPeriodPayload {
  return {
    classify: "sector",
    market,
    periods: periods as SectorGroupsMultiPeriodPayload["periods"],
    last_updated: "2026-12-21T10:00:00+05:30",
    groups_by_period: Object.fromEntries(
      periods.map((period) => [period, groupsFor(period)]),
    ) as SectorGroupsMultiPeriodPayload["groups_by_period"],
  };
}

function mockDefaultGroups(): void {
  mockedFetchGroups.mockImplementation(async (params) =>
    multiPayload(
      String(params?.market ?? "india"),
      params?.periods ?? RADAR_PERIODS,
    ),
  );
}

function renderView(props: Partial<VisRenderProps> = {}) {
  return renderWithProviders(() => <RadarView rows={[]} {...props} />);
}

/** Series name → polygon opacity, for isolation assertions. */
function seriesOpacity(): Record<string, string> {
  return Object.fromEntries(
    screen.getAllByTestId("radar-series").map((group) => [
      group.getAttribute("data-series")!,
      group.querySelector('[data-testid="radar-polygon"]')!.getAttribute("opacity")!,
    ]),
  );
}

function expectOnlyIsolated(target: string): void {
  for (const [name, opacity] of Object.entries(seriesOpacity())) {
    expect(opacity, name).toBe(name === target ? "1" : "0.22");
  }
}

function expectAllFull(): void {
  for (const [name, opacity] of Object.entries(seriesOpacity())) {
    expect(opacity, name).toBe("1");
  }
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

beforeEach(() => {
  vi.clearAllMocks();
  clearRadarCache();
  media.reducedMotion = false;
});

afterEach(cleanup);

describe("RadarView data", () => {
  test("shows skeletons while the one multi-period request is in flight and aborts it on unmount", () => {
    let signal: AbortSignal | undefined;
    mockedFetchGroups.mockImplementation((params) => {
      signal = params?.signal;
      return deferred<SectorGroupsMultiPeriodPayload>().promise;
    });

    const { unmount } = renderView();

    expect(screen.getByTestId("radar-loading")).toBeInTheDocument();
    expect(screen.getAllByTestId("radar-skeleton-row")).toHaveLength(4);
    expect(screen.queryByTestId("radar-chart")).not.toBeInTheDocument();
    // ONE request for all six periods.
    expect(mockedFetchGroups).toHaveBeenCalledTimes(1);
    expect(signal).toBeDefined();
    expect(signal!.aborted).toBe(false);

    unmount();
    expect(signal!.aborted).toBe(true);
  });

  test("renders the top-5 legend, one polygon per sector and the same values in the table", async () => {
    mockDefaultGroups();
    renderView();

    expect(await screen.findByTestId("radar-chart")).toBeInTheDocument();

    expect(mockedFetchGroups).toHaveBeenCalledTimes(1);
    expect(mockedFetchGroups.mock.calls[0]![0]).toMatchObject({
      classify: "sector",
      market: "india",
      periods: [...RADAR_PERIODS],
    });

    // Legend: ranked by |1D|, the weakest sector (Metal) dropped, colour + name.
    const legend = screen.getAllByTestId("radar-legend-item");
    expect(legend.map((item) => item.getAttribute("data-series"))).toEqual([
      "Finance",
      "Technology",
      "Energy",
      "Pharma",
      "Auto",
    ]);
    legend.forEach((item) => expect(item.textContent).toContain(item.getAttribute("data-series")!));
    expect(legend[0]!.textContent).toContain("-3.20%");

    // Polygons and their vertices: five closed shapes over six axes.
    expect(screen.getAllByTestId("radar-polygon")).toHaveLength(5);
    expect(screen.getAllByTestId("radar-vertex")).toHaveLength(30);
    expect(document.querySelectorAll("linearGradient")).toHaveLength(5);
    expect(screen.getAllByTestId("radar-axis-label").map((label) => label.textContent)).toEqual([
      ...RADAR_PERIODS,
    ]);

    // Measured symmetric axis scale: max |change| per period rounded up to 0.5.
    expect(screen.getByTestId("radar-chart").getAttribute("data-axis-maxes")).toBe(
      "3.5,3.5,6.5,9.5,14.5,22",
    );
    expect(screen.getAllByTestId("radar-axis-max").map((label) => label.textContent)).toEqual([
      "±3.5%",
      "±3.5%",
      "±6.5%",
      "±9.5%",
      "±14.5%",
      "±22%",
    ]);

    // Table: sector rows × period columns, signed percentages as text.
    expect(screen.getAllByTestId("radar-table-row")).toHaveLength(5);
    const cells = screen.getAllByTestId("radar-table-cell");
    expect(cells).toHaveLength(30);
    const cell = (sector: string, period: string) =>
      cells.find(
        (node) =>
          node.getAttribute("data-sector") === sector && node.getAttribute("data-period") === period,
      );
    expect(cell("Technology", "1D")).toHaveTextContent("+2.40%");
    expect(cell("Finance", "1D")).toHaveTextContent("-3.20%");
    expect(cell("Energy", "1M")).toHaveTextContent("-4.50%");
    expect(cell("Auto", "1Y")).toHaveTextContent("+8.80%");
    // The zero ring is the middle of every symmetric axis.
    expect(screen.getByTestId("radar-zero-ring")).toBeInTheDocument();
    expect(screen.getByTestId("radar-zero-label")).toHaveTextContent("0");
  });

  test("renders the empty state when no period has a sector", async () => {
    mockedFetchGroups.mockImplementation(async (params) =>
      multiPayload(String(params?.market ?? "india"), params?.periods ?? RADAR_PERIODS, () => []),
    );
    renderView();

    expect(await screen.findByTestId("radar-empty")).toBeInTheDocument();
    expect(screen.queryByTestId("radar-chart")).not.toBeInTheDocument();
  });

  test("shows the error, then Retry loads the profiles", async () => {
    let failing = true;
    mockedFetchGroups.mockImplementation(async (params) => {
      if (failing) throw new Error("Sector groups unavailable");
      return multiPayload(String(params?.market ?? "india"), params?.periods ?? RADAR_PERIODS);
    });
    renderView();

    expect(await screen.findByTestId("radar-error")).toHaveTextContent("Sector groups unavailable");
    expect(screen.queryByTestId("radar-chart")).not.toBeInTheDocument();

    failing = false;
    fireEvent.click(screen.getByTestId("radar-retry"));

    expect(await screen.findByTestId("radar-chart")).toBeInTheDocument();
    // Nothing was cached from the failed round: the retry refetches once.
    expect(mockedFetchGroups).toHaveBeenCalledTimes(2);
    expect(screen.queryByTestId("radar-error")).not.toBeInTheDocument();
  });

  test("a market switch refetches with the other market", async () => {
    mockDefaultGroups();
    const { unmount } = renderView();
    await screen.findByTestId("radar-chart");
    expect(mockedFetchGroups.mock.calls[0]![0]!.market).toBe("india");

    unmount();
    renderView({ currency: "USD" });
    await screen.findByTestId("radar-chart");
    expect(mockedFetchGroups).toHaveBeenCalledTimes(2);
    expect(mockedFetchGroups.mock.calls[1]![0]!.market).toBe("america");
  });

  test("reuses the 5-minute per-market cache across remounts until it is cleared", async () => {
    expect(RADAR_CACHE_TTL_MS).toBe(5 * 60_000);
    mockDefaultGroups();
    const first = renderView();
    await screen.findByTestId("radar-chart");
    expect(mockedFetchGroups).toHaveBeenCalledTimes(1);
    first.unmount();

    renderView();
    await screen.findByTestId("radar-chart");
    expect(mockedFetchGroups).toHaveBeenCalledTimes(1);

    clearRadarCache();
    cleanup();
    renderView();
    await screen.findByTestId("radar-chart");
    expect(mockedFetchGroups).toHaveBeenCalledTimes(2);
  });
});

describe("RadarView motion", () => {
  test("drops the enter animation under prefers-reduced-motion", async () => {
    mockDefaultGroups();
    media.reducedMotion = true;
    renderView();
    await screen.findByTestId("radar-chart");

    expect(screen.getByTestId("radar-body")).toHaveAttribute("data-reduced-motion", "true");
    expect(screen.getByTestId("radar-chart").querySelector("style")).toBeNull();
  });

  test("keeps the enter animation when motion is allowed", async () => {
    mockDefaultGroups();
    renderView();
    await waitFor(() => expect(screen.queryByTestId("radar-chart")).toBeInTheDocument());

    expect(screen.getByTestId("radar-body")).toHaveAttribute("data-reduced-motion", "false");
    const style = screen.getByTestId("radar-chart").querySelector("style");
    expect(style?.textContent).toContain("animation");
    expect(style?.textContent).toContain("radar-");
  });

  test("the enter animation scales the series in from the radar centre", async () => {
    mockDefaultGroups();
    renderView();
    await waitFor(() => expect(screen.queryByTestId("radar-chart")).toBeInTheDocument());
    const css = screen.getByTestId("radar-chart").querySelector("style")?.textContent ?? "";
    expect(css).toContain("scale(");
    expect(css).toContain("transform-box: view-box");
    expect(css).toContain("transform-origin");
  });

  test("hovering a legend entry isolates its series and dims the rest", async () => {
    mockDefaultGroups();
    renderView();
    await screen.findByTestId("radar-chart");
    const button = screen.getAllByTestId("radar-legend-button")[0]!;
    const target = button.getAttribute("data-series")!;

    fireEvent.mouseEnter(button);
    expectOnlyIsolated(target);

    fireEvent.mouseLeave(button);
    expectAllFull();
  });

  test("legend entries are native buttons, so focus isolates the series from the keyboard", async () => {
    mockDefaultGroups();
    renderView();
    await screen.findByTestId("radar-chart");

    // Valid list semantics: list > listitem > native button.
    const legend = screen.getByTestId("radar-legend");
    expect(legend).toHaveAttribute("role", "list");
    const items = screen.getAllByTestId("radar-legend-item");
    expect(items).toHaveLength(5);
    const buttons = items.map((item) => {
      expect(item).toHaveAttribute("role", "listitem");
      const button = item.querySelector("button");
      expect(button).not.toBeNull();
      expect(button!.tagName).toBe("BUTTON");
      expect(button!.getAttribute("tabindex")).not.toBe("-1");
      return button!;
    });

    const target = buttons[1]!.getAttribute("data-series")!;
    fireEvent.focus(buttons[1]!);
    expect(buttons[1]!).toHaveAttribute("aria-pressed", "true");
    expectOnlyIsolated(target);

    // Enter toggles isolation off while focused, Space brings it back.
    fireEvent.keyDown(buttons[1]!, { key: "Enter" });
    expect(buttons[1]!).toHaveAttribute("aria-pressed", "false");
    expectAllFull();
    fireEvent.keyDown(buttons[1]!, { key: " " });
    expectOnlyIsolated(target);

    // Blur clears whatever focus left active.
    fireEvent.blur(buttons[1]!);
    expectAllFull();
  });

  test("series carry distinct stroke inks and dash signatures, not colour alone", async () => {
    mockDefaultGroups();
    renderView();
    await screen.findByTestId("radar-chart");

    const polygons = screen.getAllByTestId("radar-polygon");
    expect(polygons).toHaveLength(RADAR_SERIES_INKS.length);
    const inks = polygons.map((polygon) => polygon.getAttribute("stroke"));
    // Five distinct stroke colours...
    expect(new Set(inks).size).toBe(inks.length);
    // ...and five distinct dash signatures, so only one series is solid.
    const dashes = polygons.map((polygon) => polygon.getAttribute("stroke-dasharray"));
    expect(new Set(dashes).size).toBe(dashes.length);
    expect(dashes.filter((dash) => dash !== null)).toHaveLength(dashes.length - 1);
    // The drawn signatures are exactly the declared pattern set (null = solid).
    expect(new Set(dashes.map((dash) => dash ?? undefined))).toEqual(
      new Set(RADAR_SERIES_DASH),
    );

    // The legend swatch repeats the same ink + dash, so the key matches the chart.
    const swatches = screen.getAllByTestId("radar-legend-swatch");
    expect(new Set(swatches.map((swatch) => swatch.getAttribute("stroke")))).toEqual(
      new Set(inks),
    );
    expect(new Set(swatches.map((swatch) => swatch.getAttribute("stroke-dasharray")))).toEqual(
      new Set(dashes),
    );
  });

  test("axis ticks use the micro type token and stay inside the chart box", async () => {
    mockDefaultGroups();
    renderView();
    const chart = await screen.findByTestId("radar-chart");
    const [, , width, height] = chart.getAttribute("viewBox")!.split(" ").map(Number);
    const micro = typeSize("micro");
    expect(micro).toBe(12);

    const ticks = [
      ...screen.getAllByTestId("radar-axis-max"),
      screen.getByTestId("radar-zero-label"),
    ];
    for (const tick of ticks) {
      expect(tick.getAttribute("font-size")).toBe(`${micro}px`);
      const x = Number(tick.getAttribute("x"));
      const y = Number(tick.getAttribute("y"));
      const text = tick.textContent ?? "";
      const anchor = tick.getAttribute("text-anchor");
      // Mono advance is ~0.6em; 0.62 keeps the width estimate on the safe side.
      const estimatedWidth = text.length * micro * 0.62;
      expect(x, text).toBeGreaterThanOrEqual(0);
      expect(y, text).toBeGreaterThanOrEqual(0);
      expect(y, text).toBeLessThanOrEqual(height!);
      if (anchor === "start") {
        expect(x + estimatedWidth, text).toBeLessThanOrEqual(width!);
      } else if (anchor === "end") {
        expect(x - estimatedWidth, text).toBeGreaterThanOrEqual(0);
      } else {
        expect(x - estimatedWidth / 2, text).toBeGreaterThanOrEqual(0);
        expect(x + estimatedWidth / 2, text).toBeLessThanOrEqual(width!);
      }
    }
    // Period labels share the token too.
    for (const label of screen.getAllByTestId("radar-axis-label")) {
      expect(label.getAttribute("font-size")).toBe(`${micro}px`);
    }
  });
});

describe("radar helpers", () => {
  test("ranks by |1D|, breaks ties by name, drops sectors past the limit and assigns inks in order", () => {
    const series = radarSectorSeries(
      {
        "1D": [
          { name: "Beta", change: 1, stock_count: 1, advances: 1, declines: 0 },
          { name: "Alpha", change: -1, stock_count: 1, advances: 0, declines: 1 },
          { name: "Gamma", change: 3, stock_count: 1, advances: 1, declines: 0 },
          { name: "Delta", change: 2, stock_count: 1, advances: 1, declines: 0 },
          { name: "Epsilon", change: 0.5, stock_count: 1, advances: 1, declines: 0 },
          { name: "Zeta", change: 0.1, stock_count: 1, advances: 1, declines: 0 },
        ],
        "1W": [{ name: "Alpha", change: 4, stock_count: 1, advances: 1, declines: 0 }],
      },
      5,
    );
    expect(series.map((entry) => entry.name)).toEqual([
      "Gamma",
      "Delta",
      "Alpha",
      "Beta",
      "Epsilon",
    ]);
    expect(series.map((entry) => entry.color)).toEqual([...RADAR_SERIES_INKS]);
    // Missing periods stay null (a dash in the table), never a fabricated zero.
    expect(series[2]!.values).toEqual([-1, 4, null, null, null, null]);
    expect(radarSectorSeries({})).toEqual([]);
    // Non-numeric or blank group names are not sectors.
    expect(
      radarSectorSeries({
        "1D": [
          { name: "  ", change: 1, stock_count: 1, advances: 1, declines: 0 },
          { name: "Broken", change: Number.NaN, stock_count: 1, advances: 1, declines: 0 },
        ],
      }),
    ).toEqual([]);
  });

  test("rounds each axis max up to the next half step with a 0.5 floor", () => {
    const series = radarSectorSeries({
      "1D": [
        { name: "A", change: 4.64, stock_count: 1, advances: 1, declines: 0 },
        { name: "B", change: -3.2, stock_count: 1, advances: 1, declines: 0 },
      ],
      "1W": [
        { name: "A", change: 0.2, stock_count: 1, advances: 1, declines: 0 },
        { name: "B", change: 0.3, stock_count: 1, advances: 1, declines: 0 },
      ],
    });
    expect(radarAxisMaxima(series)).toEqual([5, 0.5, 0.5, 0.5, 0.5, 0.5]);
    expect(radarAxisMaxima([])).toEqual([0.5, 0.5, 0.5, 0.5, 0.5, 0.5]);
    expect(formatAxisMax(5)).toBe("5");
    expect(formatAxisMax(7.5)).toBe("7.5");
  });

  test("maps signed values symmetrically: −max centre, 0 middle ring, +max outer", () => {
    expect(radarRadius(-10, 10, 100)).toBe(0);
    expect(radarRadius(0, 10, 100)).toBe(50);
    expect(radarRadius(10, 10, 100)).toBe(100);
    expect(radarRadius(5, 10, 100)).toBe(75);
    expect(radarRadius(-5, 10, 100)).toBe(25);
    // Clamps past the axis and treats missing values as zero.
    expect(radarRadius(99, 10, 100)).toBe(100);
    expect(radarRadius(null, 10, 100)).toBe(50);
    // A degenerate axis falls back to 1 instead of dividing by zero.
    expect(radarRadius(0, 0, 100)).toBe(50);
  });
});
