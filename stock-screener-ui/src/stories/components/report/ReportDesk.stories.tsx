import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Text } from "@/ui";
import { NiftyReplayBar, buildReplaySegments, countReplayHoles, toReplayReasons } from "@/pages/report/NiftyReplayBar";
import { computeReplayCoverage } from "@/pages/report/niftyReplayCoverage";
import { NiftyTapeTable } from "@/pages/report/NiftyTapeTable";
import { NiftyVolumeProfile } from "@/pages/report/NiftyVolumeProfile";
import { NiftyPnlAttribution } from "@/pages/report/NiftyPnlAttribution";
import { NiftyPositionsDrawer } from "@/pages/report/NiftyPositionsDrawer";
import { NiftyIntelStrip } from "@/pages/report/NiftyIntelStrip";
import { DeskDock, type DeskDockKey, type DeskDockTab } from "@/pages/report/DeskDock";
import { NiftyDeltaPositioning } from "@/pages/report/NiftyDeltaPositioning";
import { NiftyGexProfile } from "@/pages/report/NiftyGexProfile";
import { NiftyIvSkew } from "@/pages/report/NiftyIvSkew";
import { NiftyFuturesPanel } from "@/pages/report/NiftyFuturesPanel";
import { NiftyItmPeFlowPanel } from "@/pages/report/NiftyItmPeFlow";
import { NiftyDeskGuide } from "@/pages/report/NiftyDeskGuide";
import { NiftyDeskPlan } from "@/pages/report/NiftyDeskPlan";
import { ReportWindowDesk } from "@/pages/report/ReportWindowDesk";
import { AvailableBands, IndexMoversStrip, UnavailableBandsStrip } from "@/pages/report/IndexMoversStrip";
import type { NiftyReplay } from "@/types/niftyReport";
import type { PaperPosition } from "@/types/paperTrading";
import { solidStory } from "@/stories/solidStory";
import { DeskFrame, DeskSection, DeskStage } from "./ReportFrame";
import {
  FROZEN_LABEL,
  SPOT,
  chainStrikes,
  deskTapeRows,
  futures,
  intel,
  intelPartial,
  itmFlow,
  positioning,
  shortGex,
  storyReport,
  volumeRows,
} from "./reportStoryFixtures";

const meta: Meta = {
  title: "Report/Desk",
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen",
    docs: {
      description: {
        component:
          "Desk workflow surfaces at full desk width (1600px specimen) with plain props or " +
          "injectable loaders: replay scrub bar, tape table, volume profile, PnL attribution, " +
          "positions drawer (its own button opens the book), intel strip (fetcher prop — the " +
          "documented Storybook seam, shown loaded / partial / loading / error), desk dock " +
          "with the workspace's real DELTA/GEX/IV/futures/ITM panels, desk guide, desk plan, " +
          "the window desk's empty canvas and the movers status row. ReportWorkspace / " +
          "ReportOverlays / ReportAlertPanel / ReportAnalytics need the live ReportContext " +
          "store, so they stay indirect (their specs mock that store). The loaded movers " +
          "strip/modal fetch fetchIndexMovers with no injectable seam, so only the pure " +
          "status-row compositions are shown here.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

function replayFixture(): NiftyReplay {
  const frame = (hm: string) => ({
    t: `2026-10-10T${hm}:00+05:30`,
    fetched_at: `2026-10-10T${hm}:05+05:30`,
    report: { spot: 25_000 },
    sensex: null,
  });
  return {
    date: "2026-10-10",
    count: 3,
    interval_sec: 60,
    snapshots: [frame("09:15"), frame("10:30"), frame("15:29")],
  } as unknown as NiftyReplay;
}

export const ReplayTapeAndVolume: Story = {
  name: "Replay · tape table · volume profile",
  parameters: {
    docs: {
      description: {
        story:
          "Replay scrub/play are live signals over the frozen 2026-10-10 frames (09:15 / 10:30 / " +
          "15:29, holes counted by the real builders). The 12-row tape table and volume profile " +
          "share the frozen desk tape; empty tape and empty volume close the story. All at desk width.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const replay = replayFixture();
      const coverage = computeReplayCoverage(replay.snapshots);
      const [index, setIndex] = createSignal(1);
      const [playing, setPlaying] = createSignal(false);
      return (
        <DeskFrame testId="story-report-desk-replay">
          <DeskSection title="Replay bar" detail="scrub and play are wired to the frozen frames" testId="story-report-desk-replay-section">
            <NiftyReplayBar
              replay={replay}
              replayIndex={index()}
              playing={playing()}
              coverage={coverage}
              reasons={toReplayReasons(replay.gap_reasons)}
              holes={countReplayHoles(buildReplaySegments(replay, coverage))}
              onScrub={(next) => setIndex(next)}
              onTogglePlay={() => setPlaying((v) => !v)}
            />
          </DeskSection>
          <DeskSection title="Tape table" detail={`12 ticks · ${FROZEN_LABEL}`} testId="story-report-desk-tape-section">
            <DeskStage height={320}>
              <NiftyTapeTable rows={deskTapeRows()} live={false} />
            </DeskStage>
          </DeskSection>
          <DeskSection title="Volume profile" detail="tape-chain volume by strike" testId="story-report-desk-volume-section">
            <NiftyVolumeProfile rows={volumeRows()} spot={SPOT} />
          </DeskSection>
          <DeskSection title="Empty tape + volume" detail="no rows recorded" testId="story-report-desk-tape-empty-section">
            <NiftyTapeTable rows={[]} live={false} />
            <NiftyVolumeProfile rows={[]} spot={SPOT} />
          </DeskSection>
        </DeskFrame>
      );
    }),
};

const PNL_POSITIONS = [
  { opt: "CE" as const, strike: 25_750, direction: "long" as const, entry_premium: 100, qty: 50, entry_spot: 25_750, entry_iv: 12, elapsed_days: 0.5 },
];
const PNL_GREEKS = [{ opt: "CE" as const, strike: 25_750, ltp: 130, delta: 0.5, theta: -2, vega: 5, iv: 14 }];

const PAPER_POSITIONS: PaperPosition[] = [
  {
    symbol: "NIFTY25750CE",
    side: "BUY",
    quantity: 50,
    entry_price: 120,
    current_price: 130,
    entry_time: "2026-10-21T09:20:00+05:30",
    stop_loss: 110,
    take_profit: 150,
    pnl: 500,
    pnl_pct: 8.33,
    margin_used: 0,
    order_id: "o-1",
    strategy_id: 1,
    strategy_name: "EOD short premium",
  } as PaperPosition,
];

export const PnlPositionsAndIntel: Story = {
  name: "PnL · positions drawer · intel strip",
  parameters: {
    docs: {
      description: {
        story:
          "PnL attribution loaded and with no positions; the positions button opens its drawer over " +
          "the specimen (one long 25,750 CE @120→130). The intel strip runs on its own fetcher seam: " +
          "full payload, partial payload (FII/DII unavailable), a never-resolving fetcher for the " +
          "loading read, and a rejecting fetcher for the error read.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DeskFrame testId="story-report-desk-pnl">
        <DeskSection title="PnL attribution" detail="one long CE leg · +₹500 on the greeks frame" testId="story-report-desk-pnl-section">
          <NiftyPnlAttribution positions={PNL_POSITIONS} greeks={PNL_GREEKS} spot={25_850} />
        </DeskSection>
        <DeskSection title="PnL attribution" detail="no positions in frame" testId="story-report-desk-pnl-empty-section">
          <NiftyPnlAttribution positions={null} greeks={null} spot={SPOT} />
        </DeskSection>
        <DeskSection title="Positions" detail="click the button to open the drawer" testId="story-report-desk-positions-section">
          <NiftyPositionsDrawer positions={PAPER_POSITIONS} strikes={chainStrikes} refreshMs={60_000} />
        </DeskSection>
        <DeskSection title="Intel strip" detail="fetcher seam · full payload" testId="story-report-desk-intel-section">
          <NiftyIntelStrip fetcher={async () => intel} pollMs={60_000} />
        </DeskSection>
        <DeskSection title="Intel strip" detail="partial payload · FII/DII unavailable, no news" testId="story-report-desk-intel-partial-section">
          <NiftyIntelStrip fetcher={async () => intelPartial} pollMs={60_000} />
        </DeskSection>
        <DeskSection title="Intel strip" detail="loading · fetcher never resolves" testId="story-report-desk-intel-loading-section">
          <NiftyIntelStrip fetcher={() => new Promise<never>(() => {})} pollMs={60_000} />
        </DeskSection>
        <DeskSection title="Intel strip" detail="error · fetcher rejects" testId="story-report-desk-intel-error-section">
          <NiftyIntelStrip
            fetcher={async () => {
              throw new Error("intel upstream unavailable");
            }}
            pollMs={60_000}
          />
        </DeskSection>
      </DeskFrame>
    )),
};

export const DockGuidePlanAndWindows: Story = {
  name: "Desk dock · guide · plan · window desk",
  parameters: {
    docs: {
      description: {
        story:
          "The dock opens on DELTA (positioning) and switches live between the workspace's real " +
          "panels — GEX profile, IV skew over 17 strikes, futures basis, ITM PE flow — composed " +
          "with the same content getters ReportWorkspace uses. Guide and plan follow from the " +
          "frozen report; the window desk shows its empty canvas (loaded windows need the store).",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [active, setActive] = createSignal<DeskDockKey | null>("flow");
      const report = storyReport();
      const tabs: DeskDockTab[] = [
        {
          key: "flow",
          label: "DELTA",
          summary: <span>{positioning.verdict}</span>,
          get content() {
            return <NiftyDeltaPositioning positioning={positioning} spot={SPOT} />;
          },
        },
        {
          key: "setup",
          label: "GEX",
          summary: <span>{shortGex.regime}</span>,
          get content() {
            return <NiftyGexProfile gex={shortGex} spot={SPOT} />;
          },
        },
        {
          key: "market",
          label: "IV",
          summary: <span>{chainStrikes.length} strikes</span>,
          get content() {
            return <NiftyIvSkew strikes={chainStrikes} spot={SPOT} />;
          },
        },
        {
          key: "futures",
          label: "Futures basis",
          summary: <span>spot · oi</span>,
          get content() {
            return <NiftyFuturesPanel futures={futures} />;
          },
        },
        {
          key: "itm",
          label: "ITM PE flow",
          summary: <span>premium</span>,
          get content() {
            return <NiftyItmPeFlowPanel flow={itmFlow} spot={SPOT} />;
          },
        },
      ];
      return (
        <DeskFrame testId="story-report-desk-dock">
          <DeskSection title="Desk dock" detail="DELTA open · switch tabs to swap the real panel" testId="story-report-desk-dock-section">
            <DeskDock tabs={tabs} active={active()} onActiveChange={(next) => setActive(next)} />
          </DeskSection>
          <DeskSection title="Desk guide" detail="keyboard / workflow guide, interactive" testId="story-report-desk-guide-section">
            <NiftyDeskGuide />
          </DeskSection>
          <DeskSection title="Desk plan" detail={FROZEN_LABEL} testId="story-report-desk-plan-section">
            <NiftyDeskPlan report={report} />
          </DeskSection>
          <DeskSection title="Window desk" detail="empty canvas · loaded windows mount through the report store" testId="story-report-desk-windows-section">
            <DeskStage height={260}>
              <ReportWindowDesk layout={{ name: "Blank", windows: [] }} onLayoutChange={() => {}} canvas={{ w: 1280, h: 800 }} />
            </DeskStage>
          </DeskSection>
        </DeskFrame>
      );
    }),
};

export const MoversStatusRow: Story = {
  name: "Movers status row",
  parameters: {
    docs: {
      description: {
        story:
          "Replay/EOD: the live-only movers strip collapses to nothing (the blank below the status " +
          "rows is that contract). UnavailableBandsStrip names the hidden surfaces; AvailableBands " +
          "mixes one frozen band with one unavailable. Loaded movers are covered by the " +
          "IndexMoversStrip/Modal specs, which mock fetchIndexMovers at the api boundary.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DeskFrame testId="story-report-desk-movers">
        <DeskSection title="Status rows" detail="named surfaces share one unavailable row" testId="story-report-desk-movers-status">
          <UnavailableBandsStrip label="MOVERS" message="unavailable" negative surfaces={["MOVERS", "WINDOWS"]} onRetry={() => {}} />
          <AvailableBands
            bands={[
              {
                label: "BREADTH",
                available: () => true,
                band: () => <Text size="xs">4/5 indices up (frozen band placeholder)</Text>,
              },
              { label: "MOVERS", available: () => false, band: () => <span /> },
            ]}
            onRetry={() => {}}
          />
        </DeskSection>
        <DeskSection title="Live-only movers strip" detail="renders nothing in replay (liveOnly)" testId="story-report-desk-movers-strip">
          <IndexMoversStrip index="NIFTY" onExpand={() => {}} liveOnly />
        </DeskSection>
      </DeskFrame>
    )),
};
