import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal, onCleanup, onMount, Show } from "solid-js";
import { Box, Text } from "@/ui";
import { ThemeBoard } from "@/components/market/ThemeBoard";
import type { SectorGroup, SectorGroupsPayload, SectorPeriod } from "@/types/sector";
import type { ThemeDetailResponse } from "@/types/rotation";
import { solidStory } from "@/stories/solidStory";
import { ChartStoryFrame, CHART_STAGE_HEIGHT, jsonResponse, stubFetchPath } from "./chartStoryFrame";
import { ChartStage } from "./ChartStage";
import { MARKET_ROWS, SNAPSHOT_LABEL } from "./market.fixtures";

const THEME_GROUPS: SectorGroup[] = [
  { name: "AI Infrastructure", change: 3.42, stock_count: 18, advances: 14, declines: 4, slug: "ai-infrastructure", near_high_pct: 44, near_low_pct: 0, median_pos_52w: 61 },
  { name: "Semiconductors", change: 2.18, stock_count: 9, advances: 7, declines: 2, slug: "semiconductors", near_high_pct: 33, near_low_pct: 11, median_pos_52w: 58 },
  { name: "Defence", change: 1.64, stock_count: 12, advances: 9, declines: 3, slug: "defence", near_high_pct: 25, near_low_pct: 8, median_pos_52w: 54 },
  { name: "Banking & Financials", change: 0.87, stock_count: 24, advances: 15, declines: 9, slug: "banking-financials", near_high_pct: 17, near_low_pct: 4, median_pos_52w: 49 },
  { name: "Unmapped Theme", change: 0.42, stock_count: 6, advances: 4, declines: 2, slug: null, near_high_pct: null, near_low_pct: null, median_pos_52w: null },
  { name: "FMCG Essentials", change: -0.32, stock_count: 15, advances: 6, declines: 9, slug: "fmcg-essentials", near_high_pct: null, near_low_pct: null, median_pos_52w: null },
  { name: "Metals & Mining", change: -1.45, stock_count: 11, advances: 3, declines: 8, slug: "metals-mining", near_high_pct: 9, near_low_pct: 18, median_pos_52w: 38 },
  { name: "EV & Auto Ancillaries", change: -2.36, stock_count: 14, advances: 4, declines: 10, slug: "ev-auto", near_high_pct: 7, near_low_pct: 29, median_pos_52w: 31 },
];

const DETAIL: ThemeDetailResponse = {
  theme: {
    slug: "ai-infrastructure",
    name: "AI Infrastructure",
    category: "Technology",
    description: "Frozen theme membership for the story fixture.",
    member_count: 5,
  },
  constituents: ["RELIANCE", "ICICIBANK", "BHARTIARTL", "TCS", "UNKNOWNCO"],
};

type Scenario = "data" | "empty" | "loading" | "error";

/** Every period the board's own control can cycle through. */
const LIVE_PERIODS: SectorPeriod[] = ["1D", "1W", "1M", "3M", "6M", "YTD", "1Y"];

/**
 * Same themes, order and counts as the frozen fixture; only `change` moves on a
 * deterministic wave, so every refetch retargets the bar springs.
 */
function liveGroups(period: SectorPeriod, call: number): SectorGroup[] {
  const phase = call * 0.8 + LIVE_PERIODS.indexOf(period) * 0.5;
  return THEME_GROUPS.map((group, index) => ({
    ...group,
    change: Number((group.change + Math.sin(phase + index * 0.7) * 2.2).toFixed(2)),
  }));
}

type GroupsFor = (period: SectorPeriod, call: number) => SectorGroup[];

/**
 * ThemeBoard owns its fetches (the test suite mocks `@/api/sector` and
 * `@/api/rotation`), so the story intercepts only those two paths at the
 * network boundary and delegates everything else. No request leaves the page.
 */
function stubThemeFetch(scenario: Scenario, groupsFor?: GroupsFor): () => void {
  let call = 0;
  const restoreGroups = stubFetchPath("/api/sector/groups", (url) => {
    if (scenario === "loading") return new Promise<Response>(() => {});
    if (scenario === "error") {
      return jsonResponse({ detail: "Theme feed unavailable in this frozen snapshot" }, 503);
    }
    const period = new URL(url, window.location.origin).searchParams.get("period") ?? "1D";
    const groups =
      scenario === "empty"
        ? []
        : groupsFor
          ? groupsFor(period as SectorPeriod, call++)
          : THEME_GROUPS;
    const payload: SectorGroupsPayload = {
      classify: "theme",
      period: period as SectorPeriod,
      market: "india",
      last_updated: "2026-11-20T10:00:00Z",
      groups,
    };
    return jsonResponse(payload);
  });
  const restoreDetail = stubFetchPath("/api/sector/themes/", () => jsonResponse(DETAIL));
  return () => {
    restoreDetail();
    restoreGroups();
  };
}

const meta: Meta = {
  title: "App/Charts/ThemeBoard",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The Market → Vis 'Themes' renderer from src/components/market/ThemeBoard.tsx: a sorted, " +
          "zero-centred diverging bar board. The board fetches its groups and (on selection) theme " +
          "detail itself, so this story stubs only those two fetch paths with frozen payloads — no " +
          "network. Click a slugged row to open its member detail beside the chart; UNKNOWNCO has no " +
          "quote in the fixture rows and renders as a muted dash tile. The slug-less row never fetches.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const themeStory = (scenario: Scenario, title: string) => {
  const restore = stubThemeFetch(scenario);
  return solidStory(() => {
    onCleanup(restore);
    const [picked, setPicked] = createSignal<string | null>(null);
    const hasRows = scenario !== "empty";
    return (
      <ChartStoryFrame title={title} detail={`${SNAPSHOT_LABEL} · stubbed /api/sector/groups + /api/sector/themes`}>
        <Show when={picked()}>
          <Text size="xs" c="dimmed">
            Selected member: {picked()}
          </Text>
        </Show>
        <ChartStage height={CHART_STAGE_HEIGHT}>
          <ThemeBoard
            rows={hasRows ? MARKET_ROWS : []}
            overallRows={hasRows ? MARKET_ROWS : []}
            currency="INR"
            onSymbolClick={setPicked}
          />
        </ChartStage>
      </ChartStoryFrame>
    );
  });
};

/** Frozen groups: diverging board; clicking a slugged row opens member detail. */
export const Populated: Story = {
  name: "Populated · diverging theme board",
  render: () => themeStory("data", "Themes · NSE snapshot"),
};

/** Groups resolve empty and no fallback rows exist, so the explicit empty state shows. */
export const Empty: Story = {
  name: "Empty · no theme groups",
  render: () => themeStory("empty", "Themes · empty"),
};

/** The groups request never settles, holding the skeleton list. */
export const Loading: Story = {
  name: "Loading · skeleton list",
  render: () => themeStory("loading", "Themes · loading"),
};

export const Error: Story = {
  name: "Error · request failed",
  render: () => themeStory("error", "Themes · error"),
};

/**
 * Motion specimen: the board mounts once and stays mounted while its own
 * period control advances, so each refetch retargets the bar springs in place
 * (a remount would repaint instantly and hide the motion). The stub returns new
 * `change` values per call; under prefers-reduced-motion the values still
 * change and ThemeBoard snaps the bars by design.
 */
export const LiveTicks: Story = {
  name: "Live · bars retarget every 1.5s",
  render: () =>
    solidStory(() => {
      const restore = stubThemeFetch("data", liveGroups);
      onCleanup(restore);
      const [picked, setPicked] = createSignal<string | null>(null);
      let host: HTMLElement | undefined;
      let periodIndex = 0;

      onMount(() => {
        const timer = window.setInterval(() => {
          const select = host?.querySelector<HTMLSelectElement>(
            '[data-testid="theme-board-period"] select',
          );
          if (!select) return;
          periodIndex = (periodIndex + 1) % LIVE_PERIODS.length;
          select.value = LIVE_PERIODS[periodIndex]!;
          // The @/ui Select listens on `input`; a real pick fires both.
          select.dispatchEvent(new Event("input", { bubbles: true }));
          select.dispatchEvent(new Event("change", { bubbles: true }));
        }, 1500);
        onCleanup(() => window.clearInterval(timer));
      });

      return (
        <ChartStoryFrame
          title="Themes · live retarget"
          detail="stubbed /api/sector/groups · fresh change values on every period switch"
        >
          <Text size="xs" c="dimmed" mb={1} data-testid="theme-board-live-hint">
            Bars retarget every 1.5 s as the period cycles 1D → 1W → 1M → 3M → 6M → YTD → 1Y ·
            under prefers-reduced-motion the values still change and the bars snap.
          </Text>
          <Show when={picked()}>
            <Text size="xs" c="dimmed">
              Selected member: {picked()}
            </Text>
          </Show>
          <Box ref={(el: HTMLElement) => (host = el)}>
            <ChartStage height={CHART_STAGE_HEIGHT}>
              <ThemeBoard
                rows={MARKET_ROWS}
                overallRows={MARKET_ROWS}
                currency="INR"
                onSymbolClick={setPicked}
              />
            </ChartStage>
          </Box>
        </ChartStoryFrame>
      );
    }),
};
