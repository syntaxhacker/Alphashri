import { typeSize } from "@/ui/typography";
/**
 * Intuition layer for the IV smile: strike on the x-axis, 25Δ wings as first
 * class markers, and a plain-language read of which side is rich. All of it is
 * a function of the OTM smile points already on screen — no request, no store.
 */

import * as palette from "@/ui/palette";
import { formatVp, type OptionSide, type SmilePoint } from "@/utils/optionsAnalyticsMath";
import { buildSmileAxes, buildSmileLineSeries, formatStrike } from "@/utils/chart/smileOption";

export { formatStrike };

export interface Wing {
  strike: number;
  iv: number;
  delta: number;
}

// Mirrors backend `api/options_conventions.py` DELTA_TARGET (0.25) and
// DELTA_BAND (0.15, 0.35); literals restated because the frontend cannot
// import Python. Presentation markers only — these wings never feed RR/BF.
const WING_TARGET = 0.25;
const WING_LOW = 0.15;
const WING_HIGH = 0.35;

/**
 * Nearest OTM point whose delta sits in the 15–35Δ band, signed by side.
 * Chart-marker locator ONLY: the displayed RR value is the backend `rr25`
 * (delta-interpolated); never subtract these legs to estimate it.
 */
export function findWing(points: readonly SmilePoint[], side: OptionSide): Wing | null {
  let best: Wing | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;
  const signedTarget = side === "CE" ? WING_TARGET : -WING_TARGET;
  for (const point of points) {
    if (point.delta == null || !Number.isFinite(point.delta)) continue;
    const magnitude = Math.abs(point.delta);
    if (magnitude < WING_LOW || magnitude > WING_HIGH) continue;
    if (side === "CE" ? point.delta <= 0 : point.delta >= 0) continue;
    const distance = Math.abs(point.delta - signedTarget);
    if (distance >= bestDistance) continue;
    bestDistance = distance;
    best = { strike: point.strike, iv: point.iv, delta: point.delta };
  }
  return best;
}

export function wingVerdict(vp: number | null): string {
  if (vp == null) return "";
  if (vp < 0) return "PUTS RICH";
  return vp > 0 ? "CALLS RICH" : "FLAT";
}

/** Canonical implementation is `optionsAnalyticsMath.formatVp`; re-exported for existing smile imports. */
export { formatVp };

/**
 * One-line plain-language read, never a bare dash when a wing is missing.
 * `rr` is the backend `rr25` value — the marker legs only name where the
 * wings sit; their IV difference is never computed here.
 */
export function wingAnnotation(call: Wing | null, put: Wing | null, rr: number | null): string {
  const missing: string[] = [];
  if (!put) missing.push("25Δ put missing");
  if (!call) missing.push("25Δ call missing");
  if (missing.length) return missing.join(" · ");
  const verdict = rr == null ? "RR —" : `${wingVerdict(rr)} ${formatVp(rr)}`;
  return `25Δ wings: put ${(put as Wing).iv.toFixed(1)} · call ${(call as Wing).iv.toFixed(1)} → ${verdict}`;
}

export function atmStrikeOf(
  points: readonly { strike: number }[],
  spot: number,
): number | null {
  if (!Number.isFinite(spot) || spot <= 0 || points.length === 0) return null;
  return points.reduce<number>(
    (best, point) => (Math.abs(point.strike - spot) < Math.abs(best - spot) ? point.strike : best),
    points[0].strike,
  );
}

const roundIv = (iv: number): number => Number(iv.toFixed(2));

/** Chart text floor: the analytics band is 206px tall, sub-10px ticks vanish. */
export const CHART_LABEL_FONT_SIZE = typeSize("micro");

/** At most five strike labels across the plot — 38 quotes must never merge. */
export const SMILE_MAX_AXIS_LABELS = 5;

const STRIKE_STEPS = [
  1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 2500, 5000, 10_000,
];

/**
 * Explicit tick step for a dense strike axis. ECharts' own "nice" interval
 * depends on the canvas width, so the same 38-strike chain got a legible axis
 * at 675px and nine colliding labels at 390px. The step is a pure function of
 * the quoted strikes, which makes the result width-independent and testable.
 * Returns 0 when there is nothing to thin (the caller then leaves ECharts auto).
 */
export function strikeAxisInterval(
  strikes: readonly number[],
  maxLabels = SMILE_MAX_AXIS_LABELS,
): number {
  const finite = [...new Set(strikes.filter((strike) => Number.isFinite(strike)))].sort(
    (a, b) => a - b,
  );
  if (finite.length < 2) return 0;
  const span = finite[finite.length - 1] - finite[0];
  if (!(span > 0)) return 0;
  const gaps = finite.slice(1).map((strike, index) => strike - finite[index]);
  const minGap = Math.min(...gaps);
  const raw = span / Math.max(1, maxLabels - 1);
  // Never finer than the quoted strike grid: an invented tick between two
  // strikes is noise, and a two-strike chain only ever needs two labels.
  const nice = STRIKE_STEPS.find((step) => step >= raw) ?? Math.ceil(raw);
  return Math.max(nice, minGap);
}

export interface SmileChartInput {
  ce: readonly SmilePoint[];
  pe: readonly SmilePoint[];
  spot: number;
  legStrikes: readonly number[];
  pain: number | null;
  callWing: Wing | null;
  putWing: Wing | null;
  ink: string;
  /**
   * ATM guide strike from the raw chain (ATM included). Omit to derive from
   * the plotted points (direct callers/tests); SmilePanel always passes it
   * because its series are OTM-only and would misplace the ATM line.
   */
  atmStrike?: number | null;
}

/**
 * ECharts option for the strike-based smile. The axes stay in rupees; the
 * moneyness read moves to the tooltip so it cannot be mistaken for the axis.
 */
export function buildSmileOption(input: SmileChartInput): Record<string, unknown> {
  const { ce, pe, spot, legStrikes, pain, callWing, putWing, ink } = input;
  const ceByStrike = new Map(ce.map((point) => [point.strike, point]));
  const peByStrike = new Map(pe.map((point) => [point.strike, point]));
  const atm = input.atmStrike !== undefined ? input.atmStrike : atmStrikeOf([...ce, ...pe], spot);

  const marks = [
    ...(atm != null
      ? [
          {
            xAxis: atm,
            name: "ATM",
            lineStyle: { color: palette.CHART_SERIES[2], width: 1, type: "solid" as const },
          },
        ]
      : []),
    ...legStrikes.map((strike) => ({
      xAxis: strike,
      name: formatStrike(strike),
      lineStyle: { color: ink, width: 1, type: "dotted" as const },
    })),
    ...(pain != null
      ? [
          {
            xAxis: pain,
            name: "MP",
            lineStyle: { color: palette.CHART_SERIES[3], width: 1, type: "dashed" as const },
          },
        ]
      : []),
  ];

  const tooltipFormatter = (raw: unknown): string => {
    const params = (Array.isArray(raw) ? raw : [raw]) as Array<{
      seriesName?: string;
      value?: unknown;
      color?: string;
    }>;
    const priced = params.find((item) => Array.isArray(item.value));
    const pricedValue = priced?.value;
    const strike = Array.isArray(pricedValue) ? Number(pricedValue[0]) : NaN;
    if (!Number.isFinite(strike)) return "";
    const pct = spot > 0 ? (strike / spot - 1) * 100 : Number.NaN;
    // Same signed-zero guard as formatVp: a sub-0.05% offset from spot must
    // read "0.0%", never "+0.0%" / "-0.0%".
    const pctAbs = Number.isFinite(pct) ? Math.abs(pct).toFixed(1) : "";
    const pctText = !Number.isFinite(pct)
      ? "—"
      : Number(pctAbs) === 0
        ? "0.0%"
        : `${pct >= 0 ? "+" : "-"}${pctAbs}%`;
    const lines = [
      `<div><b>₹${formatStrike(strike)}</b> · ${pctText} from spot</div>`,
    ];
    for (const param of params) {
      if (param.seriesName !== "Calls" && param.seriesName !== "Puts") continue;
      const value = Array.isArray(param.value) ? (param.value as number[]) : [];
      const iv = Number(value[1]);
      if (!Number.isFinite(iv)) continue;
      const point = param.seriesName === "Calls" ? ceByStrike.get(strike) : peByStrike.get(strike);
      const delta = point?.delta == null ? "—" : point.delta.toFixed(2);
      lines.push(
        `<div style="color:${param.color ?? palette.TEXT}">${param.seriesName} · IV ${iv.toFixed(1)}% · Δ ${delta}</div>`,
      );
    }
    return lines.join("");
  };

  // Per-point label distance staggers the two wings onto different tiers:
  // on a narrow chain both wing strikes sit near spot, and one shared
  // baseline stacked "25ΔP25ΔC" into a single illegible string at 390px.
  const wingPoint = (wing: Wing, name: string, color: string, distance: number, escapeX: number) => ({
    value: [wing.strike, roundIv(wing.iv)],
    name,
    itemStyle: { color },
    // Explicit halo per point: with only the series' 1px padding, an
    // abutting level token concatenated with the wing glyphs ("25ΔP·SPOT").
    // 5px horizontal padding here + 6px on the level halo = ≥6px of
    // SURFACE between abutting glyph runs. offset[0] escapes the dashed
    // MP guide sideways when the wing strike sits on it (n8 graze).
    label: {
      position: "top" as const,
      distance,
      offset: [escapeX, 0],
      backgroundColor: palette.SURFACE,
      padding: [3, 5],
      borderRadius: 2,
    },
  });

  /**
   * The caption legend promises Spot / Max pain / ATM markers. markLine labels
   * are deliberately hidden (co-located captions stacked into "AMP" / "14MP"),
   * so the *named* level markers live on their own scatter series with a
   * per-point label and hideOverlap — a visible, non-garbled key.
   */
  const allPoints = [...ce, ...pe];
  const ivs = allPoints.map((point) => point.iv).filter((iv) => Number.isFinite(iv));
  const levelY = ivs.length ? roundIv(Math.min(...ivs)) : 0;
  // Pad the IV domain below the lowest quote: the level-marker label hangs
  // under that point, so an unpadded axis put it on the strike ticks (and
  // clipped it at the plot bottom in short bands).
  const ivMin = ivs.length ? Math.min(...ivs) : 0;
  const ivMax = ivs.length ? Math.max(...ivs) : 1;
  const ivPad = Math.max(0.5, (ivMax - ivMin) * 0.12);
  const yMin = roundIv(ivMin - ivPad);
  const yMax = roundIv(ivMax + ivPad);
  const levelStrikes = allPoints.map((point) => point.strike);
  const strikeSpan = levelStrikes.length
    ? Math.max(...levelStrikes) - Math.min(...levelStrikes)
    : 0;
  // n8: a wing caption whose strike sits on the dashed MP guide grazes the
  // dashes. Within ~3% of the quoted span (≈24px on an ~800px plot) of the
  // guide, shift the caption 14px away from it, by side.
  const wingEscapeX = (wing: Wing, dir: 1 | -1): number =>
    pain != null && strikeSpan > 0 && Math.abs(wing.strike - pain) <= strikeSpan * 0.03
      ? dir * 14
      : 0;
  const seeds = [
    ...(spot > 0
      ? [{ x: spot, name: "SPOT", symbol: "triangle" as const, symbolSize: 10, color: palette.CHART_SERIES[6] }]
      : []),
    ...(atm != null
      ? [{ x: atm, name: "ATM", symbol: "circle" as const, symbolSize: 8, color: palette.CHART_SERIES[2] }]
      : []),
    ...(pain != null
      ? [{ x: pain, name: "MAX PAIN", symbol: "diamond" as const, symbolSize: 10, color: palette.CHART_SERIES[3] }]
      : []),
  ];
  // Spot, ATM and max pain frequently share one strike. Three co-located
  // markers + hideOverlap used to leave only SPOT visible, so the legend lied.
  // Merge them into one named marker listing every level at that strike.
  const byStrike = new Map<number, typeof seeds>();
  for (const seed of seeds) {
    const group = byStrike.get(seed.x);
    if (group) group.push(seed);
    else byStrike.set(seed.x, [seed]);
  }
  // Spot is a raw float, ATM the nearest strike and max pain its own strike,
  // so a real frame rarely merges anything: three glyphs land within a few
  // percent of the quoted span (≈25px between the ATM and max-pain guides),
  // each with a centred "bottom" label on the same row. Those centred
  // labels necessarily overlap — neighbour glyphs strike through the text
  // and the long names garble into one band. For a tight cluster, fan the
  // labels out by x-order: leftmost beside-left a tier up, rightmost
  // beside-right a tier down, any middle label stays below on its own tier.
  // Beside-positions clear every glyph by construction (the text box starts
  // past the symbol edge), whatever the names' widths. Lines and glyphs
  // never move; halos inherit from the series label.
  const levelLabelFor = new Map<
    number,
    { position: "left" | "right" | "bottom"; offset: [number, number] }
  >();
  {
    let cluster: number[] = [];
    const flushCluster = (): void => {
      if (cluster.length > 1) {
        cluster.forEach((x, index) => {
          if (index === 0) levelLabelFor.set(x, { position: "left", offset: [0, -4] });
          else if (index === cluster.length - 1)
            levelLabelFor.set(x, { position: "right", offset: [0, 10] });
          else levelLabelFor.set(x, { position: "bottom", offset: [0, 8] });
        });
      }
      cluster = [];
    };
    for (const x of [...byStrike.keys()].sort((a, b) => a - b)) {
      const prev = cluster[cluster.length - 1];
      if (prev !== undefined && strikeSpan > 0 && x - prev > strikeSpan * 0.06) flushCluster();
      cluster.push(x);
    }
    flushCluster();
  }
  const levelMarkers = [...byStrike.entries()].map(([x, group]) => ({
    name: group.map((seed) => seed.name).join(" · "),
    value: [x, levelY],
    symbol: group[0].symbol,
    symbolSize: group[0].symbolSize,
    itemStyle: { color: group[0].color },
    label: { color: group[0].color, ...levelLabelFor.get(x) },
  }));

  // Axis names are not painted: `containLabel` does not reserve room for them,
  // so a name row would either eat the plot or overlap the tick labels in a
  // 70px canvas. The strike axis is obvious, and the y ticks carry the unit.
  const axisInterval = strikeAxisInterval([...ce, ...pe].map((point) => point.strike));

  // The caption legend already names Calls/Puts, and the puts line ends at
  // ATM/spot — exactly where the merged level label sits at the bottom of
  // the plot — so an end label there stacks garbled text over SPOT/MAX PAIN.
  // `buildSmileLineSeries` has no label-off mode, so drop `endLabel` here
  // (both series, symmetric) after building.
  const withoutEndLabel = (series: Record<string, unknown>): Record<string, unknown> => {
    const copy = { ...series };
    delete copy.endLabel;
    return copy;
  };
  const callsSeries = withoutEndLabel(
    buildSmileLineSeries({
      name: "Calls",
      color: palette.CHART_SERIES[0],
      data: ce.map((point) => [point.strike, roundIv(point.iv)]),
      lineWidth: 1.5,
      wing: { mode: "endLabel", formatter: "CALLS" },
    }),
  );
  const putsSeries = withoutEndLabel(
    buildSmileLineSeries({
      name: "Puts",
      color: palette.CHART_SERIES[1],
      data: pe.map((point) => [point.strike, roundIv(point.iv)]),
      lineWidth: 1.5,
      wing: { mode: "endLabel", formatter: "PUTS" },
    }),
  );

  return {
    animation: false,
    backgroundColor: "transparent",
    // More vertical padding than the old 16/2: a 390px plot packed the wing
    // captions and strike ticks into the same few pixels. The right gutter
    // keeps the final full strike tick clear of the edge at 390.
    grid: { left: 2, right: 46, top: 24, bottom: 24, containLabel: true },
    tooltip: {
      trigger: "axis",
      backgroundColor: palette.TOOLTIP_BG,
      borderColor: palette.TOOLTIP_BORDER,
      textStyle: { color: palette.OPTION_PAYOFF_TOOLTIP_TEXT, fontSize: typeSize("micro") },
      formatter: tooltipFormatter,
    },
    ...buildSmileAxes({ mode: "value", ink, yMin, yMax, axisInterval }),
    series: [
      callsSeries,
      putsSeries,
      {
        name: "Levels",
        type: "scatter",
        silent: true,
        z: 6,
        tooltip: { show: false },
        labelLayout: { hideOverlap: true },
        label: {
          show: true,
          position: "bottom" as const,
          distance: 3,
          formatter: "{b}",
          fontSize: CHART_LABEL_FONT_SIZE,
          fontFamily: palette.MONO,
          backgroundColor: palette.SURFACE,
          padding: [0, 1],
          borderRadius: 2,
        },
        data: levelMarkers,
      },
      {
        name: "25Δ wings",
        type: "scatter",
        symbolSize: 7,
        z: 5,
        tooltip: { show: false },
        label: {
          show: true,
          position: "top",
          distance: 6,
          formatter: "{b}",
          color: palette.TEXT,
          fontSize: CHART_LABEL_FONT_SIZE,
          fontFamily: palette.MONO,
          backgroundColor: palette.SURFACE,
          padding: [3, 5],
          borderRadius: 2,
        },
        // Wing captions must never be laid over the strike axis or each other.
        labelLayout: { hideOverlap: true },
        data: [
          ...(callWing ? [wingPoint(callWing, "25ΔC", palette.CHART_SERIES[0], 44, wingEscapeX(callWing, 1))] : []),
          ...(putWing ? [wingPoint(putWing, "25ΔP", palette.CHART_SERIES[1], 16, wingEscapeX(putWing, -1))] : []),
        ],
      },
      {
        name: "marks",
        type: "line",
        data: [],
        silent: true,
        markLine: {
          silent: true,
          symbol: "none",
          // ATM, the selected leg and max pain frequently share one strike;
          // ECharts then stacks their captions into unreadable `14MP` / `AMP`
          // columns (rotated along the line). The marks stay as lines and the
          // legend plus the MAX PAIN footer cell carry the names.
          label: {
            show: false,
            position: "insideEndTop" as const,
            formatter: "{b}",
            color: palette.TEXT,
            fontSize: CHART_LABEL_FONT_SIZE,
            fontFamily: palette.MONO,
            backgroundColor: palette.SURFACE,
            padding: [1, 2],
            borderRadius: 2,
          },
          data: marks,
        },
      },
    ],
  };
}
