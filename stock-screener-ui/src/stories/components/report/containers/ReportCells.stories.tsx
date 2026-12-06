import type { Meta, StoryObj } from "@storybook/html-vite";
import { Box, Stack, Text, UIProvider } from "@/ui";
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
import { DemoStack, Specimen } from "../../app/StoryFrame";
import { SPOT, ivStrikes } from "../reportStoryFixtures";

const meta: Meta = {
  title: "Report/Containers/ReportCells",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Presentational report cells: reportCells.decision (ReportPanelTitle, DecisionCell, " +
          "ContextCell, DecisionChip, NiftySpotValue fallback) and reportCells.chainPanel " +
          "(NiftyOiChain + getNiftyOiColumns). All props-only — the chain panel is mounted exactly " +
          "as reportCells.chain.panel.test.tsx mounts it (columns from getNiftyOiColumns, frozen " +
          "strikes shaped like reportCells.fixtures). NiftySpotValue is shown with live=false, i.e. " +
          "its documented fallback path; the live tick path reads the module spot-tick signal that " +
          "only the report stream sets. The pure formatting/column helpers behind these cells keep " +
          "their own specs.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const DecisionCells: Story = {
  name: "Decision and context cells",
  render: () =>
    solidStory(() => (
      <UIProvider>
        <DemoStack>
          <Specimen label="reportCells.decision · cells and chips" detail="Frozen values; dashes carry their reason in the title/tooltip">
            <Stack gap="md">
              <ReportPanelTitle testId="story-panel-title">Option chain OI</ReportPanelTitle>
              <Box className="flex flex-wrap gap-2">
                <DecisionCell
                  testId="story-decision-spot"
                  label="SPOT"
                  value={<NiftySpotValue live={false} fallback={SPOT} />}
                  hint="Frozen fallback spot — live tick signal is unset in this story"
                />
                <DecisionCell
                  testId="story-decision-pcr"
                  label="PCR OI"
                  value="1.12"
                  hint="Put-call ratio on open interest"
                />
                <DecisionCell
                  testId="story-decision-empty"
                  label="FLOW"
                  value="—"
                  hint="No flow evidence in this frame"
                />
                <ContextCell testId="story-context-iv" label="ATM IV" value="14.8%" />
              </Box>
              <Box className="flex flex-wrap gap-2">
                <DecisionChip
                  testId="story-decision-chip"
                  label="MAX PAIN"
                  value="25,700"
                  onClick={() => undefined}
                  help="Max-pain strike for the current expiry"
                />
                <DecisionChip
                  testId="story-decision-chip-flip"
                  label="FLIP"
                  value="25,760"
                  onClick={() => undefined}
                  tone="var(--color-fin-primary)"
                />
              </Box>
              <Text size="xs" c="dimmed">
                Chips are buttons in the real strip; here their click is a no-op specimen.
              </Text>
            </Stack>
          </Specimen>
        </DemoStack>
      </UIProvider>
    )),
};

export const OiChainPanel: Story = {
  name: "OI chain panel",
  render: () =>
    solidStory(() => (
      <UIProvider>
        <DemoStack width={1180}>
          <Specimen label="NiftyOiChain · frozen strikes" detail="Columns from getNiftyOiColumns(spot 25,750, walls call 25,900 / put 25,600); ATM/wall row emphasis is the component's own">
            <NiftyOiChain
              strikes={ivStrikes}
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
          </Specimen>
        </DemoStack>
      </UIProvider>
    )),
};
