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
import { PATTERNS_USA_GUIDANCE } from "./page/usePatternsPage";

const { afterEach, beforeEach, describe, expect, test, cleanup, fireEvent, screen, waitFor } =
  testHooks;

function setHomeMarket(value: string | null) {
  if (value == null) window.localStorage.removeItem("home.market");
  else window.localStorage.setItem("home.market", value);
}

function fireHomeStorageEvent() {
  window.dispatchEvent(new StorageEvent("storage", { key: "home.market" }));
}

describe("PatternsPage USA guard", () => {
  beforeEach(() => {
    resetHarness();
    setHomeMarket(null);
    fetchPatternMatrix.mockResolvedValue({ rows: [], timeframes: ["1D"] });
  });
  afterEach(() => {
    cleanup();
    setHomeMarket(null);
  });

  test("a USA patterns universe shows one calm guidance state, no rows or errors, and scan is inert", () => {
    const props = makeProps({
      universe: "us",
      results: [makeHit()],
      total: 1,
      error: "unknown universe 'us'",
    });
    r(() => <PatternsPage {...props} />);

    expect(screen.getByTestId("patterns-usa-unavailable")).toHaveTextContent(PATTERNS_USA_GUIDANCE);
    expect(screen.queryAllByTestId("patterns-usa-unavailable")).toHaveLength(1);
    expect(screen.queryByTestId("patterns-error")).not.toBeInTheDocument();
    expect(screen.queryByTestId("patterns-empty")).not.toBeInTheDocument();
    expect(screen.queryByTestId("patterns-list-row-IRCON-falling_wedge")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("patterns-scan-again"));
    expect(props.scan).not.toHaveBeenCalled();
  });

  test("home market USA (localStorage home.market) guards an Indian patterns universe too", () => {
    setHomeMarket("usa");
    const props = makeProps({ universe: "nifty500", results: [makeHit()], total: 1 });
    r(() => <PatternsPage {...props} />);

    expect(screen.getByTestId("patterns-usa-unavailable")).toHaveTextContent(PATTERNS_USA_GUIDANCE);
    expect(screen.queryByTestId("patterns-list-row-IRCON-falling_wedge")).not.toBeInTheDocument();
    expect(screen.queryByTestId("patterns-empty")).not.toBeInTheDocument();
    expect(screen.queryByTestId("patterns-error")).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId("patterns-scan-again"));
    expect(props.scan).not.toHaveBeenCalled();
    expect(props.refresh).not.toHaveBeenCalled();
  });

  test("matrix and All-timeframes fetches are not fired under the USA guard", async () => {
    const props = makeProps({
      universe: "usa",
      results: [makeHit()],
      total: 1,
      view: "matrix",
      matrixAllTimeframes: true,
      timeframes: [
        { id: "1m", label: "1m" },
        { id: "1D", label: "1D" },
      ] as never,
    });
    r(() => <PatternsPage {...props} />);

    expect(screen.getByTestId("patterns-usa-unavailable")).toBeInTheDocument();
    // The matrix hooks debounce 120ms; give any (buggy) fetch a chance to fire.
    await new Promise((resolve) => setTimeout(resolve, 350));
    expect(fetchPatternMatrix).not.toHaveBeenCalled();
    // The results element is constructed as a prop even when the guidance
    // owns the surface, so assert on rendered sections, not the container.
    expect(document.querySelectorAll('[data-testid^="patterns-matrix-all-section-"]')).toHaveLength(0);
  });

  test("switching the home market back to India mid-session recovers rows without a reload", async () => {
    const props = makeProps({ universe: "nifty500", results: [makeHit()], total: 1 });
    r(() => <PatternsPage {...props} />);
    expect(screen.getByTestId("patterns-list-row-IRCON-falling_wedge")).toBeInTheDocument();

    setHomeMarket("usa");
    fireHomeStorageEvent();
    expect(await screen.findByTestId("patterns-usa-unavailable", {}, { timeout: 5000 })).toBeInTheDocument();
    expect(screen.queryByTestId("patterns-list-row-IRCON-falling_wedge")).not.toBeInTheDocument();

    setHomeMarket("india");
    fireHomeStorageEvent();
    await waitFor(
      () => expect(screen.getByTestId("patterns-list-row-IRCON-falling_wedge")).toBeInTheDocument(),
      { timeout: 5000 },
    );
    expect(screen.queryByTestId("patterns-usa-unavailable")).not.toBeInTheDocument();
  });

  test("a USA patterns universe recovers when the universe prop returns to an Indian one", async () => {
    const usaProps = makeProps({ universe: "us", results: [makeHit()], total: 1 });
    const first = r(() => <PatternsPage {...usaProps} />);
    expect(screen.getByTestId("patterns-usa-unavailable")).toBeInTheDocument();
    first.unmount();

    const indiaProps = makeProps({ universe: "nifty500", results: [makeHit()], total: 1 });
    r(() => <PatternsPage {...indiaProps} />);
    expect(screen.queryByTestId("patterns-usa-unavailable")).not.toBeInTheDocument();
    expect(screen.getByTestId("patterns-list-row-IRCON-falling_wedge")).toBeInTheDocument();
  });
});
