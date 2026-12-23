// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, screen, waitFor } from "@solidjs/testing-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import type { MarketRow, MarketSnapshot, MarketUniverse } from "@/types/marketScreener";
import { MarketBreadthPill } from "./MarketBreadthPill";

const hubCtl = vi.hoisted(() => ({
  acquire: vi.fn(),
  release: vi.fn(),
  setSnapshot: null as ((snapshot: MarketSnapshot | null) => void) | null,
  setLoading: null as ((loading: boolean) => void) | null,
  setStale: null as ((stale: boolean) => void) | null,
}));

vi.mock("../window/panels/marketSnapshotHub", async () => {
  const { createSignal } = await import("solid-js");
  const [snapshot, setSnapshot] = createSignal<MarketSnapshot | null>(null);
  const [isLoading, setIsLoading] = createSignal(false);
  const [isStale, setIsStale] = createSignal(false);
  hubCtl.setSnapshot = setSnapshot;
  hubCtl.setLoading = setIsLoading;
  hubCtl.setStale = setIsStale;
  return {
    acquireMarketSnapshot: (universe: MarketUniverse) => {
      hubCtl.acquire(universe);
      return {
        refs: 1,
        dispose: () => {},
        hook: {
          snapshot,
          rows: () => snapshot()?.rows ?? [],
          total: () => snapshot()?.total ?? 0,
          updateMode: () => snapshot()?.updateMode ?? null,
          asOf: () => snapshot()?.asOf ?? null,
          isLoading,
          error: () => null,
          refresh: () => {},
          lastUpdated: () => snapshot()?.asOf ?? null,
          stale: isStale,
          ageSec: () => null,
          warming: () => false,
        },
      };
    },
    releaseMarketSnapshot: (entry: unknown) => hubCtl.release(entry),
  };
});

const AS_OF = "2026-12-10T09:41:07+05:30";

function breadthSnapshot(
  advances: number | null,
  declines: number | null,
  overrides: Partial<MarketSnapshot> = {},
): MarketSnapshot {
  return {
    asOf: AS_OF,
    universe: "all_equity",
    total: 100,
    updateMode: "streaming",
    rows: [],
    aggregates: {
      breadth: {
        total: 100,
        loaded_rows: 100,
        advances,
        declines,
        unchanged: 0,
      },
    },
    ...overrides,
  };
}

function row(change: number | null, etf = false): MarketRow {
  return { symbol: "X", change, etf } as unknown as MarketRow;
}

function renderPill() {
  return renderWithProviders(() => <MarketBreadthPill />);
}

beforeEach(() => {
  hubCtl.acquire.mockClear();
  hubCtl.release.mockClear();
  hubCtl.setSnapshot?.(null);
  hubCtl.setLoading?.(false);
  hubCtl.setStale?.(false);
});

afterEach(() => cleanup());

describe("MarketBreadthPill", () => {
  it("renders the advancing share from server aggregates.breadth, with title time", () => {
    hubCtl.setSnapshot?.(breadthSnapshot(62, 38));
    renderPill();

    const pill = screen.getByTestId("market-breadth-pill");
    expect(pill).toHaveTextContent("▲ 62% advancing");
    expect(pill).toHaveAttribute("data-band", "positive");
    expect(pill.className).toContain("text-fin-positive");
    expect(pill).toHaveAttribute("title", "Market breadth: 62 advancing of 100 · updated 09:41:07");
    expect(hubCtl.acquire).toHaveBeenCalledWith("all_equity");
  });

  it("carries the summary as sr-only text, not aria-label on the generic span (axe aria-prohibited-attr)", () => {
    hubCtl.setSnapshot?.(breadthSnapshot(62, 38));
    renderPill();

    const pill = screen.getByTestId("market-breadth-pill");
    expect(pill.tagName).toBe("SPAN");
    expect(pill).not.toHaveAttribute("aria-label");
    expect(pill.querySelector(".sr-only")).toHaveTextContent(
      "Market breadth: 62 advancing of 100 · updated 09:41:07",
    );
    // Visible text preserved verbatim, hidden from AT so it is not read twice.
    expect(pill.querySelector('[aria-hidden="true"]')).toHaveTextContent("▲ 62% advancing");
  });

  it("excludes unchanged from the denominator on the server path", () => {
    // 62/38 split plus 50 unchanged over 150 eligible: share is of adv+dec.
    hubCtl.setSnapshot?.(
      breadthSnapshot(62, 38, {
        total: 150,
        aggregates: {
          breadth: { total: 150, loaded_rows: 150, advances: 62, declines: 38, unchanged: 50 },
        },
      }),
    );
    renderPill();

    expect(screen.getByTestId("market-breadth-pill")).toHaveTextContent("62% advancing");
    expect(screen.getByTestId("market-breadth-pill")).toHaveAttribute(
      "title",
      "Market breadth: 62 advancing of 100 · updated 09:41:07",
    );
  });

  it("bands: >55 positive, 55 and 45 muted, <45 negative (displayed percent)", () => {
    const cases = [
      { advances: 56, band: "positive", cls: "text-fin-positive" },
      { advances: 55, band: "muted", cls: "text-fin-text-muted" },
      { advances: 45, band: "muted", cls: "text-fin-text-muted" },
      { advances: 44, band: "negative", cls: "text-fin-negative" },
    ] as const;
    for (const { advances, band, cls } of cases) {
      hubCtl.setSnapshot?.(breadthSnapshot(advances, 100 - advances));
      const { unmount } = renderPill();
      const pill = screen.getByTestId("market-breadth-pill");
      expect(pill, `${advances}%`).toHaveAttribute("data-band", band);
      expect(pill.className).toContain(cls);
      unmount();
    }
  });

  it("falls back to hub rows when aggregates are absent, excluding flat/missing/ETF rows", () => {
    const rows: MarketRow[] = [
      ...Array.from({ length: 62 }, () => row(1.5)),
      ...Array.from({ length: 38 }, () => row(-0.5)),
      ...Array.from({ length: 10 }, () => row(0)),
      ...Array.from({ length: 5 }, () => row(null)),
      ...Array.from({ length: 3 }, () => row(2, true)),
    ];
    hubCtl.setSnapshot?.({
      asOf: AS_OF,
      universe: "all_equity",
      total: rows.length,
      updateMode: "streaming",
      rows,
      aggregates: null,
    });
    renderPill();

    const pill = screen.getByTestId("market-breadth-pill");
    expect(pill).toHaveTextContent("▲ 62% advancing");
    expect(pill).toHaveAttribute("title", "Market breadth: 62 advancing of 100 · updated 09:41:07");
  });

  it("stays hidden with no data and while the first load is in flight", () => {
    hubCtl.setLoading?.(true);
    renderPill();
    expect(screen.queryByTestId("market-breadth-pill")).not.toBeInTheDocument();
  });

  it("stays hidden when server breadth is present but unreliable (null counts)", () => {
    hubCtl.setSnapshot?.(
      breadthSnapshot(null, null, { rows: [row(1), row(1), row(-1)] }),
    );
    renderPill();
    expect(screen.queryByTestId("market-breadth-pill")).not.toBeInTheDocument();
  });

  it("stays visible while a later poll reloads (cached data is not gated on isLoading)", () => {
    hubCtl.setSnapshot?.(breadthSnapshot(62, 38));
    hubCtl.setLoading?.(true);
    renderPill();
    expect(screen.getByTestId("market-breadth-pill")).toHaveTextContent("62% advancing");
  });

  it("updates on a hub tick", async () => {
    hubCtl.setSnapshot?.(breadthSnapshot(62, 38));
    renderPill();
    expect(screen.getByTestId("market-breadth-pill")).toHaveTextContent("▲ 62% advancing");

    hubCtl.setSnapshot?.(
      breadthSnapshot(30, 70, { asOf: "2026-12-10T09:42:08+05:30" }),
    );
    await waitFor(() => {
      expect(screen.getByTestId("market-breadth-pill")).toHaveTextContent("▼ 30% advancing");
    });
    const pill = screen.getByTestId("market-breadth-pill");
    expect(pill).toHaveAttribute("data-band", "negative");
    expect(pill).toHaveAttribute("title", "Market breadth: 30 advancing of 100 · updated 09:42:08");
  });

  it("omits the updated segment when as_of is missing instead of fabricating a time", () => {
    hubCtl.setSnapshot?.(breadthSnapshot(62, 38, { asOf: null }));
    renderPill();
    expect(screen.getByTestId("market-breadth-pill")).toHaveAttribute(
      "title",
      "Market breadth: 62 advancing of 100",
    );
  });

  it("marks an aged snapshot as stale in the summary, not just with a timestamp", () => {
    hubCtl.setSnapshot?.(breadthSnapshot(62, 38));
    hubCtl.setStale?.(true);
    renderPill();
    expect(screen.getByTestId("market-breadth-pill")).toHaveAttribute(
      "title",
      "Market breadth: 62 advancing of 100 · updated 09:41:07 · stale",
    );
  });

  it("releases the hub entry on unmount", () => {
    hubCtl.setSnapshot?.(breadthSnapshot(62, 38));
    const { unmount } = renderPill();
    unmount();
    expect(hubCtl.release).toHaveBeenCalledTimes(1);
  });
});
