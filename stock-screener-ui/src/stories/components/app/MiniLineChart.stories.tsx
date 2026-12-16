import type { JSX } from "solid-js";
import type { Meta, StoryObj } from "@storybook/html-vite";
import { Box, Group, Stack, Text } from "@/ui";
import {
  MiniLineChart,
  scaleValue,
  seriesBounds,
  type MiniSeries,
} from "@/components/common/charts/MiniLineChart";
import * as palette from "@/ui/palette";
import { solidStory } from "@/stories/solidStory";

/** Gallery frame local to this file (StoryFrame's DemoPanel hides its chrome). */
function Gallery(props: { title: string; note: string; children: JSX.Element }) {
  return (
    <Stack gap="md" style={{ width: "100%", "max-width": "1120px", margin: "0 auto" }}>
      <Stack gap="xs">
        <Text size="lg" fw={700}>{props.title}</Text>
        <Text size="xs" c="dimmed">{props.note}</Text>
      </Stack>
      {props.children}
    </Stack>
  );
}

function Section(props: { title: string; note?: string; children: JSX.Element }) {
  return (
    <div
      class="flex flex-col gap-2 rounded-md border p-4"
      style={{ border: "1px solid var(--color-fin-border)", "background-color": "var(--color-fin-surface-alt)" }}
    >
      <Stack gap="xs">
        <Text size="sm" fw={700} tt="uppercase" style={{ "letter-spacing": "0.08em" }}>{props.title}</Text>
        {props.note ? <Text size="xs" c="dimmed">{props.note}</Text> : null}
      </Stack>
      {props.children}
    </div>
  );
}

function Specimen(props: { label: string; fill?: boolean; children: JSX.Element }) {
  return (
    <div
      class={`flex min-h-20 flex-col justify-center gap-2 p-4 ${props.fill ? "items-stretch" : "items-center"}`}
      style={{ border: "1px solid var(--color-fin-border)", "background-color": "var(--color-fin-surface)", "border-radius": "4px" }}
    >
      <div class={props.fill ? "w-full min-w-0" : ""}>{props.children}</div>
      <Text size="xs" c="dimmed" ta={props.fill ? "left" : "center"}>{props.label}</Text>
    </div>
  );
}

const FIXTURE_LABEL = "frozen OI/profile series · 2026-11-20 09:15→15:10 IST";
const LABELS = ["09:15", "10:00", "10:45", "11:30", "12:15", "13:00", "13:45", "14:30", "15:10"];

const CALL_SERIES: MiniSeries = { name: "Call OI", points: [12, 18, 16, 28, 34, 30, 42, 50, 58], color: palette.INFO, area: true };
const PUT_SERIES: MiniSeries = { name: "Put OI", points: [20, 19, 24, 22, 30, 38, 35, 44, 48], color: palette.WARNING };
const NET_SERIES: MiniSeries = { name: "Net gamma", points: [-8, -1, -8, 6, 4, -8, 7, 6, 10], color: palette.POSITIVE, axis: 0 };

/** The SVG's fixed inner padding (PAD_T / PAD_B), mirrored for the value rail. */
const SVG_PAD_T = 8;
const SVG_PAD_B = 14;
const VALUE_RAIL = 124;

type Scale = "linear" | "sqrt";

const lastFinite = (series: MiniSeries): number =>
  [...series.points].reverse().find((v): v is number => typeof v === "number" && Number.isFinite(v)) ?? 0;

/** ViewBox y of a series' last point, so end labels sit on the line tips. */
const tipTop = (value: number, height: number, scale: Scale): number => {
  const bounds = seriesBounds([CALL_SERIES, PUT_SERIES], 0, scale);
  const innerH = height - SVG_PAD_T - SVG_PAD_B;
  const span = bounds.max - bounds.min || 1;
  return SVG_PAD_T + innerH - ((scaleValue(value, scale) - bounds.min) / span) * innerH;
};

type MiniChartArgs = {
  height: number;
  zeroLine: boolean;
  scale: "linear" | "sqrt";
};

const meta: Meta<MiniChartArgs> = {
  title: "App/Components/MiniLineChart",
  tags: ["autodocs"],
  parameters: {
    docs: {
      description: {
        component:
          "A lightweight SVG chart from src/components/common/charts/MiniLineChart.tsx used for " +
          "static monitoring visuals. Null points break the line; `sqrt` compresses long-tailed " +
          "profiles while preserving sign; the hover readout uses the raw value. Series colours " +
          "come from palette exports, never literal hex.",
      },
    },
  },
  args: { height: 180, zeroLine: true, scale: "linear" },
  argTypes: {
    height: { control: { type: "range", min: 80, max: 320, step: 20 }, description: "SVG plot height." },
    zeroLine: { control: "boolean", description: "Draw a dashed zero reference on axis 0." },
    scale: { control: "inline-radio", options: ["linear", "sqrt"], description: "Y-axis compression." },
  },
};
export default meta;
type Story = StoryObj<MiniChartArgs>;

/** Palette-derived swatches keep the legend honest without baking a colour. */
const Legend = (props: { items: ReadonlyArray<{ label: string; color: string }> }) => (
  <Group gap="md" align="center" wrap="wrap">
    {props.items.map((item) => (
      <Group gap="xs" align="center">
        <Box style={{ width: "10px", height: "10px", "border-radius": "2px", "background-color": item.color }} />
        <Text size="xs" c="secondary">{item.label}</Text>
      </Group>
    ))}
  </Group>
);

export const Playground: Story = {
  render: (args) =>
    solidStory(() => (
      <Gallery title="Mini line chart — playground" note={`${FIXTURE_LABEL} · ${args.height}px · ${args.scale} scale`}>
        <Section title="Call OI vs Put OI" note="Call OI crosses above Put OI between 10:00 and 10:45 (16 vs 24, then 28 vs 22). Both line tips are labelled with their final value. The controls above drive height, zero line and scale.">
          <Specimen label="Call OI 58 · Put OI 48 at 15:10" fill>
            <Stack gap="sm">
              <Legend items={[{ label: "Call OI", color: palette.INFO }, { label: "Put OI", color: palette.WARNING }]} />
              <Box style={{ position: "relative", "padding-right": `${VALUE_RAIL + 8}px` }}>
                <MiniLineChart
                  series={[CALL_SERIES, PUT_SERIES]}
                  labels={LABELS}
                  height={args.height}
                  zeroLine={args.zeroLine}
                  scale={args.scale}
                  formatValue={(v) => v.toFixed(0)}
                  testId="story-mini-playground"
                />
                <Box
                  data-testid="story-mini-playground-values"
                  style={{ position: "absolute", right: 0, top: 0, width: `${VALUE_RAIL}px`, height: `${args.height}px` }}
                >
                  {[CALL_SERIES, PUT_SERIES].map((series) => {
                    const value = lastFinite(series);
                    return (
                      <Box
                        style={{
                          position: "absolute",
                          top: `${tipTop(value, args.height, args.scale)}px`,
                          transform: "translateY(-50%)",
                          display: "flex",
                          "align-items": "center",
                          gap: "8px",
                          "white-space": "nowrap",
                        }}
                      >
                        <Box style={{ width: "10px", height: "10px", "border-radius": "2px", "background-color": series.color }} />
                        <Text size="xs" fw={600}>{`${series.name} ${value.toFixed(0)}`}</Text>
                      </Box>
                    );
                  })}
                </Box>
              </Box>
            </Stack>
          </Specimen>
        </Section>
      </Gallery>
    )),
};

export const ZeroLineAndMarkers: Story = {
  render: () =>
    solidStory(() => (
      <Gallery title="Mini line chart — zero line and markers" note={`${FIXTURE_LABEL} · signed net series with a zero reference.`}>
        <Section title="Net gamma" note="Dashed zero line on axis 0; markers flag the flip at 11:30 and the wall at 13:45.">
          <Specimen label="Net gamma · flip 11:30 · wall 13:45" fill>
            <Stack gap="sm">
              <Legend items={[{ label: "Net gamma", color: palette.POSITIVE }]} />
              <MiniLineChart
                series={[NET_SERIES]}
                labels={LABELS}
                height={160}
                zeroLine
                markers={[
                  { index: 3, label: "flip", color: palette.PRIMARY },
                  { index: 6, label: "wall", color: palette.WARNING },
                ]}
                formatValue={(v) => `${v >= 0 ? "+" : ""}${v.toFixed(0)}`}
                testId="story-mini-markers"
              />
            </Stack>
          </Specimen>
        </Section>
      </Gallery>
    )),
};

export const SqrtScale: Story = {
  render: () =>
    solidStory(() => (
      <Gallery title="Mini line chart — sqrt scale" note={`${FIXTURE_LABEL} · long-tailed profile, sqrt compression 2 → 3,200 OI.`}>
        <Section title="Long-tailed Call OI" note="Sqrt scale compresses the tail so the early points stay readable; the hover readout still uses raw values.">
          <Specimen label="Call OI (area) · 2 → 3,200" fill>
            <Stack gap="sm">
              <Legend items={[{ label: "Call OI (area)", color: palette.INFO }]} />
              <MiniLineChart
                series={[{ ...CALL_SERIES, points: [2, 6, 14, 40, 120, 420, 900, 1500, 3200], area: true }]}
                labels={LABELS}
                height={160}
                scale="sqrt"
                formatValue={(v) => v.toFixed(0)}
                testId="story-mini-sqrt"
              />
            </Stack>
          </Specimen>
        </Section>
      </Gallery>
    )),
};

export const GapsAndEmpty: Story = {
  render: () =>
    solidStory(() => (
      <Gallery title="Mini line chart — gaps and empty" note={`${FIXTURE_LABEL} · nulls break the line; all-null renders the empty message.`}>
        <Section title="Sparse feed" note="Null points break the line instead of bridging across the gap.">
          <Specimen label="Sparse feed · 3 missing points" fill>
            <Stack gap="sm">
              <Legend items={[{ label: "Sparse feed", color: palette.INFO }]} />
              <MiniLineChart
                series={[{ name: "Sparse feed", points: [10, null, 18, 16, null, 28, 30, null, 42], color: palette.INFO }]}
                labels={LABELS}
                height={140}
                testId="story-mini-sparse"
              />
            </Stack>
          </Specimen>
        </Section>
        <Section title="No feed" note="An all-null series renders the empty message at the same height slot — never a flat zero line.">
          <Specimen label="No frozen points for this window" fill>
            <Stack gap="sm">
              <Legend items={[{ label: "No feed", color: palette.TEXT_MUTED }]} />
              <MiniLineChart
                series={[{ name: "No feed", points: [null, null, null], color: palette.TEXT_MUTED }]}
                labels={LABELS}
                height={100}
                emptyMessage="No frozen points for this window"
                testId="story-mini-empty"
              />
            </Stack>
          </Specimen>
        </Section>
      </Gallery>
    )),
};
