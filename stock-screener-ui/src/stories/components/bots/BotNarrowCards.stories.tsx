import type { Meta, StoryObj } from "@storybook/html-vite";
import { BotNarrowCards } from "@/components/bots/BotNarrowCards";
import { solidStory } from "@/stories/solidStory";
import { Frame, Section, STORY_BOTS } from "./fixtures";

const meta: Meta = {
  title: "App/Bots/Narrow Cards",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "BotNarrowCards (BotNarrowCards.tsx) at 390px: running/LIVE, paper stopped, and inactive bots, each carrying strategies, max positions, max capital and BotActionButtons. " +
          "Callbacks are no-ops in the story. BotActionButtons' Start button reads the live IST market clock, so whether it is disabled depends on when the story is viewed — the running bot's Stop affordance is clock-free.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const noop = () => undefined;
const handlers = {
  onViewStatus: noop,
  onStart: async () => undefined,
  onStop: async () => undefined,
  onEdit: noop,
  onDelete: async () => undefined,
};

export const NarrowCards390: Story = {
  name: "Bot narrow cards · 390 · populated",
  parameters: {
    docs: {
      description: {
        story:
          "Three bots at the real 390px narrow-rail width in a labelled section: SR Intraday running/LIVE (Stop), paper ORB Morning stopped (Start), inactive 52W Chaser (disabled). Frame is exactly 390px so wrapping/single-column behaviour matches the app rail.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={390}>
        <Section label="Bots · narrow rail (390px)">
          <BotNarrowCards bots={STORY_BOTS} {...handlers} />
        </Section>
      </Frame>
    )),
};

export const NarrowCardsEmpty: Story = {
  name: "Bot narrow cards · 390 · empty",
  parameters: {
    docs: {
      description: {
        story:
          "No bots: the component's empty rail state at the same deliberate 390px width — the section heading stays so the empty frame still reads as a specimen, and the card area shows the component's own empty copy.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={390}>
        <Section label="Bots · narrow rail (390px) · empty">
          <BotNarrowCards bots={[]} {...handlers} />
        </Section>
      </Frame>
    )),
};
