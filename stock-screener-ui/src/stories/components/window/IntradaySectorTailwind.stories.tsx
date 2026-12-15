import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Text, UIProvider } from "@/ui";
import {
  IntradaySectorTailwindView,
  intradaySectorRows,
  type IntradaySectorTailwindViewProps,
} from "@/components/window/panels/intradaySectorTailwind";
import type { IntradayTf } from "@/components/window/panels/intradayMatrix";
import type { SectorPeriodRow } from "@/components/market/SectorPeriodMatrix";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";
import { STORY_MATRIX_DATA } from "./intradayFixtures";

const meta: Meta = {
  title: "App/Window/IntradaySectorTailwind",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The presentational core the intraday sector tailwind window mounts: " +
          "IntradaySectorTailwindView from src/components/window/panels/intradaySectorTailwind.tsx " +
          "(exported for stories), fed by intradaySectorRows over the frozen merged matrix pool. " +
          "The wrapper owns the snapshot hub, the matrix hook and refresh wiring and is not mounted " +
          "here; Refresh lands on a story readout. Rows are non-clickable by contract (no onSelect).",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

interface TailwindStoryState {
  rows?: SectorPeriodRow[];
  loading?: boolean;
  error?: string | null;
  sectionErrors?: Record<IntradayTf, string | null>;
  snapshotRequired?: boolean;
  snapshotError?: string | null;
  unavailable?: boolean;
}

function tailwindStory(state: TailwindStoryState = {}) {
  return solidStory(() => {
    const [last, setLast] = createSignal("—");
    const props: IntradaySectorTailwindViewProps = {
      rows: state.rows ?? intradaySectorRows(STORY_MATRIX_DATA),
      description: "NIFTY 500 · India",
      loading: state.loading ?? false,
      error: state.error ?? null,
      sectionErrors: state.sectionErrors ?? { "5m": null, "15m": null },
      snapshotRequired: state.snapshotRequired ?? false,
      snapshotError: state.snapshotError ?? null,
      unavailable: state.unavailable ?? false,
      onRefresh: () => setLast("refresh requested (no fetch in a story)"),
    };
    return (
      <UIProvider forceColorScheme="dark">
        <DemoStack width={880}>
          <DemoPanel title="Intraday sector tailwind" testId="story-intraday-tailwind-frame">
            <div style={{ height: "420px" }}>
              <IntradaySectorTailwindView {...props} />
            </div>
            <Text size="xs" c="dimmed" data-testid="story-intraday-tailwind-last">
              Last action: {last()}
            </Text>
          </DemoPanel>
        </DemoStack>
      </UIProvider>
    );
  });
}

export const Loaded: Story = {
  name: "IntradaySectorTailwindView (sector.intradaytailwind core) · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "Hit-based sector medians from the frozen pool: Energy median +2.3% over its 3 hit names " +
          "(LEAD/MID15/WEAK), Banking +1.1% over 1 (cell faded, n<3), sorted 1D desc in the shared " +
          "SectorPeriodMatrix with the “n = hit names” footer note. Sector comes only from the " +
          "snapshot join — the matrix payload carries none.",
      },
    },
  },
  render: () => tailwindStory(),
};

export const Loading: Story = {
  name: "IntradaySectorTailwindView (sector.intradaytailwind core) · loading",
  parameters: {
    docs: {
      description: {
        story: "No sector rows yet while the matrix/snapshot load: the panel loader renders.",
      },
    },
  },
  render: () => tailwindStory({ rows: [], loading: true }),
};

export const Empty: Story = {
  name: "IntradaySectorTailwindView (sector.intradaytailwind core) · empty",
  parameters: {
    docs: {
      description: {
        story:
          "Matrix settled with no stored hits: the shared scan-needed copy plus Refresh matrix " +
          "(the snapshot-required state is distinct — see its own story).",
      },
    },
  },
  render: () => tailwindStory({ rows: [] }),
};

export const Error: Story = {
  name: "IntradaySectorTailwindView (sector.intradaytailwind core) · error",
  parameters: {
    docs: {
      description: {
        story: "Both TF fetches failed with no rows to show: full-panel error with Retry.",
      },
    },
  },
  render: () =>
    tailwindStory({
      rows: [],
      error: "5m matrix request failed · 15m matrix request failed",
      sectionErrors: { "5m": "5m matrix request failed", "15m": "15m matrix request failed" },
    }),
};

export const SnapshotRequired: Story = {
  name: "IntradaySectorTailwindView (sector.intradaytailwind core) · snapshot required",
  parameters: {
    docs: {
      description: {
        story:
          "Pool has hits but the snapshot join supplied no sector for any of them (snapshot failed “" +
          "Market snapshot failed to load”): the honest “Sector tailwind unavailable — market " +
          "snapshot required” state, while Board/Patterns/Alerts would keep rendering.",
      },
    },
  },
  render: () =>
    tailwindStory({
      rows: [],
      snapshotRequired: true,
      snapshotError: "Market snapshot failed to load",
    }),
};

export const Unavailable: Story = {
  name: "IntradaySectorTailwindView (sector.intradaytailwind core) · USA unavailable",
  parameters: {
    docs: {
      description: {
        story:
          "USA desk: intraday hits are India (NIFTY 500) only, so the unavailable copy renders " +
          "instead of an empty matrix.",
      },
    },
  },
  render: () => tailwindStory({ rows: [], unavailable: true }),
};
