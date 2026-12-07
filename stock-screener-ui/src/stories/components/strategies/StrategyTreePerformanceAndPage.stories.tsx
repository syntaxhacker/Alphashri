import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Stack } from "@/ui";
import { EditableNumberCell } from "@/components/strategies/EditableNumberCell";
import { PerformanceView } from "@/components/strategies/PerformanceView";
import { StrategiesNav } from "@/components/strategies/StrategiesNav";
import { StrategiesPage } from "@/components/strategies/StrategiesPage";
import { TemplateTreeView } from "@/components/strategies/TemplateTreeView";
import { solidStory } from "@/stories/solidStory";
import {
  Frame,
  STORY_PERFORMANCE,
  STORY_STRATEGIES,
  STORY_TEMPLATES,
  makeStrategiesPageProps,
} from "./fixtures";

const meta: Meta = {
  title: "App/Strategies/Tree, Performance & Page",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "StrategiesNav, TemplateTreeView (desktop tree; its ≤899px narrow-card branch keys off the window media query, not container width, so a 390px Frame cannot deterministically select it), PerformanceView (loaded/empty/loading), EditableNumberCell, and the props-driven StrategiesPage shell (tree/performance/error). " +
          "StrategiesPage takes all state and callbacks as props, so it is storied directly. StrategiesContainer.tsx is excluded: it wires useStrategiesState + initStrategiesState() on mount (store fetch) and src/pages/strategies is that container seam — StrategiesPage is its separable child, shown here.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const noop = () => undefined;
const treeHandlers = {
  onEditTemplate: noop,
  onSyncVariations: noop,
  onCreateFromTemplate: noop,
  onEditStrategy: noop,
  onDeleteStrategy: noop,
  onUpdate: async () => undefined,
};

export const TemplateTreeLoaded: Story = {
  name: "Template tree · loaded",
  render: () =>
    solidStory(() => (
      <Frame>
        <TemplateTreeView templates={STORY_TEMPLATES} strategies={STORY_STRATEGIES} isLoading={false} {...treeHandlers} />
      </Frame>
    )),
};

export const TemplateTreeEmptyAndLoading: Story = {
  name: "Template tree · empty / loading",
  render: () =>
    solidStory(() => (
      <Frame>
        <Stack gap="md">
          <TemplateTreeView templates={[]} strategies={[]} isLoading={false} {...treeHandlers} />
          <TemplateTreeView templates={[]} strategies={[]} isLoading {...treeHandlers} />
        </Stack>
      </Frame>
    )),
};

export const PerformanceLoadedEmptyLoading: Story = {
  name: "Performance view · loaded / empty / loading",
  render: () =>
    solidStory(() => (
      <Frame>
        <Stack gap="md">
          <PerformanceView performance={STORY_PERFORMANCE} strategies={STORY_STRATEGIES} onSelectStrategy={noop} isLoading={false} />
          <PerformanceView performance={[]} strategies={[]} onSelectStrategy={noop} isLoading={false} />
          <PerformanceView performance={[]} strategies={[]} onSelectStrategy={noop} isLoading />
        </Stack>
      </Frame>
    )),
};

export const EditableNumberCells: Story = {
  name: "Editable number cells · SL / TP / max positions",
  render: () =>
    solidStory(() => (
      <Frame>
        <Stack gap="xs">
          <EditableNumberCell value={1} field="sl_pct" strategyId={11} suffix="%" onUpdate={async () => undefined} />
          <EditableNumberCell value={1.6} field="tp_pct" strategyId={11} suffix="%" onUpdate={async () => undefined} />
          <EditableNumberCell value={3} field="max_positions" strategyId={11} step={1} decimalScale={0} min={1} max={20} onUpdate={async () => undefined} />
        </Stack>
      </Frame>
    )),
};

export const StrategiesNavSwitch: Story = {
  name: "Strategies nav · tree / performance switch",
  render: () =>
    solidStory(() => {
      const [view, setView] = createSignal<"tree" | "performance">("tree");
      return (
        <Frame>
          <StrategiesNav activeView={view()} onChange={setView}>
            <span>active: {view()}</span>
          </StrategiesNav>
        </Frame>
      );
    }),
};

export const StrategiesPageTree: Story = {
  name: "Strategies page · tree view",
  render: () =>
    solidStory(() => (
      <Frame height={520}>
        <StrategiesPage {...makeStrategiesPageProps()} />
      </Frame>
    )),
};

export const StrategiesPagePerformance: Story = {
  name: "Strategies page · performance view",
  render: () =>
    solidStory(() => (
      <Frame height={520}>
        <StrategiesPage {...makeStrategiesPageProps({ activeView: "performance" })} />
      </Frame>
    )),
};

export const StrategiesPageError: Story = {
  name: "Strategies page · error",
  render: () =>
    solidStory(() => (
      <Frame height={360}>
        <StrategiesPage {...makeStrategiesPageProps({ error: "Strategy templates failed to load (fixture)" })} />
      </Frame>
    )),
};
