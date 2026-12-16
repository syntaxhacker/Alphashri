import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal, type JSX } from "solid-js";
import { Box, Button, Text } from "@/ui";
import * as palette from "@/ui/palette";
import { SpotlightPalette } from "@/components/search/SpotlightPalette";
import type { SpotlightIndex, SpotlightItem } from "@/components/search/spotlightTypes";
import { solidStory } from "@/stories/solidStory";
import {
  SPOTLIGHT_FIXTURE_INDEX,
  SPOTLIGHT_FIXTURE_RECENTS,
} from "./fixtures";

type PaletteArgs = {
  universe: "india" | "usa";
  withRecents: boolean;
};

const meta: Meta<PaletteArgs> = {
  title: "App/Search/SpotlightPalette",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "SpotlightPalette from src/components/search/SpotlightPalette.tsx: the command-palette " +
          "search over a SpotlightIndex (stocks, ETFs, sectors, themes, indices) with a per-universe " +
          "recent group. Props are { open, universe, index, recents?, onClose, onApply } — the query " +
          "is owned inside the palette (no initial-query prop), so these stories show the resting " +
          "empty-query state (recents first, then grouped items); typing in the canvas searches live. " +
          "Deliberately no empty-results story: a no-match query is unreachable via props, so that " +
          "state is verified interactively (type gibberish in the canvas) and in the real app. " +
          "Fixture rows carry no logoid, so stock/ETF rows prove the initials-avatar fallback. " +
          "No addon-actions in this repo's Storybook config, so onApply/onClose log to the console " +
          "and mirror into the desk readout under the palette.",
      },
    },
  },
  args: { universe: "india", withRecents: true },
  argTypes: {
    universe: {
      control: "inline-radio",
      options: ["india", "usa"],
      description: "Active market universe handed to the palette.",
    },
    withRecents: {
      control: "boolean",
      description: "Pass the fixture recents (RELIANCE, NIFTY, HDFCBANK) as the recent group.",
    },
  },
};
export default meta;
type Story = StoryObj<PaletteArgs>;

/** Dimmed fake app frame behind the palette: header chrome plus skeleton rows. */
function FakeDesk(props: { applied: string; onOpenSearch: () => void }): JSX.Element {
  return (
    <Box
      data-testid="story-spotlight-desk"
      style={{
        position: "absolute",
        inset: "12px",
        display: "flex",
        "flex-direction": "column",
        gap: "16px",
        padding: "16px",
        overflow: "hidden",
        background: palette.BG,
        border: `1px solid ${palette.BORDER}`,
        "border-radius": "6px",
      }}
    >
      <Box
        style={{
          display: "flex",
          "align-items": "center",
          "justify-content": "space-between",
          gap: "16px",
        }}
      >
        <Box style={{ display: "flex", "align-items": "center", gap: "16px" }}>
          <Text size="sm" fw={600}>Alphashri Desk</Text>
          <Text size="xs" c="dimmed">Screener</Text>
          <Text size="xs" c="dimmed">Sector</Text>
          <Text size="xs" c="dimmed">Charts</Text>
          <Text size="xs" c="dimmed">Replay</Text>
        </Box>
        <Button size="xs" variant="outline" onClick={() => props.onOpenSearch()}>
          Search ⌘K
        </Button>
      </Box>
      <Box style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
        <Box style={{ display: "flex", gap: "16px" }}>
          <Text size="xs" fw={600}>Symbol</Text>
          <Text size="xs" fw={600}>Sector</Text>
          <Text size="xs" fw={600}>Close</Text>
          <Text size="xs" fw={600}>Change %</Text>
        </Box>
        {[0, 1, 2, 3].map(() => (
          <Box
            style={{
              height: "28px",
              background: palette.SURFACE_ALT,
              border: `1px solid ${palette.BORDER}`,
              "border-radius": "4px",
            }}
          />
        ))}
      </Box>
      <Text size="xs" c="dimmed" data-testid="story-spotlight-applied">
        Applied: {props.applied}
      </Text>
    </Box>
  );
}

/**
 * 100% × 600px stage: the palette is centred in the frame when it renders
 * inline and overlays the dimmed desk when it portals/fixes (the MembersDrawer
 * story precedent). Open starts true so the capture shows the palette, not
 * its trigger; closing (Esc, backdrop, apply) reveals the desk readout, and
 * the desk Search button reopens it.
 */
function PaletteStageStory(props: {
  universe: "india" | "usa";
  index: SpotlightIndex | null;
  recents?: SpotlightItem[];
}): JSX.Element {
  const [open, setOpen] = createSignal(true);
  const [applied, setApplied] = createSignal("—");

  const handleApply = (item: SpotlightItem) => {
    console.info("[story] SpotlightPalette onApply", item);
    setApplied(`${item.symbol ?? item.title} · ${item.title} (${item.kind})`);
    setOpen(false);
  };
  const handleClose = () => {
    console.info("[story] SpotlightPalette onClose");
    setOpen(false);
  };

  return (
    <Box
      data-testid="story-spotlight-stage"
      style={{
        position: "relative",
        width: "100%",
        height: "600px",
        overflow: "hidden",
        background: palette.SURFACE,
        border: `1px solid ${palette.BORDER}`,
        "border-radius": "6px",
      }}
    >
      <FakeDesk applied={applied()} onOpenSearch={() => setOpen(true)} />
      {/* The palette portals to <body>, so this holder is only stage sizing:
          it must stay click-transparent while closed, or its empty full-width
          box blocks the desk Search button painted beneath it. */}
      <Box
        style={{
          position: "relative",
          display: "flex",
          "justify-content": "center",
          "padding-top": "48px",
          "padding-bottom": "24px",
          "pointer-events": open() ? "auto" : "none",
        }}
      >
        <SpotlightPalette
          open={open()}
          universe={props.universe}
          index={props.index}
          recents={props.recents}
          onClose={handleClose}
          onApply={handleApply}
        />
      </Box>
    </Box>
  );
}

export const PaletteOpen: Story = {
  name: "SpotlightPalette · open, empty query",
  parameters: {
    docs: {
      description: {
        story:
          "Resting state with the playground args: empty query over the fixture index — the Recent " +
          "group (RELIANCE, NIFTY, HDFCBANK) first, then Stocks, ETFs, Sectors, Themes and Indices " +
          "groups. Stock/ETF rows show the two-letter initials disc (fixtures carry no logoid) with " +
          "exchange · sector subtitles; sector items carry their member counts from the row sectors. " +
          "Flip universe/withRecents in Controls, or just type: the query is palette-owned, so typing " +
          "searches immediately. Enter applies the active row (console + desk readout), Esc/backdrop " +
          "closes, and the desk Search button reopens.",
      },
    },
  },
  render: (args) =>
    solidStory(() => (
      <PaletteStageStory
        universe={args.universe}
        index={SPOTLIGHT_FIXTURE_INDEX}
        recents={args.withRecents ? SPOTLIGHT_FIXTURE_RECENTS : undefined}
      />
    )),
};

export const PaletteUsa: Story = {
  name: "SpotlightPalette · USA universe, no recents",
  parameters: {
    docs: {
      description: {
        story:
          "The USA universe with no recents supplied (first visit for that universe): the mixed " +
          "fixture index renders unfiltered (AAPL, MSFT, NVDA, JPM stocks, SPY/QQQ ETFs, S&P 500 / " +
          "Nasdaq 100 indices all present) and the universe prop shows as the USA footer label; " +
          "per-universe recents are the caller's to scope, so none are passed here.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <PaletteStageStory universe="usa" index={SPOTLIGHT_FIXTURE_INDEX} recents={undefined} />
    )),
};

export const PaletteNoIndex: Story = {
  name: "SpotlightPalette · indexing (no index)",
  parameters: {
    docs: {
      description: {
        story:
          "index=null while the market snapshot is still building: the palette renders its " +
          "\"Indexing market…\" waiting state over the desk instead of results, so a slow snapshot " +
          "never flashes an empty result list.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <PaletteStageStory universe="india" index={null} recents={SPOTLIGHT_FIXTURE_RECENTS} />
    )),
};
