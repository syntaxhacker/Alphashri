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
});
