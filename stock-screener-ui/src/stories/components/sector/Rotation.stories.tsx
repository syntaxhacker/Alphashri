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
          "RS percentile (x) against momentum percentile (y) on percentile domains centred on 50. " +
          "Each sector carries its last-12 weekly trail fading from the head towards older " +
          "points, tracing the clockwise rotation Leading → Weakening → Lagging → Improving. " +
          "Finance is selected, so its dot carries the cream ring and bold label and its trail " +
          "reads stronger; quadrant captions sit in the corners.",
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
            <ChartStage height={460}>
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
          "Sixteen short trails crossing the centre lines plus four extreme anchors: the " +
          "percentile domains stretch to the anchors while the centre cluster stays legible. " +
          "Electronic Technology is selected.",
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
            <ChartStage height={460}>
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
          "The same twenty sectors with empty trails: the degraded heads-only picture the " +
          "chart falls back to until rotation history is served — dots only, no tails or " +
          "trail deltas in the tooltip.",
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
            <ChartStage height={460}>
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
        story: "No groups leaves the chart shell with quadrant captions and a 50-centred domain.",
      },
    },
  },
  render: () =>
    solidStory(() => (
      <DemoStack width={1024}>
        <DemoPanel title="Rotation map · empty" testId="story-rotation-rrg-empty-frame">
          <ChartStage height={460}>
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
          "Six-column ranked board (Group with covered count, Δ rank, 1M return with signed " +
          "bar, RS %ile and Mom %ile percentile tracks, and State chips — filled for the RRG " +
          "quadrant, outline for the status signal), defaulted to 1M return descending; the " +
          "detail panel follows the same selection signal. Picking another row updates both. " +
          "Finance is a sector row, so no members button shows.",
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
          "Twenty-group board at the default sort — 1M return descending, ties by group name, " +
          "non-finite returns last. Columns: Group with its covered-stock count, Δ rank glyph " +
          "(RS 1M rank minus RS 1W rank), the period return with a signed bar scaled to the " +
          "largest |return| in view, RS %ile and Mom %ile percentile tracks plotted against the " +
          "50 centre tick, and State chips (filled quadrant, outline status). Every sortable " +
          "header cycles descending → ascending → the default return order. Industrial " +
          "Services (12th by 1M return) starts selected; Transportation shows the flat 0.0% " +
          "return and Non-Energy Minerals the missing-return — at the foot of the board.",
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
          "The same twenty groups squeezed into a 300px frame: the header row stays stuck " +
          "while the rows scroll beneath it, the Scroll ↓ cue marks the rows still below, " +
          "and all six columns hold their alignment through the scroll. Finance is selected.",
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
          "No groups keeps the sticky six-column header and renders the explicit No groups " +
          "row beneath it.",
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
          "changes only the Return column (value, signed bar, and the default return sort) — " +
          "Δ rank, the RS %ile / Mom %ile tracks and the State chips stay on their fixed " +
          "reads (the RRG percentile basis is always RS 1M), so switching 1M → 1W reorders " +
          "rows by the week without moving their quadrant or status chips.",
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
