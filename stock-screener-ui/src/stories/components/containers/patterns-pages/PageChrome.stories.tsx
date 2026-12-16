import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Box, Button, Stack, Tabs, Text } from "@/ui";
import { PageHeader } from "@/pages/patterns/page/PageHeader";
import { PageShell } from "@/pages/patterns/page/PageShell";
import { ScanToolbar } from "@/pages/patterns/page/ScanToolbar";
import { solidStory } from "@/stories/solidStory";
import { makeJob, REUSED_JOB, STORY_SUMMARY, STORY_UNIVERSES } from "../../patterns/fixtures";
import { Frame, Section } from "../storyFrame";

const meta: Meta = {
  title: "Containers/Patterns Pages/Page Chrome",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Layout-only Patterns page chrome: PageHeader (scan/watch tab list + ScanStats strip), " +
          "PageShell (frame + Tabs root; the watch panel is created only when its tab is selected) and " +
          "ScanToolbar (UniverseBar band with an optional ScanCacheChip action). All three take plain " +
          "accessor/function props, so each is driven by frozen fixtures and local signals — no store, " +
          "no fetch. The data-owning container behind them (PatternsContainer / usePatternsPage) is " +
          "excluded — see Coverage Notes in this folder.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const PageHeaderStates: Story = {
  name: "PageHeader · loaded / empty",
  parameters: {
    docs: {
      description: {
        story:
          "PageHeader inside a Tabs root exactly as PageShell mounts it, at the patterns page's 1180px width: loaded summary + running job above, the no-summary/no-job empty state (every stat dashes) below. Stat picks write to the readout.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [picked, setPicked] = createSignal("no stat picked yet");
      return (
        <Frame width={1180}>
          <Stack gap="md">
            <Section label="Loaded summary, running job" note="PageHeader rendered inside a Tabs root, exactly as PageShell mounts it in the app">
              <Tabs value="scan" data-testid="story-page-header-tabs">
                <PageHeader
                  displaySummary={() => STORY_SUMMARY}
                  job={makeJob()}
                  onSelectStat={(kind) => setPicked(`stat filter: ${kind}`)}
                />
              </Tabs>
            </Section>
            <Section label="No summary, no job (empty)" note="Every stat cell falls back to an em dash">
              <Tabs value="scan">
                <PageHeader displaySummary={() => null} job={null} onSelectStat={(kind) => setPicked(`stat filter: ${kind}`)} />
              </Tabs>
            </Section>
            <Text size="xs" c="secondary" aria-live="polite">{picked()}</Text>
          </Stack>
        </Frame>
      );
    }),
};

export const PageShellTabs: Story = {
  name: "PageShell · scan / watch tabs",
  parameters: {
    docs: {
      description: {
        story:
          "The watch panel is a labelled placeholder slot, not the real WatchPanel: PageShell's contract " +
          "is that watchPanel() is only invoked while the watch tab is selected (WatchView streams and " +
          "polls, so it must never mount hidden behind the scan tab). Clicking the header tabs switches; the readout proves it.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [tab, setTab] = createSignal<"scan" | "watch">("scan");
      const [scans, setScans] = createSignal(0);
      return (
        <Frame width={1180}>
          <Section label="Page shell · scan panel / lazily-created watch panel / overlays slot" note="Frozen summary/job props · callbacks write to a local readout">
            <Stack gap="md">
              <Box style={{ height: "300px", display: "flex", "flex-direction": "column" }}>
                <PageShell
                  model={{
                    activeTab: () => tab(),
                    handleTabChange: (value) => {
                      if (value === "scan" || value === "watch") setTab(value);
                    },
                  }}
                  header={
                    <PageHeader
                      displaySummary={() => STORY_SUMMARY}
                      job={null}
                      onSelectStat={() => undefined}
                    />
                  }
                  scanPanel={
                    <Box data-testid="story-shell-scan-panel" className="flex flex-1 flex-col gap-2 p-2">
                      <Text size="sm">Scan panel slot (the app mounts ScanToolbar + results here).</Text>
                      <Button size="xs" variant="outline" onClick={() => setScans((n) => n + 1)}>
                        Story scan button
                      </Button>
                    </Box>
                  }
                  watchPanel={() => (
                    <Box data-testid="story-shell-watch-panel" className="flex flex-1 flex-col gap-2 p-2">
                      <Text size="sm">Watch panel slot — created only because the watch tab is selected.</Text>
                    </Box>
                  )}
                  overlays={
                    <Text size="xs" c="dimmed" data-testid="story-shell-overlays">
                      Overlays slot (filter modal, members drawer and chart modal live here in the app).
                    </Text>
                  }
                />
              </Box>
              <Text size="xs" c="secondary" aria-live="polite">{`activeTab=${tab()} · scans=${scans()}`}</Text>
            </Stack>
          </Section>
        </Frame>
      );
    }),
};

export const ScanToolbarStates: Story = {
  name: "ScanToolbar · cache chip / no chip / custom scope",
  parameters: {
    docs: {
      description: {
        story:
          "ScanToolbar in its three prop states at the patterns width: completed reused job with the cache chip, no job/no chip (the plain idle toolbar), and custom scope with 3 symbols. Scan/force-refresh write to the readout.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [msg, setMsg] = createSignal("no toolbar action yet");
      const base = {
        universes: () => STORY_UNIVERSES,
        setUniverse: () => undefined,
        customUniverse: () => "custom",
        selectSymbols: () => undefined,
        scan: () => setMsg("scan clicked (story callback)"),
        queuePosition: () => null,
        error: () => null,
        forceRefresh: () => setMsg("force refresh clicked (story callback)"),
      };
      // Fresh element per specimen: a JSX element is a single DOM node and
      // would be moved, not cloned, between the three toolbars.
      const makeActions = () => (
        <Text size="xs" c="dimmed">ResultsToolbar slot (see Coverage Notes for its exclusion).</Text>
      );
      return (
        <Frame width={1180}>
          <Stack gap="md">
            <Section label="Completed reused job, cache chip shown" note="Universe band · reused-cache chip">
              <ScanToolbar
                {...base}
                universe={() => "nifty500"}
                customSymbolCount={() => 0}
                scanning={() => false}
                job={() => REUSED_JOB}
                showCacheChip={() => true}
                actions={makeActions()}
              />
            </Section>
            <Section label="No job, no cache chip (idle)" note="Plain toolbar before any scan completes">
              <ScanToolbar
                {...base}
                universe={() => "nifty50"}
                customSymbolCount={() => 0}
                scanning={() => false}
                job={() => null}
                showCacheChip={() => false}
                actions={makeActions()}
              />
            </Section>
            <Section label="Custom scope with 3 symbols" note="Custom universe count chip">
              <ScanToolbar
                {...base}
                universe={() => "custom"}
                customSymbolCount={() => 3}
                scanning={() => false}
                job={() => null}
                showCacheChip={() => false}
                actions={makeActions()}
              />
            </Section>
            <Text size="xs" c="secondary" aria-live="polite">{msg()}</Text>
          </Stack>
        </Frame>
      );
    }),
};
