import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Button, useTheme } from "@/ui";
import { ChainFooter } from "@/components/options/OptionChain/ChainFooter";
import { ChainScrollActions } from "@/components/options/OptionChain/ChainScrollActions";
import { OptionChainFilters } from "@/components/options/OptionChain/OptionChainFilters";
import { OptionChainGuide } from "@/components/options/OptionChain/OptionChainGuide";
import { OptionChainHeader } from "@/components/options/OptionChain/OptionChainHeader";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "@/stories/components/app/StoryFrame";
import { EXPIRY_LABEL, SPOT } from "../shared/fixtures";

const meta: Meta = {
  title: "App/Options/Legacy/Chain Controls",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Page-band controls around the chain grid: underlying/expiry selectors, option-type and " +
          "moneyness filters, the guide modal and the table legend. Selections stay story-local.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const SelectorsAndFilters: Story = {
  name: "ChainControls · selectors and filters (page width)",
  parameters: {
    docs: {
      description: {
        story:
          "Underlying/expiry selectors plus option-type/moneyness filters at page-band width; every selection is a story-local signal.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [underlying, setUnderlying] = createSignal("NIFTY");
      const [expiry, setExpiry] = createSignal(EXPIRY_LABEL);
      const [filters, setFilters] = createSignal({ optionType: "BOTH", moneyness: "ALL", strikeRange: [24000, 24700] });
      return (
        <DemoStack width={1180}>
          <DemoPanel title="Chain controls · selectors and filters" detail={`NIFTY · ${EXPIRY_LABEL}`}>
            <OptionChainHeader
              selectedUnderlying={underlying()}
              selectedExpiry={expiry()}
              setUnderlying={setUnderlying}
              setExpiry={setExpiry}
              availableUnderlyings={["NIFTY", "BANKNIFTY", "FINNIFTY"]}
              availableExpiries={[EXPIRY_LABEL, "31DEC"]}
            />
            <OptionChainFilters filters={filters()} setFilters={setFilters} />
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const GuideModal: Story = {
  name: "ChainControls · guide modal open",
  parameters: {
    docs: {
      description: {
        story: "The sentiment/indicator guide modal opened over the band; closing returns to the Open guide button.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [opened, setOpened] = createSignal(true);
      return (
        <DemoStack width={880}>
          <DemoPanel title="Chain controls · guide" detail="Sentiment and indicator key">
            <Button size="sm" onClick={() => setOpened(true)}>Open guide</Button>
            <OptionChainGuide opened={opened()} onClose={() => setOpened(false)} />
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const LegendAndScrollActions: Story = {
  name: "ChainControls · legend and scroll actions",
  parameters: {
    docs: {
      description: {
        story: "Table legend footer with scroll-to-ATM/edge actions; the buttons are inert no-ops in the story.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const theme = useTheme();
      return (
        <DemoStack width={880}>
          <DemoPanel title="Chain controls · legend and scroll actions" detail="Buttons are inert in the story">
            <div style={{ position: "relative", border: "1px solid var(--color-fin-border)", "min-height": "180px" }}>
              <ChainScrollActions scrollToATM={() => undefined} scrollToEdge={() => undefined} />
              <ChainFooter theme={theme} colorScheme="dark" spotPrice={SPOT} />
            </div>
          </DemoPanel>
        </DemoStack>
      );
    }),
};
