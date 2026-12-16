import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Box, Button, Text } from "@/ui";
import { NiftyWallsCard } from "@/pages/report/NiftyWallsCard";
import { NiftyWallsExpanded } from "@/pages/report/NiftyWallsExpanded";
import { NiftyWallErosionBoard } from "@/pages/report/NiftyWallErosionBoard";
import { NiftyWallMigration } from "@/pages/report/NiftyWallMigration";
import { LevelsInPlayContent } from "@/pages/report/LevelsInPlay";
import { solidStory } from "@/stories/solidStory";
import { DeskFrame, DeskSection } from "./ReportFrame";
import { FROZEN_LABEL, migrationRows, sensex, storyReport, walls, wallsWithMap } from "./reportStoryFixtures";

const meta: Meta = {
  title: "Report/Walls",
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen",
    docs: {
      description: {
        component:
          "Option-walls surfaces at full desk width (1600px specimen) as composed panels: the " +
          "walls card (read/stats/table/history subparts render inside it), the expanded walls " +
          "modal (header/stat strip/tables/sequences/readout inside it), the erosion board, wall " +
          "migration and levels-in-play. X-axis/legend subfiles are not given separate stories; " +
          "the skeleton/empty subpart is the card's own null branch, shown in the empty story.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

export const WallsCardLoaded: Story = {
  name: "Walls card · loaded and compact",
  parameters: {
    docs: {
      description: {
        story:
          "Full walls band (call wall 25,900 eroding −13.9%/60m, put wall 25,600 intact) then the " +
          "collapsed one-glance compact band, same frozen payload.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DeskFrame testId="story-report-walls-loaded">
        <DeskSection title="Walls card" detail={FROZEN_LABEL} testId="story-report-walls-card-section">
          <NiftyWallsCard walls={walls} onExpand={() => {}} />
        </DeskSection>
        <DeskSection title="Walls card · compact" detail="collapsed one-glance band" testId="story-report-walls-card-compact">
          <NiftyWallsCard walls={walls} onExpand={() => {}} compact />
        </DeskSection>
      </DeskFrame>
    )),
};

export const WallsCardEmpty: Story = {
  name: "Walls card · empty states",
  parameters: {
    docs: {
      description: {
        story:
          "The three null-payload branches: unavailable in replay, recorder did not persist walls, " +
          "and load-failed with a Retry button wired to the readout below it.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [note, setNote] = createSignal("Retry has not been pressed in this specimen.");
      return (
        <DeskFrame testId="story-report-walls-empty">
          <DeskSection title="Unavailable in replay" detail="no walls tape recorded for this replay minute" testId="story-report-walls-replay">
            <NiftyWallsCard walls={null} onExpand={() => {}} unavailableInReplay emptyText="No walls tape was recorded for this replay minute." />
          </DeskSection>
          <DeskSection title="No data recorded" detail="recorder did not persist walls for this session" testId="story-report-walls-nodata">
            <NiftyWallsCard walls={null} onExpand={() => {}} noDataRecorded emptyText="The recorder did not persist walls for this session." />
          </DeskSection>
          <DeskSection title="Load failed" detail="retry is wired to the readout" testId="story-report-walls-failed">
            <NiftyWallsCard
              walls={null}
              onExpand={() => {}}
              loadFailed
              emptyText="Walls endpoint returned no payload."
              onRetry={() => setNote("Retry requested — frozen specimen, payload unchanged.")}
            />
            <Text size="xs" c="dimmed">
              {note()}
            </Text>
          </DeskSection>
        </DeskFrame>
      );
    }),
};

export const WallsExpandedModal: Story = {
  name: "Walls expanded modal · MAP and DATA",
  parameters: {
    docs: {
      description: {
        story:
          "Modal opens over the specimen from a live signal; close/reopen and the MAP↔DATA payload " +
          "toggle (wallsWithMap vs the map-less walls payload) are both wired buttons.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [open, setOpen] = createSignal(true);
      const [withMap, setWithMap] = createSignal(true);
      return (
        <DeskFrame testId="story-report-walls-expanded">
          <DeskSection title="Expanded walls modal" detail="close/reopen and MAP↔DATA are live signals" testId="story-report-walls-expanded-section">
            <Box className="flex flex-wrap gap-2">
              <Button size="xs" onClick={() => setOpen(true)}>
                Reopen walls modal
              </Button>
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
          </DeskSection>
        </DeskFrame>
      );
    }),
};

export const ErosionMigrationAndLevels: Story = {
  name: "Erosion board · migration · levels in play",
  parameters: {
    docs: {
      description: {
        story:
          "Erosion board (as of 09:53 IST), wall migration over the frozen tape, and LevelsInPlayContent " +
          "(the standalone form, no context needed) with the SENSEX block — then the empty erosion " +
          "board and empty migration. All at desk width.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DeskFrame testId="story-report-walls-erosion">
        <DeskSection title="Wall erosion board" detail="as of 2026-10-21 09:53 IST" testId="story-report-walls-erosion-section">
          <NiftyWallErosionBoard walls={wallsWithMap} symbol="NIFTY" asOf="2026-10-21T09:53:00+05:30" />
        </DeskSection>
        <DeskSection title="Wall migration" detail="frozen tape rows" testId="story-report-walls-migration-section">
          <NiftyWallMigration rows={migrationRows()} />
        </DeskSection>
        <DeskSection title="Levels in play" detail="standalone content · NIFTY + SENSEX" testId="story-report-walls-levels-section">
          <LevelsInPlayContent report={storyReport()} sensex={sensex} walls={walls} />
        </DeskSection>
        <DeskSection title="Empty forms" detail="null payload · no migration rows" testId="story-report-walls-empty-forms">
          <NiftyWallErosionBoard walls={null} symbol="NIFTY" />
          <NiftyWallMigration rows={[]} />
        </DeskSection>
      </DeskFrame>
    )),
};
