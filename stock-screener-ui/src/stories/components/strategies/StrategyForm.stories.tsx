import type { Meta, StoryObj } from "@storybook/html-vite";
import { StrategyForm } from "@/components/strategies/StrategyForm";
import { solidStory } from "@/stories/solidStory";
import { STORY_STRATEGIES, STORY_TEMPLATES } from "./fixtures";

const meta: Meta = {
  title: "App/Strategies/Form",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "StrategyForm modal specimens: create (ORB defaults), edit a variation with the bot-restart warning, and create-from-template with the template info alert. Props-driven (mode/strategy/template/opened/onSubmit); onSubmit is a no-op in the story. " +
          "No network on render: the custom-watchlist symbol search (searchSymbols) fires only after typing a query with a 300ms debounce, and that interaction is not exercised here. The EMA fast<slow guard fires only on submit.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const FormCreateOrb: Story = {
  name: "Form · create ORB",
  render: () =>
    solidStory(() => (
      <StrategyForm mode="create" opened onClose={() => undefined} onSubmit={() => undefined} />
    )),
};

export const FormEditWithRestartWarning: Story = {
  name: "Form · edit variation, bot running",
  render: () =>
    solidStory(() => (
      <StrategyForm
        mode="edit"
        strategy={STORY_STRATEGIES[0]}
        opened
        onClose={() => undefined}
        onSubmit={() => undefined}
        isBotRunning
      />
    )),
};

export const FormCreateFromTemplate: Story = {
  name: "Form · create from template",
  render: () =>
    solidStory(() => (
      <StrategyForm
        mode="create"
        template={STORY_TEMPLATES[1]}
        opened
        onClose={() => undefined}
        onSubmit={() => undefined}
      />
    )),
};
