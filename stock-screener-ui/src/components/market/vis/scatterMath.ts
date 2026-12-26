import { isFiniteNumber } from "./visScale";

/** Linear-interpolation percentile; distinct from visScale's nearest-rank helper. */
export function linearPercentileOfSorted(sorted: readonly number[], p: number): number {
  if (sorted.length === 0) return Number.NaN;
  const rank = p * (sorted.length - 1);
  const lo = Math.floor(rank);
  const hi = Math.ceil(rank);
  if (lo === hi) return sorted[lo]!;
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (rank - lo);
}

/** Axis extent snapped outward to `step`, always spanning zero. */
export function zeroBasedAxisExtent(values: readonly number[], step: number): [number, number] {
  const finiteValues = values.filter(isFiniteNumber);
  if (finiteValues.length === 0) return [-step, step];
  const lo = Math.min(0, ...finiteValues);
  const hi = Math.max(0, ...finiteValues);
  const snappedLo = Math.floor(lo / step) * step;
  const snappedHi = Math.ceil(hi / step) * step;
  if (snappedLo === snappedHi) return [snappedLo - step, snappedHi + step];
  return [snappedLo, snappedHi];
}

export interface InitialPercentileWindowOptions {
  step: number;
  minPoints: number;
  floor: number;
}

/** Seed a p2–p98 X window, snapped outward and clamped to the full extent. */
export function initialPercentileXWindow(
  values: readonly number[],
  fullExtent: readonly [number, number],
  options: InitialPercentileWindowOptions,
): [number, number] {
  const [fullLo, fullHi] = fullExtent;
  const sorted = values.filter(isFiniteNumber).slice().sort((a, b) => a - b);
  if (sorted.length < options.minPoints) return [fullLo, fullHi];
  const snappedLo =
    Math.floor(linearPercentileOfSorted(sorted, 0.02) / options.step) * options.step;
  const snappedHi =
    Math.ceil(linearPercentileOfSorted(sorted, 0.98) / options.step) * options.step;
  const lo = Math.max(fullLo, Math.min(0, snappedLo, -options.floor));
  const hi = Math.min(fullHi, Math.max(0, snappedHi, options.floor));
  return lo < hi ? [lo, hi] : [fullLo, fullHi];
}

export interface DataZoomWindow {
  xAxisIndex?: number;
  yAxisIndex?: number;
  startValue?: unknown;
  endValue?: unknown;
}

/** Strip only the seeded X window so later option merges preserve the user's zoom. */
export function withoutInitialXWindow<T extends { dataZoom: readonly DataZoomWindow[] }>(
  option: T,
): T {
  return {
    ...option,
    dataZoom: option.dataZoom.map((zoom) => {
      if (zoom.xAxisIndex !== 0) return zoom;
      const next: DataZoomWindow = { ...zoom };
      delete next.startValue;
      delete next.endValue;
      return next;
    }),
  } as T;
}
