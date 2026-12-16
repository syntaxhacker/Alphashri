import type { Meta, StoryObj } from "@storybook/html-vite";
import { TanStackTable } from "@/components/common/TanStackTable";
import { buildRadarColumns } from "@/components/catalyst/CatalystRadarPanel.columns";
import type { CatalystRowLike } from "@/components/catalyst/catalystRows";
import { solidStory } from "@/stories/solidStory";
import { Frame, Section, STORY_ROWS, STORY_SECTOR } from "./fixtures";

const meta: Meta = {
  title: "App/Catalyst/Radar Columns",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Separable surface of CatalystRadarPanel: its radar columns (buildRadarColumns) rendered through the real TanStackTable over fixture rows — wide (all seven columns) and narrow (first-seen/state dropped, confirmation+score kept) — plus the empty-table state. " +
          "CatalystRadarPanel itself is excluded as a direct story: it has no data prop (only an injectable now clock) and reads the singleton useCatalystToday store, which fetches /api/catalysts/today on first consumer, polls every 30s, and owns sector/refresh state — its unit test mocks that hook, which Storybook cannot do without a network stub. The panel's toolbar/empty/detail-expansion composition is therefore not storied; the column cells shown here are the panel's actual column definitions.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

function radarTable(rows: CatalystRowLike[], narrow: boolean) {
  const toggles = new WeakMap<CatalystRowLike, () => void>();
  const columns = buildRadarColumns({ narrow, sector: STORY_SECTOR, rowToggles: toggles });
  return (
    <TanStackTable<CatalystRowLike>
      data={rows}
      columns={columns}
      dataTestId="catalyst-radar-table"
      ariaLabel="Catalyst radar"
      bare
      dense
      stickyHeader
      fillContainer
      getRowTestId={(row) => `catalyst-row-${row.symbol}`}
    />
  );
}

export const RadarColumnsWide: Story = {
  name: "Radar columns · wide (1180px)",
  parameters: {
    docs: {
      description: {
        story:
          "All seven radar columns at a deliberate 1180px pane width (the panel's desktop width) over the three frozen rows: MARUTI confirmed/high (+6.5%), TCS scheduled/medium, M&M fading/low (−1.2%). Row expansion toggles are the real column wiring (local WeakMap, no panel state).",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={1180}>
        <Section
          label="Catalyst radar · NIFTY AUTO (+3.75% · 12/15 advancing)"
          note="Wide layout: symbol, headline, confirmation, score, move, rel. volume, first seen/state"
        >
          {radarTable(STORY_ROWS, false)}
        </Section>
      </Frame>
    )),
};

export const RadarColumnsNarrow: Story = {
  name: "Radar columns · narrow (390px)",
  parameters: {
    docs: {
      description: {
        story:
          "The narrow column set (first-seen/state dropped, confirmation + score kept) inside an exact 390px frame — the drawer/rail width the panel collapses to.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={390}>
        <Section label="Catalyst radar · narrow (390px)" note="Confirmation + score kept; first-seen/state dropped">
          {radarTable(STORY_ROWS, true)}
        </Section>
      </Frame>
    )),
};

export const RadarColumnsEmpty: Story = {
  name: "Radar columns · empty",
  parameters: {
    docs: {
      description: {
        story:
          "Zero rows through the real TanStackTable at the wide 1180px width: headers keep the radar's column contract visible while the body shows the table's empty state — proving the empty frame does not collapse the column layout.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={1180}>
        <Section label="Catalyst radar · empty" note="No catalyst rows for the selected sector">
          {radarTable([], false)}
        </Section>
      </Frame>
    )),
};
