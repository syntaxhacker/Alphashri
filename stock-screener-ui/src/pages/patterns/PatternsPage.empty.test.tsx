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
    expect(screen.getByTestId("patterns-empty")).toHaveTextContent("No symbols in custom scope");
    expect(screen.getByText(/Custom scope is empty/i)).toBeInTheDocument();
  });

  const completedJob = {
    job_id: "cpj_done",
    universe: "nifty500",
    timeframe: "1D",
    status: "completed",
    total: 500,
    done: 500,
    failed: 0,
    skipped: 0,
    queue_position: null,
    started_at: null,
    finished_at: "2026-09-30T10:00:00",
    data_through: "2026-09-30",
    error: null,
  };

  test("after a completed scan the empty state says the scan found nothing", () => {
    r(() => (
      <PatternsPage {...makeProps({ results: [], total: 0, job: completedJob as never })} />
    ));
    const empty = screen.getByTestId("patterns-empty");
    expect(empty).toHaveTextContent("Scan finished — no matches");
    expect(empty).not.toHaveTextContent("No scan yet");
    const detail = screen.getByTestId("patterns-empty-detail");
    expect(detail).toHaveTextContent("The last scan of Nifty 500 · 1D found no patterns.");
    expect(detail).not.toHaveTextContent("run a scan");
    // The scan CTA stays: a second run is still the way to look again.
    expect(screen.getByTestId("patterns-empty-scan")).toBeInTheDocument();
  });

  test("a completed job from another universe does not claim this view was scanned", () => {
    r(() => (
      <PatternsPage
        {...makeProps({
          universe: "nifty50",
          results: [],
          total: 0,
          job: { ...completedJob, universe: "nifty500" } as never,
        })}
      />
    ));
    expect(screen.getByTestId("patterns-empty")).toHaveTextContent("No scan yet");
    expect(screen.getByTestId("patterns-empty-detail")).toHaveTextContent("run a scan");
  });

  test("empty state copy is plain prose, not code identifiers", () => {
    r(() => <PatternsPage {...makeProps({ results: [], total: 0 })} />);
    const empty = screen.getByTestId("patterns-empty");
    // No filters and no scan: name the missing scan, not a filter cause.
    expect(empty).toHaveTextContent("No scan yet");
    expect(empty).not.toHaveTextContent("No patterns match the current filters.");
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

  test("idle empty state fills the results surface like the loading skeleton", () => {
    r(() => <PatternsPage {...makeProps({ results: [], total: 0 })} />);
    // A 110px card pinned to the top of an 800px surface reads as a collapsed
    // skeleton: the empty state owns the same box the loading placeholder did.
    const empty = screen.getByTestId("patterns-empty");
    expect(empty.className).toContain("flex-1");
    expect(empty.className).toContain("min-h-0");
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
    // Enabled Retry keeps the orange-filled primary treatment.
    expect(screen.getByTestId("patterns-error-retry").className).toContain("ui-button-primary-bg");
    fireEvent.click(screen.getByTestId("patterns-error-retry"));
    expect(props.refresh).toHaveBeenCalledTimes(1);
    expect(props.scan).not.toHaveBeenCalled();
  });

  // Retry now refetches the failed load (retryLoad, not a scan), but it stays
  // disabled in the read-only live scope like the other scan-adjacent CTAs.
  // The surface model carries the display label for the universe id (PatternsPage
  // `displayUniverse`): pin every form it can take for `live`.
  test("error-state retry is disabled in the live scope (fallback upper-case label)", () => {
    r(() => (
      <PatternsPage
        {...makeProps({ universe: "live", results: [], total: 0, error: "Scan failed: boom" })}
      />
    ));
    expect(screen.getByTestId("patterns-error-retry")).toBeDisabled();
    // Live-disabled reads inactive: neutral surface, no orange fill.
    expect(screen.getByTestId("patterns-error-retry").className).toContain(
      "ui-button-neutral-surface-alt",
    );
    expect(screen.getByTestId("patterns-error-retry").className).not.toContain(
      "ui-button-primary-bg",
    );
  });

  test("error-state retry is disabled in the live scope (registry label)", () => {
    r(() => (
      <PatternsPage
        {...makeProps({
          universes: [{ id: "live", label: "Live Intraday", count: 2214 }],
          universe: "live",
          results: [],
          total: 0,
          error: "Scan failed: boom",
        })}
      />
    ));
    expect(screen.getByTestId("patterns-error-retry")).toBeDisabled();
  });

  test("error-state retry is disabled in the live scope (raw id form)", () => {
    r(() => (
      <PatternsPage
        {...makeProps({
          universes: [{ id: "live", label: "live", count: 0 }],
          universe: "live",
          results: [],
          total: 0,
          error: "Scan failed: boom",
        })}
      />
    ));
    expect(screen.getByTestId("patterns-error-retry")).toBeDisabled();
  });

  test("a failed scan keeps the alert above rows that are already showing", () => {
    const props = makeProps({ results: [makeHit()], total: 1, error: "Scan failed: boom" });
    r(() => <PatternsPage {...props} />);
    expect(screen.getByTestId("patterns-error")).toHaveTextContent(
      "Patterns could not be loaded. Try again.",
    );
    expect(screen.getByTestId("patterns-error")).not.toHaveTextContent("boom");
    expect(screen.getByTestId("patterns-list-row-IRCON-falling_wedge")).toBeInTheDocument();
    // The banner over rows is no dead end: Retry refetches the failed load.
    fireEvent.click(screen.getByTestId("patterns-error-retry"));
    expect(props.refresh).toHaveBeenCalledTimes(1);
  });
});
