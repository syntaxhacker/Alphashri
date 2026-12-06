import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Box, Button, Stack, Text, UIProvider } from "@/ui";
import { NiftyGammaStrip } from "@/pages/report/NiftyGammaStrip";
import { NiftyGexProfile } from "@/pages/report/NiftyGexProfile";
import { NiftyGammaTime } from "@/pages/report/NiftyGammaTime";
import { NiftyPressureDesk } from "@/pages/report/NiftyPressureDesk";
import { NiftyIvSkew } from "@/pages/report/NiftyIvSkew";
import { NiftyIvStraddle } from "@/pages/report/NiftyIvStraddle";
import { NiftyDeltaPositioning } from "@/pages/report/NiftyDeltaPositioning";
import { NiftyCoilGauge } from "@/pages/report/NiftyCoilGauge";
import { solidStory } from "@/stories/solidStory";
import { DemoStack, Specimen } from "../app/StoryFrame";
import {
  FROZEN_LABEL,
  SPOT,
  coilRegime,
  expandingRegime,
  ivStrikes,
  positioning,
  replayCandles,
  shortGex,
  storyReport,
  tapeRows,
  walls,
} from "./reportStoryFixtures";

const meta: Meta = {
  title: "Report/Gamma and IV",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Dealer-gamma, IV and delta-positioning panels with plain props. The pressure desk " +
          "modal composes its flow/ladder/table/legend subparts; the GEX profile composes its " +
          "legend/rows subparts. Empty payloads (undefined gex / positioning / regime) are shown " +
          "in the same specimen so the dash paths stay reviewable.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const GammaPanels: Story = {
  name: "Gamma strip, GEX profile and gamma time",
  render: () =>
    solidStory(() => {
      const [gammaOpen, setGammaOpen] = createSignal(false);
      return (
        <UIProvider>
          <DemoStack>
            <Specimen label="Gamma panels" detail={`${FROZEN_LABEL} · short-gamma payload, then undefined-gex dashes`}>
              <Stack gap="md">
                <NiftyGammaStrip
                  gex={shortGex}
                  positioning={positioning}
                  spot={SPOT}
                  open={gammaOpen()}
                  onOpenChange={(next) => setGammaOpen(next)}
                />
                <NiftyGexProfile gex={shortGex} spot={SPOT} />
                <NiftyGammaTime rows={tapeRows()} gex={shortGex} spot={SPOT} walls={storyReport().walls} />
                <Text size="xs" c="dimmed">
                  No gamma payload in this frame:
                </Text>
                <NiftyGammaStrip spot={SPOT} />
                <NiftyGexProfile spot={SPOT} />
                <NiftyGammaTime rows={[]} spot={SPOT} />
              </Stack>
            </Specimen>
          </DemoStack>
        </UIProvider>
      );
    }),
};

export const PressureDeskModal: Story = {
  name: "Pressure desk modal",
  render: () =>
    solidStory(() => {
      const [open, setOpen] = createSignal(true);
      return (
        <UIProvider>
          <DemoStack>
            <Specimen label="Pressure desk" detail={`${FROZEN_LABEL} · flow plane, wall detail and ladder in one modal`}>
              <Stack gap="sm">
                <Box>
                  <Button size="xs" onClick={() => setOpen(true)}>Reopen pressure desk</Button>
                </Box>
                <NiftyPressureDesk open={open()} onClose={() => setOpen(false)} walls={walls} />
                <NiftyPressureDesk open={false} onClose={() => {}} walls={null} />
                <Text size="xs" c="dimmed">
                  Second instance is the closed/empty form (null walls payload).
                </Text>
              </Stack>
            </Specimen>
          </DemoStack>
        </UIProvider>
      );
    }),
};

export const IvPanels: Story = {
  name: "IV skew and IV straddle",
  render: () =>
    solidStory(() => (
      <UIProvider>
        <DemoStack>
          <Specimen label="IV panels" detail={`${FROZEN_LABEL} · strikes-fed skew, tape-fed straddle, then empty inputs`}>
            <Stack gap="md">
              <NiftyIvSkew strikes={ivStrikes} spot={SPOT} />
              <NiftyIvStraddle rows={tapeRows()} candles={replayCandles()} regime={coilRegime} />
              <NiftyIvSkew strikes={[]} spot={SPOT} />
              <NiftyIvStraddle rows={[]} candles={[]} />
            </Stack>
          </Specimen>
        </DemoStack>
      </UIProvider>
    )),
};

export const DeltaPositioningAndCoil: Story = {
  name: "Delta positioning and coil gauge",
  render: () =>
    solidStory(() => (
      <UIProvider>
        <DemoStack>
          <Specimen label="Delta positioning · coil" detail={`${FROZEN_LABEL} · COIL full + EXPANDING compact, then absent blocks`}>
            <Stack gap="md">
              <NiftyDeltaPositioning positioning={positioning} spot={SPOT} />
              <NiftyCoilGauge regime={coilRegime} />
              <NiftyCoilGauge regime={expandingRegime} compact />
              <NiftyDeltaPositioning spot={SPOT} />
              <NiftyCoilGauge regime={null} />
            </Stack>
          </Specimen>
        </DemoStack>
      </UIProvider>
    )),
};
