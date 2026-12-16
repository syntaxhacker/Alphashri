import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Box, Button } from "@/ui";
import { NiftyGammaStrip } from "@/pages/report/NiftyGammaStrip";
import { NiftyGexProfile } from "@/pages/report/NiftyGexProfile";
import { NiftyGammaTime } from "@/pages/report/NiftyGammaTime";
import { NiftyPressureDesk } from "@/pages/report/NiftyPressureDesk";
import { NiftyIvSkew } from "@/pages/report/NiftyIvSkew";
import { NiftyIvStraddle } from "@/pages/report/NiftyIvStraddle";
import { NiftyDeltaPositioning } from "@/pages/report/NiftyDeltaPositioning";
import { NiftyCoilGauge } from "@/pages/report/NiftyCoilGauge";
import { solidStory } from "@/stories/solidStory";
import { DeskFrame, DeskSection } from "./ReportFrame";
import {
  SPOT,
  chainStrikes,
  coilRegime,
  expandingRegime,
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
    layout: "fullscreen",
    docs: {
      description: {
        component:
          "Dealer-gamma, IV and delta-positioning panels at full desk width (1600px specimen) " +
          "with plain props. The pressure desk modal composes its flow/ladder/table/legend " +
          "subparts; the GEX profile composes its legend/rows subparts. Empty payloads " +
          "(undefined gex / positioning / regime) are shown in the same specimen so the dash " +
          "paths stay reviewable, and the IV skew now runs over the full 17-strike chain.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const GammaPanels: Story = {
  name: "Gamma strip · GEX profile · gamma time",
  parameters: {
    docs: {
      description: {
        story:
          "Short-gamma payload (net −12.4) through the strip (opens the pressure desk on click), " +
          "the GEX profile and gamma-time lanes, then the undefined-gex dash forms.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [gammaOpen, setGammaOpen] = createSignal(false);
      return (
        <DeskFrame testId="story-report-gamma-panels">
          <DeskSection title="Gamma strip" detail="short-gamma · click opens the pressure desk" testId="story-report-gamma-strip-section">
            <NiftyGammaStrip gex={shortGex} positioning={positioning} spot={SPOT} open={gammaOpen()} onOpenChange={(next) => setGammaOpen(next)} />
          </DeskSection>
          <DeskSection title="GEX profile" detail="zero-cross at 25,760" testId="story-report-gamma-profile-section">
            <NiftyGexProfile gex={shortGex} spot={SPOT} />
          </DeskSection>
          <DeskSection title="Gamma over time" detail="tape rows + gex" testId="story-report-gamma-time-section">
            <NiftyGammaTime rows={tapeRows()} gex={shortGex} spot={SPOT} walls={storyReport().walls} />
          </DeskSection>
          <DeskSection title="No gamma payload" detail="undefined gex / empty tape" testId="story-report-gamma-empty">
            <NiftyGammaStrip spot={SPOT} />
            <NiftyGexProfile spot={SPOT} />
            <NiftyGammaTime rows={[]} spot={SPOT} />
          </DeskSection>
        </DeskFrame>
      );
    }),
};

export const PressureDeskModal: Story = {
  name: "Pressure desk modal",
  parameters: {
    docs: {
      description: {
        story:
          "Modal opens over the specimen from a live signal (flow plane, wall detail and ladder in " +
          "one). The second instance is the closed/empty form (null walls payload).",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [open, setOpen] = createSignal(true);
      return (
        <DeskFrame testId="story-report-gamma-pressure">
          <DeskSection title="Pressure desk" detail="flow plane · wall detail · ladder" testId="story-report-gamma-pressure-section">
            <Box className="flex flex-wrap gap-2">
              <Button size="xs" onClick={() => setOpen(true)}>
                Reopen pressure desk
              </Button>
            </Box>
            <NiftyPressureDesk open={open()} onClose={() => setOpen(false)} walls={walls} />
            <NiftyPressureDesk open={false} onClose={() => {}} walls={null} />
          </DeskSection>
        </DeskFrame>
      );
    }),
};

export const IvPanels: Story = {
  name: "IV skew and IV straddle",
  parameters: {
    docs: {
      description: {
        story:
          "Skew over the 17-strike chain (25,350–26,150, IV smile around 25,750), straddle decay " +
          "over the frozen tape in the COIL regime, then both panels on empty inputs.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DeskFrame testId="story-report-gamma-iv">
        <DeskSection title="IV skew" detail="17 strikes · spot 25,750" testId="story-report-gamma-ivskew-section">
          <NiftyIvSkew strikes={chainStrikes} spot={SPOT} />
        </DeskSection>
        <DeskSection title="IV straddle" detail="COIL regime · tape + replay candles" testId="story-report-gamma-straddle-section">
          <NiftyIvStraddle rows={tapeRows()} candles={replayCandles()} regime={coilRegime} />
        </DeskSection>
        <DeskSection title="Empty IV panels" detail="no strikes · no tape" testId="story-report-gamma-iv-empty">
          <NiftyIvSkew strikes={[]} spot={SPOT} />
          <NiftyIvStraddle rows={[]} candles={[]} />
        </DeskSection>
      </DeskFrame>
    )),
};

export const DeltaPositioningAndCoil: Story = {
  name: "Delta positioning and coil gauge",
  parameters: {
    docs: {
      description: {
        story:
          "Bullish positioning (83% bull split, flip 25,750), COIL full gauge and EXPANDING compact " +
          "gauge, then the absent-block dash forms.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DeskFrame testId="story-report-gamma-delta">
        <DeskSection title="Delta positioning" detail="bullish · 83.1% bull split" testId="story-report-gamma-delta-section">
          <NiftyDeltaPositioning positioning={positioning} spot={SPOT} />
        </DeskSection>
        <DeskSection title="Coil gauge" detail="COIL full · EXPANDING compact" testId="story-report-gamma-coil-section">
          <NiftyCoilGauge regime={coilRegime} />
          <NiftyCoilGauge regime={expandingRegime} compact />
        </DeskSection>
        <DeskSection title="Absent blocks" detail="no positioning · no regime" testId="story-report-gamma-delta-empty">
          <NiftyDeltaPositioning spot={SPOT} />
          <NiftyCoilGauge regime={null} />
        </DeskSection>
      </DeskFrame>
    )),
};
