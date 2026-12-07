import type { Meta, StoryObj } from "@storybook/html-vite";
import { MemoryRouter, Route, createMemoryHistory } from "@solidjs/router";
import { UIProvider } from "@/ui";
import { OptionsReplayPage } from "@/pages/options-replay/OptionsReplayPage";
import { ReplayPanel } from "@/pages/options-replay/ReplayPanel";
import { resetOptionsPaper } from "@/state/optionsPaper";
import { solidStory } from "@/stories/solidStory";
import { DemoStack, Specimen } from "../../app/StoryFrame";

const meta: Meta = {
  title: "Options/Containers/OptionsReplay",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Options replay route chrome and ReplayPanel's no-structure empty state. Loaded replay is " +
          "not staged: ReplayPanel.onMount(loadReplay) calls fetchReplayFrames / previewOptionPaperOrder " +
          "(or, with enableLauncher + a hint underlying, fetchReplaySessions) — ReplayPanel.test.tsx mocks " +
          "@/api/optionsPaper, the router, echartsSolid and TradingViewChart at the vitest boundary. " +
          "The specimens below reset the paper store to its fresh default (pendingOrder null, exactly as " +
          "the test's resetOptionsPaper does) so loadReplay returns before any request and the panel " +
          "paints its designed empty state. Both surfaces need a real MemoryRouter: the page reads " +
          "params/search params and the panel calls useNavigate (route /options/replay in App.tsx).",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const PageEmptyState: Story = {
  name: "Replay page · no structure",
  render: () =>
    solidStory(() => {
      resetOptionsPaper();
      const history = createMemoryHistory();
      history.set({ value: "/options/replay", replace: true });
      return (
        <UIProvider>
          <DemoStack width={1180}>
            <Specimen
              label="OptionsReplayPage at /options/replay"
              detail="Header + ReplayPanel empty state; no pending order, so no replay request is issued"
            >
              <MemoryRouter history={history}>
                <Route path="/options/replay" component={OptionsReplayPage} />
              </MemoryRouter>
            </Specimen>
          </DemoStack>
        </UIProvider>
      );
    }),
};

export const PanelEmptyState: Story = {
  name: "ReplayPanel · no structure",
  render: () =>
    solidStory(() => {
      resetOptionsPaper();
      const history = createMemoryHistory();
      history.set({ value: "/options/replay", replace: true });
      return (
        <UIProvider>
          <DemoStack width={1180}>
            <Specimen
              label="ReplayPanel · direct, no positionId / pending order"
              detail="enableLauncher off: the session-lookup resource stays idle and the empty state is the designed landing"
            >
              <MemoryRouter history={history}>
                <Route
                  path="/options/replay"
                  component={() => (
                    <ReplayPanel positionId={null} enableLauncher={false} />
                  )}
                />
              </MemoryRouter>
            </Specimen>
          </DemoStack>
        </UIProvider>
      );
    }),
};
