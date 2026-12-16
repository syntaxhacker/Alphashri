import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Box, Stack, Text } from "@/ui";
import { RotationRrg } from "@/components/sector/RotationRrg";
import { RotationBoard } from "@/components/sector/RotationBoard";
import { RotationMatrix } from "@/components/sector/RotationMatrix";
import { RotationDetail } from "@/components/sector/RotationDetail";
import { RankedBoard } from "@/components/sector/rotation/RankedBoard";
import { MultiPeriodHeatmap } from "@/components/sector/rotation/MultiPeriodHeatmap";
import type { RotationRow } from "@/types/rotation";
import { solidStory } from "@/stories/solidStory";
import { ChartStage } from "../charts/ChartStage";
import { SectorFrame, SectorSection } from "./SectorFrame";
import {
  ROTATION_BOARD_ROWS,
  ROTATION_RRG_DENSE_ROWS,
  ROTATION_RRG_ROWS,
  ROTATION_ROWS,
  SECTOR_SNAPSHOT_LABEL,
} from "./fixtures";

const meta: Meta = {
  title: "App/Sector/Rotation",
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen",
    docs: {
      description: {
        component:
          "Presentational rotation surfaces from src/components/sector at full page width (1600px " +
          "specimen): RotationRrg (ECharts RRG scatter in a 560px stage), RotationBoard/RankedBoard, " +
          "RotationMatrix/MultiPeriodHeatmap, and RotationDetail at its real rail width. " +
          "RotationBoard and RotationMatrix are thin delegations to RankedBoard and " +
          "MultiPeriodHeatmap respectively, so both names are storied against the same fixture rows. " +
          "Selection is signal-driven. The fetch-owning RotationTab container is excluded — see " +
          "Coverage Notes (and the composed SectorPage story).",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const rowById = (id: string): RotationRow => ROTATION_ROWS.find((row) => row.id === id)!;

export const RrgLoaded: Story = {
  name: "RotationRrg · loaded, Finance selected",
  parameters: {
    docs: {
      description: {
        story:
          "RS percentile (x) against momentum percentile (y) on data-padded percentile domains that " +
          "always contain the 50 benchmark crosshair. Every head carries its short sector name; " +
          "Finance is selected (larger head, cream ring/halo, bold label, last-12 weekly trail with " +
          "tapered curve, weekly dots and terminal arrowhead). Quadrant fields are tinted with corner " +
          "caption pills; the plot fills the full-width stage.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [selected, setSelected] = createSignal<string | null>("sector:finance");
      return (
        <SectorFrame testId="story-rotation-rrg-frame">
          <SectorSection title="Rotation map · RRG" detail={SECTOR_SNAPSHOT_LABEL} testId="story-rotation-rrg-section">
            <ChartStage height={560}>
              <RotationRrg rows={ROTATION_RRG_ROWS} selectedId={selected()} onSelect={setSelected} />
            </ChartStage>
          </SectorSection>
        </SectorFrame>
      );
    }),
};

export const RrgDenseCentre: Story = {
  name: "RotationRrg · dense centre cluster",
  parameters: {
    docs: {
      description: {
        story:
          "Sixteen centre heads plus four extreme anchors: the anchors stretch the axes while the " +
          "centre cluster resolves via display jitter and de-collided labels. Only the selected " +
          "sector's tapered trail is drawn (Electronic Technology selected).",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [selected, setSelected] = createSignal<string | null>("sector:electronic-technology");
      return (
        <SectorFrame testId="story-rotation-rrg-dense-frame">
          <SectorSection title="Rotation map · dense centre" detail={SECTOR_SNAPSHOT_LABEL} testId="story-rotation-rrg-dense-section">
            <ChartStage height={560}>
              <RotationRrg rows={ROTATION_RRG_DENSE_ROWS} selectedId={selected()} onSelect={setSelected} />
            </ChartStage>
          </SectorSection>
        </SectorFrame>
      );
    }),
};

export const RrgNoTrail: Story = {
  name: "RotationRrg · heads only (no trail)",
  parameters: {
    docs: {
      description: {
        story:
          "The same twenty sectors with empty trails: labelled uniform heads only, no selected trail " +
          "and no trail delta in the tooltip. Finance remains the emphasised selected head.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [selected, setSelected] = createSignal<string | null>("sector:finance");
      const headsOnly = ROTATION_RRG_ROWS.map((row) => ({ ...row, trail: [] }));
      return (
        <SectorFrame testId="story-rotation-rrg-no-trail-frame">
          <SectorSection title="Rotation map · heads only" detail={SECTOR_SNAPSHOT_LABEL} testId="story-rotation-rrg-no-trail-section">
            <ChartStage height={560}>
              <RotationRrg rows={headsOnly} selectedId={selected()} onSelect={setSelected} />
            </ChartStage>
          </SectorSection>
        </SectorFrame>
      );
    }),
};

export const RrgEmpty: Story = {
  name: "RotationRrg · empty",
  parameters: {
    docs: {
      description: { story: "No groups leaves the explicit empty state inside the chart shell." },
    },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame testId="story-rotation-rrg-empty-frame">
        <SectorSection title="Rotation map · RRG" detail="empty · no groups" testId="story-rotation-rrg-empty-section">
          <ChartStage height={560}>
            <RotationRrg rows={[]} selectedId={null} onSelect={() => undefined} />
          </ChartStage>
        </SectorSection>
      </SectorFrame>
    )),
};

export const BoardWithDetailSelected: Story = {
  name: "RotationBoard + RotationDetail · Finance selected",
  parameters: {
    docs: {
      description: {
        story:
          "Board and detail composed side by side at page width as in RotationTab: the quadrant- " +
          "grouped board (Leading→Improving→Weakening→Lagging sticky headers with counts, 1M return " +
          "with signed bar, plain RS % / Mom % and one quadrant State chip) takes the flex column; " +
          "the detail panel sits at its 380px rail width and follows the same selection signal. " +
          "Finance is a sector row, so no members button shows.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [selected, setSelected] = createSignal<string | null>("sector:finance");
      const selectedRow = () => ROTATION_ROWS.find((row) => row.id === selected()) ?? null;
      return (
        <SectorFrame testId="story-rotation-board-frame">
          <Box className="flex flex-col gap-4 lg:flex-row" data-testid="story-rotation-board-detail-row">
            <Box className="min-w-0 flex-1">
              <SectorSection title="Rotation board · 1M" detail={SECTOR_SNAPSHOT_LABEL} testId="story-rotation-board-section">
                <RotationBoard rows={ROTATION_ROWS} selectedId={selected()} onSelect={setSelected} period="1M" />
              </SectorSection>
            </Box>
            <Box style={{ width: "380px", "max-width": "100%" }} className="shrink-0">
              <SectorSection title="Rotation detail" detail="380px rail · follows selection" testId="story-rotation-detail-section">
                <RotationDetail row={selectedRow()} onOpenMembers={() => undefined} onSymbolClick={() => undefined} />
              </SectorSection>
            </Box>
          </Box>
        </SectorFrame>
      );
    }),
};

export const BoardDefault: Story = {
  name: "RotationBoard · default sort, mid-list selected",
  parameters: {
    docs: {
      description: {
        story:
          "Twenty-group board at the grouped default — sticky quadrant headers with counts, distance- " +
          "from-centre descending, position in flat order. Every sortable header cycles descending → " +
          "ascending → grouped. Industrial Services starts selected; Transportation shows the flat " +
          "0.0% return and Non-Energy Minerals the missing-return —.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [selected, setSelected] = createSignal<string | null>("sector:industrial-services");
      return (
        <SectorFrame testId="story-rotation-board-default-frame">
          <SectorSection title="Rotation board · 1M" detail={SECTOR_SNAPSHOT_LABEL} badge={ROTATION_BOARD_ROWS.length} testId="story-rotation-board-default-section">
            <RotationBoard rows={ROTATION_BOARD_ROWS} selectedId={selected()} onSelect={setSelected} period="1M" />
          </SectorSection>
        </SectorFrame>
      );
    }),
};

export const BoardDenseCluster: Story = {
  name: "RotationBoard · dense cluster, constrained height",
  parameters: {
    docs: {
      description: {
        story:
          "The same twenty groups squeezed into a 300px stage: the column header and each quadrant " +
          "group header stay stuck while rows scroll beneath them, and all columns hold alignment " +
          "through the scroll. Finance is selected.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [selected, setSelected] = createSignal<string | null>("sector:finance");
      return (
        <SectorFrame testId="story-rotation-board-dense-frame">
          <SectorSection title="Rotation board · constrained height" detail="300px stage · sticky headers hold" testId="story-rotation-board-dense-section">
            <ChartStage height={300}>
              <RotationBoard rows={ROTATION_BOARD_ROWS} selectedId={selected()} onSelect={setSelected} period="1M" />
            </ChartStage>
          </SectorSection>
        </SectorFrame>
      );
    }),
};

export const BoardEmpty: Story = {
  name: "RotationBoard · empty",
  parameters: {
    docs: {
      description: {
        story:
          "No groups keeps the sticky column header and renders the explicit No groups row beneath " +
          "it, with no group headers.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame testId="story-rotation-board-empty-frame">
        <SectorSection title="Rotation board · 1M" detail="empty · no groups" testId="story-rotation-board-empty-section">
          <RotationBoard rows={[]} selectedId={null} onSelect={() => undefined} period="1M" />
        </SectorSection>
      </SectorFrame>
    )),
};

export const RankedBoardOneWeek: Story = {
  name: "RankedBoard · 1W period",
  parameters: {
    docs: {
      description: {
        story:
          "The board renderer behind RotationBoard at a different period: the period prop changes only " +
          "the Return column and resets any explicit sort to the quadrant-grouped default; Δ rank, RS % / " +
          "Mom % and the quadrant chip stay fixed (RRG basis is always RS 1M).",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [selected, setSelected] = createSignal<string | null>("theme:defence");
      return (
        <SectorFrame testId="story-ranked-board-frame">
          <SectorSection title="Ranked board · 1W" detail={SECTOR_SNAPSHOT_LABEL} testId="story-ranked-board-section">
            <RankedBoard rows={ROTATION_ROWS} selectedId={selected()} onSelect={setSelected} period="1W" />
          </SectorSection>
        </SectorFrame>
      );
    }),
};

export const MatrixLoaded: Story = {
  name: "RotationMatrix · loaded, Defence selected",
  parameters: {
    docs: {
      description: {
        story:
          "Multi-period heatmap behind RotationMatrix at page width: rows sorted by 1M descending, " +
          "every period a signed direct label on its tint. Defence is selected.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [selected, setSelected] = createSignal<string | null>("theme:defence");
      return (
        <SectorFrame testId="story-rotation-matrix-frame">
          <SectorSection title="Rotation matrix · 1D–1Y" detail={SECTOR_SNAPSHOT_LABEL} testId="story-rotation-matrix-section">
            <RotationMatrix rows={ROTATION_ROWS} selectedId={selected()} onSelect={setSelected} />
          </SectorSection>
        </SectorFrame>
      );
    }),
};

export const MultiPeriodHeatmapDirect: Story = {
  name: "MultiPeriodHeatmap · direct",
  parameters: {
    docs: {
      description: {
        story:
          "The renderer behind RotationMatrix storied directly, with no selection, so the unselected " +
          "row treatment and tints read on their own.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame testId="story-multiperiod-heatmap-frame">
        <SectorSection title="Multi-period heatmap" detail={SECTOR_SNAPSHOT_LABEL} testId="story-multiperiod-section">
          <MultiPeriodHeatmap rows={ROTATION_ROWS} selectedId={null} onSelect={() => undefined} />
        </SectorSection>
      </SectorFrame>
    )),
};

export const MatrixEmpty: Story = {
  name: "RotationMatrix · empty",
  parameters: {
    docs: {
      description: { story: "No groups above the member floor renders the explicit No groups row." },
    },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame testId="story-rotation-matrix-empty-frame">
        <SectorSection title="Rotation matrix · 1D–1Y" detail="empty · no groups" testId="story-rotation-matrix-empty-section">
          <RotationMatrix rows={[]} selectedId={null} onSelect={() => undefined} />
        </SectorSection>
      </SectorFrame>
    )),
};

export const DetailThemeRow: Story = {
  name: "RotationDetail · Defence theme row",
  parameters: {
    docs: {
      description: {
        story:
          "At its real 380px rail width: a theme row with a slug gets the members affordance; the readout " +
          "below proves the click target without opening the fetch-bound drawer.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [opened, setOpened] = createSignal("—");
      return (
        <SectorFrame width={480} testId="story-rotation-detail-theme-frame">
          <SectorSection title="Rotation detail · theme" detail="480px specimen · rail panel" testId="story-rotation-detail-theme-section">
            <RotationDetail row={rowById("theme:defence")} onOpenMembers={(row) => setOpened(row.name)} onSymbolClick={() => undefined} />
            <Text size="xs" c="dimmed" data-testid="story-rotation-detail-members">
              Members requested: {opened()}
            </Text>
            <Stack gap="xs">
              <Text size="xs" c="dimmed">
                Theme rows carry the members button; sector rows (next story) do not.
              </Text>
            </Stack>
          </SectorSection>
        </SectorFrame>
      );
    }),
};

export const DetailSectorRow: Story = {
  name: "RotationDetail · Finance sector row",
  parameters: {
    docs: {
      description: {
        story:
          "At rail width: sector rows show metrics, period return bars and top movers but no members " +
          "button — that affordance is theme-only.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame width={480} testId="story-rotation-detail-sector-frame">
        <SectorSection title="Rotation detail · sector" detail="480px specimen · rail panel" testId="story-rotation-detail-sector-section">
          <RotationDetail row={rowById("sector:finance")} onOpenMembers={() => undefined} onSymbolClick={() => undefined} />
        </SectorSection>
      </SectorFrame>
    )),
};

export const DetailNoSelection: Story = {
  name: "RotationDetail · nothing selected",
  parameters: {
    docs: {
      description: {
        story: "A null row keeps the panel header and tells the reader to pick a row elsewhere.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <SectorFrame width={480} testId="story-rotation-detail-empty-frame">
        <SectorSection title="Rotation detail · no selection" detail="480px specimen · rail panel" testId="story-rotation-detail-empty-section">
          <RotationDetail row={null} onOpenMembers={() => undefined} />
        </SectorSection>
      </SectorFrame>
    )),
};
