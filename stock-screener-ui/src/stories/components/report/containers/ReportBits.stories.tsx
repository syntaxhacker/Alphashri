import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Stack, Text } from "@/ui";
import * as palette from "@/ui/palette";
import {
  LiveTapeDisclosure,
  LocalCompactPanel,
  LocalCompactStat,
  LocalEmptyState,
} from "@/pages/report/reportBits";
import { solidStory } from "@/stories/solidStory";
import { DeskFrame, DeskSection, SPECIMEN_WIDTH } from "../ReportFrame";

const meta: Meta = {
  title: "Report/Containers/ReportBits",
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen",
    docs: {
      description: {
        component:
          "Report-desk presentational primitives from reportBits.tsx at their deliberate specimen " +
          "width (880px — these are panel parts, not desk surfaces): LocalCompactPanel (shared " +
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
  parameters: {
    docs: {
      description: {
        story:
          "Panel chrome with its header action slot, a flushed panel carrying the empty state, and " +
          "the two stat tones (positive-ruled spot, plain PCR).",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DeskFrame width={SPECIMEN_WIDTH} testId="story-report-bits-panels">
        <DeskSection title="Panel chrome" detail="header action slot shown" testId="story-report-bits-panel-section">
          <LocalCompactPanel title="Session detail" testId="story-local-panel" action={<Text size="xs">action</Text>}>
            <Text size="sm">Panel body content owned by the caller.</Text>
          </LocalCompactPanel>
        </DeskSection>
        <DeskSection title="Empty state" detail="flushed panel · no tape yet" testId="story-report-bits-empty-section">
          <LocalCompactPanel title="No data panel" testId="story-local-panel-empty" flush>
            <LocalEmptyState testId="story-local-empty" title="No tape yet" description="Tape starts recording at next market open." />
          </LocalCompactPanel>
        </DeskSection>
        <DeskSection title="Stats" detail="positive tone and plain" testId="story-report-bits-stats-section">
          <Stack gap="sm">
            <LocalCompactStat testId="story-local-stat" label="Spot" value="25,750.00" hint="as of 09:53 IST" tone={palette.POSITIVE} />
            <LocalCompactStat testId="story-local-stat-plain" label="PCR OI" value="1.12" />
          </Stack>
        </DeskSection>
      </DeskFrame>
    )),
};

export const Disclosure: Story = {
  name: "Live tape disclosure · open / closed",
  parameters: {
    docs: {
      description: {
        story:
          "Signal-driven disclosure, starting open; click its header to collapse (children stay " +
          "mounted, display:none, per the component contract) and click again to reopen. The readout " +
          "tracks the signal.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [open, setOpen] = createSignal(true);
      return (
        <DeskFrame width={SPECIMEN_WIDTH} testId="story-report-bits-disclosure">
          <DeskSection title="LiveTapeDisclosure" detail="click the disclosure header" testId="story-report-bits-disclosure-section">
            <LiveTapeDisclosure open={open()} onToggle={() => setOpen((v) => !v)}>
              <Text size="sm">Breadth · 10s · erosion bands would mount here.</Text>
            </LiveTapeDisclosure>
            <Text size="xs" c="dimmed" data-testid="story-report-bits-disclosure-state">
              State: {open() ? "open" : "closed"}
            </Text>
          </DeskSection>
        </DeskFrame>
      );
    }),
};
