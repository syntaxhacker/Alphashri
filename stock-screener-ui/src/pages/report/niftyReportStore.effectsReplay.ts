import { createEffect, onCleanup, untrack } from "solid-js";

import {
  fetchBreadth,
  fetchChain10sSummary,
  fetchOptionsBursts,
  fetchOptionsChain10s,
} from "@/api/reportNifty";
import type { Chain10sSummaryPoint } from "@/api/reportNifty";
import { TZ_IST } from "@/config/constants";
import type { OiBurst } from "./niftyOiBursts";
import { alertsMuted, flashAlertTitle, playAlertSound } from "./alertSound";
import {
  detectFlipChange,
  indexAgo,
  loadStoredFlip,
  saveStoredFlip,
  sessionTone,
  type OiPoint,
} from "./niftyFlowRead";
import { appendPreMove } from "./niftyPreMoveHistory";
import { PREMOVE_ARMED, seedPreMoveHistory } from "./niftyPreMove";
import { resolveWallBoard } from "./niftyWallsFormat";
import { REPLAY_STUB_REPORT } from "./niftyReplay";
import {
  ALERTS_TRAIL_WALK_MS,
  ARMING_TRAIL_MAX,
  BREADTH_FOCUS_GUARD_MS,
  BREADTH_POLL_MS,
  CHAIN10S_FOCUS_GUARD_MS,
  CHAIN10S_POLL_MS,
  EOD_CHAIN10S_LIMIT,
  GENERIC_BURST_POLL_MS,
  LIVE_CHAIN10S_LIMIT,
  PREMOVE_ALERT_COOLDOWN_MS,
  PREMOVE_ALERT_TTL_MS,
  PREMOVE_FLIP_WINDOW_MS,
  PREMOVE_WALL_CONTEXT_MIN_SCORE,
  PREMOVE_WALL_HOLD_MS,
  REPLAY_PLAY_MS,
  WALL_HISTORY_MAX,
  WALL_HISTORY_WINDOW_MS,
} from "./niftyReportStore.types";
import type { StoreState } from "./niftyReportStore.state";
import type { StoreDerived } from "./niftyReportStore.derived";
import type { ReportHandlers } from "./niftyReportStore.reportHandlers";

/** Per-side spell-trigger state (T4). */
interface SpellState {
  armedCount: number;
  belowGap: number;
  fired: boolean;
  /** Loud escalation already sent for this spell (immediate or late). */
  escalated: boolean;
  lastFireAt: number;
}

function newSpellState(): SpellState {
  return { armedCount: 0, belowGap: 0, fired: false, escalated: false, lastFireAt: 0 };
}

const SPELL_DIP_TOL_POLLS = 3;

/** One poll of the spell trigger; true only on the firing poll. Poll-cadence
 *  approximation of the point-based Python derivation: each effect poll
 *  stands in for one 10s point, so ≤3 below-armed polls merge into the spell
 *  and a spell still armed at cooldown expiry fires then. */
function pollSpell(state: SpellState, armed: boolean, now: number): boolean {
  if (!armed) {
    if (state.armedCount > 0) {
      state.belowGap += 1;
      if (state.belowGap > SPELL_DIP_TOL_POLLS) {
        state.armedCount = 0;
        state.belowGap = 0;
        state.fired = false;
        state.escalated = false;
      }
    }
    return false;
  }
  state.armedCount += 1;
  state.belowGap = 0;
  if (state.fired || state.armedCount < 2) return false;
  if (now - state.lastFireAt < PREMOVE_ALERT_COOLDOWN_MS) return false;
  state.fired = true;
  state.escalated = false;
  state.lastFireAt = now;
  return true;
}

/** Ignition confirmation: spot velocity over 3m in the event direction. */
function ignitionNow(points: OiPoint[], side: "up" | "down"): boolean {
  if (points.length < 2) return false;
  const last = points.length - 1;
  const j = indexAgo(points, last, 180);
  const nowSpot = points[last].spot;
  const prevSpot = points[j].spot;
  if (
    nowSpot == null ||
    prevSpot == null ||
    !Number.isFinite(nowSpot) ||
    !Number.isFinite(prevSpot)
  ) {
    return false;
  }
  const velocity = nowSpot - prevSpot;
  return side === "up" ? velocity >= 10 : velocity <= -10;
}

/** One storage key per alerts session (`SYM:live:<IST-date>:<expiry>` /
 *  `SYM:eod:<date>`) so a reload restores that session's trails only. */
export function armingTrailStorageKey(sessionKey: string): string {
  return `nifty.armingTrail.${sessionKey}`;
}

export function blastTrailStorageKey(sessionKey: string): string {
  return `nifty.blastTrail.${sessionKey}`;
}

/** Last finite spot in a chain10s snapshot series, or undefined when none. */
function lastFiniteSpot(points: OiPoint[]): number | undefined {
  for (let i = points.length - 1; i >= 0; i--) {
    const spot = points[i]?.spot;
    if (typeof spot === "number" && Number.isFinite(spot)) return spot;
  }
  return undefined;
}

export function createEffectsReplay(s: StoreState, d: StoreDerived, rh: ReportHandlers): void {
  const {
    mode,
    date,
    symbol,
    booted,
    report,
    replay,
    replayIndex,
    replayPlaying,
    oiPoints,
    preMoveAlert,
    setPreMoveAlert,
    setBreadth,
    setOiPoints,
    setBursts,
    setLastFlip,
    setLivePreMoveHistory,
    setWallHistory,
    setTrailCursor,
    setReplayPlaying,
    setReplayIndex,
    setArmingTrail,
    withBaseCandles,
    mut,
  } = s;
  const {
    derivedFlow,
    flipStorageKeyNow,
    preMove,
    preMoveDown,
    alertTrail,
  } = d;
  const {
    applyReplayFrame,
    loadReplayFrame,
    prefetchNextReplayFrame,
    cancelReplayPrefetch,
  } = rh;

  createEffect(() => {
    const activeMode = mode();
    const activeDate = date();
    const current = replay();
    const at = replayIndex();
    if (activeMode !== "eod" || !activeDate || !current) return;
    const frame = current.snapshots[at];
    if (!frame || !frame.t) return;
    const nextFrame = current.snapshots[at + 1];
    if (frame.report !== REPLAY_STUB_REPORT) {
      mut.pendingScrub = { report: withBaseCandles(frame.report), sensex: frame.sensex };
      if (mut.scrubRaf !== null) return;
      mut.scrubRaf = window.requestAnimationFrame(() => {
        mut.scrubRaf = null;
        const queued = mut.pendingScrub;
        mut.pendingScrub = null;
        if (!queued) return;
        applyReplayFrame(queued.report, queued.sensex);
      });
      return;
    }
    const cached = mut.replayFrameCache.get(frame.t);
    if (cached) {
      applyReplayFrame(cached, null);
      prefetchNextReplayFrame(activeDate, nextFrame);
      return;
    }
    const frameRequestId = ++mut.replayFrameReq;
    void loadReplayFrame(activeDate, frame.t).then((loaded) => {
      if (frameRequestId !== mut.replayFrameReq || !loaded) return;
      applyReplayFrame(loaded.report, loaded.sensex);
      prefetchNextReplayFrame(activeDate, nextFrame);
    });
  });

  createEffect(() => {
    if (mode() !== "live") return;
    let alive = true;
    let lastLoadAt = 0;
    const controller = new AbortController();
    const run = () => {
      if (document.hidden) return;
      const now = Date.now();
      if (now - lastLoadAt < BREADTH_FOCUS_GUARD_MS) return;
      lastLoadAt = now;
      fetchBreadth(controller.signal)
        .then((payload) => {
          if (alive) setBreadth(payload);
        })
        .catch(() => undefined);
    };
    run();
    const id = window.setInterval(run, BREADTH_POLL_MS);
    const onVisibility = () => {
      if (!document.hidden) run();
    };
    document.addEventListener("visibilitychange", onVisibility);
    onCleanup(() => {
      alive = false;
      window.clearInterval(id);
      controller.abort();
      document.removeEventListener("visibilitychange", onVisibility);
    });
  });

  createEffect(() => {
    if (!booted()) return;
    const activeMode = mode();
    const activeDate = date();
    const activeSymbol = symbol();
    let alive = true;
    let lastLoadAt = 0;
    const controller = new AbortController();
    const run = () => {
      if (!alive) return;
      if (activeMode === "live" && document.hidden) return;
      const now = Date.now();
      if (activeMode === "live" && now - lastLoadAt < CHAIN10S_FOCUS_GUARD_MS) return;
      lastLoadAt = now;
      const limit = activeMode === "eod" ? EOD_CHAIN10S_LIMIT : LIVE_CHAIN10S_LIMIT;
      const dateKey = activeMode === "eod" ? activeDate || undefined : undefined;
      const request =
        activeSymbol === "NIFTY"
          ? fetchChain10sSummary(dateKey, limit, controller.signal)
          : fetchOptionsChain10s(activeSymbol, dateKey, limit, controller.signal);
      request
        .then((rows: Chain10sSummaryPoint[]) => {
          if (!alive || !rows.length) return;
          setOiPoints(
            rows.map((row) => ({
              t: row.t,
              ce: row.ce_oi,
              pe: row.pe_oi,
              spot: row.spot ?? null,
              cePrem: row.ce_prem ?? null,
              pePrem: row.pe_prem ?? null,
            })),
          );
        })
        .catch(() => undefined);
    };
    run();
    if (activeMode === "eod") {
      onCleanup(() => {
        alive = false;
        controller.abort();
      });
      return;
    }
    const id = window.setInterval(run, CHAIN10S_POLL_MS);
    const onVisibility = () => {
      if (!document.hidden) run();
    };
    document.addEventListener("visibilitychange", onVisibility);
    onCleanup(() => {
      alive = false;
      window.clearInterval(id);
      controller.abort();
      document.removeEventListener("visibilitychange", onVisibility);
    });
  });

  createEffect(() => {
    const activeSymbol = symbol();
    if (activeSymbol === "NIFTY" || mode() !== "live") return;
    let alive = true;
    const controller = new AbortController();
    const id = window.setInterval(() => {
      void fetchOptionsBursts(activeSymbol, undefined, controller.signal).then((rows) => {
        if (alive && rows.length > 0) setBursts(rows as OiBurst[]);
      });
    }, GENERIC_BURST_POLL_MS);
    onCleanup(() => {
      alive = false;
      window.clearInterval(id);
      controller.abort();
    });
  });

  createEffect(() => {
    const current = report();
    if (mode() !== "live" || !current) return;
    const at = Date.now();
    const board = resolveWallBoard(current.wallsNear, current.walls);
    if (!board) return;
    const snapshots = [
      ...(board.calls ?? []).map((wall) => ({
        t: at,
        side: "ce" as const,
        strike: wall.strike,
        oi: wall.oi,
      })),
      ...(board.puts ?? []).map((wall) => ({
        t: at,
        side: "pe" as const,
        strike: wall.strike,
        oi: wall.oi,
      })),
    ];
    setWallHistory((history) =>
      [
        ...history.filter((snapshot) => at - snapshot.t < WALL_HISTORY_WINDOW_MS),
        ...snapshots,
      ].slice(-WALL_HISTORY_MAX),
    );
  });

  // Last trail-appended fire per side: the flip-flop margin keys off the
  // opposite side's fire, whether or not that fire escalated loudly.
  const lastFiredBySide: Record<"up" | "down", { at: number; score: number } | null> = {
    up: null,
    down: null,
  };
  const flipMarginOk = (side: "up" | "down", score: number, now: number): boolean => {
    const opposite = lastFiredBySide[side === "up" ? "down" : "up"];
    if (!opposite || now - opposite.at >= PREMOVE_FLIP_WINDOW_MS) return true;
    return score >= PREMOVE_ARMED + 1 && score > opposite.score;
  };

  // Lunch-window margin (arming-outcomes backtest): the 12:00 and 13:00 IST
  // buckets hit 47.4%/47.0% at 15m (<48%) while 09:00 is ~51%, so inside
  // [12,14) IST escalation additionally requires score >= PREMOVE_ARMED + 1.
  // The trail row still appends either way. IST hour via Intl parts, the
  // sessionLookbackMin idiom in ReportAlertPanel.
  const lunchMarginOk = (score: number): boolean => {
    const parts = new Intl.DateTimeFormat("en-GB", {
      timeZone: TZ_IST,
      hour: "2-digit",
      hour12: false,
    }).formatToParts(new Date());
    const hour = Number(parts.find((part) => part.type === "hour")?.value);
    if (!Number.isFinite(hour) || hour < 12 || hour >= 14) return true;
    return score >= PREMOVE_ARMED + 1;
  };

  // Wall-context margin: a counter-trend arm (spot held beyond the far wall
  // both now and PREMOVE_WALL_HOLD_MS ago) needs a stronger score to blare.
  // Missing walls/points/spots fail open so an unarmed board never silences.
  const wallContextOk = (side: "up" | "down", score: number, points: OiPoint[]): boolean => {
    if (!points.length) return true;
    const current = untrack(() => report());
    if (!current) return true;
    const board = resolveWallBoard(current.wallsNear, current.walls);
    const callWall = board?.calls?.[0]?.strike;
    const putWall = board?.puts?.[0]?.strike;
    const last = points.length - 1;
    const j = indexAgo(points, last, PREMOVE_WALL_HOLD_MS / 1000);
    const nowSpot = points[last]?.spot;
    const agoSpot = points[j]?.spot;
    if (
      nowSpot == null ||
      agoSpot == null ||
      !Number.isFinite(nowSpot) ||
      !Number.isFinite(agoSpot)
    ) {
      return true;
    }
    let trend: "up" | "down" | null = null;
    if (
      callWall != null &&
      Number.isFinite(callWall) &&
      nowSpot > callWall &&
      agoSpot > callWall
    ) {
      trend = "up";
    } else if (
      putWall != null &&
      Number.isFinite(putWall) &&
      nowSpot < putWall &&
      agoSpot < putWall
    ) {
      trend = "down";
    }
    if (!trend || trend === side) return true;
    return score >= PREMOVE_WALL_CONTEXT_MIN_SCORE;
  };

  const upSpell = newSpellState();
  createEffect(() => {
    const score = preMove();
    if (mode() !== "live") return;
    const now = Date.now();
    // The trail row is the quiet fuel log and always appends on fire; the
    // loud escalation additionally needs price confirmation plus the
    // flip-flop margin, so unconfirmed fuel cannot blare on its own.
    // untrack: the ignition read must not subscribe this poll-counting
    // effect to every chain10s update.
    if (pollSpell(upSpell, score.state === "armed", now)) {
      const points = untrack(() => oiPoints());
      const ignition = ignitionNow(points, "up");
      const canEscalate =
        ignition &&
        flipMarginOk("up", score.score, now) &&
        wallContextOk("up", score.score, points) &&
        lunchMarginOk(score.score);
      lastFiredBySide.up = { at: now, score: score.score };
      const spot = lastFiniteSpot(points);
      setArmingTrail((previous) => [
        { id: `report-arm-${now}-${++mut.armingSeq}`, t: now, score: score.score, max: score.max, reasons: score.reasons, ignition, ...(spot !== undefined ? { spot } : {}) },
        ...previous,
      ].slice(0, ARMING_TRAIL_MAX));
      if (canEscalate) {
        upSpell.escalated = true;
        setPreMoveAlert(score);
        if (!alertsMuted()) {
          playAlertSound("alert");
          flashAlertTitle(
            `SETUP ARMING ${score.score}/${score.max} — ${score.reasons.slice(0, 3).join(" · ")}`,
          );
        }
      }
      return;
    }
    // Late confirmation: this spell fired unconfirmed but is still armed;
    // escalate once when ignition (and the margin) arrive, never twice.
    if (!upSpell.fired || upSpell.escalated || score.state !== "armed") return;
    const points = untrack(() => oiPoints());
    if (!ignitionNow(points, "up")) return;
    if (!flipMarginOk("up", score.score, now)) return;
    if (!wallContextOk("up", score.score, points)) return;
    if (!lunchMarginOk(score.score)) return;
    upSpell.escalated = true;
    setPreMoveAlert(score);
    if (!alertsMuted()) {
      playAlertSound("alert");
      flashAlertTitle(
        `SETUP ARMING ${score.score}/${score.max} — ${score.reasons.slice(0, 3).join(" · ")}`,
      );
    }
  });

  // Downside mirror keeps its own spell/cooldown: an up event must not
  // suppress (or count toward) a down event and vice versa.
  const downSpell = newSpellState();
  createEffect(() => {
    const score = preMoveDown();
    if (mode() !== "live") return;
    const now = Date.now();
    if (pollSpell(downSpell, score.state === "armed", now)) {
      const points = untrack(() => oiPoints());
      const ignition = ignitionNow(points, "down");
      const canEscalate =
        ignition &&
        flipMarginOk("down", score.score, now) &&
        wallContextOk("down", score.score, points) &&
        lunchMarginOk(score.score);
      lastFiredBySide.down = { at: now, score: score.score };
      const spot = lastFiniteSpot(points);
      setArmingTrail((previous) => [
        { id: `report-arm-${now}-${++mut.armingSeq}`, t: now, score: score.score, max: score.max, reasons: score.reasons, side: "down" as const, ignition, ...(spot !== undefined ? { spot } : {}) },
        ...previous,
      ].slice(0, ARMING_TRAIL_MAX));
      if (canEscalate) {
        downSpell.escalated = true;
        setPreMoveAlert(score);
        if (!alertsMuted()) {
          playAlertSound("alert");
          flashAlertTitle(
            `SETUP ARMING DOWN ${score.score}/${score.max} — ${score.reasons.slice(0, 3).join(" · ")}`,
          );
        }
      }
      return;
    }
    if (!downSpell.fired || downSpell.escalated || score.state !== "armed") return;
    const points = untrack(() => oiPoints());
    if (!ignitionNow(points, "down")) return;
    if (!flipMarginOk("down", score.score, now)) return;
    if (!wallContextOk("down", score.score, points)) return;
    if (!lunchMarginOk(score.score)) return;
    downSpell.escalated = true;
    setPreMoveAlert(score);
    if (!alertsMuted()) {
      playAlertSound("alert");
      flashAlertTitle(
        `SETUP ARMING DOWN ${score.score}/${score.max} — ${score.reasons.slice(0, 3).join(" · ")}`,
      );
    }
  });

  createEffect(() => {
    if (mode() !== "live") return;
    const points = oiPoints();
    const last = points[points.length - 1];
    if (!last) return;
    const at = Date.parse(last.t);
    if (!Number.isFinite(at)) return;
    const score = preMove();
    setLivePreMoveHistory((history) => {
      if (history.length === 0 && points.length >= 12) return seedPreMoveHistory(points);
      return appendPreMove(history, {
        t: at,
        score: score.score,
        spot: last.spot ?? null,
        comps: score.components
          .filter((component) => component.points > 0)
          .map((component) => component.key),
      });
    });
  });

  createEffect(() => {
    if (!preMoveAlert()) return;
    const id = window.setTimeout(() => setPreMoveAlert(null), PREMOVE_ALERT_TTL_MS);
    onCleanup(() => window.clearTimeout(id));
  });

  createEffect(() => {
    const key = flipStorageKeyNow();
    mut.flipWatch = null;
    setLastFlip(loadStoredFlip(key));
  });

  createEffect(() => {
    const flow = derivedFlow();
    if (!flow) return;
    const at = flow.as_of || new Date().toISOString();
    const next = detectFlipChange(
      mut.flipWatch,
      flow["5m"],
      flow["15m"],
      sessionTone(report()?.control?.verdict),
      at,
    );
    mut.flipWatch = next.state;
    if (next.flip) {
      setLastFlip(next.flip);
      saveStoredFlip(flipStorageKeyNow(), next.flip);
    }
  });

  createEffect(() => {
    const cursor = s.trailCursor();
    if (cursor === null) return;
    if (cursor < 0) {
      setTrailCursor(null);
      return;
    }
    const id = setTimeout(() => {
      const alert = alertTrail()[cursor];
      if (alert) s.oiAlertsHandle()?.pushToast(alert);
      setTrailCursor(cursor - 1);
    }, ALERTS_TRAIL_WALK_MS);
    onCleanup(() => clearTimeout(id));
  });

  createEffect(() => {
    const playing = replayPlaying();
    const current = replay();
    const at = replayIndex();
    if (!playing || !current) return;
    if (at >= current.snapshots.length - 1) {
      setReplayPlaying(false);
      return;
    }
    const next = at + 1;
    const id = window.setInterval(() => {
      const frame = current.snapshots[next];
      if (!frame) {
        setReplayPlaying(false);
        return;
      }
      setReplayIndex(next);
      if (frame.report !== REPLAY_STUB_REPORT) {
        applyReplayFrame(frame.report, frame.sensex ?? null);
      }
    }, REPLAY_PLAY_MS);
    onCleanup(() => window.clearInterval(id));
  });

  onCleanup(() => {
    mut.requestId += 1;
    mut.requestController?.abort();
    mut.sensexController?.abort();
    mut.requestController = null;
    mut.sensexController = null;
    if (mut.scrubRaf !== null) {
      window.cancelAnimationFrame(mut.scrubRaf);
      mut.scrubRaf = null;
    }
    mut.pendingScrub = null;
    cancelReplayPrefetch();
    mut.replayFrameInflight.clear();
  });
}
