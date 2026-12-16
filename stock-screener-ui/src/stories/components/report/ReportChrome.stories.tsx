import type { Meta, StoryObj } from "@storybook/html-vite";
import { BreadthStrip } from "@/pages/report/BreadthStrip";
import { NiftyFlowStrip } from "@/pages/report/NiftyFlowStrip";
import { Nifty10sStrip } from "@/pages/report/Nifty10sStrip";
import { SetupRadarStrip } from "@/pages/report/SetupRadarStrip";
import { ReportKpiHero } from "@/pages/report/ReportKpiHero";
import { NiftyVerdictStrip } from "@/pages/report/NiftyVerdictStrip";
import { solidStory } from "@/stories/solidStory";
import { DeskFrame, DeskSection } from "./ReportFrame";
import {
  FROZEN_LABEL,
  breadth,
  flowStripRows,
  oiPoints10s,
  preMoveArmed,
  setupArmed,
  storyReport,
} from "./reportStoryFixtures";

const meta: Meta = {
  title: "Report/Chrome",
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen",
    docs: {
      description: {
        component:
          "Index Report top bands at full desk width (1600px specimen) that take plain " +
          "props (no ReportContext store): KPI hero, breadth index strip, verdict strip, " +
          "flow tape, 10-second OI read and setup radar. ReportToolbar / ReportStrips / " +
          "ReportDecisionStrip throw outside <ReportProvider> (the provider starts live " +
          "effects), so they are covered indirectly by their own specs, not duplicated " +
          "here. ReportKpiHero is the guarded exception: it catches the missing context " +
          "and renders from its `report` prop.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const Loaded: Story = {
  name: "Loaded · hero, verdict, breadth and strips",
  parameters: {
    docs: {
      description: {
        story:
          "The desk top edge as the app composes it: KPI hero first, then the verdict strip, " +
          "breadth indexes, flow tape, the 10s OI read and the armed setup radar — each under " +
          "its own section head at 1600px. The verdict strip repeats in decision-strip context " +
          "mode (regime cell dropped; the hero already prints it).",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DeskFrame testId="story-report-chrome-loaded">
        <DeskSection title="KPI hero" detail={FROZEN_LABEL} testId="story-report-chrome-hero">
          <ReportKpiHero report={storyReport()} walls={null} />
        </DeskSection>
        <DeskSection title="Verdict" detail="full band, then context mode" testId="story-report-chrome-verdict">
          <NiftyVerdictStrip report={storyReport()} />
          <NiftyVerdictStrip report={storyReport()} mode="context" />
        </DeskSection>
        <DeskSection title="Breadth" detail="5 index rows · 4 up / 1 down" testId="story-report-chrome-breadth">
          <BreadthStrip data={breadth} />
        </DeskSection>
        <DeskSection title="Flow tape" detail="per-minute CE−PE ΔOI" testId="story-report-chrome-flow">
          <NiftyFlowStrip rows={flowStripRows()} />
        </DeskSection>
        <DeskSection title="10-second OI" detail="chain-snapshot read" testId="story-report-chrome-10s">
          <Nifty10sStrip points={oiPoints10s()} />
        </DeskSection>
        <DeskSection title="Setup radar" detail="ARMED · 6 of 7 gates pass" testId="story-report-chrome-radar">
          <SetupRadarStrip read={setupArmed} preMove={preMoveArmed} />
        </DeskSection>
      </DeskFrame>
    )),
};

export const EmptyAndPartial: Story = {
  name: "Empty and partial · dashes, never NaN",
  parameters: {
    docs: {
      description: {
        story:
          "Null payloads render dashes (hero, breadth), a thinned verdict band (no control / " +
          "regime / VIX / strength), empty flow and 10s strips, and the radar with every gate " +
          "failing (QUIET). Same 1600px frame as the loaded story so the two read as one desk.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DeskFrame testId="story-report-chrome-empty">
        <DeskSection title="KPI hero" detail="no report in frame" testId="story-report-chrome-hero-empty">
          <ReportKpiHero report={null} walls={null} />
        </DeskSection>
        <DeskSection title="Verdict" detail="control / regime / VIX / strength absent" testId="story-report-chrome-verdict-empty">
          <NiftyVerdictStrip
            report={storyReport({ control: undefined, regime: undefined, vix: undefined, strength: undefined })}
          />
        </DeskSection>
        <DeskSection title="Breadth" detail="no payload" testId="story-report-chrome-breadth-empty">
          <BreadthStrip data={null} />
        </DeskSection>
        <DeskSection title="Flow tape + 10-second OI" detail="no tape rows" testId="story-report-chrome-flow-empty">
          <NiftyFlowStrip rows={[]} />
          <Nifty10sStrip points={[]} />
        </DeskSection>
        <DeskSection title="Setup radar" detail="QUIET · all gates failing" testId="story-report-chrome-radar-empty">
          <SetupRadarStrip
            read={{
              score: 1,
              state: "QUIET",
              gates: setupArmed.gates.map((g) => ({ ...g, pass: false })),
            }}
          />
        </DeskSection>
      </DeskFrame>
    )),
};
