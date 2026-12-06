import type { Meta, StoryObj } from "@storybook/html-vite";
import { TanStackTable } from "@/components/common/TanStackTable";
import { buildRadarColumns } from "@/components/catalyst/CatalystRadarPanel.columns";
import type { CatalystRowLike } from "@/components/catalyst/catalystRows";
import { solidStory } from "@/stories/solidStory";
import { Frame, STORY_ROWS, STORY_SECTOR } from "./fixtures";

const meta: Meta = {
  title: "App/Catalyst/Radar Columns",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Separable surface of CatalystRadarPanel: its radar columns (buildRadarColumns) rendered through the real TanStackTable over fixture rows — wide (all seven columns) and narrow (first-seen/state dropped, confirmation+score kept). " +
          "CatalystRadarPanel itself is excluded as a direct story: it has no data prop (only an injectable now clock) and reads the singleton useCatalystToday store, which fetches /api/catalysts/today on first consumer, polls every 30s, and owns sector/refresh state — its unit test mocks that hook, which Storybook cannot do without a network stub. The panel's toolbar/empty/detail-expansion composition is therefore not storied; the column cells shown here are the panel's actual column definitions.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

function radarTable(narrow: boolean) {
  const toggles = new WeakMap<CatalystRowLike, () => void>();
  const columns = buildRadarColumns({ narrow, sector: STORY_SECTOR, rowToggles: toggles });
  return (
    <TanStackTable<CatalystRowLike>
      data={STORY_ROWS}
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
  name: "Radar columns · wide",
  render: () =>
    solidStory(() => (
      <Frame>
        {radarTable(false)}
      </Frame>
    )),
};

export const RadarColumnsNarrow: Story = {
  name: "Radar columns · narrow (354px)",
  render: () =>
    solidStory(() => (
      <Frame width={390}>
        {radarTable(true)}
      </Frame>
    )),
};
