import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal, type JSX } from "solid-js";
import { Box, Button, Text } from "@/ui";
import * as palette from "@/ui/palette";
import { GlobalSpotlight } from "@/components/search/GlobalSpotlight";
import type { SpotlightIndex, SpotlightItem } from "@/components/search/spotlightTypes";
import { solidStory } from "@/stories/solidStory";
import {
  GLOBAL_SPOTLIGHT_FIXTURE_INDEX,
  GLOBAL_SPOTLIGHT_FIXTURE_INDEX_USA,
  GLOBAL_SPOTLIGHT_FIXTURE_RECENTS,
} from "./globalFixtures";

type GlobalSpotlightArgs = {
  universe: "india" | "usa";
  withRecents: boolean;
};

const meta: Meta<GlobalSpotlightArgs> = {
  title: "App/Search/GlobalSpotlight",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "GlobalSpotlight from src/components/search/GlobalSpotlight.tsx: the global command " +
          "palette over a SpotlightIndex extended with pages and actions (SPOTLIGHT_PAGES / " +
          "SPOTLIGHT_ACTIONS from globalSpotlightIndex). Props are { open, universe, index, " +
          "recents?, onClose, onNavigate(path), onOpenSymbol(item), onAction(actionId, item), " +
          "onMarketItem? } — navigation, symbol opening and actions are the caller's to wire; " +
          "this component only reports them. The query is palette-owned, so stories show the " +
          "resting empty-query state (recents, then grouped pages/actions/market items); typing " +
          "in the canvas searches live. Fixtures reuse the market spotlight rows/themes/indices " +
          "frozen at the same snapshot, with no logoid anywhere (initials-avatar fallback). " +
          "No addon-actions in this repo's Storybook config, so every callback logs to the " +
          "console and mirrors into the desk readout under the palette.",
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
      description: "Pass the global fixture recents (RELIANCE, NIFTY) as the recent group.",
    },
  },
};
export default meta;
type Story = StoryObj<GlobalSpotlightArgs>;

/** Dimmed fake app frame behind the palette: header chrome plus skeleton rows. */
function FakeDesk(props: { applied: string; onOpenSearch: () => void }): JSX.Element {
  return (
    <Box
      data-testid="story-global-spotlight-desk"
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
      <Text size="xs" c="dimmed" data-testid="story-global-spotlight-applied">
        Applied: {props.applied}
      </Text>
    </Box>
  );
}

/**
 * 100% × 600px stage: open starts true so the capture shows the palette, not
 * its trigger; every terminal callback (navigate, open-symbol, action,
 * market item) logs, mirrors into the desk readout and closes, and the desk
 * Search button reopens. The holder stays click-transparent while closed —
 * the palette portals to <body>, so without this its empty full-width box
 * blocks the desk Search button painted beneath it (SpotlightPalette story
 * verifier defect).
 */
function GlobalStageStory(props: {
  universe: "india" | "usa";
  index: SpotlightIndex | null;
  recents?: SpotlightItem[];
}): JSX.Element {
  const [open, setOpen] = createSignal(true);
  const [applied, setApplied] = createSignal("—");

  const describe = (verb: string, item: SpotlightItem) =>
    `${verb} → ${item.symbol ?? item.title} · ${item.title} (${item.kind})`;

  const handleNavigate = (path: string) => {
    console.info("[story] GlobalSpotlight onNavigate", path);
    setApplied(`navigate → ${path}`);
    setOpen(false);
  };
  const handleOpenSymbol = (item: SpotlightItem) => {
    console.info("[story] GlobalSpotlight onOpenSymbol", item);
    setApplied(describe("openSymbol", item));
    setOpen(false);
  };
  const handleAction = (actionId: string, item: SpotlightItem) => {
    console.info("[story] GlobalSpotlight onAction", actionId, item);
    setApplied(`action ${actionId} → ${item.symbol ?? item.title} · ${item.title} (${item.kind})`);
    setOpen(false);
  };
  const handleMarketItem = (item: SpotlightItem) => {
    console.info("[story] GlobalSpotlight onMarketItem", item);
    setApplied(describe("marketItem", item));
    setOpen(false);
  };
  const handleClose = () => {
    console.info("[story] GlobalSpotlight onClose");
    setOpen(false);
  };

  return (
    <Box
      data-testid="story-global-spotlight-stage"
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
        <GlobalSpotlight
          open={open()}
          universe={props.universe}
          index={props.index}
          recents={props.recents}
          onClose={handleClose}
          onNavigate={handleNavigate}
          onOpenSymbol={handleOpenSymbol}
          onAction={handleAction}
          onMarketItem={handleMarketItem}
        />
      </Box>
    </Box>
  );
}

const indexFor = (universe: "india" | "usa"): SpotlightIndex =>
  universe === "usa" ? GLOBAL_SPOTLIGHT_FIXTURE_INDEX_USA : GLOBAL_SPOTLIGHT_FIXTURE_INDEX;

export const GlobalOpen: Story = {
  name: "GlobalSpotlight · open, empty query",
  parameters: {
    docs: {
      description: {
        story:
          "Resting state with the playground args: empty query over the India fixture index — " +
          "recents first, then the global groups (pages, actions, stocks, ETFs, sectors, themes, " +
          "indices). Picking a page fires onNavigate(path), a stock/ETF onOpenSymbol(item), an " +
          "action row onAction(actionId, item) and a market row onMarketItem(item); each logs to " +
          "the console, lands in the desk readout and closes. Flip universe/withRecents in " +
          "Controls, or just type: the query is palette-owned and searches immediately. Esc/" +
          "backdrop closes, and the desk Search button reopens.",
      },
    },
  },
  render: (args) =>
    solidStory(() => (
      <GlobalStageStory
        universe={args.universe}
        index={indexFor(args.universe)}
        recents={args.withRecents ? GLOBAL_SPOTLIGHT_FIXTURE_RECENTS : undefined}
      />
    )),
};

export const GlobalUsa: Story = {
  name: "GlobalSpotlight · USA universe, no recents",
  parameters: {
    docs: {
      description: {
        story:
          "The USA universe with no recents supplied (first visit for that universe): the USA " +
          "fixture index built from the same mixed market rows, scoped to the USA by the builder " +
          "— AAPL, MSFT, NVDA, JPM stocks, SPY/QQQ ETFs and the S&P 500 / Nasdaq 100 indices — " +
          "under the same global pages/actions groups. Proves the universe prop and the " +
          "per-universe index build together.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <GlobalStageStory
        universe="usa"
        index={GLOBAL_SPOTLIGHT_FIXTURE_INDEX_USA}
        recents={undefined}
      />
    )),
};

export const GlobalIndexing: Story = {
  name: "GlobalSpotlight · indexing (no index)",
  parameters: {
    docs: {
      description: {
        story:
          "index=null while the global index is still building: the palette renders its waiting " +
          "state over the desk instead of results, so a slow snapshot never flashes an empty " +
          "result list.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <GlobalStageStory
        universe="india"
        index={null}
        recents={GLOBAL_SPOTLIGHT_FIXTURE_RECENTS}
      />
    )),
};
