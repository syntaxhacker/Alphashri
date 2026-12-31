import { Show, createMemo } from "solid-js";
import { Box, Text, typeSize } from "@/ui";
import {
  alpha,
  VIZ_BG,
  VIZ_CATEGORICAL,
  VIZ_GRID,
  VIZ_MUTED,
  VIZ_PANEL,
  VIZ_TEXT,
} from "@/ui/palette";
import { EChartsHost } from "@/components/charts/EChartsHost";
import { TZ_IST, TZ_IST_LABEL } from "@/config/constants";
import { toEpochMs } from "@/utils/chart/time";
import { SESSION_END_MIN, SESSION_START_MIN } from "@/utils/marketClock";

export interface PlaybookCircuitStep {
  ts: string;
  price: number;
  label?: string;
}

export interface PlaybookTimelineProps {
  rows: Array<Record<string, unknown>>;
  /** Assessment or playbook envelope (may carry candidate circuit-step evidence). */
  assessment?: unknown;
  unavailableReason?: string | null;
}

const IST_LABEL = new Intl.DateTimeFormat("en-US", {
  timeZone: TZ_IST,
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});

const IST_CLOCK = new Intl.DateTimeFormat("en-GB", {
  timeZone: TZ_IST,
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

const PRICE_COLOR = VIZ_CATEGORICAL[0]!;
const VOLUME_COLOR = VIZ_CATEGORICAL[3]!;
const STEP_COLOR = VIZ_CATEGORICAL[2]!;
const SIGNAL_COLOR = VIZ_CATEGORICAL[1]!;

/** "Dec 30, 2:12 PM IST" — short, unambiguous IST wall-clock label. */
export function formatPlaybookIstStamp(value: unknown): string {
  const ms =
    typeof value === "number"
      ? toEpochMs(value)
      : toEpochMs(typeof value === "string" ? value : "");
  if (!Number.isFinite(ms)) return "—";
  return `${IST_LABEL.format(new Date(ms))} ${TZ_IST_LABEL}`;
}

function formatSessionClock(minutes: number): string {
  const hh = Math.floor(minutes / 60);
  const mm = minutes % 60;
  return `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
}

export const PLAYBOOK_SESSION_WINDOW = `${formatSessionClock(SESSION_START_MIN)}–${formatSessionClock(SESSION_END_MIN)} ${TZ_IST_LABEL}`;

/** Compact HH:MM axis tick extracted from the full IST category label. */
function shortAxisTick(label: string): string {
  const match = /(\d{1,2}:\d{2})\s*(AM|PM)?/i.exec(label);
  return match ? `${match[1]}${match[2] ? ` ${match[2].toUpperCase()}` : ""}` : label;
}

function compactVolume(value: number): string {
  if (Math.abs(value) >= 1e7) return `${(value / 1e7).toFixed(1)}Cr`;
  if (Math.abs(value) >= 1e5) return `${Math.round(value / 1e5)}L`;
  return String(Math.round(value));
}

function finite(value: unknown): number | null {
  if (value == null || typeof value === "boolean") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function asText(value: unknown): string {
  return typeof value === "string" && value.trim() !== "" ? value : "";
}

export interface TimelinePoint {
  ts: string;
  ms: number;
  label: string;
  close: number | null;
  volume: number | null;
}

export interface TimelineModel {
  points: TimelinePoint[];
  steps: PlaybookCircuitStep[];
  signals: Array<{ ts: string; label: string; ruleId: string }>;
}

function isCircuitSignal(row: Record<string, unknown>): boolean {
  const rule = asText(row.rule_id).toLowerCase();
  const title = asText(row.title).toLowerCase();
  return rule.includes("circuit_step") || title.includes("circuit");
}

/** Normalize raw timeline rows into aligned IST categories and annotated marks. */
export function buildTimelineModel(
  rows: readonly Record<string, unknown>[],
  circuitSteps: readonly PlaybookCircuitStep[] = [],
): TimelineModel {
  const byTs = new Map<string, TimelinePoint>();
  const addPoint = (ts: string) => {
    const ms = toEpochMs(ts);
    if (!Number.isFinite(ms) || byTs.has(ts)) return byTs.get(ts) ?? null;
    const point: TimelinePoint = {
      ts,
      ms,
      label: formatPlaybookIstStamp(ms),
      close: null,
      volume: null,
    };
    byTs.set(ts, point);
    return point;
  };

  for (const row of rows) {
    if (row?.kind !== "candle") continue;
    const ts = asText(row.ts);
    if (!ts) continue;
    const point = addPoint(ts);
    if (!point) continue;
    const close = finite(row.close);
    const volume = finite(row.volume);
    if (close != null) point.close = close;
    if (volume != null) point.volume = volume;
  }

  const explicitSteps: PlaybookCircuitStep[] = [];
  const signals: TimelineModel["signals"] = [];
  for (const row of rows) {
    if (row?.kind !== "signal") continue;
    const ts = asText(row.ts);
    if (!ts) continue;
    const ruleId = asText(row.rule_id);
    const title = asText(row.title) || ruleId;
    signals.push({ ts, label: title, ruleId });
    addPoint(ts);
    if (isCircuitSignal(row)) {
      const point = byTs.get(ts);
      const price = point?.close ?? null;
      if (price != null) explicitSteps.push({ ts, price, label: title });
    }
  }

  for (const step of circuitSteps) {
    const ts = asText(step.ts);
    const price = finite(step.price);
    if (!ts || price == null) continue;
    addPoint(ts);
    explicitSteps.push({ ts, price, label: step.label });
  }

  // A step detected at a timestamp still carries its own plateau price even
  // when a 1m candle exists at that same timestamp.
  const points = [...byTs.values()].sort((a, b) => a.ms - b.ms || a.ts.localeCompare(b.ts));
  const stepMap = new Map<string, PlaybookCircuitStep>();
  for (const step of [...explicitSteps, ...circuitSteps]) {
    const price = finite(step.price);
    if (!Number.isFinite(price ?? NaN) || !asText(step.ts)) continue;
    const key = `${asText(step.ts)}|${price}`;
    stepMap.set(key, { ...step, price: price! });
  }
  const steps = [...stepMap.values()].sort(
    (a, b) => toEpochMs(a.ts) - toEpochMs(b.ts) || a.price - b.price,
  );

  return { points, steps, signals };
}

/** ECharts form follows the "Mixed Line and Bar" / "Multiple Y Axes" dual-axis
 *  examples plus "Line with Marklines" for explicit circuit-step annotations. */
export function buildTimelineOption(model: TimelineModel): Record<string, unknown> {
  const labels = model.points.map((point) => point.label);
  const priceData = model.points.map((point) => point.close);
  const volumeData = model.points.map((point) => point.volume);
  const tickStep = Math.max(1, Math.ceil(labels.length / 5));
  const hasPoints = labels.length > 0;

  const stepCoords = model.steps
    .map((step, index) => ({
      name: step.label || `Circuit step ${index + 1}`,
      coord: [formatPlaybookIstStamp(step.ts), step.price],
      value: step.price,
      label: {
        // Only the first step is directly labelled; annotating every plateau
        // overlaps on a 5-hour intraday axis, and the last close has endLabel.
        show: index === 0,
        formatter: `STEP ${index + 1}`,
      },
    }))
    .filter((item) => labels.includes(String(item.coord[0])));

  const signalCoords = model.signals
    .filter((signal) => !isCircuitSignal({ rule_id: signal.ruleId }))
    .slice(0, 3)
    .map((signal) => {
      const point = model.points.find((p) => p.ts === signal.ts);
      return point && point.close != null
        ? { name: signal.label, coord: [point.label, point.close], value: point.close }
        : null;
    })
    .filter((item): item is { name: string; coord: [string, number]; value: number } => item != null);

  const firstStep = model.steps.find((step) => labels.includes(formatPlaybookIstStamp(step.ts)));

  return {
    backgroundColor: VIZ_BG,
    animation: false,
    grid: { top: 36, left: 8, right: 64, bottom: 24, containLabel: true },
    legend: {
      top: 0,
      right: 0,
      itemWidth: 12,
      itemHeight: 8,
      textStyle: { color: VIZ_TEXT, fontSize: typeSize("micro") },
      data: ["1m close (₹)", "1m volume"],
    },
    tooltip: {
      trigger: "axis",
      backgroundColor: VIZ_PANEL,
      borderColor: VIZ_GRID,
      textStyle: { color: VIZ_TEXT, fontSize: typeSize("micro") },
      axisPointer: { type: "cross", lineStyle: { color: VIZ_MUTED } },
    },
    dataZoom: hasPoints ? [{ type: "inside", xAxisIndex: 0, zoomOnMouseWheel: false }] : [],
    xAxis: {
      type: "category",
      data: labels,
      boundaryGap: false,
      axisLine: { lineStyle: { color: VIZ_GRID } },
      axisTick: { show: false },
      axisLabel: {
        color: VIZ_MUTED,
        fontSize: typeSize("micro"),
        hideOverlap: true,
        interval: (index: number) => index % tickStep === 0 || index === labels.length - 1,
        formatter: (value: string) => shortAxisTick(value),
      },
      splitLine: { show: false },
    },
    yAxis: [
      {
        type: "value",
        scale: true,
        splitNumber: 4,
        axisLabel: {
          color: VIZ_MUTED,
          fontSize: typeSize("micro"),
          formatter: (value: number) => `₹${value}`,
        },
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: { lineStyle: { color: alpha(VIZ_GRID, 0.7) } },
      },
      {
        type: "value",
        min: 0,
        splitNumber: 4,
        axisLabel: {
          color: VIZ_MUTED,
          fontSize: typeSize("micro"),
          formatter: (value: number) => compactVolume(value),
        },
        axisLine: { show: false },
        axisTick: { show: false },
        splitLine: { show: false },
      },
    ],
    series: [
      {
        name: "1m close (₹)",
        type: "line",
        yAxisIndex: 0,
        data: priceData,
        showSymbol: false,
        connectNulls: false,
        lineStyle: { color: PRICE_COLOR, width: 2 },
        itemStyle: { color: PRICE_COLOR },
        endLabel: {
          show: true,
          color: VIZ_TEXT,
          fontSize: typeSize("micro"),
          formatter: "₹{c}",
          distance: 4,
        },
        markPoint: {
          silent: true,
          symbol: "diamond",
          symbolSize: 10,
          itemStyle: { color: STEP_COLOR, borderColor: VIZ_TEXT, borderWidth: 1 },
          label: {
            show: true,
            position: "right",
            distance: 4,
            color: VIZ_TEXT,
            fontSize: typeSize("micro"),
            formatter: (param: { data?: { label?: string } }) => param.data?.label ?? "",
          },
          data: stepCoords,
        },
        markLine: {
          silent: true,
          symbol: ["none", "none"],
          lineStyle: { color: STEP_COLOR, type: "dashed", width: 1 },
          label: { show: false },
          data: firstStep
            ? [{ xAxis: formatPlaybookIstStamp(firstStep.ts) }]
            : signalCoords.length > 0
              ? [{ xAxis: String(signalCoords[0]!.coord[0]) }]
              : [],
        },
      },
      {
        name: "1m volume",
        type: "bar",
        yAxisIndex: 1,
        data: volumeData,
        barMaxWidth: 8,
        itemStyle: { color: VOLUME_COLOR, opacity: 0.7 },
        markPoint: {
          silent: true,
          symbol: "circle",
          symbolSize: 8,
          itemStyle: { color: SIGNAL_COLOR, borderColor: VIZ_TEXT, borderWidth: 1 },
          label: { show: false },
          data: signalCoords,
        },
      },
    ],
  };
}

function circuitStepsFromAssessment(
  source: unknown,
): PlaybookCircuitStep[] {
  const envelope = source as { candidates?: unknown; assessment?: { candidates?: unknown } } | null;
  const candidates = envelope?.candidates ?? envelope?.assessment?.candidates;
  if (!Array.isArray(candidates)) return [];
  const out: PlaybookCircuitStep[] = [];
  for (const candidate of candidates) {
    const rule = (candidate as { rule_id?: unknown } | null)?.rule_id;
    if (typeof rule !== "string" || !rule.includes("circuit_step")) continue;
    const steps = (candidate as { evidence?: { steps?: unknown } } | null)?.evidence?.steps;
    if (!Array.isArray(steps)) continue;
    for (const step of steps) {
      const ts = (step as { first_ts?: unknown; last_ts?: unknown } | null)?.first_ts
        ?? (step as { last_ts?: unknown } | null)?.last_ts;
      const price = finite((step as { price?: unknown } | null)?.price);
      if (typeof ts === "string" && price != null) out.push({ ts, price });
    }
  }
  return out;
}

export function PlaybookTimeline(props: PlaybookTimelineProps) {
  const model = createMemo(() =>
    buildTimelineModel(props.rows ?? [], circuitStepsFromAssessment(props.assessment)),
  );
  const option = createMemo(() => buildTimelineOption(model()));
  const candleCount = createMemo(() =>
    (props.rows ?? []).filter((row) => row?.kind === "candle").length,
  );
  const stepSummary = createMemo(() => {
    const steps = model().steps;
    if (steps.length === 0) return "";
    const first = steps[0]!;
    const last = steps[steps.length - 1]!;
    return `Circuit steps (inferred): ${steps.length} plateaus · ₹${first.price} → ₹${last.price}`;
  });

  return (
    <Box
      data-testid="playbook-timeline-detail"
      className="flex flex-col flex-1 min-h-0 w-full"
      style={{
        display: "flex",
        "flex-direction": "column",
        flex: 1,
        "min-height": "0px",
        width: "100%",
      }}
    >
      <Text size="xs" c="dimmed" data-testid="playbook-timeline-caption">
        How to read: line = 1m close (left ₹ axis), bars = 1m volume (right axis), diamonds = inferred circuit steps, {PLAYBOOK_SESSION_WINDOW}.
      </Text>
      <Show
        when={model().points.length > 0}
        fallback={
          <Text size="xs" c="dimmed" className="py-2" data-testid="playbook-timeline-empty">
            {props.unavailableReason || "timeline_unavailable: no candle or signal data returned"}
          </Text>
        }
      >
        <Box
          className="flex flex-col flex-1 min-h-0 w-full"
          style={{
            display: "flex",
            "flex-direction": "column",
            flex: 1,
            "min-height": "185px",
            width: "100%",
          }}
        >
          <EChartsHost
            option={() => option()}
            label={`1-minute timeline with ${candleCount()} candles and ${model().steps.length} circuit-step markers`}
            data-testid="playbook-timeline-chart"
            class="flex-1 min-h-0 w-full"
            style={{ flex: 1, "min-height": "0px", width: "100%" }}
          />
        </Box>
        <Show when={stepSummary()}>
          <Text size="xs" c="dimmed" data-testid="playbook-timeline-steps">
            {stepSummary()} · {IST_CLOCK.format(new Date(toEpochMs(model().points[model().points.length - 1]!.ts)))} {TZ_IST_LABEL}
          </Text>
        </Show>
      </Show>
    </Box>
  );
}
