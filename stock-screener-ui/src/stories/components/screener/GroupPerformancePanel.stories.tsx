import type { Meta, StoryObj } from "@storybook/html-vite";
import { onCleanup } from "solid-js";
import { Box } from "@/ui";
import { GroupPerformancePanel } from "@/components/screener/GroupPerformancePanel";
import type { SectorClassify, SectorGroup, SectorGroupsPayload, SectorPeriod } from "@/types/sector";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";

const SNAPSHOT_LABEL = "frozen sector groups · 2026-11-20 IST · stubbed /api/sector/groups, no network";

type GroupScenario = "data" | "error";

// Fixture rows mirror GroupPerformancePanel.test.tsx (mockGroups) so story and
// test pin the same bars: Wires & Cables sets the scale (+5.83), Banks is the
// negative bar. All counts clear the default 3+ min-stocks threshold.
const GROUPS: SectorGroup[] = [
  { name: "Wires & Cables", change: 5.83, stock_count: 14, advances: 10, declines: 4 },
  { name: "IT", change: 2.0, stock_count: 20, advances: 12, declines: 8 },
  { name: "Banks", change: -4.0, stock_count: 10, advances: 2, declines: 8 },
];

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/**
 * GroupPerformancePanel fetches on mount (its test mocks @/api/sector), so the
 * story intercepts only that one path at the network boundary and delegates
 * everything else — the same pattern as ThemeBoard.stories.tsx, which stubs
 * the same endpoint. Period/classify are echoed from the request URL.
 */
function stubSectorGroupsFetch(scenario: GroupScenario): () => void {
  const original = window.fetch;
  const stub: typeof fetch = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/api/sector/groups")) {
      if (scenario === "error") {
        return Promise.resolve(jsonResponse({ detail: "Sector groups feed unavailable in this frozen snapshot" }, 503));
      }
      const params = new URL(url, window.location.origin).searchParams;
      const payload: SectorGroupsPayload = {
        classify: (params.get("classify") ?? "sector") as SectorClassify,
        period: (params.get("period") ?? "1D") as SectorPeriod,
        market: "india",
        last_updated: "2026-11-20T10:00:00Z",
        groups: GROUPS,
      };
      return Promise.resolve(jsonResponse(payload));
    }
    return original(input, init);
  };
  window.fetch = stub;
  return () => {
    window.fetch = original;
  };
}

const meta: Meta = {
  title: "App/Screener/Group Performance",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The screener page's group-performance rail from src/components/screener/GroupPerformancePanel.tsx: " +
          "classify (sector/industry/theme) and min-stocks selects, a 7-period strip (1D\u20131Y), and one " +
          "24px row per group with a zero-centred magnitude bar scaled to the largest |change|. The panel owns " +
          "its fetch (fetchSectorGroups on mount and on classify/period change, 15s timeout), so these stories " +
          "stub only /api/sector/groups with the test fixture above; row clicks are inert here (onSelectGroup " +
          "is not wired). Loading skeletons, the empty auto-collapse and the timeout race are unit-tested in " +
          "GroupPerformancePanel.test.tsx.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

function groupStory(scenario: GroupScenario, children: () => import("solid-js").JSX.Element) {
  const restore = stubSectorGroupsFetch(scenario);
  return solidStory(() => {
    onCleanup(restore);
    return children();
  });
}

// The rail is a self-start flex item: bound the frame height so its
// max-h-full list has a definite box and does not collapse.
function RailFrame(props: { children: import("solid-js").JSX.Element }) {
  return (
    <Box style={{ height: "400px", "min-height": 0, display: "flex", "flex-direction": "column" }}>
      {props.children}
    </Box>
  );
}

export const Loaded: Story = {
  name: "GroupPerformancePanel · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "Sector classify, 1D period selected, 3+ threshold: Wires & Cables carries the full-width " +
          "positive bar at +5.83%, IT scales to 2.0/5.83, and Banks is the negative bar at \u22124.00%. " +
          "Period and classify changes re-fetch through the stub and echo the requested values.",
      },
    },
  },
  render: () =>
    groupStory("data", () => (
      <DemoStack width={340}>
        <DemoPanel title="Group performance" detail={SNAPSHOT_LABEL} testId="story-group-performance-frame">
          <RailFrame>
            <GroupPerformancePanel />
          </RailFrame>
        </DemoPanel>
      </DemoStack>
    )),
};

export const Collapsed: Story = {
  name: "GroupPerformancePanel · collapsed rail",
  parameters: {
    docs: {
      description: {
        story:
          "defaultCollapsed folds the rail to the 32px toggle strip (data-collapsed=true). The groups " +
          "fetch still fires behind the toggle; expanding paints the same loaded list as the first story.",
      },
    },
  },
  render: () =>
    groupStory("data", () => (
      <DemoStack width={340}>
        <DemoPanel title="Group performance · collapsed" detail={SNAPSHOT_LABEL} testId="story-group-performance-collapsed-frame">
          <RailFrame>
            <GroupPerformancePanel defaultCollapsed />
          </RailFrame>
        </DemoPanel>
      </DemoStack>
    )),
};

export const ErrorState: Story = {
  name: "GroupPerformancePanel · error",
  parameters: {
    docs: {
      description: {
        story:
          "A 503 from /api/sector/groups keeps the toolbar mounted and swaps the list for the error " +
          "text (the detail message from the response envelope).",
      },
    },
  },
  render: () =>
    groupStory("error", () => (
      <DemoStack width={340}>
        <DemoPanel title="Group performance · error" detail={SNAPSHOT_LABEL} testId="story-group-performance-error-frame">
          <RailFrame>
            <GroupPerformancePanel />
          </RailFrame>
        </DemoPanel>
      </DemoStack>
    )),
};
