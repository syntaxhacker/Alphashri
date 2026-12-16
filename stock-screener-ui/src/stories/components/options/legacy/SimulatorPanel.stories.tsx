import type { Meta, StoryObj } from "@storybook/html-vite";
import { Box } from "@/ui";
import { SimulatorPanel } from "@/components/options/Simulator/SimulatorPanel";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "@/stories/components/app/StoryFrame";
import { CHAIN_ROWS, EXPIRY_LABEL, SPOT } from "../shared/fixtures";

const meta: Meta = {
  title: "App/Options/Legacy/Simulator",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Multi-leg strategy builder with templates, leg editor and expiry payoff table. " +
          "The header stays in read-only mode here (no underlying-change callback), so the " +
          "symbol autocomplete and its search API are not mounted. Pick a template in the canvas.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const TemplatePicker: Story = {
  name: "SimulatorPanel · template picker (page width)",
  parameters: {
    docs: {
      description: {
        story:
          "Multi-leg builder at page width over the frozen 15-strike chain; picking a template fills legs from fixture premiums, no search API is mounted.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1180}>
        <DemoPanel title="Simulator · template picker" detail="NIFTY 24DEC · spot 24,350 · 15 strikes" meta="Select a template to fill legs from the frozen chain">
          <Box style={{ display: "flex", height: "620px" }}>
            <SimulatorPanel
              selectedUnderlying="NIFTY"
              selectedExpiry={EXPIRY_LABEL}
              spotPrice={SPOT}
              strikeMatrix={CHAIN_ROWS}
              availableExpiries={[EXPIRY_LABEL]}
            />
          </Box>
        </DemoPanel>
      </DemoStack>
    )),
};

export const NoChain: Story = {
  name: "SimulatorPanel · chain pending (loading/empty)",
  parameters: {
    docs: {
      description: {
        story: "loading with no strikes: templates report a pending chain instead of filling zero-premium legs.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1180}>
        <DemoPanel title="Simulator · chain pending" detail="No spot and no strikes" meta="Templates report a pending chain instead of filling zero premium">
          <Box style={{ display: "flex", height: "460px" }}>
            <SimulatorPanel
              selectedUnderlying="NIFTY"
              selectedExpiry={EXPIRY_LABEL}
              spotPrice={null}
              strikeMatrix={[]}
              loading
            />
          </Box>
        </DemoPanel>
      </DemoStack>
    )),
};
