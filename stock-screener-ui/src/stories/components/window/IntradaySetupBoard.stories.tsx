import type { Meta, StoryObj } from "@storybook/html-vite";
import { createMemo, createSignal } from "solid-js";
import { Text, UIProvider } from "@/ui";
import {
  IntradaySetupBoardView,
  buildIntradayBoard,
  capIntradayBoard,
  countIntradayBoard,
  filterIntradayBoard,
  type IntradayBoardFilter,
} from "@/components/window/panels/intradaySetupBoard";
import type { IntradayMatrixData, IntradayTf } from "@/components/window/panels/intradayMatrix";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";
import {
  STORY_EMPTY_MATRIX_DATA,
  STORY_MATRIX_DATA,
  STORY_PARTIAL_MATRIX_DATA,
} from "./intradayFixtures";

const meta: Meta = {
  title: "App/Window/IntradaySetupBoard",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The presentational core the intraday setup window mounts: IntradaySetupBoardView from " +
          "src/components/window/panels/intradaySetupBoard.tsx, fed by buildIntradayBoard over a frozen " +
          "merged 5m+15m matrix pool (see intradayFixtures). The wrapper owns the shared market-snapshot " +
          "hub, the matrix hook and the symbol dock and is not mounted here; row clicks land on a story " +
          "readout instead of the dock.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

interface BoardStoryState {
  loading?: boolean;
  error?: string | null;
  sectionErrors?: Record<IntradayTf, string | null>;
  unavailable?: boolean;
}

function boardStory(data: IntradayMatrixData, state: BoardStoryState = {}) {
  return solidStory(() => {
    const [filter, setFilter] = createSignal<IntradayBoardFilter>("all");
    const [last, setLast] = createSignal("—");
    const board = createMemo(() => buildIntradayBoard(data));
    const counts = createMemo(() => countIntradayBoard(board()));
    const visible = createMemo(() => capIntradayBoard(filterIntradayBoard(board(), filter())));
    return (
      <UIProvider forceColorScheme="dark">
        <DemoStack width={880}>
          <DemoPanel title="Intraday setup board" testId="story-intraday-setupboard-frame">
            <div style={{ height: "420px" }}>
              <IntradaySetupBoardView
                candidates={visible()}
                boardCount={board().length}
                counts={counts()}
                filter={filter()}
                onFilterChange={setFilter}
                poolSize={data.poolSize}
                universeLabel="NIFTY 500"
                loading={state.loading ?? false}
                error={state.error ?? null}
                sectionErrors={state.sectionErrors ?? { "5m": null, "15m": null }}
                truncated={data.truncated}
                dataThrough={data.dataThrough}
                unavailable={state.unavailable ?? false}
                onRefresh={() => setLast("refresh requested (no fetch in a story)")}
                onOpen={(candidate) => setLast(`opened chart: ${candidate.symbol}`)}
              />
            </div>
            <Text size="xs" c="dimmed" data-testid="story-intraday-setupboard-last">
              Last action: {last()}
            </Text>
          </DemoPanel>
        </DemoStack>
      </UIProvider>
    );
  });
}

export const Loaded: Story = {
  name: "IntradaySetupBoardView (screener.intradayboard core) · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "Two setups pass ≥4 of 6 criteria — LEAD 6/6 on both TFs (consolidation base, Pos from " +
          "range_pos) and PULL5 5/6 on 5m only — with TF filter counts (All/5m/15m/Both), passing-" +
          "criterion chips, footers (Pos/LTP/Day) and the matrix-first day change (+2.3% over the " +
          "snapshot's +9%). MID15 (3/6) and WEAK (0/6) are pooled but gated out.",
      },
    },
  },
  render: () => boardStory(STORY_MATRIX_DATA),
};

export const Loading: Story = {
  name: "IntradaySetupBoardView (screener.intradayboard core) · loading",
  parameters: {
    docs: {
      description: {
        story: "Both TF fetches pending with an empty pool: the panel loader renders, toolbar intact.",
      },
    },
  },
  render: () => boardStory(STORY_EMPTY_MATRIX_DATA, { loading: true }),
};

export const Empty: Story = {
  name: "IntradaySetupBoardView (screener.intradayboard core) · empty",
  parameters: {
    docs: {
      description: {
        story:
          "Both matrix responses settled with no stored hits: the honest scan-needed copy (never a " +
          "blank panel, never an implicit auto-scan) plus a Refresh matrix button.",
      },
    },
  },
  render: () => boardStory(STORY_EMPTY_MATRIX_DATA),
};

export const Error: Story = {
  name: "IntradaySetupBoardView (screener.intradayboard core) · error",
  parameters: {
    docs: {
      description: {
        story: "Both TF fetches failed: full-panel role=alert error with Retry.",
      },
    },
  },
  render: () =>
    boardStory(STORY_EMPTY_MATRIX_DATA, {
      error: "5m matrix request failed · 15m matrix request failed",
      sectionErrors: { "5m": "5m matrix request failed", "15m": "15m matrix request failed" },
    }),
};

export const Partial: Story = {
  name: "IntradaySetupBoardView (screener.intradayboard core) · partial (15m unavailable)",
  parameters: {
    docs: {
      description: {
        story:
          "One TF failed: the board still renders from the surviving 5m section, the subtitle notes " +
          "“15m unavailable — showing 5m”, and a section-error line carries the failure copy.",
      },
    },
  },
  render: () =>
    boardStory(STORY_PARTIAL_MATRIX_DATA, {
      sectionErrors: { "5m": null, "15m": "15m matrix request failed" },
    }),
};

export const Unavailable: Story = {
  name: "IntradaySetupBoardView (screener.intradayboard core) · USA unavailable",
  parameters: {
    docs: {
      description: {
        story:
          "USA desk: no `us` pattern universe exists yet, so the honest India-only unavailable state " +
          "renders instead of an empty board.",
      },
    },
  },
  render: () => boardStory(STORY_EMPTY_MATRIX_DATA, { unavailable: true }),
};
