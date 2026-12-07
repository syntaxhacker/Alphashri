import type { Meta, StoryObj } from "@storybook/html-vite";
import { For } from "solid-js";
import { Stack, Text } from "@/ui";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";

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
  render: () =>
    solidStory(() => (
      <DemoStack width={980}>
        <DemoPanel title="Order-flow coverage · exclusions" testId="story-orderflow-coverage-frame">
          <Stack gap="xs">
            <For each={NOTES}>
              {([surface, reason], index) => (
                <Text size="sm" c="dimmed" data-testid={`story-orderflow-coverage-${index()}`}>
                  {surface} — {reason}
                </Text>
              )}
            </For>
          </Stack>
        </DemoPanel>
      </DemoStack>
    )),
};
