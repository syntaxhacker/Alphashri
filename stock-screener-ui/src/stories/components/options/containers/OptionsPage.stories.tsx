import type { Meta, StoryObj } from "@storybook/html-vite";
import { UIProvider } from "@/ui";
import { OptionsPage } from "@/components/options/OptionsPage";
import type { OptionsFilters } from "@/state/optionsStore";
import { solidStory } from "@/stories/solidStory";
import { DemoStack, Specimen } from "../../app/StoryFrame";

const meta: Meta = {
  title: "Options/Containers/OptionsPage",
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

export const PositionsTab: Story = {
  name: "Positions tab (prop-driven body)",
  render: () =>
    solidStory(() => (
      <UIProvider>
        <DemoStack width={1180}>
          <Specimen
            label="OptionsPage · positions tab"
            detail="Frozen positions; nav + chain-controls band are OptionsPage's own chrome. Other tabs excluded — see component docs"
          >
            <OptionsPage
              activeTab="positions"
              setActiveTab={() => undefined}
              selectedUnderlying="NIFTY"
              selectedExpiry="2026-05-26"
              loading={false}
              error={null}
              filters={filters}
              spotPrice={25_750}
              setUnderlying={() => undefined}
              setExpiry={() => undefined}
              setFilters={() => undefined}
              refreshChain={() => undefined}
              availableUnderlyings={["NIFTY", "BANKNIFTY", "FINNIFTY"]}
              availableExpiries={["2026-05-26", "2026-06-02"]}
              strikeMatrix={[]}
              positions={positions}
              timestamp="2026-05-21T10:30:00+05:30"
              summary={{ pcr: 1.05, max_pain: 25_700, expected_move: null, total_ce_oi: 0, total_pe_oi: 0 }}
            />
          </Specimen>
        </DemoStack>
      </UIProvider>
    )),
};
