import { typeSize } from "@/ui/typography";
import * as palette from "@/ui/palette";
import type { OptionReplayResult, ReplayFrame } from "@/types/optionsPaper";
import type { ChartPreviewData, PreviewCandle } from "@/api/chartPreview";
import type { ReplayCandle } from "@/types/replay";

/**
 * ECharts option keys are camelCase — a kebab `font-size` / `width` is silently
 * ignored, which is why the replay axes previously rendered at the browser
 * default. These live here as the single source for both replay charts.
 */
export const CHART_LABEL_FONT_SIZE = typeSize("micro");
export const PROFIT_AREA_TINT = palette.alpha(palette.POSITIVE, 0.2);
export const LOSS_AREA_TINT = palette.alpha(palette.NEGATIVE, 0.2);

const axisLabel = {
  fontSize: CHART_LABEL_FONT_SIZE,
  fontFamily: palette.MONO,
  color: palette.CHART_MUTED,
  hideOverlap: true,
};

/** Mark labels sit on the panel surface, never directly on a saturated line. */
const markLabel = {
  backgroundColor: palette.SURFACE,
  borderColor: palette.BORDER,
  borderWidth: 1,
  borderRadius: 3,
  padding: [2, 4] as [number, number],
  fontSize: CHART_LABEL_FONT_SIZE,
  fontFamily: palette.MONO,
};

const tooltipBase = {
  backgroundColor: palette.TOOLTIP_BG,
  borderColor: palette.TOOLTIP_BORDER,
  borderWidth: 1,
  textStyle: { color: palette.TOOLTIP_TEXT, fontSize: CHART_LABEL_FONT_SIZE },
  extraCssText: "border-radius:4px",
};

function escapeHtml(value: string): string {
  return value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

function finite(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function inr(value: number): string {
  if (!Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  const body = abs >= 1000
    ? `${(abs / 1000).toFixed(1)}k`
    : value.toFixed(2).replace(/\.?0+$/, "");
  return `${value < 0 ? "-" : ""}₹${body}`;
}

/** Underlying points: plain en-IN numbers — never ₹, never the k abbreviation. */
function pts(value: number): string {
  if (!Number.isFinite(value)) return "—";
  return value.toLocaleString("en-IN", { maximumFractionDigits: 2 });
}

interface TooltipFrame {
  t?: string;
  priced?: boolean;
  active?: Record<string, boolean>;
  grossPnl?: number | null;
  chargesBooked?: number | null;
}

/** Axis-trigger tooltip: names the figure instead of dumping a raw series key. */
export function replayPathTooltipHtml(raw: unknown, frame?: TooltipFrame | null, fillIso?: string | null): string {
  const list = Array.isArray(raw) ? raw : [raw];
  // Past/future split: at a future stamp the solid series carries null, so
  // prefer whichever named series has a finite value at this axis position.
  const finiteValueOf = (entry: unknown): number | null => {
    const value = (entry as { value?: unknown } | undefined)?.value;
    return finite(Array.isArray(value) ? value[1] : value);
  };
  const named = list.find((p) => (p as { seriesName?: string })?.seriesName === "net P&L");
  const point = ((finiteValueOf(named) !== null ? named : list.find((p) => finiteValueOf(p) !== null)) ??
    named ??
    list[0]) as { axisValue?: unknown; value?: unknown } | undefined;
  const stamp = typeof point?.axisValue === "string" ? point.axisValue : "";
  const when = stamp ? `${stamp.slice(5, 10)} ${stamp.slice(11, 16)}` : "—";
  const value = finite(Array.isArray(point?.value) ? point.value[1] : point?.value);
  const pnl = value === null ? "no frame at this time" : inr(value);
  const activeValues = frame?.active ? Object.values(frame.active) : [];
  const anyActive = activeValues.length > 0 ? activeValues.some((entry) => entry === true) : null;
  const state =
    activeValues.length > 0 && !anyActive
      ? "before entry"
      : frame?.priced === false
        ? "last price carried forward"
        : "priced";
  const lines = [
    `<div style="font-weight:600">${escapeHtml(when)}</div>`,
    `<div>Profit/loss at recorded prices <b>${pnl}</b> · ${state}</div>`,
  ];
  const atOrAfterFill =
    frame != null &&
    (anyActive === true || (fillIso != null && typeof frame.t === "string" && frame.t >= fillIso));
  if (atOrAfterFill && frame) {
    const gross = finite(frame.grossPnl);
    const charges = finite(frame.chargesBooked);
    // Charges come only from the backend field; absent on legacy frames the
    // charges segment is omitted rather than derived from gross/net.
    if (charges !== null) {
      const bookedClock = fillIso ? fillIso.slice(11, 16) : "";
      const move = gross !== null ? `Premium move ${inr(gross)} − entry charges booked at ${bookedClock} ${inr(charges)}` : `Entry charges booked at ${bookedClock} ${inr(charges)}`;
      lines.push(`<div>${move}</div>`);
    }
  }
  lines.push(`<div style="color:${palette.CHART_MUTED}">After entry charges only — exit charges not included.</div>`);
  return lines.join("");
}

/** Value-axis tooltip: states that the curve is intrinsic value, not MTM. */
export function replayPayoffTooltipHtml(raw: unknown): string {
  const item = (Array.isArray(raw) ? raw[0] : raw) as { value?: unknown } | undefined;
  const row = Array.isArray(item?.value) ? item.value : [];
  const spot = finite(row[0]);
  const pnl = finite(row[1]);
  return [
    `<div style="font-weight:600">Underlying ${spot === null ? "—" : pts(spot)}</div>`,
    `<div>Expiry payoff <b>${pnl === null ? "—" : inr(pnl)}</b></div>`,
    `<div style="color:${palette.CHART_MUTED}">intrinsic value at expiry · gross of costs</div>`,
  ].join("");
}

/** Everything in the path chart that does not depend on the playhead. */
export interface PathChartBase {
  /** Option fields shared by every playhead position; `series` is per frame. */
  option: Record<string, unknown>;
  points: Array<[string, number]>;
  positive: Array<[string, number]>;
  negative: Array<[string, number]>;
  preFillPoints: Array<[string, number] | null>;
  anyPreFill: boolean;
}

/**
 * Stable half of the path chart: every frame-wide derivation and the option
 * fields the playhead does not move. The panel memoises this, so a replay step
 * (up to 25/s at high playback speed) only re-assembles the playhead series
 * instead of re-mapping all frames.
 */
export function pathChartBase(
  result: OptionReplayResult | null,
  compact = false,
): PathChartBase {
  const frames: ReplayFrame[] = result?.frames ?? [];
  const points: Array<[string, number]> = frames.map((frame) => [frame.t, finite(frame.netPnl) ?? 0]);
  const positive: Array<[string, number]> = points.map(([t, pnl]) => [t, Math.max(0, pnl)]);
  const negative: Array<[string, number]> = points.map(([t, pnl]) => [t, Math.min(0, pnl)]);
  const isPreFill = (frame: ReplayFrame): boolean => {
    const values = frame.active ? Object.values(frame.active) : [];
    return values.length > 0 && !values.some((entry) => entry === true);
  };
  const anyPreFill = frames.some(isPreFill);
  const fillIso =
    result?.fillTime ??
    frames.find((frame) => {
      const values = frame.active ? Object.values(frame.active) : [];
      return values.some((entry) => entry === true);
    })?.t ??
    null;
  const frameByT = new Map(frames.map((frame) => [frame.t, frame]));
  const preFillPoints: Array<[string, number] | null> = frames.map((frame) =>
    isPreFill(frame) ? [frame.t, finite(frame.netPnl) ?? 0] : null,
  );
  const option: Record<string, unknown> = {
    animation: false,
    backgroundColor: "transparent",
    // A 390px cell needs wider gutters and a sparser tick set; at 1600 the
    // original margins and label density are preserved.
    // Compact reserves a 36px right gutter so the rotated PLAYHEAD pill at
    // the last category sits fully inside the canvas instead of clipping.
    grid: compact
      ? { left: "6px", right: "36px", top: "26px", bottom: "40px", containLabel: true }
      : { left: "12px", right: "16px", top: "18px", bottom: "26px", containLabel: true },
    tooltip: {
      ...tooltipBase,
      trigger: "axis",
      axisPointer: { type: "line", lineStyle: { color: palette.CHART_CROSSHAIR } },
      formatter: (raw: unknown) => {
        const list = Array.isArray(raw) ? raw : [raw];
        const first = list[0] as { axisValue?: unknown } | undefined;
        const stamp = typeof first?.axisValue === "string" ? first.axisValue : "";
        return replayPathTooltipHtml(raw, frameByT.get(stamp) ?? null, fillIso);
      },
    },
    xAxis: {
      type: "category",
      data: frames.map((frame) => frame.t),
      axisLabel: {
        ...axisLabel,
        // Compact shows ~4 HH:MM ticks: with a handful of frames every tick
        // fits, but interval:0 over a full session (346 frames) smeared into
        // one unreadable grey bar, so thin by count and let overlaps drop.
        ...(compact
          ? {
              interval: Math.max(0, Math.floor(frames.length / 4) - 1),
              hideOverlap: frames.length > 8,
            }
          : {}),
        formatter: (value: string) => compact
          ? value.slice(11, 16)
          : value.slice(5, 16).replace("T", " "),
      },
      axisLine: { lineStyle: { color: palette.AXIS_LINE } },
    },
    yAxis: {
      type: "value",
      scale: true,
      axisLabel: { ...axisLabel, margin: 14, formatter: (value: number) => (Math.round(value * 100) === 0 ? "" : inr(value)) },
      axisLine: { lineStyle: { color: palette.AXIS_LINE } },
      splitLine: { lineStyle: { color: palette.AXIS_SPLIT } },
    },
  };
  return { option, points, positive, negative, preFillPoints, anyPreFill };
}

/** Assemble the playhead-dependent series over a memoised base. */
export function pathChartOptionAt(
  base: PathChartBase,
  asOf: string | null,
): Record<string, unknown> {
  const { points, positive, negative, preFillPoints, anyPreFill } = base;
  // The playhead marker clamps to the displayed frames at or before it: a
  // playhead past the bound must never mark a frame the panel is not showing.
  const eligible = asOf ? points.filter(([t]) => t <= asOf) : points;
  const active = eligible.at(-1) ?? null;
  // Future fade: frames after the playhead render pale (rest of the day) in
  // separate series; the boundary point is shared so the pale line connects
  // to the solid path. No future frames -> series unchanged.
  const isFutureT = (t: string) => active !== null && t > active[0];
  const hasFuture = points.some(([t]) => isFutureT(t));
  const pastPoints = hasFuture ? points.map((point) => (isFutureT(point[0]) ? null : point)) : points;
  const futurePoints = hasFuture
    ? points.map((point) => (isFutureT(point[0]) || point[0] === active![0] ? point : null))
    : [];
  const pastPositive = hasFuture ? positive.map((point) => (isFutureT(point[0]) ? null : point)) : positive;
  const pastNegative = hasFuture ? negative.map((point) => (isFutureT(point[0]) ? null : point)) : negative;
  const futurePositive = hasFuture
    ? positive.map((point) => (isFutureT(point[0]) || point[0] === active![0] ? point : null))
    : [];
  const futureNegative = hasFuture
    ? negative.map((point) => (isFutureT(point[0]) || point[0] === active![0] ? point : null))
    : [];
  // The playhead usually sits on the last frame; a top label there would be
  // clipped by the right gutter, so it flips inside the plot.
  const activeAtRightEdge =
    active !== null && points.length > 0 && active[0] === points[points.length - 1][0];
  return {
    ...base.option,
    series: [
      {
        name: "profit",
        type: "line",
        showSymbol: false,
        silent: true,
        data: pastPositive,
        lineStyle: { opacity: 0 },
        areaStyle: { color: PROFIT_AREA_TINT },
      },
      {
        name: "loss",
        type: "line",
        showSymbol: false,
        silent: true,
        data: pastNegative,
        lineStyle: { opacity: 0 },
        areaStyle: { color: LOSS_AREA_TINT },
      },
      {
        name: "net P&L",
        type: "line",
        showSymbol: false,
        z: 3,
        data: pastPoints,
        lineStyle: { color: palette.PRIMARY, width: 2 },
        ...(active
          ? {
              markPoint: {
                symbol: "circle",
                symbolSize: 9,
                silent: true,
                itemStyle: { color: palette.PRIMARY, borderColor: palette.SURFACE, borderWidth: 2 },
                label: {
                  ...markLabel,
                  // A ₹0 value label renders on the dot itself at the origin;
                  // the dot and zero splitLine carry the meaning there.
                  show: Math.round(active[1] * 100) !== 0,
                  position: activeAtRightEdge ? "left" : "top",
                  color: palette.TEXT,
                  formatter: inr(active[1]),
                },
                data: [{ coord: [active[0], active[1]], name: "P&L" }],
              },
            }
          : {}),
        markLine: active
          ? {
              symbol: "none",
              silent: true,
              data: [
                {
                  xAxis: active[0],
                  lineStyle: { color: palette.TERM_SPOT, type: "dotted", width: 1 },
                  label: {
                    ...markLabel,
                    formatter: active[0].length >= 16 ? active[0].slice(11, 16) : active[0],
                    color: palette.TERM_SPOT,
                    // At the right edge the default end caption spills past the
                    // canvas; read it leftwards from the guide instead.
                    ...(activeAtRightEdge
                      ? { position: "insideEndTop" as const, align: "right" as const, offset: [-6, 28] }
                      : {}),
                  },
                },
              ],
            }
          : undefined,
      },
      // Future segment (after the playhead): same hues at low opacity, in
      // separate series so the solid path ends exactly at the playhead.
      ...(hasFuture
        ? [
            {
              name: "profit-future",
              type: "line",
              showSymbol: false,
              silent: true,
              z: 2,
              data: futurePositive,
              lineStyle: { opacity: 0 },
              areaStyle: { color: palette.alpha(palette.POSITIVE, 0.07) },
            },
            {
              name: "loss-future",
              type: "line",
              showSymbol: false,
              silent: true,
              z: 2,
              data: futureNegative,
              lineStyle: { opacity: 0 },
              areaStyle: { color: palette.alpha(palette.NEGATIVE, 0.07) },
            },
            {
              name: "future",
              type: "line",
              showSymbol: false,
              silent: true,
              z: 3,
              data: futurePoints,
              lineStyle: { color: palette.PRIMARY, width: 2, opacity: 0.35 },
            },
          ]
        : []),
      // Pre-fill frames are drawn apart from the held path: dashed with hollow
      // markers, so a not-yet-filled segment never reads as a live line.
      ...(anyPreFill
        ? [
            {
              name: "pre-fill",
              type: "line",
              showSymbol: true,
              symbol: "circle",
              symbolSize: 7,
              silent: true,
              z: 4,
              data: preFillPoints,
              lineStyle: { color: palette.CHART_MUTED, width: 1.5, type: "dashed" },
              itemStyle: {
                color: palette.SURFACE,
                borderColor: palette.CHART_MUTED,
                borderWidth: 1.5,
              },
            },
          ]
        : []),
    ],
  };
}

/** P&L over replay time, with a vertical line and a value marker at the playhead. */
export function pathChartOption(
  result: OptionReplayResult | null,
  asOf: string | null,
  compact = false,
): Record<string, unknown> {
  return pathChartOptionAt(pathChartBase(result, compact), asOf);
}

/**
 * Expiry payoff curve. This is intrinsic value at expiry, not mark-to-market.
 * `payoff` is the interpolated value at spot from the caller's single source;
 * when it is absent the nearest plotted point is used, never a fabricated one.
 */
export function payoffChartOption(
  result: OptionReplayResult | null,
  spot: number,
  payoff: number | null = null,
): Record<string, unknown> {
  const spots = result?.payoff.spots ?? [];
  const expiry = result?.payoff.expiry ?? [];
  const points: Array<[number, number]> = spots.map((value, index) => [
    Number(value),
    finite(expiry[index]) ?? 0,
  ]);
  const positive = points.map(([value, pnl]) => [value, Math.max(0, pnl)]);
  const negative = points.map(([value, pnl]) => [value, Math.min(0, pnl)]);
  const beLines = (result?.breakevens ?? []).map((value) => ({
    xAxis: value,
    lineStyle: { color: palette.CHART_AVG_ENTRY, type: "dashed", width: 1 },
    label: { ...markLabel, formatter: `Break-even ${pts(value)}`, color: palette.CHART_AVG_ENTRY },
  }));

  const spotValue = finite(spot);
  const nearest = points.length
    ? points.reduce((best, point) =>
        Math.abs(point[0] - (spotValue ?? 0)) < Math.abs(best[0] - (spotValue ?? 0)) ? point : best,
      )
    : null;
  const marked = payoff !== null && Number.isFinite(payoff) ? payoff : nearest?.[1] ?? null;
  const markPoint = spotValue !== null && Number.isFinite(marked)
    ? {
        symbol: "circle",
        symbolSize: 9,
        silent: true,
        itemStyle: { color: palette.TERM_SPOT, borderColor: palette.SURFACE, borderWidth: 2 },
        label: { ...markLabel, show: true, position: "top", color: palette.TEXT, formatter: inr(marked!) },
        data: [{ coord: [spotValue, marked], name: "spot payoff" }],
      }
    : undefined;

  return {
    animation: false,
    backgroundColor: "transparent",
    grid: { left: "12px", right: "16px", top: "18px", bottom: "26px", containLabel: true },
    tooltip: { ...tooltipBase, trigger: "axis", formatter: replayPayoffTooltipHtml },
    xAxis: {
      type: "value",
      scale: true,
      axisLabel: { ...axisLabel, formatter: (value: number) => pts(value) },
      axisLine: { lineStyle: { color: palette.AXIS_LINE } },
    },
    yAxis: {
      type: "value",
      scale: true,
      // The lowest y label lands under the first x tick in the bottom-left
      // corner; the curve's own zero line carries the meaning there.
      axisLabel: { ...axisLabel, showMinLabel: false, formatter: (value: number) => inr(value) },
      axisLine: { lineStyle: { color: palette.AXIS_LINE } },
      splitLine: { lineStyle: { color: palette.AXIS_SPLIT } },
    },
    series: [
      {
        name: "profit",
        type: "line",
        showSymbol: false,
        silent: true,
        data: positive,
        lineStyle: { opacity: 0 },
        areaStyle: { color: PROFIT_AREA_TINT },
      },
      {
        name: "loss",
        type: "line",
        showSymbol: false,
        silent: true,
        data: negative,
        lineStyle: { opacity: 0 },
        areaStyle: { color: LOSS_AREA_TINT },
      },
      {
        name: "payoff",
        type: "line",
        showSymbol: false,
        z: 3,
        data: points,
        lineStyle: { color: palette.PRIMARY, width: 2 },
        ...(markPoint ? { markPoint } : {}),
        markLine: {
          symbol: "none",
          silent: true,
          data: [
            { yAxis: 0, lineStyle: { color: palette.CHART_MUTED, type: "dashed", width: 1 } },
            {
              xAxis: spot,
              lineStyle: { color: palette.TERM_SPOT, type: "dotted", width: 1 },
              label: { ...markLabel, formatter: "SPOT", color: palette.TERM_SPOT },
            },
            ...beLines,
          ],
        },
      },
    ],
  };
}

/**
 * Map chart-preview candles onto the replay chart contract for the SPOT tab.
 * Preview times are naive `YYYY-MM-DDTHH:MM` strings; they pass through
 * unchanged because TradingViewChart pins naive times to IST
 * (`toEpochSeconds`, src/utils/chart/time.ts) — the same passthrough
 * BacktestChart uses. All comparisons use the first 16 chars
 * (`YYYY-MM-DDTHH:MM`) on both sides, so an ISO `asOf` with offset and a
 * naive candle time compare as wall-clock strings.
 *
 * Chosen date: the session date when the payload has candles that day;
 * otherwise the latest candle date strictly before it (a non-trading
 * session date — e.g. Sunday — makes the endpoint return the prior trading
 * day's candles); otherwise `null` with no candles. Clipping follows the
 * chosen date: same-day (or later) uses the full datetime bound, an earlier
 * fallback day clips by time-of-day so intraday progression is preserved.
 * With no session date, every valid row is kept (datetime-clipped) and the
 * chosen date is `null`.
 */
/**
 * Spot fallback line from replay frames themselves (recorded underlying
 * spots), used when chart-preview candles are unavailable. Frames are
 * clipped at the playhead minute; non-finite spots are dropped — never
 * fabricated. Identical spots stay (an honest flat line).
 */
export function spotFallbackCandles(
  frames: readonly { t: string; spot: number }[] | null | undefined,
  asOf: string | null | undefined,
): ReplayCandle[] {
  if (!frames) return [];
  const bound = asOf ? asOf.slice(0, 16) : null;
  return frames
    .filter(
      (frame) =>
        frame &&
        typeof frame.t === "string" &&
        frame.t.length >= 16 &&
        Number.isFinite(frame.spot) &&
        (bound === null || frame.t.slice(0, 16) <= bound),
    )
    .map((frame) => ({
      time: frame.t,
      open: frame.spot,
      high: frame.spot,
      low: frame.spot,
      close: frame.spot,
      volume: 0,
    }))
    .sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));
}

export function toSpotChartCandles(
  preview: ChartPreviewData | readonly PreviewCandle[] | null | undefined,
  asOf: string | null | undefined,
  sessionDate?: string | null,
): { candles: ReplayCandle[]; date: string | null } {
  const rows: readonly PreviewCandle[] = Array.isArray(preview)
    ? preview
    : preview && "candles" in preview
      ? preview.candles
      : [];
  const valid = rows
    .filter(
      (candle) =>
        candle &&
        typeof candle.time === "string" &&
        candle.time.length >= 16 &&
        [candle.open, candle.high, candle.low, candle.close].every((value) => Number.isFinite(value)),
    )
    .map((candle) => ({
      time: candle.time,
      open: candle.open,
      high: candle.high,
      low: candle.low,
      close: candle.close,
      volume: Number.isFinite(candle.volume) ? candle.volume : 0,
    }))
    .sort((a, b) => (a.time < b.time ? -1 : a.time > b.time ? 1 : 0));

  const day = sessionDate || null;
  let date: string | null = null;
  let pool = valid;
  if (day) {
    const dates = [...new Set(valid.map((candle) => candle.time.slice(0, 10)))].sort();
    date = dates.includes(day) ? day : ([...dates].reverse().find((candidate) => candidate < day) ?? null);
    if (!date) return { candles: [], date: null };
    pool = valid.filter((candle) => candle.time.slice(0, 10) === date);
  }

  if (!asOf) return { candles: pool, date };
  const asOfDay = asOf.slice(0, 10);
  const candles =
    date !== null && date < asOfDay
      ? pool.filter((candle) => candle.time.slice(11, 16) <= asOf.slice(11, 16))
      : pool.filter((candle) => candle.time.slice(0, 16) <= asOf.slice(0, 16));
  return { candles, date };
}
