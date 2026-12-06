import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Stack } from "@/ui";
import { StrategyRunnerConfig } from "@/components/strategy-runner/StrategyRunnerConfig";
import { StrategyRunnerStats } from "@/components/strategy-runner/StrategyRunnerStats";
import { solidStory } from "@/stories/solidStory";
import {
  Frame,
  STORY_BOTS,
  STORY_CONFIG_IDLE,
  STORY_CONFIG_SELECTED,
  STORY_SUMMARY,
  STORY_TRADES,
} from "./fixtures";
import type { StrategyRunnerConfig as StrategyRunnerConfigT } from "@/types/strategyRunner";

const meta: Meta = {
  title: "App/Strategy Runner/Config & Stats",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "StrategyRunnerConfig (signal-wired so bot/date/symbol controls update it) and StrategyRunnerStats (empty / loaded, Total Costs only when positive, running progress). " +
          "No network on render: loadBots is a no-op prop here, symbol search (searchSymbols) fires only after typing, and ScreenerSymbolPicker fetches only when its Load button is clicked. " +
          "StrategyRunnerPage is excluded — zero-prop, it reads/writes the URL, listBots() on mount and runStrategyRunner() on Run; src/pages/strategy-runner/index.tsx is its pure re-export. Config/Stats/Tabs below are its separable children.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const noProgress = { currentBot: 0, totalBots: 0, currentBotName: "" };

export const ConfigIdle: Story = {
  name: "Config · idle, Run disabled",
  render: () =>
    solidStory(() => {
      const [config, setConfig] = createSignal<StrategyRunnerConfigT>(STORY_CONFIG_IDLE);
      return (
        <Frame>
          <StrategyRunnerConfig
            config={config()}
            bots={STORY_BOTS}
            isRunning={false}
            progress={noProgress}
            setConfig={(patch) => setConfig((prev) => ({ ...prev, ...patch }))}
            loadBots={async () => undefined}
            startRunner={() => undefined}
            stopRunner={() => undefined}
            reset={() => setConfig(STORY_CONFIG_IDLE)}
          />
        </Frame>
      );
    }),
};

export const ConfigRunningWithProgress: Story = {
  name: "Config · selected symbols, running + progress",
  render: () =>
    solidStory(() => (
      <Frame>
        <StrategyRunnerConfig
          config={STORY_CONFIG_SELECTED}
          bots={STORY_BOTS}
          isRunning
          progress={{ currentBot: 1, totalBots: 2, currentBotName: "ORB Morning" }}
          setConfig={() => undefined}
          loadBots={async () => undefined}
          startRunner={() => undefined}
          stopRunner={() => undefined}
          reset={() => undefined}
        />
      </Frame>
    )),
};

export const StatsStates: Story = {
  name: "Stats · empty / loaded+costs / running",
  render: () =>
    solidStory(() => (
      <Frame>
        <Stack gap="md">
          <StrategyRunnerStats trades={[]} summary={null} isRunning={false} progress={noProgress} />
          <StrategyRunnerStats trades={STORY_TRADES} summary={STORY_SUMMARY} isRunning={false} progress={noProgress} />
          <StrategyRunnerStats
            trades={[]}
            summary={null}
            isRunning
            progress={{ currentBot: 1, totalBots: 4, currentBotName: "ORB Morning" }}
          />
        </Stack>
      </Frame>
    )),
};
