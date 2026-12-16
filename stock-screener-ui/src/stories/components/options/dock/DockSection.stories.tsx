import type { Meta, StoryObj } from "@storybook/html-vite";
import { Box, Stack, Text } from "@/ui";
import { DockSection } from "@/components/options-dock/DockSection";
import { SummaryStrip } from "@/components/options-dock/SummaryStrip";
import { StrikeBadgeView, buildStrikeBadges } from "@/components/options-dock/chain.columns";
import { solidStory } from "@/stories/solidStory";
import { DOCK_W, Specimen } from "../workspace/workspaceStoryFixtures";
import {
  DOCK_ATM_IV,
  DOCK_BACKEND_SIGMA,
  DOCK_DTE_YEARS,
  DOCK_SPOT,
  dockChainFixture,
  dockLevels,
  dockRowsForExpiry,
  withNarrowMatchMedia,
} from "./dockStoryFixtures";

const meta: Meta = {
  title: "App/Options/Dock/DockSection",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Dock chrome primitives: DockSection bands, the chain SummaryStrip (PCR, max pain, ±1σ, ATM " +
          "IV, DTE, total OI and SUP/RES/PW/CW level chips) and the strike badge view, all over the " +
          "frozen NIFTY ladder (spot 24,150, 17 strikes, expiry 2026-12-24). Levels are passed " +
          "explicitly so the store fallback is never consulted.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const SectionVariants: Story = {
  name: "DockSection · default, compact, custom header",
  parameters: {
    docs: {
      description: {
        story:
          "A data band (40px header, meta count), the compact STRATEGY action band (28px solid header " +
          "with caption), and a custom header with a footer slot and an edge-to-edge body.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={480} height={420}>
        <Stack gap="none">
          <DockSection title="CHAIN · NIFTY 24 DEC" testId="story-section-data" meta={<Text size="xs">17 strikes</Text>}>
            <Text size="xs" c="dimmed">Data section body on the 12px panel padding.</Text>
          </DockSection>
          <DockSection title="STRATEGY" titleCaption="preset" compact testId="story-section-compact">
            <Text size="xs" c="dimmed">Single-control body on the dense 8px padding.</Text>
          </DockSection>
          <DockSection
            title="PAYOFF"
            testId="story-section-custom"
            header={<Text size="xs" fw={700}>Custom header owned by the caller</Text>}
            padded={false}
            footer={<Text size="xs" c="dimmed" className="px-3 py-1">Section footer slot</Text>}
          >
            <Text size="xs" c="dimmed" className="px-3 py-2">Edge-to-edge body (charts and the chain table).</Text>
          </DockSection>
        </Stack>
      </Specimen>
    )),
};

export const SummaryLoaded: Story = {
  name: "SummaryStrip · loaded",
  parameters: {
    docs: {
      description: {
        story:
          "All six stats derived from the displayed frame plus the SUP/RES/PW/CW chips from the levels " +
          "block (PCR 1.14, max pain 24,150). ±1σ is the backend `expectedMove` range from the chain " +
          "fixture (320), winning over the local spot × 15% × √T recompute (~464).",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={DOCK_W} height={120}>
        <SummaryStrip
          rows={dockRowsForExpiry()}
          spot={DOCK_SPOT}
          pcr={dockChainFixture().pcr}
          atmIv={DOCK_ATM_IV}
          dteDays={6}
          dteYears={DOCK_DTE_YEARS}
          expectedMove={dockChainFixture().expectedMove?.range ?? DOCK_BACKEND_SIGMA}
          levels={dockLevels()}
        />
      </Specimen>
    )),
};

export const SummaryNarrowLevels: Story = {
  name: "SummaryStrip · narrow keeps SUP/RES",
  parameters: {
    docs: {
      description: {
        story:
          "Under a forced max-width:639px matchMedia the level line drops the PW/CW chips and keeps " +
          "gamma support/resistance only.",
      },
    },
  },
  render: () =>
    withNarrowMatchMedia(() =>
      solidStory(() => (
        <Specimen width={390} height={140}>
          <SummaryStrip
            rows={dockRowsForExpiry()}
            spot={DOCK_SPOT}
            pcr={1.14}
            atmIv={DOCK_ATM_IV}
            dteDays={6}
            dteYears={DOCK_DTE_YEARS}
            expectedMove={DOCK_BACKEND_SIGMA}
            levels={dockLevels()}
          />
        </Specimen>
      )),
    ),
};

export const SummaryThinChain: Story = {
  name: "SummaryStrip · thin chain",
  parameters: {
    docs: {
      description: {
        story:
          "One strike holds almost all OI and the levels block flags the book thin: the level chips " +
          "hide and the “thin chain” warning shows instead.",
      },
    },
  },
  render: () => {
    const thinRows = dockRowsForExpiry().map((row) =>
      row.strike === 24150
        ? { ...row, ce: { ...row.ce, oi: 9_000_000 }, pe: { ...row.pe, oi: 9_400_000 } }
        : { ...row, ce: { ...row.ce, oi: 4_000 }, pe: { ...row.pe, oi: 5_000 } },
    );
    return solidStory(() => (
      <Specimen width={DOCK_W} height={120}>
        <SummaryStrip
          rows={thinRows}
          spot={DOCK_SPOT}
          pcr={null}
          atmIv={DOCK_ATM_IV}
          dteDays={6}
          dteYears={DOCK_DTE_YEARS}
          expectedMove={DOCK_BACKEND_SIGMA}
          levels={dockLevels({ thin: true })}
        />
      </Specimen>
    ));
  },
};

export const SummaryEmpty: Story = {
  name: "SummaryStrip · empty frame",
  parameters: {
    docs: {
      description: {
        story:
          "No rows and no levels: every stat is an em dash (never a fabricated zero) and 0-DTE reads as-is.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <Specimen width={DOCK_W} height={120}>
        <SummaryStrip rows={[]} spot={DOCK_SPOT} pcr={null} atmIv={null} dteDays={0} dteYears={0} levels={null} />
      </Specimen>
    )),
};

export const StrikeBadges: Story = {
  name: "StrikeBadge · wide chips and narrow rails",
  parameters: {
    docs: {
      description: {
        story:
          "One badge per level code at distinct strikes (MP 24,150 · CW 24,500 · PW 23,800 · SUP 23,900 · " +
          "RES 24,300 · FU rail 24,600): wide renders the text chip, narrow renders the 2px rail plus a " +
          "single letter. Fuel never gets a chip, only the rail.",
      },
    },
  },
  render: () => {
    const badges = [...buildStrikeBadges(dockLevels()).entries()];
    return solidStory(() => (
      <Specimen width={DOCK_W} height={220}>
        <Stack gap="md">
          <Box className="relative flex flex-wrap gap-4 px-2 py-1">
            {badges.map(([strike, badge]) => (
              <StrikeBadgeView badge={badge} strike={strike} narrow={false} />
            ))}
          </Box>
          <Box className="relative flex h-6 flex-wrap gap-4 px-2 py-1">
            {badges.map(([strike, badge]) => (
              <StrikeBadgeView badge={badge} strike={strike} narrow />
            ))}
          </Box>
        </Stack>
      </Specimen>
    ));
  },
};
