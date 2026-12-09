import type { Meta, StoryObj } from "@storybook/html-vite";
import { Stack, Text, Tabs } from "@/ui";
import { EmaParamsPanel } from "@/components/strategies/EmaParamsPanel";
import { OrbParamsPanel } from "@/components/strategies/OrbParamsPanel";
import { RiskManagementPanel } from "@/components/strategies/RiskManagementPanel";
import { RunnerPanel } from "@/components/strategies/RunnerPanel";
import { SlTpRow } from "@/components/strategies/SlTpRow";
import { SrBreakoutParamsPanel } from "@/components/strategies/SrBreakoutParamsPanel";
import { SwingParamsPanel } from "@/components/strategies/SwingParamsPanel";
import { solidStory } from "@/stories/solidStory";
import { Frame, STORY_FORM_VALUES } from "./fixtures";

const meta: Meta = {
  title: "App/Strategies/Param Panels",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "StrategyForm param panels, each mounted in its real Tabs parent (they are Tabs.Panel children and do not render standalone): ORB, S/R breakout, EMA cross, 52W swing (chaser with trailing/filter switches, target without), sizing/risk (intraday minutes vs swing days cooldown) and execution/runner (ORB-only max-distance gate). SlTpRow is shown standalone. All are props-driven from StrategyFormData (DEFAULT_VALUES) — no fetch in this group; the full form's symbol search is elsewhere.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

function PanelFrame(props: { label: string; value: string; children: import("solid-js").JSX.Element }) {
  return (
    <Frame>
      <Stack gap="sm">
        <Text size="xs" c="dimmed">{props.label}</Text>
        <Tabs value={props.value}>{props.children}</Tabs>
      </Stack>
    </Frame>
  );
}

export const OrbAndSrPanels: Story = {
  name: "ORB + S/R breakout panels",
  render: () =>
    solidStory(() => (
      <Stack gap="md">
        <PanelFrame label="ORB params" value="orb">
          <OrbParamsPanel initialValues={STORY_FORM_VALUES} isSwing={false} />
        </PanelFrame>
        <PanelFrame label="S/R breakout params" value="sr">
          <SrBreakoutParamsPanel initialValues={STORY_FORM_VALUES} isSwing={false} />
        </PanelFrame>
      </Stack>
    )),
};

export const EmaAndSwingPanels: Story = {
  name: "EMA + 52W chaser/target panels",
  render: () =>
    solidStory(() => (
      <Stack gap="md">
        <PanelFrame label="EMA cross params" value="ema">
          <EmaParamsPanel initialValues={STORY_FORM_VALUES} isSwing={false} />
        </PanelFrame>
        <PanelFrame label="52W chaser (trailing + filters)" value="52w">
          <SwingParamsPanel initialValues={{ ...STORY_FORM_VALUES, enable_trailing_stop: true, enable_filters: true }} isSwing is52wChaser />
        </PanelFrame>
        <PanelFrame label="52W target (no chaser switches)" value="52w">
          <SwingParamsPanel initialValues={STORY_FORM_VALUES} isSwing is52wChaser={false} />
        </PanelFrame>
      </Stack>
    )),
};

export const RiskAndRunnerPanels: Story = {
  name: "Sizing + execution panels · intraday/swing",
  render: () =>
    solidStory(() => (
      <Stack gap="md">
        <PanelFrame label="Sizing — intraday cooldown minutes" value="risk">
          <RiskManagementPanel initialValues={STORY_FORM_VALUES} isIntraday />
        </PanelFrame>
        <PanelFrame label="Sizing — swing cooldown days" value="risk">
          <RiskManagementPanel initialValues={STORY_FORM_VALUES} isIntraday={false} />
        </PanelFrame>
        <PanelFrame label="Execution — ORB (max distance shown)" value="runner">
          <RunnerPanel initialValues={STORY_FORM_VALUES} isOrb />
        </PanelFrame>
        <PanelFrame label="Execution — non-ORB" value="runner">
          <RunnerPanel initialValues={STORY_FORM_VALUES} isOrb={false} />
        </PanelFrame>
      </Stack>
    )),
};

export const SlTpRowVariants: Story = {
  name: "SL/TP row · intraday / swing",
  render: () =>
    solidStory(() => (
      <Frame>
        <Stack gap="md">
          <Stack gap="xs">
            <Text size="xs" c="dimmed">Intraday: TP required, 0.1 steps</Text>
            <SlTpRow slDefault={1} tpDefault={1.5} isSwing={false} />
          </Stack>
          <Stack gap="xs">
            <Text size="xs" c="dimmed">Swing: wider caps, 0.5 TP steps</Text>
            <SlTpRow slDefault={4} tpDefault={9} isSwing />
          </Stack>
        </Stack>
      </Frame>
    )),
};
