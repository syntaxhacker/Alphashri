import type { Meta, StoryObj } from "@storybook/html-vite";
import { Box } from "@/ui";
import { OptionChainTable } from "@/components/options/OptionChain/OptionChainTable";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "@/stories/components/app/StoryFrame";
import { CHAIN_ROWS, CHAIN_SUMMARY, EXPIRY_LABEL, SPOT } from "../shared/fixtures";

const FIXTURE = `NIFTY · ${EXPIRY_LABEL} · spot ${SPOT} · 15 strikes · 50-point step`;

const meta: Meta = {
  title: "Options/Legacy/Option Chain Table",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Frozen 11-column chain grid: CE/PE side ramps, ATM window, OI/volume bars and " +
          "keyboard row activation. All quotes are local fixtures. The composed OptionChainPanel " +
          "is staged separately with a scoped spot-history fetch stub; this story keeps the table " +
          "on its own so the grid states stay reviewable without the panel chrome.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const BoundTable = (props: { rows: typeof CHAIN_ROWS; spot: number | null }) => (
  <Box style={{ display: "flex", height: "620px", "min-height": 0, width: "100%" }}>
    <OptionChainTable
      strikeMatrix={props.rows}
      filters={{}}
      spotPrice={props.spot}
      selectedExpiry={EXPIRY_LABEL}
      onRowClick={() => undefined}
    />
  </Box>
);

export const AtmWindow: Story = {
  render: () =>
    solidStory(() => (
      <DemoStack width={1180}>
        <DemoPanel title="Chain table · ATM ±10" detail={FIXTURE} meta="Default window · 21 rows max">
          <BoundTable rows={CHAIN_ROWS} spot={SPOT} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const WindowControl: Story = {
  render: () =>
    solidStory(() => (
      <DemoStack width={1180}>
        <DemoPanel title="Chain table · window control" detail={FIXTURE} meta="Switch All / ±5 / ±10 in the canvas">
          <BoundTable rows={CHAIN_ROWS} spot={SPOT} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const MissingQuotes: Story = {
  render: () =>
    solidStory(() => (
      <DemoStack width={1180}>
        <DemoPanel
          title="Chain table · missing side quotes"
          detail={`${FIXTURE} · 24,050 CE and 24,650 PE absent`}
          meta="Empty side cells use the dash fallback"
        >
          <BoundTable rows={CHAIN_ROWS} spot={SPOT} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const NoSpot: Story = {
  render: () =>
    solidStory(() => (
      <DemoStack width={1180}>
        <DemoPanel title="Chain table · no spot" detail={FIXTURE} meta="ATM detection disabled; no ITM wash">
          <BoundTable rows={CHAIN_ROWS} spot={null} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const EmptyChain: Story = {
  render: () =>
    solidStory(() => (
      <DemoStack width={1180}>
        <DemoPanel title="Chain table · empty" detail="No strikes" meta={`Summary PCR ${CHAIN_SUMMARY.pcr}`}>
          <BoundTable rows={[]} spot={SPOT} />
        </DemoPanel>
      </DemoStack>
    )),
};
