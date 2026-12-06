import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { AgriFluctuationMatrix } from "@/pages/agri/AgriFluctuationMatrix";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";
import { AGRI_AS_OF, MATRIX_ROWS } from "./fixtures";

const meta: Meta = {
  title: "App/Agri/Fluctuation Matrix",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Pure-props commodity fluctuation matrix from src/pages/agri/AgriFluctuationMatrix.tsx: " +
          "1W/1M/3M/6M signed changes (em dash for a gap, never zero), coverage tier and sample badges, " +
          "and row selection. Fixtures are the AgriFluctuationMatrix.test.tsx rows. AgriPage, which feeds " +
          "this matrix from /api/agri/prices, is excluded — see Agri Coverage Notes.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const Loaded: Story = {
  name: "Loaded · gaps and tiers",
  parameters: {
    docs: {
      description: {
        story:
          "Onion carries Tier B, 42m sample and 89% coverage; wheat derives Tier C · thin from 8 mandis; " +
          "tomato's non-finite changes dash out instead of printing NaN.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Fluctuation matrix · vegetables" testId="story-agri-matrix-frame">
          <AgriFluctuationMatrix rows={MATRIX_ROWS} group="vegetables" asOf={AGRI_AS_OF} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const SelectedInteractive: Story = {
  name: "Selected · click a row",
  parameters: {
    docs: {
      description: {
        story:
          "Row clicks (and Enter on a row) drive a real signal, so the selected row highlights with " +
          "data-selected=true exactly as in AgriPage.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [selected, setSelected] = createSignal<string | null>("onion");
      return (
        <DemoStack width={880}>
          <DemoPanel title="Fluctuation matrix · selected" testId="story-agri-matrix-selected-frame">
            <AgriFluctuationMatrix
              rows={MATRIX_ROWS}
              group="vegetables"
              asOf={AGRI_AS_OF}
              selected={selected()}
              onSelect={(key) => setSelected(key)}
            />
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const Loading: Story = {
  name: "Loading · empty rows",
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Fluctuation matrix · loading" testId="story-agri-matrix-loading-frame">
          <AgriFluctuationMatrix rows={[]} loading asOf={AGRI_AS_OF} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const Empty: Story = {
  name: "Empty",
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Fluctuation matrix · empty" testId="story-agri-matrix-empty-frame">
          <AgriFluctuationMatrix rows={[]} asOf={AGRI_AS_OF} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const ErrorRetry: Story = {
  name: "Error · retryable",
  parameters: {
    docs: {
      description: {
        story:
          "An error replaces the table with a retry alert; the retry button is wired to a no-op in " +
          "this specimen because the page owns the refetch.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Fluctuation matrix · error" testId="story-agri-matrix-error-frame">
          <AgriFluctuationMatrix
            rows={MATRIX_ROWS}
            group="vegetables"
            asOf={AGRI_AS_OF}
            error="fluctuation payload failed"
            onRetry={() => undefined}
          />
        </DemoPanel>
      </DemoStack>
    )),
};
