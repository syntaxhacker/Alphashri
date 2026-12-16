import type { Meta, StoryObj } from "@storybook/html-vite";
import { NiftyDoiHeatmap } from "@/pages/report/NiftyDoiHeatmap";
import { NiftyFlowChart } from "@/pages/report/NiftyFlowChart";
import { buildFlowSeries } from "@/pages/report/niftyFlowSeries";
import { NiftyPressureLane } from "@/pages/report/NiftyPressureLane";
import { buildPressure } from "@/pages/report/niftyPressure";
import { DeltaProfileChart, buildDeltaProfile } from "@/pages/report/DeltaProfileChart";
import { NiftyDepthMap } from "@/pages/report/NiftyDepthMap";
import { WallsMapChart } from "@/pages/report/WallsMap";
import { solidStory } from "@/stories/solidStory";
import { DeskFrame, DeskSection, DeskStage } from "./ReportFrame";
import { FROZEN_LABEL, SPOT, positioning, storyReport, tapeRows, wallsWithMap } from "./reportStoryFixtures";

const meta: Meta = {
  title: "Report/Charts",
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen",
    docs: {
      description: {
        component:
          "Index Report chart panels at full desk width (1600px specimen), fed by their pure " +
          "builders (buildFlowSeries, buildPressure, buildDeltaProfile) over frozen tape rows. " +
          "The SVG/canvas heatmap, flow and pressure lanes need no chart library; the depth map " +
          "lazy-loads real ECharts and sizes itself, the walls map is plain SVG. NiftyChartPanel " +
          "itself is staged in Report/Containers/ChartPanel (offline seam): its live source would " +
          "open the Fyers tick stream. DepthChart alone is a caller-driven ECharts wrapper that " +
          "never applies its own option, so its real caller NiftyDepthMap is shown instead.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const DoiHeatmap: Story = {
  name: "ΔOI heatmap · Δ5f, since open, empty",
  parameters: {
    docs: {
      description: {
        story:
          "Net ΔOI heatmap in both window modes (last 5 frames `d5`, session `since`) at desk " +
          "width, then the empty-tape read in a short stage. Strikes are the frozen 25,650–25,900 set.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DeskFrame testId="story-report-charts-heatmap">
        <DeskSection title="ΔOI heatmap · Δ5f" detail={`${FROZEN_LABEL} · last 5 frames`} testId="story-report-charts-heatmap-d5">
          <DeskStage height={260}>
            <NiftyDoiHeatmap rows={tapeRows()} mode="d5" />
          </DeskStage>
        </DeskSection>
        <DeskSection title="ΔOI heatmap · since open" detail="net ΔOI since the open" testId="story-report-charts-heatmap-since">
          <DeskStage height={260}>
            <NiftyDoiHeatmap rows={tapeRows()} mode="since" />
          </DeskStage>
        </DeskSection>
        <DeskSection title="ΔOI heatmap" detail="empty tape" testId="story-report-charts-heatmap-empty">
          <DeskStage height={140}>
            <NiftyDoiHeatmap rows={[]} mode="d5" />
          </DeskStage>
        </DeskSection>
      </DeskFrame>
    )),
};

export const FlowAndPressureLanes: Story = {
  name: "Flow chart and pressure lane",
  parameters: {
    docs: {
      description: {
        story:
          "Flow series and pressure built by the panels' own pure builders over the frozen tape, " +
          "with axes, then both lanes on empty input. Full desk width so the axis labels resolve.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DeskFrame testId="story-report-charts-flow">
        <DeskSection title="Flow chart" detail="buildFlowSeries(tapeRows())" testId="story-report-charts-flow-section">
          <NiftyFlowChart series={buildFlowSeries(tapeRows())} showAxis />
        </DeskSection>
        <DeskSection title="Pressure lane" detail="buildPressure(tapeRows())" testId="story-report-charts-pressure-section">
          <NiftyPressureLane series={buildPressure(tapeRows())} showAxis />
        </DeskSection>
        <DeskSection title="Empty lanes" detail="no tape rows in the window" testId="story-report-charts-lanes-empty">
          <NiftyFlowChart series={buildFlowSeries([])} />
          <NiftyPressureLane series={buildPressure([])} />
        </DeskSection>
      </DeskFrame>
    )),
};

export const DeltaProfile: Story = {
  name: "Delta profile · loaded and empty",
  parameters: {
    docs: {
      description: {
        story:
          "Points from buildDeltaProfile over the positioning strikes (flip at 25,750), then the " +
          "empty-message form with no positioning tape in frame.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DeskFrame testId="story-report-charts-delta">
        <DeskSection title="Delta profile" detail="positioning strikes · flip 25,750" testId="story-report-charts-delta-section">
          <DeltaProfileChart points={buildDeltaProfile(positioning.strikes, SPOT)} spot={SPOT} flip={positioning.deltaFlip} />
        </DeskSection>
        <DeskSection title="Delta profile" detail="empty · no positioning tape" testId="story-report-charts-delta-empty">
          <DeltaProfileChart points={[]} spot={SPOT} emptyMessage="No positioning tape in this frame." />
        </DeskSection>
      </DeskFrame>
    )),
};

export const DepthAndWallsMaps: Story = {
  name: "Depth map and walls map",
  parameters: {
    docs: {
      description: {
        story:
          "Depth map (lazy real ECharts, self-sizing) and the SVG walls map from wallsWithMap, " +
          "then the hidden depth map (`active=false`): stats paint, chart does no ECharts work.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DeskFrame testId="story-report-charts-depth">
        <DeskSection title="Depth map" detail={FROZEN_LABEL} testId="story-report-charts-depth-section">
          <NiftyDepthMap report={storyReport()} />
        </DeskSection>
        <DeskSection title="Walls map" detail="call/put ΔOI by strike and time" testId="story-report-charts-wallsmap-section">
          <WallsMapChart
            map={wallsWithMap.wall_map!}
            events={wallsWithMap.events}
            callWall={wallsWithMap.call_wall.strike}
            putWall={wallsWithMap.put_wall.strike}
            maxPain={wallsWithMap.max_pain}
            regime={wallsWithMap.regime ?? null}
          />
        </DeskSection>
        <DeskSection title="Depth map" detail="hidden (active=false) · stats only, no chart work" testId="story-report-charts-depth-hidden">
          <NiftyDepthMap report={storyReport()} active={false} />
        </DeskSection>
      </DeskFrame>
    )),
};
