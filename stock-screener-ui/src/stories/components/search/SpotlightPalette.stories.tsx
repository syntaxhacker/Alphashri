import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal, type JSX } from "solid-js";
import { Box, Button, Text } from "@/ui";
import * as palette from "@/ui/palette";
import { SpotlightPalette } from "@/components/search/SpotlightPalette";
import { SpotlightInput } from "@/components/search/SpotlightInput";
import { SpotlightResultList } from "@/components/search/SpotlightResultList";
import { SpotlightResultRow } from "@/components/search/SpotlightResultRow";
import type { SpotlightGroup, SpotlightIndex, SpotlightItem } from "@/components/search/spotlightTypes";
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

/**
 * P3 append (coverage audit): the palette's three parts staged on their own —
 * SpotlightInput, SpotlightResultRow and SpotlightResultList. Row fixtures
 * mirror SpotlightResultRow.test.tsx (logo stock, initials stock, ETF, sector,
 * index, theme, page, action); list groups are picked from the shared fixture
 * index under fresh item ids so no row id repeats within this story.
 */
const PARTS_STOCK_LOGO: SpotlightItem = {
  id: "stock:NSE:RELIANCE",
  kind: "stock",
  title: "Reliance Industries",
  subtitle: "RELIANCE · NSE · Energy",
  symbol: "RELIANCE",
  exchange: "NSE",
  sector: "Energy",
  logoid: "reliance-industries",
  keywords: "reliance reli industries energy",
};
const PARTS_STOCK_INITIALS: SpotlightItem = {
  id: "stock:NSE:SBIN",
  kind: "stock",
  title: "State Bank of India",
  subtitle: "NSE · Finance",
  symbol: "SBIN",
  exchange: "NSE",
  keywords: "sbin state bank finance",
};
const PARTS_ETF: SpotlightItem = {
  id: "etf:AMEX:SPY",
  kind: "etf",
  title: "SPDR S&P 500 ETF",
  subtitle: "AMEX · ETF",
  symbol: "SPY",
  exchange: "AMEX",
  keywords: "spy spdr s&p 500 etf",
};
const PARTS_SECTOR: SpotlightItem = {
  id: "sector:Energy",
  kind: "sector",
  title: "Energy",
  subtitle: "Sector",
  memberCount: 42,
  keywords: "energy sector",
};
const PARTS_INDEX: SpotlightItem = {
  id: "index:nifty500",
  kind: "index",
  title: "Nifty 500",
  subtitle: "NSE · Equity Index",
  keywords: "nifty 500 nse index",
};
const PARTS_THEME: SpotlightItem = {
  id: "theme:Artificial Intelligence",
  kind: "theme",
  title: "Artificial Intelligence",
  subtitle: "Theme",
  memberCount: 18,
  keywords: "artificial intelligence ai theme",
};
const PARTS_PAGE: SpotlightItem = {
  id: "page:/settings",
  kind: "page",
  title: "Settings",
  subtitle: "Preferences",
  path: "/settings",
  keywords: "settings preferences",
};
const PARTS_ACTION: SpotlightItem = {
  id: "action:toggle-theme",
  kind: "action",
  title: "Toggle Theme",
  actionId: "toggle-theme",
  keywords: "toggle theme dark light",
};

const ROW_SPECIMENS: { caption: string; item: SpotlightItem; active?: boolean }[] = [
  { caption: "Stock with logo · active row", item: PARTS_STOCK_LOGO, active: true },
  { caption: "Stock without logoid · initials avatar fallback", item: PARTS_STOCK_INITIALS },
  { caption: "ETF without logoid · initials avatar, no kind chip", item: PARTS_ETF },
  { caption: "Sector · mapped sector icon, Sector chip, member count", item: PARTS_SECTOR },
  { caption: "Index · mapped index icon, Index chip", item: PARTS_INDEX },
  { caption: "Theme · kind-initial glyph, Theme chip", item: PARTS_THEME },
  { caption: "Page · kind-initial glyph, Page chip", item: PARTS_PAGE },
  { caption: "Action · kind-initial glyph, no subtitle", item: PARTS_ACTION },
];

function fixtureItemById(id: string): SpotlightItem[] {
  const item = SPOTLIGHT_FIXTURE_INDEX.items.find((entry) => entry.id === id);
  return item ? [item] : [];
}

const PARTS_LIST_GROUPS: SpotlightGroup[] = [
  { kind: "stock", label: "Stocks", items: [...fixtureItemById("stock:NSE:TCS"), ...fixtureItemById("stock:NSE:HDFCBANK")] },
  { kind: "sector", label: "Sectors", items: fixtureItemById("sector:Finance") },
  { kind: "index", label: "Indices", items: fixtureItemById("index:BANKNIFTY") },
];

const PARTS_FRAME_STYLE = {
  width: "100%",
  background: palette.SURFACE,
  border: `1px solid ${palette.BORDER}`,
  "border-radius": "6px",
  padding: "16px",
} as const;

const PARTS_INNER_FRAME_STYLE = {
  border: `1px solid ${palette.BORDER}`,
  "border-radius": "4px",
  background: palette.SURFACE_ALT,
  padding: "8px 12px",
} as const;

/** The three palette parts outside the palette shell, in one framed stage. */
function SpotlightPartsStory(): JSX.Element {
  const [query, setQuery] = createSignal("");
  const [outcome, setOutcome] = createSignal("hover or pick a row below");
  const handleHover = (id: string) => setOutcome(`hover ${id}`);
  const handlePick = (item: SpotlightItem) => setOutcome(`pick ${item.title} (${item.kind})`);

  return (
    <Box data-testid="story-spotlight-parts-stage" style={PARTS_FRAME_STYLE}>
      <Box style={{ display: "flex", "flex-direction": "column", gap: "20px" }}>
        <Box style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
          <Text size="sm" fw={600}>SpotlightInput</Text>
          <Text size="xs" c="dimmed">
            Controlled combobox field: empty shows the ⌘K chip, typing swaps it for the clear
            button. The second field stages the aria wiring from SpotlightInput.test.tsx
            (aria-activedescendant, collapsed, described-by, and aria-controls omitted when
            no listbox is mounted).
          </Text>
          <Box style={PARTS_INNER_FRAME_STYLE}>
            <SpotlightInput value={query()} onInput={(value) => setQuery(value)} />
          </Box>
          <Text size="xs" c="dimmed" data-testid="story-spotlight-parts-query" aria-live="polite">
            {`Query: "${query()}"`}
          </Text>
          <Box style={PARTS_INNER_FRAME_STYLE}>
            <SpotlightInput
              value="rel"
              onInput={() => undefined}
              activeId="spotlight-option-rel"
              expanded={false}
              describedById="spotlight-live"
              controlsId={null}
            />
          </Box>
        </Box>

        <Box style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
          <Text size="sm" fw={600}>SpotlightResultRow · with and without icons</Text>
          <Text size="xs" c="dimmed">
            One row per leading-icon shape: stock logo, initials avatars, the mapped sector
            and index icons, and the kind-initial glyphs for theme/page/action. Hover and
            click report through the readout under this heading.
          </Text>
          <Text size="xs" c="dimmed" data-testid="story-spotlight-parts-outcome" aria-live="polite">
            {outcome()}
          </Text>
          <Box style={{ display: "flex", "flex-direction": "column", gap: "10px" }}>
            {ROW_SPECIMENS.map((specimen) => (
              <Box style={{ display: "flex", "flex-direction": "column", gap: "2px" }}>
                <Text size="xs" c="dimmed">{specimen.caption}</Text>
                <SpotlightResultRow
                  item={specimen.item}
                  active={specimen.active ?? false}
                  onHover={handleHover}
                  onPick={handlePick}
                />
              </Box>
            ))}
          </Box>
        </Box>

        <Box style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
          <Text size="sm" fw={600}>SpotlightResultList · grouped, Finance active</Text>
          <Text size="xs" c="dimmed">
            Labelled listbox over the fixture index (Stocks, Sectors, Indices) with the
            Finance sector row active. With an empty query and no groups this list renders
            nothing — the palette owns the empty states; a non-empty query with no groups
            keeps an empty min-height listbox (both pinned in SpotlightResultList.test.tsx).
          </Text>
          <Box style={{ ...PARTS_INNER_FRAME_STYLE, padding: "4px" }}>
            <SpotlightResultList
              groups={PARTS_LIST_GROUPS}
              activeId="sector:Finance"
              onHover={handleHover}
              onPick={handlePick}
              query="fin"
            />
          </Box>
        </Box>
      </Box>
    </Box>
  );
}

export const InputRowListParts: Story = {
  name: "SpotlightPalette · input, row and list parts",
  parameters: {
    docs: {
      description: {
        story:
          "The palette broken into its three parts (coverage-audit P3 append): SpotlightInput staged " +
          "empty (⌘K chip), typed (clear button) and with its combobox aria wiring; SpotlightResultRow " +
          "in every leading-icon shape — stock logo, initials avatars for stock/ETF, mapped sector and " +
          "index icons, kind-initial glyphs for theme/page/action — with the first row active; and " +
          "SpotlightResultList grouping fixture-index items under Stocks/Sectors/Indices with the Finance " +
          "sector active. Hover/pick and query readouts mirror the callbacks, since this Storybook has " +
          "no addon-actions.",
      },
    },
  },
  render: () => solidStory(() => <SpotlightPartsStory />),
};
