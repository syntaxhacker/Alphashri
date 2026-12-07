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
          "PaperSettings itself is excluded: it fetches the config/strategy list on mount and reads/writes the global paper store, so there is no prop surface to freeze — its four sections and actions are the prop-driven parts shown here.",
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
  render: () =>
    solidStory(() => (
      <WithConfig>{(config, onChange) => <OrbSettingsSection config={config} onChange={onChange} />}</WithConfig>
    )),
};

export const RiskSection: Story = {
  name: "Risk section · loaded",
  render: () =>
    solidStory(() => (
      <WithConfig>{(config, onChange) => <RiskManagementSection config={config} onChange={onChange} />}</WithConfig>
    )),
};

export const RunnerSection: Story = {
  name: "Runner section · loaded",
  render: () =>
    solidStory(() => (
      <WithConfig>{(config, onChange) => <RunnerSettingsSection config={config} onChange={onChange} />}</WithConfig>
    )),
};

export const CostsSection: Story = {
  name: "Trading costs section · loaded",
  render: () =>
    solidStory(() => (
      <WithConfig>{(config, onChange) => <TradingCostsSection config={config} onChange={onChange} />}</WithConfig>
    )),
};

export const SettingsActionsStates: Story = {
  name: "Settings actions · dirty → saved",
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
  render: () =>
    solidStory(() => (
      <Frame width={880}>
        <SettingsActions loading dirty onSave={() => undefined} onReset={() => undefined} />
      </Frame>
    )),
};
