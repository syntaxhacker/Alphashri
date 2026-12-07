import type { Meta, StoryObj } from "@storybook/html-vite";
import { For } from "solid-js";
import { Text } from "@/ui";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";

const meta: Meta = {
  title: "App/Settings/Coverage Notes",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Audit note for the settings story lane under src/stories/components/settings. The staged card " +
          "renders from frozen BrokerStatus fixtures copied from BrokerConnectionCard.test.tsx; nothing " +
          "calls an API. The page container that owns the fetch is excluded below.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const NOTES: ReadonlyArray<readonly [string, string]> = [
  [
    "BrokerConnectionCard",
    "new: pure props (status/loading/onConnect/onDisconnect/onRefresh/broker/title/hint) — Upstox configured, not-configured and checking (read-only, no controls), plus Fyers connected, disconnected→connect interactive, expired, loading and unknown stories in BrokerConnectionCard.stories.tsx.",
  ],
  [
    "SettingsPage (src/pages/settings/SettingsPage.tsx)",
    "excluded: fetch-on-mount page container with no props. Coupling: useSearchParams (@solidjs/router) for the fyers=connected return param plus setSearchParams clearing; getBrokerStatus/connectFyers/disconnectFyers (@/api/brokers) in a createEffect on mount; usePolling 60s gated by isMarketOpenNow() from the holidays store (subscribeToHolidays via useStoreSubscription); addNotification from the notifications store slice; useDensity (@/ui density context) and localStorage for the market-ticker/density preferences. Its test harness mocks @/api/brokers, the notifications slice, the holidays API and BrokerConnectionCard itself, and wraps MemoryRouter + UIProvider — vi.mock is unavailable in Storybook, so the harness is not clean to transplant (and stubbing the card would fake the visual under review). Separable child storied instead: BrokerConnectionCard. The market-ticker toggle and density radiogroup are inline page markup with no separable component.",
  ],
];

export const Exclusions: Story = {
  name: "Exclusions and grouped coverage",
  render: () =>
    solidStory(() => (
      <DemoStack width={980}>
        <DemoPanel
          title="Settings coverage · exclusions"
          detail="Why the unstaged page surface is absent"
          testId="story-settings-coverage-frame"
        >
          <div class="flex flex-col gap-2">
            <For each={NOTES}>
              {([surface, reason], index) => (
                <Text size="sm" c="dimmed" data-testid={`story-settings-coverage-${index()}`}>
                  {surface} — {reason}
                </Text>
              )}
            </For>
          </div>
        </DemoPanel>
      </DemoStack>
    )),
};
