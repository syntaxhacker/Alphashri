// @vitest-environment happy-dom
// Harness first: its vi.mock registrations must run before PatternsPage loads.
import {
  fetchPatternMatrix,
  makeHit,
  makeProps,
  r,
  resetHarness,
  testHooks,
} from "./PatternsPage.mainHarness";
import { PatternsPage } from "./PatternsPage";

const {
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
  cleanup,
  fireEvent,
  screen,
  waitFor,
  within,
  vi,
} = testHooks;

describe("PatternsPage coverage: streaming note", () => {
  beforeEach(resetHarness);
  afterEach(() => cleanup());

  test("streaming with painted rows shows the loading-more count against the total", () => {
    r(() => <PatternsPage {...makeProps({ streaming: true, total: 42 })} />);
    expect(screen.getByTestId("patterns-streaming")).toHaveTextContent("loading more… 1 of 42");
  });

  test("streaming with no raw results does not show the loading-more note", () => {
    r(() => <PatternsPage {...makeProps({ streaming: true, results: [], total: 42 })} />);
    expect(screen.queryByTestId("patterns-streaming")).not.toBeInTheDocument();
  });
});

describe("PatternsPage coverage: multi-timeframe hint", () => {
  beforeEach(resetHarness);
  afterEach(() => cleanup());

  test("a multi-timeframe selection in List view shows which timeframe List/Grid uses", () => {
    r(() => (
      <PatternsPage
        {...makeProps({ defaultView: "list", selectedTimeframes: ["1D", "15m"] })}
      />
    ));
    expect(screen.getByTestId("patterns-multi-tf-hint")).toHaveTextContent("List/Grid: 1D only");
  });

  test("a remembered matrix All selection outside Matrix view also shows the hint", () => {
    r(() => (
      <PatternsPage {...makeProps({ defaultView: "list", matrixAllTimeframes: true })} />
    ));
    expect(screen.getByTestId("patterns-multi-tf-hint")).toHaveTextContent(
      "List/Grid: 1D · Matrix: All timeframes",
    );
  });

  test("multi-timeframe selection plus remembered All names both surfaces", () => {
    r(() => (
      <PatternsPage
        {...makeProps({
          defaultView: "list",
          selectedTimeframes: ["1D", "15m"],
          matrixAllTimeframes: true,
        })}
      />
    ));
    expect(screen.getByTestId("patterns-multi-tf-hint")).toHaveTextContent(
      "List/Grid: 1D only · Matrix: All timeframes",
    );
  });

  test("a single concrete timeframe in List view shows no multi-timeframe hint", () => {
    r(() => <PatternsPage {...makeProps({ defaultView: "list" })} />);
    expect(screen.queryByTestId("patterns-multi-tf-hint")).not.toBeInTheDocument();
  });
});

describe("PatternsPage coverage: header stat filter toggles", () => {
  beforeEach(resetHarness);
  afterEach(() => cleanup());

  test("clicking the Confirmed stat adds the confirmed status filter", () => {
    const base = makeProps();
    const props = { ...base, filters: { ...base.filters, status: [] } };
    r(() => <PatternsPage {...props} />);
    fireEvent.click(screen.getByTestId("patterns-stat-confirmed"));
    expect(props.setFilter).toHaveBeenCalledWith("status", ["confirmed"]);
  });

  test("clicking the Confirmed stat again removes the confirmed status filter", () => {
    const base = makeProps();
    const props = { ...base, filters: { ...base.filters, status: ["confirmed"] } };
    r(() => <PatternsPage {...props} />);
    fireEvent.click(screen.getByTestId("patterns-stat-confirmed"));
    expect(props.setFilter).toHaveBeenCalledWith("status", []);
  });

  test("clicking the bullish and bearish stats maps each to the direction filter", () => {
    const base = makeProps();
    const props = { ...base, filters: { ...base.filters, direction: [] } };
    r(() => <PatternsPage {...props} />);
    fireEvent.click(screen.getByTestId("patterns-stat-bullish"));
    fireEvent.click(screen.getByTestId("patterns-stat-bearish"));
    expect(props.setFilter).toHaveBeenNthCalledWith(1, "direction", ["bullish"]);
    expect(props.setFilter).toHaveBeenNthCalledWith(2, "direction", ["bearish"]);
  });
});

describe("PatternsPage coverage: keyboard shortcuts", () => {
  beforeEach(resetHarness);
  afterEach(() => cleanup());

  test("pressing / outside a text field focuses the results search", () => {
    r(() => <PatternsPage {...makeProps()} />);
    const search = screen.getByTestId("patterns-results-search");
    expect(document.activeElement).not.toBe(search);
    fireEvent.keyDown(document.body, { key: "/" });
    expect(document.activeElement).toBe(search);
  });

  test("typing f inside the results search does not open the filter modal", () => {
    r(() => <PatternsPage {...makeProps()} />);
    const search = screen.getByTestId("patterns-results-search");
    fireEvent.focus(search);
    fireEvent.keyDown(search, { key: "f" });
    expect(screen.queryByTestId("patterns-filter-modal")).not.toBeInTheDocument();
  });
});

describe("PatternsPage coverage: index-group guard", () => {
  beforeEach(resetHarness);
  afterEach(() => cleanup());

  const hits = [makeHit({ id: 11, symbol: "NIFTY" }), makeHit({ id: 12, symbol: "IRCON" })];

  test("a big index group on a non-indices universe does not filter the rows", () => {
    r(() => (
      <PatternsPage
        {...makeProps({ universe: "nifty500", indexGroup: "big", results: hits, total: 2 })}
      />
    ));
    expect(screen.getByTestId("patterns-list-row-NIFTY-falling_wedge")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-list-row-IRCON-falling_wedge")).toBeInTheDocument();
  });

  test("the big index group on the indices universe keeps only big-index rows", () => {
    r(() => (
      <PatternsPage
        {...makeProps({ universe: "indices", indexGroup: "big", results: hits, total: 2 })}
      />
    ));
    expect(screen.getByTestId("patterns-list-row-NIFTY-falling_wedge")).toBeInTheDocument();
    expect(screen.queryByTestId("patterns-list-row-IRCON-falling_wedge")).not.toBeInTheDocument();
  });
});

describe("PatternsPage coverage: search clear", () => {
  beforeEach(resetHarness);
  afterEach(() => cleanup());

  test("clearing a committed query commits an empty q after the debounce", async () => {
    const base = makeProps();
    const props = { ...base, filters: { ...base.filters, q: "TCS" } };
    r(() => <PatternsPage {...props} />);
    const search = screen.getByTestId("patterns-results-search");
    expect(search).toHaveValue("TCS");

    fireEvent.input(search, { target: { value: "" } });
    await waitFor(() => expect(props.setFilter).toHaveBeenCalledWith("q", ""), {
      timeout: 3000,
    });
    expect(search).toHaveValue("");
  });
});

describe("PatternsPage coverage: single-timeframe matrix failure", () => {
  beforeEach(resetHarness);
  afterEach(() => cleanup());

  // A failed matrix fetch owns the surface (like a failed scan does) instead
  // of falling through to the "no patterns match" empty placeholder
  // underneath the error alert. Regression guard for that ownership rule.
  test("a failed matrix fetch shows the error surface without the empty-match placeholder", async () => {
    fetchPatternMatrix.mockRejectedValue(new Error("matrix boom"));
    r(() => (
      <PatternsPage {...makeProps({ defaultView: "matrix", results: [], total: 0 })} />
    ));

    const alert = await screen.findByTestId("patterns-matrix-error", {}, { timeout: 5000 });
    expect(alert).toHaveTextContent("Patterns could not be loaded. Try again.");
    expect(alert).not.toHaveTextContent("matrix boom");
    expect(screen.queryByTestId("patterns-symbol-matrix")).not.toBeInTheDocument();
    expect(screen.queryByTestId("patterns-empty")).not.toBeInTheDocument();
  });
});

describe("PatternsPage coverage: copy failure feedback", () => {
  beforeEach(resetHarness);
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  test("a rejected clipboard write shows the Copy failed toast, not a success toast", async () => {
    const writeText = vi.fn().mockRejectedValue(new Error("denied"));
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    r(() => <PatternsPage {...makeProps()} />);

    fireEvent.click(screen.getByTestId("patterns-overflow"));
    fireEvent.click(await screen.findByTestId("patterns-copy-csv"));

    const toast = await screen.findByTestId("patterns-copy-toast");
    expect(toast).toHaveTextContent("Copy failed");
    expect(toast).not.toHaveTextContent("Copied");
  });
});

describe("PatternsPage coverage: empty custom scope force refresh", () => {
  beforeEach(resetHarness);
  afterEach(() => cleanup());

  test("Force refresh in the overflow menu is disabled for an empty custom scope and does not fire", async () => {
    const props = makeProps({ universe: "custom" });
    r(() => <PatternsPage {...props} />);

    fireEvent.click(screen.getByTestId("patterns-overflow"));
    const item = await screen.findByTestId("patterns-force-refresh");
    expect(item).toHaveAttribute("aria-disabled", "true");

    fireEvent.click(item);
    expect(props.forceRefresh).not.toHaveBeenCalled();
  });
});

describe("PatternsPage coverage: unknown universe label", () => {
  beforeEach(resetHarness);
  afterEach(() => cleanup());

  test("an unregistered universe id falls back to an uppercased label in the empty copy", () => {
    r(() => (
      <PatternsPage {...makeProps({ universe: "usa_sp500", results: [], total: 0 })} />
    ));
    const empty = screen.getByTestId("patterns-empty");
    expect(empty).toHaveTextContent("USA SP500 · 1D");
    expect(empty).not.toHaveTextContent("usa_sp500");
  });
});

const dockMatchMedia = (query: string) => ({
  matches: query.includes("1200px"),
  media: query,
  onchange: null,
  addListener: vi.fn(),
  removeListener: vi.fn(),
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
  dispatchEvent: vi.fn(),
});

describe("PatternsPage coverage: dock close button", () => {
  beforeEach(resetHarness);
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  test("the dock Close button closes the chart while results stay put, and the row reopens it", async () => {
    vi.stubGlobal("matchMedia", dockMatchMedia);
    try {
      r(() => <PatternsPage {...makeProps()} />);
      fireEvent.click(screen.getByTestId("patterns-list-row-IRCON-falling_wedge"));
      const dock = await screen.findByTestId("patterns-chart-dock", {}, { timeout: 5000 });
      expect(screen.getByTestId("patterns-list")).toBeInTheDocument();

      fireEvent.click(within(dock).getByRole("button", { name: "Close" }));
      await waitFor(() =>
        expect(screen.queryByTestId("patterns-chart-dock")).not.toBeInTheDocument(),
      );
      expect(screen.getByTestId("patterns-list")).toBeInTheDocument();

      fireEvent.click(screen.getByTestId("patterns-list-row-IRCON-falling_wedge"));
      expect(
        await screen.findByTestId("patterns-chart-dock", {}, { timeout: 5000 }),
      ).toBeInTheDocument();
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
