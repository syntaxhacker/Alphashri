import type { Meta, StoryObj } from "@storybook/html-vite";
import { UIProvider } from "@/ui";
import { OptionsPage } from "@/components/options/OptionsPage";
import type { OptionsFilters } from "@/state/optionsStore";
import { solidStory } from "@/stories/solidStory";
import { DemoStack, Specimen } from "../../app/StoryFrame";

const meta: Meta = {
  title: "App/Options/Containers/OptionsPage",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Legacy /options page chrome: nav bar, chain-controls band and the active tab body. " +
          "Only the Positions tab is staged here because it is the one tab whose body " +
          "(PositionsPanel) is purely prop-driven. The other tabs are not staged: Chain mounts " +
          "OptionChainPanel, which polls refreshChain every CHAIN_POLL_INTERVAL_MS, renders " +
          "LiveSpotChart (fetch spot-history) and needs a frozen strikeMatrix; Premium mounts " +
          "PremiumTrackerPanel (fetchPremiumTracker on mount + localStorage diary writes); " +
          "Positioning mounts PositioningPanel (getPositioning on mount); Simulator is its own " +
          "panel story. Tab switching is therefore not wired in this specimen (no-op setters) — " +
          "OptionsPage.test.tsx mocks those child panels at the vitest boundary, which Storybook cannot do.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const filters: OptionsFilters = {
  strikeRange: [24_000, 26_000],
  optionType: "BOTH",
  moneyness: "ALL",
  sortBy: "strike_price",
  sortOrder: "asc",
};

const positions = [
  {
    instrument_key: "NSE_FO|NIFTY25MAY25800CE",
    trading_symbol: "NIFTY25800CE",
    option_type: "CE",
    strike_price: 25_800,
    quantity: 75,
    average_price: 120.5,
    current_price: 132.25,
    pnl: 881.25,
  },
  {
    instrument_key: "NSE_FO|NIFTY25MAY25700PE",
    trading_symbol: "NIFTY25700PE",
    option_type: "PE",
    strike_price: 25_700,
    quantity: 75,
    average_price: 98,
    current_price: 91.4,
    pnl: -495,
  },
];

function renderPage(overrides: {
  positions?: typeof positions;
  loading?: boolean;
  error?: string | null;
  positionsError?: string | null;
}) {
  return solidStory(() => (
    <UIProvider>
      <DemoStack width={1280}>
        <Specimen
          label="OptionsPage · positions tab"
          detail="Frozen positions; nav + chain-controls band are OptionsPage's own chrome. Other tabs excluded — see component docs"
        >
          <OptionsPage
            activeTab="positions"
            setActiveTab={() => undefined}
            selectedUnderlying="NIFTY"
            selectedExpiry="2026-05-26"
            loading={overrides.loading ?? false}
            error={overrides.error ?? null}
            filters={filters}
            spotPrice={25_750}
            setUnderlying={() => undefined}
            setExpiry={() => undefined}
            setFilters={() => undefined}
            refreshChain={() => undefined}
            availableUnderlyings={["NIFTY", "BANKNIFTY", "FINNIFTY"]}
            availableExpiries={["2026-05-26", "2026-06-02"]}
            strikeMatrix={[]}
            positions={overrides.positions ?? positions}
            positionsError={overrides.positionsError ?? null}
            timestamp="2026-05-21T10:30:00+05:30"
            summary={{ pcr: 1.05, max_pain: 25_700, expected_move: null, total_ce_oi: 0, total_pe_oi: 0 }}
          />
        </Specimen>
      </DemoStack>
    </UIProvider>
  ));
}

export const PositionsTab: Story = {
  name: "OptionsPage · positions tab (full width)",
  parameters: {
    docs: {
      description: {
        story:
          "The one prop-driven tab body at full page width: nav + chain-controls band chrome over the frozen two-leg book (25,800 CE +₹881.25, 25,700 PE −₹495).",
      },
    },
  },
  render: () => renderPage({}),
};

export const PositionsLoading: Story = {
  name: "OptionsPage · positions loading",
  parameters: {
    docs: {
      description: {
        story: "loading with no positions yet: the refresh control disables and the positions body shows its loading slot.",
      },
    },
  },
  render: () => renderPage({ positions: [], loading: true }),
};

export const PositionsEmpty: Story = {
  name: "OptionsPage · positions empty",
  parameters: {
    docs: {
      description: {
        story: "A loaded, empty broker book: the positions empty state inside the page chrome.",
      },
    },
  },
  render: () => renderPage({ positions: [] }),
};

export const PositionsError: Story = {
  name: "OptionsPage · positions error",
  parameters: {
    docs: {
      description: {
        story: "positionsError set (broker session expired): the error state replaces the positions table, page chrome stays.",
      },
    },
  },
  render: () =>
    renderPage({ positions: [], positionsError: "Broker session expired — reconnect in Settings." }),
};
