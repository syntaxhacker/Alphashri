import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Text } from "@/ui";
import { AnalyticsPanel, type WorkspaceAnalyticsTab } from "@/components/options/workspace/analytics/AnalyticsPanel";
import { solidStory } from "@/stories/solidStory";
import {
  DESKTOP,
  dockChainRows,
  dockLegs,
  NARROW,
  primeAnalytics,
  Specimen,
  WS_DTE,
  WS_EXPIRY,
  WS_SPOT,
  WS_SYMBOL,
} from "./workspaceStoryFixtures";

const meta: Meta = {
  title: "App/Options/Workspace/AnalyticsPanel",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "One tab set over the existing options-dock analytics surfaces. Fixture: NIFTY spot 24,150 as of " +
          "2026-11-20 09:15 IST, expiry 2026-11-26 (6 d); IV is in vol points, OI in contracts, probability " +
          "is a flat-vol lognormal with r=0. The payload is primed into the single-flight cache, so mounting " +
          "the panel issues no analytics request.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

function Analytics(props: { tab: WorkspaceAnalyticsTab }) {
  const [active, setActive] = createSignal<WorkspaceAnalyticsTab>(props.tab);
  return (
    <>
      <AnalyticsPanel
        tab={active()}
        onTabChange={setActive}
        symbol={WS_SYMBOL}
        rows={dockChainRows()}
        spot={WS_SPOT}
        atmIv={15}
        legs={dockLegs()}
        expiry={WS_EXPIRY}
        dteYears={WS_DTE / 365}
        className="min-h-[300px]"
      />
      <Text size="xs" c="muted" className="font-mono tabular-nums">{`tab: ${active()}`}</Text>
    </>
  );
}

function renderAnalytics(tab: WorkspaceAnalyticsTab, width: number, height: number) {
  primeAnalytics(dockLegs());
  return solidStory(() => (
    <Specimen width={width} height={height}>
      <Analytics tab={tab} />
    </Specimen>
  ));
}

export const Skew: Story = {
  name: "Analytics · skew 1600",
  parameters: {
    docs: { description: { story: "IV smile from the current chain; 25Δ RR / wings and max pain in strike points." } },
  },
  render: () => renderAnalytics("skew", DESKTOP, 520),
};

export const TermAndSurface: Story = {
  name: "Analytics · IV",
  parameters: {
    docs: { description: { story: "By-expiry term and strike × expiry IV surface; 26-Nov and 24-Dec columns." } },
  },
  render: () => renderAnalytics("iv", DESKTOP, 520),
};

export const PositioningNarrow: Story = {
  name: "Analytics · positioning 390",
  parameters: {
    docs: { description: { story: "Probability/density for the bear put spread at 390px; DTE 6d, flat vol 15%, r=0." } },
  },
  render: () => renderAnalytics("positioning", NARROW, 560),
};

export const NoUnderlying: Story = {
  name: "Analytics · no underlying",
  parameters: {
    docs: { description: { story: "No symbol: the shared empty slot renders and no cache read or fetch is triggered." } },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={DESKTOP} height={200}>
        <AnalyticsPanel symbol="" />
      </Specimen>
    )),
};
