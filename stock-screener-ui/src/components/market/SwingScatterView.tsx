import { Show, createEffect, createMemo, onCleanup, onMount } from "solid-js";
import { Box, Text, ToolbarRow, typeSize } from "@/ui";
import {
  alpha,
  VIZ_BG,
  VIZ_DOWN,
  VIZ_GRID,
  VIZ_MUTED,
  VIZ_PANEL,
  VIZ_TEXT,
  VIZ_UP,
} from "@/ui/palette";
import { contrastRatio, pickTextColor } from "@/utils/contrast";
import { loadEcharts } from "@/utils/loadEcharts";
import { displaySymbol } from "@/config/tvSymbols";
import { hasLogo, logoUrl } from "@/config/logos";
import type { MarketRow } from "@/types/marketScreener";
import type { VisRenderProps } from "./MarketMapView";
import { VisEmpty, VisFrame, VisToolbar } from "./vis/VisFrame";
import { formatSignedPct, isFiniteNumber } from "./vis/visScale";

/**
 * Swing Desk "Extension × Strength": how far a name sits from its SMA20 (x, %)
 * against where its 1-month return ranks in the current rows (y, percentile).
 * Right-and-high is strong but extended (chase risk); right-and-low is strong
 * names pulled back toward trend support. Hue is trend alignment: above
 * SMA50 in VIZ_UP, below in VIZ_DOWN, unknown in VIZ_MUTED. Pure builders are
 * exported so the maths is testable without ECharts.
 */

export const SWING_EXTENSION_LIMIT = 15;
export const SWING_LABEL_LIMIT = 12;
export const SWING_LABEL_EXT_THRESHOLD = 10;
export const SWING_LABEL_PCT_HIGH = 90;
export const SWING_LABEL_PCT_LOW = 10;
export const SWING_FIXED_SIZE = 9;
/** Labelled points with a company logo draw it at this size (vs 9px circles). */
export const SWING_LOGO_SIZE = 18;
/** |x| at/inside this (plot %) counts as the edge band for label placement. */
export const SWING_LABEL_EDGE_X = 12;
export const SWING_LABEL_EDGE_Y_HIGH = 95;
export const SWING_LABEL_EDGE_Y_LOW = 5;
export const SWING_LABEL_DISTANCE = 6;
/** Max labelled points per corner region (wall × rail) — see selection below. */
export const SWING_LABEL_CORNER_CAP = 3;
/** Same-wall points within this percentile gap chain into one jitter/spread cluster. */
export const SWING_JITTER_PCT_WINDOW = 2;
/** Display-only jitter bounds (data units): x inward ≤0.8 pct, y ±1 pct. */
export const SWING_JITTER_X_MAX = 0.8;
export const SWING_JITTER_Y_MAX = 1;
/** Vertical px step between spread labels sharing a wall cluster. */
export const SWING_LABEL_SPREAD_STEP_PX = 20;

/** Guide chips sit over the scatter, so their ink is checked on the chip fill. */
export const SWING_MARK_LABEL_COLOR =
  contrastRatio(VIZ_MUTED, VIZ_PANEL) >= 4.5 ? VIZ_MUTED : VIZ_TEXT;

/** Caption ink picked for the panel chip fill behind the quadrant captions. */
export const SWING_CAPTION_COLOR = pickTextColor(VIZ_PANEL, VIZ_TEXT, VIZ_BG);

/** Quadrant captions rendered as DOM chips at the canvas mid-edges (never the corners). */
export const SWING_QUADRANT_CAPTIONS = {
  topRight: "Strong · extended · chase risk",
  bottomRight: "Strong · at trend support · pullback zone",
  topLeft: "Weak · extended",
  bottomLeft: "Weak · below trend",
} as const;

/**
 * Caption placement: mid-edge bands at quarter height, inset past the axis
 * labels — deliberately NOT the corners, where clamped extremes pile up and
 * their labels sit. Each chip stays inside its quadrant of the x=0 / y=50
 * crosshair, so position keeps the meaning clear of the corner label piles.
 */
export const SWING_QUADRANT_PLACEMENTS = {
  topRight: "absolute right-16 top-[25%] -translate-y-1/2",
  bottomRight: "absolute right-16 bottom-[25%] translate-y-1/2",
  topLeft: "absolute left-16 top-[25%] -translate-y-1/2",
  bottomLeft: "absolute left-16 bottom-[25%] translate-y-1/2",
} as const;

/**
 * Inward label placement for a point at clamped x / percentile y. Edge points
 * (the clamped ±15% walls and the y≈0/100 rails where extremes pile up) get
 * labels growing toward the plot interior; horizontal edges win at corners so
 * a corner chip never spills off-canvas. Interior points keep the default top.
 */
export function swingLabelPlacement(
  clampedX: number,
  percentile: number,
): { position: "top" | "bottom" | "left" | "right"; align: "left" | "center" | "right"; distance: number } {
  if (clampedX >= SWING_LABEL_EDGE_X) {
    return { position: "left", align: "right", distance: SWING_LABEL_DISTANCE };
  }
  if (clampedX <= -SWING_LABEL_EDGE_X) {
    return { position: "right", align: "left", distance: SWING_LABEL_DISTANCE };
  }
  if (percentile >= SWING_LABEL_EDGE_Y_HIGH) {
    return { position: "bottom", align: "center", distance: SWING_LABEL_DISTANCE };
  }
  return { position: "top", align: "center", distance: SWING_LABEL_DISTANCE };
}

/**
 * Corner region of a point: wall (x beyond ±12) × rail (y beyond 95/5), e.g.
 * "top-right", or null outside every corner. Real-data extremes pile into a
 * single corner pixel (x clamped to ±15, y≈98–100), so labelled selection
 * caps each corner instead of spending the whole label budget there.
 */
export function swingCornerKey(clampedX: number, percentile: number): string | null {
  const xSide =
    clampedX >= SWING_LABEL_EDGE_X ? "right" : clampedX <= -SWING_LABEL_EDGE_X ? "left" : null;
  const ySide =
    percentile >= SWING_LABEL_EDGE_Y_HIGH
      ? "top"
      : percentile <= SWING_LABEL_EDGE_Y_LOW
        ? "bottom"
        : null;
  return xSide && ySide ? `${ySide}-${xSide}` : null;
}

const clamp = (value: number, low: number, high: number): number =>
  Math.max(low, Math.min(high, value));

/** Extension vs SMA20 in percent; null when close or a positive SMA20 is missing. */
export function swingExtension(
  close: number | null | undefined,
  sma20: number | null | undefined,
): number | null {
  if (!isFiniteNumber(close) || !isFiniteNumber(sma20) || sma20 <= 0) return null;
  return ((close - sma20) / sma20) * 100;
}

/** Plot position for an extension reading: clamped to the axis range. */
export function clampSwingExtension(extension: number): number {
  return isFiniteNumber(extension) ? clamp(extension, -SWING_EXTENSION_LIMIT, SWING_EXTENSION_LIMIT) : 0;
}

/**
 * Percentile ranks (0–100) aligned to the input order. Tied values share the
 * average of the ranks they span, so ties and distinct values both land on a
 * 0–100 scale with the minimum at 0 and the maximum at 100. A single finite
 * value ranks 50 (neither weak nor strong); non-finite entries rank NaN.
 */
export function percentileRanks(values: readonly number[]): number[] {
  const ranks: number[] = values.map(() => Number.NaN);
  const finiteIdx = values
    .map((value, index) => ({ value, index }))
    .filter((entry) => Number.isFinite(entry.value))
    .sort((a, b) => a.value - b.value);
  const n = finiteIdx.length;
  if (n === 0) return ranks;
  if (n === 1) {
    ranks[finiteIdx[0]!.index] = 50;
    return ranks;
  }
  let start = 0;
  while (start < n) {
    let end = start;
    while (end + 1 < n && finiteIdx[end + 1]!.value === finiteIdx[start]!.value) end += 1;
    const pct = (((start + end) / 2) / (n - 1)) * 100;
    for (let i = start; i <= end; i += 1) ranks[finiteIdx[i]!.index] = pct;
    start = end + 1;
  }
  return ranks;
}

/** Backend flag wins; otherwise compare close with SMA50 (at-or-above counts as above). */
export function swingAboveSma50(row: MarketRow): boolean | null {
  if (typeof row?.aboveSma50 === "boolean") return row.aboveSma50;
  if (isFiniteNumber(row?.close) && isFiniteNumber(row?.sma50) && row.sma50 > 0) {
    return row.close >= row.sma50;
  }
  return null;
}

/** Two semantic hues for the SMA50 split, muted when the comparison is unknown. */
export function swingPointColor(aboveSma50: boolean | null): string {
  if (aboveSma50 === true) return VIZ_UP;
  if (aboveSma50 === false) return VIZ_DOWN;
  return VIZ_MUTED;
}

/** Text ink for a label sitting on a point fill — never raw text on a saturated fill. */
export function swingTextOnFill(fill: string): string {
  return pickTextColor(fill, VIZ_TEXT, VIZ_BG);
}

/** One-decimal × reading for relative volume; a negative/absent reading is n/a. */
export function formatSwingRelVol(value: number | null | undefined): string {
  return isFiniteNumber(value) && value >= 0 ? `${value.toFixed(1)}×` : "n/a";
}

export interface SwingScatterPoint {
  name: string;
  sym: string;
  /** "circle", or "image://<logoUrl>" for labelled points with a valid logoid. */
  symbol: string;
  /** Per-datum size override (logo points); absent falls back to the series size. */
  symbolSize?: number;
  /** Trimmed valid logo slug, or null when the row has no usable logoid. */
  logoid: string | null;
  company: string;
  /**
   * Display position fed to ECharts: true clamped coords plus deterministic
   * jitter for coincident wall points (see buildSwingPoints). Tooltip/labels
   * always read the true `extension`/`percentile` fields, never this pair.
   */
  value: [number, number];
  /** Raw extension vs SMA20 % (unclamped, true). */
  extension: number;
  /** 1M-return percentile rank within the eligible rows, 0–100. */
  percentile: number;
  ret1m: number;
  rsi: number | null;
  relativeVolume: number | null;
  pos52w: number | null;
  aboveSma50: boolean | null;
  labelled: boolean;
  /** Corner region ("top-right" etc.) from TRUE clamped coords, or null. */
  corner: string | null;
  /** Vertical label spread offset in px (labelLayout callback reads this); 0 unless labelled in a same-wall cluster. */
  labelDy: number;
  itemStyle: { color: string };
  label?: {
    show: boolean;
    formatter: string;
    position: "top" | "bottom" | "left" | "right";
    align: "left" | "center" | "right";
    distance: number;
    color: string;
    backgroundColor: string;
    padding: [number, number];
    borderRadius: number;
    fontSize: number;
  };
}

const hasSwingInputs = (row: MarketRow): boolean =>
  typeof row?.symbol === "string" &&
  row.symbol.trim() !== "" &&
  swingExtension(row.close, row.sma20) !== null &&
  isFiniteNumber(row?.perf1m);

/**
 * Eligible rows (close, a positive SMA20 and a 1M return) become points;
 * everything else is excluded and counted so the footer can disclose it.
 * Percentiles rank the 1M return within the eligible rows only.
 */
export function buildSwingPoints(rows: MarketRow[]): {
  points: SwingScatterPoint[];
  excludedCount: number;
  total: number;
} {
  const all = rows ?? [];
  const eligible = all.filter(hasSwingInputs);
  const pcts = percentileRanks(eligible.map((row) => row.perf1m as number));
  const points: SwingScatterPoint[] = eligible.map((row, i) => {
    const extension = swingExtension(row.close, row.sma20) as number;
    const above = swingAboveSma50(row);
    const fill = swingPointColor(above);
    const labelled = false;
    return {
      name: row.symbol,
      sym: row.symbol,
      symbol: "circle",
      logoid: hasLogo(row.logoid) ? row.logoid.trim() : null,
      company:
        typeof row.name === "string" && row.name ? row.name : displaySymbol(row.symbol),
      value: [clampSwingExtension(extension), pcts[i]!],
      extension,
      percentile: pcts[i]!,
      ret1m: row.perf1m as number,
      rsi: isFiniteNumber(row.rsi) ? clamp(row.rsi, 0, 100) : null,
      relativeVolume:
        isFiniteNumber(row.relativeVolume) && row.relativeVolume >= 0
          ? row.relativeVolume
          : null,
      pos52w: isFiniteNumber(row.pos52w) ? clamp(row.pos52w, 0, 100) : null,
      aboveSma50: above,
      labelled,
      corner: swingCornerKey(clampSwingExtension(extension), pcts[i]!),
      labelDy: 0,
      itemStyle: { color: fill },
    };
  });
  // Extremes only: far from SMA20 or at a percentile tail. Selection rule:
  // candidates in extremity-score order, at most SWING_LABEL_LIMIT labelled,
  // and at most SWING_LABEL_CORNER_CAP per corner region — real-data winners
  // pile 8-deep into one clamped corner pixel, so a corner may take only 3
  // slots and the rest fill from the next-most-extreme points elsewhere.
  const trueX = points.map((point) => clampSwingExtension(point.extension));
  const score = (point: SwingScatterPoint): number =>
    Math.max(
      Math.abs(point.extension) / SWING_EXTENSION_LIMIT,
      Math.abs(point.percentile - 50) / 50,
    );
  const candidates = points
    .map((point, index) => ({ point, index }))
    .filter(
      ({ point }) =>
        Math.abs(point.extension) >= SWING_LABEL_EXT_THRESHOLD ||
        point.percentile >= SWING_LABEL_PCT_HIGH ||
        point.percentile <= SWING_LABEL_PCT_LOW,
    )
    .sort(
      (a, b) =>
        score(b.point) - score(a.point) ||
        Math.abs(b.point.extension) - Math.abs(a.point.extension) ||
        a.point.sym.localeCompare(b.point.sym),
    );
  const labelledIdx = new Set<number>();
  const cornerCounts = new Map<string, number>();
  for (const { point, index } of candidates) {
    if (labelledIdx.size >= SWING_LABEL_LIMIT) break;
    if (point.corner) {
      const taken = cornerCounts.get(point.corner) ?? 0;
      if (taken >= SWING_LABEL_CORNER_CAP) continue;
      cornerCounts.set(point.corner, taken + 1);
    }
    labelledIdx.add(index);
  }
  // Display jitter: wall points (true x clamped to ±15) whose percentiles
  // chain within SWING_JITTER_PCT_WINDOW of each other would render on the
  // same pixel. Nudge display coords deterministically by rank in the chain
  // (x inward by ≤0.8 pct, y by ≤±1 pct); true fields stay untouched, so
  // tooltip and labels keep reporting the real values.
  const wallClusters = (indices: number[]): number[][] => {
    const clusters: number[][] = [];
    for (const wall of [SWING_EXTENSION_LIMIT, -SWING_EXTENSION_LIMIT]) {
      const onWall = indices
        .filter((index) => trueX[index] === wall)
        .sort(
          (a, b) =>
            points[a]!.percentile - points[b]!.percentile ||
            points[a]!.sym.localeCompare(points[b]!.sym),
        );
      let current: number[] = [];
      for (const index of onWall) {
        const prev = current[current.length - 1];
        if (prev !== undefined && points[index]!.percentile - points[prev]!.percentile > SWING_JITTER_PCT_WINDOW) {
          if (current.length > 1) clusters.push(current);
          current = [];
        }
        current.push(index);
      }
      if (current.length > 1) clusters.push(current);
    }
    return clusters;
  };
  for (const cluster of wallClusters(points.map((_, index) => index))) {
    const sign = trueX[cluster[0]!]! > 0 ? 1 : -1;
    cluster.forEach((index, rank) => {
      const point = points[index]!;
      const yOff = ((rank / (cluster.length - 1)) - 0.5) * 2 * SWING_JITTER_Y_MAX;
      const xInward = SWING_JITTER_X_MAX * ((rank % 3) / 2);
      point.value = [
        trueX[index]! - sign * xInward,
        clamp(point.percentile + yOff, 0, 100),
      ];
    });
  }
  for (const [index, point] of points.entries()) {
    if (!labelledIdx.has(index)) continue;
    point.labelled = true;
    // Labelled extremes with a company logo draw the logo at the point
    // (per-datum image symbol, sized above the circle series size); the
    // round-3 label chip rides beside it unchanged. Labelled points without
    // a usable logoid keep the coloured circle — never a broken image.
    if (point.logoid) {
      point.symbol = `image://${logoUrl(point.logoid)}`;
      point.symbolSize = SWING_LOGO_SIZE;
    }
    const placement = swingLabelPlacement(trueX[index]!, point.percentile);
    point.label = {
      show: true,
      formatter: displaySymbol(point.sym),
      position: placement.position,
      align: placement.align,
      distance: placement.distance,
      color: swingTextOnFill(point.itemStyle.color),
      backgroundColor: point.itemStyle.color,
      padding: [1, 3],
      borderRadius: 3,
      fontSize: typeSize("micro"),
    };
  }
  // Label spreading: labelled points chained on one wall get centred 20px
  // vertical steps (labelDy, applied by the labelLayout callback in
  // buildSwingOption) so chips in a coincident pile never stack. Points
  // alone on their wall keep dy 0 and label beside themselves.
  for (const cluster of wallClusters([...labelledIdx])) {
    cluster.forEach((index, rank) => {
      points[index]!.labelDy = (rank - (cluster.length - 1) / 2) * SWING_LABEL_SPREAD_STEP_PX;
    });
  }
  return { points, excludedCount: all.length - eligible.length, total: all.length };
}

const escapeHtml = (value: string): string =>
  String(value ?? "").replace(/[&<>"']/g, (ch) => {
    const escaped: Record<string, string> = {
      "&": "&amp;",
      "<": "&lt;",
      ">": "&gt;",
      '"': "&quot;",
      "'": "&#39;",
    };
    return escaped[ch] ?? ch;
  });

/** Pure ECharts option builder so axes, guides and tooltip identity are testable. */
export function buildSwingOption(rows: MarketRow[]) {
  const { points } = buildSwingPoints(rows);
  // Label-spread offsets keyed by series dataIndex (points order = data
  // order): the callback below turns each labelled point's precomputed
  // labelDy into a vertical shift so coincident wall chips never stack.
  const labelDyByIndex = new Map<number, number>();
  points.forEach((point, index) => {
    if (point.labelled) labelDyByIndex.set(index, point.labelDy);
  });
  const axisLabel = { color: VIZ_MUTED, fontSize: typeSize("micro") };
  const splitLine = { show: true, lineStyle: { color: VIZ_GRID, type: "dashed" as const } };
  const markLabel = {
    show: true,
    color: SWING_MARK_LABEL_COLOR,
    fontSize: typeSize("micro"),
    backgroundColor: VIZ_PANEL,
    padding: [2, 4] as [number, number],
    borderRadius: 4,
  };
  return {
    backgroundColor: VIZ_BG,
    animation: false,
    grid: { left: 16, right: 12, top: 24, bottom: 48, containLabel: true },
    dataZoom: [
      {
        type: "inside",
        xAxisIndex: 0,
        zoomOnMouseWheel: true,
        moveOnMouseMove: true,
        moveOnMouseWheel: false,
        preventDefaultMouseMove: true,
      },
      {
        type: "inside",
        yAxisIndex: 0,
        zoomOnMouseWheel: true,
        moveOnMouseMove: true,
        moveOnMouseWheel: false,
        preventDefaultMouseMove: true,
      },
      {
        type: "slider",
        xAxisIndex: 0,
        height: 18,
        bottom: 6,
        showDetail: false,
        brushSelect: false,
        borderColor: VIZ_GRID,
        fillerColor: alpha(VIZ_MUTED, 0.15),
        handleStyle: { color: VIZ_MUTED, borderColor: VIZ_GRID },
        textStyle: { color: VIZ_MUTED, fontSize: typeSize("micro") },
      },
    ],
    toolbox: {
      right: 8,
      top: 2,
      itemSize: 14,
      itemGap: 6,
      feature: {
        restore: {
          title: "Reset view",
          iconStyle: { borderColor: VIZ_MUTED },
        },
      },
    },
    tooltip: {
      trigger: "item",
      backgroundColor: VIZ_PANEL,
      borderColor: VIZ_GRID,
      textStyle: { color: VIZ_TEXT, fontSize: typeSize("micro") },
      formatter: (params: { data?: SwingScatterPoint }) => {
        const point = params?.data;
        if (!point) return "";
        return (
          `<b>${escapeHtml(displaySymbol(point.sym))}</b> · ${escapeHtml(point.company)}` +
          `<br/>Ext ${formatSignedPct(point.extension)} vs SMA20 · 1M ${formatSignedPct(point.ret1m)} (pct ${point.percentile.toFixed(1)})` +
          `<br/>RSI ${point.rsi === null ? "n/a" : point.rsi.toFixed(1)} · Rel vol ${formatSwingRelVol(point.relativeVolume)} · pos52 ${point.pos52w === null ? "n/a" : point.pos52w.toFixed(1)}`
        );
      },
    },
    xAxis: {
      type: "value",
      min: -SWING_EXTENSION_LIMIT,
      max: SWING_EXTENSION_LIMIT,
      name: "Extension vs SMA20 %",
      nameLocation: "middle",
      nameGap: 22,
      nameTextStyle: axisLabel,
      axisLabel: { ...axisLabel, formatter: "{value}%" },
      axisLine: { lineStyle: { color: VIZ_GRID } },
      splitLine,
    },
    yAxis: {
      type: "value",
      min: 0,
      max: 100,
      name: "1M return percentile",
      nameLocation: "middle",
      nameGap: 18,
      nameTextStyle: axisLabel,
      axisLabel: { ...axisLabel, margin: 28 },
      axisLine: { lineStyle: { color: VIZ_GRID } },
      splitLine,
    },
    series: [
      {
        id: "swing-scatter-points",
        type: "scatter",
        data: points,
        symbolSize: SWING_FIXED_SIZE,
        emphasis: { scale: 1.35 },
        label: { show: false },
        // Callback applies each labelled point's precomputed spread dy;
        // shiftY + hideOverlap stay as backstops for any residual overlap
        // (e.g. two walls' chips meeting mid-plot after zoom).
        labelLayout: (params: { dataIndex?: number }) => ({
          dy: labelDyByIndex.get(params?.dataIndex ?? -1) ?? 0,
          hideOverlap: true,
          moveOverlap: "shiftY" as const,
        }),
        markLine: {
          silent: true,
          symbol: "none",
          lineStyle: { color: VIZ_GRID, type: "dashed" as const, width: 1 },
          label: markLabel,
          data: [
            {
              xAxis: 0,
              label: {
                formatter: "at SMA20",
                position: "insideEndTop" as const,
                rotate: 0,
                align: "left" as const,
              },
            },
            {
              yAxis: 50,
              label: { show: false },
            },
          ],
        },
      },
    ],
  };
}

type ClickParams = { data?: SwingScatterPoint };

/** Owns the ECharts instance; the option builder stays pure for tests. */
function SwingScatterCanvas(props: {
  option: ReturnType<typeof buildSwingOption>;
  onSymbolClick?: (symbol: string) => void;
  onChartReady?: (chart: any) => void;
}) {
  let chartEl: HTMLDivElement | undefined;
  let chart: any = null;
  let disposed = false;
  let resizeFrame = 0;
  let observer: ResizeObserver | null = null;

  const handleClick = (params: ClickParams) => {
    const symbol = params?.data?.sym ?? params?.data?.name;
    if (typeof symbol === "string" && symbol !== "circle") {
      props.onSymbolClick?.(symbol);
    }
  };

  onMount(() => {
    void loadEcharts().then((lib) => {
      if (disposed || !lib || !chartEl) return;
      chart = lib.init(chartEl, undefined, { renderer: "canvas" });
      chart.setOption(props.option);
      props.onChartReady?.(chart);
      if (props.onSymbolClick) chart.on("click", handleClick);
      if (typeof ResizeObserver !== "undefined") {
        observer = new ResizeObserver((entries) => {
          const rect = entries[entries.length - 1]?.contentRect;
          if (!rect || rect.width <= 0 || rect.height <= 0) return;
          if (resizeFrame) return;
          resizeFrame = requestAnimationFrame(() => {
            resizeFrame = 0;
            chart?.resize();
          });
        });
        observer.observe(chartEl);
      }
    });
  });

  createEffect(() => {
    const next = props.option;
    // Merge (not notMerge): the stable series id lets ECharts diff it, and the
    // user's dataZoom window survives poll ticks.
    chart?.setOption(next);
  });

  onCleanup(() => {
    disposed = true;
    if (resizeFrame) cancelAnimationFrame(resizeFrame);
    observer?.disconnect();
    observer = null;
    props.onChartReady?.(null);
    chart?.dispose();
    chart = null;
  });

  return (
    <Box className="flex-1 min-w-0 min-h-0 flex p-2" style={{ "min-height": "320px" }}>
      <div
        ref={(el) => (chartEl = el)}
        data-testid="swing-scatter-canvas"
        style={{ height: "100%", width: "100%" }}
      />
    </Box>
  );
}

const captionStyle = {
  "background-color": alpha(VIZ_PANEL, 0.72),
  color: SWING_CAPTION_COLOR,
  "border-color": VIZ_GRID,
} as const;

export function SwingScatterView(props: VisRenderProps) {
  // Live chart instance handed up by SwingScatterCanvas; null before init / after dispose.
  let chartInstance: any = null;
  const resetView = () => {
    chartInstance?.dispatchAction?.({ type: "restore" });
  };
  const built = createMemo(() => buildSwingPoints(props.rows ?? []));
  // Poll ticks arrive as fresh arrays/objects even when nothing changed.
  // Rebuild the option only when a plotted value actually differs; identical
  // polls return the cached option reference, so setOption does not re-run.
  let optionCache: { signature: string; option: ReturnType<typeof buildSwingOption> } | null =
    null;
  const option = createMemo(() => {
    const rows = props.rows ?? [];
    const signature = rows
      .map(
        (row) =>
          `${row.symbol}|${row.name ?? ""}|${row.close}|${row.sma20}|${row.sma50}|${row.aboveSma50}|${row.perf1m}|${row.rsi}|${row.relativeVolume}|${row.pos52w}`,
      )
      .join("\n");
    if (optionCache && optionCache.signature === signature) return optionCache.option;
    const next = buildSwingOption(rows);
    optionCache = { signature, option: next };
    return next;
  });
  const hasUnknown = createMemo(() => built().points.some((p) => p.aboveSma50 === null));
  const total = () => built().total;
  const countTitle = () =>
    `${built().points.length} of ${total().toLocaleString()} eligible rows plotted (missing close/SMA20/1M return excluded)`;

  return (
    <VisFrame testId="swing-scatter-view">
      <VisToolbar testId="swing-scatter-toolbar">
        <Text span size="xs" fw={600} c={VIZ_TEXT}>
          Extension × Strength
        </Text>
        <Box className="flex-1 min-w-0" />
        <button
          type="button"
          data-testid="swing-scatter-zoom-reset"
          aria-label="Reset zoom"
          title="Reset view"
          onClick={resetView}
          className="flex-shrink-0 whitespace-nowrap rounded-fin px-1 py-0.5 text-ui-micro cursor-pointer hover:bg-fin-surface-alt/60 focus-visible:outline-none focus-visible:ring-1"
          style={{ color: VIZ_MUTED }}
        >
          Reset view
        </button>
        <Text
          span
          size="xs"
          c={VIZ_MUTED}
          class="whitespace-nowrap"
          title={countTitle()}
          data-testid="swing-scatter-count"
        >
          {built().points.length} / {total()}
        </Text>
      </VisToolbar>

      <Show
        when={built().points.length > 0}
        fallback={
          <VisEmpty
            fill
            message="No SMA20 / 1M return data in the current filter."
            testId="swing-scatter-empty"
          />
        }
      >
        <Box className="relative flex flex-1 min-w-0 min-h-0 flex-col">
          <SwingScatterCanvas
            option={option()}
            onSymbolClick={props.onSymbolClick}
            onChartReady={(instance) => {
              chartInstance = instance;
            }}
          />
          <Box
            className="pointer-events-none absolute inset-0"
            data-testid="swing-scatter-quadrants"
          >
            <Box
              className={`${SWING_QUADRANT_PLACEMENTS.topRight} rounded-fin border px-1.5 py-0.5`}
              style={captionStyle}
              data-testid="swing-scatter-quadrant-top-right"
            >
              <Text span size="xs" fw={600} c={SWING_CAPTION_COLOR}>
                {SWING_QUADRANT_CAPTIONS.topRight}
              </Text>
            </Box>
            <Box
              className={`${SWING_QUADRANT_PLACEMENTS.topLeft} rounded-fin border px-1.5 py-0.5`}
              style={captionStyle}
              data-testid="swing-scatter-quadrant-top-left"
            >
              <Text span size="xs" fw={600} c={SWING_CAPTION_COLOR}>
                {SWING_QUADRANT_CAPTIONS.topLeft}
              </Text>
            </Box>
            <Box
              className={`${SWING_QUADRANT_PLACEMENTS.bottomRight} rounded-fin border px-1.5 py-0.5`}
              style={captionStyle}
              data-testid="swing-scatter-quadrant-bottom-right"
            >
              <Text span size="xs" fw={600} c={SWING_CAPTION_COLOR}>
                {SWING_QUADRANT_CAPTIONS.bottomRight}
              </Text>
            </Box>
            <Box
              className={`${SWING_QUADRANT_PLACEMENTS.bottomLeft} rounded-fin border px-1.5 py-0.5`}
              style={captionStyle}
              data-testid="swing-scatter-quadrant-bottom-left"
            >
              <Text span size="xs" fw={600} c={SWING_CAPTION_COLOR}>
                {SWING_QUADRANT_CAPTIONS.bottomLeft}
              </Text>
            </Box>
          </Box>
        </Box>
      </Show>

      <ToolbarRow
        gap={8}
        wrap
        className="min-h-8 flex-shrink-0 border-t px-2 py-1"
        style={{ "border-color": VIZ_GRID }}
        data-testid="swing-scatter-legend"
      >
        <Box
          className="h-2 w-2 flex-shrink-0 rounded-full"
          style={{ background: VIZ_UP }}
          data-testid="swing-scatter-swatch-above"
        />
        <Text span size="xs" c={VIZ_MUTED} className="whitespace-nowrap">
          above SMA50
        </Text>
        <Box
          className="h-2 w-2 flex-shrink-0 rounded-full"
          style={{ background: VIZ_DOWN }}
          data-testid="swing-scatter-swatch-below"
        />
        <Text span size="xs" c={VIZ_MUTED} className="whitespace-nowrap">
          below SMA50
        </Text>
        <Show when={hasUnknown()}>
          <Box
            className="h-2 w-2 flex-shrink-0 rounded-full"
            style={{ background: VIZ_MUTED }}
            data-testid="swing-scatter-swatch-unknown"
          />
          <Text span size="xs" c={VIZ_MUTED} className="whitespace-nowrap">
            SMA50 n/a
          </Text>
        </Show>
        <Text span size="xs" c={VIZ_MUTED} data-testid="swing-scatter-axis-note">
          x: extension vs SMA20 % (clamped ±15%) · y: 1M percentile · labels: extremes, ≤3 per corner
        </Text>
        <Text span size="xs" c={VIZ_MUTED} data-testid="swing-scatter-excluded">
          excluded {built().excludedCount} · missing close/SMA20/1M return
        </Text>
      </ToolbarRow>
    </VisFrame>
  );
}
