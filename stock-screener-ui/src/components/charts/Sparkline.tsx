import { Show, createMemo } from "solid-js";
import { Box } from "@/ui";

/**
 * Two call shapes still reach this primitive. The screener sends closes that
 * the API has already normalised to 0..1; report/agri/story callers send raw
 * values that need min/max normalisation. Each branch keeps its own geometry
 * so the rendered SVG is unchanged from the two former modules.
 */
export interface ScreenerSparklineProps {
  data: number[];
  /** Row's day change % — decides green/red stroke. */
  change?: number;
  width?: number;
  height?: number;
}

export interface ChartSparklineProps {
  values: Array<number | null | undefined>;
  width?: number;
  height?: number;
  color?: string;
  testId?: string;
  /** Draw-in once on mount; replay updates still jump (the caller decides). */
  animate?: boolean;
  /** When true, omit width/height attributes so parent CSS controls size via viewBox. */
  responsive?: boolean;
}

export type SparklineProps = ScreenerSparklineProps | ChartSparklineProps;

function clamp01(v: number): number {
  if (!Number.isFinite(v)) return 0.5;
  return Math.min(1, Math.max(0, v));
}

function ScreenerSparkline(props: ScreenerSparklineProps) {
  const change = () => props.change ?? 0;
  const width = () => props.width ?? 64;
  const height = () => props.height ?? 20;
  const positive = () => change() >= 0;
  // One clamp pass per data change: every JSX read used to re-map the array,
  // and the geometry read did it a second time.
  const values = createMemo(() => (Array.isArray(props.data) ? props.data : []).map(clamp01));

  const geometry = createMemo(() => {
    const w = width();
    const h = height();
    const pad = 1.5;
    const vals = values();
    const innerW = Math.max(1, w - pad * 2);
    const innerH = Math.max(1, h - pad * 2);

    if (vals.length === 0) {
      const y = (h / 2).toFixed(1);
      return `${pad},${y} ${(w - pad).toFixed(1)},${y}`;
    }
    if (vals.length === 1) {
      const y = (h - pad - vals[0] * innerH).toFixed(1);
      return `${pad},${y} ${(w - pad).toFixed(1)},${y}`;
    }
    return vals
      .map((v, i) => {
        const x = pad + (i / (vals.length - 1)) * innerW;
        const y = h - pad - v * innerH;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");
  });

  return (
    <Box
      data-testid="sparkline"
      data-positive={positive() ? "true" : "false"}
      data-points={values().length}
      className="inline-flex flex-shrink-0 items-center"
      style={{ width: `${width()}px`, height: `${height()}px` }}
    >
      <svg
        width={width()}
        height={height()}
        viewBox={`0 0 ${width()} ${height()}`}
        preserveAspectRatio="none"
        aria-hidden="true"
      >
        <polyline
          points={geometry()}
          fill="none"
          stroke={positive() ? "var(--color-fin-positive)" : "var(--color-fin-negative)"}
          stroke-width={1.5}
          stroke-linecap="round"
          stroke-linejoin="round"
        />
      </svg>
    </Box>
  );
}

function ChartSparkline(props: ChartSparklineProps) {
  const width = () => props.width ?? 44;
  const height = () => props.height ?? 12;
  // One pass over the input: keep the finite values and track min/max as we
  // go. The previous shape mapped, filtered, spread min, spread max and then
  // mapped again over the same data (5 passes, 3 intermediate arrays).
  const series = createMemo(() => {
    const source = props.values ?? [];
    const values: number[] = [];
    let min = Number.POSITIVE_INFINITY;
    let max = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < source.length; i += 1) {
      const value = Number(source[i]);
      if (!Number.isFinite(value)) continue;
      values.push(value);
      if (value < min) min = value;
      if (value > max) max = value;
    }
    return { values, min, max };
  });
  const points = createMemo(() => {
    const { values, min, max } = series();
    if (values.length < 2) return "";
    // Same arithmetic, in the same order, as the legacy implementation: the
    // emitted point string stays byte-identical.
    const span = max - min || 1;
    const step = width() / (values.length - 1);
    const h = height();
    let out = "";
    for (let i = 0; i < values.length; i += 1) {
      if (i > 0) out += " ";
      out += `${(i * step).toFixed(1)},${(h - 1 - ((values[i]! - min) / span) * (h - 2)).toFixed(1)}`;
    }
    return out;
  });
  return (
    <Show when={series().values.length >= 2}>
      <svg
        data-testid={props.testId}
        {...(!(props.responsive ?? false) ? { width: width(), height: height() } : {})}
        viewBox={`0 0 ${width()} ${height()}`}
        aria-hidden
        style={{ display: "block", overflow: "visible", ...(props.responsive ? { width: "100%", height: "auto" } : {}) }}
      >
        <polyline
          points={points()}
          fill="none"
          stroke={props.color ?? "currentColor"}
          stroke-width={1}
          stroke-linejoin="round"
          stroke-linecap="round"
          opacity={0.9}
          pathLength={props.animate ? 1 : undefined}
          stroke-dasharray={props.animate ? "1" : undefined}
          stroke-dashoffset={props.animate ? "1" : undefined}
          style={props.animate ? { animation: "wall-spark-draw 420ms cubic-bezier(.22,1,.36,1) forwards" } : undefined}
        />
      </svg>
    </Show>
  );
}

export function Sparkline(props: SparklineProps) {
  return "data" in props ? ScreenerSparkline(props) : ChartSparkline(props);
}
