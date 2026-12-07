import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { AgriGroupOverview } from "@/pages/agri/AgriGroupOverview";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";
import { AGRI_AS_OF, GROUP_SUMMARIES } from "./fixtures";

const meta: Meta = {
  title: "App/Agri/Group Overview",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Pure-props category cards from src/pages/agri/AgriGroupOverview.tsx: the five registry groups " +
          "always render (cereals, pulses, vegetables, oilseeds, spices); a supplied summary fills index, " +
          "breadth, movers and coverage, and a missing one dashes every field. Tier is derived from mandis/" +
          "coverage when not supplied — B/C badges show, Tier A stays implicit. Fixtures mirror " +
          "AgriGroupOverview.test.tsx. AgriPage, which aggregates these from the snapshot, is excluded — see " +
          "Agri Coverage Notes.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const Loaded: Story = {
  name: "Loaded · Tier A, gaps and thin Tier C",
  parameters: {
    docs: {
      description: {
        story:
          "Cereals is Tier A (no badge, breadth 67%, Wheat/Rice movers); pulses dashes every metric; " +
          "spices derives Tier C with the thin-sample badge from 8 mandis.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1024}>
        <DemoPanel title="Group overview · loaded" testId="story-agri-overview-frame">
          <AgriGroupOverview groups={GROUP_SUMMARIES} asOf={AGRI_AS_OF} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const SelectedInteractive: Story = {
  name: "Selected · click a card",
  parameters: {
    docs: {
      description: {
        story:
          "Cards are real buttons when onSelect is supplied; clicking drives a signal so aria-pressed " +
          "and the primary border move to the chosen group.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [selected, setSelected] = createSignal<string | null>("cereals");
      return (
        <DemoStack width={1024}>
          <DemoPanel title="Group overview · selected" testId="story-agri-overview-selected-frame">
            <AgriGroupOverview
              groups={GROUP_SUMMARIES}
              asOf={AGRI_AS_OF}
              selected={selected()}
              onSelect={(group) => setSelected(group)}
            />
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const Loading: Story = {
  name: "Loading · no data yet",
  render: () =>
    solidStory(() => (
      <DemoStack width={1024}>
        <DemoPanel title="Group overview · loading" testId="story-agri-overview-loading-frame">
          <AgriGroupOverview groups={[]} loading asOf={AGRI_AS_OF} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const Empty: Story = {
  name: "Empty · five dashed cards",
  parameters: {
    docs: {
      description: {
        story:
          "With no summaries the five registry cards still render dashed, plus the no-data empty state " +
          "below the grid — never a blank panel.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1024}>
        <DemoPanel title="Group overview · empty" testId="story-agri-overview-empty-frame">
          <AgriGroupOverview groups={[]} asOf={AGRI_AS_OF} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const ErrorWithData: Story = {
  name: "Error · cards kept, retryable",
  parameters: {
    docs: {
      description: {
        story:
          "A refresh error sits above the grid without discarding the loaded cards; retry is a no-op " +
          "specimen because AgriPage owns the refetch.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1024}>
        <DemoPanel title="Group overview · error" testId="story-agri-overview-error-frame">
          <AgriGroupOverview
            groups={GROUP_SUMMARIES}
            asOf={AGRI_AS_OF}
            error="group aggregates failed"
            onRetry={() => undefined}
          />
        </DemoPanel>
      </DemoStack>
    )),
};
