import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Text } from "@/ui";
import { SetupCard } from "@/components/options/PremiumTracker/SetupCard";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "@/stories/components/app/StoryFrame";
import { SETUP, SPOT } from "../shared/fixtures";
import type { PaperSetup, SetupLeg } from "@/components/options/PremiumTracker/strategies";
import type { Conviction } from "@/components/options/PremiumTracker/paperTrades";

const meta: Meta = {
  title: "App/Options/Legacy/Paper Setup Card",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Editable paper setup with two spread legs, payoff curve and a local paper-fill " +
          "action. Edits and fills are handled in-story so nothing is persisted or sent to an API.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const localLtp = (strike: number, optionType: "CE" | "PE"): number | null =>
  strike === 24350 && optionType === "CE" ? 158.2 : strike === 24500 && optionType === "CE" ? 84.6 : null;

export const EditableSetup: Story = {
  name: "SetupCard · editable bull call spread",
  parameters: {
    docs: {
      description: {
        story:
          "Two-leg setup with payoff curve and live LTP (158.2 / 84.6): leg edits and the paper-fill readout stay in story-local signals.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [setup, setSetup] = createSignal<PaperSetup>(SETUP);
      const [lastFill, setLastFill] = createSignal("none");
      return (
        <DemoStack width={980}>
          <Text size="xs" c="dimmed" data-testid="story-setup-fill">Last paper fill: {lastFill()}</Text>
          <DemoPanel title="Paper setup · bull call spread" detail="NIFTY 24DEC · 2 legs · spot 24,350">
            <SetupCard
              setup={setup()}
              spot={SPOT}
              ltpOf={localLtp}
              glow
              onUpdateLeg={(setupId, legId, patch: Partial<SetupLeg>) =>
                setSetup((prev) =>
                  prev.id === setupId
                    ? { ...prev, legs: prev.legs.map((leg) => (leg.legId === legId ? { ...leg, ...patch } : leg)) }
                    : prev,
                )
              }
              onDeleteSetup={() => setSetup((prev) => ({ ...prev, closedAt: "2026-11-27T15:00:00+05:30" }))}
              onPaperFill={(_s, info: { conviction: Conviction; plan: string }) =>
                setLastFill(`${info.conviction} · ${info.plan || "no plan"}`)
              }
            />
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const NoLiveLtp: Story = {
  name: "SetupCard · no live LTP",
  parameters: {
    docs: {
      description: {
        story: "ltpOf returns null for every leg: marks fall back to entry premiums instead of zeros.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={980}>
        <DemoPanel title="Paper setup · no live LTP" detail="ltpOf returns null for every leg">
          <SetupCard
            setup={SETUP}
            spot={SPOT}
            ltpOf={() => null}
            onUpdateLeg={() => undefined}
            onDeleteSetup={() => undefined}
            onPaperFill={() => undefined}
          />
        </DemoPanel>
      </DemoStack>
    )),
};
