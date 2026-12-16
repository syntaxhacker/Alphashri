// @vitest-environment happy-dom
// Harness first: its vi.mock registrations must run before PatternsPage loads.
import {
  fetchSymbolChart,
  makeHit,
  makeProps,
  r,
  resetHarness,
  testHooks,
} from "./PatternsPage.appliedHarness";
import { PatternsPage } from "./PatternsPage";
import type { PatternHitDTO, TFSpec } from "@/types/chartPatterns";

const { afterEach, beforeEach, describe, expect, test, cleanup, fireEvent, screen, vi, createSignal } =
  testHooks;

const TFS: TFSpec[] = [
  {
    id: "1D",
    label: "1D",
    minutes: 1440,
    native: "days/1",
    source_tf: null,
    max_lookback_days: 730,
    min_bars: 60,
  },
  {
    id: "15m",
    label: "15m",
    minutes: 15,
    native: "minutes/15",
    source_tf: null,
    max_lookback_days: 90,
    min_bars: 60,
  },
];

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

type ChartArgsControls = {
  setTimeframe: (value: string) => void;
  setLookbackBars: (value: number | null) => void;
};

let controls: ChartArgsControls;

/** Mirrors PatternsContainer: the page props are live signal reads, not snapshots. */
function SignalHost(props: {
  initialTimeframe: string;
  initialLookback?: number | null;
  results: PatternHitDTO[];
}) {
  const [timeframe, setTimeframe] = createSignal(props.initialTimeframe);
  const [selectedTimeframes, setSelectedTimeframes] = createSignal([props.initialTimeframe]);
  const [lookbackBars, setLookbackBars] = createSignal<number | null>(
    props.initialLookback ?? null,
  );

  const changeTimeframe = (value: string) => {
    setTimeframe(value);
    setSelectedTimeframes([value]);
  };
  const changeSelection = (next: string[]) => {
    setSelectedTimeframes(next);
    if (!next.includes(timeframe())) setTimeframe(next[0] ?? timeframe());
  };
  controls = { setTimeframe: changeTimeframe, setLookbackBars };

  return (
    <PatternsPage
      {...makeProps()}
      timeframes={TFS}
      timeframe={timeframe()}
      setTimeframe={changeTimeframe}
      selectedTimeframes={selectedTimeframes()}
      setSelectedTimeframes={changeSelection}
      lookbackBars={lookbackBars()}
      setLookbackBars={setLookbackBars}
      results={props.results}
      total={props.results.length}
    />
  );
}

describe("PatternsPage chart args stay live after mount", () => {
  beforeEach(resetHarness);
  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  test("a card opened after lookback/TF changes fetches the current lookback", async () => {
    const hit = makeHit({ timeframe: "15m" });
    r(() => (
      <SignalHost initialTimeframe="1D" initialLookback={null} results={[hit]} />
    ));

    controls.setLookbackBars(250);
    controls.setTimeframe("15m");

    fireEvent.click(screen.getByRole("button", { name: "Grid" }));
    fireEvent.click(await screen.findByTestId("patterns-card-IRCON-falling_wedge"));
    expect(await screen.findByTestId("patterns-fullscreen-modal")).toBeInTheDocument();

    expect(fetchSymbolChart).toHaveBeenCalledWith(
      "IRCON",
      "15m",
      expect.objectContaining({ detectPatterns: false, lookbackBars: 250 }),
    );
    // India-only page today: chartViewProps forwards the (absent) state market.
    expect(screen.getByTestId("patterns-fullscreen-market")).toHaveTextContent("");
  });

  test("a chart icon opened after lookback/TF changes fetches the current frame", async () => {
    vi.stubGlobal("matchMedia", dockMatchMedia);
    try {
      r(() => (
        <SignalHost initialTimeframe="1D" initialLookback={null} results={[makeHit()]} />
      ));

      controls.setLookbackBars(250);
      controls.setTimeframe("15m");

      fireEvent.click(screen.getByTestId("patterns-list-chart-IRCON"));
      expect(
        await screen.findByTestId("patterns-chart-dock", {}, { timeout: 3000 }),
      ).toBeInTheDocument();

      await vi.waitFor(() =>
        expect(fetchSymbolChart).toHaveBeenCalledWith(
          "IRCON",
          "15m",
          expect.objectContaining({ detectPatterns: true, lookbackBars: 250 }),
        ),
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
