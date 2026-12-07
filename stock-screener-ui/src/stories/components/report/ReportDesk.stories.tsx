import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Box, Stack, Text, UIProvider } from "@/ui";
import { NiftyReplayBar, buildReplaySegments, countReplayHoles, toReplayReasons } from "@/pages/report/NiftyReplayBar";
import { computeReplayCoverage } from "@/pages/report/niftyReplayCoverage";
import { NiftyTapeTable } from "@/pages/report/NiftyTapeTable";
import { NiftyVolumeProfile } from "@/pages/report/NiftyVolumeProfile";
import { NiftyPnlAttribution } from "@/pages/report/NiftyPnlAttribution";
import { NiftyPositionsDrawer } from "@/pages/report/NiftyPositionsDrawer";
import { NiftyIntelStrip } from "@/pages/report/NiftyIntelStrip";
import { DeskDock, type DeskDockKey, type DeskDockTab } from "@/pages/report/DeskDock";
import { NiftyDeskGuide } from "@/pages/report/NiftyDeskGuide";
import { NiftyDeskPlan } from "@/pages/report/NiftyDeskPlan";
import { ReportWindowDesk } from "@/pages/report/ReportWindowDesk";
import { AvailableBands, IndexMoversStrip, UnavailableBandsStrip } from "@/pages/report/IndexMoversStrip";
import type { NiftyReplay } from "@/types/niftyReport";
import type { PaperPosition } from "@/types/paperTrading";
import { solidStory } from "@/stories/solidStory";
import { DemoStack, Specimen } from "../app/StoryFrame";
import {
  FROZEN_LABEL,
  SPOT,
  intel,
  intelPartial,
  ivStrikes,
  storyReport,
  tapeRow,
  volumeRows,
} from "./reportStoryFixtures";

const meta: Meta = {
  title: "Report/Desk",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Desk workflow surfaces with plain props or injectable loaders: replay scrub bar, tape " +
          "table, volume profile, PnL attribution, positions drawer (its own button opens the " +
          "book), intel strip (fetcher prop — the documented Storybook seam), desk dock, desk " +
          "guide, desk plan, the window desk's empty canvas and the movers status row. " +
          "ReportWorkspace / ReportOverlays / ReportAlertPanel / ReportAnalytics need the live " +
          "ReportContext store, so they stay indirect (their specs mock that store). The loaded " +
          "movers strip/modal fetch fetchIndexMovers with no injectable seam, so only the pure " +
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
  name: "Replay bar, tape table and volume profile",
  render: () =>
    solidStory(() => {
      const replay = replayFixture();
      const coverage = computeReplayCoverage(replay.snapshots);
      const [index, setIndex] = createSignal(1);
      const [playing, setPlaying] = createSignal(false);
      return (
        <UIProvider>
          <DemoStack>
            <Specimen label="Replay · tape · volume" detail={`${FROZEN_LABEL} · scrub/play are live signals against the frozen frames`}>
              <Stack gap="md">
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
                <Box style={{ height: "280px" }}>
                  <NiftyTapeTable rows={[tapeRow({ t: "09:15" }), tapeRow({ t: "09:16", spot: 25_760 }), tapeRow({ t: "09:17", spot: 25_742 })]} live={false} />
                </Box>
                <NiftyVolumeProfile rows={volumeRows()} spot={SPOT} />
                <Text size="xs" c="dimmed">
                  Empty tape:
                </Text>
                <NiftyTapeTable rows={[]} live={false} />
                <NiftyVolumeProfile rows={[]} spot={SPOT} />
              </Stack>
            </Specimen>
          </DemoStack>
        </UIProvider>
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
  name: "PnL attribution, positions drawer and intel strip",
  render: () =>
    solidStory(() => (
      <UIProvider>
        <DemoStack>
          <Specimen label="PnL · positions · intel" detail={`${FROZEN_LABEL} · intel fetcher is the component's own injectable seam`}>
            <Stack gap="md">
              <NiftyPnlAttribution positions={PNL_POSITIONS} greeks={PNL_GREEKS} spot={25_850} />
              <NiftyPnlAttribution positions={null} greeks={null} spot={SPOT} />
              <Box>
                <Text size="xs" c="dimmed">
                  Positions button (click opens the drawer over the specimen):
                </Text>
                <NiftyPositionsDrawer positions={PAPER_POSITIONS} strikes={ivStrikes} refreshMs={60_000} />
              </Box>
              <NiftyIntelStrip fetcher={async () => intel} pollMs={60_000} />
              <NiftyIntelStrip fetcher={async () => intelPartial} pollMs={60_000} />
            </Stack>
          </Specimen>
        </DemoStack>
      </UIProvider>
    )),
};

export const DockGuidePlanAndWindows: Story = {
  name: "Desk dock, guide, plan and empty window desk",
  render: () =>
    solidStory(() => {
      const [active, setActive] = createSignal<DeskDockKey | null>(null);
      const tabs: DeskDockTab[] = [
        { key: "flow", label: "DELTA", summary: <span>balanced</span>, content: <div>Delta positioning summary panel (frozen).</div> },
        { key: "setup", label: "GEX", summary: <span>short</span>, content: <div>Dealer gamma regime panel (frozen).</div> },
        { key: "market", label: "IV", summary: <span>30 strikes</span>, content: <div>IV skew panel (frozen).</div> },
        { key: "strips", label: "DESK", summary: <span>walls · breadth</span>, content: <div>Walls and breadth panels (frozen).</div> },
        { key: "analytics", label: "DATA", summary: <span>tape · flow</span>, content: <div>Tape and flow panels (frozen).</div> },
      ];
      return (
        <UIProvider>
          <DemoStack>
            <Specimen label="Dock · guide · plan · windows" detail={`${FROZEN_LABEL} · dock/guide are interactive; window desk shows its empty canvas`}>
              <Stack gap="md">
                <DeskDock tabs={tabs} active={active()} onActiveChange={(next) => setActive(next)} />
                <NiftyDeskGuide />
                <NiftyDeskPlan report={storyReport()} />
                <Box style={{ height: "220px" }}>
                  <ReportWindowDesk
                    layout={{ name: "Blank", windows: [] }}
                    onLayoutChange={() => {}}
                    canvas={{ w: 1280, h: 800 }}
                  />
                </Box>
              </Stack>
            </Specimen>
          </DemoStack>
        </UIProvider>
      );
    }),
};

export const MoversStatusRow: Story = {
  name: "Movers status row (live-only empty)",
  render: () =>
    solidStory(() => (
      <UIProvider>
        <DemoStack>
          <Specimen label="Movers status" detail="Replay/EOD: the live-only strip collapses to nothing; named surfaces share one status row">
            <Stack gap="sm">
              <UnavailableBandsStrip
                label="MOVERS"
                message="unavailable"
                negative
                surfaces={["MOVERS", "WINDOWS"]}
                onRetry={() => {}}
              />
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
              <Text size="xs" c="dimmed">
                The live movers strip itself renders nothing in replay (`liveOnly`); the blank space below is that
                contract, not a missing specimen. Loaded movers are covered by IndexMoversStrip/Modal specs, which
                mock `fetchIndexMovers` at the api boundary.
              </Text>
              <IndexMoversStrip index="NIFTY" onExpand={() => {}} liveOnly />
            </Stack>
          </Specimen>
        </DemoStack>
      </UIProvider>
    )),
};
