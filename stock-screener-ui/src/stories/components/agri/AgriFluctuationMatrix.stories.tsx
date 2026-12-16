import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Stack, Text } from "@/ui";
import { AgriFluctuationMatrix } from "@/pages/agri/AgriFluctuationMatrix";
import { solidStory } from "@/stories/solidStory";
import { AGRI_AS_OF, MATRIX_ROWS } from "./fixtures";
import { Frame, Section } from "./storyFrame";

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
          "this matrix from /api/agri/prices, is storied in AgriPage.stories.tsx — see Agri Coverage Notes.",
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
          "tomato's non-finite changes dash out instead of printing NaN. Framed at the 1024px width the matrix gets inside AgriPage.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={1024}>
        <Section label="Fluctuation matrix · vegetables" note={`As of ${AGRI_AS_OF} · gaps dash, never zero · tomato's non-finite reads are all gaps`}>
          <AgriFluctuationMatrix rows={MATRIX_ROWS} group="vegetables" asOf={AGRI_AS_OF} />
        </Section>
      </Frame>
    )),
};

export const SelectedInteractive: Story = {
  name: "Selected · click a row",
  parameters: {
    docs: {
      description: {
        story:
          "Row clicks (and Enter on a row) drive a real signal, so the selected row highlights with " +
          "data-selected=true exactly as in AgriPage; the readout line under the matrix proves the selection moved.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [selected, setSelected] = createSignal<string | null>("onion");
      return (
        <Frame width={1024}>
          <Section label="Fluctuation matrix · selected" note="Click a row — selection is a real signal, not a pinned prop">
            <Stack gap="sm">
              <AgriFluctuationMatrix
                rows={MATRIX_ROWS}
                group="vegetables"
                asOf={AGRI_AS_OF}
                selected={selected()}
                onSelect={(key) => setSelected(key)}
              />
              <Text size="xs" c="secondary" aria-live="polite">selected={selected() ?? "none"}</Text>
            </Stack>
          </Section>
        </Frame>
      );
    }),
};

export const LoadingAndEmpty: Story = {
  name: "Loading · empty",
  parameters: {
    docs: {
      description: {
        story:
          "Both no-data states in labelled sections at the same width: `loading` with empty rows, then the plain empty matrix — the header/as-of chrome stays so the frame never reads as a crash.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={1024}>
        <Stack gap="md">
          <Section label="Loading · empty rows" note="rows=[] + loading — skeleton/loading branch">
            <AgriFluctuationMatrix rows={[]} loading asOf={AGRI_AS_OF} />
          </Section>
          <Section label="Empty" note="rows=[] without loading — empty-state branch">
            <AgriFluctuationMatrix rows={[]} asOf={AGRI_AS_OF} />
          </Section>
        </Stack>
      </Frame>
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
      <Frame width={1024}>
        <Section label="Fluctuation matrix · error" note="Error alert replaces the table; retry is a no-op here (AgriPage owns refetch)">
          <AgriFluctuationMatrix
            rows={MATRIX_ROWS}
            group="vegetables"
            asOf={AGRI_AS_OF}
            error="fluctuation payload failed"
            onRetry={() => undefined}
          />
        </Section>
      </Frame>
    )),
};
