// Bar shape shared by tick-replay types (re-exported via replay/tick/types).
// FVG/iFVG detection lived here and was removed: it had no production
// consumer and duplicated the backend engine (trading/smc_ifvg.py) — zones
// now arrive from the backend replay payload (ReplayZone[]).

export type Bar = {
  time: number; // unix seconds (lightweight-charts compatible)
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
};
