import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal, onCleanup, Show } from "solid-js";
import { Text } from "@/ui";
import { ThemeBoard } from "@/components/market/ThemeBoard";
import type { SectorGroup, SectorGroupsPayload, SectorPeriod } from "@/types/sector";
import type { ThemeDetailResponse } from "@/types/rotation";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";
import { ChartStage } from "./ChartStage";
import { MARKET_ROWS, SNAPSHOT_LABEL } from "./market.fixtures";

type ThemeScenario = "data" | "empty" | "loading" | "error";
type ThemeArgs = { scenario: ThemeScenario };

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

const jsonResponse = (body: unknown, status = 200): Response =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

/**
 * ThemeBoard owns its fetches (the test suite mocks `@/api/sector` and
 * `@/api/rotation`), so the story intercepts only those two paths at the
 * network boundary and delegates everything else. No request leaves the page.
 */
function stubThemeFetch(scenario: ThemeScenario): () => void {
  const original = window.fetch;
  const stub: typeof fetch = (input, init) => {
    const url =
      typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    if (url.includes("/api/sector/groups")) {
      if (scenario === "loading") return new Promise<Response>(() => {});
      if (scenario === "error") {
        return Promise.resolve(jsonResponse({ detail: "Theme feed unavailable in this frozen snapshot" }, 503));
      }
      const period = new URL(url, window.location.origin).searchParams.get("period") ?? "1D";
      const payload: SectorGroupsPayload = {
        classify: "theme",
        period: period as SectorPeriod,
        market: "india",
        last_updated: "2026-11-20T10:00:00Z",
        groups: scenario === "empty" ? [] : THEME_GROUPS,
      };
      return Promise.resolve(jsonResponse(payload));
    }
    if (url.includes("/api/sector/themes/")) return Promise.resolve(jsonResponse(DETAIL));
    return original(input, init);
  };
  window.fetch = stub;
  return () => {
    window.fetch = original;
  };
}

const meta: Meta<ThemeArgs> = {
  title: "App/Components/ThemeBoard",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The Market → Vis 'Themes' renderer from src/components/market/ThemeBoard.tsx: a sorted, " +
          "zero-centred diverging bar board. The board fetches its groups and (on selection) theme " +
          "detail itself, so this story stubs only those two fetch paths with frozen payloads — no " +
          "network. Click a slugged row to open its member detail beside the chart; UNKNOWNCO has no " +
          "quote in the fixture rows and lands on the muted no-quote line. The slug-less row never fetches.",
      },
    },
  },
  args: { scenario: "data" },
  argTypes: {
    scenario: {
      control: "inline-radio",
      options: ["data", "empty", "loading", "error"],
      description: "Frozen groups payload, or the empty / loading / error state.",
    },
  },
};
export default meta;
type Story = StoryObj<ThemeArgs>;

const themeStory = (args: ThemeArgs) => {
  const restore = stubThemeFetch(args.scenario);
  return solidStory(() => {
    onCleanup(restore);
    const [picked, setPicked] = createSignal<string | null>(null);
    const hasRows = args.scenario !== "empty";
    return (
      <DemoStack width={1024}>
        <DemoPanel
          title="Themes · NSE snapshot"
          detail={SNAPSHOT_LABEL}
          meta="stubbed /api/sector/groups + /api/sector/themes · click a row for members"
          testId="story-theme-board-frame"
        >
          <Show when={picked()}>
            <Text size="xs" c="dimmed">Selected member: {picked()}</Text>
          </Show>
          <ChartStage height={560}>
            <ThemeBoard
              rows={hasRows ? MARKET_ROWS : []}
              overallRows={hasRows ? MARKET_ROWS : []}
              currency="INR"
              onSymbolClick={setPicked}
            />
          </ChartStage>
        </DemoPanel>
      </DemoStack>
    );
  });
};

export const Playground: Story = {
  render: (args) => themeStory(args),
};

/** Groups resolve empty and no fallback rows exist, so the explicit empty state shows. */
export const Empty: Story = {
  render: (args) => themeStory({ ...args, scenario: "empty" }),
};

/** The groups request never settles, holding the skeleton list. */
export const Loading: Story = {
  render: (args) => themeStory({ ...args, scenario: "loading" }),
};

export const Error: Story = {
  render: (args) => themeStory({ ...args, scenario: "error" }),
};
