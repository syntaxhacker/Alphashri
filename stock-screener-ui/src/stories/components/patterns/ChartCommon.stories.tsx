import type { Meta, StoryObj } from "@storybook/html-vite";
import { createSignal } from "solid-js";
import { Box, Button, Group, Stack, Text } from "@/ui";
import { ColumnPicker, type ColumnPickerItem } from "@/components/common/ColumnPicker";
import { CorrelationHeatmap } from "@/components/common/CorrelationHeatmap";
import { EChart } from "@/components/common/EChart";
import { PanelModal } from "@/components/common/PanelModal";
import * as palette from "@/ui/palette";
import { solidStory } from "@/stories/solidStory";
import { DemoPanel, DemoStack, Specimen } from "../app/StoryFrame";

const FIXTURE_LABEL = "frozen chart options and matrices · echarts loads lazily in the browser";

const meta: Meta = {
  title: "Patterns/Common Chart Widgets",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "Shared chart widgets used by the pattern/chart-dock surfaces: EChart (lazy ECharts host), " +
          "CorrelationHeatmap, PanelModal (modal and drawer variants) and ColumnPicker. All render from " +
          "props with real local signal state; no story calls an API. PreviewChartProvider is classified " +
          "provider-only and intentionally has no direct specimen: it renders no presentational surface of " +
          "its own, and its hover/expanded outputs are already covered by the ChartPreviews stories.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

const lineOption = (label: string, data: number[], color: string) => ({
  animation: false,
  title: { text: label, textStyle: { color: palette.TEXT, fontSize: 12 } },
  tooltip: { trigger: "axis" },
  xAxis: { type: "category", data: ["09:15", "10:00", "10:45", "11:30", "12:15", "13:00"] },
  yAxis: { type: "value", scale: true },
  series: [{ name: label, type: "line", smooth: true, data, lineStyle: { color }, itemStyle: { color } }],
});

export const EChartHost: Story = {
  render: () =>
    solidStory(() => {
      const [rising, setRising] = createSignal(true);
      const option = () =>
        rising()
          ? lineOption("NIFTY · rising session", [23412, 23438, 23462, 23481, 23508, 23544], palette.POSITIVE)
          : lineOption("BANKNIFTY · falling session", [50182, 50146, 50094, 50088, 50072, 49984], palette.NEGATIVE);
      return (
        <DemoStack>
          <DemoPanel title="EChart host" detail={FIXTURE_LABEL} meta="option swaps repaint in place" testId="story-echart-frame">
            <Stack gap="sm">
              <Group gap="sm" align="center">
                <Button size="sm" onClick={() => setRising((v) => !v)}>
                  {rising() ? "Show falling session" : "Show rising session"}
                </Button>
                <Text size="xs" c="dimmed" aria-live="polite">{rising() ? "NIFTY rising" : "BANKNIFTY falling"}</Text>
              </Group>
              <Box style={{ height: "260px" }}>
                <EChart option={option()} data-testid="story-echart" />
              </Box>
            </Stack>
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const CorrelationHeatmapStates: Story = {
  render: () =>
    solidStory(() => (
      <DemoStack>
        <DemoPanel title="Correlation heatmap" detail={FIXTURE_LABEL} meta="loaded · loading · empty" testId="story-correlation-frame">
          <Stack gap="md">
            <Specimen label="Loaded 3×3 matrix">
              <Box style={{ height: "300px", display: "flex", "flex-direction": "column" }}>
                <CorrelationHeatmap
                  matrix={[
                    [1, 0.62, -0.21],
                    [0.62, 1, 0.44],
                    [-0.21, 0.44, 1],
                  ]}
                  symbols={["RELIANCE", "TCS", "INFY"]}
                  testId="story-correlation-loaded"
                />
              </Box>
            </Specimen>
            <Specimen label="Loading">
              <CorrelationHeatmap matrix={[]} symbols={[]} isLoading testId="story-correlation-loading" />
            </Specimen>
            <Specimen label="Empty">
              <CorrelationHeatmap matrix={[]} symbols={[]} testId="story-correlation-empty" />
            </Specimen>
          </Stack>
        </DemoPanel>
      </DemoStack>
    )),
};

export const PanelModalVariants: Story = {
  render: () =>
    solidStory(() => {
      const [modalOpen, setModalOpen] = createSignal(true);
      const [drawerOpen, setDrawerOpen] = createSignal(false);
      return (
        <DemoStack>
          <DemoPanel title="Panel modal" detail={FIXTURE_LABEL} meta="compact modal · right drawer" testId="story-panel-modal-frame">
            <Group gap="sm" align="center">
              <Button size="sm" onClick={() => setModalOpen(true)}>Reopen modal</Button>
              <Button size="sm" variant="outline" onClick={() => setDrawerOpen(true)}>Open drawer</Button>
            </Group>
            <PanelModal
              open={modalOpen()}
              title="Pattern scan summary"
              autoHeight
              maxWidth={560}
              onClose={() => setModalOpen(false)}
              actions={<Button size="xs" onClick={() => setModalOpen(false)}>Done</Button>}
            >
              <Stack gap="xs">
                <Text size="sm">48 patterns in view across the Nifty 500 universe.</Text>
                <Text size="xs" c="dimmed">The compact pager hugs this content instead of filling the viewport.</Text>
              </Stack>
            </PanelModal>
            <PanelModal
              open={drawerOpen()}
              variant="drawer"
              drawerWidth={420}
              title="Symbol detail drawer"
              onClose={() => setDrawerOpen(false)}
            >
              <Text size="sm">Drawer variant: full-height rail pinned to the right edge, capped at 74vw.</Text>
            </PanelModal>
          </DemoPanel>
        </DemoStack>
      );
    }),
};

export const ColumnPickerControl: Story = {
  render: () =>
    solidStory(() => {
      const [items, setItems] = createSignal<ColumnPickerItem[]>([
        { id: "symbol", label: "Symbol", visible: true, locked: true },
        { id: "name", label: "Name", visible: true },
        { id: "price", label: "Price", visible: false },
        { id: "chg", label: "Chg %", visible: true },
      ]);
      const onToggle = (id: string, visible: boolean) =>
        setItems((prev) => prev.map((item) => (item.id === id ? { ...item, visible } : item)));
      const onMove = (from: number, to: number) =>
        setItems((prev) => {
          const next = [...prev];
          const [moved] = next.splice(from, 1);
          if (moved) next.splice(to, 0, moved);
          return next;
        });
      const onReset = () =>
        setItems([
          { id: "symbol", label: "Symbol", visible: true, locked: true },
          { id: "name", label: "Name", visible: true },
          { id: "price", label: "Price", visible: false },
          { id: "chg", label: "Chg %", visible: true },
        ]);
      return (
        <DemoStack>
          <DemoPanel title="Column picker" detail={FIXTURE_LABEL} meta="toggle · keyboard reorder · drag reorder · reset" testId="story-column-picker-frame">
            <Stack gap="sm">
              <Group gap="sm" align="center">
                <ColumnPicker items={items()} tableId="story-pattern-results" onMove={onMove} onToggle={onToggle} onReset={onReset} />
                <Text size="xs" c="dimmed" aria-live="polite">
                  {`order: ${items().map((i) => i.id).join(" → ")} · visible: ${items().filter((i) => i.visible).length}/${items().length}`}
                </Text>
              </Group>
              <Text size="xs" c="dimmed">Open the picker, toggle columns, then reorder with the drag handles or ArrowUp/ArrowDown.</Text>
            </Stack>
          </DemoPanel>
        </DemoStack>
      );
    }),
};
