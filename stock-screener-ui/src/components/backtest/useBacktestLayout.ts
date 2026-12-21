// useBacktestLayout - console layout state for the backtest page.
// The rail is a three-band console (Run card / Config / Run index) and the main
// area is a stage with exactly one active tab. Stage mode, the robustness
// sub-tab, the index open-state and the rail width are persisted.
import { createEffect, createSignal } from "solid-js";

/**
 * Legacy rail panel ids. The six-peer accordion is gone, but the type stays
 * exported because CollapsiblePanel (still the generic primitive used by
 * stories) names its sections with it.
 */
export type BacktestPanelId =
  | "config"
  | "results"
  | "trades"
  | "edge"
  | "walkforward"
  | "montecarlo";
export type BacktestChartMode = "all" | "trades";
/** One stage tab: Chart nests the chart + equity strip, Robustness nests the two tools. */
export type BacktestStageMode = "chart" | "results" | "trades" | "edge" | "robustness";
export type BacktestRobustnessTab = "walkforward" | "montecarlo";

export interface BacktestLayoutState {
  railWidth: number;
  chartMode: BacktestChartMode;
  stage: BacktestStageMode;
  robustnessTab: BacktestRobustnessTab;
  indexOpen: boolean;
}

/** Current key. The console shape (stage/index) lives here. */
export const LAYOUT_STORAGE_KEY = "alphashri.backtest.layout.v2";
/** Read-only migration source: the six-panel v1 payload is never rewritten. */
export const LAYOUT_LEGACY_KEY = "alphashri.backtest.layout.v1";

export const RAIL_MIN_WIDTH = 320;
/** The rail never hosts a table any more, so 560 is the widest useful form. */
export const RAIL_MAX_WIDTH = 560;
export const RAIL_DEFAULT_WIDTH = 360;

const STAGE_MODES: readonly BacktestStageMode[] = [
  "chart",
  "results",
  "trades",
  "edge",
  "robustness",
];

/**
 * One rail-width clamp shared by the persisted layout state and the rail's own
 * drag/keyboard resize: the rendered width and the committed width can never
 * disagree about the bounds.
 */
export function clampRailWidth(width: number, maxWidth: number = RAIL_MAX_WIDTH): number {
  return Math.min(maxWidth, Math.max(RAIL_MIN_WIDTH, width));
}

function clampWidth(w: number): number {
  return clampRailWidth(Math.round(w) || RAIL_DEFAULT_WIDTH);
}

function defaultState(): BacktestLayoutState {
  return {
    railWidth: RAIL_DEFAULT_WIDTH,
    chartMode: "all",
    stage: "chart",
    robustnessTab: "walkforward",
    indexOpen: false,
  };
}

function loadState(): BacktestLayoutState {
  const base = defaultState();
  if (typeof localStorage === "undefined") return base;
  try {
    // v2 wins; v1 is read only when no v2 payload exists (one-way migration).
    // The legacy key is left in place - readable, never rewritten.
    const raw =
      localStorage.getItem(LAYOUT_STORAGE_KEY) ?? localStorage.getItem(LAYOUT_LEGACY_KEY);
    if (!raw) return base;
    // v1 payloads carry `panels` (six booleans). They are deliberately ignored:
    // restoring "all panels open" is the cram this console replaces - the stage
    // is one selection, so the bad state cannot recur.
    const saved = JSON.parse(raw) as Partial<BacktestLayoutState> & { panels?: unknown };
    if (saved.railWidth) base.railWidth = clampWidth(saved.railWidth);
    if (saved.chartMode === "all" || saved.chartMode === "trades") base.chartMode = saved.chartMode;
    if (saved.stage && STAGE_MODES.includes(saved.stage)) base.stage = saved.stage;
    if (saved.robustnessTab === "walkforward" || saved.robustnessTab === "montecarlo") {
      base.robustnessTab = saved.robustnessTab;
    }
    if (typeof saved.indexOpen === "boolean") base.indexOpen = saved.indexOpen;
  } catch {
    /* ignore corrupt storage */
  }
  return base;
}

export interface BacktestLayoutApi {
  /** Reactive accessors for the layout state. */
  railWidth: () => number;
  chartMode: () => BacktestChartMode;
  stage: () => BacktestStageMode;
  robustnessTab: () => BacktestRobustnessTab;
  indexOpen: () => boolean;
  setRailWidth: (w: number) => void;
  setChartMode: (mode: BacktestChartMode) => void;
  setStage: (mode: BacktestStageMode) => void;
  setRobustnessTab: (tab: BacktestRobustnessTab) => void;
  toggleIndex: () => void;
  setIndexOpen: (open: boolean) => void;
  reset: () => void;
}

export function useBacktestLayout(): BacktestLayoutApi {
  const [state, setState] = createSignal<BacktestLayoutState>(loadState());

  createEffect(() => {
    const s = state();
    if (typeof localStorage === "undefined") return;
    try {
      localStorage.setItem(LAYOUT_STORAGE_KEY, JSON.stringify(s));
    } catch {
      /* storage unavailable */
    }
  });

  const patch = (next: Partial<BacktestLayoutState>) => {
    setState((p) => {
      const keys = Object.keys(next) as (keyof BacktestLayoutState)[];
      const changed = keys.some((key) => p[key] !== next[key]);
      return changed ? { ...p, ...next } : p;
    });
  };

  return {
    railWidth: () => state().railWidth,
    chartMode: () => state().chartMode,
    stage: () => state().stage,
    robustnessTab: () => state().robustnessTab,
    indexOpen: () => state().indexOpen,
    setRailWidth: (w) => patch({ railWidth: clampWidth(w) }),
    setChartMode: (mode) => patch({ chartMode: mode }),
    setStage: (mode) => patch({ stage: mode }),
    setRobustnessTab: (tab) => patch({ robustnessTab: tab }),
    toggleIndex: () => setState((p) => ({ ...p, indexOpen: !p.indexOpen })),
    setIndexOpen: (open) => patch({ indexOpen: open }),
    reset: () => setState(defaultState()),
  };
}
