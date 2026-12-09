// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { JSX } from "solid-js";
import { UIProvider } from "@/ui";
import { MarketScreenerPanel } from "./MarketScreenerPanel";
import type { SectionDefinition } from "../../state/sections/types";
import type { SectionScanRow } from "./SectionTable";

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  openSymbol: vi.fn(),
  fetchSectionScan: vi.fn(),
  sections: [] as SectionDefinition[],
}));

vi.mock("@solidjs/router", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, useNavigate: () => mocks.navigate };
});

vi.mock("../common/symbolDockContext", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    useSymbolDock: () => ({
      preview: vi.fn(),
      endPreview: vi.fn(),
      open: mocks.openSymbol,
      close: vi.fn(),
      pinned: false,
      setOutlet: vi.fn(),
      symbol: () => null,
    }),
  };
});

vi.mock("./useMarketSnapshotSolid", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    useMarketSnapshotSolid: () => ({
      rows: () => [],
      total: () => 0,
      updateMode: () => "streaming",
      asOf: () => null,
      isLoading: () => false,
      error: () => null,
      refresh: vi.fn(),
      stale: () => false,
      ageSec: () => null,
      warming: () => false,
    }),
    isLiveUniverse: () => true,
  };
});

vi.mock("./usePatternSummary", () => ({
  usePatternSummary: () => ({ summary: () => new Map(), loading: () => false }),
}));

vi.mock("../../api/valueScan", () => ({
  valueScan: vi.fn(async () => ({
    market: "india",
    currency: "INR",
    as_of: "2026-11-25T09:00:00+05:30",
    scanned: 0,
    matched: 0,
    fields_complete: true,
    filters_applied: {},
    warnings: [],
    rows: [],
    sectors: [],
  })),
}));
vi.mock("../../api/userConfigs", () => ({
  getUserConfig: vi.fn(async () => null),
  putUserConfig: vi.fn(async (_s: string, c: unknown) => c),
  deleteUserConfig: vi.fn(async () => ({ scope: "", deleted: true })),
  UserConfigError: class UserConfigError extends Error {
    status = 0;
    code = "";
    payload = undefined;
  },
}));
vi.mock("../../utils/loadEcharts", () => ({ loadEcharts: vi.fn() }));
vi.mock("../../api/sections", () => ({ fetchSectionScan: mocks.fetchSectionScan }));
vi.mock("../../state/sections/config", () => ({
  useSectionsConfig: () => ({
    config: () => ({ sections: mocks.sections, version: 1 }),
    setConfig: vi.fn(),
    upsert: vi.fn(),
    remove: vi.fn(),
    hydrated: () => true,
    status: () => "idle",
  }),
}));
vi.mock(
  "./SectionManagerModal",
  () => ({ SectionManagerModal: () => null }),
  { virtual: true },
);

const section: SectionDefinition = {
  id: "momentum-5m",
  name: "Momentum 5m",
  description: "Five-minute momentum",
  concept: "momentum_5m",
  side: "long",
  conditions: [{ metric: "change|5", op: "gt", value: 0 }],
  render: { type: "table", columns: ["close", "change|5"] },
  refreshSec: 60,
  enabled: true,
  pinned: false,
};

const rows: SectionScanRow[] = Array.from({ length: 4 }, (_, i) => ({
  symbol: `SYM-${String(i).padStart(3, "0")}`,
  name: `Symbol ${i}`,
  fields: { close: 100 + i, "change|5": 0.5 },
  signals: { momentum_5m: i === 0 },
}));

const SCROLL_OWNER = /(?:^|\s)overflow-x-(?:auto|scroll)(?:\s|$)/;
const TAB_LABELS = ["Table", "Vis", "Deep Value", "Sections"];

afterEach(() => cleanup());

beforeEach(() => {
  vi.clearAllMocks();
  window.history.replaceState({}, "", "/");
  mocks.sections = [section];
  mocks.fetchSectionScan.mockResolvedValue({
    market: "india",
    generated_at: "2026-11-25T09:00:00+05:30",
    row_count: rows.length,
    delayed_rows: 0,
    note: null,
    rows,
  });
  // A 390px viewport: every max-width media query in the panel reports narrow.
  vi.stubGlobal("matchMedia", (query: string) => ({
    matches: /max-width/.test(query),
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
});

describe("Screener tab strip at 390px", () => {
  test("one scroll owner and one cue make every tab reachable without clipping", async () => {
    render(() => <UIProvider>{<MarketScreenerPanel /> as JSX.Element}</UIProvider>);

    const strip = screen.getByTestId("market-view-toggle");
    for (const label of TAB_LABELS) {
      expect(within(strip).getByText(label), label).toBeInTheDocument();
    }
    expect(strip.className).toMatch(SCROLL_OWNER);
    expect(strip.className).not.toContain("overflow-hidden");
    // Labels cannot compress: no "Deep V" / absent "Sections" at rest.
    for (const button of strip.querySelectorAll("button")) {
      expect(button.className, button.textContent ?? "").toContain("min-w-max");
      expect(button.className, button.textContent ?? "").toContain("whitespace-nowrap");
    }

    // §8.3 pill: the view toggle moved from the toolbar into the floating
    // pill inside main, and the segmented track remains the ONE scroll
    // owner (the pill root itself must not scroll — no nested scrollers).
    const pill = screen.getByTestId("market-view-pill");
    expect(pill.contains(strip)).toBe(true);
    expect(screen.getByTestId("market-toolbar").contains(strip)).toBe(false);
    expect(pill.className).not.toMatch(SCROLL_OWNER);
    const owners = [...pill.querySelectorAll<HTMLElement>("*")].filter((el) =>
      SCROLL_OWNER.test(el.className),
    );
    expect(owners).toEqual([strip]);

    Object.defineProperty(strip, "clientWidth", { configurable: true, value: 150 });
    Object.defineProperty(strip, "scrollWidth", { configurable: true, value: 330 });
    Object.defineProperty(strip, "scrollLeft", {
      configurable: true,
      writable: true,
      value: 0,
    });
    window.dispatchEvent(new Event("resize"));

    const cues = screen.getAllByTestId("market-view-scroll");
    expect(cues).toHaveLength(1);
    expect(cues[0]).toBeVisible();
    expect(screen.getAllByRole("button", { name: "Scroll tabs" })).toHaveLength(1);

    fireEvent.click(cues[0]!);
    expect(strip.scrollLeft).toBeGreaterThan(0);

    await fireEvent.click(within(strip).getByText("Sections"));
    expect(within(strip).getByText("Sections").closest("button")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
  });

  test("in Vis mode both pill tracks are bounded scrollports and nothing paints outside the pill", async () => {
    render(() => <UIProvider>{<MarketScreenerPanel /> as JSX.Element}</UIProvider>);

    const strip = screen.getByTestId("market-view-toggle");
    await fireEvent.click(within(strip).getByText("Vis"));

    const pill = screen.getByTestId("market-view-pill");
    // The pill is a fixed-height visual shell: its content scrolls inside the
    // two segmented tracks, never by spilling past the pill's border.
    expect(pill.className).toContain("overflow-hidden");
    expect(pill.className).not.toMatch(SCROLL_OWNER);

    // The view toggle gets the same bounded cell as the vis selector, so its
    // w-full track resolves to the cell width instead of the sum of min-w-max
    // items pushing the vis selector off the pill's right edge at 390px.
    const viewCell = screen.getByTestId("market-view-cell");
    expect(viewCell.className).toContain("min-w-0");
    expect(viewCell.className).toContain("[&>div]:w-full");
    expect(viewCell.className).toContain("[&>div]:max-w-full");
    expect(viewCell.contains(strip)).toBe(true);
    expect(strip.parentElement?.parentElement).toBe(viewCell);

    const visSelector = screen.getByTestId("market-vis-selector");
    expect(visSelector.className).toMatch(SCROLL_OWNER);
    expect(strip.className).toMatch(SCROLL_OWNER);

    // At 390px the two tracks must not share one squeezed row: the pill
    // stacks them full-width (each track keeps its min-w-max chips whole),
    // and main reserves the taller two-row band so nothing renders under it.
    expect(pill).toHaveClass("flex-col");
    expect(pill.className).not.toContain("h-8");
    expect(screen.getByTestId("market-vis-selector-cell")).toHaveClass("flex-1");
    expect(screen.getByTestId("market-main-column")).toHaveClass("pt-[88px]");
    const owners = [...pill.querySelectorAll<HTMLElement>("*")].filter((el) =>
      SCROLL_OWNER.test(el.className),
    );
    expect(owners).toEqual([strip, visSelector]);
  });
});
