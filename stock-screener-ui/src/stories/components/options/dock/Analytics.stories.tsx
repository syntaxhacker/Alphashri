import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Box, Stack, Text } from "@/ui";
import { AnalyticsPanel, type AnalyticsContentTab } from "@/components/options-dock/analytics/AnalyticsPanel";
import { AnalyticsTabStrip } from "@/components/options-dock/analytics/AnalyticsTabStrip";
import { AnalyticsChartCore } from "@/components/options-dock/analytics/AnalyticsChartCore";
import { AnalyticsFooter } from "@/components/options-dock/analytics/AnalyticsFooter";
import { MetricCell } from "@/components/options-dock/analytics/MetricCell";
import { DockPillarsView } from "@/components/options-dock/analytics/DockPillarsView";
import { ProbPanel } from "@/components/options-dock/analytics/ProbPanel";
import { SmilePanel } from "@/components/options-dock/analytics/SmilePanel";
import { SurfacePanel } from "@/components/options-dock/analytics/SurfacePanel";
import { TermPanel } from "@/components/options-dock/analytics/TermPanel";
import type { AnalyticsTab } from "@/components/options-dock/analytics/types";
import { solidStory } from "@/stories/solidStory";
import { DOCK_W, Specimen, WS_DTE, WS_EXPIRY, WS_NEXT_EXPIRY } from "../workspace/workspaceStoryFixtures";
import {
  DOCK_ATM_IV,
  DOCK_DTE_YEARS,
  DOCK_SPOT,
  DOCK_SYMBOL,
  dockAnalyticsFixture,
  dockAnalyticsFixtureLegacy,
  dockLegsForExpiry,
  dockRowsForExpiry,
  primeDockCaches,
  primePillars,
} from "./dockStoryFixtures";

const meta: Meta = {
  title: "App/Options/Dock/Analytics",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "The dock analytics band over the primed single-flight cache: frozen NIFTY analytics payload " +
          "(spot 24,150, expiries 2026-11-26 at 6d and 2026-12-24 at 34d, ATM IV 15, OI in contracts, " +
          "IV in vol points). ProbPanel reads are backend-wins per expiry: each expiry carries its own " +
          "probability block (flat/skew POP, expected P&L, sigma) and the selected expiry's block wins over " +
          "both the top-level mirror and the local snapshot. Mounting is primed from the single-flight " +
          "caches (plain leg-free analytics key; see the primeDockCaches note on the legs-aware key). The " +
          "PAYOFF tab itself lives in the dock band (see Payoff). Every specimen is framed at the " +
          "real dock width (576px = clamp(480px, 36vw, 620px) at a 1600px viewport).",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const EXPIRY_OPTIONS = [
  { date: WS_EXPIRY, dteDays: WS_DTE },
  { date: WS_NEXT_EXPIRY, dteDays: 34 },
];

function stripContext(expiry: string) {
  return {
    symbol: DOCK_SYMBOL,
    expiry: { date: expiry, dteDays: expiry === WS_EXPIRY ? WS_DTE : 34 },
    spot: DOCK_SPOT,
    atmIv: DOCK_ATM_IV,
    marketState: "closed",
    rows: dockRowsForExpiry(WS_EXPIRY),
  };
}

function DockAnalytics(props: { tab: AnalyticsContentTab }) {
  const [tab, setTab] = createSignal<AnalyticsContentTab>(props.tab);
  const [expiry, setExpiry] = createSignal<string | null>(WS_EXPIRY);
  return (
    <AnalyticsPanel
      tab={tab()}
      symbol={DOCK_SYMBOL}
      rows={dockRowsForExpiry(WS_EXPIRY)}
      spot={DOCK_SPOT}
      atmIv={DOCK_ATM_IV}
      legs={dockLegsForExpiry(WS_EXPIRY)}
      selectedExpiry={expiry()}
      dteYears={DOCK_DTE_YEARS}
      onTabChange={(next) => {
        // The dock owns the PAYOFF band; this specimen only swaps content tabs.
        if (next !== "payoff") setTab(next as AnalyticsContentTab);
      }}
      context={stripContext(expiry() ?? WS_EXPIRY)}
      maxPain={24150}
      expiryOptions={EXPIRY_OPTIONS}
      onSelectExpiry={setExpiry}
    />
  );
}

function panelStory(tab: AnalyticsContentTab, height: number): Story {
  return {
    render: () => {
      primeDockCaches();
      return solidStory(() => (
        <Specimen width={DOCK_W} height={height}>
          <Box className="flex h-full min-h-0 flex-col">
            <DockAnalytics tab={tab} />
          </Box>
        </Specimen>
      ));
    },
  };
}

export const PanelSmile: Story = {
  name: "Analytics panel · IV by strike",
  parameters: {
    docs: {
      description: {
        story:
          "SMILE paints from the current chain frame even before the payload lands; the primed payload " +
          "supplies the 25Δ butterfly and max pain. Tabs and expiry chips are live in the story.",
      },
    },
  },
  ...panelStory("smile", 460),
};

export const PanelTerm: Story = {
  name: "Analytics panel · IV by expiry",
  parameters: {
    docs: { description: { story: "TERM needs the payload: ATM IV at 6d and 34d from the primed frame." } },
  },
  ...panelStory("term", 440),
};

export const PanelSurface: Story = {
  name: "Analytics panel · IV map",
  parameters: {
    docs: {
      description: {
        story: "SURFACE strike × expiry heatmap; hatched cells are missing quotes, never zero IV.",
      },
    },
  },
  ...panelStory("surface", 440),
};

export const PanelProb: Story = {
  name: "Analytics panel · position odds",
  parameters: {
    docs: {
      description: {
        story:
          "PROB for the bear put spread: flat-vol payoff canvas with the ±1σ band, the P&L scenario " +
          "ladder, and flat/skew POP + expected P&L + sigma from the selected expiry's backend " +
          "probability block in the primed payload (AnalyticsPanel forwards its selected expiry).",
      },
    },
  },
  ...panelStory("prob", 480),
};

export const TabStripStandalone: Story = {
  name: "AnalyticsTabStrip · standalone",
  parameters: {
    docs: {
      description: {
        story:
          "The five-tab shell on its own with a signal-driven value and expiry: context line, verdict " +
          "chips and expiry chips are derived from the fixture payload. Arrow keys move tabs; the help " +
          "button opens the per-tab reading guide.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [tab, setTab] = createSignal<AnalyticsTab>("smile");
      const [expiry, setExpiry] = createSignal<string | null>(WS_EXPIRY);
      const [note, setNote] = createSignal("no strip action yet");
      return (
        <Specimen width={DOCK_W} height={220}>
          <Stack gap="sm">
            <AnalyticsTabStrip
              value={tab()}
              onChange={(next) => {
                setTab(next);
                setNote(`tab ${next}`);
              }}
              symbol={DOCK_SYMBOL}
              context={stripContext(expiry() ?? WS_EXPIRY)}
              data={dockAnalyticsFixture()}
              maxPain={24150}
              expiryOptions={EXPIRY_OPTIONS}
              selectedExpiry={expiry()}
              onSelectExpiry={(date) => {
                setExpiry(date);
                setNote(`expiry ${date}`);
              }}
              onOpenPillars={() => setNote("pillars requested")}
              onRefresh={() => setNote("refresh requested")}
            />
            <Text size="xs" c="muted" className="font-mono tabular-nums">{note()}</Text>
          </Stack>
        </Specimen>
      );
    }),
};

export const SmilePanelDirect: Story = {
  name: "SmilePanel · direct",
  parameters: {
    docs: {
      description: {
        story:
          "Chain-only smile with leg strikes marked: OTM call/put IV by strike, 25Δ risk reversal, " +
          "wings vs ATM and max pain in the footer.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={DOCK_W} height={440}>
        <SmilePanel
          rows={dockRowsForExpiry(WS_EXPIRY)}
          spot={DOCK_SPOT}
          atmIv={DOCK_ATM_IV}
          legs={dockLegsForExpiry(WS_EXPIRY)}
          bf25={0.8}
          data={dockAnalyticsFixture()}
          expiryLabel="26 NOV · 6d"
        />
      </Specimen>
    )),
};

export const SmilePanelEmpty: Story = {
  name: "SmilePanel · empty chain",
  parameters: {
    docs: {
      description: {
        story: "No valid IV quotes: the chart slot carries the reason and the footer metrics are dashes.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={DOCK_W} height={360}>
        <SmilePanel rows={[]} spot={DOCK_SPOT} atmIv={null} legs={[]} data={null} />
      </Specimen>
    )),
};

export const ProbPanelDirect: Story = {
  name: "ProbPanel · direct (backend per-expiry POP)",
  parameters: {
    docs: {
      description: {
        story:
          "The same bear put spread with flat and skew-adjusted POP, expected P&L and the 1σ move from " +
          "the SELECTED expiry's backend probability block (`expiry={WS_EXPIRY}`: 58.0% / 55.0%, +₹420, " +
          "σ 320) — backend-wins over the local snapshot and the top-level mirror — plus the five-rung " +
          "scenario ladder.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={DOCK_W} height={460}>
        {/* PayoffChartCore fills its flex parent (min-height 96px only as a
            floor): without this h-full flex column it collapses to the 96px
            floor and the BE/Spot/MP captions stack. Mirrors the dock host
            (AnalyticsPanel flex-1 column) and panelStory above. */}
        <Box className="flex h-full min-h-0 flex-col">
          <ProbPanel
            legs={dockLegsForExpiry(WS_EXPIRY)}
            spot={DOCK_SPOT}
            iv={DOCK_ATM_IV}
            dteYears={DOCK_DTE_YEARS}
            expiry={WS_EXPIRY}
            data={dockAnalyticsFixture()}
          />
        </Box>
      </Specimen>
    )),
};

export const ProbPanelLegacyFallback: Story = {
  name: "ProbPanel · legacy fallback (leg-free analytics, null pops)",
  parameters: {
    docs: {
      description: {
        story:
          "The ONE legacy-fallback specimen: a leg-free analytics payload whose per-expiry and top-level " +
          "probability blocks all carry null flat/skew POP, expected P&L and sigma, so POP/E[P&L]/1σ fall " +
          "back to the local flat-vol snapshot. Every other ProbPanel story here is backend-populated.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={DOCK_W} height={460}>
        {/* Same h-full flex frame as ProbPanelDirect: the payoff canvas fills
            its flex parent instead of collapsing to the 96px floor. */}
        <Box className="flex h-full min-h-0 flex-col">
          <ProbPanel
            legs={dockLegsForExpiry(WS_EXPIRY)}
            spot={DOCK_SPOT}
            iv={DOCK_ATM_IV}
            dteYears={DOCK_DTE_YEARS}
            expiry={WS_EXPIRY}
            data={dockAnalyticsFixtureLegacy()}
          />
        </Box>
      </Specimen>
    )),
};

export const ProbPanelNoLegs: Story = {
  name: "ProbPanel · no legs",
  parameters: {
    docs: { description: { story: "No position: the empty prompt instead of a fabricated probability." } },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={DOCK_W} height={300}>
        <ProbPanel
          legs={[]}
          spot={DOCK_SPOT}
          iv={DOCK_ATM_IV}
          dteYears={DOCK_DTE_YEARS}
          expiry={WS_EXPIRY}
          data={dockAnalyticsFixture()}
        />
      </Specimen>
    )),
};

export const TermPanelDirect: Story = {
  name: "TermPanel · direct",
  parameters: {
    docs: {
      description: {
        story: "ATM IV term structure over the two fixture expiries with front/back slope in the footer.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={DOCK_W} height={420}>
        <TermPanel data={dockAnalyticsFixture()} selectedExpiry={WS_EXPIRY} />
      </Specimen>
    )),
};

export const TermPanelSingleExpiry: Story = {
  name: "TermPanel · one expiry only",
  parameters: {
    docs: {
      description: {
        story: "Fewer than two finite ATM IV points is not a term structure: the chart slot explains why.",
      },
    },
  },
  render: () => {
    const data = dockAnalyticsFixture();
    const single = { ...data, expiries: data.expiries.slice(0, 1) };
    return solidStory(() => (
      <Specimen width={DOCK_W} height={360}>
        <TermPanel data={single} selectedExpiry={WS_EXPIRY} />
      </Specimen>
    ));
  },
};

export const SurfacePanelDirect: Story = {
  name: "SurfacePanel · direct",
  parameters: {
    docs: {
      description: {
        story:
          "Strike × expiry IV grid for the two fixture expiries; coverage, front ATM ridge and the " +
          "front-expiry skew sit in the footer.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={DOCK_W} height={440}>
        <SurfacePanel data={dockAnalyticsFixture()} selectedExpiry={WS_NEXT_EXPIRY} />
      </Specimen>
    )),
};

export const SurfacePanelEmpty: Story = {
  name: "SurfacePanel · no quotes",
  parameters: {
    docs: {
      description: {
        story: "Expiries listed but every point missing: the empty slot and a 0% coverage footer.",
      },
    },
  },
  render: () => {
    const data = dockAnalyticsFixture();
    const empty = {
      ...data,
      expiries: data.expiries.map((expiry) => ({ ...expiry, points: [] })),
    };
    return solidStory(() => (
      <Specimen width={DOCK_W} height={360}>
        <SurfacePanel data={empty} selectedExpiry={WS_EXPIRY} />
      </Specimen>
    ));
  },
};

export const ChartCoreLoaded: Story = {
  name: "AnalyticsChartCore · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "The shared ECharts lifecycle with a fixed optionKey: a deterministic IV-by-strike line at a " +
          "fixed 180px box. Panels drive repaint by changing the key, never by object identity.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={DOCK_W} height={220}>
        <Box className="flex h-[180px] flex-col">
          <AnalyticsChartCore
            option={{
              xAxis: { type: "category", data: ["23800", "24000", "24150", "24300", "24500"] },
              yAxis: { type: "value" },
              series: [{ type: "line", data: [17.4, 15.8, 15, 15.6, 17.1] }],
            }}
            optionKey="story-iv-line-1"
            ariaLabel="Story fixture IV by strike line chart"
            testId="story-analytics-chart"
          />
        </Box>
      </Specimen>
    )),
};

export const ChartCoreEmpty: Story = {
  name: "AnalyticsChartCore · empty",
  parameters: {
    docs: {
      description: {
        story: "empty reserves a readable 48px box and centers the reason over the silent canvas.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={DOCK_W} height={160}>
        <Box className="flex h-[120px] flex-col">
          <AnalyticsChartCore
            option={{ series: [] }}
            optionKey="story-iv-empty-1"
            empty
            emptyText="No IV quotes for this expiry"
            testId="story-analytics-chart-empty"
          />
        </Box>
      </Specimen>
    )),
};

export const FooterAndMetricCell: Story = {
  name: "AnalyticsFooter · MetricCell tones",
  parameters: {
    docs: {
      description: {
        story:
          "All five metric tones in the shared footer band, plus bordered and plain MetricCell examples " +
          "as the panels compose them.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={DOCK_W} height={200}>
        <Stack gap="md">
          <AnalyticsFooter
            testId="story-analytics-footer"
            metrics={[
              { label: "ATM IV", value: "15.0%", testId: "story-metric-atm", tone: "positive" },
              { label: "25Δ RR", value: "-1.2 vp", testId: "story-metric-rr", tone: "negative" },
              { label: "WINGS", value: "0.8 vp", testId: "story-metric-wings", tone: "warning" },
              { label: "COVERAGE", value: "94%", testId: "story-metric-coverage", tone: "info" },
              { label: "MAX PAIN", value: "₹24,150", testId: "story-metric-pain", tone: "neutral" },
            ]}
          />
          <Box className="flex">
            <MetricCell label="FRONT (26 NOV)" value="15.0" testId="story-metric-front" />
            <MetricCell label="BACK (24 DEC)" value="15.8" testId="story-metric-back" bordered />
          </Box>
        </Stack>
      </Specimen>
    )),
};

export const PillarsView: Story = {
  name: "DockPillarsView · dashboard primed",
  parameters: {
    docs: {
      description: {
        story:
          "The four-pillar view inside the dock, primed from the options-dashboard fullFixture (strikes " +
          "1,380–1,460, expiries 2026-11-26/31-DEC) under symbol AAPL so the numbers match the fixture; " +
          "mounting is a dashboard cache hit. Pillar tabs and expiry chips are live; Back only records " +
          "the request in this specimen.",
      },
    },
  },
  render: () => {
    primePillars("AAPL");
    return solidStory(() => {
      const [note, setNote] = createSignal("pillars open");
      return (
        <Specimen width={760} height={560}>
          <Box className="flex h-full min-h-0 flex-col">
            <DockPillarsView symbol="AAPL" onBack={() => setNote("back to chain requested")} />
            <Text size="xs" c="muted" className="shrink-0 font-mono tabular-nums">{note()}</Text>
          </Box>
        </Specimen>
      );
    });
  },
};
