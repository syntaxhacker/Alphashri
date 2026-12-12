import { batch } from "solid-js";

import { sessionDateKey } from "@/utils/chart/time";
import { setAlertsMuted } from "./alertSound";
import type { DeskChartTimeframe } from "@/hooks/useDeskHotkeys";
import type { ChartSize } from "./NiftyChartPanel";
import type {
  DeskOverlayKey,
  ReportIndex,
  ReportSymbol,
  SideTab,
} from "./niftyReportStore.types";
import type { StoreState } from "./niftyReportStore.state";
import type { StoreDerived } from "./niftyReportStore.derived";

export function createUiHandlers(s: StoreState, d: StoreDerived) {
  const {
    options,
    setIndex,
    setMode,
    setDate,
    setExpiry,
    setView,
    setReportView,
    setDeskModeValue,
    setSideTabValue,
    setChartTf,
    setChartSize,
    setDetailOpen,
    setDeskDockTab,
    setPlanOpen,
    setMoversOpen,
    setChartFull,
    setIvOpen,
    setGexOpen,
    setGammaOpen,
    setVisualsOpen,
    setWallsOpen,
    setOiExpand,
    setHeatExpand,
    setFlowExpand,
    setPressureExpand,
    setFlowChartExpand,
    setChartFocus,
    setFuturesOpen,
    setItmOpen,
    setCriticalOnly,
    setSoundMuted,
    setTrailCursor,
    symbol,
    date,
    soundMuted,
    visualsOpen,
    gexOpen,
    gammaOpen,
    ivOpen,
    chartFull,
    planOpen,
    moversOpen,
    wallsOpen,
    deskOpen,
    oiExpand,
    heatExpand,
    flowExpand,
    pressureExpand,
    flowChartExpand,
    chartFocus,
    futuresOpen,
    itmOpen,
    mut,
  } = s;
  const { alertTrail } = d;

  const handleIndexChange = (value: string) => {
    const next: ReportIndex = value === "sensex" ? "sensex" : "nifty";
    setIndex(next);
    if (next === "sensex") {
      setMode("live");
      setView("chart");
    }
  };

  const handleSymbolChange = (value: string | null) => {
    const next: ReportSymbol = value === "SENSEX" || value === "RELIANCE" ? value : "NIFTY";
    // The load effect runs when the selection signals change. Cancel the old
    // request first and group the writes, or the effect starts the new load
    // and this handler immediately aborts that controller — leaving the page
    // on the empty state until the user presses Refresh. This is exactly what
    // happened after selecting SENSEX while the previous load was in flight.
    mut.requestId += 1;
    mut.requestController?.abort();
    mut.requestController = null;
    mut.loadingInFlight = false;
    s.setLoading(false);
    mut.sensexController?.abort();
    mut.sensexController = null;
    mut.replayFrameCache.clear();
    mut.baseIntraday = [];
    mut.baseCandles = [];
    batch(() => {
      s.setSymbol(next);
      setMode("live");
      setDate("");
      setExpiry("nearest");
      setIndex("nifty");
      s.setReport(null);
      s.setTape(null);
      s.setBursts(null);
      setWallsOpen(false);
      s.setOiPoints([]);
      s.setHistoryDates([]);
      s.setStreamed([]);
      s.setSensex(null);
      s.setReplay(null);
      s.setReplayIndex(0);
      s.setReplayPlaying(false);
      s.setError(null);
      setChartFocus(false);
    });
  };

  const handleModeChange = (value: string) => {
    mut.autoEod = false;
    if (value !== "eod") mut.liveAuthToastShown = false;
    const next = value === "eod" ? "eod" : "live";
    setMode(next);
    // Entering EOD with no chosen date must name a day: default to today IST
    // (sessionDateKey's zone) instead of leaving the date input blank while
    // the reason copy already describes today. A user-chosen date is kept.
    if (next === "eod" && !date()) {
      const today = sessionDateKey(new Date().toISOString());
      if (today) setDate(today);
    }
  };

  const handleExpiryChange = (value: string | null) => {
    setExpiry(value ?? "nearest");
  };

  const handleViewChange = (value: string) => {
    setView(value === "depth" ? "depth" : "chart");
  };

  const handleReportViewChange = (value: string) =>
    setReportView(value === "desk" ? "desk" : "monitor");

  const toggleDeskMode = () => setDeskModeValue("desk");
  const handleDeskChange = (_value: string) => setDeskModeValue("desk");
  const handleChartTf = (next: DeskChartTimeframe) => setChartTf(next);
  const handleChartSize = (next: ChartSize) => setChartSize(next);
  const setSideTab = (next: SideTab) => setSideTabValue(next);
  const toggleDetail = () => setDetailOpen((value) => !value);
  const toggleCriticalOnly = () => setCriticalOnly((value) => !value);
  const openPlanReasons = () => setPlanOpen(true);
  const openAlertsDock = () => setDeskDockTab("alerts");
  const openChartFull = () => setChartFull(true);
  // LEVEL 1 is in-shell: it only changes layout, never mounts a second chart.
  const openChartFocus = () => setChartFocus(true);
  const closeChartFocus = () => setChartFocus(false);
  const openFutures = () => setFuturesOpen(true);
  const closeFutures = () => setFuturesOpen(false);
  const openItm = () => setItmOpen(true);
  const closeItm = () => setItmOpen(false);
  const openVisuals = () => setVisualsOpen(true);
  const openMovers = () => setMoversOpen(true);
  const closeMovers = () => setMoversOpen(false);
  const openOiExpand = () => setOiExpand(true);
  const openWalls = () => setWallsOpen(true);
  const closeWalls = () => setWallsOpen(false);
  const openSymbol = () => options.onOpenSymbol?.(symbol());

  const closeTopModal = () => {
    if (visualsOpen()) setVisualsOpen(false);
    else if (gexOpen()) setGexOpen(false);
    else if (gammaOpen()) setGammaOpen(false);
    else if (ivOpen()) setIvOpen(false);
    else if (chartFull()) setChartFull(false);
    else if (chartFocus()) setChartFocus(false);
    else if (futuresOpen()) setFuturesOpen(false);
    else if (itmOpen()) setItmOpen(false);
    else if (planOpen()) setPlanOpen(false);
    else if (moversOpen()) setMoversOpen(false);
  };

  const overlayAccessors: Record<DeskOverlayKey, [() => boolean, (next: boolean) => void]> = {
    walls: [wallsOpen, setWallsOpen],
    desk: [deskOpen, s.setDeskOpen],
    movers: [moversOpen, setMoversOpen],
    plan: [planOpen, setPlanOpen],
    chart: [chartFull, setChartFull],
    iv: [ivOpen, setIvOpen],
    gex: [gexOpen, setGexOpen],
    gamma: [gammaOpen, setGammaOpen],
    visuals: [visualsOpen, setVisualsOpen],
    oi: [oiExpand, setOiExpand],
    heat: [heatExpand, setHeatExpand],
    flow: [flowExpand, setFlowExpand],
    pressure: [pressureExpand, setPressureExpand],
    flowChart: [flowChartExpand, setFlowChartExpand],
    chartFocus: [chartFocus, setChartFocus],
    futures: [futuresOpen, setFuturesOpen],
    itm: [itmOpen, setItmOpen],
  };

  const toggleSound = () => {
    const next = !soundMuted();
    setSoundMuted(next);
    setAlertsMuted(next);
  };

  const playTrail = () => setTrailCursor(alertTrail().length - 1);
  const stopTrail = () => setTrailCursor(null);

  return {
    handleIndexChange,
    handleSymbolChange,
    handleModeChange,
    handleExpiryChange,
    handleViewChange,
    handleReportViewChange,
    toggleDeskMode,
    handleDeskChange,
    handleChartTf,
    handleChartSize,
    setSideTab,
    toggleDetail,
    toggleCriticalOnly,
    openPlanReasons,
    openAlertsDock,
    openChartFull,
    openChartFocus,
    closeChartFocus,
    openFutures,
    closeFutures,
    openItm,
    closeItm,
    openVisuals,
    openMovers,
    closeMovers,
    openOiExpand,
    openWalls,
    closeWalls,
    openSymbol,
    closeTopModal,
    overlayAccessors,
    toggleSound,
    playTrail,
    stopTrail,
  };
}

export type UiHandlers = ReturnType<typeof createUiHandlers>;
