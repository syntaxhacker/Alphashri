import type {
  ChartCandle,
  ChartIndicators,
  PatternHitDTO,
  PatternOverlay,
  SRZone,
  Trendline,
} from "@/types/chartPatterns";
import { PATTERN_SERIES_COLORS } from "@/config/patterns";
import { NEGATIVE, POSITIVE, WARNING } from "@/ui/palette";
import type { LevelBookLevel, LevelBookPayload } from "@/types/levels";
import { withAlpha } from "@/utils/color";
import { toEpochSeconds } from "@/utils/chart/time";
import { createAxisIndex, type AxisIndex } from "./axisIndex";
import {
  CROSSES_LEGEND_NAME,
  SR_ZONE_COLORS,
  SR_ZONE_LEGEND_NAMES,
  alignIndicatorCrosses,
  alignIndicatorSeries,
  alignSRZones,
  type IndicatorLineStyle,
} from "./patternIndicatorData";

export const PATTERN_TV_COLORS: string[] = PATTERN_SERIES_COLORS;

/** @deprecated Use `@/utils/chart/time.toEpochSeconds` directly for new code. */
export const toTVTime = toEpochSeconds;

export interface TVCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  isPartial?: boolean;
}

export interface TVVolume {
  time: number;
  value: number;
  color: string;
}

export interface TVLevel {
  price: number;
  color: string;
  title: string;
  lineStyle: "solid" | "dashed";
  width: number;
}

export interface TVLinePoint {
  time: number;
  value: number;
}

export interface TVLine {
  points: TVLinePoint[];
  color: string;
  dashed: boolean;
  width: number;
  name: string;
  /** Stable series key, set for indicator lines so they can update in place. */
  id?: string;
  /** Legend grouping key (BB upper/middle/lower all use `"BB"`). */
  legendName?: string;
  /** Explicit stroke style; pattern lines keep the `dashed` boolean. */
  lineStyle?: IndicatorLineStyle;
  label?: string;
  /**
   * Whether this line draws an inline end label. Only a pattern group's first
   * boundary line is eligible (mirrors the ECharts fullscreen), so a pattern's
   * two boundaries never print the same name twice.
   */
  labelEligible?: boolean;
  /** Anchor the inline label at the line's first point (history) or last (selected). */
  labelAt?: "start" | "end";
}

export interface TVMarker {
  time: number;
  position: "aboveBar" | "belowBar" | "inBar" | "atPriceMiddle";
  shape: "arrowUp" | "arrowDown" | "circle" | "square";
  color: string;
  text: string;
  price?: number;
  size?: number;
  group?: "pivots" | "keypoints" | "crosses";
  /** Legend grouping key; golden/death crosses use `"Crosses"`. */
  legendName?: string;
}

/** A support/resistance band ready for the zone primitive. Times are epochs. */
export interface TVRect {
  kind: SRZone["kind"];
  top: number;
  bottom: number;
  start: number;
  end: number;
  /** Null when the backend did not report a touch count. */
  touches: number | null;
  /** Null when the backend did not report a strength. */
  score: number | null;
  bars_since_touch?: number;
  color: string;
  legendName: string;
}

/** An overlay bundle, optionally carrying instance identity (mirrors `SiblingOverlay`). */
export type TVSiblingOverlay = PatternOverlay & {
  start_date?: string | null;
  instanceKey?: string | null;
};

export interface BuildPatternTVDataInput {
  candles: ChartCandle[];
  hit?: PatternHitDTO | null;
  overlays?: TVSiblingOverlay[];
  historyHits?: PatternHitDTO[];
  /** Server-computed indicator bundle; ignored when its timeframe disagrees. */
  indicators?: ChartIndicators | null;
  /** Server-computed support/resistance bands (view-only overlay). */
  srZones?: SRZone[];
  /** Precomputed LevelBook; the authoritative source for all reference levels. */
  levelBook?: LevelBookPayload | null;
  /** Chart timeframe used to reject an indicator bundle built for another TF. */
  timeframe?: string;
  /**
   * IANA zone used to pin *naive* candle timestamps. Defaults to IST; pass
   * `TZ_US` for a US session. Timestamps with an explicit offset are always
   * honoured as the true instant and are unaffected by this value.
   */
  timeZone?: string;
}

export interface BuildPatternTVDataResult {
  candles: TVCandle[];
  volume: TVVolume[];
  levels: TVLevel[];
  lines: TVLine[];
  /** Indicator overlays, separate so their series can update in place. */
  indicatorLines: TVLine[];
  markers: TVMarker[];
  zones: TVRect[];
}

function byTimeAsc(a: { time: number }, b: { time: number }): number {
  return a.time - b.time;
}

/**
 * Keep the last point per epoch and sort ascending. lightweight-charts throws
 * "data must be asc ordered by time" on duplicate times, which happens when a
 * trendline's two endpoints clamp onto the same candle (e.g. a pattern whose
 * start/end fall outside the visible window).
 */
function dedupeByTime(points: TVLinePoint[]): TVLinePoint[] {
  const byTime = new Map<number, TVLinePoint>();
  for (const p of points) byTime.set(p.time, p);
  return [...byTime.values()].sort(byTimeAsc);
}

/**
 * Parsed candle axis shared by the candle/volume model, indicators and zones.
 *
 * `sortedEpochs` keeps a stable identity per (candles, zone) pair so downstream
 * aligners can memoize work keyed on the axis. The axis index is lazy: builds
 * without trendline groups never pay its timestamp parse.
 */
interface CandleFrame {
  times: string[];
  /** Epoch seconds in payload order (`NaN` for unparseable bars). */
  epochs: number[];
  /** Deduped, ascending epochs (the drawn candle axis). */
  sortedEpochs: number[];
  /** Candles aligned to `sortedEpochs` (last bar wins on duplicate epochs). */
  sortedCandles: ChartCandle[];
  tvCandles: TVCandle[];
  volume: TVVolume[];
  axis: () => AxisIndex;
}

const candleFrames = new WeakMap<ChartCandle[], Map<string, CandleFrame>>();

function candleFrame(candles: ChartCandle[], timeZone?: string): CandleFrame {
  const zoneKey = timeZone ?? "";
  let byZone = candleFrames.get(candles);
  if (!byZone) {
    byZone = new Map();
    candleFrames.set(candles, byZone);
  }
  const cached = byZone.get(zoneKey);
  if (cached) return cached;

  const times = candles.map((c) => c.t);
  const epochs: number[] = [];
  // Fast path: a normal chart payload is already ascending and unique, so the
  // model is built in a single pass. Any violation falls back to the
  // dedupe-by-epoch + sort path.
  let ascendingUnique = true;
  let previous = Number.NEGATIVE_INFINITY;
  for (let i = 0; i < times.length; i++) {
    const epoch = toEpochSeconds(times[i]!, timeZone);
    epochs.push(epoch);
    if (!Number.isFinite(epoch) || epoch <= previous) ascendingUnique = false;
    previous = epoch;
  }

  let sortedEpochs: number[];
  let sortedCandles: ChartCandle[];
  if (ascendingUnique) {
    sortedEpochs = epochs;
    sortedCandles = candles;
  } else {
    // Dedupe by epoch (last bar wins), sorted ascending.
    const byEpoch = new Map<number, ChartCandle>();
    for (let i = 0; i < candles.length; i++) {
      const epoch = epochs[i]!;
      if (!Number.isFinite(epoch)) continue;
      byEpoch.set(epoch, candles[i]!);
    }
    sortedEpochs = [...byEpoch.keys()].sort((a, b) => a - b);
    sortedCandles = sortedEpochs.map((epoch) => byEpoch.get(epoch) as ChartCandle);
  }

  const lastIndex = sortedCandles.length - 1;
  const tvCandles: TVCandle[] = [];
  const volume: TVVolume[] = [];
  for (let i = 0; i < sortedCandles.length; i++) {
    const c = sortedCandles[i]!;
    const time = sortedEpochs[i]!;
    tvCandles.push({
      time,
      open: c.o,
      high: c.h,
      low: c.l,
      close: c.c,
      // Only the newest bar can still be forming; a stale flag on an older bar
      // (e.g. after dedupe/reordering) must never restyle a completed candle.
      ...(i === lastIndex && c.is_partial === true ? { isPartial: true } : {}),
    });
    volume.push({
      time,
      value: c.v,
      color: c.c >= c.o ? withAlpha(POSITIVE, 0.9) : withAlpha(NEGATIVE, 0.9),
    });
  }

  let axisIndex: AxisIndex | undefined;
  const frame: CandleFrame = {
    times,
    epochs,
    sortedEpochs,
    sortedCandles,
    tvCandles,
    volume,
    axis: () => (axisIndex ??= createAxisIndex(times)),
  };
  byZone.set(zoneKey, frame);
  return frame;
}

export function buildPatternTVData({
  candles,
  hit,
  overlays,
  historyHits = [],
  indicators,
  srZones,
  levelBook,
  timeframe,
  timeZone,
}: BuildPatternTVDataInput): BuildPatternTVDataResult {
  const empty: BuildPatternTVDataResult = {
    candles: [],
    volume: [],
    levels: [],
    lines: [],
    indicatorLines: [],
    markers: [],
    zones: [],
  };
  if (candles.length === 0) return empty;

  // One parsed frame per candles identity + zone: timestamps are parsed once
  // and every lookup below shares the same epoch axis.
  const frame = candleFrame(candles, timeZone);
  const { epochs, sortedEpochs, sortedCandles, tvCandles, volume } = frame;
  const epochAt = (index: number): number =>
    index >= 0 && index < epochs.length ? epochs[index]! : NaN;

  const levels: TVLevel[] = [];
  const round2 = (value: number) => Math.round(value * 100) / 100;
  const addLevel = (
    price: unknown,
    color: string,
    title: string,
    lineStyle: "solid" | "dashed" = "dashed",
  ) => {
    const value = Number(price);
    if (!Number.isFinite(value) || value <= 0) return;
    levels.push({
      price: round2(value),
      color,
      title,
      lineStyle,
      width: 1,
    });
  };

  // The precomputed LevelBook is the single source for reference levels.
  // Chart-pattern indicators/trendlines stay separate; every S/R, 52W,
  // pivot and VWAP line comes from this one payload.
  const levelBookLevels = levelBook?.levels ?? [];
  for (const level of levelBookLevels) {
    if (level.geometry !== "horizontal") continue;
    // Top-level role/label are the projection contract; evidence.role is only
    // the fallback for payloads stored before those fields existed.
    const topRole = typeof level.role === "string" ? level.role : "";
    const evidenceRole =
      typeof level.evidence?.role === "string" ? level.evidence.role : "";
    const role = topRole || evidenceRole;
    const label =
      typeof level.label === "string" && level.label ? level.label : null;
    if (level.source === "week52") {
      // An unknown 52W role must never masquerade as the high: fall back to
      // the backend label, then the kind text.
      const title =
        role === "52w_low"
          ? "52W Low"
          : role === "52w_high"
            ? (label ?? "52W High")
            : (label ?? (level.kind ? String(level.kind) : role));
      addLevel(level.price, WARNING, title);
    }
  }

  const selectedId = hit?.pattern_id;
  const selectedStart = hit?.start_date ?? null;
  const isSelectedOverlay = (overlay: TVSiblingOverlay): boolean => {
    if (!selectedId || overlay.pattern_id !== selectedId) return false;
    if (overlay.instanceKey != null || (hit as { instanceKey?: string | null } | null)?.instanceKey != null) {
      return overlay.instanceKey === (hit as { instanceKey?: string | null } | null)?.instanceKey;
    }
    const overlayStart = overlay.start_date ?? null;
    if (selectedStart != null && overlayStart != null) return overlayStart === selectedStart;
    if (selectedStart != null && overlayStart == null) return false;
    return true;
  };
  const groups: Array<{ name: string; lines: Trendline[]; selected: boolean; labelAt?: "start" | "end" }> = [];
  if ((hit?.trendlines?.length ?? 0) > 0) {
    groups.push({
      name: hit?.pattern_name || "Pattern",
      lines: hit?.trendlines as Trendline[],
      selected: true,
    });
  }
  (overlays ?? []).forEach((overlay) => {
    if (!overlay?.trendlines?.length) return;
    if (isSelectedOverlay(overlay)) return;
    groups.push({
      name: overlay.pattern_name || overlay.pattern_id || "Pattern",
      lines: overlay.trendlines,
      selected: false,
      labelAt: "start",
    });
  });

  // Historical patterns from the chart's History selector. The selected hit is
  // already group 0, so the others are labelled P2, P3, ... in the legend.
  const selectedKey = hit ? `${hit.pattern_id}|${hit.start_date}` : null;
  let historyNo = 1;
  historyHits.forEach((h) => {
    if (!h?.trendlines?.length) return;
    if (selectedKey && `${h.pattern_id}|${h.start_date}` === selectedKey) return;
    historyNo += 1;
    groups.push({
      name: `P${historyNo} · ${h.pattern_name || h.pattern_id}`,
      lines: h.trendlines as Trendline[],
      selected: false,
      labelAt: "start",
    });
  });

  const nameCounts = new Map<string, number>();
  const lines: TVLine[] = [];
  groups.forEach((group, index) => {
    const mapped = frame.axis().mapTrendlines(group.lines);
    if (mapped.length === 0) return;
    const color = PATTERN_TV_COLORS[index % PATTERN_TV_COLORS.length] as string;
    const seen = nameCounts.get(group.name) ?? 0;
    nameCounts.set(group.name, seen + 1);
    const name = seen === 0 ? group.name : `${group.name} (${seen + 1})`;
    mapped.forEach((points, lineIndex) => {
      const tvPoints = dedupeByTime(
        points
          .map((p) => ({ time: epochAt(p.index), value: p.price }))
          .filter((p) => Number.isFinite(p.time) && Number.isFinite(p.value)),
      );
      if (tvPoints.length === 0) return;
      // Only the group's first boundary line is labelled (ECharts fullscreen's
      // `lineIndex === 0` rule), so a pattern prints its name once.
      const labelEligible = lineIndex === 0;
      lines.push({
        points: tvPoints,
        color,
        dashed: !group.selected,
        width: group.selected ? 2 : 1,
        name,
        label: labelEligible ? name : undefined,
        labelEligible,
        labelAt: group.labelAt ?? "end",
      });
    });
  });

  lines.sort((a, b) => (a.points[0]?.time ?? 0) - (b.points[0]?.time ?? 0));

  // Case-sensitive: `1m` (minute) and `1M` (month) are different frames, so a
  // stale monthly bundle must not draw during a switch to the 1-minute chart.
  const sameTimeframe = (a: unknown, b: string) =>
    typeof a === "string" && a.trim() === b.trim();
  const usableIndicators =
    indicators && (timeframe == null || sameTimeframe(indicators.timeframe, timeframe))
      ? indicators
      : null;

  const indicatorLines: TVLine[] = alignIndicatorSeries(usableIndicators, epochs, sortedEpochs).map(
    (series) => {
      // The BB band prints one tag (middle); its outer lines must never label.
      const labelEligible = series.id !== "bbUpper" && series.id !== "bbLower";
      return {
        points: series.points,
        color: series.color,
        dashed: series.lineStyle === "dashed",
        lineStyle: series.lineStyle,
        width: series.width,
        name: series.legendName,
        id: series.id,
        legendName: series.legendName,
        ...(labelEligible ? { label: series.legendName } : {}),
        labelEligible,
      };
    },
  );

  const markers: TVMarker[] = alignIndicatorCrosses(usableIndicators, sortedEpochs, {
    timeZone,
    skipPartialLast:
      usableIndicators?.partial_last === true ||
      sortedCandles[sortedCandles.length - 1]?.is_partial === true,
  }).map((cross) => {
    const golden = cross.kind === "golden";
    return {
      time: cross.time,
      position: golden ? "belowBar" : "aboveBar",
      shape: "square",
      color: golden ? POSITIVE : NEGATIVE,
      text: golden ? "GC" : "DC",
      group: "crosses",
      legendName: CROSSES_LEGEND_NAME,
    };
  });

  const lastEpoch = sortedEpochs[sortedEpochs.length - 1] ?? 0;
  const toLevelBookZone = (level: LevelBookLevel): TVRect | null => {
    if (level.geometry !== "zone") return null;
    const top = Number(level.top);
    const bottom = Number(level.bottom);
    if (!Number.isFinite(top) || !Number.isFinite(bottom) || top <= bottom) return null;
    const kind = (
      level.kind === "support" || level.kind === "resistance" ? level.kind : "sr"
    ) as SRZone["kind"];
    const start = level.start_as_of ? toTVTime(level.start_as_of) : 0;
    if (!Number.isFinite(start) || !lastEpoch) return null;
    // Preserve the backend end (exact end_time, else session end_as_of);
    // extend to the last candle only when the backend reported no end.
    let end = lastEpoch;
    for (const candidate of [
      level.evidence?.end_time,
      level.end_as_of,
      level.evidence?.end_date,
    ]) {
      if (typeof candidate !== "string" || !candidate) continue;
      const parsed = toEpochSeconds(candidate, timeZone);
      if (Number.isFinite(parsed)) {
        end = parsed;
        break;
      }
    }
    // A missing touch count or strength must stay missing: fabricating 0
    // touches or a 100 score would present unknown evidence as fact.
    const rawTouches =
      typeof level.touches === "number" && Number.isFinite(level.touches)
        ? level.touches
        : typeof level.touch?.count === "number" && Number.isFinite(level.touch.count)
          ? level.touch.count
          : null;
    const touches = rawTouches != null ? Math.max(0, Math.round(rawTouches)) : null;
    const strength =
      typeof level.strength === "number" && Number.isFinite(level.strength)
        ? Math.round(level.strength * 100)
        : null;
    const barsSinceTouch =
      typeof level.evidence?.bars_since_touch === "number"
        ? level.evidence.bars_since_touch
        : typeof level.touch?.bars_since === "number"
          ? level.touch.bars_since
          : undefined;
    return {
      kind,
      top: round2(top),
      bottom: round2(bottom),
      start,
      end,
      touches,
      score: strength,
      ...(barsSinceTouch != null ? { bars_since_touch: barsSinceTouch } : {}),
      color: SR_ZONE_COLORS[kind],
      legendName: SR_ZONE_LEGEND_NAMES[kind],
    };
  };
  // The backend picks the display zones (strongest per kind). When it sends
  // none, the LevelBook levels are drawn unchanged — no frontend re-ranking.
  // A loaded LevelBook is authoritative even when it contains no zones: never
  // merge a second S/R source back in. The chart payload is only a fallback
  // for hosts that do not read the LevelBook (US and historical replay), and
  // those zones likewise pass through as the backend sent them.
  const backendDisplayZones = levelBook?.display_zones;
  const levelBookZones: TVRect[] = levelBook
    ? (Array.isArray(backendDisplayZones)
        ? backendDisplayZones
        : levelBookLevels.filter((level) => level.source === "price_action")
      )
        .map(toLevelBookZone)
        .filter((zone): zone is TVRect => zone != null)
    : [];
  const zones: TVRect[] = levelBook
    ? levelBookZones
    : alignSRZones(srZones, sortedEpochs, timeZone).map((zone) => ({
        kind: zone.kind,
        top: zone.top,
        bottom: zone.bottom,
        start: zone.start,
        end: zone.end,
        touches: zone.touches,
        score: zone.score,
        ...(zone.bars_since_touch !== undefined
          ? { bars_since_touch: zone.bars_since_touch }
          : {}),
        color: zone.color,
        legendName: zone.legendName,
      }));

  return { candles: tvCandles, volume, levels, lines, indicatorLines, markers, zones };
}

/** Below this age a level is recent enough that printing its age adds noise. */
export const SR_ZONE_AGE_LABEL_MIN_BARS = 20;

/**
 * On-canvas band label (`S 2,480 ×3`, `R 2,560 ×2`, `S/R testing`). The
 * compact form (`S 2,480`) drops the touch count for narrow charts; callers
 * pick it when the full pill would cover too much of the plot. Old levels add
 * a short `· 42b` suffix to the full label only, so the compact and fallback
 * forms keep their existing width.
 */
export function srZoneLabel(
  zone: Pick<TVRect, "kind" | "touches" | "bars_since_touch">,
  formattedTop: string,
  compact = false,
): string {
  if (zone.kind === "sr") return "S/R testing";
  const prefix = zone.kind === "support" ? "S" : "R";
  const touches = zone.touches;
  const hasTouches = typeof touches === "number" && Number.isFinite(touches);
  const base =
    compact || !hasTouches
      ? `${prefix} ${formattedTop}`
      : `${prefix} ${formattedTop} ×${touches}`;
  const age = zone.bars_since_touch;
  if (
    compact ||
    typeof age !== "number" ||
    !Number.isFinite(age) ||
    age < SR_ZONE_AGE_LABEL_MIN_BARS
  ) {
    return base;
  }
  return `${base} · ${Math.floor(age)}b`;
}
