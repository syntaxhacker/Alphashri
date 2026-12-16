import type { Meta, StoryObj } from "@storybook/html-vite";
import { NiftyFlowWindows } from "@/pages/report/NiftyFlowWindows";
import { NiftyDataFreshness } from "@/pages/report/NiftyDataFreshness";
import type { NiftyReport } from "@/types/niftyReport";
import { solidStory } from "@/stories/solidStory";
import { DeskFrame, DeskSection } from "../ReportFrame";
import { FROZEN_LABEL, storyReport } from "../reportStoryFixtures";

const meta: Meta = {
  title: "Report/Containers/FlowWindowsAndFreshness",
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen",
    docs: {
      description: {
        component:
          "Two prop-only report bands at full desk width: NiftyFlowWindows (SESSION/15m/5m flow " +
          "cells over a report prop, mounted exactly as NiftyFlowWindows.test.tsx mounts it) and " +
          "NiftyDataFreshness (freshness badge over report/tape/burst props). Freshness states are " +
          "clock-independent: CLOSED (marketOpen=false) and STALE (data_stale burst) never depend " +
          "on Date.now; the open/no-timestamp state reads DATA —. The live DATA <age> label is " +
          "inherently now-relative and is covered by the pure niftyFreshness specs.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

function flowReport(overrides: Partial<NiftyReport> = {}): NiftyReport {
  return storyReport({
    control: {
      verdict: "call_buyers",
      flow_bias: 2656.63,
      ce_doi: 1,
      pe_doi: 1,
      atm_ce_iv: 1,
      atm_pe_iv: 1,
      skew: 1,
      gex_regime: "short",
    },
    flow_window: {
      as_of: "2026-10-21T11:25:14+05:30",
      "15m": { from: "2026-10-21T11:10:14+05:30", ce: 3_316_105, pe: -852_670, net: 4_168_775 },
      "5m": { from: "2026-10-21T11:20:14+05:30", ce: -952_185, pe: 646_815, net: -1_599_000 },
    },
    ...overrides,
  });
}

export const FlowWindows: Story = {
  name: "Flow windows · flip, aligned, generic, empty",
  parameters: {
    docs: {
      description: {
        story:
          "5m flip against 15m (frozen flow_window from NiftyFlowWindows.test.tsx), the aligned " +
          "read with a lastFlip marker, the generic-underlying form (showSessionValue=false hides " +
          "the ₹-crore amount), and the empty form — each under its own head at desk width.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DeskFrame testId="story-report-flowwindows">
        <DeskSection title="5m vs 15m · flip" detail={FROZEN_LABEL} testId="story-report-flowwindows-flip">
          <NiftyFlowWindows report={flowReport()} />
        </DeskSection>
        <DeskSection title="Aligned · last flip" detail="lastFlip at 11:28 IST" testId="story-report-flowwindows-aligned">
          <NiftyFlowWindows
            report={flowReport({
              flow_window: {
                as_of: "2026-10-21T11:25:14+05:30",
                "15m": { from: "", ce: 1, pe: -1, net: 2 },
                "5m": { from: "", ce: 1, pe: -1, net: 2 },
              },
            })}
            lastFlip={{ at: "2026-10-21T11:28:00+05:30", reason: "5m vs 15m" }}
          />
        </DeskSection>
        <DeskSection title="Generic underlying" detail="showSessionValue=false · verdict only, no ₹ crore" testId="story-report-flowwindows-generic">
          <NiftyFlowWindows report={flowReport()} showSessionValue={false} />
        </DeskSection>
        <DeskSection title="Empty" detail="null verdict · null flow window" testId="story-report-flowwindows-empty">
          <NiftyFlowWindows
            report={flowReport({
              control: {
                verdict: null,
                flow_bias: null,
                ce_doi: 0,
                pe_doi: 0,
                atm_ce_iv: 0,
                atm_pe_iv: 0,
                skew: 0,
                gex_regime: "short",
              },
              flow_window: null,
            })}
          />
        </DeskSection>
      </DeskFrame>
    )),
};

export const DataFreshness: Story = {
  name: "Data freshness · closed, stale, no timestamp",
  parameters: {
    docs: {
      description: {
        story:
          "CLOSED wins over stale; a data_stale burst forces STALE while open; open with no " +
          "timestamps reads DATA —. All three are clock-independent by construction.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DeskFrame testId="story-report-freshness">
        <DeskSection title="Closed" detail="marketOpen=false · CLOSED wins" testId="story-report-freshness-closed">
          <NiftyDataFreshness marketOpen={false} sessionDate="2026-10-21" />
        </DeskSection>
        <DeskSection title="Stale" detail="data_stale burst at 09:53 IST" testId="story-report-freshness-stale">
          <NiftyDataFreshness marketOpen sessionDate="2026-10-21" bursts={[{ t: "2026-10-21T09:53:00+05:30", type: "data_stale" }]} />
        </DeskSection>
        <DeskSection title="No timestamp" detail="open · DATA —" testId="story-report-freshness-none">
          <NiftyDataFreshness marketOpen sessionDate="2026-10-21" report={null} tape={null} bursts={[]} />
        </DeskSection>
      </DeskFrame>
    )),
};
