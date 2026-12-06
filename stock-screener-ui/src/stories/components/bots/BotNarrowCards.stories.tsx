import type { Meta, StoryObj } from "@storybook/html-vite";
import { BotNarrowCards } from "@/components/bots/BotNarrowCards";
import { solidStory } from "@/stories/solidStory";
import { Frame, STORY_BOTS } from "./fixtures";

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
  name: "Bot narrow cards · 390",
  render: () =>
    solidStory(() => (
      <Frame width={390}>
        <BotNarrowCards bots={STORY_BOTS} {...handlers} />
      </Frame>
    )),
};

export const NarrowCardsEmpty: Story = {
  name: "Bot narrow cards · empty",
  render: () =>
    solidStory(() => (
      <Frame width={390}>
        <BotNarrowCards bots={[]} {...handlers} />
      </Frame>
    )),
};
