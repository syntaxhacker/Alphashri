import type { Meta, StoryObj } from "@storybook/html-vite";
import { For } from "solid-js";
import { Stack, Text } from "@/ui";
import { solidStory } from "@/stories/solidStory";
import { Frame, Section } from "./storyFrame";

const meta: Meta = {
  title: "App/OrderFlow/Coverage Notes",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Audit note for the order-flow story lane. Every staged story renders from the frozen tape in " +
          "./fixtures.ts; the surfaces below own their fetch/polling and are excluded rather than mocked.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const NOTES: ReadonlyArray<readonly [string, string]> = [
  [
    "OrderFlowPage (src/pages/orderflow/OrderFlowPage.tsx:91)",
    "excluded: takes no props and owns the whole data path — getOrderFlowStatus/getOrderFlowSession at :131-146, a 1s/10s live poll at :182-191, broker-health fetch at :245 and start/stop POSTs. Its presentational children are storied here instead: FootprintCanvas, FootprintStatsTable, BigOrdersPanel and OrderFlowCandleChart. Page behaviour is covered by OrderFlowPage.test.tsx.",
  ],
  [
    "footprintModel.ts",
    "not a component: pure geometry/grouping (buildFootprint, buildLayout, hitTest). Exercised indirectly by every story in this lane and directly by footprintModel.test.ts.",
  ],
  [
    "brokerHealth.ts / orderflowPalette.ts",
    "not components: a fetch helper plus token-message predicates, and the ink constants the canvas/panel already consume. No visual surface of their own to stage.",
  ],
  [
    "Already covered before this lane",
    "No orderflow story existed before this lane; OrderFlowPage.test.tsx and OrderFlowCandleChart.test.tsx mock the api/chart-library boundaries in jsdom, which is why the candle story renders the real library in a browser instead of a mock.",
  ],
];

export const Exclusions: Story = {
  name: "Exclusions and grouped coverage",
  parameters: {
    docs: {
      description: {
        story:
          "Why OrderFlowPage itself is not staged (it owns the fetch/poll/feed lifecycle) and how its presentational children are covered from the frozen tape. Each surface is its own labelled section.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Frame width={980}>
        <Stack gap="md">
          <Section label="Order-flow coverage · exclusions" note="Page excluded (owns its data path); presentational children storied from the frozen tape">
            <Stack gap="md">
              <For each={NOTES}>
                {([surface, reason]) => (
                  <Stack gap="xs">
                    <Text size="sm" fw={700}>{surface}</Text>
                    <Text size="sm" c="dimmed" style={{ "line-height": 1.6 }}>{reason}</Text>
                  </Stack>
                )}
              </For>
            </Stack>
          </Section>
        </Stack>
      </Frame>
    )),
};
