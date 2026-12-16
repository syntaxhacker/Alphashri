import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { StrategyRow } from "@/components/options/PremiumTracker/StrategyRow";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "@/stories/components/app/StoryFrame";
import { SETUP, SPOT } from "../shared/fixtures";
import type { PaperSetup, SetupLeg } from "@/components/options/PremiumTracker/strategies";

const meta: Meta = {
  title: "App/Options/Legacy/Paper Strategy Rows",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "BUY/SELL setup rails with template picker, glow side and per-leg payoff cards. " +
          "Setups are held in a story-local signal; + Setup and paper fill never persist.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const ltpOf = (_u: "NIFTY" | "BANKNIFTY", strike: number, type: "CE" | "PE"): number | null =>
  strike === 24350 && type === "CE" ? 158.2 : strike === 24500 && type === "CE" ? 84.6 : null;

export const SeededRows: Story = {
  name: "StrategyRow · seeded BUY rail + empty SELL rail",
  parameters: {
    docs: {
      description: {
        story:
          "One seeded bull-call BUY setup with glow and payoff cards at page width; the SELL rail is empty. Adds/fills/deletes stay in the story signal.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [setups, setSetups] = createSignal<PaperSetup[]>([SETUP]);
      const [fills, setFills] = createSignal(0);
      return (
        <DemoStack width={1180}>
          <DemoPanel title={`Strategy rows · fills ${fills()}`} detail="NIFTY spot 24,350 · 1 seeded BUY setup">
            <StrategyRow
              side="BUY"
              title="BUYING strategies"
              hint="Long premium — max loss is the debit you pay"
              glow
              setups={setups()}
              underlying="NIFTY"
              onUnderlyingChange={() => undefined}
              spotOf={() => SPOT}
              ltpOf={ltpOf}
              onAddSetup={(setup) => setSetups((prev) => [...prev, setup])}
              onUpdateLeg={(setupId, legId, patch: Partial<SetupLeg>) =>
                setSetups((prev) =>
                  prev.map((s) =>
                    s.id === setupId
                      ? { ...s, legs: s.legs.map((l) => (l.legId === legId ? { ...l, ...patch } : l)) }
                      : s,
                  ),
                )
              }
              onDeleteSetup={(setupId) => setSetups((prev) => prev.filter((s) => s.id !== setupId))}
              onPaperFill={() => setFills((n) => n + 1)}
            />
            <StrategyRow
              side="SELL"
              title="SELLING strategies"
              hint="Short premium, always hedged — never naked"
              glow={false}
              setups={[]}
              underlying="NIFTY"
              onUnderlyingChange={() => undefined}
              spotOf={() => SPOT}
              ltpOf={ltpOf}
              onAddSetup={(setup) => setSetups((prev) => [...prev, setup])}
              onUpdateLeg={() => undefined}
              onDeleteSetup={() => undefined}
              onPaperFill={() => setFills((n) => n + 1)}
            />
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const EmptyRows: Story = {
  name: "StrategyRow · empty",
  parameters: {
    docs: {
      description: {
        story: "No setups and no live LTP: the empty rail with its favored-side badge still visible.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1180}>
        <DemoPanel title="Strategy rows · empty" detail="No setups on either side" meta="Favored side badge still visible">
          <StrategyRow
            side="BUY"
            title="BUYING strategies"
            hint="Long premium"
            glow
            setups={[]}
            underlying="NIFTY"
            onUnderlyingChange={() => undefined}
            spotOf={() => SPOT}
            ltpOf={() => null}
            onAddSetup={() => undefined}
            onUpdateLeg={() => undefined}
            onDeleteSetup={() => undefined}
            onPaperFill={() => undefined}
          />
        </DemoPanel>
      </DemoStack>
    )),
};
