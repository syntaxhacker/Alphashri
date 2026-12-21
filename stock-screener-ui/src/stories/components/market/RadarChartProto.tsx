/**
 * Local, pure-SVG radar renderer for the RadarChart design prototype.
 *
 * Design-review only: this file exists beside the stories so the radar
 * options can be approved before any app integration. It deliberately does
 * not touch echartsRegistration or MarketMapView.
 *
 * Colour system: every series carries exactly one ink from the shared palette
 * (CHART_SERIES in the stories). Everything about that series is derived from
 * the one ink here - the top-lit gradient fill, the stroke, the vertex dots,
 * the legend swatch and the table dot/bar - so a series can never drift
 * between the chart, the legend and the table. Neutral chrome stays on the
 * CHART_GRID / CHART_AXIS / CHART_LABEL ramp, whose label ink is the palette's
 * contrast-checked text member. No raw hex lives in this file.
 */
import type { JSX } from "solid-js";
import { createSignal, createUniqueId, For, Show } from "solid-js";
import * as palette from "@/ui/palette";

export type RadarAxis = {
  label: string;
  /** Lower bound printed under the axis label when ranges differ per axis. */
  min: string;
  /** Upper bound printed under the axis label when ranges differ per axis. */
  max: string;
};

export type RadarSeries = {
  id: string;
  label: string;
  color: string;
  /** Normalised 0-100 score per axis, in axis order. */
  values: readonly number[];
  /** Polygon fill strength; omitted uses the default glass fill. */
  fillAlpha?: number;
  strokeWidth?: number;
  dashed?: boolean;
};

export type RadarTableRow = {
  label: string;
  cells: readonly string[];
  /** Series ink for this row: adds a swatch and tints its numeric bars. */
  ink?: string;
};

const WIDTH = 640;
const HEIGHT = 470;
const CENTER_X = 320;
const CENTER_Y = 238;
const RADIUS = 170;
const LABEL_GAP = 18;
const AXIS_LABEL_SIZE = 13;
const MICRO_SIZE = 12;
const TICK_SIZE = 11;

/** Series past this count stop being tellable apart; the prototype says so. */
const READABLE_SERIES_LIMIT = 6;

const clamp = (value: number): number => Math.min(100, Math.max(0, value));

const clampAlpha = (value: number): number => Math.min(0.6, Math.max(0.01, value));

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

/** Closed polygon path, used to build the filled ring bands with evenodd. */
const ringPath = (radius: number, count: number): string => {
  const points = Array.from({ length: count }, (_, index) => {
    const [x, y] = pointAt(index, count, radius);
    return formatPoint(x, y);
  });
  return `M ${points.join(" L ")} Z`;
};

const bandPath = (inner: number, outer: number, count: number): string =>
  `${ringPath(outer, count)} ${ringPath(inner, count)}`;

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

const RING_STEPS = [25, 50, 75] as const;
const SCALE_TICKS = [
  { value: "100", radius: RADIUS },
  { value: "50", radius: RADIUS * 0.5 },
] as const;

/**
 * One ink in, a three-stop glass ramp out: a lit top edge, the body and a
 * near-transparent base, so overlapping polygons keep their outlines while
 * the filled area still reads as a surface.
 */
const fillRamp = (series: RadarSeries): readonly [string, string, string] => {
  const base = clampAlpha(series.fillAlpha ?? 0.18);
  return [
    palette.alpha(series.color, Math.min(0.55, base * 1.9)),
    palette.alpha(series.color, base * 0.8),
    palette.alpha(series.color, base * 0.16),
  ];
};

/** Interaction CSS is scoped by class and drops every transition under reduced motion. */
const interactionCss = `
  .radar-proto-legend:hover { background-color: ${palette.STATE_HOVER}; }
  .radar-proto-legend:focus-visible { outline: 1px solid ${palette.PRIMARY}; outline-offset: 2px; }
  @media (prefers-reduced-motion: no-preference) {
    .radar-proto-series {
      transition: opacity 120ms ${palette.MOTION_EASING_STANDARD};
      animation: radar-proto-in 320ms ${palette.MOTION_EASING_STANDARD};
    }
    .radar-proto-legend {
      transition: background-color 120ms ${palette.MOTION_EASING_STANDARD},
        color 120ms ${palette.MOTION_EASING_STANDARD};
    }
  }
  @keyframes radar-proto-in { from { opacity: 0; } }
`;

/** Radar plot with ring grid, scale ticks, per-axis labels and series polygons. */
export function RadarProto(props: {
  axes: readonly RadarAxis[];
  series: readonly RadarSeries[];
  ariaLabel: string;
}): JSX.Element {
  const uid = createUniqueId();
  const count = (): number => props.axes.length;
  const [hovered, setHovered] = createSignal<number | null>(null);
  const [pinned, setPinned] = createSignal<number | null>(null);
  const emphasis = (): number | null => pinned() ?? hovered();

  const seriesOpacity = (index: number): number => {
    const active = emphasis();
    return active === null || active === index ? 1 : 0.16;
  };

  /** A single range shared by every axis is printed once, not six times. */
  const sharedRange = (): string | null => {
    const ranges = new Set(props.axes.map((axis) => `${axis.min}–${axis.max}`));
    return ranges.size === 1 ? ([...ranges][0] ?? null) : null;
  };

  const gradientId = (index: number): string => `${uid}-fill-${index}`;

  return (
    <figure
      style={{
        margin: "0",
        display: "flex",
        "flex-direction": "column",
        gap: "10px",
        "align-items": "flex-start",
      }}
    >
      <svg
        role="img"
        aria-label={props.ariaLabel}
        viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
        style={{
          width: "100%",
          height: "auto",
          "max-width": `${WIDTH}px`,
          margin: "0 auto",
          display: "block",
          overflow: "visible",
          "font-family": palette.MONO,
          "font-variant-numeric": "tabular-nums",
        }}
      >
        <style>{interactionCss}</style>
        <defs>
          <radialGradient id={`${uid}-glow`} cx="50%" cy="50%" r="50%">
            <stop offset="0%" stop-color={palette.alpha(palette.CHART_PRIMARY, 0.14)} />
            <stop offset="62%" stop-color={palette.alpha(palette.CHART_PRIMARY, 0.05)} />
            <stop offset="100%" stop-color={palette.alpha(palette.CHART_PRIMARY, 0)} />
          </radialGradient>
          <For each={props.series}>
            {(series, index) => {
              const [top, middle, base] = fillRamp(series);
              return (
                <linearGradient
                  id={gradientId(index())}
                  x1="0"
                  y1="0"
                  x2="0.18"
                  y2="1"
                >
                  <stop offset="0%" stop-color={top} />
                  <stop offset="55%" stop-color={middle} />
                  <stop offset="100%" stop-color={base} />
                </linearGradient>
              );
            }}
          </For>
        </defs>

        <g aria-hidden="true">
          <circle cx={CENTER_X} cy={CENTER_Y} r={RADIUS} fill={`url(#${uid}-glow)`} />

          {/* Alternating ring bands: a target texture under the grid, never a data encoding. */}
          <For each={[[25, 50], [75, 100]] as const}>
            {([inner, outer]) => (
              <path
                d={bandPath((RADIUS * inner) / 100, (RADIUS * outer) / 100, count())}
                fill={palette.alpha(palette.CHART_AXIS, 0.08)}
                fill-rule="evenodd"
              />
            )}
          </For>

          <For each={RING_STEPS}>
            {(step) => (
              <polygon
                points={ringPoints((RADIUS * step) / 100, count())}
                fill="none"
                stroke={palette.CHART_GRID}
                stroke-width={step === 50 ? 1 : 0.75}
                stroke-dasharray={step === 50 ? undefined : "3 5"}
              />
            )}
          </For>
          <polygon
            points={ringPoints(RADIUS, count())}
            fill="none"
            stroke={palette.CHART_AXIS}
            stroke-width={1.25}
          />

          <For each={props.axes}>
            {(_, index) => {
              const [x, y] = pointAt(index(), count(), RADIUS);
              const [tickX, tickY] = pointAt(index(), count(), RADIUS + 6);
              return (
                <>
                  <line
                    x1={CENTER_X}
                    y1={CENTER_Y}
                    x2={x}
                    y2={y}
                    stroke={palette.CHART_GRID}
                    stroke-width={1}
                  />
                  <line
                    x1={x}
                    y1={y}
                    x2={tickX}
                    y2={tickY}
                    stroke={palette.CHART_AXIS}
                    stroke-width={1}
                  />
                  <circle cx={x} cy={y} r={1.8} fill={palette.CHART_AXIS} />
                </>
              );
            }}
          </For>

          <circle cx={CENTER_X} cy={CENTER_Y} r={2} fill={palette.CHART_AXIS} />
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
                    font-weight={500}
                    fill={palette.CHART_LABEL}
                    text-anchor={anchor}
                    style={{ "letter-spacing": "0.02em" }}
                  >
                    {axis.label}
                  </text>
                  <Show when={sharedRange() === null}>
                    <text
                      x={x}
                      y={y + offsetY + 13}
                      font-size={`${TICK_SIZE}px`}
                      fill={palette.VIZ_MUTED}
                      text-anchor={anchor}
                    >
                      {`${axis.min}–${axis.max}`}
                    </text>
                  </Show>
                </>
              );
            }}
          </For>
        </g>

        <For each={props.series}>
          {(series, index) => (
            <g
              class="radar-proto-series"
              style={{
                opacity: `${seriesOpacity(index())}`,
                "animation-delay": `${index() * 70}ms`,
              }}
              onPointerEnter={() => setHovered(index())}
              onPointerLeave={() => setHovered(null)}
            >
              <polygon
                points={valuePoints(series.values, count())}
                fill={`url(#${gradientId(index())})`}
                stroke={series.color}
                stroke-width={(series.strokeWidth ?? 1.6) + (emphasis() === index() ? 0.6 : 0)}
                stroke-dasharray={series.dashed ? "4 3" : undefined}
                stroke-linejoin="round"
                stroke-linecap="round"
              />
              <For each={series.values}>
                {(value, valueIndex) => {
                  const [x, y] = pointAt(valueIndex(), count(), (RADIUS * clamp(value)) / 100);
                  return (
                    <circle
                      cx={x}
                      cy={y}
                      r={series.dashed ? 2.1 : 2.7}
                      fill={series.color}
                      stroke={palette.SURFACE}
                      stroke-width={1.2}
                    />
                  );
                }}
              </For>
            </g>
          )}
        </For>

        {/* Scale ticks sit on the north spoke, drawn last and haloed so no data line eats them. */}
        <g aria-hidden="true">
          <For each={SCALE_TICKS}>
            {(tick) => (
              <>
                <line
                  x1={CENTER_X}
                  y1={CENTER_Y - tick.radius}
                  x2={CENTER_X + 4}
                  y2={CENTER_Y - tick.radius}
                  stroke={palette.CHART_AXIS}
                  stroke-width={1}
                />
                <text
                  x={CENTER_X + 8}
                  y={CENTER_Y - tick.radius + 3.5}
                  font-size={`${TICK_SIZE}px`}
                  fill={palette.VIZ_MUTED}
                  text-anchor="start"
                  style={{
                    "paint-order": "stroke",
                    stroke: palette.SURFACE,
                    "stroke-width": "3px",
                    "stroke-linejoin": "round",
                  }}
                >
                  {tick.value}
                </text>
              </>
            )}
          </For>
        </g>
      </svg>
      <figcaption
        style={{
          "font-size": `${MICRO_SIZE}px`,
          "font-family": palette.MONO,
          color: palette.CHART_LABEL,
          display: "flex",
          "flex-direction": "column",
          gap: "4px",
        }}
      >
        <Show when={sharedRange() !== null}>
          <span
            style={{
              "font-size": `${TICK_SIZE}px`,
              "letter-spacing": "0.08em",
              color: palette.VIZ_MUTED,
            }}
          >
            {`SCALE ${sharedRange()} · NORMALIZED`}
          </span>
        </Show>
        <span
          role="group"
          aria-label="Series legend"
          style={{ display: "flex", "flex-wrap": "wrap", gap: "2px 10px", "align-items": "center" }}
        >
          <For each={props.series}>
            {(series, index) => (
              <button
                type="button"
                class="radar-proto-legend"
                aria-pressed={pinned() === index()}
                title={`${pinned() === index() ? "Unpin" : "Pin"} ${series.label}`}
                onClick={() =>
                  setPinned((current) => (current === index() ? null : index()))
                }
                onKeyDown={(event) => {
                  if (event.key === "Escape") setPinned(null);
                }}
                onMouseEnter={() => setHovered(index())}
                onMouseLeave={() => setHovered(null)}
                onFocus={() => setHovered(index())}
                onBlur={() => setHovered(null)}
                style={{
                  display: "inline-flex",
                  "align-items": "center",
                  gap: "6px",
                  padding: "2px 5px",
                  margin: "0",
                  border: "0",
                  "border-radius": "4px",
                  background: "transparent",
                  color: pinned() === index() ? palette.PRIMARY : palette.CHART_LABEL,
                  "background-color": pinned() === index() ? palette.STATE_SELECTED : "transparent",
                  font: "inherit",
                  cursor: "pointer",
                }}
              >
                <svg width="16" height="12" aria-hidden="true" style={{ overflow: "visible" }}>
                  <rect
                    x="1"
                    y="1"
                    width="14"
                    height="10"
                    rx="2"
                    fill={palette.alpha(series.color, 0.32)}
                    stroke={series.color}
                    stroke-width={series.dashed ? 1 : 1.4}
                    stroke-dasharray={series.dashed ? "2.5 1.5" : undefined}
                  />
                  <Show when={!series.dashed}>
                    <circle cx="8" cy="6" r="1.6" fill={series.color} />
                  </Show>
                </svg>
                {series.label}
              </button>
            )}
          </For>
        </span>
        <Show when={props.series.length > READABLE_SERIES_LIMIT}>
          <span style={{ color: palette.WARNING }}>
            {`${props.series.length} series · past the ${READABLE_SERIES_LIMIT}-series readable limit`}
          </span>
        </Show>
      </figcaption>
    </figure>
  );
}

/** Numeric cells between 0 and 100 get a magnitude bar; everything else stays text. */
const barPercent = (cell: string): number | null => {
  if (!/^\d+(?:\.\d+)?$/.test(cell)) return null;
  const value = Number(cell);
  return value >= 0 && value <= 100 ? value : null;
};

function InkDot(props: { ink: string }): JSX.Element {
  return (
    <span
      aria-hidden="true"
      style={{
        display: "inline-block",
        width: "7px",
        height: "7px",
        "border-radius": "50%",
        "background-color": props.ink,
        "box-shadow": `0 0 0 1px ${palette.alpha(palette.BG, 0.7)}`,
        "margin-right": "6px",
        "vertical-align": "baseline",
      }}
    />
  );
}

/** Text alternative: the same values as the polygons, one row per label. */
export function RadarTable(props: {
  caption: string;
  headers: readonly string[];
  rows: readonly RadarTableRow[];
  /** Series ink per data column (index 0 = first column after the row label). */
  columnInks?: readonly (string | undefined)[];
}): JSX.Element {
  const headerInk = (column: number): string | undefined =>
    column === 0 ? undefined : props.columnInks?.[column - 1];

  return (
    <table
      style={{
        "border-collapse": "collapse",
        width: "100%",
        "max-width": "760px",
        "font-family": palette.MONO,
        "font-size": `${MICRO_SIZE}px`,
        "font-variant-numeric": "tabular-nums",
        color: palette.CHART_LABEL,
      }}
    >
      <caption
        style={{
          "caption-side": "top",
          "text-align": "left",
          "padding-bottom": "6px",
          color: palette.VIZ_MUTED,
          "font-size": `${TICK_SIZE}px`,
          "letter-spacing": "0.06em",
          "text-transform": "uppercase",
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
                  color: index() === 0 ? palette.VIZ_MUTED : palette.CHART_LABEL,
                  padding: "5px 10px",
                  "letter-spacing": "0.03em",
                  "white-space": "nowrap",
                  "border-bottom": `1px solid ${palette.CHART_AXIS}`,
                }}
              >
                <Show when={headerInk(index())}>
                  {(ink) => <InkDot ink={ink()} />}
                </Show>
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
                  color: palette.CHART_LABEL,
                  padding: "4px 10px",
                  "border-bottom": `1px solid ${palette.alpha(palette.BORDER_COLOR, 0.7)}`,
                }}
              >
                <Show when={row.ink}>{(ink) => <InkDot ink={ink()} />}</Show>
                {row.label}
              </th>
              <For each={row.cells}>
                {(cell, columnIndex) => {
                  const percent = barPercent(cell);
                  const ink = props.columnInks?.[columnIndex()] ?? row.ink;
                  const bar =
                    percent !== null && ink !== undefined
                      ? `linear-gradient(to right, ${palette.alpha(ink, 0.14)} 0, ${palette.alpha(
                          ink,
                          0.14,
                        )} calc(${percent}% - 1.5px), ${palette.alpha(ink, 0.65)} calc(${percent}% - 1.5px), ${palette.alpha(
                          ink,
                          0.65,
                        )} ${percent}%, transparent ${percent}%)`
                      : undefined;
                  return (
                    <td
                      style={{
                        "text-align": "right",
                        padding: "4px 10px",
                        "border-bottom": `1px solid ${palette.alpha(palette.BORDER_COLOR, 0.7)}`,
                        "background-image": bar,
                      }}
                    >
                      {cell}
                    </td>
                  );
                }}
              </For>
            </tr>
          )}
        </For>
      </tbody>
    </table>
  );
}
