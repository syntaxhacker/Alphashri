// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, within } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { createEffect, type JSX } from "solid-js";
import { UIProvider } from "@/ui";
import { MarketScreenerPanel } from "./MarketScreenerPanel";
import type { SectionDefinition } from "../../state/sections/types";
import type { SectionScanRow } from "./SectionTable";

const mocks = vi.hoisted(() => ({
  navigate: vi.fn(),
  openSymbol: vi.fn(),
  fetchSectionScan: vi.fn(),
  sections: [] as SectionDefinition[],
  hydrating: false,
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

vi.mock("./useMarketSnapshotSolid", () => ({
  // Literal mirrors MARKET_LIVE_POLL_MS in useMarketSnapshotSolid.ts (2_000); sync mock factory.
  MARKET_LIVE_POLL_MS: 2_000,
  MARKET_SAFETY_POLL_WHEN_HEALTHY_MS: 60_000,
  useMarketSnapshotSolid: () => ({
    snapshot: () => ({
      asOf: null,
      universe: "all_equity",
      total: 0,
      updateMode: "streaming",
      rows: [],
      totalBeforeFilter: 0,
      sectors: [],
      capTierCounts: {},
      aggregates: {
        breadth: {
          total: 0,
          loadedRows: 0,
          etfsExcluded: 0,
          advances: 0,
          declines: 0,
          unchanged: 0,
          newHighs: 0,
          newLows: 0,
          avgChange: null,
          medianChange: null,
          upVolumeCount: 0,
          downVolumeCount: 0,
          coverages: {
            change: { covered: 0, total: 0 },
            high52: { covered: 0, total: 0 },
            low52: { covered: 0, total: 0 },
            volume: { covered: 0, total: 0 },
          },
        },
      },
    }),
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
    snapshotVersion: () => null,
    applyExternalFrame: () => false,
  }),
  isLiveUniverse: () => true,
}));

vi.mock("./usePatternSummary", () => ({
  usePatternSummary: () => ({ summary: () => new Map(), loading: () => false }),
}));

vi.mock("../../api/valueScan", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api/valueScan")>();
  return { ...actual, valueScan: vi.fn(async () => ({
    market: "india", currency: "INR", as_of: "2026-11-25T09:00:00+05:30",
    scanned: 0, matched: 0, fields_complete: true, filters_applied: {},
    warnings: [], rows: [], sectors: [],
  })) };
});
vi.mock("../../api/userConfigs", () => ({
  getUserConfig: vi.fn(async () => null),
  putUserConfig: vi.fn(async (_s: string, c: unknown) => c),
  deleteUserConfig: vi.fn(async () => ({ scope: "", deleted: true })),
  UserConfigError: class UserConfigError extends Error { status = 0; code = ""; payload = undefined; },
}));
vi.mock("../../utils/loadEcharts", () => ({ loadEcharts: vi.fn() }));

vi.mock("../../api/sections", () => ({ fetchSectionScan: mocks.fetchSectionScan }));

vi.mock("../../state/sections/config", () => ({
  useSectionsConfig: () => ({
    config: () => ({ sections: mocks.sections, version: 1 }),
    setConfig: vi.fn(),
    upsert: vi.fn(),
    remove: vi.fn(),
    hydrated: () => !mocks.hydrating,
    status: () => "idle",
  }),
}));

// The real components are owned by another lane. These shallow stand-ins keep
// this suite about the tab's own wiring, not the table/modal internals.
vi.mock("./SectionTable", () => ({
  SectionTable: (props: {
    section: SectionDefinition;
    rows: unknown[];
    error?: string | null;
    loading?: boolean;
    borderless?: boolean;
    onOpenSymbol?: (symbol: string) => void;
  }) => {
    const el = document.createElement("div");
    const label = document.createElement("span");
    el.appendChild(label);
    el.setAttribute("data-testid", "section-table");
    el.setAttribute("data-section-id", props.section.id);
    // Reactive: the scan resolves after this stand-in is first constructed.
    createEffect(() => {
      el.setAttribute("data-borderless", props.borderless ? "true" : "false");
      el.setAttribute("data-rows", String(props.rows.length));
      el.setAttribute(
        "data-symbols",
        (props.rows as SectionScanRow[]).map((row) => row.symbol).join(","),
      );
      label.textContent = `${props.section.name}|${props.rows.length}|${props.error ?? ""}|${props.loading ? "loading" : ""}`;
    });
    if (props.onOpenSymbol) {
      const open = document.createElement("button");
      open.setAttribute("data-testid", `section-open-${props.section.id}`);
      open.onclick = () => props.onOpenSymbol!("TESTSYM");
      el.appendChild(open);
    }
    return el;
  },
}));

vi.mock(
  "./SectionManagerModal",
  () => ({
    SectionManagerModal: (props: { opened: boolean }) => {
      if (!props.opened) return null;
      const el = document.createElement("div");
      el.setAttribute("data-testid", "section-manager-modal");
      el.textContent = "Signal Sections";
      return el;
    },
  }),
  { virtual: true },
);

const section = (id: string, overrides: Partial<SectionDefinition> = {}): SectionDefinition => ({
  id,
  name: id,
  description: "test section",
  concept: "momentum_5m",
  side: "long",
  conditions: [{ metric: "change|5", op: "gte", value: 1.5 }],
  render: { type: "table", columns: ["symbol", "change|5"] },
  refreshSec: 60,
  enabled: true,
  pinned: false,
  ...overrides,
});

const scanResult = (overrides: Record<string, unknown> = {}) => ({
  market: "india",
  generated_at: "2026-11-25T09:00:00+05:30",
  row_count: 0,
  delayed_rows: 0,
  note: null,
  rows: [],
  ...overrides,
});

const scanRow = (symbol: string, signals: Record<string, boolean>): SectionScanRow => ({
  symbol,
  name: symbol,
  fields: { close: 100 },
  signals,
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

const matchesText = async (id: string): Promise<string> => {
  const card = await screen.findByTestId(`section-card-${id}`);
  return within(card).getByTestId(`section-card-matches-${id}`).textContent?.trim() ?? "";
};

function renderPanel(jsx: () => JSX.Element) {
  return render(() => <UIProvider>{jsx()}</UIProvider>);
}

async function openSectionsTab() {
  await fireEvent.click(within(screen.getByTestId("market-view-toggle")).getByText("Sections"));
}

afterEach(cleanup);

beforeEach(() => {
  vi.clearAllMocks();
  window.history.replaceState({}, "", "/");
  mocks.sections = [];
  mocks.hydrating = false;
  mocks.fetchSectionScan.mockResolvedValue(scanResult());
});

describe("MarketScreenerPanel — Sections tab", () => {
  test("adds a Sections tab beside the existing views and fetches on activation", async () => {
    const pinned = section("vwap-reclaim", { pinned: true });
    const plain = section("momentum-5m");
    mocks.sections = [plain, section("disabled", { enabled: false }), pinned];

    renderPanel(() => <MarketScreenerPanel />);

    expect(within(screen.getByTestId("market-view-toggle")).getByText("Sections")).toBeInTheDocument();
    await openSectionsTab();

    expect(screen.getByTestId("market-sections-region")).toBeInTheDocument();
    expect(screen.queryByTestId("market-search")).not.toBeInTheDocument();
    expect(mocks.fetchSectionScan).toHaveBeenCalledTimes(1);
    expect(mocks.fetchSectionScan).toHaveBeenCalledWith("india", [pinned, plain], true);
    const tables = await screen.findAllByTestId("section-table");
    expect(tables).toHaveLength(2);
    expect(tables.map((t) => t.getAttribute("data-section-id"))).toEqual([
      "vwap-reclaim",
      "momentum-5m",
    ]);
  });

  test("names every section card above its table without a second bordered card", async () => {
    mocks.sections = [
      section("vwap-reclaim", { name: "VWAP Reclaim" }),
      section("momentum-5m", { name: "Momentum 5m + RVOL" }),
    ];
    renderPanel(() => <MarketScreenerPanel />);
    await openSectionsTab();

    for (const def of mocks.sections) {
      const card = await screen.findByTestId(`section-card-${def.id}`);
      const heading = within(card).getByTestId(`section-card-heading-${def.id}`);
      const name = within(card).getByTestId(`section-name-${def.id}`);
      const table = within(card).getByTestId("section-table");

      expect(name).toHaveTextContent(def.name);
      // A shrink-0 flex header above a flex-1 table cannot overlap the table.
      expect(heading.className).toContain("flex");
      expect(heading.className).toContain("shrink-0");
      expect(card.className).toContain("flex-col");
      expect(name.parentElement).toBe(heading);
      expect(heading.parentElement).toBe(card);
      const children = Array.from(card.children);
      expect(children.indexOf(heading)).toBeLessThan(children.indexOf(table));
      // One border per card: the embedded table drops its own border.
      expect(table).toHaveAttribute("data-borderless", "true");
    }
  });

  test("each card's match count equals the rows it renders for that section's signal", async () => {
    mocks.sections = [
      section("vwap-reclaim", { name: "VWAP Reclaim" }),
      section("momentum-5m", { name: "Momentum 5m" }),
    ];
    mocks.fetchSectionScan.mockResolvedValue(
      scanResult({
        row_count: 5,
        rows: [
          scanRow("AAA", { "vwap-reclaim": true }),
          scanRow("BBB", { "vwap-reclaim": true, "momentum-5m": true }),
          scanRow("CCC", { "momentum-5m": true }),
          scanRow("DDD", { "unrelated": true }),
          scanRow("EEE", { "vwap-reclaim": true }),
        ],
      }),
    );
    renderPanel(() => <MarketScreenerPanel />);
    await openSectionsTab();

    for (const [id, symbols] of [
      ["vwap-reclaim", "AAA,BBB,EEE"],
      ["momentum-5m", "BBB,CCC"],
    ] as const) {
      const card = await screen.findByTestId(`section-card-${id}`);
      const table = within(card).getByTestId("section-table");
      const count = Number((await matchesText(id)).match(/\d+/)?.[0]);

      expect(table).toHaveAttribute("data-rows", String(count));
      expect(table).toHaveAttribute("data-symbols", symbols);
      expect(count).toBe(symbols.split(",").length);
      // A row carrying only another section's signal is never in either card.
      expect(table.getAttribute("data-symbols")).not.toContain("DDD");
    }
  });

  test("pluralizes one match against zero and many matches", async () => {
    mocks.sections = [
      section("vwap-reclaim", { name: "VWAP Reclaim" }),
      section("momentum-5m", { name: "Momentum 5m" }),
      section("rvol-spike", { name: "RVOL Spike" }),
    ];
    mocks.fetchSectionScan.mockResolvedValue(
      scanResult({
        row_count: 3,
        rows: [
          scanRow("AAA", { "vwap-reclaim": true, "momentum-5m": true }),
          scanRow("BBB", { "vwap-reclaim": true }),
          scanRow("CCC", { "vwap-reclaim": true }),
        ],
      }),
    );
    renderPanel(() => <MarketScreenerPanel />);
    await openSectionsTab();

    expect(await matchesText("vwap-reclaim")).toBe("3 matches");
    expect(await matchesText("momentum-5m")).toBe("1 match");
    expect(await matchesText("rvol-spike")).toBe("0 matches");
  });

  test("renders the section name as a level-3 semantic heading", async () => {
    mocks.sections = [section("vwap-reclaim", { name: "VWAP Reclaim" })];
    renderPanel(() => <MarketScreenerPanel />);
    await openSectionsTab();

    const card = await screen.findByTestId("section-card-vwap-reclaim");
    const name = within(card).getByTestId("section-name-vwap-reclaim");
    expect(name.tagName).toBe("H3");
    expect(within(card).getByRole("heading", { level: 3, name: "VWAP Reclaim" })).toBe(name);
  });

  test("refreshes explicitly with one request per market, and forwards the delayed opt-in", async () => {
    mocks.sections = [section("momentum-5m")];
    renderPanel(() => <MarketScreenerPanel />);
    await openSectionsTab();
    expect(mocks.fetchSectionScan).toHaveBeenCalledTimes(1);

    await fireEvent.click(screen.getByTestId("market-sections-refresh"));
    expect(mocks.fetchSectionScan).toHaveBeenCalledTimes(2);

    // Delayed is on by default; toggling it off must forward streaming-only.
    expect(screen.getByTestId("market-sections-allow-delayed")).toHaveAttribute(
      "aria-pressed",
      "true",
    );
    await fireEvent.click(screen.getByTestId("market-sections-allow-delayed"));
    await fireEvent.click(screen.getByTestId("market-sections-refresh"));
    expect(mocks.fetchSectionScan).toHaveBeenCalledTimes(3);
    expect(mocks.fetchSectionScan).toHaveBeenLastCalledWith(
      "india",
      [mocks.sections[0]],
      false,
    );
  });

  test("collapses an empty section list to a single reason line", async () => {
    mocks.sections = [];
    renderPanel(() => <MarketScreenerPanel />);
    await openSectionsTab();

    expect(screen.getByTestId("market-sections-empty")).toHaveTextContent(/no (enabled )?sections/i);
    expect(screen.queryAllByTestId("section-table")).toHaveLength(0);
    expect(mocks.fetchSectionScan).not.toHaveBeenCalled();
  });

  test("shows the failure reason and Retry instead of an empty table", async () => {
    mocks.sections = [section("momentum-5m")];
    mocks.fetchSectionScan.mockRejectedValue(new Error("scanner upstream unavailable"));
    renderPanel(() => <MarketScreenerPanel />);
    await openSectionsTab();

    expect(await screen.findByTestId("market-sections-error")).toHaveTextContent(
      "scanner upstream unavailable",
    );
    expect(screen.queryAllByTestId("section-table")).toHaveLength(0);

    await fireEvent.click(screen.getByTestId("market-sections-retry"));
    expect(mocks.fetchSectionScan).toHaveBeenCalledTimes(2);
  });

  test("surfaces the delayed-data note and count", async () => {
    mocks.sections = [section("momentum-5m")];
    mocks.fetchSectionScan.mockResolvedValue(
      scanResult({
        delayed_rows: 2,
        row_count: 3,
        note: "Including 2 delayed row(s); data may be up to 15 minutes old.",
      }),
    );
    renderPanel(() => <MarketScreenerPanel />);
    await openSectionsTab();

    expect(await screen.findByTestId("market-sections-note")).toHaveTextContent(
      "Including 2 delayed row(s)",
    );
    expect(screen.getByTestId("market-sections-delayed")).toHaveTextContent("2");
  });

  test("+ Add section opens the manager modal", async () => {
    renderPanel(() => <MarketScreenerPanel />);
    await openSectionsTab();

    expect(screen.queryByTestId("section-manager-modal")).not.toBeInTheDocument();
    await fireEvent.click(screen.getByTestId("market-sections-add"));
    expect(await screen.findByTestId("section-manager-modal")).toBeInTheDocument();
  });

  test("forwards selectAndOpen to every section table so a symbol opens the chart dock", async () => {
    mocks.sections = [section("vwap-reclaim"), section("momentum-5m")];
    renderPanel(() => <MarketScreenerPanel />);
    await openSectionsTab();

    const tables = await screen.findAllByTestId("section-table");
    expect(tables).toHaveLength(2);
    for (const table of tables) {
      const id = table.getAttribute("data-section-id")!;
      await fireEvent.click(within(table).getByTestId(`section-open-${id}`));
    }

    expect(mocks.openSymbol).toHaveBeenCalledTimes(2);
    // Section rows carry no exchange — dock default path, pinned shape.
    expect(mocks.openSymbol).toHaveBeenCalledWith("TESTSYM", "chart", undefined);
  });

  test("an america section row forwards the \"usa\" label to selectAndOpen", async () => {
    mocks.sections = [section("vwap-reclaim")];
    renderPanel(() => <MarketScreenerPanel />);
    const input = screen
      .getByTestId("market-universe-select")
      .querySelector("input") as HTMLInputElement;
    fireEvent.focus(input);
    const listbox = document.getElementById(input.getAttribute("aria-controls")!)!;
    const option = (label: string) =>
      [...listbox.querySelectorAll<HTMLElement>('[role="option"]')].find(
        (candidate) => candidate.textContent?.trim() === label,
      )!;
    // Pick USA, then drop the default so USA is the primary universe. The
    // option row is the widget (the inner checkbox was removed for
    // nested-interactive a11y).
    const clickOption = (label: string) => fireEvent.click(option(label));
    clickOption("USA");
    clickOption("India · All NSE");
    fireEvent.keyDown(input, { key: "Escape" });
    await openSectionsTab();

    const table = await screen.findByTestId("section-table");
    await fireEvent.click(within(table).getByTestId("section-open-vwap-reclaim"));

    expect(mocks.fetchSectionScan).toHaveBeenCalledWith("america", [mocks.sections[0]], true);
    expect(mocks.openSymbol).toHaveBeenCalledTimes(1);
    expect(mocks.openSymbol).toHaveBeenCalledWith("TESTSYM", "chart", "usa");
  });

  test("a superseded market switch never paints the previous market's sections", async () => {
    mocks.sections = [section("vwap-reclaim")];
    const india = deferred<ReturnType<typeof scanResult>>();
    const usa = deferred<ReturnType<typeof scanResult>>();
    let call = 0;
    mocks.fetchSectionScan.mockImplementation(() => {
      call += 1;
      return call === 1 ? india.promise : usa.promise;
    });

    renderPanel(() => <MarketScreenerPanel />);
    await openSectionsTab();

    const input = screen
      .getByTestId("market-universe-select")
      .querySelector("input") as HTMLInputElement;
    fireEvent.focus(input);
    const listbox = document.getElementById(input.getAttribute("aria-controls")!)!;
    const option = (label: string) =>
      [...listbox.querySelectorAll<HTMLElement>('[role="option"]')].find(
        (candidate) => candidate.textContent?.trim() === label,
      )!;
    fireEvent.click(option("USA"));
    fireEvent.click(option("India · All NSE"));
    fireEvent.keyDown(input, { key: "Escape" });
    await new Promise((r) => setTimeout(r, 10));
    expect(call).toBeGreaterThanOrEqual(2);

    usa.resolve(
      scanResult({ market: "america", row_count: 1, rows: [scanRow("USA1", { "vwap-reclaim": true })] }),
    );
    const table = await screen.findByTestId("section-table");
    expect(table).toHaveAttribute("data-symbols", "USA1");

    // The India read settles last: without a generation guard it would win.
    india.resolve(
      scanResult({ market: "india", row_count: 1, rows: [scanRow("IND1", { "vwap-reclaim": true })] }),
    );
    await new Promise((r) => setTimeout(r, 10));
    expect(screen.getByTestId("section-table")).toHaveAttribute("data-symbols", "USA1");
  });

  test("switching back to Table restores the market chrome", async () => {
    mocks.sections = [section("momentum-5m")];
    renderPanel(() => <MarketScreenerPanel />);
    await openSectionsTab();
    await fireEvent.click(within(screen.getByTestId("market-view-toggle")).getByText("Table"));

    expect(screen.queryByTestId("market-sections-region")).not.toBeInTheDocument();
    expect(screen.getByTestId("market-search")).toBeInTheDocument();
  });
});
