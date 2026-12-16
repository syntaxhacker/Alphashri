import type { Meta, StoryObj } from "@storybook/html-vite";
import { NiftyParticipantFlow } from "@/pages/report/NiftyParticipantFlow";
import { NiftyItmPeFlowPanel } from "@/pages/report/NiftyItmPeFlow";
import { NiftyFuturesPanel } from "@/pages/report/NiftyFuturesPanel";
import { NiftyStructureShifts } from "@/pages/report/NiftyStructureShifts";
import { NiftyUnusualVolume } from "@/pages/report/NiftyUnusualVolume";
import { NiftySqueezeRadar } from "@/pages/report/NiftySqueezeRadar";
import { solidStory } from "@/stories/solidStory";
import { DeskFrame, DeskSection, DeskStage } from "./ReportFrame";
import {
  FROZEN_LABEL,
  SPOT,
  chainStrikes,
  futures,
  itmFlow,
  participantRows,
  preMoveArmed,
  setupArmed,
  storyReport,
} from "./reportStoryFixtures";

const meta: Meta = {
  title: "Report/Flow Panels",
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen",
    docs: {
      description: {
        component:
          "Flow-classification and setup panels at full desk width (1600px specimen) with plain " +
          "props: participant flow (pure SVG buckets), ITM PE flow and futures (lazy real ECharts, " +
          "self-sizing panels), structure shifts, unusual volume over the 17-strike chain and the " +
          "squeeze radar. Every panel is shown loaded and empty in the same specimen.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const SQUEEZE_T0 = Date.parse("2026-10-21T09:20:00+05:30");

export const ParticipantItmAndFutures: Story = {
  name: "Participant flow · ITM PE · futures",
  parameters: {
    docs: {
      description: {
        story:
          "Tape-chain participant buckets, then the ITM PE flow and futures-basis ECharts panels " +
          "(long buildup, +24.5 pts), then each panel's empty form.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DeskFrame testId="story-report-flow-participant">
        <DeskSection title="Participant flow" detail={FROZEN_LABEL} testId="story-report-flow-participant-section">
          <NiftyParticipantFlow rows={participantRows()} />
        </DeskSection>
        <DeskSection title="ITM PE flow" detail="premium share by minute" testId="story-report-flow-itm-section">
          <NiftyItmPeFlowPanel flow={itmFlow} spot={SPOT} />
        </DeskSection>
        <DeskSection title="Futures basis" detail="NIFTY-FUT · long buildup" testId="story-report-flow-futures-section">
          <NiftyFuturesPanel futures={futures} />
        </DeskSection>
        <DeskSection title="Empty forms" detail="no participant rows · null flow · null futures" testId="story-report-flow-empty">
          <NiftyParticipantFlow rows={[]} />
          <NiftyItmPeFlowPanel flow={null} spot={SPOT} />
          <NiftyFuturesPanel futures={null} />
        </DeskSection>
      </DeskFrame>
    )),
};

export const StructureUnusualAndSqueeze: Story = {
  name: "Structure shifts · unusual volume · squeeze radar",
  parameters: {
    docs: {
      description: {
        story:
          "Structure shifts from the frozen report (wall flip + volume spike), unusual volume over " +
          "the 17-strike chain in a bounded stage, and the squeeze radar on its armed history — " +
          "then the empty structure and unusual-volume forms.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DeskFrame testId="story-report-flow-structure">
        <DeskSection title="Structure shifts" detail="wall flip · volume spike" testId="story-report-flow-structure-section">
          <NiftyStructureShifts structure={storyReport().structure} />
        </DeskSection>
        <DeskSection title="Unusual volume" detail="17 strikes · spot 25,750" testId="story-report-flow-unusual-section">
          <DeskStage height={340}>
            <NiftyUnusualVolume strikes={chainStrikes} spot={SPOT} />
          </DeskStage>
        </DeskSection>
        <DeskSection title="Squeeze radar" detail="armed · put-writing + call-build history" testId="story-report-flow-squeeze-section">
          <NiftySqueezeRadar
            report={storyReport()}
            preMove={preMoveArmed}
            setup={setupArmed}
            history={[
              { t: SQUEEZE_T0, score: 3, spot: 25_720, comps: ["put-writing"] },
              { t: SQUEEZE_T0 + 60_000, score: 4, spot: 25_740, comps: ["put-writing"] },
              { t: SQUEEZE_T0 + 120_000, score: 5, spot: SPOT, comps: ["put-writing", "call-build"] },
            ]}
          />
        </DeskSection>
        <DeskSection title="Empty forms" detail="no shifts · no strikes" testId="story-report-flow-structure-empty">
          <NiftyStructureShifts structure={[]} />
          <NiftyStructureShifts />
          <NiftyUnusualVolume strikes={[]} spot={SPOT} />
        </DeskSection>
      </DeskFrame>
    )),
};
