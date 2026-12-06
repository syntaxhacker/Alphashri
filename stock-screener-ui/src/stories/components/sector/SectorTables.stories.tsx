import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Text } from "@/ui";
import { SectorTable } from "@/components/sector/SectorTable";
import { SectorAlertsList } from "@/components/sector/SectorAlertsList";
import { IntervalMoversTable } from "@/components/sector/IntervalMoversTable";
import { CompactToggle } from "@/components/sector/CompactToggle";
import { SectorSectionNav, type SectorSectionId } from "@/components/sector/SectorSectionNav";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack, Specimen } from "../app/StoryFrame";
import { INTERVAL_MOVERS, SECTOR_ALERTS, SECTOR_ITEMS, SECTOR_SNAPSHOT_LABEL } from "./fixtures";

const meta: Meta = {
  title: "App/Sector/SectorTables",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Sector page list surfaces from src/components/sector: SectorTable, SectorAlertsList, " +
          "IntervalMoversTable, plus the shared CompactToggle and the SectorSectionNav section " +
          "links. Symbol clicks are routed to a story-local readout instead of the app dock, so " +
          "no story navigates. All rows are frozen fixture data.",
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
          "Strength badges follow ADX (Strong above 25, Weak below 15), the movement bar is " +
          "centred on zero change, and top movers render as symbol buttons.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [last, setLast] = createSignal("—");
      return (
        <DemoStack width={880}>
          <DemoPanel
            title="Sector table"
            detail={SECTOR_SNAPSHOT_LABEL}
            testId="story-sector-table-frame"
          >
            <SectorTable sectors={SECTOR_ITEMS} onSymbolClick={(symbol) => setLast(symbol)} />
            <Text size="xs" c="dimmed" data-testid="story-sector-table-last-symbol">
              Last symbol: {last()}
            </Text>
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const SectorTableEmpty: Story = {
  name: "SectorTable · empty",
  parameters: {
    docs: {
      description: { story: "No sector rows renders the explicit No sector data available state." },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Sector table · empty" testId="story-sector-table-empty-frame">
          <SectorTable sectors={[]} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const SectorTableNarrow390: Story = {
  name: "SectorTable · narrow 390",
  parameters: {
    docs: {
      description: {
        story:
          "At 390px the 760px-minimum table scrolls inside its panel instead of widening the " +
          "canvas; the sector column stays pinned by the shared table chrome.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Sector table · 390" testId="story-sector-table-narrow-frame">
          <Specimen label="390px viewport" width="390px">
            <SectorTable sectors={SECTOR_ITEMS} onSymbolClick={() => undefined} />
          </Specimen>
        </DemoPanel>
      </DemoStack>
    )),
};

export const SectorAlertsLoaded: Story = {
  name: "SectorAlertsList · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "SURGING/DROPPING deltas against the previous poll. With a click handler the sector " +
          "label is a real button that resolves to its lead stock chart in the app.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [last, setLast] = createSignal("—");
      return (
        <DemoStack width={880}>
          <DemoPanel
            title="Sector alerts"
            detail={SECTOR_SNAPSHOT_LABEL}
            testId="story-sector-alerts-frame"
          >
            <SectorAlertsList alerts={SECTOR_ALERTS} onSectorClick={(sector) => setLast(sector)} />
            <Text size="xs" c="dimmed" data-testid="story-sector-alerts-last-sector">
              Last sector: {last()}
            </Text>
          </DemoPanel>
        </DemoStack>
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
      <DemoStack width={880}>
        <DemoPanel title="Sector alerts · empty" testId="story-sector-alerts-empty-frame">
          <SectorAlertsList alerts={[]} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const IntervalMoversLoaded: Story = {
  name: "IntervalMoversTable · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "Prev → Now → Δ per symbol. The decorated feed symbol (NSE:SBIN) renders as a bare " +
          "ticker with a canonical chart href and a copy affordance.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [last, setLast] = createSignal("—");
      return (
        <DemoStack width={880}>
          <DemoPanel
            title="Interval movers · 1m"
            detail={SECTOR_SNAPSHOT_LABEL}
            testId="story-interval-movers-frame"
          >
            <IntervalMoversTable
              movers={INTERVAL_MOVERS}
              onSymbolClick={(symbol) => setLast(symbol)}
            />
            <Text size="xs" c="dimmed" data-testid="story-interval-movers-last-symbol">
              Last symbol: {last()}
            </Text>
          </DemoPanel>
        </DemoStack>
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
      <DemoStack width={880}>
        <DemoPanel title="Interval movers · empty" testId="story-interval-movers-empty-frame">
          <IntervalMoversTable movers={[]} />
        </DemoPanel>
      </DemoStack>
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
        <DemoStack width={880}>
          <DemoPanel title="Compact toggle" testId="story-compact-toggle-frame">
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
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const SectorSectionNavInteractive: Story = {
  name: "SectorSectionNav · interactive",
  parameters: {
    docs: {
      description: {
        story:
          "Sticky section links for Overview/Rotation/Correlation/History. Clicking moves " +
          "aria-current with the signal instead of scrolling the page.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [active, setActive] = createSignal<SectorSectionId>("overview");
      return (
        <DemoStack width={880}>
          <DemoPanel title="Sector sections" testId="story-sector-section-nav-frame">
            <SectorSectionNav active={active()} onNavigate={setActive} />
            <Text size="xs" c="dimmed" data-testid="story-sector-section-nav-active">
              Active section: {active()}
            </Text>
          </DemoPanel>
        </DemoStack>
      );
    }),
};
