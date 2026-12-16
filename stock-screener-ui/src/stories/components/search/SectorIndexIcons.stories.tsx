import type { Meta, StoryObj } from "@storybook/html-vite";
import type { JSX } from "solid-js";
import { Box, Group, SimpleGrid, Stack, Text } from "@/ui";
import * as palette from "@/ui/palette";
import { SectorIcon } from "@/components/search/SectorIcon";
import { resolveSectorIconKey } from "@/components/search/sectorIcons";
import { IndexIcon } from "@/components/search/IndexIcon";
import { resolveIndexIconKey } from "@/components/search/indexIcons";
import { SectorIndexIcon, type SectorIndexIconProps } from "@/components/search/SectorIndexIcon";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";
import { SPOTLIGHT_FIXTURE_ROWS } from "./fixtures";

/**
 * Realistic sector list: the TradingView-style sector taxonomy the market
 * fixtures already use (derived from their rows, so the gallery can never
 * drift from the palette fixtures) plus the remaining NSE taxonomy names.
 */
const SECTOR_NAMES: string[] = [
  ...new Set([
    "Finance",
    "Technology Services",
    "Electronic Technology",
    "Health Technology",
    "Energy Minerals",
    "Non-Energy Minerals",
    "Consumer Durables",
    "Retail Trade",
    "Transportation",
    "Utilities",
    "Producer Manufacturing",
    "Process Industries",
    "Miscellaneous",
    ...SPOTLIGHT_FIXTURE_ROWS.flatMap((row) => (row.sector ? [row.sector] : [])),
  ]),
];

/** Hand list spanning NSE/BSE headline indices and the US trio, ids as given. */
const INDEX_DEFS: { id: string; title: string }[] = [
  { id: "NIFTY", title: "NIFTY 50" },
  { id: "BANKNIFTY", title: "NIFTY Bank" },
  { id: "FINNIFTY", title: "NIFTY Financial Services" },
  { id: "MIDCPNIFTY", title: "NIFTY Midcap 100" },
  { id: "NIFTY500", title: "NIFTY 500" },
  { id: "SENSEX", title: "S&P BSE Sensex" },
  { id: "INDIAVIX", title: "India VIX" },
  { id: "sp500", title: "S&P 500" },
  { id: "nasdaq100", title: "Nasdaq 100" },
  { id: "dow30", title: "Dow Jones Industrial Average" },
];

const SIZES = [12, 16, 20, 24] as const;

const meta: Meta = {
  title: "App/Search/SectorIndexIcons",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Gallery for the spotlight taxonomy glyphs: SectorIcon (src/components/search/" +
          "SectorIcon.tsx, sector name in, resolved iconKey out via resolveSectorIconKey) and " +
          "IndexIcon (indexId + title in, resolveIndexIconKey). These are the leading glyphs " +
          "sector/theme/index rows carry in the spotlight palette, so the gallery proves the " +
          "name→key mapping and legibility at palette sizes before any palette integration. " +
          "Sector names are the fixture taxonomy (derived from SPOTLIGHT_FIXTURE_ROWS) extended " +
          "with the remaining NSE sector names; every cell labels the key its resolver returned.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

/** One gallery cell: glyph, display name, and the resolver key behind it. */
function GalleryCell(props: {
  testId: string;
  icon: JSX.Element;
  name: string;
  iconKey: string;
}): JSX.Element {
  return (
    <Stack gap="xs" align="flex-start" data-testid={props.testId}>
      {props.icon}
      <Text size="xs">{props.name}</Text>
      <Text size="xs" c="dimmed">{props.iconKey}</Text>
    </Stack>
  );
}

export const SectorGrid: Story = {
  name: "SectorIcon · all sectors",
  parameters: {
    docs: {
      description: {
        story:
          "Every sector name in the fixture taxonomy plus the remaining NSE names, each at the " +
          "20px palette size with its resolved iconKey labelled beneath. Repeated keys are the " +
          "mapping grouping neighbouring sectors onto one glyph; a key that reads as a fallback " +
          "marks a name the registry does not know yet.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Sector icons · size 20" testId="story-sector-icons-frame">
          <SimpleGrid cols={4} spacing="sm">
            {SECTOR_NAMES.map((sector) => (
              <GalleryCell
                testId={`story-sector-cell-${sector.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`}
                icon={<SectorIcon sector={sector} size={20} />}
                name={sector}
                iconKey={resolveSectorIconKey(sector) ?? "—"}
              />
            ))}
          </SimpleGrid>
        </DemoPanel>
      </DemoStack>
    )),
};

export const IndexGrid: Story = {
  name: "IndexIcon · all indices",
  parameters: {
    docs: {
      description: {
        story:
          "Ten index defs (NSE/BSE headline indices plus the US trio, ids exactly as the " +
          "spotlight index registry spells them) at 20px, each labelled with its title and the " +
          "key resolveIndexIconKey returned for its id.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Index icons · size 20" testId="story-index-icons-frame">
          <SimpleGrid cols={4} spacing="sm">
            {INDEX_DEFS.map((def) => (
              <GalleryCell
                testId={`story-index-cell-${def.id.toLowerCase()}`}
                icon={<IndexIcon indexId={def.id} title={def.title} size={20} />}
                name={def.title}
                iconKey={resolveIndexIconKey(def.id) ?? "—"}
              />
            ))}
          </SimpleGrid>
        </DemoPanel>
      </DemoStack>
    )),
};

export const Sizes: Story = {
  name: "SectorIcon + IndexIcon · sizes 12/16/20/24",
  parameters: {
    docs: {
      description: {
        story:
          "Legibility ramp: Finance and NIFTY at 12/16/20/24px. 20px is the palette row size " +
          "the grids above use; 12–16px shows where the glyph detail collapses, which is the " +
          "floor the dense tables could ever ask for.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Sector icons · sizes" testId="story-sector-icon-sizes-frame">
          <Group gap="lg" align="center" wrap="wrap">
            {SIZES.map((size) => (
              <Stack gap="xs" align="center">
                <SectorIcon sector="Finance" size={size} />
                <Text size="xs" c="dimmed">{`${size}px`}</Text>
              </Stack>
            ))}
          </Group>
        </DemoPanel>
        <DemoPanel title="Index icons · sizes" testId="story-index-icon-sizes-frame">
          <Group gap="lg" align="center" wrap="wrap">
            {SIZES.map((size) => (
              <Stack gap="xs" align="center">
                <IndexIcon indexId="NIFTY" title="NIFTY 50" size={size} />
                <Text size="xs" c="dimmed">{`${size}px`}</Text>
              </Stack>
            ))}
          </Group>
        </DemoPanel>
      </DemoStack>
    )),
};

/** One fake palette row: glyph, title/subtitle, kind chip — ResultRow layout, static. */
function PaletteRow(props: {
  active?: boolean;
  icon: JSX.Element;
  title: string;
  subtitle: string;
  chip: string;
}): JSX.Element {
  return (
    <div
      class={`flex w-full min-w-0 items-center gap-2 border-l-2 px-2 py-1.5 ${
        props.active
          ? "border-fin-primary bg-fin-surface-alt"
          : "border-transparent bg-transparent"
      }`}
    >
      {props.icon}
      <div class="min-w-0 flex-1">
        <div class="truncate text-ui-body font-medium text-fin-text">{props.title}</div>
        <div class="truncate text-ui-micro text-fin-text-muted">{props.subtitle}</div>
      </div>
      <span class="inline-flex shrink-0 items-center rounded-fin border border-fin-border bg-fin-surface-alt px-1.5 py-0.5 text-ui-micro uppercase text-fin-text-muted">
        {props.chip}
      </span>
    </div>
  );
}

export const InPaletteContext: Story = {
  name: "Sector/Index icons · in palette rows",
  parameters: {
    docs: {
      description: {
        story:
          "The glyphs at work: a static mini palette (search field stub, four rows, footer) " +
          "where the active sector row and the index rows lead with their 20px taxonomy icons " +
          "instead of the kind-initial tile, beside the same kind chips the real result rows " +
          "carry. Proves optical alignment against 12px row text before integration.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={520}>
        <DemoPanel title="Mini palette · icon rows" testId="story-icon-palette-frame">
          <Box
            style={{
              background: palette.SURFACE,
              border: `1px solid ${palette.BORDER}`,
              "border-radius": "6px",
              overflow: "hidden",
            }}
          >
            <Box
              style={{
                padding: "8px 12px",
                "border-bottom": `1px solid ${palette.BORDER}`,
              }}
            >
              <Text size="sm" c="dimmed">Search stocks, sectors, themes, indices…</Text>
            </Box>
            <PaletteRow
              active
              icon={<SectorIcon sector="Finance" size={20} />}
              title="Finance"
              subtitle="4 stocks"
              chip="Sector"
            />
            <PaletteRow
              icon={<SectorIcon sector="Technology Services" size={20} />}
              title="Technology Services"
              subtitle="4 stocks"
              chip="Sector"
            />
            <PaletteRow
              icon={<IndexIcon indexId="NIFTY" title="NIFTY 50" size={20} />}
              title="NIFTY 50"
              subtitle="50 members"
              chip="Index"
            />
            <PaletteRow
              icon={<IndexIcon indexId="sp500" title="S&P 500" size={20} />}
              title="S&P 500"
              subtitle="503 members"
              chip="Index"
            />
            <Box
              style={{
                padding: "6px 12px",
                "border-top": `1px solid ${palette.BORDER}`,
              }}
            >
              <Text size="xs" c="dimmed">↑↓ navigate · ↵ apply · esc close</Text>
            </Box>
          </Box>
        </DemoPanel>
      </DemoStack>
    )),
};

/**
 * P3 append (coverage audit): SectorIndexIcon, the kind dispatcher in front of
 * the two galleries above. Cases mirror SectorIndexIcon.test.tsx — sector and
 * index dispatch (including null pass-through), the theme "T" glyph with and
 * without a size, and the kinds that render nothing.
 */
export const Dispatcher: Story = {
  name: "SectorIndexIcon · kind dispatcher",
  parameters: {
    docs: {
      description: {
        story:
          "SectorIndexIcon (src/components/search/SectorIndexIcon.tsx) routes by kind: sector → " +
          "SectorIcon, index → IndexIcon, theme → the kind-initial \"T\" tile. Null sector/indexId " +
          "pass through verbatim so the sibling's title fallback still resolves. Stock, ETF, page " +
          "and action kinds render nothing here (their rows render their own leading glyph), as " +
          "does an unknown kind — the second panel stages those empty slots, captioned.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="SectorIndexIcon · sector, index and theme" testId="story-sector-index-dispatcher-frame">
          <Group gap="lg" align="flex-start" wrap="wrap">
            <GalleryCell
              testId="story-dispatcher-sector"
              icon={<SectorIndexIcon kind="sector" sector="Finance" size={20} />}
              name="sector · Finance"
              iconKey="→ SectorIcon"
            />
            <GalleryCell
              testId="story-dispatcher-sector-null"
              icon={<SectorIndexIcon kind="sector" sector={null} size={20} />}
              name="sector · null"
              iconKey="→ SectorIcon fallback"
            />
            <GalleryCell
              testId="story-dispatcher-index"
              icon={<SectorIndexIcon kind="index" indexId="NIFTY" title="NIFTY 50" size={20} />}
              name="index · NIFTY 50"
              iconKey="→ IndexIcon"
            />
            <GalleryCell
              testId="story-dispatcher-index-null"
              icon={<SectorIndexIcon kind="index" indexId={null} title="NIFTY 50" size={20} />}
              name="index · null id"
              iconKey="→ IndexIcon title fallback"
            />
            <GalleryCell
              testId="story-dispatcher-theme"
              icon={<SectorIndexIcon kind="theme" title="Private Banks" />}
              name="theme · default size"
              iconKey="T glyph · h-6 w-6"
            />
            <GalleryCell
              testId="story-dispatcher-theme-sized"
              icon={<SectorIndexIcon kind="theme" title="Private Banks" size={40} />}
              name="theme · size 40"
              iconKey="T glyph · 40px inline"
            />
          </Group>
        </DemoPanel>
        <DemoPanel title="SectorIndexIcon · kinds that render nothing" testId="story-sector-index-nothing-frame">
          <Stack gap="md">
            <Group gap="lg" align="flex-start" wrap="wrap">
              <GalleryCell
                testId="story-dispatcher-stock"
                icon={<SectorIndexIcon kind="stock" sector="Finance" indexId="NIFTY" title="NIFTY 50" size={20} />}
                name="stock"
                iconKey="renders nothing"
              />
              <GalleryCell
                testId="story-dispatcher-etf"
                icon={<SectorIndexIcon kind="etf" sector="Finance" indexId="NIFTY" title="NIFTY 50" size={20} />}
                name="etf"
                iconKey="renders nothing"
              />
              <GalleryCell
                testId="story-dispatcher-page"
                icon={<SectorIndexIcon kind="page" sector="Finance" indexId="NIFTY" title="NIFTY 50" size={20} />}
                name="page"
                iconKey="renders nothing"
              />
              <GalleryCell
                testId="story-dispatcher-action"
                icon={<SectorIndexIcon kind="action" sector="Finance" indexId="NIFTY" title="NIFTY 50" size={20} />}
                name="action"
                iconKey="renders nothing"
              />
              <GalleryCell
                testId="story-dispatcher-unknown"
                icon={<SectorIndexIcon kind={"bogus" as SectorIndexIconProps["kind"]} sector="Finance" title="NIFTY 50" size={20} />}
                name="unknown kind"
                iconKey="renders nothing"
              />
            </Group>
            <Text size="xs" c="dimmed">
              Stock/ETF rows lead with their logo or initials avatar and page/action rows with
              their kind glyph in SpotlightResultRow, so the dispatcher stays empty for them by
              contract (SectorIndexIcon.test.tsx).
            </Text>
          </Stack>
        </DemoPanel>
      </DemoStack>
    )),
};
