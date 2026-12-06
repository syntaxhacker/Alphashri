import type { Meta, StoryObj } from "@storybook/html-vite";
import { Stack, Text, UIProvider } from "@/ui";
import { BreadthStrip } from "@/pages/report/BreadthStrip";
import { NiftyFlowStrip } from "@/pages/report/NiftyFlowStrip";
import { Nifty10sStrip } from "@/pages/report/Nifty10sStrip";
import { SetupRadarStrip } from "@/pages/report/SetupRadarStrip";
import { ReportKpiHero } from "@/pages/report/ReportKpiHero";
import { NiftyVerdictStrip } from "@/pages/report/NiftyVerdictStrip";
import { solidStory } from "@/stories/solidStory";
import { DemoStack, Specimen } from "../app/StoryFrame";
import {
  FROZEN_LABEL,
  breadth,
  flowStripRows,
  oiPoints10s,
  preMoveArmed,
  setupArmed,
  storyReport,
} from "./reportStoryFixtures";

const meta: Meta = {
  title: "Report/Chrome",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Index Report top bands that take plain props (no ReportContext store): breadth, " +
          "flow tape, 10-second OI read, setup radar, KPI hero and verdict strip. " +
          "ReportToolbar / ReportStrips / ReportDecisionStrip throw outside <ReportProvider> " +
          "(the provider starts live effects), so they are covered indirectly by their own " +
          "specs, not duplicated here. ReportKpiHero is the exception: it catches the missing " +
          "context and renders from its `report` prop.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const LoadedStrips: Story = {
  name: "Loaded strips, hero and verdict",
  render: () =>
    solidStory(() => (
      <UIProvider>
        <DemoStack>
          <Specimen label="Report chrome · loaded" detail={FROZEN_LABEL}>
            <Stack gap="sm">
              <ReportKpiHero report={storyReport()} walls={null} />
              <BreadthStrip data={breadth} />
              <NiftyVerdictStrip report={storyReport()} />
              <NiftyFlowStrip rows={flowStripRows()} />
              <Nifty10sStrip points={oiPoints10s()} />
              <SetupRadarStrip read={setupArmed} preMove={preMoveArmed} />
              <Text size="xs" c="dimmed">
                Verdict strip in decision-strip context mode (regime cell dropped — the hero already prints it):
              </Text>
              <NiftyVerdictStrip report={storyReport()} mode="context" />
            </Stack>
          </Specimen>
        </DemoStack>
      </UIProvider>
    )),
};

export const EmptyAndPartialStrips: Story = {
  name: "Empty and partial strips",
  render: () =>
    solidStory(() => (
      <UIProvider>
        <DemoStack>
          <Specimen label="Report chrome · empty / partial" detail={`${FROZEN_LABEL} · null payloads render dashes, never NaN`}>
            <Stack gap="sm">
              <ReportKpiHero report={null} walls={null} />
              <BreadthStrip data={null} />
              <NiftyVerdictStrip
                report={storyReport({ control: undefined, regime: undefined, vix: undefined, strength: undefined })}
              />
              <NiftyFlowStrip rows={[]} />
              <Nifty10sStrip points={[]} />
              <SetupRadarStrip
                read={{
                  score: 1,
                  state: "QUIET",
                  gates: setupArmed.gates.map((g) => ({ ...g, pass: false })),
                }}
              />
            </Stack>
          </Specimen>
        </DemoStack>
      </UIProvider>
    )),
};
