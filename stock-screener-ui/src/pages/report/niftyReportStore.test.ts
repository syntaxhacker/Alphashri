import { createRoot, createSignal } from "solid-js";
import { beforeEach, describe, expect, test, vi } from "vitest";

import type { NiftyReplayMeta } from "@/api/reportNifty";
import type { NiftyReport } from "@/types/niftyReport";
import { REPLAY_STUB_REPORT } from "./niftyReplay";
import { scorePreMove, scorePreMoveDown } from "./niftyPreMove";
import {
  BREADTH_POLL_MS,
  CHAIN10S_POLL_MS,
  PREMOVE_ALERT_COOLDOWN_MS,
  PREMOVE_FLIP_WINDOW_MS,
  BLAST_TRAIL_MAX,
  REPLAY_PLAY_MS,
  SESSION_CLOSE_POLL_MS,
} from "./niftyReportStore.types";

const { showErrorMock } = vi.hoisted(() => ({ showErrorMock: vi.fn() }));
vi.mock("@/ui/notifications", () => ({ showError: showErrorMock }));

const { flashAlertTitleMock, playAlertSoundMock } = vi.hoisted(() => ({
  flashAlertTitleMock: vi.fn(),
  playAlertSoundMock: vi.fn(),
}));
vi.mock("./alertSound", () => ({
  alertsMuted: vi.fn(() => false),
  flashAlertTitle: flashAlertTitleMock,
  playAlertSound: playAlertSoundMock,
  setAlertsMuted: vi.fn(),
  unlockAlertAudio: vi.fn(),
}));

vi.mock(import("@/utils/marketClock"), async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    isDerivativesOpenIst: vi.fn(() => true),
  };
});

vi.mock("@/api/holidays_api", () => ({
  fetchHolidayCheck: vi.fn().mockResolvedValue({ is_holiday: false }),
}));

vi.mock("@/api/paperTrading", () => ({
  fetchPositions: vi.fn().mockResolvedValue([]),
}));

const { streamErrorControl } = vi.hoisted(() => ({
  streamErrorControl: {
    get: null as (() => string | null) | null,
    set: null as ((value: string | null) => void) | null,
  },
}));

vi.mock("./niftyStreamSolid", () => ({
  useNiftyReportStream: () => ({
    report: () => null,
    tape: () => null,
    sensex: () => null,
    connected: () => false,
    error: () => streamErrorControl.get?.() ?? null,
  }),
  useNiftyBurstStream: () => undefined,
  useNiftySpotTick: () => () => null,
}));

// Every pre-move evaluation reads armed so the spell trigger can be driven
// purely by flipping the session mode / mocked scores.
const armedScore = {
  score: 7,
  max: 11,
  state: "armed" as const,
  components: [],
  reasons: ["puts sold", "pressure up"],
};
const quietDownScore = {
  score: 0,
  max: 11,
  state: "quiet" as const,
  components: [],
  reasons: [] as string[],
};
const downArmedScore = {
  score: 8,
  max: 11,
  state: "armed" as const,
  components: [],
  reasons: ["puts bought", "puts bid"],
};
const quietUpScore = { ...armedScore, state: "quiet" as const, reasons: [] as string[] };

vi.mock("./niftyPreMove", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./niftyPreMove")>();
  return {
    ...actual,
    scorePreMove: vi.fn(() => armedScore),
    scorePreMoveDown: vi.fn(() => quietDownScore),
  };
});

vi.mock("@/api/reportNifty", () => ({
  fetchLiveNifty: vi.fn(),
  fetchLiveSensex: vi.fn().mockResolvedValue(null),
  fetchNiftyByDate: vi.fn(),
  fetchNiftyExpiries: vi.fn(),
  fetchNiftyReplay: vi.fn().mockResolvedValue(null),
  fetchNiftyReplayMeta: vi.fn().mockResolvedValue(null),
  fetchNiftyReplayFrame: vi.fn().mockResolvedValue(null),
  fetchNiftyReplayDates: vi.fn().mockResolvedValue([]),
  fetchNiftyTape: vi.fn().mockResolvedValue(null),
  fetchNiftyBursts: vi.fn().mockResolvedValue([]),
  fetchBreadth: vi.fn().mockResolvedValue(null),
  fetchChain10sSummary: vi.fn().mockResolvedValue([]),
  fetchNiftyBlasts: vi.fn().mockResolvedValue([]),
  fetchSpotBlasts: vi.fn().mockResolvedValue([]),
  fetchOptionsLive: vi.fn().mockResolvedValue(null),
  fetchOptionsLiveCandles: vi.fn().mockResolvedValue({ intraday: [] }),
  fetchOptionsTape: vi.fn().mockResolvedValue(null),
  fetchOptionsBursts: vi.fn().mockResolvedValue([]),
  fetchOptionsChain10s: vi.fn().mockResolvedValue([]),
  fetchOptionsBlasts: vi.fn().mockResolvedValue([]),
  fetchOptionsReplay: vi.fn().mockResolvedValue(null),
  fetchOptionsReplayDates: vi.fn().mockResolvedValue([]),
  fetchOptionsReplayFrame: vi.fn().mockResolvedValue(null),
  fetchOptionsReplayMeta: vi.fn().mockResolvedValue(null),
  fetchOptionsSnapshot: vi.fn().mockResolvedValue(null),
  fetchOptionsExpiries: vi.fn().mockResolvedValue([]),
  fetchOptionsWalls: vi.fn().mockResolvedValue(null),
  snapshotNifty: vi.fn(),
}));

import * as api from "@/api/reportNifty";
import * as marketClock from "@/utils/marketClock";
import {
  armingTrailStorageKey,
  blastTrailStorageKey,
} from "./niftyReportStore.effectsReplay";
import {
  createNiftyReportStore,
  GENERIC_POLL_MS,
  startNiftyReportEffects,
} from "./niftyReportStore";
import type { NiftyReportStore } from "./niftyReportStore";

function liveReport(): NiftyReport {
  return {
    mode: "live",
    date: "2026-11-20",
    expiry: "2026-11-27",
    spot: 24_512.4,
    pcrOi: 1.02,
    pcrVol: 0.94,
    maxPain: 24_500,
    walls: { calls: [], puts: [] },
    strikes: [],
    timeline: [],
    intraday: [],
    candles: [],
    market: { is_open: true },
  } as unknown as NiftyReport;
}

function build(): { store: NiftyReportStore; dispose: () => void } {
  let store!: NiftyReportStore;
  let dispose!: () => void;
  createRoot((disposeRoot) => {
    dispose = disposeRoot;
    store = createNiftyReportStore();
    startNiftyReportEffects(store);
  });
  return { store, dispose };
}

const [mockStreamError, setMockStreamError] = createSignal<string | null>(null);
streamErrorControl.get = mockStreamError;
streamErrorControl.set = setMockStreamError;

beforeEach(() => {
  window.localStorage.clear();
  streamErrorControl.set?.(null);
  vi.clearAllMocks();
  showErrorMock.mockClear();
  vi.mocked(api.fetchLiveSensex).mockResolvedValue(
    null as unknown as Awaited<ReturnType<typeof api.fetchLiveSensex>>,
  );
  vi.mocked(api.fetchNiftyExpiries).mockResolvedValue([
    { date: "2026-11-27" },
    { date: "2026-12-04" },
  ] as Awaited<ReturnType<typeof api.fetchNiftyExpiries>>);
  vi.mocked(api.fetchLiveNifty).mockResolvedValue(liveReport());
  vi.mocked(api.fetchNiftyReplayDates).mockResolvedValue([]);
  vi.mocked(api.fetchNiftyBursts).mockResolvedValue([]);
  vi.mocked(api.fetchNiftyTape).mockResolvedValue(
    null as unknown as Awaited<ReturnType<typeof api.fetchNiftyTape>>,
  );
});

describe("createNiftyReportStore", () => {
  test("builds inside a root and exposes the selection surface", () => {
    const { store, dispose } = build();

    expect(store.data.report()).toBeNull();
    expect(store.data.loading()).toBe(false);
    expect(store.data.error()).toBeNull();
    expect(store.data.snapshotting()).toBe(false);
    expect(store.data.freshness.marketClosed()).toBe(false);
    expect(store.data.freshness.isStale()).toBe(false);
    expect(store.data.metrics()).toBeNull();
    expect(store.data.atmStrike()).toBeNull();
    expect(store.data.tapeRows()).toEqual([]);
    expect(store.walls.data()).toBeNull();

    expect(store.selection.symbol()).toBe("NIFTY");
    expect(store.selection.index()).toBe("nifty");
    expect(store.selection.mode()).toBe("live");
    expect(store.selection.expiry()).toBe("nearest");
    expect(store.selection.date()).toBe("");
    expect(store.selection.historyDates()).toEqual([]);
    expect(store.selection.hasRecordedHistory()).toBe(true);
    expect(store.selection.contextKey()).toBe("live:nearest");

    store.selection.setDate("2026-11-20");
    store.selection.setMode("eod");
    expect(store.selection.date()).toBe("2026-11-20");
    expect(store.selection.mode()).toBe("eod");
    expect(store.selection.contextKey()).toBe("eod:2026-11-20");

    store.selection.setExpiry("2026-12-04");
    expect(store.selection.expiry()).toBe("2026-12-04");
    expect(store.selection.expiryData()[0]).toEqual({ value: "nearest", label: "Nearest expiry" });

    store.selection.handleIndexChange("sensex");
    expect(store.selection.index()).toBe("sensex");
    expect(store.ui.view()).toBe("chart");

    store.ui.setView("depth");
    expect(store.ui.view()).toBe("depth");

    expect(store.ui.deskMode()).toBe("desk");
    store.ui.toggleDeskMode();
    expect(store.ui.deskMode()).toBe("desk");
    expect(store.ui.isDesk()).toBe(true);
    store.ui.handleDeskChange("research");
    expect(store.ui.deskMode()).toBe("desk");

    store.ui.setChartTf("5m");
    store.ui.handleChartTf("15m");
    expect(store.ui.chartTf()).toBe("15m");

    store.ui.setSideTab("heatmap");
    expect(store.ui.sideTab()).toBe("heatmap");

    store.ui.openPlanReasons();
    expect(store.ui.planOpen()).toBe(true);
    store.ui.closeTopModal();
    expect(store.ui.planOpen()).toBe(false);

    store.ui.openMovers();
    expect(store.ui.overlayOpen("movers")).toBe(true);
    store.ui.closeMovers();
    expect(store.ui.moversOpen()).toBe(false);

    store.alerts.toggleCriticalOnly();
    expect(store.alerts.criticalOnly()).toBe(true);

    expect(store.replay.replay()).toBeNull();
    store.replay.scrub(4);
    expect(store.replay.index()).toBe(0);
    expect(store.replay.frameT()).toBeNull();
    expect(store.replay.coverage()).toBeNull();
    expect(store.replay.holes()).toBe(0);

    dispose();
  });

  test("alerts sessionKey dates live mode by the IST wall clock and leaves EOD keyed by the selected date", () => {
    const { store, dispose } = build();
    const istDate = (ms: number) =>
      new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(new Date(ms));
    const todayIst = istDate(Date.now());

    expect(store.alerts.sessionKey()).toBe(`NIFTY:live:${todayIst}:nearest`);

    const nowSpy = vi.spyOn(Date, "now");
    try {
      const tomorrowMs = Date.parse(`${todayIst}T12:00:00+05:30`) + 86_400_000;
      nowSpy.mockReturnValue(tomorrowMs);
      store.data.freshness.touchNow();
      expect(store.alerts.sessionKey()).toBe(`NIFTY:live:${istDate(tomorrowMs)}:nearest`);
    } finally {
      nowSpy.mockRestore();
    }

    store.selection.setDate("2026-11-20");
    store.selection.setMode("eod");
    expect(store.alerts.sessionKey()).toBe("NIFTY:eod:2026-11-20");

    dispose();
  });

  test("mocked expiries and report populate expiryOptions and data.report", async () => {
    const { store, dispose } = build();

    await vi.waitFor(() => {
      expect(store.selection.expiryOptions()).toEqual(["2026-11-27", "2026-12-04"]);
    });

    expect(store.selection.expiryData()).toEqual([
      { value: "nearest", label: "Nearest expiry" },
      { value: "2026-11-27", label: "2026-11-27" },
      { value: "2026-12-04", label: "2026-12-04" },
    ]);

    await vi.waitFor(() => {
      expect(store.data.report()).not.toBeNull();
    });

    expect(store.data.booted()).toBe(true);
    expect(store.selection.mode()).toBe("live");
    expect(store.data.report()?.spot).toBe(24_512.4);
    expect(store.data.loading()).toBe(false);
    expect(store.data.error()).toBeNull();
    expect(store.data.metrics()).not.toBeNull();
    expect(api.fetchLiveNifty).toHaveBeenCalledTimes(1);

    dispose();
  });

  test("stream handle error mirrors into data.streamError and clears on hook clear, handle swap to null, and dispose", async () => {
    const { store, dispose } = build();
    expect(store.data.streamError()).toBeNull();

    // Booted first so the live NIFTY stream handle exists for the bridge.
    await vi.waitFor(() => {
      expect(store.data.booted()).toBe(true);
    });

    streamErrorControl.set?.("websocket closed by server (1008: policy violation)");
    await vi.waitFor(() => {
      expect(store.data.streamError()).toBe("websocket closed by server (1008: policy violation)");
    });

    streamErrorControl.set?.(null);
    await vi.waitFor(() => {
      expect(store.data.streamError()).toBeNull();
    });

    // Re-arm, then swap the handle to null via mode switch while the hook
    // error is still set: the bridge reads handle?.error() ?? null, so the
    // mirror must clear even though the hook value never changed.
    streamErrorControl.set?.("websocket closed by server (1008: policy violation)");
    await vi.waitFor(() => {
      expect(store.data.streamError()).toBe("websocket closed by server (1008: policy violation)");
    });

    store.selection.setMode("eod");
    await vi.waitFor(() => {
      expect(store.data.streamError()).toBeNull();
    });
    expect(streamErrorControl.get?.()).toBe("websocket closed by server (1008: policy violation)");

    // Returning to live recreates the handle and re-mirrors; dispose then
    // clears the mirror through the bridge's onCleanup.
    store.selection.setMode("live");
    await vi.waitFor(() => {
      expect(store.data.streamError()).toBe("websocket closed by server (1008: policy violation)");
    });

    dispose();
    expect(store.data.streamError()).toBeNull();
    streamErrorControl.set?.(null);
  });

  test("live Upstox auth failure falls back to EOD with one actionable toast", async () => {
    vi.mocked(api.fetchLiveNifty).mockRejectedValue(
      new Error(
        "Upstox access token not configured. Go to Settings to connect your Upstox account.",
      ),
    );
    vi.mocked(api.fetchNiftyReplayDates).mockResolvedValue(["2026-11-19"]);
    vi.mocked(api.fetchNiftyByDate).mockResolvedValue(liveReport());

    const { store, dispose } = build();

    await vi.waitFor(() => {
      expect(store.selection.mode()).toBe("eod");
    });

    expect(store.selection.date()).toBe("2026-11-19");
    expect(showErrorMock).toHaveBeenCalledTimes(1);
    expect(String(showErrorMock.mock.calls[0]?.[1])).toContain(
      "Set UPSTOX_ANALYTICS_TOKEN in the environment to resume live data.",
    );
    expect(store.data.error()).toBeNull();

    dispose();
  });

  test("switching symbol clears the previous report and forces live", async () => {
    const { store, dispose } = build();

    await vi.waitFor(() => {
      expect(store.data.report()).not.toBeNull();
    });

    store.selection.setMode("eod");
    store.selection.setDate("2026-11-14");
    store.selection.handleSymbolChange("SENSEX");

    expect(store.selection.symbol()).toBe("SENSEX");
    expect(store.selection.mode()).toBe("live");
    expect(store.selection.date()).toBe("");
    expect(store.selection.expiry()).toBe("nearest");
    expect(store.selection.index()).toBe("nifty");
    expect(store.data.report()).toBeNull();

    dispose();
  });

  test("entering EOD with no chosen date defaults to today IST; a chosen date is preserved", async () => {
    vi.mocked(api.fetchNiftyByDate).mockResolvedValue(liveReport());
    const { store, dispose } = build();
    await vi.waitFor(() => {
      expect(store.data.report()).not.toBeNull();
    });
    const todayIst = new Intl.DateTimeFormat("en-CA", {
      timeZone: "Asia/Kolkata",
    }).format(new Date());

    expect(store.selection.date()).toBe("");
    store.selection.handleModeChange("eod");
    expect(store.selection.mode()).toBe("eod");
    expect(store.selection.date()).toBe(todayIst);

    store.selection.setDate("2026-11-14");
    store.selection.handleModeChange("live");
    store.selection.handleModeChange("eod");
    expect(store.selection.date()).toBe("2026-11-14");

    dispose();
  });

  test("session close keeps a user-chosen EOD date instead of jumping to the newest day", async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(api.fetchNiftyByDate).mockResolvedValue(liveReport());
      vi.mocked(api.fetchNiftyReplayDates).mockResolvedValue(["2026-12-18"]);
      const { store, dispose } = build();
      await vi.advanceTimersByTimeAsync(0);
      expect(store.data.booted()).toBe(true);

      store.selection.setMode("eod");
      store.selection.setDate("2026-11-14");
      await vi.advanceTimersByTimeAsync(0);

      // The session closes while the user is studying an older day.
      vi.mocked(marketClock.isDerivativesOpenIst).mockReturnValue(false);
      vi.mocked(api.fetchNiftyReplayDates).mockClear();
      await vi.advanceTimersByTimeAsync(SESSION_CLOSE_POLL_MS);

      expect(store.selection.mode()).toBe("eod");
      expect(store.selection.date()).toBe("2026-11-14");
      expect(api.fetchNiftyReplayDates).not.toHaveBeenCalled();
      dispose();
    } finally {
      vi.mocked(marketClock.isDerivativesOpenIst).mockReturnValue(true);
      vi.useRealTimers();
    }
  });

  test("session close in live with no date falls back to the newest recorded day", async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(api.fetchNiftyReplayDates).mockResolvedValue(["2026-12-18"]);
      const { store, dispose } = build();
      await vi.advanceTimersByTimeAsync(0);
      expect(store.selection.mode()).toBe("live");
      expect(store.selection.date()).toBe("");

      vi.mocked(marketClock.isDerivativesOpenIst).mockReturnValue(false);
      await vi.advanceTimersByTimeAsync(SESSION_CLOSE_POLL_MS);

      expect(store.selection.mode()).toBe("eod");
      expect(store.selection.date()).toBe("2026-12-18");
      dispose();
    } finally {
      vi.mocked(marketClock.isDerivativesOpenIst).mockReturnValue(true);
      vi.useRealTimers();
    }
  });

  test("session close survives a failing dates probe", async () => {
    vi.useFakeTimers();
    try {
      const { store, dispose } = build();
      await vi.advanceTimersByTimeAsync(0);

      vi.mocked(marketClock.isDerivativesOpenIst).mockReturnValue(false);
      vi.mocked(api.fetchNiftyReplayDates).mockRejectedValue(new Error("dates down"));
      await vi.advanceTimersByTimeAsync(SESSION_CLOSE_POLL_MS);
      await vi.advanceTimersByTimeAsync(0);

      expect(store.selection.mode()).toBe("live");
      expect(store.selection.date()).toBe("");
      dispose();
    } finally {
      vi.mocked(marketClock.isDerivativesOpenIst).mockReturnValue(true);
      vi.useRealTimers();
    }
  });

  test("report pollers: request counts per minute", async () => {
    vi.useFakeTimers();
    try {
      const { store, dispose } = build();
      await vi.advanceTimersByTimeAsync(0);
      expect(store.data.booted()).toBe(true);
      const pollers = {
        blasts: vi.mocked(api.fetchNiftyBlasts),
        breadth: vi.mocked(api.fetchBreadth),
        chain10s: vi.mocked(api.fetchChain10sSummary),
        liveNifty: vi.mocked(api.fetchLiveNifty),
        replayDates: vi.mocked(api.fetchNiftyReplayDates),
      };
      const before = Object.fromEntries(
        Object.entries(pollers).map(([name, mock]) => [name, mock.mock.calls.length]),
      );
      await vi.advanceTimersByTimeAsync(60_000);
      const perMinute = Object.fromEntries(
        Object.entries(pollers).map(([name, mock]) => [
          name,
          mock.mock.calls.length - (before[name] ?? 0),
        ]),
      );
      // Before FE-02 the blast feed polled every 3s (20/min) and the badge
      // clock ran at a fixed 1 Hz (60 Date.now reads/min, probed in
      // NiftyDataFreshness.test.tsx). The other loops already ran at their
      // current cadence; the 15s generic poll is documented as intentional.
      const beforePerMinute = { blasts: 20, breadth: 1, chain10s: 6, liveNifty: 0, replayDates: 0 };
      const afterPerMinute = { blasts: 12, breadth: 1, chain10s: 6, liveNifty: 0, replayDates: 0 };
      const total = (counts: Record<string, number>) =>
        Object.values(counts).reduce((sum, n) => sum + n, 0);
      expect(perMinute).toEqual(afterPerMinute);
      expect(total(perMinute)).toBeLessThan(total(beforePerMinute));
      dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  test("hidden tab: report pollers issue no requests", async () => {
    vi.useFakeTimers();
    try {
      const { store, dispose } = build();
      await vi.advanceTimersByTimeAsync(0);
      expect(store.data.booted()).toBe(true);
      const pollers = {
        blasts: vi.mocked(api.fetchNiftyBlasts),
        breadth: vi.mocked(api.fetchBreadth),
        chain10s: vi.mocked(api.fetchChain10sSummary),
        liveNifty: vi.mocked(api.fetchLiveNifty),
        replayDates: vi.mocked(api.fetchNiftyReplayDates),
      };
      const before = Object.fromEntries(
        Object.entries(pollers).map(([name, mock]) => [name, mock.mock.calls.length]),
      );
      Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
      document.dispatchEvent(new Event("visibilitychange"));
      // Two minutes covers the 60s breadth tick and the 30s session-close
      // ticks as well as the 5s/10s loops.
      await vi.advanceTimersByTimeAsync(2 * BREADTH_POLL_MS);
      const whileHidden = Object.fromEntries(
        Object.entries(pollers).map(([name, mock]) => [
          name,
          mock.mock.calls.length - (before[name] ?? 0),
        ]),
      );
      expect(whileHidden).toEqual({
        blasts: 0,
        breadth: 0,
        chain10s: 0,
        liveNifty: 0,
        replayDates: 0,
      });
      dispose();
    } finally {
      delete (document as { hidden?: boolean }).hidden;
      vi.useRealTimers();
    }
  });

  test("hidden tab: generic poll and burst loop issue no requests", async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(api.fetchOptionsLive).mockResolvedValue(liveReport());
      vi.mocked(api.fetchOptionsTape).mockResolvedValue(
        null as unknown as Awaited<ReturnType<typeof api.fetchOptionsTape>>,
      );
      vi.mocked(api.fetchOptionsBursts).mockResolvedValue([]);
      vi.mocked(api.fetchOptionsChain10s).mockResolvedValue([]);
      vi.mocked(api.fetchOptionsReplayDates).mockResolvedValue([]);
      vi.mocked(api.fetchOptionsExpiries).mockResolvedValue([]);

      const { store, dispose } = build();
      store.selection.handleSymbolChange("SENSEX");
      await vi.advanceTimersByTimeAsync(0);
      expect(api.fetchOptionsLive).toHaveBeenCalledTimes(1);

      const pollers = {
        live: vi.mocked(api.fetchOptionsLive),
        tape: vi.mocked(api.fetchOptionsTape),
        bursts: vi.mocked(api.fetchOptionsBursts),
        chain10s: vi.mocked(api.fetchOptionsChain10s),
        breadth: vi.mocked(api.fetchBreadth),
      };
      const before = Object.fromEntries(
        Object.entries(pollers).map(([name, mock]) => [name, mock.mock.calls.length]),
      );
      Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
      document.dispatchEvent(new Event("visibilitychange"));
      // 30s: two 15s generic ticks and one 30s burst tick would have fired.
      await vi.advanceTimersByTimeAsync(GENERIC_POLL_MS * 2);
      const whileHidden = Object.fromEntries(
        Object.entries(pollers).map(([name, mock]) => [
          name,
          mock.mock.calls.length - (before[name] ?? 0),
        ]),
      );
      expect(whileHidden).toEqual({ live: 0, tape: 0, bursts: 0, chain10s: 0, breadth: 0 });
      dispose();
    } finally {
      delete (document as { hidden?: boolean }).hidden;
      vi.useRealTimers();
    }
  });

  test("200-empty tape settles as the quiet no-tape state (no error, no rows)", async () => {
    vi.mocked(api.fetchNiftyTape).mockResolvedValue({
      date: "2026-11-20",
      interval_sec: 60,
      rows: [],
      available: false,
      is_trading_day: false,
    } as unknown as Awaited<ReturnType<typeof api.fetchNiftyTape>>);
    const { store, dispose } = build();
    await vi.waitFor(() => {
      expect(store.data.report()).not.toBeNull();
    });
    await vi.waitFor(() => {
      expect(store.data.tape()?.available).toBe(false);
    });
    expect(store.data.tape()?.rows).toEqual([]);
    expect(store.data.tapeRows()).toEqual([]);
    expect(store.data.error()).toBeNull();
    dispose();
  });

  test("switching symbol starts and keeps one generic live load", async () => {
    const { store, dispose } = build();

    await vi.waitFor(() => {
      expect(store.data.report()).not.toBeNull();
    });

    vi.mocked(api.fetchOptionsLive).mockResolvedValue(liveReport());
    store.selection.handleSymbolChange("SENSEX");

    await vi.waitFor(() => {
      expect(api.fetchOptionsLive).toHaveBeenCalled();
    });
    expect(vi.mocked(api.fetchOptionsLive).mock.calls.at(-1)?.[0]).toBe("SENSEX");

    await vi.waitFor(() => {
      expect(store.data.report()).not.toBeNull();
    });

    dispose();
  });

  test("refresh re-runs the one-shot load", async () => {
    const { store, dispose } = build();

    await vi.waitFor(() => {
      expect(store.data.report()).not.toBeNull();
    });

    store.data.refresh();

    await vi.waitFor(() => {
      expect(api.fetchLiveNifty).toHaveBeenCalledTimes(2);
    });

    dispose();
  });

  test("setup TREND gate reads the backend strength EMAs from the report", async () => {
    const tapeRows = Array.from({ length: 31 }, (_, i) => ({
      t: `2026-11-20T09:${String(15 + i).padStart(2, "0")}:00+05:30`,
      spot: 24_400,
      call_doi: 0,
      put_doi: 0,
      net: 0,
      net_pct: 0,
      call_tick: 0,
      put_tick: 0,
      pcr_vol: 0,
      pcr_oi: 0,
      pcr_doi: 0,
      spot_flip: null,
      max_pain: 24_500,
      flip: 0,
      walls: { call: 24_600, put: 24_300 },
    }));
    vi.mocked(api.fetchNiftyTape).mockResolvedValue({
      date: "2026-11-20",
      interval_sec: 60,
      rows: tapeRows,
    } as unknown as Awaited<ReturnType<typeof api.fetchNiftyTape>>);
    vi.mocked(api.fetchLiveNifty).mockResolvedValue({
      ...liveReport(),
      strength: {
        verdict: "strong" as const,
        score: 80,
        ema9: 24_520,
        ema20: 24_500,
        ema50: 24_400,
        rsi: 60,
        pos_in_range: 0.8,
      },
    } as NiftyReport);

    const { store, dispose } = build();
    await vi.waitFor(() => {
      expect(store.data.report()).not.toBeNull();
    });
    const trend = () => store.data.setup().gates.find((gate) => gate.key === "TREND");
    expect(trend()?.pass).toBe(true);
    dispose();

    // Without the backend strength block the gate stays unknown (no local EMA).
    vi.mocked(api.fetchLiveNifty).mockResolvedValue(liveReport());
    const second = build();
    await vi.waitFor(() => {
      expect(second.store.data.report()).not.toBeNull();
    });
    expect(second.store.data.setup().gates.find((gate) => gate.key === "TREND")?.pass).toBe(false);
    second.dispose();
  });

  test("changing chartTf refetches the report at the new timeframe", async () => {
    const { store, dispose } = build();

    await vi.waitFor(() => {
      expect(store.data.report()).not.toBeNull();
    });
    expect(api.fetchLiveNifty).toHaveBeenCalledTimes(1);
    expect(vi.mocked(api.fetchLiveNifty).mock.calls.at(-1)?.[2]).toBe("1m");

    store.ui.setChartTf("5m");

    await vi.waitFor(() => {
      expect(api.fetchLiveNifty).toHaveBeenCalledTimes(2);
    });
    expect(vi.mocked(api.fetchLiveNifty).mock.calls.at(-1)?.[2]).toBe("5m");

    dispose();
  });

  test("changing chartTf while a load is in flight aborts it and reloads at the new timeframe", async () => {
    let resolveFirst!: (value: NiftyReport) => void;
    const firstPending = new Promise<NiftyReport>((resolve) => {
      resolveFirst = resolve;
    });
    vi.mocked(api.fetchLiveNifty).mockReturnValueOnce(firstPending);

    const { store, dispose } = build();

    await vi.waitFor(() => {
      expect(api.fetchLiveNifty).toHaveBeenCalledTimes(1);
    });
    expect(vi.mocked(api.fetchLiveNifty).mock.calls[0]?.[2]).toBe("1m");
    expect(store.data.loading()).toBe(true);

    // The first 1m request is still pending: the 5m change must not be
    // dropped on the in-flight latch, or the 1m response paints as "5m".
    store.ui.handleChartTf("5m");

    await vi.waitFor(() => {
      expect(api.fetchLiveNifty).toHaveBeenCalledTimes(2);
    });
    expect(vi.mocked(api.fetchLiveNifty).mock.calls[1]?.[2]).toBe("5m");

    // The second (5m) load is the one allowed to paint.
    await vi.waitFor(() => {
      expect(store.data.report()).not.toBeNull();
    });
    const painted = store.data.report();

    // The stale 1m response resolves late: it must be discarded.
    resolveFirst({ ...liveReport(), spot: 11_111.1 });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(store.data.report()).toBe(painted);
    expect(store.data.report()?.spot).not.toBe(11_111.1);

    dispose();
  });

  test("generic EOD load threads chartTf into fetchOptionsSnapshot", async () => {
    vi.mocked(api.fetchOptionsLive).mockResolvedValue(liveReport());
    vi.mocked(api.fetchOptionsSnapshot).mockResolvedValue(liveReport());

    const { store, dispose } = build();
    await vi.waitFor(() => {
      expect(store.data.report()).not.toBeNull();
    });

    store.ui.setChartTf("15m");
    store.selection.handleSymbolChange("SENSEX");
    store.selection.setDate("2026-11-20");
    store.selection.setMode("eod");

    await vi.waitFor(() => {
      expect(api.fetchOptionsSnapshot).toHaveBeenCalled();
    });
    const call = vi.mocked(api.fetchOptionsSnapshot).mock.calls.at(-1);
    expect(call?.[0]).toBe("SENSEX");
    expect(call?.[1]).toBe("2026-11-20");
    expect(call?.[3]).toBe("15m");

    dispose();
  });

  test("NIFTY EOD no-snapshot (200-empty resolves null) settles quiet with no error and learns last dates", async () => {
    const { store, dispose } = build();
    await vi.waitFor(() => {
      expect(store.data.report()).not.toBeNull();
    });
    // The 200-empty `available: false` envelope resolves null (mirrors the
    // tape/walls null mapping): no throw, no HTTP error, quiet settle.
    vi.mocked(api.fetchNiftyByDate).mockResolvedValue(null);
    vi.mocked(api.fetchNiftyReplayDates).mockResolvedValue(["2026-12-11"]);

    store.selection.setMode("eod");
    store.selection.setDate("2026-12-12");
    // The mode/date-change auto-load can lose its race with the context
    // reset (the E2E suite re-runs Refresh for the same reason); refresh
    // deterministically re-runs the one-shot load for the chosen date.
    store.data.refresh();

    await vi.waitFor(() => {
      expect(api.fetchNiftyByDate).toHaveBeenCalled();
    });
    await vi.waitFor(() => {
      expect(store.selection.historyDates()).toEqual(["2026-12-11"]);
    });
    expect(store.data.report()).toBeNull();
    expect(store.data.error()).toBeNull();
    expect(store.data.loading()).toBe(false);

    dispose();
  });

  test("NIFTY EOD genuine fetch failure still sets the load error", async () => {
    const { store, dispose } = build();
    await vi.waitFor(() => {
      expect(store.data.report()).not.toBeNull();
    });
    vi.mocked(api.fetchNiftyByDate).mockRejectedValue(new Error("boom: upstream 500"));

    store.selection.setMode("eod");
    store.selection.setDate("2026-12-11");
    store.data.refresh();

    await vi.waitFor(() => {
      expect(store.data.error()).toBe("boom: upstream 500");
    });
    expect(store.data.report()).toBeNull();

    dispose();
  });

  test("generic EOD no-snapshot settles quiet; a genuine snapshot failure sets the error", async () => {
    const noSnapshot = new Error("2026-12-12 was not a trading day — no snapshot recorded.");
    Object.assign(noSnapshot, { status: 404, code: "no_snapshot", date: "2026-12-12" });
    vi.mocked(api.fetchOptionsLive).mockResolvedValue(liveReport());
    vi.mocked(api.fetchOptionsReplayDates).mockResolvedValue([]);

    const { store, dispose } = build();
    await vi.waitFor(() => {
      expect(store.data.report()).not.toBeNull();
    });

    store.selection.handleSymbolChange("SENSEX");
    await vi.waitFor(() => {
      expect(store.data.report()).not.toBeNull();
    });
    vi.mocked(api.fetchOptionsSnapshot).mockRejectedValue(noSnapshot);
    vi.mocked(api.fetchOptionsReplayDates).mockResolvedValue(["2026-12-11"]);
    store.selection.setDate("2026-12-12");
    store.selection.setMode("eod");

    await vi.waitFor(() => {
      expect(api.fetchOptionsSnapshot).toHaveBeenCalled();
    });
    // The mode-switch poll cleanup can abort the first EOD load (the same
    // race the E2E suite works around by clicking Refresh); re-run once the
    // first attempt has finished so the settle path is what is asserted.
    await vi.waitFor(() => {
      expect(store.data.loading()).toBe(false);
    });
    store.data.refresh();
    await vi.waitFor(() => {
      expect(store.selection.historyDates()).toEqual(["2026-12-11"]);
    });
    expect(store.data.report()).toBeNull();
    expect(store.data.error()).toBeNull();

    vi.mocked(api.fetchOptionsSnapshot).mockRejectedValue(new Error("boom: upstream 500"));
    store.data.refresh();
    await vi.waitFor(() => {
      expect(store.data.error()).toBe("boom: upstream 500");
    });

    dispose();
  });

  test("manual snapshot threads chartTf into snapshotNifty", async () => {
    vi.mocked(api.snapshotNifty).mockResolvedValue(liveReport());

    const { store, dispose } = build();
    await vi.waitFor(() => {
      expect(store.data.report()).not.toBeNull();
    });

    store.ui.setChartTf("5m");
    await vi.waitFor(() => {
      expect(vi.mocked(api.fetchLiveNifty).mock.calls.at(-1)?.[2]).toBe("5m");
    });

    await store.data.snapshot();

    expect(api.snapshotNifty).toHaveBeenCalledTimes(1);
    const call = vi.mocked(api.snapshotNifty).mock.calls.at(-1);
    expect(call?.[0]).toBeUndefined();
    expect(call?.[1]).toBeUndefined();
    expect(call?.[2]).toBe("5m");

    dispose();
  });

  test("generic poll sends chartTf and preserves emas from the previous report", async () => {
    vi.useFakeTimers();
    try {
      const emas = [
        { period: 9, data: [100.2] },
        { period: 20, data: [99.8] },
      ];
      const withEmas = {
        ...liveReport(),
        intraday: [
          {
            time: "2026-11-19T09:15:00+05:30",
            open: 100,
            high: 101,
            low: 99,
            close: 100.5,
          },
        ],
        emas,
      } as NiftyReport;
      vi.mocked(api.fetchOptionsLive).mockResolvedValueOnce(withEmas);
      vi.mocked(api.fetchOptionsTape).mockResolvedValue(
        null as unknown as Awaited<ReturnType<typeof api.fetchOptionsTape>>,
      );
      vi.mocked(api.fetchOptionsBursts).mockResolvedValue([]);
      vi.mocked(api.fetchOptionsReplayDates).mockResolvedValue([]);
      vi.mocked(api.fetchOptionsExpiries).mockResolvedValue([]);

      const { store, dispose } = build();
      store.ui.setChartTf("15m");
      store.selection.handleSymbolChange("SENSEX");
      await vi.advanceTimersByTimeAsync(0);

      expect(store.data.report()?.intraday).toHaveLength(1);
      expect(store.data.report()?.emas).toEqual(emas);

      vi.mocked(api.fetchOptionsLive).mockResolvedValue(liveReport());
      await vi.advanceTimersByTimeAsync(GENERIC_POLL_MS);

      expect(api.fetchOptionsLive).toHaveBeenCalledTimes(2);
      expect(vi.mocked(api.fetchOptionsLive).mock.calls.at(-1)?.[3]).toBe("15m");
      expect(store.data.report()?.intraday).toHaveLength(1);
      expect(store.data.report()?.emas).toEqual(emas);

      dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  test("generic poll keeps the previous timeframe echo when preserving series", async () => {
    vi.useFakeTimers();
    try {
      const emas = [{ period: 9, data: [100.2] }];
      const withSeries = {
        ...liveReport(),
        timeframe: "5m",
        intraday: [
          {
            time: "2026-11-19T09:15:00+05:30",
            open: 100,
            high: 101,
            low: 99,
            close: 100.5,
          },
        ],
        emas,
      } as NiftyReport;
      vi.mocked(api.fetchOptionsLive).mockResolvedValueOnce(withSeries);
      vi.mocked(api.fetchOptionsTape).mockResolvedValue(
        null as unknown as Awaited<ReturnType<typeof api.fetchOptionsTape>>,
      );
      vi.mocked(api.fetchOptionsBursts).mockResolvedValue([]);
      vi.mocked(api.fetchOptionsReplayDates).mockResolvedValue([]);
      vi.mocked(api.fetchOptionsExpiries).mockResolvedValue([]);

      const { store, dispose } = build();
      store.ui.setChartTf("5m");
      store.selection.handleSymbolChange("SENSEX");
      await vi.advanceTimersByTimeAsync(0);

      expect(store.data.report()?.timeframe).toBe("5m");
      expect(store.data.report()?.intraday).toHaveLength(1);
      expect(store.data.report()?.emas).toEqual(emas);

      // Poll frame arrives with a newer grid echo but carries no series:
      // the preserved candles/EMAs are still on the previous grid, so the
      // merged report must keep the previous echo, not the poll frame's.
      vi.mocked(api.fetchOptionsLive).mockResolvedValue({
        ...liveReport(),
        timeframe: "15m",
      });
      await vi.advanceTimersByTimeAsync(GENERIC_POLL_MS);

      expect(api.fetchOptionsLive).toHaveBeenCalledTimes(2);
      expect(store.data.report()?.timeframe).toBe("5m");
      expect(store.data.report()?.intraday).toHaveLength(1);
      expect(store.data.report()?.emas).toEqual(emas);

      dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  test("generic poll drops a new timeframe echo when preserving series from a canonical report", async () => {
    vi.useFakeTimers();
    try {
      const emas = [{ period: 9, data: [100.2] }];
      const withSeries = {
        ...liveReport(),
        intraday: [
          {
            time: "2026-11-19T09:15:00+05:30",
            open: 100,
            high: 101,
            low: 99,
            close: 100.5,
          },
        ],
        emas,
      } as NiftyReport;
      vi.mocked(api.fetchOptionsLive).mockResolvedValueOnce(withSeries);
      vi.mocked(api.fetchOptionsTape).mockResolvedValue(
        null as unknown as Awaited<ReturnType<typeof api.fetchOptionsTape>>,
      );
      vi.mocked(api.fetchOptionsBursts).mockResolvedValue([]);
      vi.mocked(api.fetchOptionsReplayDates).mockResolvedValue([]);
      vi.mocked(api.fetchOptionsExpiries).mockResolvedValue([]);

      const { store, dispose } = build();
      store.selection.handleSymbolChange("SENSEX");
      await vi.advanceTimersByTimeAsync(0);

      // Canonical 1m prev report: series present, no timeframe echo.
      expect(store.data.report()?.timeframe).toBeUndefined();
      expect(store.data.report()?.intraday).toHaveLength(1);
      expect(store.data.report()?.emas).toEqual(emas);

      // Poll frame carries a wider-grid echo but no series.
      vi.mocked(api.fetchOptionsLive).mockResolvedValue({
        ...liveReport(),
        timeframe: "15m",
      });
      await vi.advanceTimersByTimeAsync(GENERIC_POLL_MS);

      expect(api.fetchOptionsLive).toHaveBeenCalledTimes(2);
      expect("timeframe" in (store.data.report() ?? {})).toBe(false);
      expect(store.data.report()?.intraday).toHaveLength(1);
      expect(store.data.report()?.emas).toEqual(emas);

      dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  test("generic poll with new intraday but preserved emas keeps prev echo (mixed grid)", async () => {
    vi.useFakeTimers();
    try {
      const emas = [{ period: 9, data: [100.2] }];
      const withSeries = {
        ...liveReport(),
        timeframe: "5m",
        intraday: [
          {
            time: "2026-11-19T09:15:00+05:30",
            open: 100,
            high: 101,
            low: 99,
            close: 100.5,
          },
        ],
        emas,
      } as NiftyReport;
      vi.mocked(api.fetchOptionsLive).mockResolvedValueOnce(withSeries);
      vi.mocked(api.fetchOptionsTape).mockResolvedValue(
        null as unknown as Awaited<ReturnType<typeof api.fetchOptionsTape>>,
      );
      vi.mocked(api.fetchOptionsBursts).mockResolvedValue([]);
      vi.mocked(api.fetchOptionsReplayDates).mockResolvedValue([]);
      vi.mocked(api.fetchOptionsExpiries).mockResolvedValue([]);

      const { store, dispose } = build();
      store.ui.setChartTf("5m");
      store.selection.handleSymbolChange("SENSEX");
      await vi.advanceTimersByTimeAsync(0);

      expect(store.data.report()?.timeframe).toBe("5m");
      expect(store.data.report()?.emas).toEqual(emas);

      // Poll frame brings new-grid intraday but no emas. Deliberate mixed
      // state: new intraday + preserved prev emas + prev echo (the panel
      // length-gates emas against the candle count, so a stale overlay
      // hides instead of misdrawing).
      const newIntraday = [
        {
          time: "2026-11-19T09:20:00+05:30",
          open: 100.5,
          high: 102,
          low: 100,
          close: 101.5,
        },
      ];
      vi.mocked(api.fetchOptionsLive).mockResolvedValue({
        ...liveReport(),
        timeframe: "15m",
        intraday: newIntraday,
      });
      await vi.advanceTimersByTimeAsync(GENERIC_POLL_MS);

      expect(api.fetchOptionsLive).toHaveBeenCalledTimes(2);
      expect(store.data.report()?.intraday).toEqual(newIntraday);
      expect(store.data.report()?.emas).toEqual(emas);
      expect(store.data.report()?.timeframe).toBe("5m");

      dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  test("generic poll keeps the last candle series when the chain frame has none", async () => {
    vi.useFakeTimers();
    try {
      const withBars = {
        ...liveReport(),
        intraday: [
          {
            time: "2026-11-19T09:15:00+05:30",
            open: 100,
            high: 101,
            low: 99,
            close: 100.5,
          },
        ],
      } as NiftyReport;
      vi.mocked(api.fetchOptionsLive).mockResolvedValueOnce(withBars);
      vi.mocked(api.fetchOptionsTape).mockResolvedValue(
        null as unknown as Awaited<ReturnType<typeof api.fetchOptionsTape>>,
      );
      vi.mocked(api.fetchOptionsBursts).mockResolvedValue([]);
      vi.mocked(api.fetchOptionsReplayDates).mockResolvedValue([]);
      vi.mocked(api.fetchOptionsExpiries).mockResolvedValue([]);

      const { store, dispose } = build();
      store.selection.handleSymbolChange("SENSEX");
      await vi.advanceTimersByTimeAsync(0);

      expect(store.data.report()?.intraday).toHaveLength(1);

      vi.mocked(api.fetchOptionsLive).mockResolvedValue(liveReport());
      await vi.advanceTimersByTimeAsync(GENERIC_POLL_MS);

      expect(api.fetchOptionsLive).toHaveBeenCalledTimes(2);
      expect(store.data.report()?.intraday).toHaveLength(1);

      dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  test("generic live poll skips a tick while the initial load is in flight", async () => {
    vi.useFakeTimers();
    try {
      let resolveLive!: (report: NiftyReport) => void;
      const livePending = new Promise<NiftyReport>((resolve) => {
        resolveLive = resolve;
      });
      vi.mocked(api.fetchOptionsLive).mockReturnValue(livePending);
      vi.mocked(api.fetchOptionsTape).mockResolvedValue(
        null as unknown as Awaited<ReturnType<typeof api.fetchOptionsTape>>,
      );
      vi.mocked(api.fetchOptionsBursts).mockResolvedValue([]);
      vi.mocked(api.fetchOptionsReplayDates).mockResolvedValue([]);
      vi.mocked(api.fetchOptionsExpiries).mockResolvedValue([]);

      const { store, dispose } = build();
      store.selection.handleSymbolChange("SENSEX");

      // Bootstrap sets booted() -> true: the generic load starts (deferred) and
      // the first poll tick is armed for +GENERIC_POLL_MS.
      await vi.advanceTimersByTimeAsync(0);

      const expectSingleTriple = () => {
        expect(api.fetchOptionsLive).toHaveBeenCalledTimes(1);
        expect(api.fetchOptionsTape).toHaveBeenCalledTimes(1);
      };
      expectSingleTriple();

      // Poll tick lands while load() is still in flight — it must not launch a
      // second live/tape/bursts triple.
      await vi.advanceTimersByTimeAsync(GENERIC_POLL_MS);
      expectSingleTriple();
      expect(store.data.loading()).toBe(true);

      // Resolving the load lets the re-armed poll tick run a fresh triple.
      resolveLive(liveReport());
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(GENERIC_POLL_MS);

      expect(api.fetchOptionsLive).toHaveBeenCalledTimes(2);
      expect(api.fetchOptionsTape).toHaveBeenCalledTimes(2);

      dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  test("generic live poll issues no requests while the tab is hidden", async () => {
    vi.useFakeTimers();
    try {
      vi.mocked(api.fetchOptionsLive).mockResolvedValue(liveReport());
      vi.mocked(api.fetchOptionsTape).mockResolvedValue(
        null as unknown as Awaited<ReturnType<typeof api.fetchOptionsTape>>,
      );
      vi.mocked(api.fetchOptionsBursts).mockResolvedValue([]);
      vi.mocked(api.fetchOptionsReplayDates).mockResolvedValue([]);
      vi.mocked(api.fetchOptionsExpiries).mockResolvedValue([]);

      const { store, dispose } = build();
      store.selection.handleSymbolChange("SENSEX");
      await vi.advanceTimersByTimeAsync(0);
      expect(api.fetchOptionsLive).toHaveBeenCalledTimes(1);

      Object.defineProperty(document, "hidden", { configurable: true, get: () => true });
      await vi.advanceTimersByTimeAsync(GENERIC_POLL_MS);
      expect(api.fetchOptionsLive, "no request while hidden").toHaveBeenCalledTimes(1);

      delete (document as { hidden?: boolean }).hidden;
      await vi.advanceTimersByTimeAsync(GENERIC_POLL_MS);
      expect(api.fetchOptionsLive, "next visible tick refreshes").toHaveBeenCalledTimes(2);

      dispose();
    } finally {
      delete (document as { hidden?: boolean }).hidden;
      vi.useRealTimers();
    }
  });

  test("arming trail appends one ArmedAlert when pre-move arms and clears on reset", () => {
    const { store, dispose } = build();

    expect(store.alerts.armingTrail()).toEqual([]);
    expect(store.alerts.alertsPanelOpen()).toBe(false);

    // First armed evaluation opens the streak: no alert yet.
    store.selection.setMode("eod");
    store.selection.setMode("live");
    expect(store.alerts.armingTrail()).toHaveLength(1);

    const entry = store.alerts.armingTrail()[0];
    expect(entry.id).toMatch(/^report-arm-\d+-1$/);
    expect(typeof entry.t).toBe("number");
    expect(entry.score).toBe(7);
    expect(entry.max).toBe(11);
    expect(entry.reasons).toEqual(["puts sold", "pressure up"]);
    expect(entry.ignition).toBe(false);

    store.alerts.clearArmingTrail();
    expect(store.alerts.armingTrail()).toEqual([]);

    // Re-arming while the streak/cooldown holds appends nothing more:
    // one alert per arming, not one per armed poll.
    store.selection.setMode("eod");
    store.selection.setMode("live");
    expect(store.alerts.armingTrail()).toEqual([]);

    dispose();
  });

  test("arming trail caps at 50 and keeps newest first", async () => {
    vi.useFakeTimers();
    // Pin to 09:30 IST: the ~9h of fake advances below must stay on one IST
    // date, or the session-keyed trail resets at IST midnight.
    vi.setSystemTime(new Date("2026-11-20T04:00:00Z"));
    try {
      const { store, dispose } = build();
      // Fresh report objects per refresh so `setReport` always marks the
      // pre-move memo stale; the context (`live:nearest`) never changes, so
      // `resetContext` never clears the trail and entries accumulate up to the cap.
      vi.mocked(api.fetchLiveNifty).mockImplementation(() => liveReport());
      const quietScore = { ...armedScore, state: "quiet" as const, reasons: [] };
      const pulse = async (state: "armed" | "quiet") => {
        vi.mocked(scorePreMove).mockImplementation(
          () => (state === "armed" ? { ...armedScore } : { ...quietScore }),
        );
        store.data.refresh();
        await vi.advanceTimersByTimeAsync(0);
      };
      // Spell math: 4 quiet polls split the fired spell (dip tolerance is
      // 3 polls), then two armed evaluations append once.
      const appendOnce = async () => {
        for (let q = 0; q < 4; q++) await pulse("quiet");
        await vi.advanceTimersByTimeAsync(PREMOVE_ALERT_COOLDOWN_MS + 1_000);
        await pulse("armed");
        await pulse("armed");
      };

      for (let i = 1; i <= 55; i++) {
        await appendOnce();
      }

      const trail = store.alerts.armingTrail();
      expect(trail).toHaveLength(50);
      // Newest first: the last append is the head, ids keep increasing.
      expect(trail[0].id).toMatch(/^report-arm-\d+-55$/);
      expect(trail[0].t).toBe(trail.reduce((max, a) => Math.max(max, a.t), Number.NEGATIVE_INFINITY));
      expect([...trail].map((a) => a.t).sort((a, b) => b - a)).toEqual(
        trail.map((a) => a.t),
      );

      dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  test("down arming trail appends one side:down entry after 2 consecutive armed reads", async () => {
    vi.useFakeTimers();
    // Pin to 09:30 IST: the IST session key must not flip mid-test and clear the trail.
    vi.setSystemTime(new Date("2026-11-20T04:00:00Z"));
    try {
      vi.mocked(scorePreMove).mockImplementation(() => ({ ...quietUpScore }));
      vi.mocked(scorePreMoveDown).mockImplementation(() => ({ ...quietDownScore }));
      const { store, dispose } = build();
      vi.mocked(api.fetchLiveNifty).mockImplementation(() => liveReport());
      await vi.advanceTimersByTimeAsync(0);

      const pulse = async () => {
        store.data.refresh();
        await vi.advanceTimersByTimeAsync(0);
      };
      await pulse(); // quiet: streak reset
      vi.mocked(scorePreMoveDown).mockImplementation(() => ({ ...downArmedScore }));
      await pulse(); // streak 1: nothing yet
      expect(store.alerts.armingTrail()).toEqual([]);
      await pulse(); // streak 2: one down entry
      const trail = store.alerts.armingTrail();
      expect(trail).toHaveLength(1);
      expect(trail[0].side).toBe("down");
      expect(trail[0].score).toBe(8);
      expect(trail[0].max).toBe(11);
      expect(trail[0].reasons).toEqual(["puts bought", "puts bid"]);
      expect(trail[0].id).toMatch(/^report-arm-\d+-\d+$/);

      await pulse(); // streak 3: still one entry, not one per armed poll
      expect(store.alerts.armingTrail()).toHaveLength(1);
      dispose();
    } finally {
      vi.mocked(scorePreMove).mockImplementation(() => ({ ...armedScore }));
      vi.mocked(scorePreMoveDown).mockImplementation(() => ({ ...quietDownScore }));
      vi.useRealTimers();
    }
  });

  test("down cooldown is separate: an up event within 10m does not suppress a down event", async () => {
    vi.useFakeTimers();
    // Pin to 09:30 IST: the IST session key must not flip mid-test and clear the trail.
    vi.setSystemTime(new Date("2026-11-20T04:00:00Z"));
    try {
      vi.mocked(scorePreMove).mockImplementation(() => ({ ...quietUpScore }));
      vi.mocked(scorePreMoveDown).mockImplementation(() => ({ ...quietDownScore }));
      const { store, dispose } = build();
      vi.mocked(api.fetchLiveNifty).mockImplementation(() => liveReport());
      await vi.advanceTimersByTimeAsync(0);

      const pulse = async () => {
        store.data.refresh();
        await vi.advanceTimersByTimeAsync(0);
      };
      await pulse(); // both quiet: streaks reset
      vi.mocked(scorePreMove).mockImplementation(() => ({ ...armedScore }));
      vi.mocked(scorePreMoveDown).mockImplementation(() => ({ ...downArmedScore }));
      await pulse(); // both streak 1
      await pulse(); // both streak 2: up fires, then down must fire despite the shared instant
      const trail = store.alerts.armingTrail();
      expect(trail).toHaveLength(2);
      expect(trail.some((entry) => entry.side === "down")).toBe(true);
      expect(trail.some((entry) => entry.side !== "down")).toBe(true);
      dispose();
    } finally {
      vi.mocked(scorePreMove).mockImplementation(() => ({ ...armedScore }));
      vi.mocked(scorePreMoveDown).mockImplementation(() => ({ ...quietDownScore }));
      vi.useRealTimers();
    }
  });

  test("up spell: 2-poll dip merges and fires on the second armed poll after the dip", async () => {
    vi.useFakeTimers();
    // Pin to 09:30 IST: the IST session key must not flip mid-test and clear the trail.
    vi.setSystemTime(new Date("2026-11-20T04:00:00Z"));
    try {
      // Const-returning mocks (the module default): a fresh object per call
      // would let the bootstrap recompute count a spurious second poll.
      vi.mocked(scorePreMove).mockImplementation(() => armedScore);
      vi.mocked(scorePreMoveDown).mockImplementation(() => quietDownScore);
      const { store, dispose } = build();
      vi.mocked(api.fetchLiveNifty).mockImplementation(() => liveReport());
      await vi.advanceTimersByTimeAsync(0);

      const pulse = async (state: "armed" | "quiet") => {
        vi.mocked(scorePreMove).mockImplementation(() =>
          state === "armed" ? { ...armedScore } : { ...quietUpScore });
        store.data.refresh();
        await vi.advanceTimersByTimeAsync(0);
      };
      // Split any build-time spell first (default mock reads armed at build).
      for (let q = 0; q < 4; q++) await pulse("quiet");
      await pulse("armed"); // spell armed count 1
      await pulse("quiet");
      await pulse("quiet"); // 2-poll dip: spell survives
      expect(store.alerts.armingTrail()).toEqual([]);
      await pulse("armed"); // count 2 -> fires
      expect(store.alerts.armingTrail()).toHaveLength(1);
      dispose();
    } finally {
      vi.mocked(scorePreMove).mockImplementation(() => ({ ...armedScore }));
      vi.mocked(scorePreMoveDown).mockImplementation(() => ({ ...quietDownScore }));
      vi.useRealTimers();
    }
  });

  test("up spell: 4-poll dip splits, so one armed poll after the dip does not fire", async () => {
    vi.useFakeTimers();
    // Pin to 09:30 IST: the IST session key must not flip mid-test and clear the trail.
    vi.setSystemTime(new Date("2026-11-20T04:00:00Z"));
    try {
      // Const-returning mocks (the module default): a fresh object per call
      // would let the bootstrap recompute count a spurious second poll.
      vi.mocked(scorePreMove).mockImplementation(() => armedScore);
      vi.mocked(scorePreMoveDown).mockImplementation(() => quietDownScore);
      const { store, dispose } = build();
      vi.mocked(api.fetchLiveNifty).mockImplementation(() => liveReport());
      await vi.advanceTimersByTimeAsync(0);

      const pulse = async (state: "armed" | "quiet") => {
        vi.mocked(scorePreMove).mockImplementation(() =>
          state === "armed" ? { ...armedScore } : { ...quietUpScore });
        store.data.refresh();
        await vi.advanceTimersByTimeAsync(0);
      };
      for (let q = 0; q < 4; q++) await pulse("quiet");
      await pulse("armed"); // spell count 1
      for (let q = 0; q < 4; q++) await pulse("quiet"); // dip of 4 splits the spell
      await pulse("armed"); // new spell count 1: no fire (a merged spell would fire here)
      expect(store.alerts.armingTrail()).toEqual([]);
      await pulse("armed"); // new spell count 2: fires
      expect(store.alerts.armingTrail()).toHaveLength(1);
      dispose();
    } finally {
      vi.mocked(scorePreMove).mockImplementation(() => ({ ...armedScore }));
      vi.mocked(scorePreMoveDown).mockImplementation(() => ({ ...quietDownScore }));
      vi.useRealTimers();
    }
  });

  test("up spell completing inside cooldown fires at the first armed poll after expiry", async () => {
    vi.useFakeTimers();
    // Pin the clock so the cooldown advance cannot cross IST midnight and
    // reset the session-keyed trail.
    vi.setSystemTime(new Date("2026-11-20T04:00:00Z"));
    try {
      // Const-returning mocks (the module default): a fresh object per call
      // would let the bootstrap recompute count a spurious second poll.
      vi.mocked(scorePreMove).mockImplementation(() => armedScore);
      vi.mocked(scorePreMoveDown).mockImplementation(() => quietDownScore);
      const { store, dispose } = build();
      vi.mocked(api.fetchLiveNifty).mockImplementation(() => liveReport());
      await vi.advanceTimersByTimeAsync(0);

      const pulse = async (state: "armed" | "quiet") => {
        vi.mocked(scorePreMove).mockImplementation(() =>
          state === "armed" ? { ...armedScore } : { ...quietUpScore });
        store.data.refresh();
        await vi.advanceTimersByTimeAsync(0);
      };
      for (let q = 0; q < 4; q++) await pulse("quiet");
      await pulse("armed");
      await pulse("armed"); // fires #1
      expect(store.alerts.armingTrail()).toHaveLength(1);
      for (let q = 0; q < 4; q++) await pulse("quiet"); // split the fired spell
      await pulse("armed");
      await pulse("armed"); // 2nd armed point inside cooldown: spell qualifies, must not be discarded
      expect(store.alerts.armingTrail()).toHaveLength(1);
      await vi.advanceTimersByTimeAsync(PREMOVE_ALERT_COOLDOWN_MS);
      await pulse("armed"); // spell still active at expiry -> fires now
      expect(store.alerts.armingTrail()).toHaveLength(2);
      dispose();
    } finally {
      vi.mocked(scorePreMove).mockImplementation(() => ({ ...armedScore }));
      vi.mocked(scorePreMoveDown).mockImplementation(() => ({ ...quietDownScore }));
      vi.useRealTimers();
    }
  });

  test("arming entry carries ignition from 3m spot velocity: >=10pts true, below false", async () => {
    vi.useFakeTimers();
    // Pin to 09:30 IST: the IST session key must not flip mid-test and clear the trail.
    vi.setSystemTime(new Date("2026-11-20T04:00:00Z"));
    try {
      vi.mocked(scorePreMoveDown).mockImplementation(() => ({ ...quietDownScore }));
      const rowsFor = (spots: number[]) =>
        spots.map((spot, i) => ({
          t: i === 0 ? "2026-11-20T09:15:00+05:30" : "2026-11-20T09:18:00+05:30",
          ce_oi: 1,
          pe_oi: 1,
          spot,
          ce_prem: 100,
          pe_prem: 100,
        }));
      const runCase = async (spots: number[]) => {
        vi.mocked(api.fetchChain10sSummary).mockResolvedValue(
          rowsFor(spots) as unknown as Awaited<ReturnType<typeof api.fetchChain10sSummary>>,
        );
        const { store, dispose } = build();
        await vi.advanceTimersByTimeAsync(0);
        vi.mocked(scorePreMove).mockImplementation(() => ({ ...armedScore }));
        store.data.refresh();
        await vi.advanceTimersByTimeAsync(0);
        store.data.refresh();
        await vi.advanceTimersByTimeAsync(0);
        const trail = store.alerts.armingTrail();
        dispose();
        return trail;
      };
      expect((await runCase([23_000, 23_015]))[0]?.ignition).toBe(true);
      expect((await runCase([23_000, 23_005]))[0]?.ignition).toBe(false);
    } finally {
      vi.mocked(scorePreMove).mockImplementation(() => ({ ...armedScore }));
      vi.mocked(scorePreMoveDown).mockImplementation(() => ({ ...quietDownScore }));
      vi.useRealTimers();
    }
  });

  test("down arming effect does not append in EOD mode", async () => {
    vi.useFakeTimers();
    // Pin to 09:30 IST: the IST session key must not flip mid-test and clear the trail.
    vi.setSystemTime(new Date("2026-11-20T04:00:00Z"));
    try {
      vi.mocked(scorePreMove).mockImplementation(() => ({ ...quietUpScore }));
      // Const-returning mocks (the module default): a fresh object per call
      // would let the bootstrap recompute count a spurious second poll.
      vi.mocked(scorePreMove).mockImplementation(() => armedScore);
      vi.mocked(scorePreMoveDown).mockImplementation(() => quietDownScore);
      const { store, dispose } = build();
      vi.mocked(api.fetchLiveNifty).mockImplementation(() => liveReport());
      await vi.advanceTimersByTimeAsync(0);

      store.selection.setMode("eod");
      await vi.advanceTimersByTimeAsync(0);
      vi.mocked(scorePreMoveDown).mockImplementation(() => ({ ...downArmedScore }));
      store.data.refresh();
      await vi.advanceTimersByTimeAsync(0);
      store.data.refresh();
      await vi.advanceTimersByTimeAsync(0);

      expect(store.alerts.armingTrail().some((entry) => entry.side === "down")).toBe(false);
      dispose();
    } finally {
      vi.mocked(scorePreMove).mockImplementation(() => ({ ...armedScore }));
      vi.mocked(scorePreMoveDown).mockImplementation(() => ({ ...quietDownScore }));
      vi.useRealTimers();
    }
  });

  test("blast trail keeps the newest 100 and resets with the report context", async () => {
    vi.useFakeTimers();
    // Pin the clock: ~26min of fake advances must stay on one IST date, or
    // the session-keyed blast trail resets at IST midnight.
    vi.setSystemTime(new Date("2026-11-20T04:00:00Z"));
    try {
      const { store, dispose } = build();
      // Boot + first blast poll primes the hook against an empty tape.
      await vi.advanceTimersByTimeAsync(0);
      expect(store.alerts.blastTrail()).toEqual([]);

      const fired = (i: number) => ({
        kind: "spot" as const,
        t: `2026-10-26T${String(6 + Math.floor(i / 60)).padStart(2, "0")}:${String(i % 60).padStart(2, "0")}:00+05:30`,
        side: null,
        delta: 20 + i,
        label: `SPOT ↑ +${20 + i} pts / 10s`,
        detail: `blast ${i}`,
        severity: "alert" as const,
        bias: "bull" as const,
      });

      // One fresh blast per 15 s window: the alert gap is exactly satisfied.
      for (let i = 1; i <= BLAST_TRAIL_MAX + 5; i++) {
        vi.mocked(api.fetchNiftyBlasts).mockResolvedValue([fired(i)]);
        await vi.advanceTimersByTimeAsync(15_000);
      }

      const trail = store.alerts.blastTrail();
      expect(trail).toHaveLength(BLAST_TRAIL_MAX);
      expect(trail[0].detail).toBe(`blast ${BLAST_TRAIL_MAX + 5}`);
      expect(trail[trail.length - 1].detail).toBe("blast 6");

      store.selection.setMode("eod");
      await vi.advanceTimersByTimeAsync(0);
      expect(store.alerts.blastTrail()).toEqual([]);

      dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  test("EOD replay meta maps frames with the shared stub report identity", async () => {
    const meta: NiftyReplayMeta = {
      date: "2026-11-18",
      count: 99,
      interval_sec: 30,
      gap_reasons: { timeout: 4 },
      frames: [
        { t: "2026-11-18T10:00:00+05:30", spot: 24_500 },
        { t: "2026-11-18T10:01:00+05:30", spot: 24_510 },
      ],
    };
    vi.mocked(api.fetchNiftyReplayMeta).mockResolvedValue(meta);
    vi.mocked(api.fetchNiftyReplayFrame).mockResolvedValue(null);
    vi.mocked(api.fetchNiftyByDate).mockResolvedValue(liveReport());

    let store!: NiftyReportStore;
    let dispose!: () => void;
    createRoot((disposeRoot) => {
      dispose = disposeRoot;
      store = createNiftyReportStore();
      store.selection.setMode("eod");
      store.selection.setDate(meta.date);
      startNiftyReportEffects(store);
    });

    await vi.waitFor(() => {
      expect(store.replay.replay()).not.toBeNull();
    });
    const replay = store.replay.replay()!;
    expect(replay.date).toBe(meta.date);
    expect(replay.count).toBe(2);
    expect(replay.interval_sec).toBe(30);
    expect(replay.gap_reasons).toEqual({ timeout: 4 });
    expect(replay.snapshots.map((frame) => frame.t)).toEqual(meta.frames.map((f) => f.t));
    expect(replay.snapshots.every((frame) => frame.fetched_at === "" && frame.sensex === null)).toBe(
      true,
    );
    expect(replay.snapshots.every((frame) => frame.report === REPLAY_STUB_REPORT)).toBe(true);

    dispose();
  });

  const startRejectedFrameReplay = async () => {
    const meta: NiftyReplayMeta = {
      date: "2026-11-18",
      count: 2,
      interval_sec: 60,
      gap_reasons: {},
      frames: [
        { t: "2026-11-18T10:00:00+05:30", spot: 24_500 },
        { t: "2026-11-18T10:01:00+05:30", spot: 24_510 },
      ],
    };
    vi.mocked(api.fetchNiftyReplayMeta).mockResolvedValue(meta);
    vi.mocked(api.fetchNiftyByDate).mockResolvedValue(liveReport());
    vi.mocked(api.fetchNiftyReplayFrame).mockRejectedValue(new Error("frame down"));
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    let store!: NiftyReportStore;
    let dispose!: () => void;
    createRoot((disposeRoot) => {
      dispose = disposeRoot;
      store = createNiftyReportStore();
      store.selection.setMode("eod");
      store.selection.setDate(meta.date);
      startNiftyReportEffects(store);
    });
    await vi.waitFor(() => expect(store.replay.replay()).not.toBeNull());
    vi.mocked(api.fetchNiftyReplayFrame).mockClear();
    warn.mockClear();
    return { store, dispose, warn };
  };

  test("a rejected replay frame fetch keeps the playhead on the shown minute", async () => {
    const { store, dispose, warn } = await startRejectedFrameReplay();
    try {
      store.replay.scrub(1);
      await vi.waitFor(() => expect(warn).toHaveBeenCalled());
      expect(store.replay.index()).toBe(0);
    } finally {
      warn.mockRestore();
      dispose();
    }
  });

  test("playback does not advance past a frame that failed to load", async () => {
    const { store, dispose, warn } = await startRejectedFrameReplay();
    vi.useFakeTimers();
    try {
      store.replay.setPlaying(true);
      await vi.advanceTimersByTimeAsync(0);
      await vi.advanceTimersByTimeAsync(REPLAY_PLAY_MS);
      expect(store.replay.index()).toBe(0);
    } finally {
      vi.useRealTimers();
      warn.mockRestore();
      dispose();
    }
  });

  // Quiet arming contract: trail always appends on spell fire; there is no
  // loud escalation (no preMoveAlert banner, sound or title flash) on either
  // side, at fire time or late in the spell.
  const gateRows = (spots: number[]) =>
    spots.map((spot, i) => ({
      t: i === 0 ? "2026-11-20T09:15:00+05:30" : "2026-11-20T09:18:00+05:30",
      ce_oi: 1,
      pe_oi: 1,
      spot,
      ce_prem: 100,
      pe_prem: 100,
    }));
  const gateScore = (score: number, reasons: string[]) => ({
    score,
    max: 11,
    state: "armed" as const,
    components: [],
    reasons,
  });
  const gateQuiet = {
    score: 0,
    max: 11,
    state: "quiet" as const,
    components: [],
    reasons: [] as string[],
  };
  const setChainSpots = (spots: number[]) => {
    vi.mocked(api.fetchChain10sSummary).mockResolvedValue(
      gateRows(spots) as unknown as Awaited<ReturnType<typeof api.fetchChain10sSummary>>,
    );
  };
  const gateSetQuiet = () => {
    vi.mocked(scorePreMove).mockImplementation(() => ({ ...gateQuiet }));
    vi.mocked(scorePreMoveDown).mockImplementation(() => ({ ...gateQuiet }));
  };
  const gatePulse = async (store: NiftyReportStore) => {
    store.data.refresh();
    await vi.advanceTimersByTimeAsync(0);
  };
  // Gate tests pin the clock to 10:30 IST by default; lunch tests pass
  // their own IST time explicitly to pin the trail there too.
  const gateSetup = async (
    spots: number[],
    reportFn: () => NiftyReport = liveReport,
    atIst = "2026-11-20T10:30:00+05:30",
  ) => {
    vi.setSystemTime(new Date(atIst));
    setChainSpots(spots);
    gateSetQuiet();
    const { store, dispose } = build();
    vi.mocked(api.fetchLiveNifty).mockImplementation(reportFn);
    await vi.advanceTimersByTimeAsync(0);
    for (let q = 0; q < 4; q++) await gatePulse(store);
    return { store, dispose };
  };
  const gateRestore = () => {
    vi.mocked(scorePreMove).mockImplementation(() => armedScore);
    vi.mocked(scorePreMoveDown).mockImplementation(() => quietDownScore);
    vi.mocked(api.fetchChain10sSummary).mockResolvedValue([]);
    vi.useRealTimers();
  };

  test("armed fire with flat spot appends trail only, no escalation", async () => {
    vi.useFakeTimers();
    try {
      const { store, dispose } = await gateSetup([23_000, 23_005]);
      vi.mocked(scorePreMove).mockImplementation(() => ({ ...armedScore }));
      await gatePulse(store);
      expect(store.alerts.armingTrail()).toEqual([]);
      await gatePulse(store);
      const trail = store.alerts.armingTrail();
      expect(trail).toHaveLength(1);
      expect(trail[0].ignition).toBe(false);
      expect(store.alerts.preMoveAlert()).toBeNull();
      dispose();
    } finally {
      gateRestore();
    }
  });

  test("late ignition in same spell does not escalate; further armed poll still trails once", async () => {
    vi.useFakeTimers();
    try {
      const { store, dispose } = await gateSetup([23_000, 23_005]);
      vi.mocked(scorePreMove).mockImplementation(() => ({ ...armedScore }));
      await gatePulse(store);
      await gatePulse(store);
      expect(store.alerts.armingTrail()).toHaveLength(1);
      expect(store.alerts.preMoveAlert()).toBeNull();

      // Spot velocity now confirms (>=10pts/3m) inside the same spell: the
      // old late-confirmation path escalated here. It must stay quiet.
      setChainSpots([23_000, 23_015]);
      await vi.advanceTimersByTimeAsync(CHAIN10S_POLL_MS);
      expect(store.alerts.armingTrail()).toHaveLength(1);
      expect(store.alerts.preMoveAlert()).toBeNull();
      expect(playAlertSoundMock).not.toHaveBeenCalled();
      expect(flashAlertTitleMock).not.toHaveBeenCalled();

      await gatePulse(store);
      expect(store.alerts.armingTrail()).toHaveLength(1);
      expect(store.alerts.preMoveAlert()).toBeNull();
      dispose();
    } finally {
      gateRestore();
    }
  });

  test("ignition already true at fire trails only, no banner/sound/title-flash", async () => {
    vi.useFakeTimers();
    try {
      const { store, dispose } = await gateSetup([23_000, 23_015]);
      vi.mocked(scorePreMove).mockImplementation(() => ({ ...armedScore }));
      await gatePulse(store);
      await gatePulse(store);
      const trail = store.alerts.armingTrail();
      expect(trail).toHaveLength(1);
      expect(trail[0].ignition).toBe(true);
      expect(trail[0].score).toBe(7);
      expect(store.alerts.preMoveAlert()).toBeNull();
      expect(playAlertSoundMock).not.toHaveBeenCalled();
      expect(flashAlertTitleMock).not.toHaveBeenCalled();
      dispose();
    } finally {
      gateRestore();
    }
  });

  test("opposite-side fires trail-log without escalation: down 6 then ignited up 6, up 7 after cooldown", async () => {
    vi.useFakeTimers();
    try {
      const { store, dispose } = await gateSetup([23_015, 23_000]);
      vi.mocked(scorePreMoveDown).mockImplementation(() => ({ ...gateScore(6, ["down-6"]) }));
      await gatePulse(store);
      await gatePulse(store);
      let trail = store.alerts.armingTrail();
      expect(trail).toHaveLength(1);
      expect(trail[0].side).toBe("down");
      expect(trail[0].ignition).toBe(true);
      expect(store.alerts.preMoveAlert()).toBeNull();

      gateSetQuiet();
      setChainSpots([23_000, 23_015]);
      await vi.advanceTimersByTimeAsync(CHAIN10S_POLL_MS);

      vi.mocked(scorePreMove).mockImplementation(() => ({ ...gateScore(6, ["up-6"]) }));
      await gatePulse(store);
      await gatePulse(store);
      trail = store.alerts.armingTrail();
      expect(trail).toHaveLength(2);
      expect(trail[0].reasons).toEqual(["up-6"]);
      expect(trail[0].ignition).toBe(true);
      expect(store.alerts.preMoveAlert()).toBeNull();
      expect(playAlertSoundMock).not.toHaveBeenCalled();
      expect(flashAlertTitleMock).not.toHaveBeenCalled();

      gateSetQuiet();
      for (let q = 0; q < 4; q++) await gatePulse(store);
      await vi.advanceTimersByTimeAsync(PREMOVE_ALERT_COOLDOWN_MS + 1_000);
      expect(store.alerts.preMoveAlert()).toBeNull();

      vi.mocked(scorePreMove).mockImplementation(() => ({ ...gateScore(7, ["up-7"]) }));
      await gatePulse(store);
      await gatePulse(store);
      trail = store.alerts.armingTrail();
      expect(trail).toHaveLength(3);
      expect(trail[0].reasons).toEqual(["up-7"]);
      expect(trail[0].ignition).toBe(true);
      expect(store.alerts.preMoveAlert()).toBeNull();
      dispose();
    } finally {
      gateRestore();
    }
  });

  test("opposite fire long ago: ignited down fire trails only, then ignited up 6 trails only", async () => {
    vi.useFakeTimers();
    try {
      const { store, dispose } = await gateSetup([23_015, 23_000]);
      vi.mocked(scorePreMoveDown).mockImplementation(() => ({ ...gateScore(6, ["down-6"]) }));
      await gatePulse(store);
      await gatePulse(store);
      expect(store.alerts.armingTrail()).toHaveLength(1);
      expect(store.alerts.preMoveAlert()).toBeNull();

      gateSetQuiet();
      await vi.advanceTimersByTimeAsync(PREMOVE_FLIP_WINDOW_MS + 60_000);
      expect(store.alerts.preMoveAlert()).toBeNull();

      setChainSpots([23_000, 23_015]);
      await vi.advanceTimersByTimeAsync(CHAIN10S_POLL_MS);

      vi.mocked(scorePreMove).mockImplementation(() => ({ ...gateScore(6, ["up-6"]) }));
      await gatePulse(store);
      await gatePulse(store);
      const trail = store.alerts.armingTrail();
      expect(trail).toHaveLength(2);
      expect(trail[0].reasons).toEqual(["up-6"]);
      expect(trail[0].ignition).toBe(true);
      expect(store.alerts.preMoveAlert()).toBeNull();
      dispose();
    } finally {
      gateRestore();
    }
  });

  // Wall-context shapes (spot held beyond the first call wall) must not
  // change the quiet contract: the trail row appends and nothing escalates,
  // at any score.
  const walledReport = (): NiftyReport =>
    ({
      ...liveReport(),
      walls: {
        calls: [{ strike: 22_900, oi: 1_000_000 }],
        puts: [{ strike: 22_800, oi: 1_000_000 }],
      },
    }) as NiftyReport;

  test("wall context: down arm score 7 held above call wall trails only, score 8 late poll still trails only", async () => {
    vi.useFakeTimers();
    try {
      // Down ignition (last -15 over 3m) while both spots sit above 22,900.
      const { store, dispose } = await gateSetup([23_000, 22_985], walledReport);
      vi.mocked(scorePreMoveDown).mockImplementation(() => ({ ...gateScore(7, ["down-7"]) }));
      await gatePulse(store);
      await gatePulse(store);
      const trail = store.alerts.armingTrail();
      expect(trail).toHaveLength(1);
      expect(trail[0].side).toBe("down");
      expect(trail[0].ignition).toBe(true);
      expect(store.alerts.preMoveAlert()).toBeNull();

      vi.mocked(scorePreMoveDown).mockImplementation(() => ({ ...gateScore(8, ["down-8"]) }));
      await gatePulse(store);
      expect(store.alerts.armingTrail()).toHaveLength(1);
      expect(store.alerts.preMoveAlert()).toBeNull();
      dispose();
    } finally {
      gateRestore();
    }
  });

  test("wall context: down arm score 8 held above call wall trails only, no escalation", async () => {
    vi.useFakeTimers();
    try {
      const { store, dispose } = await gateSetup([23_000, 22_985], walledReport);
      vi.mocked(scorePreMoveDown).mockImplementation(() => ({ ...gateScore(8, ["down-8"]) }));
      await gatePulse(store);
      await gatePulse(store);
      const trail = store.alerts.armingTrail();
      expect(trail).toHaveLength(1);
      expect(trail[0].side).toBe("down");
      expect(trail[0].ignition).toBe(true);
      expect(store.alerts.preMoveAlert()).toBeNull();
      dispose();
    } finally {
      gateRestore();
    }
  });

  test("wall context: up arm held above call wall trails only at score 7", async () => {
    vi.useFakeTimers();
    try {
      const { store, dispose } = await gateSetup([23_000, 23_015], walledReport);
      vi.mocked(scorePreMove).mockImplementation(() => ({ ...gateScore(7, ["up-7"]) }));
      await gatePulse(store);
      await gatePulse(store);
      const trail = store.alerts.armingTrail();
      expect(trail).toHaveLength(1);
      expect(trail[0].ignition).toBe(true);
      expect(store.alerts.preMoveAlert()).toBeNull();
      dispose();
    } finally {
      gateRestore();
    }
  });

  test("wall context: no wall data, down arm score 7 trails only", async () => {
    vi.useFakeTimers();
    try {
      const { store, dispose } = await gateSetup([23_000, 22_985]);
      vi.mocked(scorePreMoveDown).mockImplementation(() => ({ ...gateScore(7, ["down-7"]) }));
      await gatePulse(store);
      await gatePulse(store);
      const trail = store.alerts.armingTrail();
      expect(trail).toHaveLength(1);
      expect(trail[0].side).toBe("down");
      expect(trail[0].ignition).toBe(true);
      expect(store.alerts.preMoveAlert()).toBeNull();
      dispose();
    } finally {
      gateRestore();
    }
  });

  // Lunch-hour arms trail exactly like any other fire: no escalation at
  // fire time and none on a later stronger poll inside the spell.
  test("lunch window: 12:30 IST ignited up score 6 trails only, score 7 late poll still trails only", async () => {
    vi.useFakeTimers();
    try {
      const { store, dispose } = await gateSetup(
        [23_000, 23_015],
        liveReport,
        "2026-11-20T12:30:00+05:30",
      );
      vi.mocked(scorePreMove).mockImplementation(() => ({ ...gateScore(6, ["up-6"]) }));
      await gatePulse(store);
      await gatePulse(store);
      const trail = store.alerts.armingTrail();
      expect(trail).toHaveLength(1);
      expect(trail[0].ignition).toBe(true);
      expect(store.alerts.preMoveAlert()).toBeNull();

      vi.mocked(scorePreMove).mockImplementation(() => ({ ...gateScore(7, ["up-7"]) }));
      await gatePulse(store);
      expect(store.alerts.armingTrail()).toHaveLength(1);
      expect(store.alerts.preMoveAlert()).toBeNull();
      dispose();
    } finally {
      gateRestore();
    }
  });

  test("lunch window: 12:30 IST ignited up score 7 trails only, no escalation", async () => {
    vi.useFakeTimers();
    try {
      const { store, dispose } = await gateSetup(
        [23_000, 23_015],
        liveReport,
        "2026-11-20T12:30:00+05:30",
      );
      vi.mocked(scorePreMove).mockImplementation(() => ({ ...gateScore(7, ["up-7"]) }));
      await gatePulse(store);
      await gatePulse(store);
      const trail = store.alerts.armingTrail();
      expect(trail).toHaveLength(1);
      expect(trail[0].ignition).toBe(true);
      expect(store.alerts.preMoveAlert()).toBeNull();
      dispose();
    } finally {
      gateRestore();
    }
  });

  test("lunch window: 12:30 IST ignited down score 6 trails only, no escalation", async () => {
    vi.useFakeTimers();
    try {
      const { store, dispose } = await gateSetup(
        [23_015, 23_000],
        liveReport,
        "2026-11-20T12:30:00+05:30",
      );
      vi.mocked(scorePreMoveDown).mockImplementation(() => ({ ...gateScore(6, ["down-6"]) }));
      await gatePulse(store);
      await gatePulse(store);
      const trail = store.alerts.armingTrail();
      expect(trail).toHaveLength(1);
      expect(trail[0].side).toBe("down");
      expect(trail[0].ignition).toBe(true);
      expect(store.alerts.preMoveAlert()).toBeNull();
      dispose();
    } finally {
      gateRestore();
    }
  });

  test("outside lunch: 10:30 IST ignited up score 6 trails only, no escalation", async () => {
    vi.useFakeTimers();
    try {
      const { store, dispose } = await gateSetup(
        [23_000, 23_015],
        liveReport,
        "2026-11-20T10:30:00+05:30",
      );
      vi.mocked(scorePreMove).mockImplementation(() => ({ ...gateScore(6, ["up-6"]) }));
      await gatePulse(store);
      await gatePulse(store);
      const trail = store.alerts.armingTrail();
      expect(trail).toHaveLength(1);
      expect(trail[0].ignition).toBe(true);
      expect(store.alerts.preMoveAlert()).toBeNull();
      dispose();
    } finally {
      gateRestore();
    }
  });

  test("arming trail persists per session key: reload restores, EOD session starts empty, live session restores again", async () => {
    vi.useFakeTimers();
    try {
      const { store, dispose } = await gateSetup([23_000, 23_015]);
      vi.mocked(scorePreMove).mockImplementation(() => ({ ...armedScore }));
      await gatePulse(store);
      await gatePulse(store);
      const trail = store.alerts.armingTrail();
      expect(trail).toHaveLength(1);
      expect(trail[0].spot).toBe(23_015);
      const key = armingTrailStorageKey(store.alerts.sessionKey());
      expect(key).toBe("nifty.armingTrail.NIFTY:live:2026-11-20:nearest");
      expect(JSON.parse(window.localStorage.getItem(key) ?? "[]")).toHaveLength(1);

      // A different session key (EOD date) loads its own (empty) stored trail…
      store.selection.setDate("2026-11-20");
      store.selection.setMode("eod");
      expect(store.alerts.armingTrail()).toEqual([]);
      // …and switching back composes with resetContext: the live rows restore
      // (applied after the flush, once resetContext's clear has run).
      store.selection.setMode("live");
      await vi.advanceTimersByTimeAsync(0);
      expect(store.alerts.armingTrail()).toHaveLength(1);
      expect(store.alerts.armingTrail()[0].id).toBe(trail[0].id);
      dispose();

      // A fresh store instance under the same session key restores on build.
      // Quiet the scores first so the new store's own spell cannot append a
      // second entry on top of the restored one.
      gateSetQuiet();
      const second = build();
      await vi.advanceTimersByTimeAsync(0);
      expect(second.store.alerts.sessionKey()).toBe("NIFTY:live:2026-11-20:nearest");
      expect(second.store.alerts.armingTrail()).toHaveLength(1);
      expect(second.store.alerts.armingTrail()[0].id).toBe(trail[0].id);
      expect(second.store.alerts.armingTrail()[0].spot).toBe(23_015);
      second.dispose();
    } finally {
      gateRestore();
    }
  });

  test("clearing the arming trail removes its storage key", async () => {
    vi.useFakeTimers();
    try {
      const { store, dispose } = await gateSetup([23_000, 23_015]);
      vi.mocked(scorePreMove).mockImplementation(() => ({ ...armedScore }));
      await gatePulse(store);
      await gatePulse(store);
      expect(store.alerts.armingTrail()).toHaveLength(1);
      const key = armingTrailStorageKey(store.alerts.sessionKey());
      expect(window.localStorage.getItem(key)).not.toBeNull();

      store.alerts.clearArmingTrail();
      expect(store.alerts.armingTrail()).toEqual([]);
      expect(window.localStorage.getItem(key)).toBeNull();
      dispose();
    } finally {
      gateRestore();
    }
  });

  test("blast trail persists per session key, restores on a new store, and clears from storage", async () => {
    vi.useFakeTimers();
    // Pin to 09:30 IST: the IST session key must not flip between stores and lose the trail.
    vi.setSystemTime(new Date("2026-11-20T04:00:00Z"));
    try {
      // Empty seed first: a leftover mock from an earlier test would prime
      // the trail before the blast under test is installed below.
      vi.mocked(api.fetchNiftyBlasts).mockResolvedValue([]);
      const { store, dispose } = build();
      await vi.advanceTimersByTimeAsync(0);
      const blast = {
        kind: "spot" as const,
        t: "2026-10-26T07:00:00+05:30",
        side: null,
        delta: 42,
        label: "SPOT ↑ +42 pts / 10s",
        detail: "persist-me",
        severity: "alert" as const,
        bias: "bull" as const,
      };
      vi.mocked(api.fetchNiftyBlasts).mockResolvedValue([blast]);
      await vi.advanceTimersByTimeAsync(15_000);
      expect(store.alerts.blastTrail()).toHaveLength(1);
      const key = blastTrailStorageKey(store.alerts.sessionKey());
      expect(key).toContain("nifty.blastTrail.NIFTY:live:");
      expect(JSON.parse(window.localStorage.getItem(key) ?? "[]")).toHaveLength(1);
      dispose();

      // Seed now returns nothing: the row below can only come from storage.
      vi.mocked(api.fetchNiftyBlasts).mockResolvedValue([]);
      const second = build();
      await vi.advanceTimersByTimeAsync(0);
      expect(second.store.alerts.blastTrail()).toHaveLength(1);
      expect(second.store.alerts.blastTrail()[0].detail).toBe("persist-me");

      second.store.alerts.clearBlastTrail();
      expect(second.store.alerts.blastTrail()).toEqual([]);
      expect(window.localStorage.getItem(key)).toBeNull();
      second.dispose();
    } finally {
      vi.mocked(api.fetchNiftyBlasts).mockResolvedValue([]);
      vi.useRealTimers();
    }
  });

  test("corrupt or non-array stored trails build empty without throwing", () => {
    const probe = build();
    const sessionKey = probe.store.alerts.sessionKey();
    probe.dispose();
    window.localStorage.setItem(armingTrailStorageKey(sessionKey), "{not-json");
    window.localStorage.setItem(blastTrailStorageKey(sessionKey), JSON.stringify({ nope: true }));

    const { store, dispose } = build();
    expect(store.alerts.armingTrail()).toEqual([]);
    expect(store.alerts.blastTrail()).toEqual([]);
    dispose();
  });

  test("down arming fire records the last finite spot at alert time", async () => {
    vi.useFakeTimers();
    try {
      const { store, dispose } = await gateSetup([23_015, 23_000]);
      vi.mocked(scorePreMoveDown).mockImplementation(() => ({ ...gateScore(8, ["down-8"]) }));
      await gatePulse(store);
      await gatePulse(store);
      const trail = store.alerts.armingTrail();
      expect(trail).toHaveLength(1);
      expect(trail[0].side).toBe("down");
      expect(trail[0].spot).toBe(23_000);
      dispose();
    } finally {
      gateRestore();
    }
  });

  test("arming fire with no finite spot omits the spot field", async () => {
    vi.useFakeTimers();
    try {
      const { store, dispose } = await gateSetup([]);
      vi.mocked(scorePreMove).mockImplementation(() => ({ ...armedScore }));
      await gatePulse(store);
      await gatePulse(store);
      const trail = store.alerts.armingTrail();
      expect(trail).toHaveLength(1);
      expect(trail[0].spot).toBeUndefined();
      expect("spot" in trail[0]).toBe(false);
      dispose();
    } finally {
      gateRestore();
    }
  });
});
