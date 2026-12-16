import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Stack, Text } from "@/ui";
import { AgriGroupOverview } from "@/pages/agri/AgriGroupOverview";
import { solidStory } from "@/stories/solidStory";
import { AGRI_AS_OF, GROUP_SUMMARIES } from "./fixtures";
import { Frame, Section } from "./storyFrame";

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
          "AgriGroupOverview.test.tsx. AgriPage, which aggregates these from the snapshot, is storied in " +
          "AgriPage.stories.tsx — see Agri Coverage Notes.",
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
          "spices derives Tier C with the thin-sample badge from 8 mandis — at the 1180px width the overview gets in AgriPage.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={1180}>
        <Section label="Group overview · loaded" note={`As of ${AGRI_AS_OF} · five registry cards always render`}>
          <AgriGroupOverview groups={GROUP_SUMMARIES} asOf={AGRI_AS_OF} />
        </Section>
      </Frame>
    )),
};

export const SelectedInteractive: Story = {
  name: "Selected · click a card",
  parameters: {
    docs: {
      description: {
        story:
          "Cards are real buttons when onSelect is supplied; clicking drives a signal so aria-pressed " +
          "and the primary border move to the chosen group, proven by the readout line.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [selected, setSelected] = createSignal<string | null>("cereals");
      return (
        <Frame width={1180}>
          <Section label="Group overview · selected" note="Click a card — selection is a real signal">
            <Stack gap="sm">
              <AgriGroupOverview
                groups={GROUP_SUMMARIES}
                asOf={AGRI_AS_OF}
                selected={selected()}
                onSelect={(group) => setSelected(group)}
              />
              <Text size="xs" c="secondary" aria-live="polite">selected={selected() ?? "none"}</Text>
            </Stack>
          </Section>
        </Frame>
      );
    }),
};

export const LoadingAndEmpty: Story = {
  name: "Loading · empty (five dashed cards)",
  parameters: {
    docs: {
      description: {
        story:
          "Loading (no data yet) above the plain empty state: with no summaries the five registry cards " +
          "still render dashed, plus the no-data empty state below the grid — never a blank panel.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={1180}>
        <Stack gap="md">
          <Section label="Loading · no data yet" note="groups=[] + loading">
            <AgriGroupOverview groups={[]} loading asOf={AGRI_AS_OF} />
          </Section>
          <Section label="Empty · five dashed cards" note="groups=[] without loading — registry cards dash every field">
            <AgriGroupOverview groups={[]} asOf={AGRI_AS_OF} />
          </Section>
        </Stack>
      </Frame>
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
      <Frame width={1180}>
        <Section label="Group overview · error" note="Error banner above loaded cards; retry no-op (page owns refetch)">
          <AgriGroupOverview
            groups={GROUP_SUMMARIES}
            asOf={AGRI_AS_OF}
            error="group aggregates failed"
            onRetry={() => undefined}
          />
        </Section>
      </Frame>
    )),
};
