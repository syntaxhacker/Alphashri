import type { Meta, StoryObj } from "@storybook/html-vite";
import { Stack } from "@/ui";
import { ValueScoreCell } from "@/components/value/ValueScoreCell";
import { ValueTable } from "@/components/value/ValueTable";
import { solidStory } from "@/stories/solidStory";
import { Frame, STORY_VALUE_ROWS, makeValueRow } from "./fixtures";

const meta: Meta = {
  title: "App/Value/Table & Score",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "ValueTable and ValueScoreCell over fixture rows: signed change, null fundamentals rendered as dashes, flags capped at three, and score chips (success ≥70 / warning ≥50 / error below, n/a for non-finite) with the four subscore bars and peer bucket. " +
          "valueColumns.tsx is classified indirect, not direct: buildValueColumns/CSV helpers are column definitions exercised here through ValueTable (CSV export itself is ValuePanel-owned), so there is no standalone column story. ValuePanel is excluded — useValueScanSolid fetches the scan and it reads the router via useNavigate.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const ValueTableRows: Story = {
  name: "Value table · rows incl. null fundamentals",
  render: () =>
    solidStory(() => (
      <Frame>
        <ValueTable rows={STORY_VALUE_ROWS} />
      </Frame>
    )),
};

export const ValueTableEmptyAndLoading: Story = {
  name: "Value table · empty / loading",
  render: () =>
    solidStory(() => (
      <Frame>
        <Stack gap="md">
          <ValueTable rows={[]} />
          <ValueTable rows={[]} loading />
        </Stack>
      </Frame>
    )),
};

export const ValueScoreCellBands: Story = {
  name: "Score cell · high / mid / low / n-a",
  render: () =>
    solidStory(() => (
      <Frame>
        <Stack gap="xs">
          <ValueScoreCell score={82} subscores={{ value: 22, quality: 21, growth: 19, health: 20 }} peer={STORY_VALUE_ROWS[0].peer} symbol="RELIANCE" />
          <ValueScoreCell score={57} subscores={{ value: 12, quality: 18, growth: 14, health: 13 }} peer={STORY_VALUE_ROWS[1].peer} symbol="TCS" />
          <ValueScoreCell score={33} subscores={{ value: 6, quality: 9, growth: 8, health: 10 }} peer={STORY_VALUE_ROWS[2].peer} symbol="PARTIAL" />
          <ValueScoreCell score={Number.NaN} subscores={{ value: 0, quality: 0, growth: 0, health: 0 }} peer={makeValueRow().peer} symbol="NOSCORE" />
        </Stack>
      </Frame>
    )),
};
