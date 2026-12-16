import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Text } from "@/ui";
import { RotationRrg } from "@/components/sector/RotationRrg";
import { RotationBoard } from "@/components/sector/RotationBoard";
import { RotationMatrix } from "@/components/sector/RotationMatrix";
import { RotationDetail } from "@/components/sector/RotationDetail";
import { RankedBoard } from "@/components/sector/rotation/RankedBoard";
import { MultiPeriodHeatmap } from "@/components/sector/rotation/MultiPeriodHeatmap";
import type { RotationRow } from "@/types/rotation";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack } from "../app/StoryFrame";
import { ChartStage } from "../charts/ChartStage";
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
    docs: {
      description: {
        component:
          "Presentational rotation surfaces from src/components/sector: RotationRrg (ECharts RRG " +
          "scatter), RotationBoard/RankedBoard, RotationMatrix/MultiPeriodHeatmap, and " +
          "RotationDetail. RotationBoard and RotationMatrix are thin delegations to RankedBoard " +
          "and MultiPeriodHeatmap respectively, so both names are storied against the same " +
          "fixture rows. Selection is signal-driven. The fetch-owning RotationTab container is " +
          "excluded — see Coverage Notes.",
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
          "RS percentile (x) against momentum percentile (y) on data-padded percentile domains " +
          "that always contain the 50 benchmark crosshair. Every head carries its short sector " +
          "name (de-collided placement, selected emphasised); Finance is selected, so its head " +
          "is larger with a cream ring/halo and bold label, and its last-12 weekly trail is the " +
          "designed tail: smooth curve tapering by age with weekly dots and a terminal arrowhead. " +
          "Quadrant fields are tinted with corner caption pills; the plot fills the frame.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [selected, setSelected] = createSignal<string | null>("sector:finance");
      return (
        <DemoStack width={1024}>
          <DemoPanel
            title="Rotation map · RRG"
            detail={SECTOR_SNAPSHOT_LABEL}
            testId="story-rotation-rrg-frame"
          >
            <ChartStage height={540}>
              <RotationRrg
                rows={ROTATION_RRG_ROWS}
                selectedId={selected()}
                onSelect={setSelected}
              />
            </ChartStage>
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const RrgDenseCentre: Story = {
  name: "RotationRrg · dense centre cluster",
  parameters: {
    docs: {
      description: {
        story:
          "Sixteen centre heads plus four extreme anchors on data-padded domains: the anchors " +
          "stretch the axes while the centre cluster resolves via display jitter for " +
          "near-coincident heads and de-collided labels around the pile. Every head is labelled " +
          "where the placement engine finds room (hover reveals any suppressed label); only the " +
          "selected sector's tapered trail is drawn. Electronic Technology is selected (larger " +
          "head, cream ring/halo, bold label).",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [selected, setSelected] = createSignal<string | null>(
        "sector:electronic-technology",
      );
      return (
        <DemoStack width={1024}>
          <DemoPanel
            title="Rotation map · dense centre"
            detail={SECTOR_SNAPSHOT_LABEL}
            testId="story-rotation-rrg-dense-frame"
          >
            <ChartStage height={540}>
              <RotationRrg
                rows={ROTATION_RRG_DENSE_ROWS}
                selectedId={selected()}
                onSelect={setSelected}
              />
            </ChartStage>
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const RrgNoTrail: Story = {
  name: "RotationRrg · heads only (no trail)",
  parameters: {
    docs: {
      description: {
        story:
          "The same twenty sectors with empty trails: the heads-only picture until rotation " +
          "history is served — labelled uniform heads only, no selected trail and no trail " +
          "delta in the tooltip. Finance remains the emphasised selected head.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [selected, setSelected] = createSignal<string | null>("sector:finance");
      const headsOnly = ROTATION_RRG_ROWS.map((row) => ({ ...row, trail: [] }));
      return (
        <DemoStack width={1024}>
          <DemoPanel
            title="Rotation map · heads only"
            detail={SECTOR_SNAPSHOT_LABEL}
            testId="story-rotation-rrg-no-trail-frame"
          >
            <ChartStage height={540}>
              <RotationRrg rows={headsOnly} selectedId={selected()} onSelect={setSelected} />
            </ChartStage>
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const RrgEmpty: Story = {
  name: "RotationRrg · empty",
  parameters: {
    docs: {
      description: {
        story: "No groups leaves the explicit empty state inside the chart shell.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1024}>
        <DemoPanel title="Rotation map · empty" testId="story-rotation-rrg-empty-frame">
          <ChartStage height={540}>
            <RotationRrg rows={[]} selectedId={null} onSelect={() => undefined} />
          </ChartStage>
        </DemoPanel>
      </DemoStack>
    )),
};

export const BoardWithDetailSelected: Story = {
  name: "RotationBoard + RotationDetail · Finance selected",
  parameters: {
    docs: {
      description: {
        story:
          "Quadrant-grouped ranked board (Leading→Improving→Weakening→Lagging sticky group " +
          "headers with counts, distance-from-centre descending within a group): columns are " +
          "position, Group with covered count, Δ rank, the 1M return with signed bar, plain " +
          "RS % and Mom % numbers, and a single State chip for the RRG quadrant (status lives " +
          "in the detail panel only). The leading checkbox hides a group from the RRG. " +
          "Clicking a header flattens the groups into that column's sort. The detail panel " +
          "follows the same selection signal. Finance is a sector row, so no members button shows.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [selected, setSelected] = createSignal<string | null>("sector:finance");
      const selectedRow = () => ROTATION_ROWS.find((row) => row.id === selected()) ?? null;
      return (
        <DemoStack width={1024}>
          <DemoPanel title="Rotation board · 1M" testId="story-rotation-board-frame">
            <RotationBoard
              rows={ROTATION_ROWS}
              selectedId={selected()}
              onSelect={setSelected}
              period="1M"
            />
          </DemoPanel>
          <DemoPanel title="Rotation detail" testId="story-rotation-detail-board-frame">
            <RotationDetail
              row={selectedRow()}
              onOpenMembers={() => undefined}
              onSymbolClick={() => undefined}
            />
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const BoardDefault: Story = {
  name: "RotationBoard · default sort, mid-list selected",
  parameters: {
    docs: {
      description: {
        story:
          "Twenty-group board at the grouped default — Leading→Improving→Weakening→Lagging " +
          "sticky headers with counts, distance-from-centre descending within each group, " +
          "position number in that flat order. Columns: RRG-visibility checkbox, #, Group " +
          "with its covered-stock count, Δ rank glyph (RS 1M rank minus RS 1W rank), the " +
          "period return with a signed bar scaled to the largest |return| in view, plain " +
          "RS % / Mom % numbers, and one quadrant State chip. Every sortable header cycles " +
          "descending → ascending → back to grouped. Industrial Services starts selected " +
          "(last of the Improving group by distance); Transportation shows the flat 0.0% " +
          "return and Non-Energy Minerals the missing-return —.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [selected, setSelected] = createSignal<string | null>("sector:industrial-services");
      return (
        <DemoStack width={1024}>
          <DemoPanel
            title="Rotation board · 1M"
            detail={SECTOR_SNAPSHOT_LABEL}
            testId="story-rotation-board-default-frame"
          >
            <RotationBoard
              rows={ROTATION_BOARD_ROWS}
              selectedId={selected()}
              onSelect={setSelected}
              period="1M"
            />
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const BoardDenseCluster: Story = {
  name: "RotationBoard · dense cluster, constrained height",
  parameters: {
    docs: {
      description: {
        story:
          "The same twenty groups squeezed into a 300px frame: the column header and each " +
          "quadrant group header stay stuck while rows scroll beneath them (styled scrollbar, " +
          "no scroll cue), and all columns hold their alignment through the scroll. Finance " +
          "is selected.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [selected, setSelected] = createSignal<string | null>("sector:finance");
      return (
        <DemoStack width={1024}>
          <DemoPanel
            title="Rotation board · constrained height"
            detail={SECTOR_SNAPSHOT_LABEL}
            testId="story-rotation-board-dense-frame"
          >
            <ChartStage height={300}>
              <RotationBoard
                rows={ROTATION_BOARD_ROWS}
                selectedId={selected()}
                onSelect={setSelected}
                period="1M"
              />
            </ChartStage>
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const BoardEmpty: Story = {
  name: "RotationBoard · empty",
  parameters: {
    docs: {
      description: {
        story:
          "No groups keeps the sticky column header and renders the explicit No groups " +
          "row beneath it, with no group headers.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1024}>
        <DemoPanel title="Rotation board · empty" testId="story-rotation-board-empty-frame">
          <RotationBoard rows={[]} selectedId={null} onSelect={() => undefined} period="1M" />
        </DemoPanel>
      </DemoStack>
    )),
};

export const RankedBoardOneWeek: Story = {
  name: "RankedBoard · 1W period",
  parameters: {
    docs: {
      description: {
        story:
          "The board renderer behind RotationBoard at a different period: the period prop " +
          "changes only the Return column (value and signed bar) and resets any explicit " +
          "column sort back to the quadrant-grouped default — Δ rank, the plain RS % / " +
          "Mom % numbers and the single quadrant State chip stay on their fixed reads (the " +
          "RRG percentile basis is always RS 1M), so switching 1M → 1W changes the returns " +
          "without moving the grouped order.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [selected, setSelected] = createSignal<string | null>("theme:defence");
      return (
        <DemoStack width={880}>
          <DemoPanel title="Ranked board · 1W" testId="story-ranked-board-frame">
            <RankedBoard
              rows={ROTATION_ROWS}
              selectedId={selected()}
              onSelect={setSelected}
              period="1W"
            />
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const MatrixLoaded: Story = {
  name: "RotationMatrix · loaded, Defence selected",
  parameters: {
    docs: {
      description: {
        story:
          "Multi-period heatmap behind RotationMatrix: rows sorted by 1M descending, every " +
          "period a signed direct label on its tint. Defence is selected.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [selected, setSelected] = createSignal<string | null>("theme:defence");
      return (
        <DemoStack width={1024}>
          <DemoPanel title="Rotation matrix · 1D–1Y" testId="story-rotation-matrix-frame">
            <RotationMatrix rows={ROTATION_ROWS} selectedId={selected()} onSelect={setSelected} />
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const MultiPeriodHeatmapDirect: Story = {
  name: "MultiPeriodHeatmap · direct",
  parameters: {
    docs: {
      description: {
        story:
          "The renderer behind RotationMatrix storied directly, with no selection, so the " +
          "unselected row treatment and tints read on their own.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1024}>
        <DemoPanel title="Multi-period heatmap" testId="story-multiperiod-heatmap-frame">
          <MultiPeriodHeatmap rows={ROTATION_ROWS} selectedId={null} onSelect={() => undefined} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const MatrixEmpty: Story = {
  name: "RotationMatrix · empty",
  parameters: {
    docs: {
      description: {
        story: "No groups above the member floor renders the explicit No groups row.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1024}>
        <DemoPanel title="Rotation matrix · empty" testId="story-rotation-matrix-empty-frame">
          <RotationMatrix rows={[]} selectedId={null} onSelect={() => undefined} />
        </DemoPanel>
      </DemoStack>
    )),
};

export const DetailThemeRow: Story = {
  name: "RotationDetail · Defence theme row",
  parameters: {
    docs: {
      description: {
        story:
          "A theme row with a slug gets the members affordance; the readout below proves the " +
          "click target without opening the fetch-bound drawer.",
      },
    },
  },
  render: () =>
    solidStory(() => {
      const [opened, setOpened] = createSignal("—");
      return (
        <DemoStack width={880}>
          <DemoPanel title="Rotation detail · theme" testId="story-rotation-detail-theme-frame">
            <RotationDetail
              row={rowById("theme:defence")}
              onOpenMembers={(row) => setOpened(row.name)}
              onSymbolClick={() => undefined}
            />
            <Text size="xs" c="dimmed" data-testid="story-rotation-detail-members">
              Members requested: {opened()}
            </Text>
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const DetailSectorRow: Story = {
  name: "RotationDetail · Finance sector row",
  parameters: {
    docs: {
      description: {
        story:
          "Sector rows show metrics, period return bars and top movers but no members button — " +
          "that affordance is theme-only.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={880}>
        <DemoPanel title="Rotation detail · sector" testId="story-rotation-detail-sector-frame">
          <RotationDetail
            row={rowById("sector:finance")}
            onOpenMembers={() => undefined}
            onSymbolClick={() => undefined}
          />
        </DemoPanel>
      </DemoStack>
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
      <DemoStack width={880}>
        <DemoPanel
          title="Rotation detail · no selection"
          testId="story-rotation-detail-empty-frame"
        >
          <RotationDetail row={null} onOpenMembers={() => undefined} />
        </DemoPanel>
      </DemoStack>
    )),
};
