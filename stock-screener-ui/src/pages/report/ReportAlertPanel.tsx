import { For, Show, createEffect, createMemo, createSignal, onCleanup, onMount } from "solid-js";

import { Badge, Box, Button, CloseButton, Portal, Text } from "@/ui";
import { formatAlertHm, formatAlertTime, type MarketAlert } from "@/components/notifications/MarketAlertCard";
import { safeExternalUrl } from "@/utils/safeUrl";
import { displaySymbol } from "@/config/tvSymbols";
import { TZ_IST } from "@/config/constants";
import { sessionDateKey } from "@/utils/chart/time";
import { fetchNiftyArmingHistory, fetchNiftyBlasts } from "@/api/reportNifty";
import type { NiftyArmingEvent, NiftyBlast } from "@/api/reportNifty";
import { useNiftyReport } from "./ReportContext";
import { Nifty10sStrip } from "./Nifty10sStrip";
import { NiftyFlowChart } from "./NiftyFlowChart";
import { buildFlowSeries } from "./niftyFlowSeries";
import { PREMOVE_ARMED } from "./niftyPreMove";
import * as palette from "@/ui/palette";

export interface ReportAlertPanelProps {
  onClose: () => void;
}

/** One localStorage key per symbol/mode/date (the flip key's shape) holding the
 *  epoch-ms view-clear marker: rows at or before it stay hidden after reload,
 *  while the backend's forever record is never deleted by the UI. */
export function alertClearedStorageKey(symbol: string, mode: string, date: string): string {
  return `nifty.alertCleared.${symbol}|${mode}|${date || "live"}`;
}

function todayISTDate(now = new Date()): string {
  return sessionDateKey(now.toISOString()) ?? "";
}

/** Live rows only: keep rows dated today IST. An undatable timestamp is
 *  kept (legacy shape) rather than guessed at; a dated prev-day row drops. */
function isTodayISTDate(dateKey: string | null, today: string): boolean {
  return !today || dateKey === null || dateKey === today;
}

function msIsTodayIST(ms: number, today: string): boolean {
  const d = new Date(ms);
  return isTodayISTDate(Number.isNaN(d.getTime()) ? null : sessionDateKey(d.toISOString()), today);
}

/** Minutes since the 09:15 IST open today (min 1) — the full-session lookback. */
function sessionLookbackMin(now = new Date()): number {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: TZ_IST,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);
  const hour = Number(parts.find((p) => p.type === "hour")?.value);
  const minute = Number(parts.find((p) => p.type === "minute")?.value);
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return 1;
  return Math.max(1, hour * 60 + minute - (9 * 60 + 15));
}

function loadClearedBefore(key: string): number {
  try {
    if (typeof window === "undefined") return 0;
    const raw = window.localStorage.getItem(key);
    if (!raw) return 0;
    const value = Number(raw);
    return Number.isFinite(value) && value > 0 ? value : 0;
  } catch {
    return 0;
  }
}

function saveClearedBefore(key: string, value: number): void {
  try {
    if (typeof window === "undefined") return;
    window.localStorage.setItem(key, String(value));
  } catch {
    /* localStorage can be blocked */
  }
}

interface ArmingRow {
  id: string;
  t: number;
  score: number;
  max: number;
  reasons: string[];
  phase: string;
  side: "up" | "down";
  ignition: boolean;
  /** Spot at alert time; absent on legacy/backend-missing rows. */
  spot?: number;
}

/** Backend events carry `side`; legacy files (and the API mapper until it
 *  forwards the field) omit it, which reads as upside. */
function backendSide(event: NiftyArmingEvent): "up" | "down" {
  return (event as NiftyArmingEvent & { side?: unknown }).side === "down" ? "down" : "up";
}

/** Backend events carry `ignition`; absent reads as not ignited. */
function backendIgnition(event: NiftyArmingEvent): boolean {
  return (event as NiftyArmingEvent & { ignition?: unknown }).ignition === true;
}

/** Backend events carry `spot` (parsed by the API mapper); a non-finite or
 *  missing value yields no spot-at-alert on the row. */
function backendSpot(event: NiftyArmingEvent): number | undefined {
  return typeof event.spot === "number" && Number.isFinite(event.spot)
    ? event.spot
    : undefined;
}

/** Fixed right-side drawer. Non-modal: no backdrop, the body behind keeps
 * scrolling; Escape closes and focus returns to the trigger. */
const PANEL_WIDTH = "min(380px, 100vw)";

/** Below 900px the app pins a real 44px nav bar (AppLayout) to the viewport
 * top; the drawer starts underneath it and spans the full width so no page
 * sliver peeks out beside the panel. */
const MOBILE_NAV_HEIGHT = "44px";

/** Selected filters must be visible without hovering or reading aria state;
 * same pressed fill the report toolbar uses for its mode toggles. */
const FILTER_PRESSED_CLASS =
  "[&_[aria-pressed='true']]:bg-fin-primary! [&_[aria-pressed='true']]:text-fin-bg!";
const TOGGLE_PRESSED_CLASS =
  "[&[aria-pressed='true']]:bg-fin-primary! [&[aria-pressed='true']]:text-fin-bg!";

/** The 10s strip is built for the full-width report page; in the 380px drawer
 * its single nowrap line clipped the reason, counts, ribbon and clock. Let it
 * wrap inside the drawer so every part of the read stays visible. */
const STRIP_FIT_CLASS =
  "[&_[data-testid='nifty-10s-strip']]:flex-wrap! [&_[data-testid='nifty-10s-strip']]:h-auto! [&_[data-testid='nifty-10s-strip']]:min-h-0! [&_[data-testid='nifty-10s-strip']]:overflow-visible! [&_[data-testid='nifty-10s-strip']]:whitespace-normal! [&_[data-testid='nifty-10s-strip']]:gap-y-1! [&_[data-testid='nifty-10s-strip']]:py-1";

/** The pinned header/controls/flow blocks (~330px) would collapse the body
 *  scroller to ~0 on a short viewport (landscape phone, split-screen),
 *  clipping the flow's bottom under the root's overflow-hidden. At
 *  <=560px tall the flow shrinks and scrolls internally instead; taller
 *  viewports keep the single body scroller. */
const FLOW_SHORT_VIEWPORT_CLASS =
  "[@media(max-height:560px)]:shrink! [@media(max-height:560px)]:min-h-0! [@media(max-height:560px)]:overflow-y-auto!";

/** Severity → badge tone + uppercase label used in the compact log rows. */
const SEV_BADGE: Record<MarketAlert["severity"], { color: "primary" | "secondary" | "success" | "error" | "warning" | "info"; label: string }> = {
  info: { color: "info", label: "Info" },
  watch: { color: "warning", label: "Watch" },
  alert: { color: "warning", label: "Alert" },
  critical: { color: "error", label: "Critical" },
};

/** Fast-move severities are a narrower set than `MarketAlert` (warning, not watch). */
const BLAST_SEV_BADGE: Record<NiftyBlast["severity"], { color: "error" | "warning"; label: string }> = {
  warning: { color: "warning", label: "Warning" },
  alert: { color: "warning", label: "Alert" },
  critical: { color: "error", label: "Critical" },
};

export function ReportAlertPanel(props: ReportAlertPanelProps) {
  const store = useNiftyReport();
  const arming = () => store.alerts.armingTrail();
  const displayed = () => store.alerts.displayedTrail();
  const blasts = () => store.alerts.blastTrail();

  const oiPoints = () => store.data.oiPoints();
  const flowSeries = createMemo(() => buildFlowSeries(store.data.tapeRows()));

  const SPARK_W = 100;
  const SPARK_H = 34;

  const spotSpark = createMemo(() => {
    const points = (store.data.oiPoints() ?? [])
      .slice(-60)
      .filter(
        (p) =>
          typeof p.spot === "number" && Number.isFinite(p.spot) && (p.spot as number) > 0,
      );
    if (points.length < 2) return null;
    const values = points.map((p) => p.spot as number);
    const min = Math.min(...values);
    const max = Math.max(...values);
    const span = max - min || 1;
    const polyline = values
      .map((value, i) => {
        const x = (i / (values.length - 1)) * SPARK_W;
        const y = SPARK_H - ((value - min) / span) * (SPARK_H - 2) - 1;
        return `${x.toFixed(2)},${y.toFixed(2)}`;
      })
      .join(" ");
    return {
      polyline,
      last: values[values.length - 1],
      change: values[values.length - 1] - values[0],
      count: values.length,
      from: points[0].t,
      to: points[points.length - 1].t,
    };
  });

  /** Latest finite chain10s spot, for the live outcome on arming rows. */
  const latestSpot = createMemo(() => {
    const points = oiPoints();
    for (let i = points.length - 1; i >= 0; i--) {
      const spot = points[i]?.spot;
      if (typeof spot === "number" && Number.isFinite(spot)) return spot;
    }
    return null;
  });

  const spotText = (value: number) =>
    value.toLocaleString("en-IN", { maximumFractionDigits: 1 });
  const changeText = (value: number) =>
    `${value >= 0 ? "+" : "−"}${Math.abs(value).toFixed(1)}`;
  const istClock = (iso: string) => {
    const time = iso.slice(11, 19);
    return /^\d{2}:\d{2}:\d{2}$/.test(time) ? time : iso;
  };

  const preMove = () => store.data.preMove();
  const preTooltip = () => {
    const score = preMove();
    return score.components.length
      ? score.components
          .map((c) => `${c.points > 0 ? "+" : ""}${c.points} ${c.label} — ${c.detail}`)
          .join("\n")
      : "No qualifying components";
  };
  const preLine = () => {
    const score = preMove();
    const components = score.components
      .filter((c) => c.points > 0)
      .map((c) => `${c.label} +${c.points}`)
      .join(", ") || "no qualifying components";
    const needed = PREMOVE_ARMED - score.score;
    if (score.state === "armed") {
      return `PRE ${score.score}/${score.max} ARMED · ${components}`;
    }
    return `PRE ${score.score}/${score.max} ${score.state.toUpperCase()} · needs ${needed} · ${components}`;
  };
  const preMoveDown = () => store.data.preMoveDown();
  const preDownTooltip = () => {
    const score = preMoveDown();
    return score.components.length
      ? score.components
          .map((c) => `${c.points > 0 ? "+" : ""}${c.points} ${c.label} — ${c.detail}`)
          .join("\n")
      : "No qualifying components";
  };
  const preDownLine = () => {
    const score = preMoveDown();
    const components = score.components
      .filter((c) => c.points > 0)
      .map((c) => `${c.label} +${c.points}`)
      .join(", ") || "no qualifying components";
    const needed = PREMOVE_ARMED - score.score;
    if (score.state === "armed") {
      return `PRE-DOWN ${score.score}/${score.max} ARMED · ${components}`;
    }
    return `PRE-DOWN ${score.score}/${score.max} ${score.state.toUpperCase()} · needs ${needed} · ${components}`;
  };

  const mode = () => store.selection.mode();
  const selectedDate = () => store.selection.date();
  const symbolOf = () => {
    try {
      return String(store.selection.symbol?.() ?? "NIFTY");
    } catch {
      return "NIFTY";
    }
  };
  const clearedKeyFor = (activeMode: string, activeDate: string, sym: string) =>
    alertClearedStorageKey(
      sym,
      activeMode,
      activeMode === "eod" ? activeDate : todayISTDate(),
    );
  const [historyArming, setHistoryArming] = createSignal<NiftyArmingEvent[]>([]);
  const [historyLoading, setHistoryLoading] = createSignal(false);
  const [historyBlasts, setHistoryBlasts] = createSignal<NiftyBlast[]>([]);
  const [liveArming, setLiveArming] = createSignal<NiftyArmingEvent[]>([]);
  const [liveBlasts, setLiveBlasts] = createSignal<NiftyBlast[]>([]);
  /** Epoch-ms view-clear marker; arming/fast rows at or before it are hidden. */
  const [clearedBefore, setClearedBefore] = createSignal(0);

  createEffect(() => {
    const activeMode = mode();
    const activeDate = selectedDate();
    const sym = symbolOf();
    setClearedBefore(loadClearedBefore(clearedKeyFor(activeMode, activeDate, sym)));
  });
  /** `all` renders every log source; `arming`/`oi`/`fast` hide the rest. */
  const [filter, setFilter] = createSignal<"all" | "arming" | "oi" | "fast">("all");

  // EOD arming is read back from the recorded log. Switching date aborts the
  // previous request so a slow response cannot repaint another session.
  createEffect(() => {
    const activeMode = mode();
    const activeDate = selectedDate();
    if (activeMode !== "eod" || !activeDate) {
      setHistoryArming([]);
      setHistoryLoading(false);
      return;
    }
    let alive = true;
    const controller = new AbortController();
    setHistoryArming([]);
    setHistoryLoading(true);
    void fetchNiftyArmingHistory(activeDate, 200, controller.signal).then((history) => {
      if (!alive) return;
      setHistoryArming(history.events);
      setHistoryLoading(false);
    });
    onCleanup(() => {
      alive = false;
      controller.abort();
    });
  });

  // EOD mode also loads the selected date's full-day blast history
  // (lookback_min=1440) and merges it with the live blast trail by
  // `kind:side:t` so nothing recorded for the day is lost.
  createEffect(() => {
    const activeMode = mode();
    const activeDate = selectedDate();
    if (activeMode !== "eod" || !activeDate) {
      setHistoryBlasts([]);
      return;
    }
    let alive = true;
    const controller = new AbortController();
    setHistoryBlasts([]);
    void fetchNiftyBlasts(1440, 200, controller.signal, activeDate).then((rows) => {
      if (!alive) return;
      setHistoryBlasts(rows);
    });
    onCleanup(() => {
      alive = false;
      controller.abort();
    });
  });

  // Live mode reads today's forever records (the backend persists intraday
  // arming events and recomputes blasts from the chain10s record) so the
  // drawer survives a reload, then polls every 60s. Reading the date/symbol
  // here makes a change abort and restart the fetch; a failed fetch resolves
  // empty upstream and any rejection is swallowed — in-memory rows remain.
  // Both endpoints are NIFTY-only, so generic underlyings (SENSEX/RELIANCE)
  // never fetch them: their live rows stay exactly the in-memory trail (the
  // merge below is then identity over empty backend lists).
  createEffect(() => {
    const activeMode = mode();
    selectedDate();
    const activeSymbol = symbolOf();
    if (activeMode !== "live" || activeSymbol !== "NIFTY") {
      setLiveArming([]);
      setLiveBlasts([]);
      return;
    }
    let alive = true;
    const controller = new AbortController();
    const load = () => {
      if (!alive) return;
      const today = todayISTDate();
      if (!today) return;
      void fetchNiftyArmingHistory(today, 200, controller.signal)
        .then((history) => {
          if (alive) setLiveArming(history?.events ?? []);
        })
        .catch(() => {
          if (alive) setLiveArming([]);
        });
      void fetchNiftyBlasts(sessionLookbackMin(), 200, controller.signal, today)
        .then((rows) => {
          if (alive) setLiveBlasts(rows ?? []);
        })
        .catch(() => {
          if (alive) setLiveBlasts([]);
        });
    };
    load();
    const timer = setInterval(load, 60_000);
    onCleanup(() => {
      alive = false;
      clearInterval(timer);
      controller.abort();
    });
  });

  const armingRows = (): ArmingRow[] => {
    const cleared = clearedBefore();
    const afterClear = (t: number) =>
      !(cleared > 0 && Number.isFinite(t) && t <= cleared);
    if (mode() !== "eod") {
      // Backend rows are today's forever record; an in-memory row is kept only
      // when no backend event sits within 30s of it (the same setup seen twice).
      const backend: ArmingRow[] = [];
      for (const event of liveArming()) {
        const t = Date.parse(event.t);
        if (!Number.isFinite(t)) continue;
        backend.push({
          id: event.id,
          t,
          score: event.score,
          max: event.max,
          reasons: event.reasons,
          phase: event.phase,
          side: backendSide(event),
          ignition: backendIgnition(event),
          spot: backendSpot(event),
        });
      }
      // Live memory rows from a previous day (SPA open across midnight)
      // drop before merging; backend rows are already today-scoped.
      const today = todayISTDate();
      const memory: ArmingRow[] = arming()
        .filter((alert) => msIsTodayIST(alert.t, today))
        .filter(
          (alert) =>
            !backend.some(
              (row) =>
                row.side === (alert.side ?? "up") &&
                Math.abs(row.t - alert.t) <= 30_000,
            ),
        )
        .map((alert) => ({
          id: alert.id,
          t: alert.t,
          score: alert.score,
          max: alert.max,
          reasons: alert.reasons,
          phase: "",
          side: alert.side ?? "up",
          ignition: alert.ignition === true,
          ...(typeof alert.spot === "number" && Number.isFinite(alert.spot)
            ? { spot: alert.spot }
            : {}),
        }));
      return [...backend, ...memory]
        .sort((a, b) => b.t - a.t)
        .filter((row) => afterClear(row.t))
        .slice(0, 50);
    }
    return [...historyArming()]
      .sort((a, b) => Date.parse(b.t) - Date.parse(a.t))
      .map((event) => ({
        id: event.id,
        t: Date.parse(event.t),
        score: event.score,
        max: event.max,
        reasons: event.reasons,
        phase: event.phase,
        side: backendSide(event),
        ignition: backendIgnition(event),
        spot: backendSpot(event),
      }))
      .filter((row) => afterClear(row.t));
  };
  /** `Live session` for the live trail, `Recorded <date>` for an EOD date's
   *  full-day history. Used by both the arming and the fast-move sections. */
  const sourceLabel = () =>
    mode() === "eod" && selectedDate() ? `Recorded ${selectedDate()}` : "Live session";
  const armingSource = sourceLabel;

  /** Fast moves shown in the drawer: the local trail merged (deduped by
   *  `kind:side:t`, the store's appendBlast key) with the recorded blasts —
   *  today's full session in live mode, the selected date's full day in EOD. */
  const fastRows = createMemo(() => {
    // Live local rows from a previous day drop before merging; recorded
    // rows are already scoped (today in live, selected date in EOD).
    const today = mode() === "eod" ? "" : todayISTDate();
    const local = today
      ? blasts().filter((b) => isTodayISTDate(sessionDateKey(b.t), today))
      : blasts();
    const recorded = mode() === "eod" ? historyBlasts() : liveBlasts();
    const seen = new Set<string>();
    const out: NiftyBlast[] = [];
    const add = (b: NiftyBlast) => {
      const key = `${b.kind}:${b.side ?? ""}:${b.t}`;
      if (seen.has(key)) return;
      seen.add(key);
      out.push(b);
    };
    for (const b of [...local, ...recorded]) add(b);
    out.sort((a, c) => Date.parse(c.t) - Date.parse(a.t));
    const cleared = clearedBefore();
    if (!(cleared > 0)) return out;
    return out.filter((b) => {
      const ms = Date.parse(b.t);
      return !(Number.isFinite(ms) && ms <= cleared);
    });
  });

  const showArming = () => filter() === "all" || filter() === "arming";
  const showOi = () => filter() === "all" || filter() === "oi";
  const showFast = () => filter() === "all" || filter() === "fast";

  const filteredCount = createMemo(() => {
    // Count the rows the sections actually render: merged backend + in-memory
    // arming in live mode, the recorded log in EOD mode.
    const armingCount = armingRows().length;
    const oiCount = displayed().length;
    const fastCount = fastRows().length;
    if (filter() === "arming") return armingCount;
    if (filter() === "oi") return oiCount;
    if (filter() === "fast") return fastCount;
    return armingCount + oiCount + fastCount;
  });

  const blastHm = (t: string) => {
    const ms = Date.parse(t);
    return Number.isFinite(ms) ? formatAlertHm(ms) : t;
  };

  /** Live directional outcome vs the latest spot: signed points in the
   *  row's direction (`+0` when flat). EOD rows and rows without a
   *  spot-at-alert (or with no latest spot yet) get no outcome. */
  const armingOutcome = (row: ArmingRow): { points: number; label: string } | null => {
    if (mode() !== "live" || row.spot === undefined || !Number.isFinite(row.spot)) {
      return null;
    }
    const latest = latestSpot();
    if (latest === null) return null;
    const directional = row.side === "down" ? row.spot - latest : latest - row.spot;
    const points = Math.round(directional);
    return { points, label: points >= 0 ? `+${points}` : `${points}` };
  };

  let panel: HTMLDivElement | undefined;
  const setPanel = (el: HTMLDivElement | undefined) => {
    panel = el;
  };

  const compactDrawer = typeof window !== "undefined" && window.innerWidth <= 899;

  let lastFocused: HTMLElement | null = null;
  // Focus the panel on open so keyboard users land inside the dialog, and put
  // focus back on the trigger when the drawer closes.
  onMount(() => {
    lastFocused =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    panel?.focus();
  });
  onCleanup(() => {
    if (lastFocused && document.contains(lastFocused)) lastFocused.focus();
  });

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || e.defaultPrevented) return;
    props.onClose();
  };

  const onOpen = (alert: MarketAlert) => {
    const href = safeExternalUrl(alert.href);
    if (href) {
      window.open(href, "_blank", "noopener");
      return;
    }
  };

  const sev = (alert: MarketAlert) => SEV_BADGE[alert.severity];

  return (
    <Portal>
      <Box
        ref={setPanel}
        data-testid="report-alert-panel"
        role="dialog"
        aria-label="Index Report alert log"
        tabIndex={-1}
        onKeyDown={onKeyDown}
        className="flex flex-col bg-fin-surface border-l border-fin-border outline-none overflow-hidden text-xs font-mono"
        style={{
          position: "fixed",
          right: 0,
          top: compactDrawer ? MOBILE_NAV_HEIGHT : 0,
          height: compactDrawer
            ? `calc(100dvh - ${MOBILE_NAV_HEIGHT})`
            : "100dvh",
          width: compactDrawer ? "100vw" : PANEL_WIDTH,
          "max-width": compactDrawer ? "100vw" : "380px",
          // Sit above the sticky mobile nav bar (z-[1299]) so the header is
          // visible at 390; the bar itself starts the viewport at 0.
          "z-index": 1500,
          ...(compactDrawer ? {} : { "padding-top": "4px" }),
        }}
      >
        <Box
          data-testid="report-alert-header"
          className="flex items-center gap-2 px-3 py-2 flex-shrink-0 min-w-0"
          style={{ "border-bottom": `1px solid ${palette.BORDER}` }}
        >
          <Text id="report-alert-title" size="sm" fw={700} span className="shrink-0">
            Alert log
          </Text>
          <Box className="flex-1 min-w-0">
            <Text
              data-testid="report-alert-count"
              size="xs"
              c="dimmed"
              span
              className="overflow-hidden whitespace-nowrap"
              title={`Arming events: ${armingRows().length} · Fast moves: ${fastRows().length} · OI bursts: ${displayed().length}`}
            >
              {filteredCount()} total
            </Text>
          </Box>
          <CloseButton data-testid="report-alert-close" onClick={props.onClose} />
        </Box>

        <Box
          data-testid="report-alert-controls"
          className="flex items-center gap-2 flex-wrap px-3 py-2 flex-shrink-0 min-w-0"
          style={{ "border-bottom": `1px solid ${palette.BORDER}` }}
        >
          <Box data-testid="report-alert-filter-row" className={`flex flex-wrap gap-1 min-w-0 ${FILTER_PRESSED_CLASS}`}>
            <Button
              data-testid="report-alert-filter-all"
              size="xs"
              variant="subtle"
              onClick={() => setFilter("all")}
              {...{ "aria-pressed": filter() === "all", "aria-label": "Show all alert sources" }}
            >
              All
            </Button>
            <Button
              data-testid="report-alert-filter-arming"
              size="xs"
              variant="subtle"
              onClick={() => setFilter("arming")}
              {...{ "aria-pressed": filter() === "arming", "aria-label": "Show arming events only" }}
            >
              Arming
            </Button>
            <Button
              data-testid="report-alert-filter-oi"
              size="xs"
              variant="subtle"
              onClick={() => setFilter("oi")}
              {...{ "aria-pressed": filter() === "oi", "aria-label": "Show OI bursts only" }}
            >
              OI
            </Button>
            <Button
              data-testid="report-alert-filter-fast"
              size="xs"
              variant="subtle"
              onClick={() => setFilter("fast")}
              {...{ "aria-pressed": filter() === "fast", "aria-label": "Show fast moves only" }}
            >
              Fast
            </Button>
          </Box>
          <Text
            data-testid="report-alert-source"
            size="xs"
            c="dimmed"
            span
            truncate
            className="min-w-0"
            title={mode() === "eod" ? `Recorded from the ${selectedDate()} log` : "Computed live in this session"}
          >
            {sourceLabel()}
          </Text>
          <Box className="flex-1 min-w-0" />
          <Button
            data-testid="report-alert-sound"
            size="xs"
            variant="subtle"
            onClick={store.alerts.toggleSound}
            {...{
              "aria-pressed": !store.alerts.soundMuted(),
              "aria-label": store.alerts.soundMuted()
                ? "Unmute alert sound"
                : "Mute alert sound",
            }}
          >
            {store.alerts.soundMuted() ? "🔕" : "🔔"}
          </Button>
          <Button
            data-testid="report-alert-critical"
            size="xs"
            variant="subtle"
            className={TOGGLE_PRESSED_CLASS}
            onClick={store.alerts.toggleCriticalOnly}
            {...{ "aria-pressed": store.alerts.criticalOnly() }}
            title="Show only critical OI bursts"
          >
            Critical
          </Button>
          <Button
            data-testid="report-alert-clear"
            size="xs"
            variant="subtle"
            onClick={() => {
              // View-clear only: persist the marker so reloaded backend rows
              // at or before now stay hidden; the forever record is untouched.
              // The OI trail's own clear removes its storage key.
              const nowMs = Date.now();
              saveClearedBefore(
                clearedKeyFor(mode(), selectedDate(), symbolOf()),
                nowMs,
              );
              setClearedBefore(nowMs);
              store.alerts.clearTrail();
              store.alerts.clearArmingTrail();
              store.alerts.clearBlastTrail();
              setHistoryArming([]);
              setHistoryBlasts([]);
              setLiveArming([]);
              setLiveBlasts([]);
            }}
            title="Clear the session alert log"
          >
            Clear all
          </Button>
          <Box className="flex-1 min-w-0" />
          <Text data-testid="report-alert-note" size="xs" c="dimmed" span className="whitespace-normal">
            Session log — arming, fast moves and OI bursts for this report session.
          </Text>
        </Box>

        <Box
          data-testid="report-alert-flow"
          className={`flex flex-col gap-2 px-3 py-2 flex-shrink-0 min-w-0 ${FLOW_SHORT_VIEWPORT_CLASS}`}
          style={{ "border-bottom": `1px solid ${palette.BORDER}` }}
        >
          <Box className="flex items-center justify-between gap-2 min-w-0">
            <Text
              data-testid="report-alert-flow-label"
              size="xs"
              fw={700}
              c="dimmed"
              span
              className="tracking-[0.04em] whitespace-nowrap"
            >
              Live flow
            </Text>
            <Text data-testid="report-alert-flow-note" size="xs" c="dimmed" span truncate className="min-w-0">
              spot · 1m OI · cumulative flow
            </Text>
          </Box>

          <Show
            when={spotSpark()}
            fallback={
              <Text data-testid="report-alert-flow-empty" size="xs" c="dimmed">
                Waiting for 10s spot flow…
              </Text>
            }
          >
            {(spark) => (
              <Box className="flex items-center gap-2 min-w-0">
                <svg
                  data-testid="report-alert-sparkline"
                  class="flex-1 min-w-0"
                  style={{ width: "100%" }}
                  viewBox={`0 0 ${SPARK_W} ${SPARK_H}`}
                  height={SPARK_H}
                  preserveAspectRatio="none"
                  role="img"
                  aria-label={`Spot ${spotText(spark().last)} ${changeText(spark().change)} over ${spark().count} snapshots`}
                >
                  <title>{`${istClock(spark().from)} → ${istClock(spark().to)} IST`}</title>
                  <polyline
                    points={spark().polyline}
                    fill="none"
                    stroke={spark().change >= 0 ? palette.POSITIVE : palette.NEGATIVE}
                    stroke-width="1.5"
                    vector-effect="non-scaling-stroke"
                  />
                </svg>
                <Text
                  data-testid="report-alert-spot-last"
                  size="xs"
                  fw={700}
                  span
                  className="shrink-0 whitespace-nowrap tabular-nums font-mono"
                >
                  {spotText(spark().last)}
                </Text>
                <Text
                  data-testid="report-alert-spot-change"
                  size="xs"
                  fw={700}
                  span
                  className="shrink-0 whitespace-nowrap tabular-nums font-mono"
                  style={{
                    color: spark().change >= 0 ? palette.POSITIVE : palette.NEGATIVE,
                  }}
                >
                  {changeText(spark().change)}
                </Text>
              </Box>
            )}
          </Show>

          <Box data-testid="report-alert-strip-fit" className={`min-w-0 ${STRIP_FIT_CLASS}`}>
            <Nifty10sStrip points={oiPoints()} />
          </Box>
          {/* One row is the replay playhead (or the first poll); it has no line
              to draw and would paint one full-width gamma cell. */}
          <Show
            when={flowSeries().points.length !== 1}
            fallback={
              <Text data-testid="report-alert-flow-no-tape" size="xs" c="dimmed">
                Not enough tape for a flow line
              </Text>
            }
          >
            <NiftyFlowChart series={flowSeries()} height={52} />
          </Show>

          <Text
            data-testid="report-alert-premove"
            data-state={preMove().state}
            size="xs"
            span
            className="min-w-0 whitespace-normal break-words"
            title={preTooltip()}
            style={{
              color:
                preMove().state === "armed"
                  ? palette.POSITIVE
                  : preMove().state === "watch"
                    ? palette.WARNING
                    : palette.TEXT_MUTED,
            }}
          >
            {preLine()}
          </Text>

          <Text
            data-testid="report-alert-premove-down"
            data-state={preMoveDown().state}
            size="xs"
            span
            className="min-w-0 whitespace-normal break-words"
            title={preDownTooltip()}
            style={{
              color:
                preMoveDown().state === "armed"
                  ? palette.NEGATIVE
                  : preMoveDown().state === "watch"
                    ? palette.WARNING
                    : palette.TEXT_MUTED,
            }}
          >
            {preDownLine()}
          </Text>
        </Box>

        <Box
          data-testid="report-alert-body"
          role="region"
          aria-label="Alert log entries"
          tabIndex={0}
          className="flex flex-col flex-1 min-h-0 overflow-y-auto"
        >
        <Show when={showArming()}>
          <Box data-testid="report-alert-section-arming" className="px-3 py-2 flex-shrink-0 min-w-0">
          <Box className="flex items-baseline gap-2 min-w-0">
            <Text
              data-testid="report-alert-section-arming-label"
              size="xs"
              fw={700}
              c="dimmed"
              span
              className="tracking-[0.04em] whitespace-nowrap"
            >
              Setup arming
            </Text>
            <Text
              data-testid="report-alert-arming-source"
              size="xs"
              c="dimmed"
              span
              truncate
              className="min-w-0"
              title={mode() === "eod" ? "Recorded from the backend arming log" : "Computed live in this session"}
            >
              {armingSource()}
            </Text>
          </Box>
          <Box data-testid="report-alert-arming-list" className="flex flex-col gap-1 min-w-0">
            <Show
              when={!(mode() === "eod" && historyLoading())}
              fallback={
                <Text data-testid="report-alert-arming-loading" size="xs" c="dimmed">
                  Loading recorded arming…
                </Text>
              }
            >
              <Show
                when={armingRows().length > 0}
                fallback={
                  <Text data-testid="report-alert-arming-empty" size="xs" c="dimmed">
                    {mode() === "eod" ? "No arming events recorded" : "No arming events yet"}
                  </Text>
                }
              >
                <For each={armingRows()}>{(alert) => (
                  <Box
                    key={alert.id}
                    data-testid="report-alert-arming-row"
                    className="flex flex-col gap-1 px-2 py-1.5 min-w-0"
                    style={{ "border-bottom": `1px solid ${palette.BORDER_SUBTLE}` }}
                  >
                    <Box className="flex items-center gap-2 min-w-0">
                      <Text
                        data-testid="report-alert-arming-time"
                        size="xs"
                        c="dimmed"
                        span
                        className="shrink-0 whitespace-nowrap font-mono tabular-nums"
                      >
                        {formatAlertTime(alert.t)}
                      </Text>
                      <Badge
                        data-testid="report-alert-arming-side"
                        size="xs"
                        variant="filled"
                        color={alert.side === "down" ? "error" : "success"}
                        className="shrink-0"
                      >
                        {alert.side === "down" ? "DOWN" : "UP"}
                      </Badge>
                      <Show when={alert.ignition}>
                        <Badge
                          data-testid="report-alert-arming-ignition"
                          size="xs"
                          variant="filled"
                          color="warning"
                          className="shrink-0"
                        >
                          IGNITION
                        </Badge>
                      </Show>
                      <Box className="flex-1" />
                      <Show when={armingOutcome(alert)}>
                        {(outcome) => (
                          <Text
                            data-testid="report-alert-arming-outcome"
                            size="xs"
                            span
                            className="shrink-0 whitespace-nowrap font-semibold font-mono tabular-nums"
                            style={{
                              color: outcome().points >= 0 ? palette.POSITIVE : palette.NEGATIVE,
                            }}
                          >
                            {outcome().label}
                          </Text>
                        )}
                      </Show>
                    </Box>
                    <Box className="flex items-baseline gap-2 min-w-0">
                      <Text
                        data-testid="report-alert-arming-score"
                        size="xs"
                        className="shrink-0 whitespace-nowrap"
                      >
                        {alert.score} / {alert.max}
                        <Show when={alert.spot !== undefined ? alert.spot : null}>
                          {(spot) => (
                            <span data-testid="report-alert-arming-spot">
                              {" · @ "}
                              {spotText(spot())}
                            </span>
                          )}
                        </Show>
                      </Text>
                      <Text
                        data-testid="report-alert-arming-reasons"
                        size="xs"
                        c="dimmed"
                        className="flex-1 min-w-0 whitespace-normal break-words"
                        title={alert.reasons.join(" · ")}
                      >
                        {alert.reasons.join(" · ")}
                      </Text>
                    </Box>
                  </Box>
                )}</For>
              </Show>
            </Show>
          </Box>
        </Box>
        </Show>

        <Show when={showOi()}>
          <Box data-testid="report-alert-section-oi" className="px-3 pb-3 flex-shrink-0 min-w-0">
          <Text
            data-testid="report-alert-section-oi-label"
            size="xs"
            fw={700}
            c="dimmed"
            span
            className="tracking-[0.04em] whitespace-nowrap"
          >
            OI bursts
          </Text>
          <Box
            data-testid="report-alert-log-wrap"
            className="flex flex-col min-w-0"
          >
            <Show
              when={displayed().length > 0}
              fallback={
                <Text data-testid="report-alert-oi-empty" size="xs" c="dimmed">
                  No OI bursts yet
                </Text>
              }
            >
              <Box data-testid="report-alert-list" className="flex flex-col min-w-0">
                <For each={displayed()}>{(alert) => (
                  <Box
                    key={alert.id}
                    data-testid="report-alert-list-row"
                    className="flex items-start gap-2 px-2 py-1.5 min-w-0 cursor-pointer hover:bg-fin-surface-alt"
                    style={{ "border-bottom": `1px solid ${palette.BORDER_SUBTLE}` }}
                    onClick={() => onOpen(alert)}
                  >
                    <Badge
                      data-testid="report-alert-list-severity"
                      size="xs"
                      variant="filled"
                      color={sev(alert).color}
                      title={`${sev(alert).label} — ${alert.title}`}
                    >
                      {sev(alert).label}
                    </Badge>
                    <Box className="flex-1 min-w-0">
                      <Box
                        className="flex items-center gap-1 min-w-0 overflow-hidden"
                      >
                        <Text
                          size="xs"
                          span
                          fw={700}
                          truncate
                          title={displaySymbol(alert.symbol)}
                        >
                          {displaySymbol(alert.symbol)}
                        </Text>
                        <Text
                          size="xs"
                          c="dimmed"
                          span
                          className="shrink-0 whitespace-nowrap"
                          title={formatAlertTime(alert.ts)}
                        >
                          {formatAlertHm(alert.ts)}
                        </Text>
                      </Box>
                      <Text
                        size="xs"
                        truncate
                        className="block"
                        title={alert.title}
                      >
                        {alert.title}
                      </Text>
                      <Show when={alert.detail}>
                        <Text
                          size="xs"
                          c="dimmed"
                          truncate
                          className="block"
                          title={alert.detail}
                        >
                          {alert.detail}
                        </Text>
                      </Show>
                    </Box>
                  </Box>
                )}</For>
              </Box>
            </Show>
          </Box>
        </Box>
        </Show>

        <Show when={showFast()}>
          <Box data-testid="report-alert-section-fast" className="px-3 pb-3 flex-shrink-0 min-w-0">
          <Text
            data-testid="report-alert-section-fast-label"
            size="xs"
            fw={700}
            c="dimmed"
            span
            className="tracking-[0.04em] whitespace-nowrap"
          >
            Fast moves
          </Text>
          <Box
            data-testid="report-alert-fast-wrap"
            className="flex flex-col min-w-0"
          >
            <Show
              when={fastRows().length > 0}
              fallback={
                <Text data-testid="report-alert-fast-empty" size="xs" c="dimmed">
                  No fast-move blasts yet
                </Text>
              }
            >
              <Box data-testid="report-alert-fast-list" className="flex flex-col min-w-0">
                <For each={fastRows()}>{(blast) => (
                  <Box
                    key={`${blast.kind}:${blast.side ?? ""}:${blast.t}`}
                    data-testid="report-alert-fast-row"
                    className="flex items-start gap-2 px-2 py-1.5 min-w-0"
                    style={{ "border-bottom": `1px solid ${palette.BORDER_SUBTLE}` }}
                  >
                    <Badge
                      data-testid="report-alert-fast-severity"
                      size="xs"
                      variant="filled"
                      color={BLAST_SEV_BADGE[blast.severity].color}
                      title={`${BLAST_SEV_BADGE[blast.severity].label} — ${blast.label}`}
                    >
                      {BLAST_SEV_BADGE[blast.severity].label}
                    </Badge>
                    <Box className="flex-1 min-w-0">
                      <Box className="flex items-center gap-1 min-w-0 overflow-hidden">
                        <Text
                          data-testid="report-alert-fast-kind"
                          size="xs"
                          span
                          c="dimmed"
                          className="shrink-0 whitespace-nowrap"
                        >
                          {blast.kind.toUpperCase()}
                          {blast.side ? ` · ${blast.side}` : ""}
                        </Text>
                        <Text
                          data-testid="report-alert-fast-time"
                          size="xs"
                          c="dimmed"
                          span
                          className="shrink-0 whitespace-nowrap"
                        >
                          {blastHm(blast.t)}
                        </Text>
                      </Box>
                      <Text
                        data-testid="report-alert-fast-label"
                        size="xs"
                        fw={700}
                        truncate
                        className="block"
                        title={blast.label}
                      >
                        {blast.label}
                      </Text>
                      <Text
                        data-testid="report-alert-fast-detail"
                        size="xs"
                        c="dimmed"
                        truncate
                        className="block"
                        title={blast.detail}
                      >
                        {blast.detail}
                      </Text>
                    </Box>
                  </Box>
                )}</For>
              </Box>
            </Show>
          </Box>
        </Box>
        </Show>
        </Box>
      </Box>
    </Portal>
  );
}
