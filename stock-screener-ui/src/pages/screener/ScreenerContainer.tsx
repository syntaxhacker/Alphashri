import { createSignal } from "solid-js";
import { ScreenerPage, DEFAULT_DASHBOARD_UNIVERSE } from "../../components/screener/ScreenerPage";
import { useScreenerState } from "../../hooks/useScreenerState";
import { useNavigate, useSearchParams } from "@solidjs/router";
import { useSymbolDock } from "../../components/common/symbolDockContext";
import { displaySymbol } from "../../config/tvSymbols";

export function ScreenerContainer() {
  const navigate = useNavigate();
  const dock = useSymbolDock();
  const [searchParams] = useSearchParams();
  const raw = searchParams.screener;
  const rawScreener = Array.isArray(raw) ? raw[0] : raw;
  const urlScreener = rawScreener?.includes(":")
    ? rawScreener.split(":").pop()
    : rawScreener || undefined;

  // Held as an object, never destructured: its fields are getters over the
  // live store, and destructuring would pin the first snapshot.
  const screener = useScreenerState(urlScreener);

  const totalStocks = () =>
    (screener.approachingStocks ?? []).length + (screener.touchedStocks ?? []).length;
  const [universe, setUniverse] = createSignal(DEFAULT_DASHBOARD_UNIVERSE);

  // One click from a screener row to the options flow, already on the replay
  // path: the chain opens for the symbol and the workspace mirrors it in `?view`.
  const onReplayOptions = (symbol: string) => {
    const underlying = displaySymbol(symbol).toUpperCase();
    dock.open(symbol, "options");
    navigate(`/options?view=replay&underlying=${encodeURIComponent(underlying)}`);
  };

  return (
    <ScreenerPage
      screenerOptions={screener.screenerOptions}
      activeScreener={screener.activeScreener}
      onScreenerChange={screener.onScreenerChange}
      onConfigScreenerSelect={screener.onConfigScreenerSelect}
      title={`${(screener.screenerOptions ?? []).find((s) => s.id === screener.activeScreener)?.label || "Screener"} | Alphashri`}
      status={
        screener.isLoading && totalStocks() === 0
          ? "Loading..."
          : `${totalStocks()} stocks${screener.isLoading ? " • Updating..." : ""}`
      }
      isLoading={screener.isLoading}
      autoRefreshSeconds={screener.autoRefreshSeconds}
      provider={screener.provider}
      mode={screener.mode}
      onRefresh={screener.onRefresh}
      onAutoRefreshChange={screener.onAutoRefreshChange}
      onProviderChange={screener.onProviderChange}
      onModeChange={screener.onModeChange}
      approachingStocks={screener.approachingStocks}
      touchedStocks={screener.touchedStocks}
      onSymbolClick={screener.onSymbolClick}
      onSymbolHover={screener.onSymbolHover}
      onReplayOptions={onReplayOptions}
      error={screener.error}
      warning={screener.warning}
      universe={universe()}
      onUniverseChange={setUniverse}
    />
  );
}