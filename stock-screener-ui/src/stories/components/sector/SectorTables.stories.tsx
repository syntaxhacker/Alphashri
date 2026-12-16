import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Text } from "@/ui";
import { SectorTable } from "@/components/sector/SectorTable";
import { SectorAlertsList } from "@/components/sector/SectorAlertsList";
import { IntervalMoversTable } from "@/components/sector/IntervalMoversTable";
import { CompactToggle } from "@/components/sector/CompactToggle";
import { SectorSectionNav, type SectorSectionId } from "@/components/sector/SectorSectionNav";
import { solidStory } from "@/stories/solidStory";
import { NarrowSpecimen, SectorFrame, SectorSection } from "./SectorFrame";
import { INTERVAL_MOVERS, SECTOR_ALERTS, SECTOR_ITEMS, SECTOR_SNAPSHOT_LABEL } from "./fixtures";

const meta: Meta = {
  title: "App/Sector/SectorTables",
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen",
    docs: {
      description: {
        component:
          "Sector page list surfaces from src/components/sector at full page width (1600px " +
          "specimen): SectorTable, SectorAlertsList, IntervalMoversTable, plus the shared " +
          "CompactToggle and the SectorSectionNav section links. Symbol clicks are routed to a " +
          "story-local readout instead of the app dock, so no story navigates. All rows are frozen " +
          "fixture data from the one snapshot.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const SectorTableLoaded: Story = {
  name: "SectorTable · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "Full-width table: strength badges follow ADX (Strong above 25, Weak below 15), the " +
          "movement bar is centred on zero change, and top movers render as symbol buttons that " +
          "report to the readout below.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [last, setLast] = createSignal("—");
      return (
        <SectorFrame testId="story-sector-table-frame">
          <SectorSection title="Sector table" detail={SECTOR_SNAPSHOT_LABEL} badge={SECTOR_ITEMS.length} testId="story-sector-table-section">
            <SectorTable sectors={SECTOR_ITEMS} onSymbolClick={(symbol) => setLast(symbol)} />
            <Text size="xs" c="dimmed" data-testid="story-sector-table-last-symbol">
              Last symbol: {last()}
            </Text>
          </SectorSection>
        </SectorFrame>
      );
    }),
};

export const SectorTableEmpty: Story = {
  name: "SectorTable · empty",
  parameters: {
    docs: {
      description: { story: "No sector rows renders the explicit No sector data available state at page width." },
    },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame testId="story-sector-table-empty-frame">
        <SectorSection title="Sector table" detail="empty · no rows" testId="story-sector-table-empty-section">
          <SectorTable sectors={[]} />
        </SectorSection>
      </SectorFrame>
    )),
};

export const SectorTableNarrow390: Story = {
  name: "SectorTable · narrow 390",
  parameters: {
    docs: {
      description: {
        story:
          "Deliberate 390px specimen inside the full-width frame: the 760px-minimum table scrolls " +
          "inside its panel instead of widening the canvas; the sector column stays pinned by the " +
          "shared table chrome.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame testId="story-sector-table-narrow-frame">
        <SectorSection title="Sector table" detail="390px specimen · table scrolls inside its panel" testId="story-sector-table-narrow-section">
          <NarrowSpecimen testId="story-sector-table-narrow-390">
            <SectorTable sectors={SECTOR_ITEMS} onSymbolClick={() => undefined} />
          </NarrowSpecimen>
        </SectorSection>
      </SectorFrame>
    )),
};

export const SectorAlertsLoaded: Story = {
  name: "SectorAlertsList · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "SURGING/DROPPING deltas against the previous poll at full width. With a click handler the " +
          "sector label is a real button that resolves to its lead stock chart in the app; here it " +
          "reports to the readout.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [last, setLast] = createSignal("—");
      return (
        <SectorFrame testId="story-sector-alerts-frame">
          <SectorSection title="Sector alerts" detail={SECTOR_SNAPSHOT_LABEL} badge={SECTOR_ALERTS.length} testId="story-sector-alerts-section">
            <SectorAlertsList alerts={SECTOR_ALERTS} onSectorClick={(sector) => setLast(sector)} />
            <Text size="xs" c="dimmed" data-testid="story-sector-alerts-last-sector">
              Last sector: {last()}
            </Text>
          </SectorSection>
        </SectorFrame>
      );
    }),
};

export const SectorAlertsEmpty: Story = {
  name: "SectorAlertsList · empty",
  parameters: {
    docs: {
      description: { story: "A quiet poll says so plainly instead of leaving a blank dock panel." },
    },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame testId="story-sector-alerts-empty-frame">
        <SectorSection title="Sector alerts" detail="empty · quiet poll" testId="story-sector-alerts-empty-section">
          <SectorAlertsList alerts={[]} />
        </SectorSection>
      </SectorFrame>
    )),
};

export const IntervalMoversLoaded: Story = {
  name: "IntervalMoversTable · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "Prev → Now → Δ per symbol at full width. The decorated feed symbol (NSE:SBIN) renders as " +
          "a bare ticker with a canonical chart href and a copy affordance.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [last, setLast] = createSignal("—");
      return (
        <SectorFrame testId="story-interval-movers-frame">
          <SectorSection title="Interval movers · 1m" detail={SECTOR_SNAPSHOT_LABEL} badge={INTERVAL_MOVERS.length} testId="story-interval-movers-section">
            <IntervalMoversTable movers={INTERVAL_MOVERS} onSymbolClick={(symbol) => setLast(symbol)} />
            <Text size="xs" c="dimmed" data-testid="story-interval-movers-last-symbol">
              Last symbol: {last()}
            </Text>
          </SectorSection>
        </SectorFrame>
      );
    }),
};

export const IntervalMoversEmpty: Story = {
  name: "IntervalMoversTable · empty",
  parameters: {
    docs: {
      description: {
        story: "The first poll only establishes the baseline, which the empty copy states.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame testId="story-interval-movers-empty-frame">
        <SectorSection title="Interval movers · 1m" detail="empty · first poll" testId="story-interval-movers-empty-section">
          <IntervalMoversTable movers={[]} />
        </SectorSection>
      </SectorFrame>
    )),
};

export const CompactToggleInteractive: Story = {
  name: "CompactToggle · interactive",
  parameters: {
    docs: {
      description: {
        story:
          "The 22px two-button switch every sector band uses, driven by a real signal so the " +
          "pressed segment follows clicks and the readout tracks the value.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [value, setValue] = createSignal("sector");
      return (
        <SectorFrame testId="story-compact-toggle-frame">
          <SectorSection title="Compact toggle" detail="heatmap layer switch · live signal" testId="story-compact-toggle-section">
            <CompactToggle
              testId="story-compact-toggle"
              label="Heatmap layer"
              value={value()}
              options={[
                { value: "sector", label: "Sectors" },
                { value: "stock", label: "Stocks" },
              ]}
              onChange={setValue}
            />
            <Text size="xs" c="dimmed" data-testid="story-compact-toggle-value">
              Value: {value()}
            </Text>
          </SectorSection>
        </SectorFrame>
      );
    }),
};

export const SectorSectionNavInteractive: Story = {
  name: "SectorSectionNav · interactive",
  parameters: {
    docs: {
      description: {
        story:
          "Sticky section links for Overview/Rotation/Correlation/History at page width. Clicking " +
          "moves aria-current with the signal instead of scrolling the page.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [active, setActive] = createSignal<SectorSectionId>("overview");
      return (
        <SectorFrame testId="story-sector-section-nav-frame">
          <SectorSection title="Sector sections" detail="aria-current follows the click" testId="story-sector-section-nav-section">
            <SectorSectionNav active={active()} onNavigate={setActive} />
            <Text size="xs" c="dimmed" data-testid="story-sector-section-nav-active">
              Active section: {active()}
            </Text>
          </SectorSection>
        </SectorFrame>
      );
    }),
};
