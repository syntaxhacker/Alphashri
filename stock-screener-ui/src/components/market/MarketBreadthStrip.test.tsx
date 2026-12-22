// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, test, vi } from "vitest";
import { createSignal } from "solid-js";
import { renderWithProviders } from "@/test-utils/renderWithProviders";
import { BREADTH_MIN_COVERAGE, computeMarketBreadth } from "./marketBreadth";
import {
  MarketBreadthStrip,
  breadthTitleSentence,
  formatBreadthCluster,
  formatBreadthStatus,
  type BreadthClusterForm,
} from "./MarketBreadthStrip";

const AS_OF = "2026-11-22T09:41:00+05:30";

/**
 * Backend aggregates.breadth payloads (F11b passthrough): the numbers the
 * old rows-derived computation produced for the former ROWS/CLUSTER_ROWS
 * fixtures — 1 advance (also new high + up-volume), 1 decline (also new
 * low + down-volume), 1 unchanged, 1 ETF excluded from the 4 loaded rows.
 */
const BREADTH = {
  total: 3,
  loadedRows: 4,
  etfsExcluded: 1,
  advances: 1,
  declines: 1,
  unchanged: 1,
  newHighs: 1,
  newLows: 1,
  avgChange: 1 / 3,
  medianChange: 0,
  upVolumeCount: 1,
  downVolumeCount: 1,
  coverages: {
    change: { covered: 3, total: 3 },
    high52: { covered: 3, total: 3 },
    low52: { covered: 3, total: 3 },
    volume: { covered: 3, total: 3 },
  },
};

/** Same stats as BREADTH (the cluster fixtures mirrored the strip rows). */
const CLUSTER_BREADTH = BREADTH;

/** Every stat null with zero coverage — the former one-thin-row fixture. */
const THIN_BREADTH = {
  total: 1,
  loadedRows: 1,
  etfsExcluded: 0,
  advances: null,
  declines: null,
  unchanged: null,
  newHighs: null,
  newLows: null,
  avgChange: null,
  medianChange: null,
  upVolumeCount: null,
  downVolumeCount: null,
  coverages: {
    change: { covered: 0, total: 1 },
    high52: { covered: 0, total: 1 },
    low52: { covered: 0, total: 1 },
    volume: { covered: 0, total: 1 },
  },
};

afterEach(cleanup);

describe("MarketBreadthStrip", () => {
  test("renders the loaded-row breadth stats with the snapshot as-of time", () => {
    renderWithProviders(() => (
      <MarketBreadthStrip breadth={BREADTH} asOf={AS_OF} isLoading={false} />
    ));

    const strip = screen.getByTestId("market-breadth");
    expect(strip).toBeInTheDocument();
    expect(screen.getByTestId("market-breadth-advances")).toHaveTextContent("1");
    expect(screen.getByTestId("market-breadth-declines")).toHaveTextContent("1");
    expect(screen.getByTestId("market-breadth-unchanged")).toHaveTextContent("1");
    expect(screen.getByTestId("market-breadth-new-highs")).toHaveTextContent("1");
    expect(screen.getByTestId("market-breadth-new-lows")).toHaveTextContent("1");
    expect(screen.getByTestId("market-breadth-up-volume")).toHaveTextContent("1");
    expect(screen.getByTestId("market-breadth-down-volume")).toHaveTextContent("1");
    expect(screen.getByTestId("market-breadth-avg")).toHaveTextContent("+0.33%");
    expect(screen.getByTestId("market-breadth-median")).toHaveTextContent("+0.00%");
    expect(screen.getByTestId("market-breadth-rows")).toHaveTextContent("4 (1 ETF excluded)");
    // AS_OF carries +05:30, so the canonical IST as-of is its own wall time
    // on any browser zone — never the browser-local rendering.
    expect(screen.getByTestId("market-breadth-as-of")).toHaveTextContent("as of 09:41");
    // The snapshot has no index row, so there is no Nifty chip to render.
    expect(screen.queryByTestId("market-breadth-index")).not.toBeInTheDocument();
  });

  test("filtered: muted Whole market disclosure shows on the strip; absent by default", () => {
    renderWithProviders(() => (
      <MarketBreadthStrip filtered breadth={BREADTH} asOf={AS_OF} isLoading={false} />
    ));
    expect(screen.getByTestId("market-breadth-whole-market")).toHaveTextContent("Whole market");
    // Breadth numbers themselves are unchanged — disclosure only.
    expect(screen.getByTestId("market-breadth-advances")).toHaveTextContent("1");
    cleanup();

    renderWithProviders(() => (
      <MarketBreadthStrip breadth={BREADTH} asOf={AS_OF} isLoading={false} />
    ));
    expect(screen.queryByTestId("market-breadth-whole-market")).not.toBeInTheDocument();
  });

  test("a bare load shows only the loading state", () => {
    renderWithProviders(() => (
      <MarketBreadthStrip breadth={undefined} asOf={null} isLoading />
    ));
    expect(screen.getByTestId("market-breadth-loading")).toBeInTheDocument();
    expect(screen.queryByTestId("market-breadth-advances")).not.toBeInTheDocument();
    expect(screen.queryByTestId("market-breadth-empty")).not.toBeInTheDocument();
  });

  test("an empty snapshot shows a dash-style empty state, not zeroes", () => {
    renderWithProviders(() => (
      <MarketBreadthStrip breadth={undefined} asOf={null} isLoading={false} />
    ));
    expect(screen.getByTestId("market-breadth-empty-text")).toHaveTextContent(
      "No rows loaded — breadth unavailable",
    );
    expect(screen.queryByTestId("market-breadth-advances")).not.toBeInTheDocument();
  });

  test("an absent breadth payload renders the empty state", () => {
    renderWithProviders(() => (
      <MarketBreadthStrip asOf={null} isLoading={false} />
    ));
    expect(screen.getByTestId("market-breadth-empty-text")).toHaveTextContent(
      "No rows loaded — breadth unavailable",
    );
    expect(screen.queryByTestId("market-breadth-advances")).not.toBeInTheDocument();
  });

  test("poor field coverage shows dashes and an explicit coverage note", () => {
    renderWithProviders(() => (
      <MarketBreadthStrip breadth={THIN_BREADTH} asOf={AS_OF} isLoading={false} />
    ));

    expect(screen.getByTestId("market-breadth-new-highs")).toHaveTextContent("—");
    expect(screen.getByTestId("market-breadth-new-lows")).toHaveTextContent("—");
    expect(screen.getByTestId("market-breadth-up-volume")).toHaveTextContent("—");
    expect(screen.getByTestId("market-breadth-down-volume")).toHaveTextContent("—");
    const note = screen.getByTestId("market-breadth-coverage");
    expect(note).toHaveTextContent(`need ≥${Math.round(BREADTH_MIN_COVERAGE * 100)}%`);
    expect(note).toHaveTextContent("52W highs");
    expect(note).toHaveTextContent("volume");
  });

  test("keeps one compact scrolling strip with no page-level overflow", () => {
    renderWithProviders(() => (
      <MarketBreadthStrip breadth={BREADTH} asOf={AS_OF} isLoading={false} />
    ));
    const strip = screen.getByTestId("market-breadth");
    expect(strip).toHaveClass("flex-shrink-0");
    expect(strip).toHaveClass("min-w-0");
    const scroller = strip.querySelector(".overflow-x-auto");
    expect(scroller).not.toBeNull();
    expect(scroller).toHaveClass("whitespace-nowrap");
  });

  test("the scrolling strip is one keyboard stop with a visible focus ring", () => {
    renderWithProviders(() => (
      <MarketBreadthStrip breadth={BREADTH} asOf={AS_OF} isLoading={false} />
    ));
    const scroller = screen.getByTestId("market-breadth").querySelector(".overflow-x-auto");
    expect(scroller).toHaveAttribute("tabindex", "0");
    expect(scroller).toHaveAttribute("role", "group");
    expect(scroller).toHaveAttribute("aria-label", "Market breadth statistics");
    expect(scroller).toHaveClass("focus-visible:ring-1", "focus-visible:ring-fin-primary");
  });

  test("a missing as-of timestamp is shown as a dash, never Invalid Date", () => {
    renderWithProviders(() => (
      <MarketBreadthStrip breadth={BREADTH} asOf={null} isLoading={false} />
    ));
    const asOf = screen.getByTestId("market-breadth-as-of");
    expect(asOf).toHaveTextContent("as of —");
    expect(asOf).not.toHaveTextContent("Invalid");
  });

  test("F6: exactly one scroll cue appears when stats overflow, and none when they fit", async () => {
    renderWithProviders(() => (
      <MarketBreadthStrip breadth={BREADTH} asOf={AS_OF} isLoading={false} />
    ));
    const strip = screen.getByTestId("market-breadth");
    const scroller = strip.querySelector<HTMLElement>(".overflow-x-auto")!;
    const setMetrics = (scrollWidth: number, clientWidth: number, scrollLeft = 0) => {
      Object.defineProperty(scroller, "scrollWidth", { configurable: true, value: scrollWidth });
      Object.defineProperty(scroller, "clientWidth", { configurable: true, value: clientWidth });
      Object.defineProperty(scroller, "scrollLeft", {
        configurable: true,
        writable: true,
        value: scrollLeft,
      });
      window.dispatchEvent(new Event("resize"));
    };

    expect(screen.queryByTestId("market-breadth-scroll")).toBeNull();
    setMetrics(720, 360);
    // Resize measurements are rAF-coalesced: one layout read per frame.
    await vi.waitFor(() => expect(screen.getAllByTestId("market-breadth-scroll")).toHaveLength(1));
    const cues = screen.getAllByTestId("market-breadth-scroll");
    expect(cues[0]).toHaveAttribute("aria-label", "Scroll breadth stats");
    expect(cues[0]).toHaveAttribute("tabindex", "-1");
    // Pointer accelerator for the focusable scroller: keep the xs 24px floor.
    expect(cues[0]).toHaveClass("size-6");

    fireEvent.click(cues[0]!);
    expect(scroller.scrollLeft).toBeGreaterThan(0);
    setMetrics(720, 360, 720 - 360);
    await vi.waitFor(() => expect(screen.queryByTestId("market-breadth-scroll")).toBeNull());
    setMetrics(360, 360);
    await vi.waitFor(() => expect(screen.queryByTestId("market-breadth-scroll")).toBeNull());
  });

  test("F6: re-measures when breadth loads after mount, without a resize or scroll event", async () => {
    const [breadth, setBreadth] = createSignal<unknown>(undefined);
    const [loading, setLoading] = createSignal(true);
    renderWithProviders(() => (
      <MarketBreadthStrip breadth={breadth()} asOf={AS_OF} isLoading={loading()} />
    ));
    expect(screen.getByTestId("market-breadth-loading")).toBeInTheDocument();

    setBreadth(BREADTH);
    setLoading(false);
    const scroller = screen
      .getByTestId("market-breadth")
      .querySelector<HTMLElement>(".overflow-x-auto")!;
    Object.defineProperty(scroller, "scrollWidth", { configurable: true, value: 720 });
    Object.defineProperty(scroller, "clientWidth", { configurable: true, value: 360 });
    Object.defineProperty(scroller, "scrollLeft", { configurable: true, writable: true, value: 0 });
    setBreadth({ ...BREADTH });
    await Promise.resolve();

    expect(screen.getAllByTestId("market-breadth-scroll")).toHaveLength(1);
  });

  test("S1: the cue reserve keeps the trailing stat clear of the chevron", async () => {
    renderWithProviders(() => (
      <MarketBreadthStrip breadth={BREADTH} asOf={AS_OF} isLoading={false} />
    ));
    const scroller = screen
      .getByTestId("market-breadth")
      .querySelector<HTMLElement>(".overflow-x-auto")!;
    Object.defineProperty(scroller, "scrollWidth", { configurable: true, value: 720 });
    Object.defineProperty(scroller, "clientWidth", { configurable: true, value: 360 });
    Object.defineProperty(scroller, "scrollLeft", { configurable: true, writable: true, value: 0 });
    window.dispatchEvent(new Event("resize"));

    await vi.waitFor(() => expect(screen.getAllByTestId("market-breadth-scroll")).toHaveLength(1));
    expect(scroller).toHaveStyle({ "padding-right": "32px" });
    expect(scroller.parentElement).toHaveStyle({ "padding-right": "32px" });
    expect(scroller).toHaveClass("max-[899px]:gap-1");
  });
});

describe("MarketBreadthStrip — clickable breadth filters", () => {
  const KINDS = [
    "advancers",
    "decliners",
    "unchanged",
    "newHighs",
    "newLows",
    "upVolume",
    "downVolume",
    "medianSort",
  ] as const;

  test("strip: stats become filter buttons emitting their kind; Avg/Rows stay display-only", () => {
    const onBreadthFilter = vi.fn();
    renderWithProviders(() => (
      <MarketBreadthStrip
        breadth={BREADTH}
        asOf={AS_OF}
        isLoading={false}
        onBreadthFilter={onBreadthFilter}
        activeTouchKind="newHighs"
      />
    ));
    for (const kind of KINDS) {
      const button = screen.getByTestId(`market-breadth-filter-${kind}`);
      expect(button.tagName).toBe("BUTTON");
      expect(button).toHaveAttribute("type", "button");
    }
    // aria-pressed reflects the active prop, per kind.
    expect(screen.getByTestId("market-breadth-filter-newHighs")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("market-breadth-filter-advancers")).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByTestId("market-breadth-filter-medianSort")).toHaveAttribute("aria-pressed", "false");
    // The active affordance is more than colour: semibold + 2px underline,
    // present only on the pressed stat (inactive keeps hover-only underline).
    expect(screen.getByTestId("market-breadth-filter-newHighs")).toHaveClass(
      "font-semibold",
      "underline",
      "decoration-2",
      "underline-offset-2",
    );
    expect(screen.getByTestId("market-breadth-filter-advancers")).not.toHaveClass("font-semibold");
    expect(screen.getByTestId("market-breadth-filter-advancers")).not.toHaveClass("decoration-2");
    expect(screen.getByTestId("market-breadth-filter-advancers")).not.toHaveClass("underline-offset-2");

    fireEvent.click(screen.getByTestId("market-breadth-filter-advancers"));
    fireEvent.click(screen.getByTestId("market-breadth-filter-medianSort"));
    fireEvent.click(screen.getByTestId("market-breadth-filter-upVolume"));
    expect(onBreadthFilter.mock.calls).toEqual([["advancers"], ["medianSort"], ["upVolume"]]);

    // The original value testids live on inside the buttons.
    expect(screen.getByTestId("market-breadth-advances")).toHaveTextContent("1");
    expect(screen.getByTestId("market-breadth-median")).toHaveTextContent("+0.00%");
    // Avg and Rows are not filters.
    expect(screen.queryByTestId("market-breadth-filter-avg")).toBeNull();
    expect(screen.queryByTestId("market-breadth-filter-rows")).toBeNull();
  });

  test("without a handler the stats stay display-only (no dead buttons)", () => {
    renderWithProviders(() => (
      <MarketBreadthStrip breadth={BREADTH} asOf={AS_OF} isLoading={false} />
    ));
    expect(screen.queryByTestId("market-breadth-filter-advancers")).toBeNull();
    expect(screen.queryByTestId("market-breadth-filter-medianSort")).toBeNull();
    expect(screen.getByTestId("market-breadth-advances")).toHaveTextContent("1");
  });

  test("cluster full: segment buttons, container text byte-identical to formatBreadthCluster", () => {
    const onBreadthFilter = vi.fn();
    renderWithProviders(() => (
      <MarketBreadthStrip
        variant="cluster"
        form="full"
        breadth={CLUSTER_BREADTH}
        asOf={AS_OF}
        onBreadthFilter={onBreadthFilter}
        activeMedianSort
      />
    ));
    const text = screen.getByTestId("market-breadth-cluster-text");
    expect(text.textContent).toBe(
      formatBreadthCluster(computeMarketBreadth(CLUSTER_BREADTH), AS_OF, "full"),
    );
    // Adv/Dec/NewH/NewL/Med are buttons; the time segment is plain text.
    expect(text.querySelectorAll("button")).toHaveLength(5);
    expect(screen.getByTestId("market-breadth-filter-medianSort")).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("market-breadth-filter-advancers")).toHaveAttribute("aria-pressed", "false");
    // Active cluster segment carries the strong affordance; inactive segments do not.
    expect(screen.getByTestId("market-breadth-filter-medianSort")).toHaveClass(
      "font-semibold",
      "decoration-2",
      "underline-offset-2",
      "text-fin-primary",
    );
    expect(screen.getByTestId("market-breadth-filter-advancers")).not.toHaveClass("font-semibold");
    expect(screen.getByTestId("market-breadth-filter-advancers")).not.toHaveClass("decoration-2");
    expect(screen.getByTestId("market-breadth-filter-advancers")).not.toHaveClass("underline-offset-2");
    fireEvent.click(screen.getByTestId("market-breadth-filter-newHighs"));
    fireEvent.click(screen.getByTestId("market-breadth-filter-medianSort"));
    expect(onBreadthFilter.mock.calls).toEqual([["newHighs"], ["medianSort"]]);
  });

  test("cluster compact: Adv/Dec/NH/NL segments clickable, identical text", () => {
    const onBreadthFilter = vi.fn();
    renderWithProviders(() => (
      <MarketBreadthStrip
        variant="cluster"
        form="compact"
        breadth={CLUSTER_BREADTH}
        asOf={AS_OF}
        onBreadthFilter={onBreadthFilter}
        activeDayKind="advancers"
      />
    ));
    const text = screen.getByTestId("market-breadth-cluster-text");
    expect(text.textContent).toBe(
      formatBreadthCluster(computeMarketBreadth(CLUSTER_BREADTH), AS_OF, "compact"),
    );
    expect(text.querySelectorAll("button")).toHaveLength(4);
    expect(screen.queryByTestId("market-breadth-filter-medianSort")).toBeNull();
    expect(screen.getByTestId("market-breadth-filter-advancers")).toHaveAttribute("aria-pressed", "true");
    fireEvent.click(screen.getByTestId("market-breadth-filter-newLows"));
    fireEvent.click(screen.getByTestId("market-breadth-filter-decliners"));
    expect(onBreadthFilter.mock.calls).toEqual([["newLows"], ["decliners"]]);
  });

  test("cluster counts: only Adv/Dec segments clickable, identical text", () => {
    const onBreadthFilter = vi.fn();
    renderWithProviders(() => (
      <MarketBreadthStrip
        variant="cluster"
        form="counts"
        breadth={CLUSTER_BREADTH}
        asOf={AS_OF}
        onBreadthFilter={onBreadthFilter}
      />
    ));
    const text = screen.getByTestId("market-breadth-cluster-text");
    expect(text.textContent).toBe(
      formatBreadthCluster(computeMarketBreadth(CLUSTER_BREADTH), AS_OF, "counts"),
    );
    expect(text.querySelectorAll("button")).toHaveLength(2);
    fireEvent.click(screen.getByTestId("market-breadth-filter-advancers"));
    expect(onBreadthFilter.mock.calls).toEqual([["advancers"]]);
  });

  test("cluster without a handler renders the same text with no buttons", () => {
    renderWithProviders(() => (
      <MarketBreadthStrip variant="cluster" form="full" breadth={CLUSTER_BREADTH} asOf={AS_OF} />
    ));
    const text = screen.getByTestId("market-breadth-cluster-text");
    expect(text.textContent).toBe(
      formatBreadthCluster(computeMarketBreadth(CLUSTER_BREADTH), AS_OF, "full"),
    );
    expect(text.querySelectorAll("button")).toHaveLength(0);
  });

  test("null stats render disabled strip buttons that emit nothing", () => {
    const onBreadthFilter = vi.fn();
    renderWithProviders(() => (
      <MarketBreadthStrip
        breadth={THIN_BREADTH}
        asOf={AS_OF}
        isLoading={false}
        onBreadthFilter={onBreadthFilter}
      />
    ));
    expect(screen.getByTestId("market-breadth-new-highs")).toHaveTextContent("—");
    for (const kind of KINDS) {
      const button = screen.getByTestId(`market-breadth-filter-${kind}`);
      expect(button).toBeDisabled();
      expect(button).toHaveAttribute("aria-pressed", "false");
      fireEvent.click(button);
    }
    expect(onBreadthFilter).not.toHaveBeenCalled();
  });

  test("null stats render disabled cluster segment buttons in every form", () => {
    const onBreadthFilter = vi.fn();
    const forms = [
      ["counts", 2],
      ["compact", 4],
      ["full", 5],
    ] as const;
    for (const [form, count] of forms) {
      renderWithProviders(() => (
        <MarketBreadthStrip
          variant="cluster"
          form={form}
          breadth={THIN_BREADTH}
          asOf={AS_OF}
          onBreadthFilter={onBreadthFilter}
        />
      ));
      const text = screen.getByTestId("market-breadth-cluster-text");
      const buttons = text.querySelectorAll("button");
      expect(buttons).toHaveLength(count);
      for (const button of buttons) {
        expect(button).toBeDisabled();
        expect(button).toHaveAttribute("aria-pressed", "false");
      }
      fireEvent.click(screen.getByTestId("market-breadth-filter-advancers"));
      cleanup();
    }
    expect(onBreadthFilter).not.toHaveBeenCalled();
  });

  test("an active stat whose count is null stays enabled so it can be toggled off", () => {
    const onBreadthFilter = vi.fn();
    renderWithProviders(() => (
      <MarketBreadthStrip
        breadth={THIN_BREADTH}
        asOf={AS_OF}
        isLoading={false}
        onBreadthFilter={onBreadthFilter}
        activeTouchKind="newHighs"
      />
    ));
    const active = screen.getByTestId("market-breadth-filter-newHighs");
    expect(active).not.toBeDisabled();
    expect(active).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByTestId("market-breadth-filter-advancers")).toBeDisabled();
    fireEvent.click(active);
    expect(onBreadthFilter.mock.calls).toEqual([["newHighs"]]);
  });

  // DEFECT A (click-all QA): day and touch filters combine, so the pressed
  // state must be truthful per dimension — a single-valued active prop made
  // the day-bound win and screen readers heard NewH as unpressed while the
  // rows were narrowed by it.
  test("combined Adv+NewH presses both buttons; Dec-alone and touch-only press only their dimension", () => {
    const onBreadthFilter = vi.fn();
    const pressed = (kind: string) =>
      screen.getByTestId(`market-breadth-filter-${kind}`).getAttribute("aria-pressed");
    renderWithProviders(() => (
      <MarketBreadthStrip
        breadth={BREADTH}
        asOf={AS_OF}
        isLoading={false}
        onBreadthFilter={onBreadthFilter}
        activeDayKind="advancers"
        activeTouchKind="newHighs"
      />
    ));
    expect(pressed("advancers")).toBe("true");
    expect(pressed("newHighs")).toBe("true");
    expect(pressed("decliners")).toBe("false");
    expect(pressed("newLows")).toBe("false");
    expect(pressed("medianSort")).toBe("false");
    cleanup();

    renderWithProviders(() => (
      <MarketBreadthStrip
        breadth={BREADTH}
        asOf={AS_OF}
        isLoading={false}
        onBreadthFilter={onBreadthFilter}
        activeDayKind="decliners"
      />
    ));
    expect(pressed("decliners")).toBe("true");
    expect(pressed("advancers")).toBe("false");
    expect(pressed("newHighs")).toBe("false");
    cleanup();

    renderWithProviders(() => (
      <MarketBreadthStrip
        breadth={BREADTH}
        asOf={AS_OF}
        isLoading={false}
        onBreadthFilter={onBreadthFilter}
        activeTouchKind="newLows"
      />
    ));
    expect(pressed("newLows")).toBe("true");
    expect(pressed("advancers")).toBe("false");
    expect(pressed("decliners")).toBe("false");
    expect(pressed("unchanged")).toBe("false");
    cleanup();

    // Cluster: day + touch + median sort are three independent dimensions.
    renderWithProviders(() => (
      <MarketBreadthStrip
        variant="cluster"
        form="full"
        breadth={CLUSTER_BREADTH}
        asOf={AS_OF}
        onBreadthFilter={onBreadthFilter}
        activeDayKind="advancers"
        activeTouchKind="newHighs"
        activeMedianSort
      />
    ));
    expect(pressed("advancers")).toBe("true");
    expect(pressed("newHighs")).toBe("true");
    expect(pressed("medianSort")).toBe("true");
    expect(pressed("decliners")).toBe("false");
    expect(pressed("newLows")).toBe("false");
  });

  // DEFECT B (click-all QA): the panel derives the cluster form from the
  // live viewport (full ≥1700px, compact below), but the strip read `form`
  // once at mount, so a resize across the cutoff never re-rendered the form.
  test("cluster form follows a form prop change without remount (resize across the 1700px cutoff)", async () => {
    const [form, setForm] = createSignal<BreadthClusterForm>("full");
    renderWithProviders(() => (
      <MarketBreadthStrip
        variant="cluster"
        form={form()}
        breadth={CLUSTER_BREADTH}
        asOf={AS_OF}
        onBreadthFilter={vi.fn()}
      />
    ));
    const text = () => screen.getByTestId("market-breadth-cluster-text");
    expect(text().textContent).toBe(
      formatBreadthCluster(computeMarketBreadth(CLUSTER_BREADTH), AS_OF, "full"),
    );
    expect(screen.getByTestId("market-breadth-filter-medianSort")).toBeInTheDocument();

    setForm("compact");
    await Promise.resolve();
    expect(text().textContent).toBe(
      formatBreadthCluster(computeMarketBreadth(CLUSTER_BREADTH), AS_OF, "compact"),
    );
    expect(screen.queryByTestId("market-breadth-filter-medianSort")).toBeNull();
    expect(screen.getByTestId("market-breadth-filter-newHighs")).toHaveTextContent("NH 1");

    setForm("counts");
    await Promise.resolve();
    expect(text().textContent).toBe(
      formatBreadthCluster(computeMarketBreadth(CLUSTER_BREADTH), AS_OF, "counts"),
    );
    expect(text().querySelectorAll("button")).toHaveLength(2);
    expect(screen.queryByTestId("market-breadth-filter-newHighs")).toBeNull();

    setForm("full");
    await Promise.resolve();
    expect(text().textContent).toBe(
      formatBreadthCluster(computeMarketBreadth(CLUSTER_BREADTH), AS_OF, "full"),
    );
    expect(screen.getByTestId("market-breadth-filter-medianSort")).toBeInTheDocument();
  });
});

describe("breadth cluster short forms (§8.3)", () => {
  // CLUSTER_BREADTH: 1 adv + new high, 1 dec + new low, 1 unchanged, 1 ETF
  // excluded. Time renders in IST (AS_OF is +05:30).
  const time = "09:41";

  test("full form names Adv/Dec/NewH/NewL/Med + time; compact drops Med to arrows", () => {
    const b = computeMarketBreadth(CLUSTER_BREADTH);
    expect(formatBreadthCluster(b, AS_OF, "full")).toBe(
      `Adv 1 · Dec 1 · NewH 1 · NewL 1 · Med +0.00% · ${time}`,
    );
    expect(formatBreadthCluster(b, AS_OF, "compact")).toBe(`1▲ 1▼ · NH 1 · NL 1 · ${time}`);
    // Labelled loaded-row count segment (toolbar count hides <640px): a bare
    // `4 ·` reads as a stray fragment next to the as-of time.
    expect(formatBreadthStatus(b, AS_OF)).toBe(`1▲ 1▼ · NH 1 · NL 1 · 4 rows · ${time}`);
  });

  test("title sentence carries Unch/Avg/placement/Rows + ETF exclusion (M15)", () => {
    const title = breadthTitleSentence(computeMarketBreadth(CLUSTER_BREADTH), AS_OF);
    expect(title).toContain("Unchanged 1");
    expect(title).toContain("Avg +0.33%");
    expect(title).toContain("New highs 1");
    expect(title).toContain("Rows 4 (1 ETFs excluded)");
    expect(title).toContain(`as of ${time}`);
  });

  test("thin coverage reads as dashes in cluster forms, explained in the title", () => {
    const thin = computeMarketBreadth(THIN_BREADTH);
    expect(formatBreadthCluster(thin, AS_OF, "compact")).toContain("—▲");
    expect(breadthTitleSentence(thin, AS_OF)).toContain("Low field coverage");
  });

  test("cluster variant renders one line under the preserved root testid", () => {
    renderWithProviders(() => (
      <MarketBreadthStrip variant="cluster" form="compact" breadth={CLUSTER_BREADTH} asOf={AS_OF} />
    ));
    const root = screen.getByTestId("market-breadth");
    expect(root).toHaveAttribute("role", "region");
    expect(screen.getByTestId("market-breadth-cluster-text")).toHaveTextContent("1▲ 1▼");
    expect(root.title).toContain("Unchanged 1");
    // No strip stat testids in cluster form.
    expect(screen.queryByTestId("market-breadth-advances")).toBeNull();
  });

  test("filtered: Whole market suffix + title segment on the cluster; absent by default", () => {
    const b = computeMarketBreadth(CLUSTER_BREADTH);
    expect(breadthTitleSentence(b, AS_OF, true)).toContain("Whole market");
    expect(breadthTitleSentence(b, AS_OF)).not.toContain("Whole market");

    renderWithProviders(() => (
      <MarketBreadthStrip variant="cluster" form="compact" filtered breadth={CLUSTER_BREADTH} asOf={AS_OF} />
    ));
    const root = screen.getByTestId("market-breadth");
    expect(screen.getByTestId("market-breadth-whole-market")).toHaveTextContent("Whole market");
    expect(root.title).toContain("Whole market");
    expect(screen.getByTestId("market-breadth-cluster-text")).toHaveTextContent("1▲ 1▼");
    cleanup();

    renderWithProviders(() => (
      <MarketBreadthStrip variant="cluster" form="compact" breadth={CLUSTER_BREADTH} asOf={AS_OF} />
    ));
    expect(screen.queryByTestId("market-breadth-whole-market")).not.toBeInTheDocument();
    expect(screen.getByTestId("market-breadth").title).not.toContain("Whole market");
  });

  test("cluster text truncates inside its band instead of hard-clipping mid-glyph", () => {
    renderWithProviders(() => (
      <MarketBreadthStrip variant="cluster" form="compact" breadth={CLUSTER_BREADTH} asOf={AS_OF} />
    ));
    const root = screen.getByTestId("market-breadth");
    // The band owns overflow (overflow-hidden Paper / command-bar slot): the
    // cluster must be allowed to shrink and ellipsis-truncate, never sit at
    // flex-shrink-0 and clip a field mid-glyph at the band edge. The full
    // sentence stays in the title either way.
    expect(root.className).not.toContain("flex-shrink-0");
    expect(root.className).toContain("min-w-0");
    const text = screen.getByTestId("market-breadth-cluster-text");
    expect(text.className).toContain("truncate");
    expect(text.className).toContain("min-w-0");
    expect(root.title).toContain("Advances 1");
  });
});
