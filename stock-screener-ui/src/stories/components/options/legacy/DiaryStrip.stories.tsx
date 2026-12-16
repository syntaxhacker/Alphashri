import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { DiaryStrip } from "@/components/options/PremiumTracker/DiaryStrip";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "@/stories/components/app/StoryFrame";
import { PAPER_TRADES } from "../shared/fixtures";
import type { PaperTrade } from "@/components/options/PremiumTracker/paperTrades";

const meta: Meta = {
  title: "App/Options/Legacy/Paper Diary Strip",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Paper-trade diary: per-day selector, summary and editable exit column. Trades live " +
          "in a story-local signal; exit edits stay in the canvas and are never written to storage.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const WithTrades: Story = {
  name: "DiaryStrip · three trades, two sessions (page width)",
  parameters: {
    docs: {
      description: {
        story:
          "Two NIFTY fills today (24,350 CE long @142.5, 24,500 CE short @68.2) and one earlier BANKNIFTY put; exit edits stay in the story signal.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [trades, setTrades] = createSignal<PaperTrade[]>(PAPER_TRADES);
      return (
        <DemoStack width={1180}>
          <DemoPanel title="Paper diary · two sessions" detail="Two fills today, one earlier session" meta="3 trade rows">
            <DiaryStrip
              trades={trades()}
              onSetExit={(id, exit) =>
                setTrades((prev) => prev.map((t) => (t.id === id ? { ...t, exit } : t)))
              }
              onDelete={(id) => setTrades((prev) => prev.filter((t) => t.id !== id))}
              onUpdateTrade={(id, patch) =>
                setTrades((prev) => prev.map((t) => (t.id === id ? { ...t, ...patch } : t)))
              }
            />
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const EmptyDiary: Story = {
  name: "DiaryStrip · empty",
  parameters: {
    docs: {
      description: {
        story: "No trades: the diary's empty state at page width.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1180}>
        <DemoPanel title="Paper diary · empty" detail="No fills recorded">
          <DiaryStrip trades={[]} onSetExit={() => undefined} onDelete={() => undefined} onUpdateTrade={() => undefined} />
        </DemoPanel>
      </DemoStack>
    )),
};
