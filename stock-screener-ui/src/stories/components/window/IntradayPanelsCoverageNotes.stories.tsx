import type { Meta, StoryObj } from "@storybook/html-vite";
import { For } from "solid-js";
import { Stack, Text } from "@/ui";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";

const meta: Meta = {
  title: "App/Window/Intraday Coverage Notes",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Audit note for the intraday-desk story lane (spec §12). Each new panel's presentational " +
          "*View is staged from frozen fixtures in its own story file; the wrappers below own a " +
          "fetch, the shared snapshot hub, a store read or the symbol dock on mount and are " +
          "classified wrapper-only (their views are staged where noted).",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const NOTES: ReadonlyArray<readonly [string, string]> = [
  [
    "intradaySetupBoard.tsx (wrapper, INTRADAY_SETUP_PANEL)",
    "wrapper-only: the window attaches the shared market-snapshot hub, runs useIntradayMatrix (5m+15m fetch) and opens charts via useSymbolDock. Staged instead: IntradaySetupBoardView at App/Window/IntradaySetupBoard, fed by buildIntradayBoard over the frozen pool in intradayFixtures.",
  ],
  [
    "intradaySectorTailwind.tsx (wrapper, INTRADAY_TAILWIND_PANEL)",
    "wrapper-only: the window attaches the snapshot hub and useIntradayMatrix and derives rows with intradaySectorRows. Staged instead: IntradaySectorTailwindView (exported for stories) at App/Window/IntradaySectorTailwind, including its snapshot-required and USA-unavailable states.",
  ],
  [
    "intradayPatterns.tsx (wrapper, INTRADAY_PATTERNS_PANEL)",
    "wrapper-only: the window attaches the hub, runs useIntradayMatrix and opens charts via the dock. Staged instead: IntradayPatternsView at App/Window/IntradayPatterns, fed by flattenIntradayHits over the same frozen pool (slim matrix hits cannot feed PatternListView, so the bespoke row list is what is staged).",
  ],
  [
    "intradayAlerts.tsx (wrapper, INTRADAY_ALERTS_PANEL)",
    "wrapper-only: the window fetches notifier events (fetchNotifierEvents ×3 types) via useIntradayAlerts, reads the watchlist store, and opens charts via the dock. Staged instead: IntradayAlertsView at App/Window/IntradayAlerts, fed by buildIntradayTriggered/flattenIntradayWatchingRows at a fixed IST “now”. No ack/mark-read surface exists to stage — the view is read-only by design.",
  ],
  [
    "useIntradayMatrix.ts / intradayMatrix.ts (shared hook + pure merge)",
    "not staged as a panel: the hook owns the module-scoped matrix cache, dedupe and token-guarded refresh. Its pure merge (buildIntradayMatrixData) is the fixture seam the three matrix stories feed, so merge behaviour is exercised without mounting a fetch.",
  ],
  [
    "panelRegistry.ts / homePanels.ts (intraday ids + preset · Lane E)",
    "descriptor-only here: screener.intradayboard, sector.intradaytailwind, patterns.intraday and alerts.intraday register via lazyPanelSpec and the India-only Intraday preset; registration and preset resolution are covered by panelRegistry/homePanels tests, and the lazy skeleton is staged in LazyPanel. Dock-open and persisted filter/tab settings round-trips are covered by the panel unit tests, not staged.",
  ],
];

export const Exclusions: Story = {
  name: "Intraday exclusions and grouped coverage",
  render: () =>
    solidStory(() => (
      <DemoStack width={980}>
        <DemoPanel title="Intraday desk coverage · wrapper-only surfaces" testId="story-intraday-coverage-frame">
          <Stack gap="xs">
            <For each={NOTES}>
              {([surface, reason], index) => (
                <Text size="sm" c="dimmed" data-testid={`story-intraday-coverage-${index()}`}>
                  {surface} — {reason}
                </Text>
              )}
            </For>
          </Stack>
        </DemoPanel>
      </DemoStack>
    )),
};
