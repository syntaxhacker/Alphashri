import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Box, Button, Stack, Text, UIProvider } from "@/ui";
import { NiftyWallsCard } from "@/pages/report/NiftyWallsCard";
import { NiftyWallsExpanded } from "@/pages/report/NiftyWallsExpanded";
import { NiftyWallErosionBoard } from "@/pages/report/NiftyWallErosionBoard";
import { NiftyWallMigration } from "@/pages/report/NiftyWallMigration";
import { LevelsInPlayContent } from "@/pages/report/LevelsInPlay";
import { solidStory } from "@/stories/solidStory";
import { DemoStack, Specimen } from "../app/StoryFrame";
import { FROZEN_LABEL, migrationRows, sensex, storyReport, walls, wallsWithMap } from "./reportStoryFixtures";

const meta: Meta = {
  title: "Report/Walls",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Option-walls surfaces as composed panels: the walls card (read/stats/table/history " +
          "subparts render inside it), the expanded walls modal (header/stat strip/tables/" +
          "sequences/readout inside it), the erosion board, wall migration and levels-in-play. " +
          "X-axis/legend subfiles are not given separate stories; the skeleton/empty subpart is " +
          "the card's own null branch, shown in the empty story.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const WallsCardLoaded: Story = {
  name: "Walls card · loaded and compact",
  render: () =>
    solidStory(() => (
      <UIProvider>
        <DemoStack>
          <Specimen label="Walls card" detail={`${FROZEN_LABEL} · full band, then the collapsed one-glance band`}>
            <Stack gap="md">
              <NiftyWallsCard walls={walls} onExpand={() => {}} />
              <NiftyWallsCard walls={walls} onExpand={() => {}} compact />
            </Stack>
          </Specimen>
        </DemoStack>
      </UIProvider>
    )),
};

export const WallsCardEmpty: Story = {
  name: "Walls card · empty states",
  render: () =>
    solidStory(() => {
      const [note, setNote] = createSignal("Retry has not been pressed in this specimen.");
      return (
        <UIProvider>
          <DemoStack>
            <Specimen label="Walls card · empty" detail={`${FROZEN_LABEL} · null payload in replay / not-recorded / failed frames`}>
              <Stack gap="md">
                <NiftyWallsCard
                  walls={null}
                  onExpand={() => {}}
                  unavailableInReplay
                  emptyText="No walls tape was recorded for this replay minute."
                />
                <NiftyWallsCard
                  walls={null}
                  onExpand={() => {}}
                  noDataRecorded
                  emptyText="The recorder did not persist walls for this session."
                />
                <NiftyWallsCard
                  walls={null}
                  onExpand={() => {}}
                  loadFailed
                  emptyText="Walls endpoint returned no payload."
                  onRetry={() => setNote("Retry requested — frozen specimen, payload unchanged.")}
                />
                <Text size="xs" c="dimmed">{note()}</Text>
              </Stack>
            </Specimen>
          </DemoStack>
        </UIProvider>
      );
    }),
};

export const WallsExpandedModal: Story = {
  name: "Walls expanded modal · MAP and DATA",
  render: () =>
    solidStory(() => {
      const [open, setOpen] = createSignal(true);
      const [withMap, setWithMap] = createSignal(true);
      return (
        <UIProvider>
          <DemoStack>
            <Specimen label="Walls expanded" detail={`${FROZEN_LABEL} · close/reopen and MAP↔DATA are live signals`}>
              <Stack gap="sm">
                <Box>
                  <Button size="xs" onClick={() => setOpen(true)}>Reopen walls modal</Button>{" "}
                  <Button size="xs" onClick={() => setWithMap((v) => !v)}>
                    {withMap() ? "Show DATA payload (no wall_map)" : "Show MAP payload (wall_map)"}
                  </Button>
                </Box>
                <NiftyWallsExpanded
                  open={open()}
                  walls={withMap() ? wallsWithMap : walls}
                  onClose={() => setOpen(false)}
                  onReplayBreak={() => {}}
                />
                <Text size="xs" c="dimmed">
                  The modal opens over this specimen; closing returns here.
                </Text>
              </Stack>
            </Specimen>
          </DemoStack>
        </UIProvider>
      );
    }),
};

export const ErosionMigrationAndLevels: Story = {
  name: "Erosion board, migration and levels in play",
  render: () =>
    solidStory(() => (
      <UIProvider>
        <DemoStack>
          <Specimen label="Erosion · migration · levels" detail={`${FROZEN_LABEL} · LevelsInPlayContent is the standalone form (no context needed)`}>
            <Stack gap="md">
              <NiftyWallErosionBoard walls={wallsWithMap} symbol="NIFTY" asOf="2026-10-21T09:53:00+05:30" />
              <NiftyWallMigration rows={migrationRows()} />
              <LevelsInPlayContent report={storyReport()} sensex={sensex} walls={walls} />
              <Text size="xs" c="dimmed">
                Empty erosion board (null payload):
              </Text>
              <NiftyWallErosionBoard walls={null} symbol="NIFTY" />
              <NiftyWallMigration rows={[]} />
            </Stack>
          </Specimen>
        </DemoStack>
      </UIProvider>
    )),
};
