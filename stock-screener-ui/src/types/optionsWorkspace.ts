/** Canonical model for the unified /options workspace. */
export type OptionRight = "C" | "P";
export type LegSide = "buy" | "sell";
export type OptionsView = "build" | "positions" | "replay" | "analytics";
export type OptionsChart = "payoff" | "heatmap" | "table";

export interface OptionLeg {
  id: string;
  /** Underlying symbol this leg belongs to. */
  symbol: string;
  /** ISO date (yyyy-mm-dd). */
  expiry: string;
  strike: number;
  right: OptionRight;
  side: LegSide;
  /** Contracts, always positive. */
  qty: number;
  entryPrice?: number;
  /** Contract multiplier; 1 for index lots, contract size is handled separately. */
  multiplier: number;
}

export interface OptionStrategy {
  id: string;
  name: string;
  underlying: string;
  legs: OptionLeg[];
  presetId?: string;
}

export interface OptionsWorkspaceState {
  strategy: OptionStrategy;
  view: OptionsView;
  chart: OptionsChart;
  whatIf: { dteDays: number; ivPct: number; rangePct: number; spot?: number };
  selection: { legId?: string; strike?: number };
}

export type OptionsWhatIf = OptionsWorkspaceState["whatIf"];
export type OptionsSelection = OptionsWorkspaceState["selection"];

export interface OptionsWorkspaceStore {
  state: () => OptionsWorkspaceState;
  setUnderlying(symbol: string): void;
  setExpiry(expiry: string): void;
  setView(view: OptionsView): void;
  setChart(chart: OptionsChart): void;
  setWhatIf(patch: Partial<OptionsWhatIf>): void;
  setSelection(patch: Partial<OptionsSelection>): void;
  addLeg(leg: Omit<OptionLeg, "id">): void;
  updateLeg(id: string, patch: Partial<Omit<OptionLeg, "id">>): void;
  removeLeg(id: string): void;
  applyPreset(input: { name: string; legs: Array<Omit<OptionLeg, "id">> }): void;
  serialize(): string;
  hydrate(encoded: string | null): boolean;
  clear(): void;
}

export function createDefaultOptionsWorkspaceState(): OptionsWorkspaceState {
  return {
    strategy: { id: "strategy-default", name: "Custom", underlying: "NIFTY", legs: [] },
    view: "build",
    chart: "payoff",
    whatIf: { dteDays: 30, ivPct: 15, rangePct: 10 },
    selection: {},
  };
}
