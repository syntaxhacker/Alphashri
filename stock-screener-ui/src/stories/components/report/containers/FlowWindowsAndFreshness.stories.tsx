import type { Meta, StoryObj } from "@storybook/html-vite";
import { Stack, UIProvider } from "@/ui";
import { NiftyFlowWindows } from "@/pages/report/NiftyFlowWindows";
import { NiftyDataFreshness } from "@/pages/report/NiftyDataFreshness";
import type { NiftyReport } from "@/types/niftyReport";
import { solidStory } from "@/stories/solidStory";
import { DemoStack, Specimen } from "../../app/StoryFrame";
import { FROZEN_LABEL, storyReport } from "../reportStoryFixtures";

const meta: Meta = {
  title: "Report/Containers/FlowWindowsAndFreshness",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Two prop-only report bands skipped by wave-1: NiftyFlowWindows (SESSION/15m/5m flow " +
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
  render: () =>
    solidStory(() => (
      <UIProvider>
        <DemoStack width={1180}>
          <Specimen label="NiftyFlowWindows · 5m flip vs 15m" detail={`${FROZEN_LABEL} · frozen flow_window from NiftyFlowWindows.test.tsx`}>
            <Stack gap="md">
              <NiftyFlowWindows report={flowReport()} />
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
              <NiftyFlowWindows report={flowReport()} showSessionValue={false} />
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
            </Stack>
          </Specimen>
        </DemoStack>
      </UIProvider>
    )),
};

export const DataFreshness: Story = {
  name: "Data freshness · closed, stale, no timestamp",
  render: () =>
    solidStory(() => (
      <UIProvider>
        <DemoStack>
          <Specimen label="NiftyDataFreshness · clock-independent states" detail="CLOSED wins over stale; data_stale burst forces STALE; open with no timestamps reads DATA —">
            <Stack gap="sm">
              <NiftyDataFreshness marketOpen={false} sessionDate="2026-10-21" />
              <NiftyDataFreshness
                marketOpen
                sessionDate="2026-10-21"
                bursts={[{ t: "2026-10-21T09:53:00+05:30", type: "data_stale" }]}
              />
              <NiftyDataFreshness marketOpen sessionDate="2026-10-21" report={null} tape={null} bursts={[]} />
            </Stack>
          </Specimen>
        </DemoStack>
      </UIProvider>
    )),
};
