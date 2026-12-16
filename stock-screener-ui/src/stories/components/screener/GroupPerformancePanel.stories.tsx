import type { Meta, StoryObj } from "@storybook/html-vite";
import { onCleanup } from "solid-js";
import { Box, Stack, Text } from "@/ui";
import { GroupPerformancePanel } from "@/components/screener/GroupPerformancePanel";
import type { SectorClassify, SectorGroup, SectorGroupsPayload, SectorPeriod } from "@/types/sector";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";

const SNAPSHOT_LABEL = "frozen sector groups · 2026-11-20 IST · stubbed /api/sector/groups, no network";

/** The rail lives in the screener page: frame it inside a page-width panel at its real 340px rail width. */
const PAGE_WIDTH = 1180;
const RAIL_WIDTH = 340;

type GroupScenario = "data" | "empty" | "error" | "loading";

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
 * the same endpoint. Period/classify are echoed from the request URL. The
 * `loading` scenario answers with a never-resolving promise so the rail's
 * skeleton list paints; nothing is polled.
 */
function stubSectorGroupsFetch(scenario: GroupScenario): () => void {
  const original = window.fetch;
  const stub: typeof fetch = (input, init) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/api/sector/groups")) {
      if (scenario === "loading") return new Promise<Response>(() => undefined);
      if (scenario === "error") {
        return Promise.resolve(jsonResponse({ detail: "Sector groups feed unavailable in this frozen snapshot" }, 503));
      }
      const params = new URL(url, window.location.origin).searchParams;
      const payload: SectorGroupsPayload = {
        classify: (params.get("classify") ?? "sector") as SectorClassify,
        period: (params.get("period") ?? "1D") as SectorPeriod,
        market: "india",
        last_updated: "2026-11-20T10:00:00Z",
        groups: scenario === "empty" ? [] : GROUPS,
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
  title: "App/Screener/GroupPerformancePanel",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The screener page's group-performance rail from src/components/screener/GroupPerformancePanel.tsx: " +
          "classify (sector/industry/theme) and min-stocks selects, a 7-period strip (1D–1Y), and one " +
          "24px row per group with a zero-centred magnitude bar scaled to the largest |change|. The panel owns " +
          "its fetch (fetchSectorGroups on mount and on classify/period change, 15s timeout), so these stories " +
          "stub only /api/sector/groups with the test fixture above; row clicks are inert here (onSelectGroup " +
          "is not wired). The timeout race is unit-tested in GroupPerformancePanel.test.tsx.",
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
// max-h-full list has a definite box and does not collapse. The 340px rail
// sits left-aligned in the page-width panel, as it does beside the screener
// results in the real page.
function RailFrame(props: { children: import("solid-js").JSX.Element }) {
  return (
    <Box style={{ width: `${RAIL_WIDTH}px`, "max-width": "100%", height: "400px", "min-height": 0, display: "flex", "flex-direction": "column" }}>
      {props.children}
    </Box>
  );
}

// panel is a factory invoked inside groupStory's stubbed render: evaluating
// the JSX eagerly at the call site would mount the panel (and fire its mount
// fetch) before the fetch stub is installed.
function railStory(
  scenario: GroupScenario,
  panelTitle: string,
  meta: string,
  testId: string,
  panel: () => import("solid-js").JSX.Element,
  caption?: string,
) {
  return groupStory(scenario, () => (
    <DemoStack width={PAGE_WIDTH}>
      <DemoPanel title={panelTitle} detail={SNAPSHOT_LABEL} meta={meta} testId={testId}>
        <Stack gap="sm">
          <RailFrame>{panel()}</RailFrame>
          {caption ? <Text size="xs" c="dimmed">{caption}</Text> : null}
        </Stack>
      </DemoPanel>
    </DemoStack>
  ));
}

export const Loaded: Story = {
  name: "GroupPerformancePanel · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "Sector classify, 1D period selected, 3+ threshold: Wires & Cables carries the full-width " +
          "positive bar at +5.83%, IT scales to 2.0/5.83, and Banks is the negative bar at −4.00%. " +
          "Period and classify changes re-fetch through the stub and echo the requested values.",
      },
    },
  },
  render: () =>
    railStory("data", "Group performance", "340px rail · sector · 1D", "story-group-performance-frame", () => <GroupPerformancePanel />),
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
    railStory(
      "data",
      "Group performance · collapsed",
      "32px toggle strip",
      "story-group-performance-collapsed-frame",
      () => <GroupPerformancePanel defaultCollapsed />,
      "Collapsed rail: only the 32px toggle strip at the panel's left edge; the groups fetch still fires behind it.",
    ),
};

export const Loading: Story = {
  name: "GroupPerformancePanel · loading",
  parameters: {
    docs: {
      description: {
        story:
          "The groups request never resolves (never-resolving stub promise): the toolbar stays " +
          "mounted and the list swaps to four skeleton rows (group-performance-loading).",
      },
    },
  },
  render: () =>
    railStory(
      "loading",
      "Group performance · loading",
      "skeleton rows · request pending",
      "story-group-performance-loading-frame",
      () => <GroupPerformancePanel />,
    ),
};

export const Empty: Story = {
  name: "GroupPerformancePanel · empty (auto-collapsed)",
  parameters: {
    docs: {
      description: {
        story:
          "A successful response with zero visible groups auto-folds the rail to its 32px toggle " +
          "(the empty-rail dead-end guard). Expanding it in the app reads 'No groups found' " +
          "(group-performance-empty); the collapsed toggle is the designed landing state.",
      },
    },
  },
  render: () =>
    railStory(
      "empty",
      "Group performance · empty",
      "0 groups · auto-collapsed toggle",
      "story-group-performance-empty-frame",
      () => <GroupPerformancePanel />,
      "Empty rail folds to the toggle at left; expand in the app to read “No groups found”.",
    ),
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
    railStory(
      "error",
      "Group performance · error",
      "503 envelope · error text",
      "story-group-performance-error-frame",
      () => <GroupPerformancePanel />,
    ),
};
