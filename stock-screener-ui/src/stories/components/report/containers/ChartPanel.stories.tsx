import type { Meta, StoryObj } from "@storybook/html-vite";
import { Box, UIProvider } from "@/ui";
import { NiftyChartPanel } from "@/pages/report/NiftyChartPanel";
import { NIFTY_CHART_SOURCE_KEY } from "@/pages/report/niftyReportStore";
import { solidStory } from "@/stories/solidStory";
import { DemoStack, Specimen } from "../../app/StoryFrame";
import { FROZEN_LABEL, storyReport } from "../reportStoryFixtures";

const meta: Meta = {
  title: "Report/Containers/ChartPanel",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "NiftyChartPanel (with its body / controls / overlayLegend / bodyParts composed inside) in " +
          "its replay-offline seam: the persisted chart source is preset to \"offline\" before mount " +
          "(NIFTY_CHART_SOURCE_KEY, the same localStorage read readChartSource() performs), so the " +
          "Fyers tick stream stays disabled (fyersEnabled=false, feedView=null) and no WebSocket is " +
          "opened; an asOf playhead clips the frozen intraday candles exactly as an EOD replay frame " +
          "does. TradingViewChart is the real lightweight-charts canvas (tests stub it only because " +
          "happy-dom has no canvas). Clicking the panel's Live source toggle would connect the real " +
          "Fyers feed — that is the control's own behaviour, not part of this specimen. The depth " +
          "view is not staged: it lazy-mounts DepthChart/ECharts (its caller NiftyDepthMap is in " +
          "Report/ReportCharts).",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const OfflineReplayChart: Story = {
  name: "Offline replay chart (asOf playhead)",
  render: () =>
    solidStory(() => {
      // Preset before the panel reads its persisted source on mount.
      try {
        window.localStorage.setItem(NIFTY_CHART_SOURCE_KEY, "offline");
      } catch {
        // Storage unavailable: the panel falls back to its live default.
      }
      return (
        <UIProvider>
          <DemoStack width={1180}>
            <Specimen
              label="NiftyChartPanel · chart view, offline source, asOf 10:15"
              detail={`${FROZEN_LABEL} · candles clipped to the playhead; no Fyers WS in this state`}
            >
              <Box style={{ height: "420px" }}>
                <NiftyChartPanel
                  report={storyReport()}
                  mode="live"
                  view="chart"
                  symbol="NIFTY"
                  asOf="2026-10-21T10:15:00+05:30"
                />
              </Box>
            </Specimen>
          </DemoStack>
        </UIProvider>
      );
    }),
};
