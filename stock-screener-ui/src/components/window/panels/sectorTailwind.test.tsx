// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@solidjs/testing-library";
import type { Accessor } from "solid-js";
import { RouterContext } from "@solidjs/router";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { UIProvider } from "@/ui";
import type { MarketSnapshot } from "@/types/marketScreener";
import type { RotationRow } from "@/types/rotation";
import type { DockPanelContext } from "../../dock/types";
import { quadrantBySector, SECTOR_TAILWIND_PANEL } from "./sectorTailwind";

const ctl = vi.hoisted(() => ({
  fetchRotationOverview: vi.fn(),
  refresh: vi.fn(),
  acquire: vi.fn(),
  release: vi.fn(),
  entry: null as unknown,
  setSnapshot: null as unknown as (snapshot: MarketSnapshot | null) => void,
  setLoading: null as unknown as (value: boolean) => void,
  setError: null as unknown as (error: Error | null) => void,
}));

// The snapshot boundary is the shared hub entry the panel acquires; the mock
// mirrors the real hub contract (one stable entry per universe).
vi.mock("./marketSnapshotHub", async () => {
  const { createSignal } = await import("solid-js");
  const [snapshot, setSnapshot] = createSignal<MarketSnapshot | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal<Error | null>(null);
  ctl.setSnapshot = setSnapshot;
  ctl.setLoading = setLoading;
  ctl.setError = setError;
  const hook = {
    snapshot,
    rows: () => [],
    total: () => 0,
    updateMode: () => null,
    asOf: () => null,
    isLoading: loading,
    error,
    refresh: ctl.refresh,
    lastUpdated: () => null,
    stale: () => false,
    ageSec: () => null,
    warming: () => false,
    snapshotVersion: () => null,
    applyExternalFrame: () => false,
  };
  const entries = new Map<string, { hook: typeof hook; refs: number; dispose: () => void }>();
  return {
    acquireMarketSnapshot: (universe: string) => {
      ctl.acquire(universe);
      let entry = entries.get(universe);
      if (!entry) {
        entry = { hook, refs: 1, dispose: () => {} };
        entries.set(universe, entry);
      }
      ctl.entry = entry;
      return entry;
    },
    releaseMarketSnapshot: (entry: unknown) => ctl.release(entry),
  };
});

vi.mock("@/api/rotation", () => ({
  fetchRotationOverview: (...args: unknown[]) => ctl.fetchRotationOverview(...args),
}));

function rotationRow(id: string, name: string, quadrant: RotationRow["quadrant"]): RotationRow {
  return {
    id,
    name,
    kind: "sector",
    slug: null,
    category: "Technology",
    members: 12,
    covered: 12,
    returns: { "1D": 1, "1W": 2, "1M": 3, "3M": 4, "6M": 5, YTD: 6, "1Y": 7 },
    rs_1m: 60,
    rs_1w: 55,
    rs_pct: 72,
    mom_pct: 74,
    rank: 1,
    rank_delta: 0,
    breadth: 60,
    rel_volume: 1.1,
    quadrant,
    status: "heating",
    top_movers: [{ symbol: "TCS", change: 1.2 }],
  };
}

const ROTATION_RESPONSE = {
  market: "india",
  kind: "sector",
  period: "1M",
  benchmark: "NIFTY",
  last_updated: "2026-12-11T10:00:00Z",
  regime: {
    benchmark: "NIFTY",
    benchmark_change: 0.4,
    benchmark_1m: 1.2,
    vix: 14.2,
    vix_change: -0.3,
    breadth: 55,
    label: "ON",
  },
  counts: { booming: 1, heating: 0, cooling: 0, dumping: 0, neutral: 1 },
  rows: [rotationRow("sector-alpha", "Alpha", "leading"), rotationRow("sector-beta", "Beta", "lagging")],
};

const AGGREGATES = {
  sector_period: [
    {
      sector: "Alpha",
      n: 120,
      cells: [
        { period: "1D", median: 7.5, n: 110 },
        { period: "1W", median: -1.25, n: 115 },
        { period: "1M", median: 0, n: 120 },
      ],
    },
    {
      sector: "Beta",
      n: 80,
      cells: [
        { period: "1D", median: -2.5, n: 80 },
        { period: "1W", median: 3, n: 75 },
        { period: "1M", median: -3, n: 70 },
      ],
    },
    {
      sector: "Gamma",
      n: 10,
      cells: [
        { period: "1D", median: 0.5, n: 9 },
        { period: "1W", median: 0.25, n: 9 },
        { period: "1M", median: 0.75, n: 9 },
      ],
    },
  ],
};

const snapshotWith = (aggregates: Record<string, unknown>): MarketSnapshot => ({
  asOf: "2026-12-11T10:00:00Z",
  universe: "all_equity",
  total: 210,
  updateMode: "streaming",
  rows: [],
  aggregates,
});

const CTX: Accessor<DockPanelContext> = () => ({ market: "india" });

function renderPanel(ctx: Accessor<DockPanelContext> = CTX) {
  return render(() => (
    <UIProvider>{SECTOR_TAILWIND_PANEL.mount(ctx, { data: () => undefined, commands: {} })}</UIProvider>
  ));
}

// RouterContext.Provider + navigatorFactory mock — the SectorTable drill
// test pattern; satisfies the panel's Router guard without a real <Router>.
function renderPanelWithNavigate(navigate: (to: string) => void) {
  return render(() => (
    <RouterContext.Provider value={{ navigatorFactory: () => navigate } as never}>
      <UIProvider>{SECTOR_TAILWIND_PANEL.mount(CTX, { data: () => undefined, commands: {} })}</UIProvider>
    </RouterContext.Provider>
  ));
}

beforeEach(() => {
  ctl.setSnapshot(snapshotWith(AGGREGATES));
  ctl.setLoading(false);
  ctl.setError(null);
  ctl.fetchRotationOverview.mockReset();
  ctl.fetchRotationOverview.mockResolvedValue(ROTATION_RESPONSE);
  ctl.refresh.mockReset();
  ctl.acquire.mockClear();
  ctl.release.mockClear();
});

afterEach(() => cleanup());

describe("sectorTailwind — pure quadrant mapping and spec", () => {
  it("maps normalised sector names to quadrants, first duplicate wins, junk ignored", () => {
    const bogus = { ...rotationRow("x", "Bogus", "leading"), quadrant: "sideways" } as unknown as RotationRow;
    const blank = { ...rotationRow("y", "  ", "lagging") };
    const map = quadrantBySector([
      rotationRow("a", "  Alpha   Sector ", "leading"),
      rotationRow("b", "alpha sector", "lagging"),
      blank,
      bogus,
      rotationRow("c", "Beta", "weakening"),
    ]);
    expect(map.get("alpha sector")).toBe("leading");
    expect(map.get("beta")).toBe("weakening");
    expect(map.has("bogus")).toBe(false);
    expect(map.size).toBe(2);
    expect(quadrantBySector(null).size).toBe(0);
    expect(quadrantBySector(undefined).size).toBe(0);
  });

  it("exposes the registration-ready spec identity", () => {
    expect(SECTOR_TAILWIND_PANEL.id).toBe("sector.tailwind");
    expect(SECTOR_TAILWIND_PANEL.title).toBe("SECTOR TAILWIND");
    expect(SECTOR_TAILWIND_PANEL.page).toBe("sector");
    expect(SECTOR_TAILWIND_PANEL.singleton).toBe(false);
  });
});

describe("sectorTailwind panel", () => {
  it("renders the panel title zero times in the body — the window chrome (spec title) is the single title", async () => {
    renderPanel();
    await screen.findByTestId("sector-tailwind-value-alpha-1D");

    // Bare panel renders have no window chrome, so the body must carry no
    // title leaf at all; the chrome renders SECTOR_TAILWIND_PANEL.title once.
    const titleLeaves = screen.queryAllByText(
      (_content, el) =>
        !!el &&
        el.childElementCount === 0 &&
        (el.textContent ?? "").trim().toLowerCase() === "sector tailwind",
    );
    expect(titleLeaves).toHaveLength(0);
    expect(SECTOR_TAILWIND_PANEL.title).toBe("SECTOR TAILWIND");
    // Description/counter/footer survive the title removal.
    expect(screen.getByTestId("sector-tailwind-count")).toBeInTheDocument();
    expect(screen.getByTestId("sector-tailwind-note-text")).toBeInTheDocument();
    const refreshBtn = screen.getByTestId("sector-tailwind-refresh");
    expect(refreshBtn.querySelector("svg")).not.toBeNull();
    expect(refreshBtn.querySelector("svg")).toHaveAttribute("aria-hidden", "true");
    expect(refreshBtn).not.toHaveTextContent("⟳");
    expect(refreshBtn.textContent?.trim()).toBe("");
  });

  it("renders the snapshot matrix with per-period extents and a quadrant chip on matched rows only", async () => {
    renderPanel();

    await waitFor(() =>
      expect(screen.getByTestId("sector-tailwind-chip-alpha")).toHaveTextContent("LEADING"),
    );
    expect(screen.getByTestId("sector-tailwind-chip-alpha")).toHaveAttribute(
      "data-quadrant",
      "leading",
    );
    expect(screen.getByTestId("sector-tailwind-chip-beta")).toHaveTextContent("LAGGING");
    expect(screen.getByTestId("sector-tailwind-chip-beta")).toHaveAttribute(
      "data-quadrant",
      "lagging",
    );
    // Gamma has no rotation row: no chip is fabricated for it.
    expect(screen.queryByTestId("sector-tailwind-chip-gamma")).not.toBeInTheDocument();
    expect(screen.queryAllByTestId(/^sector-tailwind-chip-/)).toHaveLength(2);

    // Matrix columns and shipped medians come from snapshot aggregates.
    expect(screen.getByTestId("sector-tailwind-head-1D")).toHaveTextContent("1D");
    expect(screen.getByTestId("sector-tailwind-head-1W")).toHaveTextContent("1W");
    expect(screen.getByTestId("sector-tailwind-head-1M")).toHaveTextContent("1M");
    expect(screen.getByTestId("sector-tailwind-head-extent-1D")).toHaveTextContent("±7.50%");
    expect(screen.getByTestId("sector-tailwind-head-extent-1W")).toHaveTextContent("±3.00%");
    expect(screen.getByTestId("sector-tailwind-head-extent-1M")).toHaveTextContent("±3.00%");
    expect(screen.getByTestId("sector-tailwind-value-alpha-1D")).toHaveTextContent("+7.50%");
    expect(screen.getByTestId("sector-tailwind-value-beta-1M")).toHaveTextContent("-3.00%");

    // Header context and count come from the desk market + shipped membership.
    const panel = screen.getByTestId("sector-tailwind-panel");
    expect(panel).toHaveTextContent("NIFTY 50");
    expect(screen.getByTestId("sector-tailwind-count")).toHaveTextContent("3 sectors · 210 stocks");
    expect(screen.getByTestId("sector-tailwind-note-rotation")).toHaveTextContent(
      "chip = rotation quadrant",
    );

    // Sources: hub universe from the ctx market, rotation fetch params exact.
    expect(ctl.acquire.mock.calls[0]?.[0]).toBe("all_equity");
    expect(ctl.fetchRotationOverview.mock.calls[0]?.[0]).toMatchObject({
      market: "india",
      kind: "sector",
      minMembers: 1,
      limit: 48,
    });
  });

  it("chips ride along when the matrix re-sorts by a period column", async () => {
    renderPanel();
    await waitFor(() => expect(screen.getByTestId("sector-tailwind-chip-alpha")).toBeInTheDocument());

    fireEvent.click(screen.getByTestId("sector-tailwind-head-1W"));

    await waitFor(() =>
      expect(
        screen.getAllByTestId(/^sector-tailwind-row-/).map((el) => el.getAttribute("data-testid")),
      ).toEqual(["sector-tailwind-row-beta", "sector-tailwind-row-gamma", "sector-tailwind-row-alpha"]),
    );
    expect(screen.getByTestId("sector-tailwind-row-alpha")).toContainElement(
      screen.getByTestId("sector-tailwind-chip-alpha"),
    );
    expect(screen.getByTestId("sector-tailwind-row-beta")).toContainElement(
      screen.getByTestId("sector-tailwind-chip-beta"),
    );
    expect(screen.getByTestId("sector-tailwind-chip-alpha")).toHaveTextContent("LEADING");
  });

  it("row click (and Enter) navigates to the market screener seeded with the encoded sector", async () => {
    const navigate = vi.fn();
    ctl.setSnapshot(
      snapshotWith({
        sector_period: [
          {
            sector: "Oil & Gas",
            n: 12,
            cells: [
              { period: "1D", median: 2.5, n: 10 },
              { period: "1W", median: 1, n: 10 },
              { period: "1M", median: -1, n: 10 },
            ],
          },
        ],
      }),
    );
    renderPanelWithNavigate(navigate);

    // Slug testid is preserved even though the sector name rides as row id.
    const row = await screen.findByTestId("sector-tailwind-row-oil-gas");
    expect(row.tagName).toBe("BUTTON");

    fireEvent.click(row);
    expect(navigate).toHaveBeenCalledTimes(1);
    expect(navigate).toHaveBeenCalledWith("/screener/market?sector=Oil%20%26%20Gas");

    fireEvent.keyDown(row, { key: "Enter" });
    expect(navigate).toHaveBeenCalledTimes(2);
    expect(navigate).toHaveBeenLastCalledWith("/screener/market?sector=Oil%20%26%20Gas");
  });

  it("rows stay inert divs outside a Router (bare renders keep the guard)", async () => {
    renderPanel();
    const row = await screen.findByTestId("sector-tailwind-row-alpha");
    expect(row.tagName).toBe("DIV");
    fireEvent.click(row);
    expect(screen.getByTestId("sector-tailwind-row-alpha")).toBeInTheDocument();
  });

  it("projects chips when the snapshot arrives after the rotation flight", async () => {
    ctl.setSnapshot(null);
    ctl.setLoading(true);
    renderPanel();

    expect(screen.getByTestId("sector-tailwind-loading")).toBeInTheDocument();
    await waitFor(() => expect(ctl.fetchRotationOverview).toHaveBeenCalledTimes(1));

    ctl.setSnapshot(snapshotWith(AGGREGATES));
    ctl.setLoading(false);

    await waitFor(() =>
      expect(screen.getByTestId("sector-tailwind-chip-beta")).toHaveTextContent("LAGGING"),
    );
    expect(screen.getByTestId("sector-tailwind-value-alpha-1D")).toHaveTextContent("+7.50%");
  });

  it("degrades to the matrix alone with an honest note when rotation fails", async () => {
    ctl.fetchRotationOverview.mockReset();
    ctl.fetchRotationOverview.mockRejectedValue(new Error("rotation feed exploded"));
    renderPanel();

    await waitFor(() =>
      expect(screen.getByTestId("sector-tailwind-note-rotation")).toHaveTextContent(
        "rotation quadrant unavailable (period medians only)",
      ),
    );
    expect(screen.getByTestId("sector-tailwind-value-alpha-1D")).toHaveTextContent("+7.50%");
    expect(screen.queryAllByTestId(/^sector-tailwind-chip-/)).toHaveLength(0);
  });

  it("says the quadrant is loading while the flight is pending, matrix already visible", async () => {
    ctl.fetchRotationOverview.mockImplementationOnce(() => new Promise(() => {}));
    renderPanel();

    await waitFor(() => expect(screen.getByTestId("sector-tailwind-value-alpha-1D")).toBeInTheDocument());
    expect(screen.getByTestId("sector-tailwind-note-rotation")).toHaveTextContent(
      "rotation quadrant loading…",
    );
    expect(screen.queryAllByTestId(/^sector-tailwind-chip-/)).toHaveLength(0);
  });

  it("renders a defined loading state before the snapshot lands", () => {
    ctl.setSnapshot(null);
    ctl.setLoading(true);
    renderPanel();

    expect(screen.getByTestId("sector-tailwind-loading")).toHaveTextContent(
      "Loading sector tailwind…",
    );
    expect(screen.queryByTestId("sector-tailwind")).not.toBeInTheDocument();
  });

  it("renders the snapshot error with a retry that force-refreshes", async () => {
    ctl.setSnapshot(null);
    ctl.setError(new Error("snapshot exploded"));
    renderPanel();

    expect(screen.getByTestId("sector-tailwind-error")).toHaveTextContent("snapshot exploded");
    fireEvent.click(screen.getByTestId("sector-tailwind-error-retry"));
    expect(ctl.refresh.mock.calls[0]?.[0]).toBe(true);
    await waitFor(() => expect(ctl.fetchRotationOverview.mock.calls.length).toBeGreaterThan(1));
  });

  it("renders a defined empty state with a refresh action when no aggregates ship", () => {
    ctl.setSnapshot(snapshotWith({ sector_period: [] }));
    renderPanel();

    expect(screen.getByTestId("sector-tailwind-empty")).toHaveTextContent("No sector period data.");
    const refresh = screen.getByTestId("sector-tailwind-empty-refresh");
    expect(refresh).toBeEnabled();
    fireEvent.click(refresh);
    expect(ctl.refresh.mock.calls[0]?.[0]).toBe(true);
  });

  it("an america ctx acquires the US universe, fetches america rotation and shows the S&P 500 context", async () => {
    renderPanel(() => ({ market: "america" }));

    await waitFor(() =>
      expect(screen.getByTestId("sector-tailwind-chip-alpha")).toHaveTextContent("LEADING"),
    );
    expect(ctl.acquire.mock.calls.map((call) => call[0])).toContain("us");
    expect(ctl.fetchRotationOverview.mock.calls[0]?.[0]).toMatchObject({ market: "america" });
    expect(screen.getByTestId("sector-tailwind-panel")).toHaveTextContent("S&P 500");
  });

  it("releases the hub entry it acquired on unmount", async () => {
    const mounted = renderPanel();
    await waitFor(() => expect(screen.getByTestId("sector-tailwind-chip-alpha")).toBeInTheDocument());

    const before = ctl.release.mock.calls.length;
    mounted.unmount();
    expect(ctl.release.mock.calls.length).toBeGreaterThan(before);
    expect(ctl.release.mock.calls.at(-1)?.[0]).toBe(ctl.entry);
  });
});
