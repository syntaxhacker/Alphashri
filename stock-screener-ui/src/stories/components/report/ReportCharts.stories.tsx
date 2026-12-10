import type { Meta, StoryObj } from "@storybook/html-vite";
import { Box, Stack, Text, UIProvider } from "@/ui";
import { NiftyDoiHeatmap } from "@/pages/report/NiftyDoiHeatmap";
import { NiftyFlowChart } from "@/pages/report/NiftyFlowChart";
import { buildFlowSeries } from "@/pages/report/niftyFlowSeries";
import { NiftyPressureLane } from "@/pages/report/NiftyPressureLane";
import { buildPressure } from "@/pages/report/niftyPressure";
import { DeltaProfileChart, buildDeltaProfile } from "@/pages/report/DeltaProfileChart";
import { NiftyDepthMap } from "@/pages/report/NiftyDepthMap";
import { WallsMapChart } from "@/pages/report/WallsMap";
import { solidStory } from "@/stories/solidStory";
import { DemoStack, Specimen } from "../app/StoryFrame";
import { FROZEN_LABEL, SPOT, positioning, storyReport, tapeRows, wallsWithMap } from "./reportStoryFixtures";

const meta: Meta = {
  title: "Report/Charts",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Index Report chart panels fed by their pure builders (buildFlowSeries, buildPressure, " +
          "buildDeltaProfile) over frozen tape rows. The SVG/canvas heatmap, flow and pressure " +
          "lanes need no chart library; the depth map lazy-loads real ECharts and sizes itself, " +
          "the walls map is plain SVG. NiftyChartPanel itself is excluded: it embeds TradingViewChart and " +
          "the Fyers tick stream, which Storybook cannot mock without forking the boundary — its " +
          "controls/body/legend subparts stay composed inside it and are covered by its specs. " +
          "DepthChart alone is a caller-driven ECharts wrapper that never applies its own option.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const DoiHeatmap: Story = {
  name: "ΔOI heatmap · Δ5f loaded",
  render: () =>
    solidStory(() => (
      <UIProvider>
        <DemoStack>
          <Specimen label="ΔOI heatmap" detail={`${FROZEN_LABEL} · net ΔOI over the last 5 frames (d5)`}>
            <Box style={{ height: "240px" }}>
              <NiftyDoiHeatmap rows={tapeRows()} mode="d5" />
            </Box>
          </Specimen>
        </DemoStack>
      </UIProvider>
    )),
};

export const DoiHeatmapSince: Story = {
  name: "ΔOI heatmap · since open",
  render: () =>
    solidStory(() => (
      <UIProvider>
        <DemoStack>
          <Specimen label="ΔOI heatmap" detail={`${FROZEN_LABEL} · net ΔOI since the open (since)`}>
            <Box style={{ height: "240px" }}>
              <NiftyDoiHeatmap rows={tapeRows()} mode="since" />
            </Box>
          </Specimen>
        </DemoStack>
      </UIProvider>
    )),
};

export const DoiHeatmapEmpty: Story = {
  name: "ΔOI heatmap · empty tape",
  render: () =>
    solidStory(() => (
      <UIProvider>
        <DemoStack>
          <Specimen label="ΔOI heatmap" detail={`${FROZEN_LABEL} · no tape rows`}>
            <Box style={{ height: "120px" }}>
              <NiftyDoiHeatmap rows={[]} mode="d5" />
            </Box>
          </Specimen>
        </DemoStack>
      </UIProvider>
    )),
};

export const FlowAndPressureLanes: Story = {
  name: "Flow chart and pressure lane",
  render: () =>
    solidStory(() => (
      <UIProvider>
        <DemoStack>
          <Specimen label="Flow / pressure lanes" detail={`${FROZEN_LABEL} · series built by the panels' own pure builders`}>
            <Stack gap="md">
              <NiftyFlowChart series={buildFlowSeries(tapeRows())} showAxis />
              <NiftyPressureLane series={buildPressure(tapeRows())} showAxis />
              <Text size="xs" c="dimmed">
                Empty lanes (no tape rows in the window):
              </Text>
              <NiftyFlowChart series={buildFlowSeries([])} />
              <NiftyPressureLane series={buildPressure([])} />
            </Stack>
          </Specimen>
        </DemoStack>
      </UIProvider>
    )),
};

export const DeltaProfile: Story = {
  name: "Delta profile · loaded and empty",
  render: () =>
    solidStory(() => (
      <UIProvider>
        <DemoStack>
          <Specimen label="Delta profile" detail={`${FROZEN_LABEL} · points from buildDeltaProfile(positioning strikes)`}>
            <Stack gap="md">
              <DeltaProfileChart
                points={buildDeltaProfile(positioning.strikes, SPOT)}
                spot={SPOT}
                flip={positioning.deltaFlip}
              />
              <DeltaProfileChart points={[]} spot={SPOT} emptyMessage="No positioning tape in this frame." />
            </Stack>
          </Specimen>
        </DemoStack>
      </UIProvider>
    )),
};

export const DepthAndWallsMaps: Story = {
  name: "Depth map and walls map",
  render: () =>
    solidStory(() => (
      <UIProvider>
        <DemoStack>
          <Specimen label="Depth / walls maps" detail={`${FROZEN_LABEL} · depth map lazy-loads ECharts; hidden gate skips chart work`}>
            <Stack gap="md">
              <NiftyDepthMap report={storyReport()} />
              <WallsMapChart
                map={wallsWithMap.wall_map!}
                events={wallsWithMap.events}
                callWall={wallsWithMap.call_wall.strike}
                putWall={wallsWithMap.put_wall.strike}
                maxPain={wallsWithMap.max_pain}
                regime={wallsWithMap.regime ?? null}
              />
              <Text size="xs" c="dimmed">
                Hidden depth map (`active=false`): stats paint, chart does no ECharts work:
              </Text>
              <NiftyDepthMap report={storyReport()} active={false} />
            </Stack>
          </Specimen>
        </DemoStack>
      </UIProvider>
    )),
};
