import type { Meta, StoryObj } from "@storybook/html-vite";
import { Text } from "@/ui";
import { CompactPanel } from "@/components/common/compact";
import * as palette from "@/ui/palette";
import { solidStory } from "@/stories/solidStory";
import { ChartStoryFrame } from "../charts/chartStoryFrame";
import {
  RadarProto,
  RadarTable,
  type RadarAxis,
  type RadarSeries,
  type RadarTableRow,
} from "./RadarChartProto";

const meta: Meta = {
  title: "App/Market/RadarChart",
  tags: ["autodocs"],
  parameters: {
    layout: "fullscreen",
    docs: {
      description: {
        component:
          "Design prototype for a radar chart option, rendered by the local pure-SVG " +
          "RadarChartProto beside these stories. No echarts registration and no MarketMapView " +
          "code is involved. Three options are on review: a 3-sector profile over 6 normalized " +
          "axes, a stock-vs-sector comparison over 5 factor axes with raw values, and a deliberate " +
          "failure case with 7 series at full saturation. Every option pairs the polygons with a " +
          "legend that names each series and a table carrying the same values as text. One ink " +
          "per series drives its gradient, stroke, legend swatch and table tint.",
      },
    },
  },
};
export default meta;
type Story = StoryObj;

type Profile = {
  axes: readonly RadarAxis[];
  series: readonly RadarSeries[];
};

const axisRows = (axes: readonly RadarAxis[], series: readonly RadarSeries[]): RadarTableRow[] =>
  axes.map((axis, index) => ({
    label: axis.label,
    cells: series.map((entry) => String(entry.values[index] ?? 0)),
  }));

const axisHeaders = (axes: readonly RadarAxis[], series: readonly RadarSeries[]): string[] => [
  `Axis (0-100) · ${axes.length}`,
  ...series.map((entry) => entry.label),
];

const seriesRows = (axes: readonly RadarAxis[], series: readonly RadarSeries[]): RadarTableRow[] =>
  series.map((entry) => ({
    label: entry.label,
    cells: entry.values.map((value) => String(value)),
    ink: entry.color,
  }));

const panel = (profile: Profile, title: string, description: string, width: number, note?: string, tableCaption?: string) =>
  solidStory(() => (
    <ChartStoryFrame width={width}>
      <CompactPanel title={title} description={description} padded>
        <div style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
          <RadarProto axes={profile.axes} series={profile.series} ariaLabel={title} />
          {note ? (
            <Text size="xs" c="dimmed">
              {note}
            </Text>
          ) : null}
          <RadarTable
            caption={tableCaption ?? "Same values as the polygons, as text."}
            headers={axisHeaders(profile.axes, profile.series)}
            rows={axisRows(profile.axes, profile.series)}
            columnInks={profile.series.map((entry) => entry.color)}
          />
        </div>
      </CompactPanel>
    </ChartStoryFrame>
  ));

const SECTOR_AXES: readonly RadarAxis[] = [
  { label: "1D %", min: "0", max: "100" },
  { label: "1W %", min: "0", max: "100" },
  { label: "Breadth", min: "0", max: "100" },
  { label: "Rel volume", min: "0", max: "100" },
  { label: "52W position", min: "0", max: "100" },
  { label: "Weight", min: "0", max: "100" },
];

const SECTOR_SERIES: readonly RadarSeries[] = [
  { id: "finance", label: "Finance", color: palette.CHART_SERIES[0], values: [58, 64, 72, 51, 68, 80], fillAlpha: 0.16 },
  { id: "technology", label: "Technology", color: palette.CHART_SERIES[1], values: [71, 47, 38, 83, 55, 62], fillAlpha: 0.12 },
  { id: "energy", label: "Energy", color: palette.CHART_SERIES[2], values: [34, 39, 61, 44, 76, 18], fillAlpha: 0.1 },
];

/** Option A: three overlapping sector polygons, normalized 0-100 on six axes. */
export const SectorProfile: Story = {
  name: "Sector profile · 3 series",
  render: () =>
    panel(
      { axes: SECTOR_AXES, series: SECTOR_SERIES },
      "Sector profile · 3 sectors · 6 axes",
      "normalized 0-100 across the universe",
      720,
      "One polygon per sector; the gradient fills fade to the centre so every outline stays visible where they overlap. Hover or pin a legend entry to isolate a series.",
      "Sector scores, normalized 0-100 across the universe (same values as the polygons).",
    ),
};

const STOCK_AXES: readonly RadarAxis[] = [
  { label: "1M %", min: "0", max: "100" },
  { label: "Rel volume", min: "0", max: "100" },
  { label: "Trend", min: "0", max: "100" },
  { label: "Valuation", min: "0", max: "100" },
  { label: "Low-vol", min: "0", max: "100" },
];

const STOCK_SERIES: readonly RadarSeries[] = [
  { id: "reliance", label: "RELIANCE", color: palette.CHART_SERIES[0], values: [72, 81, 66, 68, 38], fillAlpha: 0.18 },
  { id: "energy-median", label: "Energy median", color: palette.CHART_SERIES[2], values: [55, 58, 52, 55, 50], fillAlpha: 0.08, dashed: true },
];

const STOCK_RAW_ROWS: readonly RadarTableRow[] = [
  { label: "1M return", cells: ["+6.4%", "+2.1%"] },
  { label: "Relative volume", cells: ["1.42×", "0.95×"] },
  { label: "Trend score", cells: ["66 / 100", "52 / 100"] },
  { label: "P/E", cells: ["21.8×", "24.6×"] },
  { label: "20D volatility", cells: ["18.9%", "17.2%"] },
];

/** Option B: selected symbol against its sector median, raw values in the table. */
export const StockVsSector: Story = {
  name: "Stock vs sector · 2 series",
  render: () =>
    solidStory(() => (
      <ChartStoryFrame width={760}>
        <CompactPanel
          title="Stock vs sector · RELIANCE · 5 factor axes"
          description="RELIANCE vs Energy median · normalized 0-100"
          padded
        >
          <div style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
            <RadarProto
              axes={STOCK_AXES}
              series={STOCK_SERIES}
              ariaLabel="Radar chart comparing RELIANCE with the Energy sector median across five normalized factor axes: 1M return, relative volume, trend, valuation and low-volatility score. Raw values are in the table below."
            />
            <Text size="xs" c="dimmed">
              Dashed outline is the sector median; the table keeps the raw value behind each normalized axis.
            </Text>
            <RadarTable
              caption="Raw values per axis (the polygons plot their normalized 0-100 scores)."
              headers={["Factor", "RELIANCE", "Energy median"]}
              rows={STOCK_RAW_ROWS}
              columnInks={STOCK_SERIES.map((entry) => entry.color)}
            />
          </div>
        </CompactPanel>
      </ChartStoryFrame>
    )),
};

const CROWDED_SERIES: readonly RadarSeries[] = [
  { id: "finance", label: "Finance", color: palette.CHART_SERIES[0], values: [58, 64, 72, 51, 68, 80], fillAlpha: 0.3 },
  { id: "technology", label: "Technology", color: palette.CHART_SERIES[1], values: [71, 47, 38, 83, 55, 62], fillAlpha: 0.3 },
  { id: "energy", label: "Energy", color: palette.CHART_SERIES[2], values: [34, 39, 61, 44, 76, 18], fillAlpha: 0.3 },
  { id: "healthcare", label: "Healthcare", color: palette.CHART_SERIES[3], values: [49, 52, 44, 37, 59, 34], fillAlpha: 0.3 },
  { id: "industrials", label: "Industrials", color: palette.CHART_SERIES[4], values: [62, 58, 66, 72, 48, 47], fillAlpha: 0.3 },
  { id: "materials", label: "Materials", color: palette.CHART_SERIES[5], values: [41, 71, 57, 63, 72, 26], fillAlpha: 0.3 },
  { id: "consumer", label: "Consumer", color: palette.CHART_SERIES[6], values: [55, 44, 49, 58, 33, 53], fillAlpha: 0.3 },
];

/** Option C: the failure mode, kept on purpose so the series limit is visible. */
export const TooManySeries: Story = {
  name: "Too many series · what not to do",
  render: () =>
    solidStory(() => (
      <ChartStoryFrame width={900}>
        <CompactPanel
          title="Too many series · 7 sectors · full saturation"
          description="failure mode · the same radar pushed past its readable series count"
          padded
        >
          <div style={{ display: "flex", "flex-direction": "column", gap: "8px" }}>
            <RadarProto
              axes={SECTOR_AXES}
              series={CROWDED_SERIES}
              ariaLabel="Radar chart with seven fully saturated sector polygons over six normalized axes. The polygons overlap into a single mass and the legend cannot be matched back to individual shapes. Values are in the table below."
            />
            <Text size="xs" c="dimmed">
              What not to do: at 7 filled series the stack reads as one shape, the outlines cross every
              other, and the legend no longer maps a series to a polygon. The values survive only in the table.
            </Text>
            <RadarTable
              caption="Seven series, same six axes, values as text (row per series)."
              headers={["Series", ...SECTOR_AXES.map((axis) => axis.label)]}
              rows={seriesRows(SECTOR_AXES, CROWDED_SERIES)}
            />
          </div>
        </CompactPanel>
      </ChartStoryFrame>
    )),
};
