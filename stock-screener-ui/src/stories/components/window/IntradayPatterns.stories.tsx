import type { Meta, StoryObj } from "@storybook/html-vite";
import { createMemo, createSignal } from "solid-js";
import { Text, UIProvider } from "@/ui";
import {
  IntradayPatternsView,
  capIntradayPatternRows,
  countIntradayPatternRows,
  filterIntradayPatternRows,
  flattenIntradayHits,
  type IntradayPatternFilter,
} from "@/components/window/panels/intradayPatterns";
import type { IntradayMatrixData, IntradayTf } from "@/components/window/panels/intradayMatrix";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";
import { STORY_EMPTY_MATRIX_DATA, STORY_MATRIX_DATA } from "./intradayFixtures";

const meta: Meta = {
  title: "App/Window/IntradayPatterns",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The presentational core the intraday patterns window mounts: IntradayPatternsView from " +
          "src/components/window/panels/intradayPatterns.tsx, fed by flattenIntradayHits over the " +
          "frozen merged 5m+15m matrix pool. The wrapper owns the snapshot hub, the matrix hook and " +
          "the symbol dock and is not mounted here; row clicks land on a story readout instead of " +
          "the dock.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

interface PatternsStoryState {
  loading?: boolean;
  pendingTfs?: readonly IntradayTf[];
  error?: string | null;
  sectionErrors?: Record<IntradayTf, string | null>;
  unavailable?: boolean;
}

function patternsStory(data: IntradayMatrixData, state: PatternsStoryState = {}) {
  return solidStory(() => {
    const [filter, setFilter] = createSignal<IntradayPatternFilter>("all");
    const [last, setLast] = createSignal("—");
    const allRows = createMemo(() => flattenIntradayHits(data, "all"));
    const counts = createMemo(() => countIntradayPatternRows(allRows()));
    const visible = createMemo(() =>
      capIntradayPatternRows(filterIntradayPatternRows(allRows(), filter())),
    );
    return (
      <UIProvider forceColorScheme="dark">
        <DemoStack width={880}>
          <DemoPanel title="Intraday patterns" testId="story-intraday-patterns-frame">
            <div style={{ height: "420px" }}>
              <IntradayPatternsView
                rows={visible()}
                totalHits={allRows().length}
                counts={counts()}
                filter={filter()}
                onFilterChange={setFilter}
                universeLabel="NIFTY 500"
                loading={state.loading ?? false}
                pendingTfs={state.pendingTfs ?? []}
                error={state.error ?? null}
                sectionErrors={state.sectionErrors ?? { "5m": null, "15m": null }}
                truncated={data.truncated}
                dataThrough={data.dataThrough}
                unavailable={state.unavailable ?? false}
                onRefresh={() => setLast("refresh requested (no fetch in a story)")}
                onOpen={(row) => setLast(`opened chart: ${row.symbol} ${row.tf}`)}
              />
            </div>
            <Text size="xs" c="dimmed" data-testid="story-intraday-patterns-last">
              Last action: {last()}
            </Text>
          </DemoPanel>
        </DemoStack>
      </UIProvider>
    );
  });
}

export const Loaded: Story = {
  name: "IntradayPatternsView (patterns.intraday core) · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "Latest hit per symbol per TF from the frozen pool (5 hits: LEAD on both TFs, PULL5 5m, " +
          "MID15 + WEAK 15m), ranked by score desc with direction glyphs, Score and IST time labels. " +
          "All/5m/15m chips (with counts) re-slice without refetching; LEAD's consolidation row also " +
          "exercises the base-hit path in the board story.",
      },
    },
  },
  render: () => patternsStory(STORY_MATRIX_DATA),
};

export const Loading: Story = {
  name: "IntradayPatternsView (patterns.intraday core) · loading",
  parameters: {
    docs: {
      description: {
        story:
          "Both TF fetches pending with no hits landed: the panel loader renders and the toolbar " +
          "names the pending TFs.",
      },
    },
  },
  render: () =>
    patternsStory(STORY_EMPTY_MATRIX_DATA, { loading: true, pendingTfs: ["5m", "15m"] }),
};

export const Empty: Story = {
  name: "IntradayPatternsView (patterns.intraday core) · empty",
  parameters: {
    docs: {
      description: {
        story:
          "Both matrix responses settled with no stored hits: the shared scan-needed copy plus " +
          "Refresh matrix — daily hits are never substituted for intraday ones.",
      },
    },
  },
  render: () => patternsStory(STORY_EMPTY_MATRIX_DATA),
};

export const Error: Story = {
  name: "IntradayPatternsView (patterns.intraday core) · error",
  parameters: {
    docs: {
      description: {
        story: "Both TF fetches failed: full-panel role=alert error with Retry.",
      },
    },
  },
  render: () =>
    patternsStory(STORY_EMPTY_MATRIX_DATA, {
      error: "5m matrix request failed · 15m matrix request failed",
      sectionErrors: { "5m": "5m matrix request failed", "15m": "15m matrix request failed" },
    }),
};

export const Unavailable: Story = {
  name: "IntradayPatternsView (patterns.intraday core) · USA unavailable",
  parameters: {
    docs: {
      description: {
        story:
          "USA desk: no `us` pattern universe exists yet, so the honest India-only unavailable " +
          "state renders instead of an empty list.",
      },
    },
  },
  render: () => patternsStory(STORY_EMPTY_MATRIX_DATA, { unavailable: true }),
};
