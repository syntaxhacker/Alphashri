import type { Meta, StoryObj } from "@storybook/html-vite";
import { Stack, UIProvider } from "@/ui";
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
import { DemoStack, Specimen } from "../../app/StoryFrame";

const meta: Meta = {
  title: "Report/Containers/WindowContents",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Windowed-desk contents (reportWindowDeskContent + reportWindowMarketContent) in their " +
          "designed no-store degradation: context.reportStore is null, so each window paints its " +
          "\"Report store not connected\" notice instead of throwing — the branch every registry " +
          "mount hits before the shell wires its store (reportWindowTypes). Loaded windows are " +
          "not staged: they need a NiftyReportStore in the context bag, the real store exposes no " +
          "data setters to seed a frozen report and ReportProvider starts live poll/WS effects, " +
          "while the specs hand-build a cast fake store (reportWindowDeskContent.test.tsx / " +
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
  render: () =>
    solidStory(() => (
      <UIProvider>
        <DemoStack width={1180}>
          <Specimen
            label="Report window contents · reportStore=null"
            detail="The degradation branch each window registry mount paints before the shell connects its store"
          >
            <Stack gap="md">
              <ReportChartWindow context={noStoreContext} api={api} />
              <ReportWallsWindow context={noStoreContext} api={api} />
              <ReportFlowWindow context={noStoreContext} api={api} />
              <ReportMoversWindow context={noStoreContext} api={api} />
              <ReportChainWindow context={noStoreContext} api={api} />
              <ReportAnalyticsWindow context={noStoreContext} api={api} />
            </Stack>
          </Specimen>
        </DemoStack>
      </UIProvider>
    )),
};
