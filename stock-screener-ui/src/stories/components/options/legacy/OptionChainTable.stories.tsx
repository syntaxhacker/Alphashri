import type { Meta, StoryObj } from "@storybook/html-vite";
import { Box } from "@/ui";
import { OptionChainTable } from "@/components/options/OptionChain/OptionChainTable";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "@/stories/components/app/StoryFrame";
import { CHAIN_ROWS, CHAIN_SUMMARY, EXPIRY_LABEL, SPOT } from "../shared/fixtures";

const FIXTURE = `NIFTY · ${EXPIRY_LABEL} · spot ${SPOT} · 15 strikes · 50-point step`;

const meta: Meta = {
  title: "App/Options/Legacy/Option Chain Table",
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
  name: "OptionChainTable · ATM window (full width)",
  parameters: {
    docs: {
      description: {
        story: "Frozen 11-column grid at full table width (1280px): CE/PE ramps, ATM ±10 window around 24,350, OI/volume bars.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1280}>
        <DemoPanel title="Chain table · ATM ±10" detail={FIXTURE} meta="Default window · 21 rows max">
          <BoundTable rows={CHAIN_ROWS} spot={SPOT} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const WindowControl: Story = {
  name: "OptionChainTable · window control",
  parameters: {
    docs: {
      description: {
        story: "Same grid with the All / ±5 / ±10 window switch live in the canvas.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1280}>
        <DemoPanel title="Chain table · window control" detail={FIXTURE} meta="Switch All / ±5 / ±10 in the canvas">
          <BoundTable rows={CHAIN_ROWS} spot={SPOT} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const MissingQuotes: Story = {
  name: "OptionChainTable · missing side quotes",
  parameters: {
    docs: {
      description: {
        story: "24,050 CE and 24,650 PE are absent in the fixture: empty side cells use the dash fallback, strikes stay aligned.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1280}>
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
  name: "OptionChainTable · no spot",
  parameters: {
    docs: {
      description: {
        story: "spotPrice null: ATM detection disabled and no ITM wash, all 15 strikes listed.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1280}>
        <DemoPanel title="Chain table · no spot" detail={FIXTURE} meta="ATM detection disabled; no ITM wash">
          <BoundTable rows={CHAIN_ROWS} spot={null} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const EmptyChain: Story = {
  name: "OptionChainTable · empty chain",
  parameters: {
    docs: {
      description: {
        story: "Zero strikes: the grid's empty state at full width (summary PCR still comes from the fixture payload).",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1280}>
        <DemoPanel title="Chain table · empty" detail="No strikes" meta={`Summary PCR ${CHAIN_SUMMARY.pcr}`}>
          <BoundTable rows={[]} spot={SPOT} />
        </DemoPanel>
      </DemoStack>
    )),
};
