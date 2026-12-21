// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, screen, waitFor, within } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import { CHART_POSITIVE } from "./visuals/chartPalette";
import type { SectorHistoryResponse } from "../../../types/sectorHistory";
import { SectorHistoryTab } from "./SectorHistoryTab";

const { mockFetchSectorHistory, labCapture } = vi.hoisted(() => ({
  mockFetchSectorHistory: vi.fn(),
  labCapture: {
    bands: undefined as unknown,
    bandTransitions: undefined as unknown,
    transitionN: undefined as unknown,
    series: undefined as unknown,
  },
}));

vi.mock("../../../api/sectorHistory", () => ({
  fetchSectorHistory: (...args: unknown[]) => mockFetchSectorHistory(...args),
}));

// Wrap (not replace) the real lab so these tests can assert the exact props
// SectorHistoryTab hands it, without depending on the lab's internals.
vi.mock("./HistoryLab", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./HistoryLab")>();
  const { createEffect } = await import("solid-js");
  return {
    ...actual,
    HistoryLab: (props: Record<string, unknown>) => {
      createEffect(() => {
        labCapture.bands = props.bands;
        labCapture.bandTransitions = props.bandTransitions;
        labCapture.transitionN = props.transitionN;
        labCapture.series = props.series;
      });
      return actual.HistoryLab(props as never);
    },
  };
});

vi.mock("./visuals/SectorRankHeatmap", () => ({
  SectorRankHeatmap: (props: { months: string[]; showSummary?: boolean }) => (
    <div data-testid="sector-rank-heatmap" data-show-summary={String(props.showSummary)}>
      {props.months.length} months
    </div>
  ),
  SectorRankSummary: () => <div data-testid="sector-rank-summary" />,
}));

vi.mock("./visuals/SeasonalityHeatmap", () => ({
  SeasonalityHeatmap: () => <div data-testid="seasonality-heatmap" />,
}));

vi.mock("./visuals/PersistenceMatrix", () => ({
  PersistenceMatrix: (props: { transitionCount?: number }) => (
    <div
      data-testid="persistence-matrix"
      data-transition-count={props.transitionCount == null ? "none" : String(props.transitionCount)}
    />
  ),
}));

vi.mock("./visuals/RotationTimeline", () => ({
  RotationTimeline: () => <div data-testid="rotation-timeline" />,
}));

vi.mock("./visuals/MiniSparkline", () => ({
  MiniSparkline: () => <span data-testid="mini-sparkline" />,
}));

vi.mock("./visuals/RankTransitionSankey", () => ({
  RankTransitionSankey: (props: { showHeader?: boolean }) => (
    <div data-testid="rank-transition-sankey" data-show-header={String(props.showHeader)} />
  ),
}));

vi.mock("./visuals/MonthlyMovers", () => ({
  MonthlyMovers: (props: { showHeader?: boolean }) => (
    <div data-testid="monthly-movers" data-show-header={String(props.showHeader)} />
  ),
}));

vi.mock("./visuals/UnderwaterDrawdown", () => ({
  UnderwaterDrawdown: (props: { sector: string; showHeader?: boolean }) => (
    <div
      data-testid="underwater-drawdown"
      data-sector={props.sector}
      data-show-header={String(props.showHeader)}
    />
  ),
}));

vi.mock("./visuals/SeasonalityRadial", () => ({
  SeasonalityRadial: (props: { sector: string; showHeader?: boolean }) => (
    <div
      data-testid="seasonality-radial"
      data-sector={props.sector}
      data-show-header={String(props.showHeader)}
    />
  ),
}));

vi.mock("./visuals/RelativeStrength", () => ({
  RelativeStrength: (props: { sector: string; showHeader?: boolean }) => (
    <div
      data-testid="relative-strength"
      data-sector={props.sector}
      data-show-header={String(props.showHeader)}
    />
  ),
}));

vi.mock("./visuals/RelativeStrengthTrail", () => ({
  RelativeStrengthTrail: (props: { sector: string; showHeader?: boolean }) => (
    <div
      data-testid="relative-strength-trail"
      data-sector={props.sector}
      data-show-header={String(props.showHeader)}
    />
  ),
}));

const BANDS = [
  { id: "top", label: "Top 3", min_rank: 1, max_rank: 3 },
  { id: "mid", label: "Mid 4–6", min_rank: 4, max_rank: 6 },
  { id: "bottom", label: "Bottom 7–10", min_rank: 7, max_rank: 10 },
];

const BAND_TRANSITIONS = [
  { source_band: "top", target_band: "mid", count: 2 },
  { source_band: "mid", target_band: "top", count: 1 },
  { source_band: "top", target_band: "top", count: 3 },
];

function persistence(transitionN?: number) {
  const block = {
    by_sector: [
      {
        name: "Technology",
        top3_months: 24,
        top3_stayed: 15,
        top3_persistence_pct: 62.5,
        avg_next_rank: 3.4,
      },
    ],
    transition_matrix: [
      [0.6, 0.4],
      [0.2, 0.8],
    ] as (number | null)[][],
    bands: BANDS,
    band_transitions: BAND_TRANSITIONS,
  };
  return transitionN === undefined
    ? (block as SectorHistoryResponse["persistence"])
    : { ...block, transition_n: transitionN };
}

function response(overrides: Partial<SectorHistoryResponse> = {}): SectorHistoryResponse {
  return {
    market: "india",
    years: 5,
    cached: false,
    months: ["2026-01", "2026-02", "2026-03"],
    as_of: "2026-03-31",
    last_updated: "2026-04-01T09:00:00+05:30",
    source: "yfinance",
    disclaimer: "Past performance is not indicative of future results.",
    universe: ["Technology", "Banking"],
    series: [
      {
        name: "Technology",
        is_benchmark: false,
        monthly_returns: [2.1, -1.2, 3.4],
        compounded_index: [102.1, 100.87, 104.3],
        ranks: [1, 3, 2],
      },
      {
        name: "Banking",
        is_benchmark: false,
        monthly_returns: [-0.5, 1.1, null],
        compounded_index: [99.5, 100.59, null],
        ranks: [2, 1, 3],
      },
      {
        name: "NIFTY 50",
        is_benchmark: true,
        monthly_returns: [0.8, 0.4, 1.2],
        compounded_index: [100.8, 101.2, 102.42],
        ranks: [null, null, null],
      },
    ],
    risk: [
      {
        name: "Technology",
        max_drawdown: -18.4,
        current_drawdown: -2.1,
        recovery_days: 96,
        sharpe: 0.84,
        volatility: 21.3,
      },
      {
        name: "Banking",
        max_drawdown: -12.2,
        current_drawdown: 0,
        recovery_days: null,
        sharpe: null,
        volatility: null,
      },
    ],
    seasonality: [{ name: "Technology", month: 1, avg_return: 1.8, hit_rate: 66.7, n: 10 }],
    persistence: persistence(4),
    ...overrides,
  };
}

function renderTab(market: "india" | "america" = "india") {
  return renderWithProviders(() => <SectorHistoryTab market={market} />);
}

function yearsSelect() {
  return within(screen.getByTestId("sector-history-years")).getByRole("combobox");
}

function switchHistoryView(label: "Overview" | "Rotation Lab") {
  fireEvent.click(within(screen.getByTestId("sector-history-view-toggle")).getByText(label));
}

function panelTitle(testId: string) {
  return within(screen.getByTestId(testId)).getByTestId("history-panel-title");
}

function panelDescription(testId: string) {
  return within(screen.getByTestId(testId)).getByTestId("status");
}

describe("SectorHistoryTab", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFetchSectorHistory.mockReset();
    labCapture.bands = undefined;
    labCapture.bandTransitions = undefined;
    labCapture.transitionN = undefined;
    labCapture.series = undefined;
    window.history.replaceState({}, "", "/");
  });

  afterEach(() => {
    cleanup();
    window.history.replaceState({}, "", "/");
  });

  test("shows the loading state while the first request is pending", () => {
    mockFetchSectorHistory.mockReturnValue(new Promise(() => {}));
    renderTab();

    expect(screen.getByText("Sector History")).toBeInTheDocument();
    const loading = screen.getByTestId("sector-history-loading");
    expect(loading).toHaveTextContent("Loading sector history");
    expect(loading).toHaveTextContent(
      "Fetching monthly sector ranks, seasonality and risk metrics.",
    );
    expect(screen.queryByTestId("sector-history-empty")).not.toBeInTheDocument();
  });

  test("derives As of from the newest ranked month, not a stale metadata value", async () => {
    const months = Array.from({ length: 12 }, (_, index) => `2025-${String(index + 1).padStart(2, "0")}`);
    const ranks = months.map((_, index) => (index % 3) + 1);
    mockFetchSectorHistory.mockResolvedValue(
      response({
        months,
        as_of: "2026-06-30",
        series: [
          { name: "Technology", is_benchmark: false, monthly_returns: ranks, ranks },
          { name: "Banking", is_benchmark: false, monthly_returns: ranks, ranks: [...ranks].reverse() },
        ],
        universe: ["Technology", "Banking"],
      }),
    );
    renderTab();

    expect(await screen.findByTestId("sector-history-asof")).toHaveTextContent("As of 2025-12-31");
  });

  test("renders the header, charts, risk table and disclaimer on success", async () => {
    mockFetchSectorHistory.mockResolvedValue(response());
    renderTab();

    expect(await screen.findByTestId("sector-rank-heatmap")).toBeInTheDocument();
    expect(screen.getByTestId("seasonality-heatmap")).toBeInTheDocument();
    expect(screen.getByTestId("persistence-matrix")).toBeInTheDocument();
    expect(screen.getByTestId("persistence-matrix")).toHaveAttribute("data-transition-count", "4");
    expect(screen.getByTestId("rotation-timeline")).toBeInTheDocument();
    expect(screen.getByTestId("sector-history-risk-table")).toBeInTheDocument();
    expect(screen.getByTestId("sector-history-asof")).toHaveTextContent("As of 2026-03-31");
    expect(screen.getByTestId("sector-history-cached")).toHaveTextContent("Latest month");
    expect(screen.getByTestId("sector-history-cached")).not.toHaveTextContent("Live");
    expect(screen.getByTestId("sector-history-cached")).toHaveAttribute(
      "title",
      "Latest completed month",
    );
    expect(screen.getByTestId("sector-history-disclaimer")).toHaveTextContent(
      "Past performance is not indicative of future results.",
    );

    const table = screen.getByTestId("sector-history-risk-table");
    expect(within(table).getByText("Technology")).toBeInTheDocument();
    expect(within(table).getByText("-18.4%")).toBeInTheDocument();
    expect(within(table).getByText("96d")).toBeInTheDocument();
    expect(within(table).getByText("0.84")).toBeInTheDocument();
    expect(within(table).getByText("0.0%")).toBeInTheDocument();
    expect(within(table).queryByText("+0.0%")).not.toBeInTheDocument();
    expect(within(table).getAllByText("—").length).toBeGreaterThanOrEqual(3);
    expect(screen.getByTestId("sector-history-risk-spark-Technology")).toHaveAttribute(
      "aria-label",
      "Cumulative return +4.3%",
    );
    expect(screen.getByTestId("sector-history-risk-spark-Technology")).toHaveAttribute(
      "title",
      "Cumulative return +4.3%",
    );
    expect(screen.getByTestId("sector-history-risk-spark-Technology")).toHaveTextContent("+4.3%");
    const cumulative = screen.getByTestId("sector-history-risk-cumulative-Technology");
    expect(cumulative).toHaveStyle({ color: CHART_POSITIVE });
    expect(cumulative).not.toHaveClass("text-fin-positive");
  });

  test("labels a cached month-end payload as Month-end, never Live", async () => {
    mockFetchSectorHistory.mockResolvedValue(response({ cached: true }));
    renderTab();

    const badge = await screen.findByTestId("sector-history-cached");
    expect(badge).toHaveTextContent("Month-end");
    expect(badge).not.toHaveTextContent("Live");
    expect(badge).toHaveAttribute("title", "Saved month-end history, not live");
  });

  test("passes the exact transition_n from the payload to the persistence matrix", async () => {
    mockFetchSectorHistory.mockResolvedValue(response({ persistence: persistence(7) }));
    renderTab();
    await screen.findByTestId("persistence-matrix");

    expect(screen.getByTestId("persistence-matrix")).toHaveAttribute("data-transition-count", "7");
  });

  test("passes bands, bandTransitions and transitionN from the payload into the lab", async () => {
    mockFetchSectorHistory.mockResolvedValue(response({ persistence: persistence(7) }));
    renderTab();
    await screen.findByTestId("sector-rank-heatmap");
    switchHistoryView("Rotation Lab");
    await screen.findByTestId("sector-history-lab");

    await waitFor(() => expect(labCapture.bands).toEqual(BANDS));
    expect(labCapture.bandTransitions).toEqual(BAND_TRANSITIONS);
    expect(labCapture.transitionN).toBe(7);
    const labSeries = labCapture.series as SectorHistoryResponse["series"];
    expect(labSeries[0].compounded_index).toEqual([102.1, 100.87, 104.3]);
    expect(labSeries[1].compounded_index).toEqual([99.5, 100.59, null]);
  });

  test("renders overview and lab without the new fields on an old-cache payload", async () => {
    const legacySeries = response().series.map(({ compounded_index: _omitted, ...rest }) => rest);
    mockFetchSectorHistory.mockResolvedValue(
      response({
        series: legacySeries,
        persistence: {
          by_sector: [],
          transition_matrix: [
            [0.6, 0.4],
            [0.2, 0.8],
          ],
        } as SectorHistoryResponse["persistence"],
      }),
    );
    renderTab();

    expect(await screen.findByTestId("sector-rank-heatmap")).toBeInTheDocument();
    expect(screen.getByTestId("sector-history-risk-table")).toBeInTheDocument();
    switchHistoryView("Rotation Lab");
    expect(await screen.findByTestId("sector-history-lab")).toBeInTheDocument();
    expect(screen.getByTestId("sector-history-lab-sankey-panel")).toBeInTheDocument();

    await waitFor(() => expect(labCapture.bands).toEqual([]));
    expect(labCapture.bandTransitions).toEqual([]);
    expect(labCapture.transitionN).toBeUndefined();
    const labSeries = labCapture.series as SectorHistoryResponse["series"];
    expect(labSeries[0].compounded_index).toBeUndefined();
    expect(screen.queryByTestId("sector-history-error")).not.toBeInTheDocument();
  });

  test("omits the transition count when the payload has no transition_n", async () => {
    mockFetchSectorHistory.mockResolvedValue(response({ persistence: persistence() }));
    renderTab();
    await screen.findByTestId("persistence-matrix");

    expect(screen.getByTestId("persistence-matrix")).toHaveAttribute(
      "data-transition-count",
      "none",
    );
  });

  test("keeps the overview when optional sections are missing and empties only those panels", async () => {
    mockFetchSectorHistory.mockResolvedValue(
      response({
        risk: [],
        seasonality: [],
        persistence: { by_sector: [], transition_matrix: [] },
      }),
    );
    renderTab();

    expect(await screen.findByTestId("sector-rank-heatmap")).toBeInTheDocument();
    expect(screen.getByTestId("rotation-timeline")).toBeInTheDocument();
    expect(screen.getByTestId("sector-history-seasonality-empty")).toHaveTextContent(
      "No seasonality data for this lookback.",
    );
    expect(screen.getByTestId("sector-history-persistence-empty")).toHaveTextContent(
      "No persistence data for this lookback.",
    );
    expect(screen.getByTestId("sector-history-risk-empty")).toHaveTextContent(
      "No risk metrics for this lookback.",
    );
    expect(screen.queryByTestId("seasonality-heatmap")).not.toBeInTheDocument();
    expect(screen.queryByTestId("persistence-matrix")).not.toBeInTheDocument();
    expect(screen.queryByTestId("sector-history-risk-table")).not.toBeInTheDocument();
    expect(screen.queryByTestId("sector-history-empty")).not.toBeInTheDocument();
    expect(screen.queryByTestId("sector-history-error")).not.toBeInTheDocument();
  });

  test("renders one header and description for every panel", async () => {
    mockFetchSectorHistory.mockResolvedValue(response());
    renderTab();
    await screen.findByTestId("sector-rank-heatmap");

    const panels = [
      [
        "sector-history-rank-panel",
        "Sector Rank History",
        "2 sectors · monthly rank · 2026-01 → 2026-03",
      ],
      ["sector-history-seasonality-panel", "Seasonality", "avg return by calendar month"],
      ["sector-history-persistence-panel", "Persistence", "top-3 rank stickiness"],
      ["sector-history-rotation-panel", "Rotation Timeline", "rank trajectory over time"],
      ["sector-history-risk-panel", "Risk", "drawdown · Sharpe · volatility"],
    ];

    for (const [testId, title, description] of panels) {
      const panel = screen.getByTestId(testId);
      expect(within(panel).getByText(title)).toBeInTheDocument();
      expect(within(panel).getByText(description)).toBeInTheDocument();
      expect(within(panel).getByTestId("status")).toHaveClass("text-ui-micro");
    }
  });

  test("keeps the header fixed and confines scrolling to the view body", async () => {
    mockFetchSectorHistory.mockResolvedValue(response());
    renderTab();
    await screen.findByTestId("sector-rank-heatmap");

    const tab = screen.getByTestId("sector-history-tab");
    expect(tab).toHaveClass("h-full", "min-h-0", "flex", "flex-col", "overflow-hidden");
    const header = screen.getByTestId("sector-history-header");
    expect(tab.firstElementChild).toBe(header);
    expect(header).toHaveClass("shrink-0");
    const overview = screen.getByTestId("sector-history-overview");
    expect(tab).toContainElement(overview);
    expect(overview).toHaveClass("flex-1", "min-h-0", "overflow-y-auto");

    switchHistoryView("Rotation Lab");
    const lab = screen.getByTestId("sector-history-lab");
    expect(tab).toContainElement(lab);
    expect(lab).toHaveClass("flex-1", "min-h-0", "overflow-y-auto");
    expect(header).toBe(tab.firstElementChild);
  });

  test("marks the active history view with amber ink and fill only", async () => {
    mockFetchSectorHistory.mockResolvedValue(response());
    renderTab();
    await screen.findByTestId("sector-rank-heatmap");

    const toggle = screen.getByTestId("sector-history-view-toggle");
    const overview = within(toggle).getByRole("button", { name: "Overview" });
    const lab = within(toggle).getByRole("button", { name: "Rotation Lab" });
    expect(overview).toHaveAttribute("aria-pressed", "true");
    expect(overview).toHaveClass("bg-fin-primary/12", "text-fin-primary");
    expect(overview).not.toHaveClass("text-fin-text-muted");
    expect(lab).toHaveAttribute("aria-pressed", "false");
    expect(lab).toHaveClass("text-fin-text-muted");
    expect(lab).not.toHaveClass("bg-fin-primary/12");

    switchHistoryView("Rotation Lab");
    expect(lab).toHaveAttribute("aria-pressed", "true");
    expect(lab).toHaveClass("bg-fin-primary/12", "text-fin-primary");
    expect(lab).not.toHaveClass("text-fin-text-muted");
    expect(overview).not.toHaveClass("bg-fin-primary/12");
  });

  test("exposes the rank scroll region with an edge hint", async () => {
    mockFetchSectorHistory.mockResolvedValue(response());
    renderTab();
    await screen.findByTestId("sector-rank-heatmap");

    const regions: Array<[string, RegExp]> = [
      ["sector-history-rank-scroll", /Sector rank history/],
    ];

    for (const [testId, label] of regions) {
      const region = screen.getByTestId(testId);
      expect(region).toHaveAttribute("role", "region");
      expect(region).toHaveAttribute("tabindex", "0");
      expect(region.getAttribute("aria-label")).toMatch(label);
      const hint = screen.getByTestId(`${testId}-hint`);
      expect(hint).toHaveTextContent("Scroll →");
      expect(hint).not.toHaveClass("sm:hidden");
      expect(region).not.toContainElement(hint);
    }
  });

  test("renders the risk panel as direct-labeled drawdown bars without table chrome", async () => {
    mockFetchSectorHistory.mockResolvedValue(response());
    renderTab();
    await screen.findByTestId("sector-history-risk-table");

    const panel = screen.getByTestId("sector-history-risk-panel");
    const bars = screen.getByTestId("sector-history-risk-table");
    expect(bars.tagName).not.toBe("TABLE");
    expect(bars.querySelector("table, thead, tbody, tr, td, th")).toBeNull();
    expect(panel.querySelector(".paper-tanstack-scroll")).toBeNull();
    expect(within(panel).queryByTestId("sector-history-risk-sticky-style")).not.toBeInTheDocument();
    expect(within(panel).queryByTestId("sector-history-risk-scroll-hint")).not.toBeInTheDocument();

    const rows = within(bars).getAllByTestId(/^sector-history-risk-row-/);
    expect(rows.map((row) => row.getAttribute("data-sector"))).toEqual(["Technology", "Banking"]);
    const spark = screen.getByTestId("sector-history-risk-spark-Technology");
    expect(spark).toHaveClass("flex");
    expect(spark).not.toHaveClass("inline-flex");
    expect(screen.getByTestId("sector-history-risk-bar-Technology")).toBeInTheDocument();
  });

  test("keeps the overview sections non-shrinking so the last risk row stays reachable", async () => {
    mockFetchSectorHistory.mockResolvedValue(response());
    renderTab();
    await screen.findByTestId("sector-history-risk-table");

    const overview = screen.getByTestId("sector-history-overview");
    expect(overview).toHaveClass("overflow-y-auto");
    expect(overview).toHaveClass("pb-6");
    expect(overview).toHaveClass("scroll-pb-6");
    expect(screen.getByTestId("sector-history-risk-row-Banking")).toHaveClass("py-1");
    for (const testId of [
      "sector-history-rank-panel",
      "sector-history-rotation-panel",
      "sector-history-risk-panel",
    ]) {
      expect(screen.getByTestId(testId)).toHaveClass("shrink-0");
    }
    expect(screen.getByTestId("sector-history-risk-panel").parentElement).toBe(overview);

    const bars = screen.getByTestId("sector-history-risk-bars");
    const rows = within(bars).getAllByTestId(/^sector-history-risk-row-/);
    expect(rows.at(-1)).toHaveAttribute("data-sector", "Banking");
    expect(bars.lastElementChild).toBe(rows.at(-1));
  });

  test("Rotation Lab shows all six advanced panels", async () => {
    mockFetchSectorHistory.mockResolvedValue(response());
    renderTab();
    await screen.findByTestId("sector-rank-heatmap");

    switchHistoryView("Rotation Lab");

    const titles: Array<[string, string]> = [
      ["sector-history-lab-sankey-panel", "Rank transitions"],
      ["sector-history-lab-movers-panel", "Monthly movers"],
      ["sector-history-lab-drawdown-panel", "Monthly drawdown · Technology"],
      ["sector-history-lab-seasonality-panel", "Seasonality · Technology"],
      ["sector-history-lab-rs-panel", "Relative strength · Technology vs NIFTY 50"],
      ["sector-history-lab-trail-panel", "RS momentum trail · Technology"],
    ];
    for (const [testId, title] of titles) {
      expect(panelTitle(testId)).toHaveTextContent(title);
    }

    const descriptions: Array<[string, string]> = [
      [
        "sector-history-lab-sankey-panel",
        "where sectors move by rank band · aggregate band flows · n=4 monthly transitions · 5Y",
      ],
      ["sector-history-lab-movers-panel", "rank change over the latest month"],
      ["sector-history-lab-drawdown-panel", "monthly closes · risk table uses daily closes"],
      [
        "sector-history-lab-seasonality-panel",
        "avg return by month · hit rate in tooltip · n=10 per month",
      ],
      [
        "sector-history-lab-rs-panel",
        "indexed to 100 at first common month · above 100 = outperform · below 100 = lag",
      ],
      [
        "sector-history-lab-trail-panel",
        "last 12 months · descriptive, not JdK RRG · RS > 100 = outperform · momentum > 0 = improving",
      ],
    ];
    for (const [testId, description] of descriptions) {
      expect(panelDescription(testId)).toHaveTextContent(description);
    }

    for (const testId of [
      "rank-transition-sankey",
      "monthly-movers",
      "underwater-drawdown",
      "seasonality-radial",
      "relative-strength",
      "relative-strength-trail",
    ]) {
      const visual = screen.getByTestId(testId);
      expect(visual).toBeInTheDocument();
      expect(visual).toHaveAttribute("data-show-header", "false");
    }
  });

  test("Seasonality description derives the observation range per month", async () => {
    mockFetchSectorHistory.mockResolvedValue(
      response({
        seasonality: [
          { name: "Technology", month: 1, avg_return: 1.8, hit_rate: 66.7, n: 4 },
          { name: "Technology", month: 2, avg_return: 2.1, hit_rate: 54.2, n: 5 },
        ],
      }),
    );
    renderTab();
    await screen.findByTestId("sector-rank-heatmap");
    switchHistoryView("Rotation Lab");

    expect(panelDescription("sector-history-lab-seasonality-panel")).toHaveTextContent(
      "avg return by month · hit rate in tooltip · n=4–5 per month",
    );
  });

  test("Rank transitions description tracks the lookback and transition count", async () => {
    mockFetchSectorHistory.mockResolvedValue(response());
    renderTab();
    await screen.findByTestId("sector-rank-heatmap");
    switchHistoryView("Rotation Lab");

    expect(panelDescription("sector-history-lab-sankey-panel")).toHaveTextContent(
      "n=4 monthly transitions · 5Y",
    );

    fireEvent.input(yearsSelect(), { target: { value: "10" } });

    await waitFor(() => {
      expect(panelDescription("sector-history-lab-sankey-panel")).toHaveTextContent(
        "n=4 monthly transitions · 10Y",
      );
    });
  });

  test("Rank transitions uses the exact transition_n instead of a guessed count", async () => {
    mockFetchSectorHistory.mockResolvedValue(response({ persistence: persistence(7) }));
    renderTab();
    await screen.findByTestId("sector-rank-heatmap");
    switchHistoryView("Rotation Lab");

    expect(panelDescription("sector-history-lab-sankey-panel")).toHaveTextContent(
      "n=7 monthly transitions · 5Y",
    );
  });

  test("Rank transitions description hides the count when the payload reports no transition_n", async () => {
    const base = response();
    const shortSeries = base.series.map((item) => ({
      ...item,
      monthly_returns: item.monthly_returns.slice(0, 1),
      compounded_index: item.compounded_index?.slice(0, 1),
      ranks: item.ranks.slice(0, 1),
    }));
    mockFetchSectorHistory.mockResolvedValue(
      response({ months: ["2026-01"], series: shortSeries, persistence: persistence() }),
    );
    renderTab();
    await screen.findByTestId("sector-rank-heatmap");
    switchHistoryView("Rotation Lab");

    const description = panelDescription("sector-history-lab-sankey-panel");
    expect(description).toHaveTextContent(
      "where sectors move by rank band · aggregate band flows · 5Y",
    );
    expect(description).not.toHaveTextContent("n=");
  });

  test("lab sector selector updates the sector-specific panel titles", async () => {
    mockFetchSectorHistory.mockResolvedValue(response());
    renderTab();
    await screen.findByTestId("sector-rank-heatmap");

    switchHistoryView("Rotation Lab");
    const select = within(screen.getByTestId("sector-history-lab-sector")).getByRole("combobox");
    fireEvent.input(select, { target: { value: "Banking" } });

    await waitFor(() => {
      expect(panelTitle("sector-history-lab-drawdown-panel")).toHaveTextContent(
        "Monthly drawdown · Banking",
      );
    });
    expect(panelTitle("sector-history-lab-seasonality-panel")).toHaveTextContent(
      "Seasonality · Banking",
    );
    expect(panelTitle("sector-history-lab-rs-panel")).toHaveTextContent(
      "Relative strength · Banking vs NIFTY 50",
    );
    expect(panelTitle("sector-history-lab-trail-panel")).toHaveTextContent(
      "RS momentum trail · Banking",
    );
    expect(panelDescription("sector-history-lab-seasonality-panel")).toHaveTextContent(
      "avg return by month · hit rate in tooltip",
    );
    expect(panelDescription("sector-history-lab-seasonality-panel")).not.toHaveTextContent("n=");
    expect(screen.getByTestId("underwater-drawdown")).toHaveAttribute("data-sector", "Banking");
    expect(screen.getByTestId("relative-strength")).toHaveAttribute("data-sector", "Banking");
    expect(screen.getByTestId("relative-strength-trail")).toHaveAttribute("data-sector", "Banking");
  });

  test("lab resets the sector to the latest leader when the market changes", async () => {
    const [market, setMarket] = createSignal<"india" | "america">("india");
    mockFetchSectorHistory.mockResolvedValueOnce(response()).mockResolvedValueOnce(
      response({
        market: "america",
        universe: ["US Technology", "US Banking"],
        series: [
          {
            name: "US Technology",
            is_benchmark: false,
            monthly_returns: [1, 1, 1],
            ranks: [2, 2, 2],
          },
          {
            name: "US Banking",
            is_benchmark: false,
            monthly_returns: [1, 1, 1],
            ranks: [1, 1, 1],
          },
          {
            name: "S&P 500",
            is_benchmark: true,
            monthly_returns: [1, 1, 1],
            ranks: [null, null, null],
          },
        ],
      }),
    );

    renderWithProviders(() => <SectorHistoryTab market={market()} />);
    await screen.findByTestId("sector-rank-heatmap");
    switchHistoryView("Rotation Lab");
    expect(panelTitle("sector-history-lab-drawdown-panel")).toHaveTextContent(
      "Monthly drawdown · Technology",
    );

    setMarket("america");

    await waitFor(() => {
      expect(panelTitle("sector-history-lab-drawdown-panel")).toHaveTextContent(
        "Monthly drawdown · US Banking",
      );
    });
  });

  test("Rotation Lab keeps the empty state for a malformed payload", async () => {
    mockFetchSectorHistory.mockResolvedValue({});
    renderTab();
    await screen.findByTestId("sector-history-empty");

    switchHistoryView("Rotation Lab");

    expect(screen.getByTestId("sector-history-empty")).toBeInTheDocument();
    expect(screen.queryByText("Rank transitions")).not.toBeInTheDocument();
  });

  test("switching back to Overview restores the five original panels", async () => {
    mockFetchSectorHistory.mockResolvedValue(response());
    renderTab();
    await screen.findByTestId("sector-rank-heatmap");

    switchHistoryView("Rotation Lab");
    switchHistoryView("Overview");

    for (const testId of [
      "sector-history-rank-panel",
      "sector-history-seasonality-panel",
      "sector-history-persistence-panel",
      "sector-history-rotation-panel",
      "sector-history-risk-panel",
    ]) {
      expect(screen.getByTestId(testId)).toBeInTheDocument();
    }
    expect(screen.queryByText("Rank transitions")).not.toBeInTheDocument();
    expect(screen.queryByTestId("rank-transition-sankey")).not.toBeInTheDocument();
  });

  test("maps a raw unavailable code to human copy and retries", async () => {
    mockFetchSectorHistory
      .mockRejectedValueOnce(new Error("sector_history_unavailable"))
      .mockResolvedValue(response());

    renderTab();

    const error = await screen.findByTestId("sector-history-error");
    expect(error).toHaveTextContent("Sector history is temporarily unavailable. Try again.");
    const details = within(error).getByTestId("sector-history-error-details");
    expect(details.tagName).toBe("DETAILS");
    expect(details).not.toHaveAttribute("open");
    expect(within(details).getByText("Details")).toBeInTheDocument();
    expect(within(details).getByTestId("sector-history-error-code")).toHaveTextContent(
      "sector_history_unavailable",
    );
    expect(within(error).getByTestId("sector-history-retry")).toBeInTheDocument();

    fireEvent.click(screen.getByTestId("sector-history-retry"));

    expect(await screen.findByTestId("sector-rank-heatmap")).toBeInTheDocument();
    await waitFor(() => {
      expect(mockFetchSectorHistory).toHaveBeenCalledTimes(2);
    });
  });

  test("years select refetches and writes hyears without clobbering other params", async () => {
    window.history.replaceState({}, "", "/sector?tab=history&market=america");
    mockFetchSectorHistory.mockResolvedValue(response());
    renderTab();
    await screen.findByTestId("sector-rank-heatmap");

    fireEvent.input(yearsSelect(), { target: { value: "10" } });

    await waitFor(() => {
      expect(mockFetchSectorHistory).toHaveBeenCalledWith(
        expect.objectContaining({ market: "india", years: 10 }),
      );
    });
    const params = new URLSearchParams(window.location.search);
    expect(params.get("hyears")).toBe("10");
    expect(params.get("tab")).toBe("history");
    expect(params.get("market")).toBe("america");

    fireEvent.input(yearsSelect(), { target: { value: "5" } });

    await waitFor(() => {
      expect(new URLSearchParams(window.location.search).get("hyears")).toBeNull();
    });
  });

  test("view toggle writes hview and defaults back to overview", async () => {
    window.history.replaceState({}, "", "/sector?tab=history");
    mockFetchSectorHistory.mockResolvedValue(response());
    renderTab();
    await screen.findByTestId("sector-rank-heatmap");

    switchHistoryView("Rotation Lab");
    await screen.findByTestId("sector-history-lab");
    expect(new URLSearchParams(window.location.search).get("hview")).toBe("lab");
    expect(new URLSearchParams(window.location.search).get("tab")).toBe("history");

    switchHistoryView("Overview");
    expect(new URLSearchParams(window.location.search).get("hview")).toBeNull();
  });

  test("restores years and view from query params", async () => {
    window.history.replaceState({}, "", "/sector?tab=history&hyears=10&hview=lab");
    mockFetchSectorHistory.mockResolvedValue(response());
    renderTab();

    expect(yearsSelect()).toHaveValue("10");
    expect(await screen.findByTestId("sector-history-lab")).toBeInTheDocument();
    await waitFor(() => {
      expect(mockFetchSectorHistory).toHaveBeenCalledWith(
        expect.objectContaining({ market: "india", years: 10 }),
      );
    });
  });

  test("uses the page market without a second market select", async () => {
    mockFetchSectorHistory.mockResolvedValue(response());
    renderTab("america");
    await screen.findByTestId("sector-rank-heatmap");

    expect(screen.queryByTestId("sector-history-market")).not.toBeInTheDocument();
    expect(screen.queryByTestId("sector-history-market-label")).not.toBeInTheDocument();
    expect(mockFetchSectorHistory).toHaveBeenCalledWith(
      expect.objectContaining({ market: "america", years: 5 }),
    );
  });

  test("follows the page market when it changes", async () => {
    mockFetchSectorHistory.mockResolvedValue(response());
    const [market, setMarket] = createSignal<"india" | "america">("india");
    renderWithProviders(() => <SectorHistoryTab market={market()} />);
    await screen.findByTestId("sector-rank-heatmap");

    setMarket("america");

    await waitFor(() => {
      expect(mockFetchSectorHistory).toHaveBeenCalledWith(
        expect.objectContaining({ market: "america" }),
      );
    });
    expect(screen.queryByTestId("sector-history-market-label")).not.toBeInTheDocument();
  });

  test("shows the empty state when the response has no series", async () => {
    mockFetchSectorHistory.mockResolvedValue(
      response({ months: [], universe: [], series: [], risk: [], seasonality: [] }),
    );
    renderTab();

    const empty = await screen.findByTestId("sector-history-empty");
    expect(empty).toHaveTextContent("No sector history");
    expect(empty).toHaveTextContent("No history is available for India over 5Y.");
    expect(within(empty).getByTestId("sector-history-empty-refresh")).toBeInTheDocument();
  });

  test("maps a generic fetch failure to the same human copy", async () => {
    mockFetchSectorHistory.mockRejectedValueOnce(new Error("Failed to fetch sector history"));
    renderTab();

    const error = await screen.findByTestId("sector-history-error");
    expect(error).toHaveTextContent("Sector history is temporarily unavailable. Try again.");
  });

  test("empty state refresh reissues the request", async () => {
    mockFetchSectorHistory
      .mockResolvedValueOnce(
        response({ months: [], universe: [], series: [], risk: [], seasonality: [] }),
      )
      .mockResolvedValue(response());

    renderTab();

    const empty = await screen.findByTestId("sector-history-empty");
    fireEvent.click(within(empty).getByTestId("sector-history-empty-refresh"));

    expect(await screen.findByTestId("sector-rank-heatmap")).toBeInTheDocument();
    await waitFor(() => {
      expect(mockFetchSectorHistory).toHaveBeenCalledTimes(2);
    });
  });

  test("shows the empty state for a malformed empty payload without crashing", async () => {
    mockFetchSectorHistory.mockResolvedValue({});
    renderTab();

    expect(await screen.findByTestId("sector-history-empty")).toBeInTheDocument();
    expect(screen.queryByTestId("sector-history-error")).not.toBeInTheDocument();
  });

  test("refresh reissues the request for the current selection", async () => {
    mockFetchSectorHistory.mockResolvedValue(response());
    renderTab();
    await screen.findByTestId("sector-rank-heatmap");
    expect(mockFetchSectorHistory).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByTestId("sector-history-refresh"));

    await waitFor(() => {
      expect(mockFetchSectorHistory).toHaveBeenCalledTimes(2);
    });
  });
});
