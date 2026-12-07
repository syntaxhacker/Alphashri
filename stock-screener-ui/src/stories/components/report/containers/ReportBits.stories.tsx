import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Stack, Text, UIProvider } from "@/ui";
import * as palette from "@/ui/palette";
import {
  LiveTapeDisclosure,
  LocalCompactPanel,
  LocalCompactStat,
  LocalEmptyState,
} from "@/pages/report/reportBits";
import { solidStory } from "@/stories/solidStory";
import { DemoStack, Specimen } from "../../app/StoryFrame";

const meta: Meta = {
  title: "Report/Containers/ReportBits",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Report-desk presentational primitives from reportBits.tsx: LocalCompactPanel (shared " +
          "panel header/body), LocalCompactStat, LocalEmptyState and LiveTapeDisclosure. All are " +
          "props-only; LiveTapeDisclosure keeps its children mounted and toggles display, driven " +
          "here by a signal exactly as ReportStrips / ReportWorkspace drive it.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const PanelsAndStats: Story = {
  name: "Panel, stat and empty state",
  render: () =>
    solidStory(() => (
      <UIProvider>
        <DemoStack>
          <Specimen label="reportBits · panel chrome" detail="Frozen children; header action slot shown">
            <Stack gap="md">
              <LocalCompactPanel
                title="Session detail"
                testId="story-local-panel"
                action={<Text size="xs">action</Text>}
              >
                <Text size="sm">Panel body content owned by the caller.</Text>
              </LocalCompactPanel>
              <LocalCompactPanel title="No data panel" testId="story-local-panel-empty" flush>
                <LocalEmptyState
                  testId="story-local-empty"
                  title="No tape yet"
                  description="Tape starts recording at next market open."
                />
              </LocalCompactPanel>
              <Stack gap="sm">
                <LocalCompactStat
                  testId="story-local-stat"
                  label="Spot"
                  value="25,750.00"
                  hint="as of 09:53 IST"
                  tone={palette.POSITIVE}
                />
                <LocalCompactStat testId="story-local-stat-plain" label="PCR OI" value="1.12" />
              </Stack>
            </Stack>
          </Specimen>
        </DemoStack>
      </UIProvider>
    )),
};

export const Disclosure: Story = {
  name: "Live tape disclosure open / closed",
  render: () =>
    solidStory(() => {
      const [open, setOpen] = createSignal(true);
      return (
        <UIProvider>
          <DemoStack>
            <Specimen label="LiveTapeDisclosure · signal-driven" detail="Children stay mounted while collapsed (display:none), per the component contract">
              <LiveTapeDisclosure open={open()} onToggle={() => setOpen((v) => !v)}>
                <Text size="sm">Breadth · 10s · erosion bands would mount here.</Text>
              </LiveTapeDisclosure>
            </Specimen>
          </DemoStack>
        </UIProvider>
      );
    }),
};
