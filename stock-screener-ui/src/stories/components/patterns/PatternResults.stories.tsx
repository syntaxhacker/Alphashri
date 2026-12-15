import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal, Show } from "solid-js";
import { Box, Group, SimpleGrid, Stack, Text } from "@/ui";
import { FullscreenPatternList } from "@/components/patterns/FullscreenPatternList";
import { PatternCard } from "@/components/patterns/PatternCard";
import { PatternGrid } from "@/components/patterns/PatternGrid";
import { PatternImage } from "@/components/patterns/PatternImage";
import { PatternListView } from "@/components/patterns/PatternListView";
import { PatternMiniChart } from "@/components/patterns/PatternMiniChart";
import { PatternNarrowResults } from "@/components/patterns/PatternNarrowResults";
import { PatternSymbolMatrix } from "@/components/patterns/PatternSymbolMatrix";
import { PATTERNS_EMPTY_COPY } from "@/components/patterns/patternFormat";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack, Specimen } from "../app/StoryFrame";
import {
  HIT_NIFTY_INDEX,
  HIT_NO_CHART,
  HIT_TCS_CONSOLIDATION,
  makeHit,
  STORY_HITS,
  STORY_MATRIX_ROWS,
  STORY_MATRIX_TIMEFRAMES,
} from "./fixtures";

const FIXTURE_LABEL = "frozen hits · IRCON / TCS / INFY / NIFTY · selecting a row echoes the hit";
// Inline SVG placeholder art, built at runtime so no external image is fetched.
const SVG_IMAGE =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="120"><rect width="320" height="120" fill="black"/><polyline points="10,95 90,60 170,78 250,35 310,48" fill="none" stroke="white" stroke-width="3"/></svg>',
  );

const meta: Meta = {
  title: "Patterns/Results Grid and Cards",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Pattern result surfaces: PatternGrid, PatternCard, PatternListView, PatternNarrowResults " +
          "(390px column), PatternSymbolMatrix, FullscreenPatternList, PatternMiniChart and PatternImage. " +
          "Selection callbacks write to a readout line so the specimen stays interactive without a store. " +
          "Excluded: WatchView and PatternImageManager — both fetch their own data on mount " +
          "(watch setups/payload, pattern images) and take no data props, so a story would call the " +
          "production API; their tests mock those modules instead.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const hitLabel = (hit: { symbol: string; pattern_name: string; id: number }) =>
  `${hit.symbol} · ${hit.pattern_name} (#${hit.id})`;

export const GridLoadedAndEmpty: Story = {
  render: () =>
    solidStory(() => {
      const [selected, setSelected] = createSignal("nothing selected yet");
      return (
        <DemoStack>
          <DemoPanel title="Pattern grid" detail={FIXTURE_LABEL} meta="3 hits · second card is the docked-active hit" testId="story-pattern-grid-frame">
            <Stack gap="sm">
              <Text size="xs" c="secondary" aria-live="polite">{`Selected: ${selected()}`}</Text>
              <PatternGrid
                hits={STORY_HITS.slice(0, 3)}
                activeHit={STORY_HITS[1]!}
                onSelect={(hit) => setSelected(hitLabel(hit))}
                onShowMembers={(symbol) => setSelected(`members for ${symbol}`)}
              />
            </Stack>
          </DemoPanel>
          <DemoPanel title="Pattern grid · empty" detail={FIXTURE_LABEL} meta="no hits renders the empty grid" testId="story-pattern-grid-empty-frame">
            <PatternGrid hits={[]} onSelect={(hit) => setSelected(hitLabel(hit))} />
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const CardVariants: Story = {
  render: () =>
    solidStory(() => {
      const [selected, setSelected] = createSignal("nothing selected yet");
      return (
        <DemoStack>
          <DemoPanel title="Pattern card variants" detail={FIXTURE_LABEL} meta="with candles · no chart · consolidation · index members" testId="story-pattern-card-frame">
            <Stack gap="sm">
              <Text size="xs" c="secondary" aria-live="polite">{`Selected: ${selected()}`}</Text>
              <SimpleGrid cols={2} spacing="sm">
                <PatternCard hit={STORY_HITS[0]!} onClick={(hit) => setSelected(hitLabel(hit))} />
                <PatternCard hit={HIT_NO_CHART} onClick={(hit) => setSelected(hitLabel(hit))} />
                <PatternCard hit={HIT_TCS_CONSOLIDATION} onClick={(hit) => setSelected(hitLabel(hit))} />
                <PatternCard
                  hit={HIT_NIFTY_INDEX}
                  onClick={(hit) => setSelected(hitLabel(hit))}
                  onShowMembers={(symbol) => setSelected(`members for ${symbol}`)}
                />
              </SimpleGrid>
            </Stack>
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const ListAndNarrow: Story = {
  render: () =>
    solidStory(() => {
      const [selected, setSelected] = createSignal("nothing selected yet");
      return (
        <DemoStack>
          <DemoPanel title="Pattern list view" detail={FIXTURE_LABEL} meta="dense table · INFY row is active" testId="story-pattern-list-frame">
            <Stack gap="sm">
              <Text size="xs" c="secondary" aria-live="polite">{`Selected: ${selected()}`}</Text>
              <PatternListView
                hits={STORY_HITS}
                activeHit={STORY_HITS[2]!}
                onSelect={(hit) => setSelected(hitLabel(hit))}
                onShowMembers={(symbol) => setSelected(`members for ${symbol}`)}
              />
            </Stack>
          </DemoPanel>
          <DemoPanel title="Pattern narrow results · 390px" detail="phone column · symbol, pattern, score, position and change on one row" meta={selected()} testId="story-pattern-narrow-frame">
            <Box style={{ width: "min(390px, 100%)", height: "260px", display: "flex", "flex-direction": "column" }}>
              <PatternNarrowResults hits={STORY_HITS} onSelect={(hit) => setSelected(hitLabel(hit))} />
            </Box>
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const SymbolMatrixAndFullscreenList: Story = {
  render: () =>
    solidStory(() => {
      const [selected, setSelected] = createSignal("nothing selected yet");
      const newest = STORY_HITS[1]!;
      return (
        <DemoStack>
          <DemoPanel title="Pattern symbol matrix" detail={FIXTURE_LABEL} meta="AAA across 5m/1D, BBB on 1W (no quote)" testId="story-pattern-matrix-frame">
            <Stack gap="sm">
              <Text size="xs" c="secondary" aria-live="polite">{`Selected: ${selected()}`}</Text>
              <PatternSymbolMatrix
                rows={STORY_MATRIX_ROWS}
                timeframes={STORY_MATRIX_TIMEFRAMES}
                activeSymbol="BBB"
                onSelect={(hit) => setSelected(hitLabel(hit))}
              />
            </Stack>
          </DemoPanel>
          <DemoPanel title="Symbol matrix · loading/empty" detail={FIXTURE_LABEL} meta="loading flag with no rows keeps the empty slot" testId="story-pattern-matrix-empty-frame">
            <PatternSymbolMatrix
              rows={[]}
              timeframes={STORY_MATRIX_TIMEFRAMES}
              loading
              emptyMessage={PATTERNS_EMPTY_COPY}
              onSelect={(hit) => setSelected(hitLabel(hit))}
            />
          </DemoPanel>
          <DemoPanel title="Fullscreen pattern list" detail={FIXTURE_LABEL} meta="newest hit only, active row marked" testId="story-fullscreen-list-frame">
            <Stack gap="sm">
              <Group gap="md" align="flex-start">
                <Box style={{ width: "300px" }}>
                  <FullscreenPatternList
                    hits={STORY_HITS}
                    activeKey={String(newest.id)}
                    onSelect={(hit) => setSelected(hitLabel(hit))}
                  />
                </Box>
                <Box style={{ width: "300px" }}>
                  <FullscreenPatternList hits={[]} activeKey={null} onSelect={(hit) => setSelected(hitLabel(hit))} />
                </Box>
              </Group>
              <Show when={selected() !== "nothing selected yet"}>
                <Text size="xs" c="secondary" aria-live="polite">{`Selected: ${selected()}`}</Text>
              </Show>
            </Stack>
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const MiniChartAndImage: Story = {
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel title="Pattern mini chart and image" detail={FIXTURE_LABEL} meta="ECharts minis defer until near viewport; image placeholder branches" testId="story-pattern-mini-frame">
          <Stack gap="md">
            <Specimen label="Mini chart from embedded candles" detail="Hit candles + boundary trendlines drive the compact option.">
              <Box style={{ width: "360px" }}>
                <PatternMiniChart hit={STORY_HITS[0]!} />
              </Box>
            </Specimen>
            <Specimen label="Mini chart fallback from trendlines" detail="No candles: the boundary lines (or start→end) are drawn instead.">
              <Box style={{ width: "360px" }}>
                <PatternMiniChart hit={makeHit({ id: 6, candles: undefined })} />
              </Box>
            </Specimen>
            <Specimen label="PatternImage branches">
              <Group gap="md" align="flex-start" wrap="wrap">
                <Stack gap="xs">
                  <PatternImage patternId="falling_wedge" images={{ falling_wedge: SVG_IMAGE }} height={90} />
                  <Text size="xs" c="dimmed">uploaded image</Text>
                </Stack>
                <Stack gap="xs">
                  <PatternImage patternId="falling_wedge" images={{}} height={90} />
                  <Text size="xs" c="dimmed">placeholder until an image is uploaded</Text>
                </Stack>
                <Stack gap="xs">
                  <PatternImage patternId="mystery_shape" images={{}} height={90} />
                  <Text size="xs" c="dimmed">unknown id falls back to the raw id label</Text>
                </Stack>
              </Group>
            </Specimen>
          </Stack>
        </DemoPanel>
      </DemoStack>
    )),
};
