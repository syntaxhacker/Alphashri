/**
 * Local, pure-SVG radar renderer for the RadarChart design prototype.
 *
 * Design-review only: this file exists beside the stories so the radar
 * options can be approved before any app integration. It deliberately does
 * not touch echartsRegistration or MarketMapView. Every ink comes from the
 * shared palette (CHART_* / VIZ_* blue-white series family), never a raw hex.
 */
import type { JSX } from "solid-js";
import { For } from "solid-js";
import * as palette from "@/ui/palette";

export type RadarAxis = {
  label: string;
  /** Lower bound printed under the axis label. */
  min: string;
  /** Upper bound printed under the axis label. */
  max: string;
};

export type RadarSeries = {
  id: string;
  label: string;
  color: string;
  /** Normalised 0-100 score per axis, in axis order. */
  values: readonly number[];
  /** Polygon fill opacity; omitted draws the outline only. */
  fillAlpha?: number;
  strokeWidth?: number;
  dashed?: boolean;
};

export type RadarTableRow = {
  label: string;
  cells: readonly string[];
};

const WIDTH = 560;
const HEIGHT = 440;
const CENTER_X = 280;
const CENTER_Y = 220;
const RADIUS = 150;
const LABEL_GAP = 16;
const AXIS_LABEL_SIZE = 13;
const MICRO_SIZE = 12;

const clamp = (value: number): number => Math.min(100, Math.max(0, value));

const angleAt = (index: number, count: number): number =>
  -Math.PI / 2 + (index * 2 * Math.PI) / count;

const pointAt = (index: number, count: number, radius: number): [number, number] => {
  const angle = angleAt(index, count);
  return [CENTER_X + radius * Math.cos(angle), CENTER_Y + radius * Math.sin(angle)];
};

const formatPoint = (x: number, y: number): string => `${x.toFixed(1)},${y.toFixed(1)}`;

const ringPoints = (radius: number, count: number): string =>
  Array.from({ length: count }, (_, index) => {
    const [x, y] = pointAt(index, count, radius);
    return formatPoint(x, y);
  }).join(" ");

const valuePoints = (values: readonly number[], count: number): string =>
  values
    .map((value, index) => {
      const [x, y] = pointAt(index, count, (RADIUS * clamp(value)) / 100);
      return formatPoint(x, y);
    })
    .join(" ");

const labelAnchor = (index: number, count: number): "start" | "middle" | "end" => {
  const cos = Math.cos(angleAt(index, count));
  if (cos > 0.25) return "start";
  if (cos < -0.25) return "end";
  return "middle";
};

const labelOffsetY = (index: number, count: number): number => {
  const sin = Math.sin(angleAt(index, count));
  if (sin > 0.6) return 8;
  if (sin < -0.6) return -2;
  return 4;
};

const RING_STEPS = [25, 50, 75, 100] as const;
const SCALE_TICKS = [
  { value: "100", radius: RADIUS },
  { value: "75", radius: RADIUS * 0.75 },
  { value: "50", radius: RADIUS * 0.5 },
  { value: "25", radius: RADIUS * 0.25 },
  { value: "0", radius: 0 },
] as const;

/** Radar plot with grid rings, per-axis 0-100 range labels and series polygons. */
export function RadarProto(props: {
  axes: readonly RadarAxis[];
  series: readonly RadarSeries[];
  ariaLabel: string;
}): JSX.Element {
  const count = (): number => props.axes.length;

  return (
    <figure style={{ margin: "0", display: "flex", "flex-direction": "column", gap: "8px", "align-items": "flex-start" }}>
      <svg
        role="img"
        aria-label={props.ariaLabel}
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        style={{
          width: "100%",
          height: "auto",
          "max-width": `${WIDTH}px`,
          display: "block",
          overflow: "visible",
          "font-family": palette.MONO,
          "font-variant-numeric": "tabular-nums",
        }}
      >
        <g aria-hidden="true">
          <For each={RING_STEPS}>
            {(step) => (
              <polygon
                points={ringPoints((RADIUS * step) / 100, count())}
                fill="none"
                stroke={step === 100 ? palette.CHART_AXIS : palette.CHART_GRID}
                stroke-width={step === 100 ? 1.25 : 1}
              />
            )}
          </For>
          <For each={props.axes}>
            {(_, index) => {
              const [x, y] = pointAt(index(), count(), RADIUS);
              return <line x1={CENTER_X} y1={CENTER_Y} x2={x} y2={y} stroke={palette.CHART_GRID} stroke-width={1} />;
            }}
          </For>
          <For each={SCALE_TICKS}>
            {(tick) => (
              <text
                x={8}
                y={CENTER_Y - tick.radius + 4}
                font-size={`${MICRO_SIZE}px`}
                fill={palette.VIZ_MUTED}
                text-anchor="start"
              >
                {tick.value}
              </text>
            )}
          </For>
        </g>

        <g aria-hidden="true">
          <For each={props.axes}>
            {(axis, index) => {
              const [x, y] = pointAt(index(), count(), RADIUS + LABEL_GAP);
              const anchor = labelAnchor(index(), count());
              const offsetY = labelOffsetY(index(), count());
              return (
                <>
                  <text
                    x={x}
                    y={y + offsetY}
                    font-size={`${AXIS_LABEL_SIZE}px`}
                    fill={palette.CHART_LABEL}
                    text-anchor={anchor}
                  >
                    {axis.label}
                  </text>
                  <text
                    x={x}
                    y={y + offsetY + 14}
                    font-size={`${MICRO_SIZE}px`}
                    fill={palette.VIZ_MUTED}
                    text-anchor={anchor}
                  >
                    {`${axis.min}–${axis.max}`}
                  </text>
                </>
              );
            }}
          </For>
        </g>

        <For each={props.series}>
          {(series) => (
            <g>
              <polygon
                points={valuePoints(series.values, count())}
                fill={series.fillAlpha == null ? "none" : palette.alpha(series.color, series.fillAlpha)}
                stroke={series.color}
                stroke-width={series.strokeWidth ?? 1.5}
                stroke-dasharray={series.dashed ? "4 3" : undefined}
                stroke-linejoin="round"
              />
              <For each={series.values}>
                {(value, index) => {
                  const [x, y] = pointAt(index(), count(), (RADIUS * clamp(value)) / 100);
                  return <circle cx={x} cy={y} r={2.5} fill={series.color} />;
                }}
              </For>
            </g>
          )}
        </For>
      </svg>

      <figcaption style={{ "font-size": `${MICRO_SIZE}px`, "font-family": palette.MONO, color: palette.CHART_LABEL }}>
        <span style={{ display: "inline-flex", "flex-wrap": "wrap", gap: "4px 16px" }}>
          <For each={props.series}>
            {(series) => (
              <span style={{ display: "inline-flex", "align-items": "center", gap: "6px" }}>
                <svg width="18" height="8" aria-hidden="true">
                  <line
                    x1="0"
                    y1="4"
                    x2="18"
                    y2="4"
                    stroke={series.color}
                    stroke-width={series.dashed ? 1.5 : 2}
                    stroke-dasharray={series.dashed ? "3 2" : undefined}
                  />
                </svg>
                {series.label}
              </span>
            )}
          </For>
        </span>
      </figcaption>
    </figure>
  );
}

/** Text alternative: the same values as the polygons, one row per label. */
export function RadarTable(props: {
  caption: string;
  headers: readonly string[];
  rows: readonly RadarTableRow[];
}): JSX.Element {
  return (
    <table
      style={{
        "border-collapse": "collapse",
        width: "100%",
        "max-width": "720px",
        "font-family": palette.MONO,
        "font-size": `${MICRO_SIZE}px`,
        "font-variant-numeric": "tabular-nums",
        color: palette.CHART_LABEL,
      }}
    >
      <caption
        style={{
          "text-align": "left",
          "padding-bottom": "4px",
          color: palette.VIZ_MUTED,
          "font-size": `${MICRO_SIZE}px`,
        }}
      >
        {props.caption}
      </caption>
      <thead>
        <tr>
          <For each={props.headers}>
            {(header, index) => (
              <th
                scope="col"
                style={{
                  "text-align": index() === 0 ? "left" : "right",
                  "font-weight": 600,
                  color: palette.VIZ_MUTED,
                  padding: "2px 8px",
                  "border-bottom": `1px solid ${palette.BORDER_COLOR}`,
                }}
              >
                {header}
              </th>
            )}
          </For>
        </tr>
      </thead>
      <tbody>
        <For each={props.rows}>
          {(row) => (
            <tr>
              <th
                scope="row"
                style={{
                  "text-align": "left",
                  "font-weight": 400,
                  padding: "2px 8px",
                  "border-bottom": `1px solid ${palette.BORDER_COLOR}`,
                }}
              >
                {row.label}
              </th>
              <For each={row.cells}>
                {(cell) => (
                  <td
                    style={{
                      "text-align": "right",
                      padding: "2px 8px",
                      "border-bottom": `1px solid ${palette.BORDER_COLOR}`,
                    }}
                  >
                    {cell}
                  </td>
                )}
              </For>
            </tr>
          )}
        </For>
      </tbody>
    </table>
  );
}
