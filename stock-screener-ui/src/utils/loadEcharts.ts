/**
 * Dynamically loads ECharts once per registration variant and caches it on
 * `window`, shared by `useChartInstance` and `useECharts` so the init logic
 * isn't cloned.
 *
 * The dynamic imports target the local modular registration modules (not the
 * full `echarts` entry) so only the chart/component/renderer pieces each
 * variant needs are bundled, still in lazy chunks. `loadEcharts()` (alias
 * `loadEchartsFull`) is the full registry; `loadEchartsMini()` is the minimal
 * registry for the mini/preview/trend consumers. Both resolve to the same
 * `echarts/core` namespace and `use()` registration is additive + deduped by
 * installer identity, so whichever loads second only adds its missing pieces:
 * mini-first then full still ends fully registered, and mini after full (or
 * while full is in flight) just returns the full promise.
 */
// Single-flight per variant: concurrent callers (an idle preload racing the
// first canvas) share one import instead of each starting their own
// fetch/parse. A cached promise is dropped on rejection so a later canvas
// call can retry.
let miniPromise: Promise<any> | null = null;
let fullPromise: Promise<any> | null = null;

// `window.echarts` is only ever set by a variant load below, and each such
// load also sets its promise first — so a pre-existing `window.echarts` with
// no in-flight/settled promise of ours is an externally supplied lib (tests
// stub it) and is returned as-is, matching the former `loadEcharts` shortcut.
// After a mini-only load the shortcut must NOT fire for `loadEcharts()`,
// otherwise the full pieces would never register.
function presetWindowLib(): any {
  if (miniPromise || fullPromise) return null;
  if (typeof window !== "undefined") return (window as any).echarts ?? null;
  return null;
}

export function loadEchartsMini(): Promise<any> {
  if (fullPromise) return fullPromise;
  const preset = presetWindowLib();
  if (preset) return Promise.resolve(preset);
  miniPromise ??= import("./echartsRegistrationMini").then(
    (mod) => {
      const lib = (mod as any).default ?? mod;
      if (typeof window !== "undefined") (window as any).echarts = lib;
      return lib;
    },
    (error) => {
      miniPromise = null;
      throw error;
    },
  );
  return miniPromise;
}

export function loadEcharts(): Promise<any> {
  if (fullPromise) return fullPromise;
  const preset = presetWindowLib();
  if (preset) return Promise.resolve(preset);
  fullPromise ??= import("./echartsRegistration").then(
    (mod) => {
      const lib = (mod as any).default ?? mod;
      if (typeof window !== "undefined") (window as any).echarts = lib;
      return lib;
    },
    (error) => {
      fullPromise = null;
      throw error;
    },
  );
  return fullPromise;
}

/** Full-registry loader under its variant name; `loadEcharts` stays the default. */
export const loadEchartsFull = loadEcharts;
