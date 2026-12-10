import { batch, createEffect, onCleanup, untrack } from "solid-js";

import type { NiftyBlast } from "@/api/reportNifty";
import { createStoreState } from "./niftyReportStore.state";
import type { StoreState } from "./niftyReportStore.state";
import { createDerived } from "./niftyReportStore.derived";
import type { StoreDerived } from "./niftyReportStore.derived";
import { createReportHandlers } from "./niftyReportStore.reportHandlers";
import type { ReportHandlers } from "./niftyReportStore.reportHandlers";
import { createUiHandlers } from "./niftyReportStore.uiHandlers";
import type { UiHandlers } from "./niftyReportStore.uiHandlers";
import { createEffectsCore } from "./niftyReportStore.effectsCore";
import {
  armingTrailStorageKey,
  blastTrailStorageKey,
  createEffectsReplay,
} from "./niftyReportStore.effectsReplay";
import {
  ARMING_TRAIL_MAX,
  BLAST_TRAIL_MAX,
} from "./niftyReportStore.types";
import type {
  ArmedAlert,
  NiftyReportStore,
  NiftyReportStoreOptions,
} from "./niftyReportStore.types";

function buildStoreObject(
  s: StoreState,
  d: StoreDerived,
  rh: ReportHandlers,
  uh: UiHandlers,
): NiftyReportStore {
  const store: NiftyReportStore = {
    selection: {
      symbol: s.symbol,
      index: s.index,
      mode: s.mode,
      expiry: s.expiry,
      expiryOptions: s.expiryOptions,
      date: s.date,
      historyDates: s.historyDates,
      expiryData: d.expiryData,
      hasRecordedHistory: d.hasRecordedHistory,
      contextKey: d.contextKey,
      setSymbol: s.setSymbol,
      setIndex: s.setIndex,
      setMode: s.setMode,
      setExpiry: s.setExpiry,
      setDate: s.setDate,
      setExpiryOptions: s.setExpiryOptions,
      setHistoryDates: s.setHistoryDates,
      setBooted: s.setBooted,
      handleIndexChange: uh.handleIndexChange,
      handleSymbolChange: uh.handleSymbolChange,
      handleModeChange: uh.handleModeChange,
      handleExpiryChange: uh.handleExpiryChange,
    },
    data: {
      report: s.report,
      sensex: s.sensex,
      sensexLoading: s.sensexLoading,
      sensexError: s.sensexError,
      tape: s.tape,
      bursts: s.bursts,
      streamedBursts: s.streamed,
      paperPositions: s.paperPositions,
      pnlPositions: d.pnlPositions,
      loading: s.loading,
      error: s.error,
      streamError: s.streamError,
      booted: s.booted,
      snapshotting: s.snapshotting,
      freshness: {
        updatedAtMs: s.updatedAtMs,
        nowMs: s.nowMs,
        wsConnected: d.wsConnected,
        wsDownSinceMs: s.wsDownSinceMs,
        wsDownForMs: d.wsDownForMs,
        marketClosed: d.marketClosed,
        isStale: d.isStale,
        staleMins: d.staleMins,
        nextUpdateAtMs: () => null,
        touchNow: s.touchNow,
      },
      metrics: d.metrics,
      visibleStrikes: d.visibleStrikes,
      atmStrike: d.atmStrike,
      oiScale: d.oiScale,
      oiWalls: d.oiWalls,
      tapeRows: d.tapeRows,
      derivedFlow: d.derivedFlow,
      flowReport: d.flowReport,
      pressure: d.pressure,
      setup: d.setup,
      preMove: d.preMove,
      preMoveDown: d.preMoveDown,
      preMoveHistory: d.preMoveHistory,
      scorePoints: d.scorePoints,
      oiPoints: s.oiPoints,
      breadth: s.breadth,
      intradayStart: d.intradayStart,
      tapeSpeed: d.tapeSpeed,
      sessionContext: d.sessionContext,
      effectiveBursts: d.effectiveBursts,
      burstMap: d.burstMap,
      lastFlip: s.lastFlip,
      flipAt: () => s.lastFlip()?.at ?? null,
      refresh: rh.refresh,
      snapshot: rh.snapshot,
      refreshPaperPositions: rh.refreshPaperPositions,
      pushStreamedBurst: s.pushStreamedBurst,
    },
    replay: {
      replay: s.replay,
      index: s.replayIndex,
      playing: s.replayPlaying,
      frameT: d.replayFrameT,
      frameLabel: d.replayFrameLabel,
      coverage: d.replayCoverage,
      reasons: d.replayReasons,
      holes: d.replayHoles,
      setIndex: s.setReplayIndex,
      setPlaying: s.setReplayPlaying,
      scrub: rh.scrubReplay,
      togglePlay: rh.toggleReplayPlay,
      breakAt: rh.breakReplayAt,
    },
    walls: {
      data: d.wallsData,
      syncing: d.wallsSyncing,
      history: s.wallHistory,
      open: s.wallsOpen,
      setOpen: s.setWallsOpen,
      openDrawer: uh.openWalls,
      closeDrawer: uh.closeWalls,
    },
    alerts: {
      trail: d.alertTrail,
      toasts: d.alertToasts,
      banners: d.alertBanners,
      dismissToast: (id) => s.oiAlertsHandle()?.dismissToast(id),
      dismissBanner: (id) => s.oiAlertsHandle()?.dismissBanner(id),
      clearTrail: () => s.oiAlertsHandle()?.clearTrail(),
      pushToast: (alert) => s.oiAlertsHandle()?.pushToast(alert),
      criticalOnly: s.criticalOnly,
      toggleCriticalOnly: uh.toggleCriticalOnly,
      criticalCount: d.criticalCount,
      displayedTrail: d.displayedTrail,
      visibleBanners: d.visibleBanners,
      bannerOverflow: d.bannerOverflow,
      soundMuted: s.soundMuted,
      toggleSound: uh.toggleSound,
      preMoveAlert: s.preMoveAlert,
      clearPreMoveAlert: () => s.setPreMoveAlert(null),
      armingTrail: s.armingTrail,
      clearArmingTrail: () => s.setArmingTrail([]),
      blastTrail: s.blastTrail,
      clearBlastTrail: () => s.setBlastTrail([]),
      alertsPanelOpen: s.alertsPanelOpen,
      setAlertsPanelOpen: s.setAlertsPanelOpen,
      blast: () => s.blastsHandle()?.blast() ?? null,
      dismissBlast: () => s.blastsHandle()?.dismiss(),
      sessionKey: d.alertsSessionKey,
      trailCursor: s.trailCursor,
      playTrail: uh.playTrail,
      stopTrail: uh.stopTrail,
      setTrailCursor: s.setTrailCursor,
    },
    ui: {
      view: s.view,
      setView: s.setView,
      handleViewChange: uh.handleViewChange,
      reportView: s.reportView,
      setReportView: s.setReportView,
      handleReportViewChange: uh.handleReportViewChange,
      isWindowDesk: () => s.reportView() === "desk",
      deskMode: s.deskMode,
      isDesk: d.isDesk,
      toggleDeskMode: uh.toggleDeskMode,
      handleDeskChange: uh.handleDeskChange,
      sideTab: s.sideTab,
      setSideTab: uh.setSideTab,
      chartTf: s.chartTf,
      setChartTf: s.setChartTf,
      handleChartTf: uh.handleChartTf,
      chartSize: s.chartSize,
      setChartSize: s.setChartSize,
      handleChartSize: uh.handleChartSize,
      expandRange: s.expandRange,
      setExpandRange: s.setExpandRange,
      heatMetric: s.heatMetric,
      setHeatMetric: s.setHeatMetric,
      heatMode: s.heatMode,
      setHeatMode: s.setHeatMode,
      detailOpen: s.detailOpen,
      toggleDetail: uh.toggleDetail,
      overlayOpen: (key) => uh.overlayAccessors[key][0](),
      setOverlayOpen: (key, next) => uh.overlayAccessors[key][1](next),
      wallsOpen: s.wallsOpen,
      setWallsOpen: s.setWallsOpen,
      deskOpen: s.deskOpen,
      setDeskOpen: s.setDeskOpen,
      moversOpen: s.moversOpen,
      setMoversOpen: s.setMoversOpen,
      planOpen: s.planOpen,
      setPlanOpen: s.setPlanOpen,
      chartFull: s.chartFull,
      setChartFull: s.setChartFull,
      ivOpen: s.ivOpen,
      setIvOpen: s.setIvOpen,
      gexOpen: s.gexOpen,
      setGexOpen: s.setGexOpen,
      gammaOpen: s.gammaOpen,
      setGammaOpen: s.setGammaOpen,
      visualsOpen: s.visualsOpen,
      setVisualsOpen: s.setVisualsOpen,
      oiExpand: s.oiExpand,
      setOiExpand: s.setOiExpand,
      heatExpand: s.heatExpand,
      setHeatExpand: s.setHeatExpand,
      flowExpand: s.flowExpand,
      setFlowExpand: s.setFlowExpand,
      pressureExpand: s.pressureExpand,
      setPressureExpand: s.setPressureExpand,
      flowChartExpand: s.flowChartExpand,
      setFlowChartExpand: s.setFlowChartExpand,
      deskDockTab: s.deskDockTab,
      setDeskDockTab: s.setDeskDockTab,
      openPlanReasons: uh.openPlanReasons,
      openAlertsDock: uh.openAlertsDock,
      openChartFull: uh.openChartFull,
      openVisuals: uh.openVisuals,
      openMovers: uh.openMovers,
      closeMovers: uh.closeMovers,
      openOiExpand: uh.openOiExpand,
      openSymbol: uh.openSymbol,
      closeTopModal: uh.closeTopModal,
    },
  };
  return store;
}

function isStoredArmingAlert(value: unknown): value is ArmedAlert {
  if (typeof value !== "object" || value === null) return false;
  const a = value as Record<string, unknown>;
  return (
    typeof a.id === "string" &&
    a.id !== "" &&
    typeof a.t === "number" &&
    Number.isFinite(a.t) &&
    typeof a.score === "number" &&
    Number.isFinite(a.score) &&
    typeof a.max === "number" &&
    Number.isFinite(a.max) &&
    Array.isArray(a.reasons) &&
    a.reasons.every((reason) => typeof reason === "string") &&
    (a.side === undefined || a.side === "up" || a.side === "down") &&
    (a.ignition === undefined || typeof a.ignition === "boolean") &&
    (a.spot === undefined || (typeof a.spot === "number" && Number.isFinite(a.spot)))
  );
}

function isStoredBlast(value: unknown): value is NiftyBlast {
  if (typeof value !== "object" || value === null) return false;
  const b = value as Record<string, unknown>;
  return (
    (b.kind === "spot" || b.kind === "oi" || b.kind === "volume") &&
    typeof b.t === "string" &&
    b.t !== "" &&
    (b.side === "CE" || b.side === "PE" || b.side === null) &&
    typeof b.delta === "number" &&
    Number.isFinite(b.delta) &&
    typeof b.label === "string" &&
    typeof b.detail === "string" &&
    (b.severity === "warning" || b.severity === "alert" || b.severity === "critical") &&
    (b.bias === "bull" || b.bias === "bear" || b.bias === "neutral")
  );
}

/** Restore a persisted trail. Corrupt/blocked storage starts empty, never throws. */
function loadStoredArmingTrail(key: string): ArmedAlert[] {
  try {
    if (typeof window === "undefined") return [];
    const raw = window.localStorage.getItem(key);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isStoredArmingAlert).slice(0, ARMING_TRAIL_MAX);
  } catch {
    return [];
  }
}

function loadStoredBlastTrail(key: string): NiftyBlast[] {
  try {
    if (typeof window === "undefined") return [];
    const raw = window.localStorage.getItem(key);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(isStoredBlast).slice(0, BLAST_TRAIL_MAX);
  } catch {
    return [];
  }
}

function saveStoredTrail(key: string, value: readonly unknown[], max: number): void {
  try {
    if (typeof window === "undefined") return;
    if (value.length === 0) {
      window.localStorage.removeItem(key);
      return;
    }
    window.localStorage.setItem(key, JSON.stringify(value.slice(0, max)));
  } catch {
    /* localStorage can be blocked */
  }
}

/**
 * Per-session persistence for the arming/blast trails (reload parity),
 * mirroring useNiftyOiAlerts' sessionRef discipline. Wired here rather than
 * in effectsReplay, which is at its 700-line structure budget. One effect
 * owns both halves: on a session-key change it captures that key's stored
 * trails and writes nothing synchronously (so it can never save the old
 * session's rows under the new key); on a same-session trail change it saves
 * under the current key, and an empty trail removes the key (which is how
 * clearArmingTrail/clearBlastTrail/Clear-all reach storage).
 */
function createTrailsPersistence(s: StoreState, d: StoreDerived): void {
  const { armingTrail, setArmingTrail, blastTrail, setBlastTrail } = s;
  const { alertsSessionKey } = d;
  // Null until the first run captures the initial session's rows.
  let trailsSessionRef: string | null = null;
  let trailsDisposed = false;
  onCleanup(() => {
    trailsDisposed = true;
  });

  // Rows appended since capture stay ahead of the stored rows; rows that
  // were merely carried over from the previous session (present at capture)
  // drop, so a key change never resurrects the old session's trail.
  const mergeLoadedTrail = <T,>(
    current: T[],
    atCapture: T[],
    loaded: T[],
    idOf: (row: T) => string,
    max: number,
  ): T[] => {
    const captureIds = new Set(atCapture.map(idOf));
    const extras = current.filter((row) => !captureIds.has(idOf(row)));
    const extraIds = new Set(extras.map(idOf));
    const merged = [...extras, ...loaded.filter((row) => !extraIds.has(idOf(row)))].slice(
      0,
      max,
    );
    const unchanged =
      merged.length === current.length &&
      merged.every((row, i) => idOf(row) === idOf(current[i]));
    return unchanged ? current : merged;
  };

  const applyLoadedTrails = (
    key: string,
    loadedArming: ArmedAlert[],
    loadedBlast: NiftyBlast[],
    armingAtCapture: ArmedAlert[],
    blastAtCapture: NiftyBlast[],
  ) => {
    if (trailsDisposed || trailsSessionRef !== key) return;
    const currentArming = untrack(armingTrail);
    const currentBlast = untrack(blastTrail);
    const nextArming = mergeLoadedTrail(
      currentArming,
      armingAtCapture,
      loadedArming,
      (row) => row.id,
      ARMING_TRAIL_MAX,
    );
    const nextBlast = mergeLoadedTrail(
      currentBlast,
      blastAtCapture,
      loadedBlast,
      (row) => `${row.kind}:${row.side ?? ""}:${row.t}`,
      BLAST_TRAIL_MAX,
    );
    if (nextArming === currentArming && nextBlast === currentBlast) return;
    batch(() => {
      if (nextArming !== currentArming) setArmingTrail(nextArming);
      if (nextBlast !== currentBlast) setBlastTrail(nextBlast);
    });
  };

  createEffect(() => {
    const key = alertsSessionKey();
    if (key !== trailsSessionRef) {
      trailsSessionRef = key;
      const loadedArming = loadStoredArmingTrail(armingTrailStorageKey(key));
      const loadedBlast = loadStoredBlastTrail(blastTrailStorageKey(key));
      const armingAtCapture = untrack(armingTrail);
      const blastAtCapture = untrack(blastTrail);
      // Apply after this flush: resetContext may clear the trails either
      // before or after this effect in the same flush, so applying the
      // loaded rows synchronously here could be wiped by its clear (and
      // the save below would then delete the new session's stored rows).
      // Capture now, apply in a microtask, and let the save branch re-save.
      queueMicrotask(() =>
        applyLoadedTrails(key, loadedArming, loadedBlast, armingAtCapture, blastAtCapture),
      );
      // Subscribe to the trails so later same-session changes (including
      // the microtask apply) take the save branch below.
      armingTrail();
      blastTrail();
      return;
    }
    saveStoredTrail(armingTrailStorageKey(key), armingTrail(), ARMING_TRAIL_MAX);
    saveStoredTrail(blastTrailStorageKey(key), blastTrail(), BLAST_TRAIL_MAX);
  });
}

function buildNiftyReportStore(options: NiftyReportStoreOptions): {
  store: NiftyReportStore;
  start: () => void;
} {
  const state = createStoreState(options);
  const derived = createDerived(state);
  const reportHandlers = createReportHandlers(state);
  const uiHandlers = createUiHandlers(state, derived);
  const store = buildStoreObject(state, derived, reportHandlers, uiHandlers);
  const start = () => {
    if (state.mut.started) return;
    state.mut.started = true;
    createEffectsCore(state, derived, reportHandlers, uiHandlers);
    createTrailsPersistence(state, derived);
    createEffectsReplay(state, derived, reportHandlers);
  };
  return { store, start };
}

const storeStarters = new WeakMap<NiftyReportStore, () => void>();

export function createNiftyReportStore(options: NiftyReportStoreOptions = {}): NiftyReportStore {
  const built = buildNiftyReportStore(options);
  storeStarters.set(built.store, built.start);
  return built.store;
}

export function startNiftyReportEffects(store: NiftyReportStore): void {
  const start = storeStarters.get(store);
  if (!start) {
    throw new Error(
      "startNiftyReportEffects requires a store created by createNiftyReportStore",
    );
  }
  start();
}
