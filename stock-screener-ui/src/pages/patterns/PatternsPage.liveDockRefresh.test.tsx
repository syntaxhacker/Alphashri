// @vitest-environment happy-dom
// Harness first: its vi.mock registrations must run before PatternsPage loads.
import { fetchPatternHit, makeHit, makeProps, r, resetHarness, SUMMARY, testHooks } from "./PatternsPage.mainHarness";
import { PatternsPage } from "./PatternsPage";

const { afterEach, beforeEach, describe, expect, test, cleanup, createSignal, fireEvent, screen, waitFor, vi } =
  testHooks;

const desktopMatchMedia = (query: string) => ({
  matches: query.includes("1200px"),
  media: query,
  onchange: null,
  addListener: vi.fn(),
  removeListener: vi.fn(),
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
  dispatchEvent: vi.fn(),
});

describe("PatternsPage live dock refresh", () => {
  beforeEach(() => {
    resetHarness();
    vi.stubGlobal("matchMedia", desktopMatchMedia);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  test("dock survives an equal and a changed live results refresh", async () => {
    const [results, setResults] = createSignal([makeHit()]);
    r(() => (
      <PatternsPage
        {...makeProps({ universe: "live", defaultView: "list" })}
        results={results()}
        summary={SUMMARY}
      />
    ));

    fireEvent.click(screen.getByTestId("patterns-list-row-IRCON-falling_wedge"));
    await screen.findByTestId("patterns-chart-dock");
    expect(screen.getByTestId("patterns-fullscreen-active-hit")).toHaveTextContent("Falling Wedge");

    // Equal refresh: fresh array + fresh objects, same content.
    setResults([makeHit()]);
    await waitFor(() => expect(screen.queryByTestId("patterns-chart-dock")).toBeInTheDocument());

    // Changed refresh: same identity, new content — the dock follows it.
    setResults([makeHit({ confidence: 91.2, pattern_name: "Falling Wedge (live)" })]);
    await waitFor(() =>
      expect(screen.getByTestId("patterns-fullscreen-active-hit")).toHaveTextContent(
        "Falling Wedge (live)",
      ),
    );
    expect(screen.queryByTestId("patterns-chart-dock")).toBeInTheDocument();
  });

  test("summary last_scan_at change keeps the dock and content follows the refreshed row", async () => {
    const [results, setResults] = createSignal([makeHit()]);
    const [summary, setSummary] = createSignal(SUMMARY);
    r(() => (
      <PatternsPage
        {...makeProps({ universe: "live", defaultView: "list" })}
        results={results()}
        summary={summary()}
      />
    ));
    fireEvent.click(screen.getByTestId("patterns-list-row-IRCON-falling_wedge"));
    await screen.findByTestId("patterns-chart-dock");
    fetchPatternHit.mockClear();
    fetchPatternHit.mockResolvedValue(makeHit({ confidence: 91.2 }) as never);

    setResults([makeHit({ confidence: 91.2, pattern_name: "Falling Wedge (live)" })]);
    setSummary({ ...SUMMARY, last_scan_at: "2026-12-23T10:00:00Z" });
    await waitFor(() =>
      expect(screen.getByTestId("patterns-fullscreen-active-hit")).toHaveTextContent(
        "Falling Wedge (live)",
      ),
    );
    expect(screen.queryByTestId("patterns-chart-dock")).toBeInTheDocument();
    expect(fetchPatternHit).toHaveBeenCalledWith(1);
  });

  test("explicit close still closes the dock", async () => {
    r(() => (
      <PatternsPage
        {...makeProps({ universe: "live", defaultView: "list", results: [makeHit()] })}
        summary={SUMMARY}
      />
    ));
    fireEvent.click(screen.getByTestId("patterns-list-row-IRCON-falling_wedge"));
    await screen.findByTestId("patterns-chart-dock");

    fireEvent.click(screen.getByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByTestId("patterns-chart-dock")).not.toBeInTheDocument());
  });

  test("tab change still closes the dock", async () => {
    r(() => (
      <PatternsPage
        {...makeProps({ universe: "live", defaultView: "list", results: [makeHit()] })}
        summary={SUMMARY}
      />
    ));
    fireEvent.click(screen.getByTestId("patterns-list-row-IRCON-falling_wedge"));
    await screen.findByTestId("patterns-chart-dock");

    fireEvent.click(screen.getByTestId("patterns-tab-watch"));
    await waitFor(() => expect(screen.queryByTestId("patterns-chart-dock")).not.toBeInTheDocument());
  });
});
