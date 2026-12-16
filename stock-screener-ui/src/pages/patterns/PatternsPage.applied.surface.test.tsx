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

  test("scan slot reserves the banner height while scanning before any hits paint", () => {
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
    const slot = screen.getByTestId("patterns-scan-progress-slot");
    expect(slot.style.minHeight).toBe(`${SCAN_PROGRESS_BANNER_HEIGHT_PX}px`);
    // No hits yet: the slot is reserved empty, the banner itself not mounted
    // (the placeholder's block-variant progress elsewhere keeps the testid).
    expect(slot.querySelector('[data-testid="patterns-scan-progress"]')).toBeNull();
  });

  test("scan slot is reserved at mount before any rows (idle, no results yet)", () => {
    r(() => <PatternsPage {...makeProps({ results: [], total: 0 })} />);
    const slot = screen.getByTestId("patterns-scan-progress-slot");
    expect(slot.style.minHeight).toBe(`${SCAN_PROGRESS_BANNER_HEIGHT_PX}px`);
    expect(slot.querySelector('[data-testid="patterns-scan-progress"]')).toBeNull();
  });

  test("no scan slot when no scan is active (idle results are not inflated)", () => {
    r(() => <PatternsPage {...makeProps()} />);
    expect(screen.queryByTestId("patterns-scan-progress-slot")).not.toBeInTheDocument();
    expect(screen.queryByTestId("patterns-scan-progress")).not.toBeInTheDocument();
  });

  test("loading with no results and no active scan shows the card skeleton", () => {
    r(() => <PatternsPage {...makeProps({ loading: true, results: [], total: 0 })} />);
    expect(screen.getByTestId("patterns-loading")).toBeInTheDocument();
    expect(screen.getByTestId("patterns-skeleton-grid")).toBeInTheDocument();
    expect(screen.getAllByTestId(/^patterns-skeleton-card-/)).toHaveLength(8);
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    expect(screen.queryByTestId("patterns-grid")).not.toBeInTheDocument();
  });
});
