import type { Meta, StoryObj } from "@storybook/html-vite";
import { Box, Stack, Text, UIProvider } from "@/ui";
import { NiftyParticipantFlow } from "@/pages/report/NiftyParticipantFlow";
import { NiftyItmPeFlowPanel } from "@/pages/report/NiftyItmPeFlow";
import { NiftyFuturesPanel } from "@/pages/report/NiftyFuturesPanel";
import { NiftyStructureShifts } from "@/pages/report/NiftyStructureShifts";
import { NiftyUnusualVolume } from "@/pages/report/NiftyUnusualVolume";
import { NiftySqueezeRadar } from "@/pages/report/NiftySqueezeRadar";
import { solidStory } from "@/stories/solidStory";
import { DemoStack, Specimen } from "../app/StoryFrame";
import {
  FROZEN_LABEL,
  SPOT,
  futures,
  itmFlow,
  ivStrikes,
  preMoveArmed,
  setupArmed,
  participantRows,
  storyReport,
} from "./reportStoryFixtures";

const meta: Meta = {
  title: "Report/Flow Panels",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Flow-classification and setup panels with plain props: participant flow (pure SVG " +
          "buckets), ITM PE flow and futures (lazy real ECharts, self-sizing panels), structure " +
          "shifts, unusual volume and the squeeze radar. Every panel is shown loaded and empty " +
          "in the same specimen.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const SQUEEZE_T0 = Date.parse("2026-10-21T09:20:00+05:30");

export const ParticipantItmAndFutures: Story = {
  name: "Participant flow, ITM PE flow and futures",
  render: () =>
    solidStory(() => (
      <UIProvider>
        <DemoStack>
          <Specimen label="Participant · ITM PE · futures" detail={`${FROZEN_LABEL} · tape-chain buckets, then ECharts panels, then empty forms`}>
            <Stack gap="md">
              <NiftyParticipantFlow rows={participantRows()} />
              <NiftyItmPeFlowPanel flow={itmFlow} spot={SPOT} />
              <NiftyFuturesPanel futures={futures} />
              <NiftyParticipantFlow rows={[]} />
              <NiftyItmPeFlowPanel flow={null} spot={SPOT} />
              <NiftyFuturesPanel futures={null} />
            </Stack>
          </Specimen>
        </DemoStack>
      </UIProvider>
    )),
};

export const StructureUnusualAndSqueeze: Story = {
  name: "Structure shifts, unusual volume and squeeze radar",
  render: () =>
    solidStory(() => (
      <UIProvider>
        <DemoStack>
          <Specimen label="Structure · unusual · squeeze" detail={`${FROZEN_LABEL} · loaded rows, then empty collections`}>
            <Stack gap="md">
              <NiftyStructureShifts structure={storyReport().structure} />
              <Box style={{ height: "320px" }}>
                <NiftyUnusualVolume strikes={ivStrikes} spot={SPOT} />
              </Box>
              <NiftySqueezeRadar
                report={storyReport()}
                preMove={preMoveArmed}
                setup={setupArmed}
                history={[
                  { t: SQUEEZE_T0, score: 3, spot: 25_720, comps: ["put-writing"] },
                  { t: SQUEEZE_T0 + 60_000, score: 4, spot: 25_740, comps: ["put-writing"] },
                  { t: SQUEEZE_T0 + 120_000, score: 5, spot: SPOT, comps: ["put-writing", "call-build"] },
                ]}
              />
              <Text size="xs" c="dimmed">
                Empty forms:
              </Text>
              <NiftyStructureShifts structure={[]} />
              <NiftyStructureShifts />
              <NiftyUnusualVolume strikes={[]} spot={SPOT} />
            </Stack>
          </Specimen>
        </DemoStack>
      </UIProvider>
    )),
};
