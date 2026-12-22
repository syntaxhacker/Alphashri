/**
 * Market → Vis "Radar": sector profiles across periods.
 *
 * Chart form: a radar / spider chart (the ECharts radar example form),
 * modelled on the local design prototype in
 * `src/stories/components/market/RadarChartProto.tsx` (not imported: stories
 * are design-review only). One axis per period (1D…1Y), one polygon per
 * top-5 sector, ranked by |1D| with a name tie-break. A radar is the right
 * form here because a sector's *shape* across horizons (steady riser vs
 * short-term spike that fades) is what the eye should compare, not one bar
 * per period.
 *
 * Scale: every period axis is symmetric around 0 (the middle ring) with its
 * own max = the largest |change| for that period across the shown sectors,
 * rounded up to the next 0.5. A single shared max would be dominated by the
 * 1Y axis (a 50% annual return collapses every 1D vertex onto the zero ring),
 * so each axis is normalized to its own extent and the axis label prints the
 * value it covers (`±x%`). Rings stay at 25/50/75/100% of each axis.
 *
 * Data: ONE `fetchSectorGroupsMultiPeriod` call (classify "sector") returns all
 * six periods from a single server-side frame fetch, behind one
 * AbortController, with a 5-minute per-market in-module cache because the
 * radar re-mounts on every Vis switch. Values are also printed as text in the
 * table under the chart, so the polygons never carry information colour alone.
 */
import {
  For,
  Match,
  Show,
  Switch,
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  on,
  onCleanup,
} from "solid-js";
import { Box, Button, Skeleton, Text, ToolbarRow, typeSize, useMediaQuery } from "@/ui";
import {
  alpha,
  CHART_AXIS,
  CHART_GRID,
  CHART_LABEL,
  CHART_SERIES,
  MONO,
  MOTION_EASING_STANDARD,
  VIZ_BG,
  VIZ_DOWN,
  VIZ_GRID,
  VIZ_MUTED,
  VIZ_PANEL,
  VIZ_TEXT,
} from "@/ui/palette";
import { fetchSectorGroupsMultiPeriod } from "@/api/sector";
import type { SectorGroupsMultiPeriodPayload } from "@/api/sector";
import type { SectorGroup } from "@/types/sector";
import type { VisRenderProps } from "./MarketMapView";
import { formatSignedPct, isFiniteNumber } from "./vis/visScale";
import { VisFrame, VisTitle } from "./vis/VisFrame";

/** Period axes, shortest → longest (outer label order around the radar). */
export const RADAR_PERIODS = ["1D", "1W", "1M", "3M", "6M", "1Y"] as const;
export type RadarPeriod = (typeof RADAR_PERIODS)[number];

/** Five polygons is the readable limit; the prototype says the same. */
export const RADAR_SERIES_LIMIT = 5;
/**
 * Series inks, picked from the shared ramp for perceptual separation rather
 * than taken in ramp order: entries 0-4 are five blue-greys that collapse into
 * one another at a 2px stroke, so the last slot swaps the pale mid-blue for the
 * near-white extreme. Every series also carries its own dash pattern below, so
 * identity never rests on colour alone.
 */
export const RADAR_SERIES_INKS = [
  CHART_SERIES[0],
  CHART_SERIES[1],
  CHART_SERIES[2],
  CHART_SERIES[3],
  CHART_SERIES[6],
] as const;
/** Per-series stroke pattern by rank: solid, dashed, dotted, dash-dot, sparse dots. */
export const RADAR_SERIES_DASH = [undefined, "7 3", "2 3", "10 3 2 3", "1 4"] as const;
/**
 * The radar re-mounts on every Vis switch and the server frame is shared
 * across consumers, so a 5-minute per-market TTL avoids re-requesting the
 * whole multi-period payload on each toggle.
 */
export const RADAR_CACHE_TTL_MS = 5 * 60_000;

interface RadarCacheEntry {
  at: number;
  payload: SectorGroupsMultiPeriodPayload;
}

const radarCache = new Map<string, RadarCacheEntry>();

/** Test-only: drop the in-module group cache between renders. */
export function clearRadarCache(): void {
  radarCache.clear();
}

/** One plotted sector: its name, series ink and per-period change (null = no quote). */
export interface RadarSectorSeries {
  name: string;
  color: string;
  values: (number | null)[];
}

/**
 * Pivot per-period group lists into per-sector profiles, rank by |1D| (name
 * breaks ties so the order is deterministic and the palette assignment is
 * stable across reloads), and keep the top `limit`. Inks are positional from
 * the radar's separated ramp order: index 0 is the strongest 1D mover.
 */
export function radarSectorSeries(
  groupsByPeriod: Partial<Record<RadarPeriod, readonly SectorGroup[] | null | undefined>>,
  limit = RADAR_SERIES_LIMIT,
): RadarSectorSeries[] {
  const byPeriod = new Map<RadarPeriod, Map<string, number>>();
  const names = new Set<string>();
  for (const period of RADAR_PERIODS) {
    const values = new Map<string, number>();
    for (const group of groupsByPeriod[period] ?? []) {
      const name = typeof group?.name === "string" ? group.name.trim() : "";
      if (!name || !isFiniteNumber(group.change)) continue;
      values.set(name, group.change);
      names.add(name);
    }
    byPeriod.set(period, values);
  }
  const rows = [...names].map((name) => ({
    name,
    values: RADAR_PERIODS.map((period) => byPeriod.get(period)?.get(name) ?? null),
  }));
  rows.sort(
    (a, b) =>
      Math.abs(b.values[0] ?? 0) - Math.abs(a.values[0] ?? 0) || a.name.localeCompare(b.name),
  );
  return rows.slice(0, Math.max(0, limit)).map((row, index) => ({
    ...row,
    color: RADAR_SERIES_INKS[index % RADAR_SERIES_INKS.length]!,
  }));
}

/** Round a magnitude up to the next half step so the extreme vertex keeps headroom. */
function roundUpHalf(value: number): number {
  return Math.ceil(value * 2) / 2;
}

/**
 * Symmetric max per period axis: the largest |change| across the shown
 * sectors for that period, rounded up to the next 0.5 (0.5 floor). Empty or
 * all-zero axes still get 0.5 so geometry never divides by zero.
 */
export function radarAxisMaxima(series: readonly RadarSectorSeries[]): number[] {
  return RADAR_PERIODS.map((_, index) => {
    let maxAbs = 0;
    for (const entry of series) {
      const value = entry.values[index];
      if (isFiniteNumber(value)) maxAbs = Math.max(maxAbs, Math.abs(value));
    }
    return Math.max(0.5, roundUpHalf(maxAbs));
  });
}

/**
 * Signed value → radius on a symmetric axis: −max lands on the centre, 0 on
 * the middle ring, +max on the outer ring. Missing values plot as 0 (centre
 * ring) and the table shows the dash instead.
 */
export function radarRadius(value: number | null, axisMax: number, radius: number): number {
  const max = isFiniteNumber(axisMax) && axisMax > 0 ? axisMax : 1;
  const bounded = Math.max(-max, Math.min(max, isFiniteNumber(value) ? value : 0));
  return ((bounded + max) / (2 * max)) * radius;
}

/** Axis tick ink: whole values as integers, else one decimal (`7.5`). */
export function formatAxisMax(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

const WIDTH = 640;
const HEIGHT = 420;
const CENTER_X = WIDTH / 2;
const CENTER_Y = 212;
const RADIUS = 148;
const LABEL_GAP = 24;
/** SVG text cannot take a class, so every chart label reads the shared micro token. */
const MICRO_PX = `${typeSize("micro")}px`;
/** Baseline gap between a period label and its ±max line: micro line-height + 2. */
const AXIS_TICK_OFFSET = typeSize("micro") + 2;
const RING_STEPS = [25, 50, 75, 100] as const;
const AXIS_COUNT = RADAR_PERIODS.length;

const angleAt = (index: number): number => -Math.PI / 2 + (index * 2 * Math.PI) / AXIS_COUNT;

const pointAt = (index: number, radius: number): [number, number] => {
  const angle = angleAt(index);
  return [CENTER_X + radius * Math.cos(angle), CENTER_Y + radius * Math.sin(angle)];
};

const formatPoint = ([x, y]: [number, number]): string => `${x.toFixed(1)},${y.toFixed(1)}`;

const ringPoints = (radius: number): string =>
  Array.from({ length: AXIS_COUNT }, (_, index) => formatPoint(pointAt(index, radius))).join(" ");

const ringPath = (radius: number): string =>
  `M ${Array.from({ length: AXIS_COUNT }, (_, index) => formatPoint(pointAt(index, radius))).join(" L ")} Z`;

const bandPath = (inner: number, outer: number): string =>
  `${ringPath(outer)} ${ringPath(inner)}`;

const axisAnchor = (index: number): "start" | "middle" | "end" => {
  const cos = Math.cos(angleAt(index));
  if (cos > 0.25) return "start";
  if (cos < -0.25) return "end";
  return "middle";
};

const axisOffsetY = (index: number): number => {
  const sin = Math.sin(angleAt(index));
  if (sin > 0.6) return 10;
  if (sin < -0.6) return -4;
  return 4;
};

type LoadPhase =
  | { status: "loading" }
  | { status: "ready" }
  | { status: "error"; message: string };

export function RadarView(props: VisRenderProps) {
  const uid = createUniqueId();
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)", false);
  const [phase, setPhase] = createSignal<LoadPhase>({ status: "loading" });
  const [groupsByPeriod, setGroupsByPeriod] = createSignal<
    Partial<Record<RadarPeriod, readonly SectorGroup[]>>
  >({});

  const market = (): string => (props.currency === "USD" ? "america" : "india");

  let disposed = false;
  let requestSeq = 0;
  const controllers = new Set<AbortController>();

  const load = async () => {
    const id = ++requestSeq;
    // A market switch or a retry supersedes the previous request: one
    // controller per load, aborted on the next load or unmount.
    for (const controller of controllers) controller.abort();
    controllers.clear();
    const controller = new AbortController();
    controllers.add(controller);
    setPhase({ status: "loading" });
    const currentMarket = market();
    const startedAt = Date.now();

    try {
      const cached = radarCache.get(currentMarket);
      let payload: SectorGroupsMultiPeriodPayload;
      if (cached && startedAt - cached.at < RADAR_CACHE_TTL_MS) {
        payload = cached.payload;
      } else {
        payload = await fetchSectorGroupsMultiPeriod({
          periods: [...RADAR_PERIODS],
          classify: "sector",
          market: currentMarket,
          signal: controller.signal,
        });
        radarCache.set(currentMarket, { at: Date.now(), payload });
      }
      if (disposed || id !== requestSeq) return;
      const next: Partial<Record<RadarPeriod, readonly SectorGroup[]>> = {};
      for (const period of RADAR_PERIODS) {
        const groups = payload?.groups_by_period?.[period];
        next[period] = Array.isArray(groups) ? groups : [];
      }
      setGroupsByPeriod(next);
      setPhase({ status: "ready" });
    } catch (error) {
      if (disposed || id !== requestSeq || controller.signal.aborted) return;
      setPhase({
        status: "error",
        message:
          error instanceof Error && error.message
            ? error.message
            : "Could not load sector profiles.",
      });
    } finally {
      controllers.delete(controller);
    }
  };

  // Market = currency here (the panel's one universe signal), so a switch refetches.
  createEffect(on(() => market(), () => void load()));

  onCleanup(() => {
    disposed = true;
    for (const controller of controllers) controller.abort();
    controllers.clear();
  });

  const series = createMemo(() => radarSectorSeries(groupsByPeriod()));
  const maxima = createMemo(() => radarAxisMaxima(series()));
  const hasData = createMemo(() => series().length > 0);
  /** Weakest first in the SVG so the strongest sector's outline lands on top. */
  const drawOrder = createMemo(() => [...series()].reverse());

  const seriesPointList = (entry: RadarSectorSeries): Array<[number, number]> =>
    entry.values.map((value, index) =>
      pointAt(index, radarRadius(value, maxima()[index] ?? 1, RADIUS)),
    );

  const seriesPolygon = (entry: RadarSectorSeries): string =>
    seriesPointList(entry).map(formatPoint).join(" ");

  const seriesSummary = (entry: RadarSectorSeries): string =>
    `${entry.name}: ${entry.values
      .map((value, index) => `${RADAR_PERIODS[index]} ${formatSignedPct(value)}`)
      .join(" · ")}`;

  const gradientId = (index: number): string => `radar-${uid}-fill-${index}`;

  const motionCss = (): string =>
    reducedMotion()
      ? ""
      : `
    .radar-series { animation: radar-${uid}-in 420ms ${MOTION_EASING_STANDARD} both; transform-box: view-box; transform-origin: ${CENTER_X}px ${CENTER_Y}px; }
    @keyframes radar-${uid}-in { from { opacity: 0; transform: scale(0.55); } }
  `;

  // Legend isolation (the prototype's emphasis): the active entry keeps full
  // ink and the rest dim. Entries are native buttons, so the same isolation is
  // reachable from the keyboard - focus activates, blur clears, Enter/Space
  // toggles - not just from the mouse. Dimming lands on the shape elements, not
  // the animated group, so the CSS enter animation and the isolation opacity
  // never fight over one property.
  const [activeSeries, setActiveSeries] = createSignal<string | null>(null);
  /** The entry that currently holds keyboard focus, so a mouseleave cannot
   * clear an isolation the keyboard user is still on. */
  let focusedSeries: string | null = null;
  const dimmed = (name: string): number => {
    const active = activeSeries();
    return active !== null && active !== name ? 0.22 : 1;
  };
  const legendFocus = (name: string): void => {
    focusedSeries = name;
    setActiveSeries(name);
  };
  const legendBlur = (name: string): void => {
    if (focusedSeries === name) focusedSeries = null;
    if (activeSeries() === name) setActiveSeries(null);
  };
  const legendEnter = (name: string): void => {
    if (focusedSeries === null) setActiveSeries(name);
  };
  const legendLeave = (name: string): void => {
    if (focusedSeries !== name && activeSeries() === name) setActiveSeries(null);
  };
  const legendToggle = (name: string): void => {
    setActiveSeries(activeSeries() === name ? null : name);
  };

  const chartAriaLabel = (): string =>
    `Radar chart of the top ${series().length} sectors by 1-day change across ${AXIS_COUNT} period axes (${RADAR_PERIODS.join(", ")}). ` +
    `Each axis is scaled symmetrically around zero to its own maximum absolute change; the middle ring is zero. ` +
    `Exact values are in the table below.`;

  const errorMessage = (): string => {
    const current = phase();
    return current.status === "error" ? current.message : "";
  };

  return (
    <VisFrame testId="radar-view">
      <ToolbarRow
        gap={8}
        wrap={false}
        clip
        className="h-10 flex-shrink-0 border-b px-2"
        style={{ "border-color": VIZ_GRID }}
        data-testid="radar-toolbar"
      >
        <VisTitle>Sector radar</VisTitle>
        <Show when={phase().status === "ready" && hasData()}>
          <Text
            span
            size="xs"
            c={VIZ_MUTED}
            className="whitespace-nowrap hidden sm:inline"
            data-testid="radar-scale-note"
          >
            top {RADAR_SERIES_LIMIT} by |1D| · each axis ± its own max
          </Text>
        </Show>
        <Box className="flex-1 min-w-0" />
        <Show when={phase().status === "ready" && hasData()}>
          <Text
            span
            size="xs"
            c={VIZ_MUTED}
            className="whitespace-nowrap font-mono tabular-nums"
            data-testid="radar-count"
          >
            {series().length} sectors · {AXIS_COUNT} periods
          </Text>
        </Show>
      </ToolbarRow>

      <Switch>
        <Match when={phase().status === "loading"}>
          <Box
            className="flex-1 min-w-0 min-h-0 flex flex-col gap-2 p-2"
            data-testid="radar-loading"
          >
            <Skeleton h={260} w="100%" radius="sm" data-testid="radar-skeleton-chart" />
            <For each={[0, 1, 2, 3]}>
              {() => <Skeleton h={20} w="100%" radius="sm" data-testid="radar-skeleton-row" />}
            </For>
          </Box>
        </Match>
        <Match when={phase().status === "error"}>
          <Box
            className="flex-1 min-w-0 min-h-0 flex flex-col items-center justify-center gap-3 p-4"
            style={{ "min-height": "280px" }}
            data-testid="radar-error"
          >
            <Text span size="sm" c={VIZ_DOWN}>
              {errorMessage()}
            </Text>
            <Button size="xs" data-testid="radar-retry" onClick={() => void load()}>
              Retry
            </Button>
          </Box>
        </Match>
        <Match when={phase().status === "ready" && !hasData()}>
          <Box
            className="flex-1 min-w-0 min-h-0 flex items-center justify-center p-4"
            style={{ "min-height": "280px" }}
            data-testid="radar-empty"
          >
            <Text span size="sm" c={VIZ_MUTED}>
              No sector data to profile.
            </Text>
          </Box>
        </Match>
        <Match when={phase().status === "ready" && hasData()}>
          <Box
            className="flex-1 min-h-0 min-w-0 overflow-auto p-2 flex flex-col gap-2"
            data-testid="radar-body"
            data-reduced-motion={reducedMotion() ? "true" : "false"}
          >
            {/* The chart is the hero: it fills the body instead of letterboxing
                inside a centred 860px column. The table keeps its own scroll. */}
            <Box
              className="flex flex-col gap-2"
              style={{ width: "100%" }}
              data-testid="radar-content"
            >
              <Box
                className="flex min-h-0 flex-1 justify-center"
                style={{
                  // Fills the body but never balloons: a 4K pane keeps the radar
                  // at a readable hero size instead of stretching the radii.
                  width: "100%",
                  "max-width": "980px",
                  "max-height": "560px",
                  margin: "0 auto",
                }}
              >
                <svg
                  role="img"
                  aria-label={chartAriaLabel()}
                  viewBox={`0 0 ${WIDTH} ${HEIGHT}`}
                  preserveAspectRatio="xMidYMid meet"
                  data-testid="radar-chart"
                  data-axis-maxes={maxima().join(",")}
                  style={{
                    width: "100%",
                    height: "100%",
                    "min-height": "320px",
                    display: "block",
                    "font-family": MONO,
                    "font-variant-numeric": "tabular-nums",
                    "overflow-x": "visible",
                  }}
                >
                  <Show when={motionCss()}>
                    <style>{motionCss()}</style>
                  </Show>
                  <defs>
                    <For each={series()}>
                      {(entry, index) => (
                        <linearGradient
                          id={gradientId(index())}
                          x1="0"
                          y1="0"
                          x2="0.2"
                          y2="1"
                        >
                          <stop offset="0%" stop-color={alpha(entry.color, 0.46)} />
                          <stop offset="55%" stop-color={alpha(entry.color, 0.18)} />
                          <stop offset="100%" stop-color={alpha(entry.color, 0.05)} />
                        </linearGradient>
                      )}
                    </For>
                  </defs>

                  <g aria-hidden="true">
                    {/* Alternating ring bands: texture under the grid, never a data encoding. */}
                    <For each={[[25, 50], [75, 100]] as const}>
                      {([inner, outer]) => (
                        <path
                          d={bandPath((RADIUS * inner) / 100, (RADIUS * outer) / 100)}
                          fill={alpha(CHART_AXIS, 0.08)}
                          fill-rule="evenodd"
                        />
                      )}
                    </For>

                    <For each={RING_STEPS}>
                      {(step) => (
                        <polygon
                          points={ringPoints((RADIUS * step) / 100)}
                          fill="none"
                          stroke={step === 50 ? CHART_AXIS : CHART_GRID}
                          stroke-width={step === 50 ? 1.25 : 0.75}
                          stroke-dasharray={step === 50 ? undefined : "3 5"}
                          data-testid={step === 50 ? "radar-zero-ring" : "radar-ring"}
                        />
                      )}
                    </For>

                    <For each={RADAR_PERIODS}>
                      {(_, index) => {
                        const [x, y] = pointAt(index(), RADIUS);
                        return (
                          <>
                            <line
                              x1={CENTER_X}
                              y1={CENTER_Y}
                              x2={x}
                              y2={y}
                              stroke={CHART_GRID}
                              stroke-width={1}
                            />
                            <line
                              x1={x}
                              y1={y}
                              x2={pointAt(index(), RADIUS + 6)[0]}
                              y2={pointAt(index(), RADIUS + 6)[1]}
                              stroke={CHART_AXIS}
                              stroke-width={1}
                            />
                            <circle cx={x} cy={y} r={1.8} fill={CHART_AXIS} />
                          </>
                        );
                      }}
                    </For>

                    <circle cx={CENTER_X} cy={CENTER_Y} r={2} fill={CHART_AXIS} />

                    {/* Ring ticks on the north spoke; the middle ring is the zero line. */}
                    <For each={RING_STEPS}>
                      {(step) => {
                        const y = CENTER_Y - (RADIUS * step) / 100;
                        return (
                          <>
                            <line
                              x1={CENTER_X}
                              y1={y}
                              x2={CENTER_X + 4}
                              y2={y}
                              stroke={CHART_AXIS}
                              stroke-width={1}
                            />
                            <Show when={step === 50}>
                              <text
                                x={CENTER_X + 7}
                                y={y + 4}
                                font-size={MICRO_PX}
                                fill={VIZ_MUTED}
                                text-anchor="start"
                                style={{
                                  "paint-order": "stroke",
                                  stroke: VIZ_BG,
                                  "stroke-width": "3px",
                                  "stroke-linejoin": "round",
                                }}
                                data-testid="radar-zero-label"
                              >
                                0
                              </text>
                            </Show>
                          </>
                        );
                      }}
                    </For>
                  </g>

                  <g aria-hidden="true">
                    <For each={RADAR_PERIODS}>
                      {(period, index) => {
                        const [x, y] = pointAt(index(), RADIUS + LABEL_GAP);
                        const anchor = axisAnchor(index());
                        const offsetY = axisOffsetY(index());
                        return (
                          <>
                            <text
                              x={x}
                              y={y + offsetY}
                              font-size={MICRO_PX}
                              font-weight={600}
                              fill={CHART_LABEL}
                              text-anchor={anchor}
                              data-testid="radar-axis-label"
                            >
                              {period}
                            </text>
                            <text
                              x={x}
                              y={y + offsetY + AXIS_TICK_OFFSET}
                              font-size={MICRO_PX}
                              fill={VIZ_MUTED}
                              text-anchor={anchor}
                              data-testid="radar-axis-max"
                            >
                              {`±${formatAxisMax(maxima()[index()] ?? 0.5)}%`}
                            </text>
                          </>
                        );
                      }}
                    </For>
                  </g>

                  <For each={drawOrder()}>
                    {(entry) => {
                      const rank = createMemo(() =>
                        series().findIndex((candidate) => candidate.name === entry.name),
                      );
                      return (
                        <g
                          class="radar-series"
                          data-testid="radar-series"
                          data-series={entry.name}
                          style={{
                            "animation-delay": reducedMotion() ? undefined : `${rank() * 60}ms`,
                          }}
                        >
                          <polygon
                            points={seriesPolygon(entry)}
                            fill={`url(#${gradientId(rank())})`}
                            stroke={entry.color}
                            stroke-width={1.9}
                            stroke-linejoin="round"
                            stroke-linecap="round"
                            stroke-dasharray={
                              RADAR_SERIES_DASH[rank() % RADAR_SERIES_DASH.length]
                            }
                            opacity={dimmed(entry.name)}
                            data-testid="radar-polygon"
                          >
                            <title>{seriesSummary(entry)}</title>
                          </polygon>
                          <For each={seriesPointList(entry)}>
                            {([x, y]) => (
                              <circle
                                cx={x}
                                cy={y}
                                r={2.8}
                                fill={entry.color}
                                stroke={VIZ_BG}
                                stroke-width={1.2}
                                opacity={dimmed(entry.name)}
                                data-testid="radar-vertex"
                              />
                            )}
                          </For>
                        </g>
                      );
                    }}
                  </For>
                </svg>
              </Box>

              <Box
                className="flex flex-wrap items-center gap-x-3 gap-y-1 px-1"
                role="list"
                aria-label="Sector legend"
                data-testid="radar-legend"
              >
                <For each={series()}>
                  {(entry, index) => (
                    <Box
                      className="flex items-center"
                      role="listitem"
                      data-testid="radar-legend-item"
                      data-series={entry.name}
                    >
                      <button
                        type="button"
                        className="flex cursor-pointer items-center gap-1.5 rounded-fin border-0 bg-transparent px-1 py-0.5 text-left hover:bg-fin-surface-alt/60"
                        data-testid="radar-legend-button"
                        data-series={entry.name}
                        aria-pressed={activeSeries() === entry.name}
                        onMouseEnter={() => legendEnter(entry.name)}
                        onMouseLeave={() => legendLeave(entry.name)}
                        onFocus={() => legendFocus(entry.name)}
                        onBlur={() => legendBlur(entry.name)}
                        onKeyDown={(event) => {
                          if (event.key === "Enter" || event.key === " ") {
                            event.preventDefault();
                            legendToggle(entry.name);
                          }
                        }}
                      >
                        <svg
                          width="18"
                          height="10"
                          aria-hidden="true"
                          style={{ "flex-shrink": 0 }}
                        >
                          <rect
                            x="0.5"
                            y="1"
                            width="17"
                            height="8"
                            rx="2"
                            fill={alpha(entry.color, 0.2)}
                          />
                          <line
                            x1="2"
                            y1="5"
                            x2="16"
                            y2="5"
                            stroke={entry.color}
                            stroke-width="1.8"
                            stroke-linecap="round"
                            stroke-dasharray={
                              RADAR_SERIES_DASH[index() % RADAR_SERIES_DASH.length]
                            }
                            data-testid="radar-legend-swatch"
                          />
                        </svg>
                        <Text span size="xs" c={VIZ_TEXT} className="whitespace-nowrap">
                          {entry.name}
                        </Text>
                        <Text
                          span
                          size="xs"
                          c={VIZ_MUTED}
                          className="whitespace-nowrap font-mono tabular-nums"
                        >
                          {formatSignedPct(entry.values[0] ?? null)}
                        </Text>
                      </button>
                    </Box>
                  )}
                </For>
              </Box>

              <Box className="min-w-0 overflow-x-auto" data-testid="radar-table-wrap">
                <table
                  className="w-full border-collapse font-mono tabular-nums"
                  style={{ "font-size": `${typeSize("micro")}px` }}
                  data-testid="radar-table"
                >
                  <thead>
                    <tr>
                      <th
                        scope="col"
                        className="text-left"
                        style={{
                          color: VIZ_MUTED,
                          padding: "4px 8px",
                          "border-bottom": `1px solid ${CHART_AXIS}`,
                          "font-weight": 600,
                        }}
                      >
                        Sector
                      </th>
                      <For each={RADAR_PERIODS}>
                        {(period) => (
                          <th
                            scope="col"
                            className="text-right"
                            style={{
                              color: CHART_LABEL,
                              padding: "4px 8px",
                              "border-bottom": `1px solid ${CHART_AXIS}`,
                              "font-weight": 600,
                            }}
                          >
                            {period}
                          </th>
                        )}
                      </For>
                    </tr>
                  </thead>
                  <tbody>
                    <For each={series()}>
                      {(entry) => (
                        <tr data-testid="radar-table-row" data-sector={entry.name}>
                          <th
                            scope="row"
                            className="text-left whitespace-nowrap"
                            style={{
                              color: VIZ_TEXT,
                              padding: "3px 8px",
                              "font-weight": 400,
                              "border-bottom": `1px solid ${alpha(VIZ_GRID, 0.7)}`,
                            }}
                          >
                            <span
                              aria-hidden="true"
                              style={{
                                display: "inline-block",
                                width: "7px",
                                height: "7px",
                                "border-radius": "50%",
                                "background-color": entry.color,
                                "margin-right": "6px",
                                "vertical-align": "baseline",
                              }}
                            />
                            {entry.name}
                          </th>
                          <For each={entry.values}>
                            {(value, index) => (
                              <td
                                className="text-right"
                                data-testid="radar-table-cell"
                                data-sector={entry.name}
                                data-period={RADAR_PERIODS[index()]}
                                style={{
                                  color: VIZ_MUTED,
                                  padding: "3px 8px",
                                  "border-bottom": `1px solid ${alpha(VIZ_GRID, 0.7)}`,
                                }}
                              >
                                {formatSignedPct(value)}
                              </td>
                            )}
                          </For>
                        </tr>
                      )}
                    </For>
                  </tbody>
                </table>
              </Box>

              <Box
                className="flex flex-shrink-0 items-center gap-2 px-1 py-1"
                style={{ "background-color": VIZ_PANEL }}
                data-testid="radar-note"
              >
                <Text span size="xs" c={VIZ_MUTED}>
                  middle ring = 0 · each period axis scaled to its own max |change| (printed
                  under the axis label) · exact values in the table
                </Text>
              </Box>
            </Box>
          </Box>
        </Match>
      </Switch>
    </VisFrame>
  );
}
