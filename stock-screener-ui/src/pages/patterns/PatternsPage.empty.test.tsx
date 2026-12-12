// @vitest-environment happy-dom
// Harness first: its vi.mock registrations must run before PatternsPage loads.
import { makeHit, makeProps, r, resetHarness, testHooks } from "./PatternsPage.mainHarness";
import { PatternsPage } from "./PatternsPage";

const { afterEach, beforeEach, describe, expect, test, cleanup, fireEvent, screen } = testHooks;

describe("PatternsPage empty and error states", () => {
  beforeEach(resetHarness);
  afterEach(() => cleanup());

  test("an empty custom scope cannot launch a scan from the empty state", () => {
    r(() => (
      <PatternsPage
        {...makeProps({
          universe: "custom",
          customUniverse: "custom",
          results: [],
          total: 0,
          loading: false,
        })}
      />
    ));
    expect(screen.getByTestId("patterns-empty-scan")).toBeDisabled();
    expect(screen.getByText(/Custom scope is empty/i)).toBeInTheDocument();
  });

  test("empty state copy is plain prose, not code identifiers", () => {
    r(() => <PatternsPage {...makeProps({ results: [], total: 0 })} />);
    const empty = screen.getByTestId("patterns-empty");
    expect(empty).toHaveTextContent("No patterns match the current filters.");
    expect(empty).not.toHaveTextContent("patterns()");
    expect(empty).not.toHaveTextContent("filters()");
    // The page and results surface own their background: the app shell's inline
    // BG is dark even in light mode, so a sparse/empty result list must not
    // expose it under light-theme muted text.
    expect(screen.getByTestId("patterns-page")).toHaveClass("bg-fin-bg");
    expect(screen.getByTestId("patterns-results-surface")).toHaveClass("bg-fin-bg");
  });

  test("shows empty state with refresh action", async () => {
    const props = makeProps({ results: [], total: 0 });
    r(() => <PatternsPage {...props} />);
    expect(screen.getByTestId("patterns-empty")).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
    expect(props.refresh).toHaveBeenCalledTimes(1);
  });

  test("empty state offers a scan CTA for the current universe/timeframe", async () => {
    const props = makeProps({ results: [], total: 0, timeframe: "15m", universe: "nifty500" });
    r(() => <PatternsPage {...props} />);
    const cta = screen.getByTestId("patterns-empty-scan");
    expect(cta).toHaveTextContent("Scan 15m now");
    expect(screen.getByTestId("patterns-empty")).toHaveTextContent("Nifty 500 · 15m");
    fireEvent.click(cta);
    expect(props.scan).toHaveBeenCalledTimes(1);
  });

  test("a failed scan with no rows shows a retryable error state, not the generic empty copy", () => {
    const props = makeProps({ results: [], total: 0, error: "Scan failed: boom" });
    r(() => <PatternsPage {...props} />);
    expect(screen.getByTestId("patterns-error")).toHaveTextContent(
      "Patterns could not be loaded. Try again.",
    );
    expect(screen.getByTestId("patterns-error")).not.toHaveTextContent("boom");
    // "No patterns match the current filters" is false for a failed scan: it
    // describes a filtering outcome, not a request that never produced rows.
    expect(screen.queryByTestId("patterns-empty")).not.toBeInTheDocument();
    expect(screen.queryByText(/No patterns match the current filters/i)).not.toBeInTheDocument();

    // Retry refetches the failed load; it must not start a fresh scan job
    // (the empty state keeps the Scan CTA for that).
    fireEvent.click(screen.getByTestId("patterns-error-retry"));
    expect(props.refresh).toHaveBeenCalledTimes(1);
    expect(props.scan).not.toHaveBeenCalled();
  });

  test("a failed scan keeps the alert above rows that are already showing", () => {
    r(() => (
      <PatternsPage
        {...makeProps({ results: [makeHit()], total: 1, error: "Scan failed: boom" })}
      />
    ));
    expect(screen.getByTestId("patterns-error")).toHaveTextContent(
      "Patterns could not be loaded. Try again.",
    );
    expect(screen.getByTestId("patterns-error")).not.toHaveTextContent("boom");
    expect(screen.queryByTestId("patterns-error-retry")).not.toBeInTheDocument();
    expect(screen.getByTestId("patterns-list-row-IRCON-falling_wedge")).toBeInTheDocument();
  });
});
