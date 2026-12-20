// useBacktestLayout — right-rail layout state for the backtest page.
// The rail holds collapsible panels (Config / Results / Trades / Edge /
// Walk-forward / Monte Carlo); the chart is full-bleed to the left. Panel
// open-state and rail width are persisted.
import { createEffect, createSignal } from "solid-js";

export type BacktestPanelId =
  | "config"
  | "results"
  | "trades"
  | "edge"
  | "walkforward"
  | "montecarlo";
export type BacktestChartMode = "all" | "trades";

export interface BacktestLayoutState {
  railWidth: number;
  panels: Record<BacktestPanelId, boolean>;
  chartMode: BacktestChartMode;
}

const STORAGE_KEY = "alphashri.backtest.layout.v1";

export const RAIL_MIN_WIDTH = 320;
export const RAIL_MAX_WIDTH = 760;
export const RAIL_DEFAULT_WIDTH = 440;

const DEFAULT_PANELS: Record<BacktestPanelId, boolean> = {
  config: true,
  results: false,
  trades: false,
  edge: false,
  walkforward: false,
  montecarlo: false,
};

function clampWidth(w: number): number {
  return Math.min(RAIL_MAX_WIDTH, Math.max(RAIL_MIN_WIDTH, Math.round(w) || RAIL_DEFAULT_WIDTH));
}

function defaultState(): BacktestLayoutState {
  return { railWidth: RAIL_DEFAULT_WIDTH, panels: { ...DEFAULT_PANELS }, chartMode: "all" };
}

function loadState(): BacktestLayoutState {
  const base = defaultState();
  if (typeof localStorage === "undefined") return base;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return base;
    const saved = JSON.parse(raw) as Partial<BacktestLayoutState>;
    if (saved.railWidth) base.railWidth = clampWidth(saved.railWidth);
    if (saved.panels) {
      (Object.keys(base.panels) as BacktestPanelId[]).forEach((id) => {
        if (typeof saved.panels?.[id] === "boolean") base.panels[id] = saved.panels[id] as boolean;
      });
    }
    if (saved.chartMode === "all" || saved.chartMode === "trades") base.chartMode = saved.chartMode;
  } catch {
    /* ignore corrupt storage */
  }
  return base;
}

export interface BacktestLayoutApi {
  /** Reactive accessors for the layout state. */
  railWidth: () => number;
  panels: () => Record<BacktestPanelId, boolean>;
  chartMode: () => BacktestChartMode;
  togglePanel: (id: BacktestPanelId) => void;
  setPanelOpen: (id: BacktestPanelId, open: boolean) => void;
  openPanel: (id: BacktestPanelId) => void;
  setRailWidth: (w: number) => void;
  setChartMode: (mode: BacktestChartMode) => void;
  reset: () => void;
}

export function useBacktestLayout(): BacktestLayoutApi {
  const [state, setState] = createSignal<BacktestLayoutState>(loadState());

  createEffect(() => {
    const s = state();
    if (typeof localStorage === "undefined") return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
    } catch {
      /* storage unavailable */
    }
  });

  const togglePanel = (id: BacktestPanelId) => {
    setState((p) => ({ ...p, panels: { ...p.panels, [id]: !p.panels[id] } }));
  };

  const setPanelOpen = (id: BacktestPanelId, open: boolean) => {
    setState((p) => (p.panels[id] === open ? p : { ...p, panels: { ...p.panels, [id]: open } }));
  };

  const openPanel = (id: BacktestPanelId) => {
    setState((p) => (p.panels[id] ? p : { ...p, panels: { ...p.panels, [id]: true } }));
  };

  const setRailWidth = (w: number) => {
    setState((p) => ({ ...p, railWidth: clampWidth(w) }));
  };

  const setChartMode = (mode: BacktestChartMode) => {
    setState((p) => (p.chartMode === mode ? p : { ...p, chartMode: mode }));
  };

  const reset = () => setState(defaultState());

  return {
    railWidth: () => state().railWidth,
    panels: () => state().panels,
    chartMode: () => state().chartMode,
    togglePanel,
    setPanelOpen,
    openPanel,
    setRailWidth,
    setChartMode,
    reset,
  };
}
