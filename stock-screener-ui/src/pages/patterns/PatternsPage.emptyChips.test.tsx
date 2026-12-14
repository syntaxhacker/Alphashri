// @vitest-environment happy-dom
// Harness first: its vi.mock registrations must run before PatternsPage loads.
import { makeProps, r, resetHarness, testHooks } from "./PatternsPage.mainHarness";
import { PatternsPage } from "./PatternsPage";

const { afterEach, beforeEach, describe, expect, test, cleanup, screen, fireEvent } = testHooks;

describe("PatternsPage", () => {
  beforeEach(resetHarness);
  afterEach(() => cleanup());

  test("empty-state filter chips and refresh chip render without ReferenceError", async () => {
    const chipProps = makeProps({
      results: [],
      total: 0,
      filters: { ...makeProps().filters, family: ["reversal"], direction: ["bullish"] },
    });
    const chipView = r(() => <PatternsPage {...chipProps} />);
    expect(screen.getByTestId("patterns-empty-relax")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-empty-relax-family:reversal")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-empty-relax-direction:bullish")).toBeInTheDocument();
    chipView.unmount();

    r(() => <PatternsPage {...makeProps({ loading: true })} />);
    expect(await screen.findByTestId("patterns-refreshing")).toBeInTheDocument();
  });

  test("empty state offers the search relax chip when only search is active", async () => {
    const searchProps = makeProps({
      results: [],
      total: 0,
      filters: { ...makeProps().filters, q: "zzzz" },
    });
    const view = r(() => <PatternsPage {...searchProps} />);
    expect(screen.getByTestId("patterns-empty-relax")).toBeInTheDocument();
    const relax = screen.getByTestId("patterns-empty-relax-q:zzzz");
    expect(relax).toHaveTextContent('Search: "zzzz"');
    await fireEvent.click(relax);
    expect(searchProps.setFilter).toHaveBeenCalledWith("q", "");
    view.unmount();
  });

  test("search-only no-match blames the query, not a missing scan", async () => {
    const searchProps = makeProps({
      results: [],
      total: 0,
      filters: { ...makeProps().filters, q: "zzzz" },
    });
    r(() => <PatternsPage {...searchProps} />);

    const detail = screen.getByTestId("patterns-empty-detail");
    expect(detail).toHaveTextContent('No patterns match "zzzz" in the current results.');
    expect(detail).not.toHaveTextContent("run a scan");
    // The scan CTA is demoted away: clearing the search is the primary action.
    expect(screen.queryByTestId("patterns-empty-scan")).not.toBeInTheDocument();
    const clear = screen.getByTestId("patterns-empty-clear-search");
    expect(clear).toHaveTextContent("Clear search");
    await fireEvent.click(clear);
    expect(searchProps.setFilter).toHaveBeenCalledWith("q", "");
    expect(searchProps.scan).not.toHaveBeenCalled();
  });

  test("restrictive-filter no-match offers Clear filters as the primary action", async () => {
    const props = makeProps({
      results: [],
      total: 0,
      filters: { ...makeProps().filters, direction: ["bullish"] },
    });
    r(() => <PatternsPage {...props} />);

    expect(screen.getByTestId("patterns-empty-detail")).toHaveTextContent(
      "No patterns match the active filters in the current results.",
    );
    expect(screen.queryByTestId("patterns-empty-scan")).not.toBeInTheDocument();
    const clear = screen.getByTestId("patterns-empty-clear-filters");
    expect(clear).toHaveTextContent("Clear filters");
    await fireEvent.click(clear);
    expect(props.resetFilters).toHaveBeenCalledTimes(1);
    expect(props.scan).not.toHaveBeenCalled();
  });

  test("no-filter empty keeps the run-a-scan copy and scan CTA", () => {
    r(() => <PatternsPage {...makeProps({ results: [], total: 0 })} />);

    expect(screen.getByTestId("patterns-empty-detail")).toHaveTextContent(
      "No results yet for Nifty 500 · 1D — run a scan.",
    );
    expect(screen.getByTestId("patterns-empty-scan")).toBeInTheDocument();
    expect(screen.queryByTestId("patterns-empty-clear-search")).not.toBeInTheDocument();
    expect(screen.queryByTestId("patterns-empty-clear-filters")).not.toBeInTheDocument();
  });
});
