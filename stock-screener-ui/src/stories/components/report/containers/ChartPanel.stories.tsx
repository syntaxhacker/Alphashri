import type { Meta, StoryObj } from "@storybook/html-vite";
import { onCleanup } from "solid-js";
import { NiftyChartPanel } from "@/pages/report/NiftyChartPanel";
import { NIFTY_CHART_SOURCE_KEY } from "@/pages/report/niftyReportStore";
import { solidStory } from "@/stories/solidStory";
import { DeskFrame, DeskSection, DeskStage } from "../ReportFrame";
import { FROZEN_LABEL, chartCandles, replayCandles, storyReport } from "../reportStoryFixtures";

const meta: Meta = {
  title: "Report/Containers/ChartPanel",
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen",
    docs: {
      description: {
        component:
          "NiftyChartPanel (with its body / controls / overlayLegend / bodyParts composed inside) " +
          "at full desk width in its replay-offline seam: the persisted chart source is preset to " +
          "\"offline\" before mount (NIFTY_CHART_SOURCE_KEY, the same localStorage read " +
          "readChartSource() performs) and removed on cleanup, so the Fyers tick stream stays " +
          "disabled (fyersEnabled=false, feedView=null) and no WebSocket is opened; an asOf " +
          "playhead clips the frozen intraday candles exactly as an EOD replay frame does. " +
          "TradingViewChart is the real lightweight-charts canvas (tests stub it only because " +
          "happy-dom has no canvas). Clicking the panel's Live source toggle would connect the " +
          "real Fyers feed — that is the control's own behaviour, not part of this specimen. The " +
          "depth view is not staged: it lazy-mounts DepthChart/ECharts (its caller NiftyDepthMap " +
          "is in Report/Charts).",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const OfflineReplayChart: Story = {
  name: "Offline replay chart · asOf playhead",
  parameters: {
    docs: {
      description: {
        story:
          "75 one-minute bars (09:15–10:29) clipped to the 10:15 playhead in a 1600px × 360px stage, " +
          "walls/flow overlays from the frozen report. No Fyers WS in this state.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      // Preset before the panel reads its persisted source on mount.
      try {
        window.localStorage.setItem(NIFTY_CHART_SOURCE_KEY, "offline");
      } catch {
        // Storage unavailable: the panel falls back to its live default.
      }
      onCleanup(() => {
        try {
          window.localStorage.removeItem(NIFTY_CHART_SOURCE_KEY);
        } catch {
          // Storage unavailable in this host; nothing to restore.
        }
      });
      const candles = chartCandles();
      return (
        <DeskFrame testId="story-report-chartpanel-offline">
          <DeskSection title="NiftyChartPanel · chart view" detail={`${FROZEN_LABEL} · offline source · asOf 10:15 · no Fyers WS`} testId="story-report-chartpanel-section">
            <DeskStage height={360}>
              <NiftyChartPanel
                report={storyReport({ intraday: candles, candles: replayCandlesFrom(candles) })}
                mode="live"
                view="chart"
                symbol="NIFTY"
                asOf="2026-10-21T10:15:00+05:30"
              />
            </DeskStage>
          </DeskSection>
        </DeskFrame>
      );
    }),
};

function replayCandlesFrom(
  bars: ReturnType<typeof chartCandles>,
): ReturnType<typeof replayCandles> {
  return bars.map((b) => ({ ...b, volume: 1_000 }));
}
