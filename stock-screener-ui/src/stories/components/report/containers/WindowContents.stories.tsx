import type { Meta, StoryObj } from "@storybook/html-vite";
import {
  ReportChartWindow,
  ReportFlowWindow,
  ReportMoversWindow,
  ReportWallsWindow,
} from "@/pages/report/reportWindowDeskContent";
import {
  ReportAnalyticsWindow,
  ReportChainWindow,
} from "@/pages/report/reportWindowMarketContent";
import type { ReportWindowContext } from "@/pages/report/reportWindowTypes";
import type { DockPanelApi } from "@/components/dock/types";
import { solidStory } from "@/stories/solidStory";
import { DeskFrame, DeskSection } from "../ReportFrame";

const meta: Meta = {
  title: "Report/Containers/WindowContents",
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen",
    docs: {
      description: {
        component:
          "Windowed-desk contents (reportWindowDeskContent + reportWindowMarketContent) at full " +
          "desk width in their designed no-store degradation: context.reportStore is null, so each " +
          "window paints its \"Report store not connected\" notice instead of throwing — the branch " +
          "every registry mount hits before the shell wires its store (reportWindowTypes). Loaded " +
          "windows are not staged: they need a NiftyReportStore in the context bag, the real store " +
          "exposes no data setters to seed a frozen report and ReportProvider starts live poll/WS " +
          "effects, while the specs hand-build a cast fake store (reportWindowDeskContent.test.tsx / " +
          "reportWindowMarketContent.test.tsx). api is the tests' minimal { data, commands:{} }.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const noStoreContext: ReportWindowContext = {
  symbol: "NIFTY",
  market: "india",
  timeframe: "1m",
  reportStore: null,
};

const api: DockPanelApi = { data: () => undefined, commands: {} };



export const NoStoreNotices: Story = {
  name: "All six windows · no report store",
  parameters: {
    docs: {
      description: {
        story:
          "Each of the six registry windows paints its store-not-connected notice under its own head " +
          "at desk width — the degradation branch hit before the shell connects its store.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DeskFrame testId="story-report-windowcontents">
        <DeskSection title="Chart window" detail="reportStore=null · designed degradation" testId="story-report-window-chart">
          <ReportChartWindow context={noStoreContext} api={api} />
        </DeskSection>
        <DeskSection title="Walls window" detail="reportStore=null · designed degradation" testId="story-report-window-walls">
          <ReportWallsWindow context={noStoreContext} api={api} />
        </DeskSection>
        <DeskSection title="Flow window" detail="reportStore=null · designed degradation" testId="story-report-window-flow">
          <ReportFlowWindow context={noStoreContext} api={api} />
        </DeskSection>
        <DeskSection title="Movers window" detail="reportStore=null · designed degradation" testId="story-report-window-movers">
          <ReportMoversWindow context={noStoreContext} api={api} />
        </DeskSection>
        <DeskSection title="Chain window" detail="reportStore=null · designed degradation" testId="story-report-window-chain">
          <ReportChainWindow context={noStoreContext} api={api} />
        </DeskSection>
        <DeskSection title="Analytics window" detail="reportStore=null · designed degradation" testId="story-report-window-analytics">
          <ReportAnalyticsWindow context={noStoreContext} api={api} />
        </DeskSection>
      </DeskFrame>
    )),
};
