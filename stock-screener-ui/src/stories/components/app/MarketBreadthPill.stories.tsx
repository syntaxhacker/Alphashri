import type { Meta, StoryObj } from "@storybook/html-vite";
import { onCleanup } from "solid-js";
import { Group, Stack, Text } from "@/ui";
import { writeCachedMarketSnapshot } from "@/api/marketScreener";
import {
  MarketBreadthPill,
  breadthPillFromCounts,
  formatBreadthPillTitle,
} from "@/components/common/MarketBreadthPill";
import type { MarketRow, MarketSnapshot } from "@/types/marketScreener";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack, Specimen } from "./StoryFrame";

/**
 * Paint-cache key built in src/api/marketScreener.ts
 * (`MARKET_SNAPSHOT_CACHE_PREFIX + universe`); the builder is not exported, and
 * the story only needs the previous value to restore on cleanup.
 */
const PAINT_CACHE_KEY = "alphashri.market_snapshot.v1.all_equity";

/** Test fixture instant (MarketBreadthPill.test.tsx): title reads "updated 09:41:07". */
const PILL_AS_OF = "2026-12-10T09:41:07+05:30";

function seededRow(change: number | null, etf = false): MarketRow {
  return { symbol: "X", change, etf } as unknown as MarketRow;
}

/**
 * Row-fallback fixture from MarketBreadthPill.test.tsx: 62 advancing and 38
 * declining eligible rows, plus flat, missing-change and ETF rows the pill
 * must exclude — the same 62% the server-aggregate case renders. The paint
 * cache drops aggregates by design, so breadth arrives through these rows.
 */
function seededSnapshot(): MarketSnapshot {
  const rows: MarketRow[] = [
    ...Array.from({ length: 62 }, () => seededRow(1.5)),
    ...Array.from({ length: 38 }, () => seededRow(-0.5)),
    ...Array.from({ length: 10 }, () => seededRow(0)),
    ...Array.from({ length: 5 }, () => seededRow(null)),
    ...Array.from({ length: 3 }, () => seededRow(2, true)),
  ];
  return {
    asOf: PILL_AS_OF,
    universe: "all_equity",
    total: rows.length,
    updateMode: "streaming",
    rows,
    aggregates: null,
  };
}

/** Band boundaries from MarketBreadthPill.test.tsx: >55 positive, 45-55 muted, <45 negative. */
const BAND_CASES: { advances: number; declines: number }[] = [
  { advances: 62, declines: 38 },
  { advances: 56, declines: 44 },
  { advances: 55, declines: 45 },
  { advances: 45, declines: 55 },
  { advances: 44, declines: 56 },
  { advances: 0, declines: 0 },
];

const meta: Meta = {
  title: "App/Components/MarketBreadthPill",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "MarketBreadthPill from src/components/common/MarketBreadthPill.tsx: the compact header pill " +
          "showing the advancing share of the all_equity snapshot. It owns no props beyond a test id — " +
          "on mount it acquires the shared market snapshot hub and renders nothing until a usable " +
          "snapshot exists — so this story seeds the hub's own sessionStorage paint cache with the " +
          "MarketBreadthPill.test.tsx row-fallback fixture (62 advancing / 38 declining eligible rows) " +
          "and restores the previous cache entry on cleanup; the pill then paints through the real " +
          "hub → snapshot → breadthPillFromSnapshot path. The hub's background fetch still runs: in the " +
          "static catalog it fails and the fixture stays, while a Storybook dev server backed by a live " +
          "API may replace the share with live data. The SidebarHeader host that renders the pill in the " +
          "app is not staged here (docs/COMPONENT_AUDIT_EXCEPTIONS.md).",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const SeededPillAndBands: Story = {
  name: "MarketBreadthPill · seeded paint cache and bands",
  parameters: {
    docs: {
      description: {
        story:
          "The real pill painted from the seeded snapshot cache (62% advancing, positive band, title " +
          "\"Market breadth: 62 advancing of 100 · updated 09:41:07\"), followed by the band table the " +
          "single live pill cannot show at once — every readout below is derived live from the module's " +
          "own breadthPillFromCounts/formatBreadthPillTitle helpers at the test boundaries (56 positive, " +
          "55 and 45 muted, 44 negative, 0/0 null and therefore hidden).",
      },
    },
  },
  render: () =>
    solidStory(() => {
      let previous: string | null = null;
      try {
        previous = sessionStorage.getItem(PAINT_CACHE_KEY);
        writeCachedMarketSnapshot("all_equity", seededSnapshot());
      } catch {
        // Storage unavailable: the pill simply stays hidden, as on a first load.
      }
      onCleanup(() => {
        try {
          if (previous === null) {
            sessionStorage.removeItem(PAINT_CACHE_KEY);
          } else {
            sessionStorage.setItem(PAINT_CACHE_KEY, previous);
          }
        } catch {
          // Storage went away mid-story; nothing to restore.
        }
      });
      return (
        <DemoStack width={880}>
          <DemoPanel
            title="MarketBreadthPill"
            detail="seeded paint cache · MarketBreadthPill.test.tsx row-fallback fixture"
            meta="62 advancing / 38 declining eligible rows · flat, missing-change and ETF rows excluded"
            testId="story-market-breadth-pill-frame"
          >
            <Stack gap="md">
              <Specimen label="Real MarketBreadthPill, painted from the seeded all_equity snapshot cache">
                <Stack gap="xs">
                  <Text size="xs" c="dimmed">
                    Real pill below. Without the seed it renders nothing in this static catalog — that
                    empty state is its first-load contract, pinned in MarketBreadthPill.test.tsx.
                  </Text>
                  <Group gap="md" align="center">
                    <MarketBreadthPill testId="story-market-breadth-pill" />
                  </Group>
                </Stack>
              </Specimen>
              <Specimen label="Band and title readouts from breadthPillFromCounts + formatBreadthPillTitle">
                <Stack gap="xs">
                  {BAND_CASES.map((counts) => {
                    const data = breadthPillFromCounts(counts.advances, counts.declines);
                    return (
                      <Text size="xs">
                        {data
                          ? `${counts.advances} advancing / ${counts.declines} declining → ${data.pct}% advancing · band ${data.band} · "${formatBreadthPillTitle(data, PILL_AS_OF)}"`
                          : `${counts.advances} advancing / ${counts.declines} declining → null · pill renders nothing`}
                      </Text>
                    );
                  })}
                </Stack>
              </Specimen>
            </Stack>
          </DemoPanel>
        </DemoStack>
      );
    }),
};
