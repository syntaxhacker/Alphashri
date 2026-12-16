import type { Meta, StoryObj } from "@storybook/html-vite";
import { Box, Text } from "@/ui";
import {
  ContextCell,
  DecisionCell,
  DecisionChip,
  NiftySpotValue,
  ReportPanelTitle,
} from "@/pages/report/reportCells.decision";
import { NiftyOiChain } from "@/pages/report/reportCells.chainPanel";
import { getNiftyOiColumns } from "@/pages/report/reportCells.chainColumns";
import { solidStory } from "@/stories/solidStory";
import { DeskFrame, DeskSection, PANEL_WIDTH } from "../ReportFrame";
import { SPOT, chainStrikes } from "../reportStoryFixtures";

const meta: Meta = {
  title: "Report/Containers/ReportCells",
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen",
    docs: {
      description: {
        component:
          "Presentational report cells: reportCells.decision (ReportPanelTitle, DecisionCell, " +
          "ContextCell, DecisionChip, NiftySpotValue fallback) at panel width, and " +
          "reportCells.chainPanel (NiftyOiChain + getNiftyOiColumns) at full desk width over the " +
          "17-strike chain. All props-only — the chain panel is mounted exactly as " +
          "reportCells.chain.panel.test.tsx mounts it (columns from getNiftyOiColumns, frozen " +
          "strikes). NiftySpotValue is shown with live=false, i.e. its documented fallback path; " +
          "the live tick path reads the module spot-tick signal that only the report stream sets. " +
          "The pure formatting/column helpers behind these cells keep their own specs.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const DecisionCells: Story = {
  name: "Decision and context cells",
  parameters: {
    docs: {
      description: {
        story:
          "Panel title, decision cells (frozen spot fallback, PCR, and the FLOW dash whose hint " +
          "carries the reason), the ATM IV context cell, and the two decision chips (max pain, flip).",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DeskFrame width={PANEL_WIDTH} testId="story-report-cells-decision">
        <DeskSection title="Decision cells" detail="frozen values · dashes carry their reason in the hint" testId="story-report-cells-cells-section">
          <ReportPanelTitle testId="story-panel-title">Option chain OI</ReportPanelTitle>
          <Box className="flex flex-wrap gap-2">
            <DecisionCell
              testId="story-decision-spot"
              label="SPOT"
              value={<NiftySpotValue live={false} fallback={SPOT} />}
              hint="Frozen fallback spot — live tick signal is unset in this story"
            />
            <DecisionCell testId="story-decision-pcr" label="PCR OI" value="1.12" hint="Put-call ratio on open interest" />
            <DecisionCell testId="story-decision-empty" label="FLOW" value="—" hint="No flow evidence in this frame" />
            <ContextCell testId="story-context-iv" label="ATM IV" value="14.8%" />
          </Box>
        </DeskSection>
        <DeskSection title="Decision chips" detail="buttons in the real strip; click is a no-op specimen" testId="story-report-cells-chips-section">
          <Box className="flex flex-wrap gap-2">
            <DecisionChip testId="story-decision-chip" label="MAX PAIN" value="25,700" onClick={() => undefined} help="Max-pain strike for the current expiry" />
            <DecisionChip testId="story-decision-chip-flip" label="FLIP" value="25,760" onClick={() => undefined} tone="var(--color-fin-primary)" />
          </Box>
          <Text size="xs" c="dimmed">
            Chips are buttons in the real strip; here their click is a no-op specimen.
          </Text>
        </DeskSection>
      </DeskFrame>
    )),
};

export const OiChainPanel: Story = {
  name: "OI chain panel · 17 strikes",
  parameters: {
    docs: {
      description: {
        story:
          "Full-width OI chain over 17 strikes (25,350–26,150): columns from getNiftyOiColumns(spot " +
          "25,750, walls call 25,900 / put 25,600); ATM and wall-row emphasis is the component's own.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DeskFrame testId="story-report-cells-chain">
        <DeskSection title="NiftyOiChain" detail="17 strikes · ATM 25,750 · walls 25,900 / 25,600" testId="story-report-cells-chain-section">
          <NiftyOiChain
            strikes={chainStrikes}
            columns={getNiftyOiColumns(SPOT, {
              showLegChange: false,
              spot: SPOT,
              walls: {
                calls: [{ strike: 25_900 }],
                puts: [{ strike: 25_600 }],
              },
            })}
            getRowStyle={() => undefined}
            getRowTestId={(row) => `story-chain-row-${row.strike}`}
            panelTestId="story-oi-panel"
            tableTestId="story-oi-table"
            wrapTestId="story-oi-wrap"
          />
        </DeskSection>
      </DeskFrame>
    )),
};
