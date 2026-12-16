import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal, type JSX } from "solid-js";
import { OrbSettingsSection } from "@/components/paper-trading/OrbSettingsSection";
import { RiskManagementSection } from "@/components/paper-trading/RiskManagementSection";
import { RunnerSettingsSection } from "@/components/paper-trading/RunnerSettingsSection";
import { SettingsActions } from "@/components/paper-trading/SettingsActions";
import { TradingCostsSection } from "@/components/paper-trading/TradingCostsSection";
import type { StrategyConfig } from "@/types/strategies";
import { solidStory } from "@/stories/solidStory";
import { Frame, PAPER_CONFIG } from "./fixtures";

const meta: Meta = {
  title: "App/Paper Trading/Settings Sections",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Strategy-config sections driven by one frozen StrategyConfig signal; editing a field updates the signal in place. " +
          "PaperSettings itself is excluded: it fetches the config/strategy list on mount and reads/writes the global paper store, so there is no prop surface to freeze — its four sections and actions are the prop-driven parts shown here. Sections are framed at the 880px settings-column width.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

type ConfigHandler = (key: keyof StrategyConfig, value: number | string | boolean | undefined) => void;

function WithConfig(props: {
  children: (config: StrategyConfig, onChange: ConfigHandler) => JSX.Element;
}): JSX.Element {
  const [config, setConfig] = createSignal<StrategyConfig>({ ...PAPER_CONFIG });
  const onChange: ConfigHandler = (key, value) => {
    if (value !== undefined) setConfig((prev) => ({ ...prev, [key]: value }) as StrategyConfig);
  };
  return <Frame width={880}>{props.children(config(), onChange)}</Frame>;
}

export const OrbSection: Story = {
  name: "ORB section · loaded",
  parameters: {
    docs: {
      description: {
        story: "Opening-range fields from the frozen ORB config (15m OR, SL 1% / TP 1.5%, cooldown 75m); edits update the story signal in place.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <WithConfig>{(config, onChange) => <OrbSettingsSection config={config} onChange={onChange} />}</WithConfig>
    )),
};

export const RiskSection: Story = {
  name: "Risk section · loaded",
  parameters: {
    docs: {
      description: {
        story: "Risk bounds from the frozen config (1% risk/trade, 20% max capital, 2% max daily loss); edits are signal-local.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <WithConfig>{(config, onChange) => <RiskManagementSection config={config} onChange={onChange} />}</WithConfig>
    )),
};

export const RunnerSection: Story = {
  name: "Runner section · loaded",
  parameters: {
    docs: {
      description: {
        story: "Runner/scan interval fields from the same frozen config signal.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <WithConfig>{(config, onChange) => <RunnerSettingsSection config={config} onChange={onChange} />}</WithConfig>
    )),
};

export const CostsSection: Story = {
  name: "Trading costs section · loaded",
  parameters: {
    docs: {
      description: {
        story: "Brokerage/STT/exchange/SEBI/stamp/GST fields from the frozen config (0.03% brokerage, ₹20 min, 18% GST).",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <WithConfig>{(config, onChange) => <TradingCostsSection config={config} onChange={onChange} />}</WithConfig>
    )),
};

export const SettingsActionsStates: Story = {
  name: "Settings actions · dirty → saved",
  parameters: {
    docs: {
      description: {
        story: "Save/Reset enabled while dirty; clicking Save flips the local dirty signal off (no settings endpoint is called).",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [dirty, setDirty] = createSignal(true);
      return (
        <Frame width={880}>
          <SettingsActions loading={false} dirty={dirty()} onSave={() => setDirty(false)} onReset={() => setDirty(true)} />
        </Frame>
      );
    }),
};

export const SettingsActionsLoading: Story = {
  name: "Settings actions · loading",
  parameters: {
    docs: {
      description: {
        story: "loading disables both actions while a save is in flight (local prop state, no request staged).",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={880}>
        <SettingsActions loading dirty onSave={() => undefined} onReset={() => undefined} />
      </Frame>
    )),
};
