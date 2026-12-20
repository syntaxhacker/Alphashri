// @vitest-environment happy-dom
// Harness first: its vi.mock registrations must run before PatternsPage loads.
import { makeProps, r, resetHarness, testHooks } from "./PatternsPage.appliedHarness";
import { PatternsPage } from "./PatternsPage";
import { SCAN_PROGRESS_BANNER_HEIGHT_PX } from "@/components/patterns/ScanProgress";

const { afterEach, beforeEach, describe, expect, test, cleanup, fireEvent, screen } = testHooks;

describe("PatternsPage busy + empty surfaces", () => {
  beforeEach(resetHarness);
  afterEach(() => cleanup());

  test("scan banner stays above the results while a scan runs with results", async () => {
    r(() =>
      <PatternsPage
        {...makeProps({
          scanning: true,
          job: {
            job_id: "cpj_banner",
            universe: "nifty500",
            timeframe: "1D",
            status: "running",
            total: 50,
            done: 12,
            failed: 0,
            skipped: 0,
            queue_position: null,
            started_at: null,
            finished_at: null,
            data_through: null,
            error: null,
          },
        })}
      />,
    );
    fireEvent.click(screen.getByRole("button", { name: "Grid" }));
    // Banner variant (compact count, no spaces around the slash) + grid kept.
    expect(screen.getByTestId("patterns-scan-progress")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-scan-progress-count")).toHaveTextContent("12/50 stocks");
    expect(await screen.findByTestId("patterns-grid")).toBeInTheDocument();
    expect(screen.queryByTestId("patterns-empty")).not.toBeInTheDocument();
    expect(screen.queryByTestId("patterns-loading")).not.toBeInTheDocument();
    // The banner sits in the reserved scan slot (exact banner height).
    const slot = screen.getByTestId("patterns-scan-progress-slot");
    expect(slot).toContainElement(screen.getByTestId("patterns-scan-progress"));
    expect(slot.style.minHeight).toBe(`${SCAN_PROGRESS_BANNER_HEIGHT_PX}px`);
  });

  test("no scan slot while scanning before any hits paint (no banner can render)", () => {
    r(() =>
      <PatternsPage
        {...makeProps({
          scanning: true,
          results: [],
          total: 0,
          job: {
            job_id: "cpj_banner",
            universe: "nifty500",
            timeframe: "1D",
            status: "running",
            total: 50,
            done: 0,
            failed: 0,
            skipped: 0,
            queue_position: null,
            started_at: null,
            finished_at: null,
            data_through: null,
            error: null,
          },
        })}
      />,
    );
    // No hits yet: the banner cannot render, so no dead 34px band is reserved
    // (the placeholder's block-variant progress elsewhere keeps the testid).
    expect(screen.queryByTestId("patterns-scan-progress-slot")).not.toBeInTheDocument();
  });

  test("no scan slot at mount before any rows (idle, no results yet)", () => {
    r(() => <PatternsPage {...makeProps({ results: [], total: 0 })} />);
    expect(screen.queryByTestId("patterns-scan-progress-slot")).not.toBeInTheDocument();
  });

  test("no scan slot when no scan is active (idle results are not inflated)", () => {
    r(() => <PatternsPage {...makeProps()} />);
    expect(screen.queryByTestId("patterns-scan-progress-slot")).not.toBeInTheDocument();
    expect(screen.queryByTestId("patterns-scan-progress")).not.toBeInTheDocument();
  });

  test("loading with no results and no active scan shows the skeleton for the active view", () => {
    // The harness default view is List: the skeleton must promise rows, not
    // a card grid the user will never see.
    r(() => <PatternsPage {...makeProps({ loading: true, results: [], total: 0 })} />);
    expect(screen.getByTestId("patterns-loading")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-skeleton-list")).toBeInTheDocument();
    expect(screen.getAllByTestId(/^patterns-skeleton-list-row-/)).toHaveLength(8);
    expect(screen.queryByTestId("patterns-skeleton-grid")).not.toBeInTheDocument();
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    expect(screen.queryByTestId("patterns-list")).not.toBeInTheDocument();
  });
});
