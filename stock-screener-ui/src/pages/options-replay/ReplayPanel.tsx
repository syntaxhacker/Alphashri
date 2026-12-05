import { createEffect, createMemo, createResource, createSignal, For, onCleanup, onMount, Show, untrack, type JSX } from "solid-js";
import { useNavigate } from "@solidjs/router";
import {
  Alert, Badge, Box, Button, Paper, Select, Slider, Tab, Tabs, TabsList, TabsPanel, Text,
  TextInput, ToolbarRow, useMediaQuery, TYPE_CLASS, typeStyle,
} from "@/ui";
import { showNotification } from "@/ui/notifications";
import { EmptyState, InlineLoader } from "@/components/common/states";
import { PayoffHeatmap } from "@/components/options/PayoffHeatmap";
import { PayoffTable } from "@/components/options/PayoffTable";
import { PayoffWorkbench } from "@/components/options/PayoffWorkbench";
import { formatExpiryLabel } from "@/components/options/payoffHeatmapOption";
import { TradingViewChart } from "@/components/chart/TradingViewChart";
import {
  legCandleKey,
  legCandleLabel,
  legCandleMarkLines,
  legCandleMarkers,
  legMark,
  toChartCandles,
} from "./legCandles";
import { createECharts } from "../report/echartsSolid";
import {
  fetchReplayFrames,
  fetchReplaySessions,
  placeOptionPaperOrder,
  previewOptionPaperOrder,
} from "@/api/optionsPaper";
import {
  getOptionsPaperState,
  setPendingOrder,
  setReplay,
  setReplayError,
  setReplayLoading,
  upsertPosition,
} from "@/state/optionsPaper";
import { optionsDockState } from "@/state/optionsDock";
import type {
  OptionPaperOrderRequest,
  OptionReplayResult,
  ReplayCoverage,
  ReplayFrame,
  ReplaySession,
} from "@/types/optionsPaper";
import { optionsReplayViewAt, payoffAtSpot } from "@/utils/optionsReplayView";
import { SESSION_END_MIN, SESSION_MINUTES, SESSION_START_MIN } from "@/utils/marketClock";
import * as palette from "@/ui/palette";
import { pathChartOption } from "./replayCharts";
import { reducedMotionClass, transitionClass } from "./replayMotion";

export interface ReplayPanelProps {
  positionId?: number | null;
  /** Route hints so a deep link still identifies the structure in the header. */
  hintUnderlying?: string;
  hintExpiry?: string;
  /** Fixed close time from `?endTs=`, ISO-8601 with the IST offset. */
  endTs?: string | null;
  /** Standalone page: a symbol-only link becomes a replay launcher. */
  enableLauncher?: boolean;
  onCommitted?: (id: number) => void;
}

const SPEEDS = [1, 5, 15, 60];

function tone(value: number): string {
  return value > 0 ? palette.POSITIVE : value < 0 ? palette.NEGATIVE : palette.TEXT_MUTED;
}

function signed(value: number): string {
  // Fin-app form: sign first, then ₹ (`-₹1,842.75`, `+₹6,945.25`, `₹0`) —
  // never `₹-…`. The amount itself is always the absolute value.
  const sign = value > 0 ? "+" : value < 0 ? "-" : "";
  return `${sign}₹${Math.abs(value).toLocaleString("en-IN", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  })}`;
}

type ViewTab = "table" | "matrix" | "path" | "payoff";

const RANGE_STEPS = [5, 8, 12, 20] as const;
const DEFAULT_RANGE_INDEX = 1;

/**
 * The dense table's bottom strip uses trading-desk labels; translate them to
 * the replay workstation's chart tabs instead of inventing a second tab set.
 */
function bottomViewToTab(view: string): ViewTab {
  const key = view.toLowerCase().replace(/[\s_\-./%$]+/g, "");
  if (key.includes("table")) return "table";
  if (key.includes("graph")) return "matrix";
  if (key.includes("contractvalue") || key.includes("maxrisk")) return "payoff";
  if (key.includes("pnl")) return "path";
  return "table";
}

/** HH:MM of an ISO timestamp; the wire already carries the IST offset. */
function clockOf(iso: string | null | undefined): string | null {
  const match = iso ? /T(\d{2}:\d{2})/.exec(iso) : null;
  return match ? match[1] : null;
}

function minuteOf(clock: string): number {
  return Number(clock.slice(0, 2)) * 60 + Number(clock.slice(3, 5));
}

/** Exchange-local (IST) calendar day and clock for "today" defaults. */
function istTodayKey(date: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(date);
}

function istNowClock(date: Date = new Date()): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

/** Default replay entry: the session open, never a hardcoded past instant. */
const REPLAY_ENTRY_CLOCK = "09:15";
const REPLAY_EXIT_CLOCK = "15:00";

function isoAt(day: string, clock: string): string {
  return `${day}T${clock}:00+05:30`;
}

/**
 * One human line for the recorded window: the exact first/last times and gap
 * count stay, while the ISO plumbing and the silent tail become a sentence.
 */
export function coverageLine(coverage: ReplayCoverage): string {
  const first = clockOf(coverage.first);
  const last = clockOf(coverage.last);
  const gaps = `${coverage.gaps} gap${coverage.gaps === 1 ? "" : "s"}`;
  if (!first || !last) return `No priced minutes recorded · ${gaps}.`;
  const parts = [
    `${first}–${last} priced`,
    `${coverage.frames} of ${SESSION_MINUTES} minutes`,
    gaps,
  ];
  if (minuteOf(first) > SESSION_START_MIN) parts.push(`no data before ${first}`);
  if (minuteOf(last) < SESSION_END_MIN) parts.push(`no data after ${last}`);
  return parts.join(" · ");
}

/** Accept both a step index (0-3) and a percentage (5/8/12/20, or 0.08). */
function rangeValueToIndex(value: number): number | null {
  if (!Number.isFinite(value)) return null;
  if (Number.isInteger(value) && value >= 0 && value < RANGE_STEPS.length) return value;
  const pct = value > 0 && value <= 1 ? value * 100 : value;
  let best = 0;
  for (let i = 1; i < RANGE_STEPS.length; i += 1) {
    if (Math.abs(RANGE_STEPS[i] - pct) < Math.abs(RANGE_STEPS[best] - pct)) best = i;
  }
  return best;
}

/** Explanations travel with every placeholder, so a bare "—" never stands alone. */
const NO_PAYOFF_NOTE = "No payoff curve — no priced frames were returned.";

/**
 * Transport/parser messages are kept out of the primary alert copy. They stay
 * available as a native tooltip on the message and in a collapsed detail line.
 */
const LOAD_ERROR_COPY =
  "Couldn't load this replay. The recorded frames aren't available right now — reopen the structure from the Options Dock and try again.";
const COMMIT_ERROR_COPY =
  "Couldn't commit this structure to the paper book. No order was placed — try again.";
const CHART_ERROR_COPY =
  "The P&L chart couldn't be drawn. The payoff figures below are still current.";
/** Full explanation behind the compact IV status in the playback row. */
const IV_BANNER_TEXT = "No IV quote in the recorded chain — payoff shows intrinsic P&L only.";

interface MatrixExpiry {
  date: string;
  label: string;
  projected: boolean;
}

function nthWeekdayOfMonth(year: number, month: number, weekday: number, nth: number): number {
  const first = new Date(Date.UTC(year, month, 1));
  const offset = (weekday - first.getUTCDay() + 7) % 7;
  const day = 1 + offset + (nth - 1) * 7;
  const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return day <= daysInMonth ? day : day - 7;
}

/**
 * Monthly expiries keep the source expiry's weekday and ordinal (e.g. the third
 * Friday) for the next three months. These are calendar projections only — no
 * premium, IV or price is ever invented from them.
 */
export function projectedMonthlyExpiries(iso: string | null, count = 3): MatrixExpiry[] {
  if (!iso || !/^\d{4}-\d{2}-\d{2}$/.test(iso)) return [];
  const base = new Date(`${iso}T00:00:00Z`);
  if (Number.isNaN(base.getTime())) return [];
  const weekday = base.getUTCDay();
  const ordinal = Math.floor((base.getUTCDate() - 1) / 7) + 1;
  const out: MatrixExpiry[] = [];
  for (let i = 1; i <= count; i += 1) {
    const monthIndex = base.getUTCMonth() + i;
    const year = base.getUTCFullYear() + Math.floor(monthIndex / 12);
    const month = ((monthIndex % 12) + 12) % 12;
    const day = nthWeekdayOfMonth(year, month, weekday, ordinal);
    const date = `${year}-${String(month + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    out.push({ date, label: `${date} · projected`, projected: true });
  }
  return out;
}

function matrixExpiries(expiry: string | null, symbol?: string | null): MatrixExpiry[] {
  // The dock is app-wide and polls a live chain. Its expiries only describe the
  // replay structure when it holds that underlying; otherwise they are foreign
  // dates with no recorded chain for this payoff.
  const dockSymbol = optionsDockState.symbol;
  const matches = !dockSymbol || !symbol || dockSymbol.toUpperCase() === symbol.toUpperCase();
  const known = matches
    ? optionsDockState.expiries
        .filter((entry) => entry.date)
        .map((entry) => ({ date: entry.date, label: entry.date, projected: false }))
    : [];
  return known.length > 0 ? known : projectedMonthlyExpiries(expiry);
}

/**
 * The preview handed across the dock→replay navigation is cached in one global
 * slot. Underlying + expiry alone are not its identity: a different entry date
 * or a different leg set with the same expiry produces different frames.
 */
function samePreviewStructure(
  replay: OptionReplayResult,
  pending: OptionPaperOrderRequest | null,
): boolean {
  if (!pending || replay.frames.length === 0) return false;
  if (replay.underlying.toUpperCase() !== pending.underlying.toUpperCase()) return false;
  if (replay.expiry.slice(0, 10) !== pending.expiry.slice(0, 10)) return false;
  if ((replay.source === "replay") !== (pending.source === "replay")) return false;
  if (pending.source === "replay" && pending.entryTs) {
    const firstFrameDate = replay.frames[0].t.slice(0, 10);
    const entryDate = pending.entryTs.slice(0, 10);
    if (firstFrameDate && firstFrameDate !== entryDate) return false;
  }
  if (replay.legs.length !== pending.legs.length) return false;
  return replay.legs.every((leg, index) => {
    const input = pending.legs[index];
    return leg.action === input.action
      && leg.opt === input.opt
      && Number(leg.strike) === Number(input.strike)
      && leg.lots === input.lots;
  });
}

/** The replay window is one session; a future expiry clamps to the last frame. */
function frameIndexForExpiry(frames: readonly ReplayFrame[], expiry: string | null): number {
  if (frames.length === 0) return 0;
  if (expiry && /^\d{4}-\d{2}-\d{2}/.test(expiry)) {
    const day = expiry.slice(0, 10);
    const exact = frames.findIndex((frame) => frame.t.slice(0, 10) === day);
    if (exact >= 0) return exact;
    if (day < frames[0].t.slice(0, 10)) return 0;
    if (day > frames[frames.length - 1].t.slice(0, 10)) return frames.length - 1;
  }
  return frames.length - 1;
}

// (The old CompactStatGrid tiles are gone: the P&L strip is now plain
// label-over-value cells, so no shrink/divide neutralisers are needed.)

/** Keeps the raw exception one gesture away without making it the headline. */
function ErrorDetail(props: { detail: string | null }) {
  return (
    <Show when={props.detail}>
      <details className={`mt-1 ${TYPE_CLASS.micro}`}>
        <summary className="cursor-pointer">Technical detail</summary>
        <Text span size="xs" c="dimmed" className="block break-words">
          {props.detail}
        </Text>
      </details>
    </Show>
  );
}

function PlayGlyph() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="13"
      height="13"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d="M7 4v16l13 -8l-13 -8" />
    </svg>
  );
}

function PauseGlyph() {
  return (
    <svg
      viewBox="0 0 24 24"
      width="13"
      height="13"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d="M9 5v14M15 5v14" />
    </svg>
  );
}

function StatValue(props: { text: string; tooltip?: string; color?: string }) {
  return (
    <Text
      span
      className="block w-full font-mono tabular-nums"
      style={{ ...typeStyle("micro"), color: props.color }}
      title={props.tooltip ?? props.text}
    >
      {props.text}
    </Text>
  );
}

/**
 * One bordered section of the replay desk. Unlike CompactPanel its body is a
 * flex child with a definite zero min-height, so the ECharts cells actually
 * grow into the viewport instead of stopping at a fixed card height. The
 * header is one compact row — sections that name themselves per-row (legs,
 * playback) use a plain bordered Paper instead of paying for a title row.
 */
function WorkstationPanel(props: {
  title: string;
  testId: string;
  children: JSX.Element;
  className?: string;
}) {
  return (
    <Paper
      data-testid={props.testId}
      className={`flex flex-col min-w-0 min-h-0 overflow-hidden rounded-fin border border-fin-border-default bg-fin-surface ${props.className ?? ""}`}
    >
      {/* Inset rules are intentionally fainter than the section's own boundary:
          a full-contrast rule here would read as a second border-on-border. */}
      <Box className="flex items-center shrink-0 min-w-0 px-3 py-1.5 border-b border-fin-border-subtle">
        <Text
          fw={700}
          className="uppercase truncate"
          title={props.title}
          style={{
            ...typeStyle("label"),
            "font-family": palette.MONO,
            "letter-spacing": "0.08em",
            "line-height": "1.2",
            color: "var(--color-fin-primary)",
          }}
        >
          {props.title}
        </Text>
      </Box>
      <Box className="flex flex-col flex-1 min-h-0 min-w-0 p-2 gap-2">
        {props.children}
      </Box>
    </Paper>
  );
}

export function ReplayPanel(props: ReplayPanelProps) {
  const [replayResult, setReplayResult] = createSignal<OptionReplayResult | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [storeError, setStoreError] = createSignal<string | null>(null);
  const [index, setIndex] = createSignal(0);
  const [playing, setPlaying] = createSignal(false);
  const [speed, setSpeed] = createSignal(15);
  /** Raw transport detail; never rendered as the primary message. */
  const [localError, setLocalError] = createSignal<string | null>(null);
  const [commitBlocked, setCommitBlocked] = createSignal<string | null>(null);
  const [chartError, setChartError] = createSignal<string | null>(null);
  const [committedId, setCommittedId] = createSignal<number | null>(null);
  /** The dock stores ATM IV in vol points; the matrix model wants decimal vol. */
  const chainIv = (): number | null => {
    const recorded = getOptionsPaperState().pendingOrder?.atmIv;
    const dockSymbol = optionsDockState.symbol;
    const dockMatches = !dockSymbol || dockSymbol.toUpperCase() === symbolLabel().toUpperCase();
    // A live chain for another underlying (or a 0 IV meaning "no quote") must
    // never outrank the IV recorded with the preview.
    const candidates = dockMatches
      ? [optionsDockState.chain?.atmIv, recorded]
      : [recorded];
    return candidates.find((value) =>
      typeof value === "number" && Number.isFinite(value) && value > 0) ?? null;
  };
  const ivUnavailable = () => chainIv() === null;
  // The payoff workbench is the primary view: a dock-style payoff line plus a
  // KPI strip, reachable regardless of IV. The table/matrix/path panels stay as
  // secondary (ADVANCED) tabs. No IV no longer auto-selects a different tab.
  const [viewTab, setViewTab] = createSignal<ViewTab>("payoff");
  const [rangeIndex, setRangeIndex] = createSignal<number>(DEFAULT_RANGE_INDEX);
  const [selectedExpiry, setSelectedExpiry] = createSignal<string | null>(null);
  const [cellNote, setCellNote] = createSignal<string | null>(null);
  const isNarrow = useMediaQuery("(max-width: 639px)");
  // The slider/readout rows are single nowrap lines; below 480px they must be
  // decomposed into stacked rows so the complete timestamps and labels are read.
  const isCompact = useMediaQuery("(max-width: 479px)");
  const navigate = useNavigate();
  const pathChart = createECharts();

  const result = replayResult;
  const structure = () => result() ?? getOptionsPaperState().pendingOrder;
  const hasStructure = () => Boolean(structure()?.underlying);
  const symbolLabel = () =>
    structure()?.underlying || props.hintUnderlying || "NO STRUCTURE SELECTED";
  const expiryLabel = () => structure()?.expiry || props.hintExpiry || "";

  /**
   * Launcher context for a symbol-only deep link: which recorded sessions the
   * replay could actually open. `null` means the lookup failed, `[]` means the
   * symbol genuinely has nothing recorded yet.
   */
  const [launcherSessions] = createResource<ReplaySession[] | null, string | null>(
    () =>
      props.enableLauncher && !hasStructure()
        ? props.hintUnderlying?.trim().toUpperCase() || null
        : null,
    async (underlying) => {
      try {
        const sessions = await fetchReplaySessions();
        return sessions.filter((session) => session.underlying?.toUpperCase() === underlying);
      } catch {
        return null;
      }
    },
  );
  const lastRecordedSession = () => {
    const rows = launcherSessions();
    if (!rows || rows.length === 0) return null;
    return [...rows].sort((a, b) => b.date.localeCompare(a.date))[0];
  };
  const launcherCopy = () => {
    if (launcherSessions.loading) return "Checking recorded sessions…";
    if (launcherSessions() === null) return "Recorded sessions are unavailable right now.";
    const session = lastRecordedSession();
    if (!session) return `No recorded replay session for ${symbolLabel()} yet.`;
    return `Last recorded session: ${session.date} · expiry ${session.expiry} · ${session.frames} frames`;
  };

  /** The paper row behind the replay, when the book has loaded it. */
  const heldPosition = () => {
    const id = committedId() ?? result()?.positionId ?? props.positionId ?? null;
    if (id == null) return null;
    return getOptionsPaperState().positions.find((row) => row.id === id) ?? null;
  };

  /** User-picked close time; null follows `?endTs=` or the smart default. */
  const [exitOverride, setExitOverride] = createSignal<string | null>(null);
  const entryDay = () =>
    (getOptionsPaperState().pendingOrder?.entryTs
      ?? heldPosition()?.entryTs
      ?? result()?.frames[0]?.t
      ?? "").slice(0, 10);
  // Backdated structures close at the 15:00 mark by default; today's follow
  // the clock, so a future 15:00 is never silently assumed.
  const defaultExitClock = () =>
    entryDay() === istTodayKey() ? istNowClock() : REPLAY_EXIT_CLOCK;
  const exitClock = () => exitOverride() ?? clockOf(props.endTs) ?? defaultExitClock();
  const exitDay = () =>
    exitOverride()
      ? entryDay() || istTodayKey()
      : props.endTs?.slice(0, 10) || entryDay() || istTodayKey();
  const endTsIso = () => isoAt(exitDay(), exitClock());

  const rawFrames = () => result()?.frames ?? [];
  const frames = () => {
    const bound = endTsIso();
    const list = rawFrames();
    return bound ? list.filter((frame) => frame.t <= bound) : list;
  };
  /** Coverage of what is on screen: a local bound trims the unpriced tail. */
  const coverage = (): ReplayCoverage | null => {
    const base = result()?.coverage;
    if (!base) return null;
    const list = frames();
    if (list.length === 0) return { ...base, frames: 0, first: null, last: null };
    return { ...base, frames: list.length, first: list[0].t, last: list[list.length - 1].t };
  };
  const asOf = () => frames()[Math.min(index(), Math.max(0, frames().length - 1))]?.t ?? null;
  const view = createMemo(() => optionsReplayViewAt(result(), asOf()));
  const spot = () => view().current?.spot ?? 0;
  const expiryValue = () => payoffAtSpot(result(), spot());
  const gapCount = () => coverage()?.gaps ?? 0;
  /** A structure can load successfully while the frame builder returns nothing. */
  const missingFrames = () => result() !== null && frames().length === 0;
  const isCommitted = () => committedId() !== null || result()?.positionId != null;
  const statusColor = () => (isCommitted() ? "positive" : "warning");
  const footnote = () =>
    `Expiry payoff is intrinsic value at expiry (gross of costs). The path and P&L above are mark-to-market net of entry charges only. Entry costs ₹${result()!.summary.costs.toFixed(2)}.`;

  const expiries = createMemo(() => matrixExpiries(expiryLabel(), symbolLabel()));
  const rangePct = () => RANGE_STEPS[rangeIndex()];
  const ivDecimal = () => (chainIv() === null ? null : chainIv()! / 100);
  const matrixAsOf = () => asOf()?.slice(0, 10);
  const matrixLegs = () =>
    (result()?.legs ?? []).map((leg) => ({
      action: leg.action,
      opt: leg.opt,
      strike: leg.strike,
      premium: leg.entryPremium,
      qty: leg.qty,
    }));
  const matrixExpiryDates = () => expiries().map((entry) => entry.date);
  /** The workbench consumes stored legs directly, before the table/heatmap mapping. */
  const workbenchLegs = () =>
    (result()?.legs ?? []).map((leg) => ({
      action: leg.action,
      opt: leg.opt,
      strike: leg.strike,
      qty: leg.qty,
      entryPremium: leg.entryPremium,
    }));
  const projectedNote = () => expiries().some((entry) => entry.projected);
  const projectedLabels = () => expiries().filter((entry) => entry.projected).map((entry) => entry.label);

  const selectExpiry = (expiry: string) => {
    setSelectedExpiry(expiry);
  };

  const selectCell = (strike: number, expiry: string) => {
    setSelectedExpiry(expiry);
    const idx = frameIndexForExpiry(frames(), expiry);
    setPlaying(false);
    setIndex(idx);
    const isProjected = expiries().find((entry) => entry.date === expiry)?.projected;
    const message = `₹${strike} · ${expiry}${isProjected ? " (projected)" : ""} · playhead clamped to frame ${idx + 1}/${frames().length}.`;
    setCellNote(message);
    showNotification({ message, color: "info" });
  };

  const changeTableRange = (value: number) => {
    const next = rangeValueToIndex(value);
    if (next !== null) setRangeIndex(next);
  };

  const changeTableView = (view: string) => setViewTab(bottomViewToTab(view));

  /** Request epoch: a retry (or unmount) invalidates an in-flight load. */
  let loadSeq = 0;
  /** Effective bound of the last request (or cached preview), for the reload guard. */
  let loadedEndTs: string | null = null;

  const loadReplay = () => {
    // The load writes to the same store it reads. A createEffect would cancel
    // its own in-flight request when those writes invalidate its subscription.
    const store = getOptionsPaperState();
    const pending = store.pendingOrder;
    const id = props.positionId;
    if (id == null && !pending) return;
    // `pending` is non-null here (the guard above returned otherwise), but TS
    // cannot correlate `id == null` with that narrowing across the two checks.
    // The cached preview is only valid for the default bound: a deep link or a
    // user-picked close time must ask the API again.
    if (
      id == null &&
      store.replay &&
      samePreviewStructure(store.replay, pending ?? null) &&
      exitOverride() === null &&
      props.endTs == null
    ) {
      loadedEndTs = endTsIso();
      setReplayResult(store.replay);
      setIndex(Math.max(0, store.replay.frames.length - 1));
      return;
    }
    const seq = ++loadSeq;
    loadedEndTs = endTsIso();
    setReplayLoading(true);
    setLoading(true);
    setReplayError(null);
    setStoreError(null);
    setLocalError(null);
    setCommitBlocked(null);
    const task = id != null
      ? fetchReplayFrames(id, undefined, endTsIso())
      : previewOptionPaperOrder({
          ...pending!,
          source: "replay",
          entryTs: pending!.entryTs ?? isoAt(entryDay() || istTodayKey(), REPLAY_ENTRY_CLOCK),
          endTs: endTsIso(),
        });
    task
      .then((next) => {
        if (seq !== loadSeq) return;
        setReplay(next);
        setReplayResult(next);
        setIndex(Math.max(0, next.frames.length - 1));
        setCommittedId(id ?? null);
        setPlaying(false);
      })
      .catch((error: unknown) => {
        if (seq !== loadSeq) return;
        const message = error instanceof Error ? error.message : String(error);
        setStoreError(message);
        setReplayError(message);
      })
      .finally(() => {
        if (seq === loadSeq) {
          setReplayLoading(false);
          setLoading(false);
        }
      });
  };

  onMount(loadReplay);
  onCleanup(() => {
    loadSeq += 1;
  });

  // The paper book can arrive after the first request (a deep link mounts
  // before positions load), which moves the effective bound. Frames are clamped
  // locally, so a stale summary would otherwise describe a different bound than
  // the coverage line. Reload once per distinct bound; the load is untracked so
  // its own store writes cannot retrigger this effect.
  createEffect(() => {
    const bound = endTsIso();
    if (loadedEndTs === null || bound === loadedEndTs) return;
    untrack(() => loadReplay());
  });

  createEffect(() => {
    if (!playing() || frames().length < 2) return;
    const timer = window.setInterval(() => {
      setIndex((current) => {
        if (current >= frames().length - 1) {
          setPlaying(false);
          return current;
        }
        return current + 1;
      });
    }, Math.max(40, Math.round(600 / speed())));
    onCleanup(() => window.clearInterval(timer));
  });

  createEffect(() => {
    const option = pathChartOption(result(), asOf(), isCompact());
    // The chart div is mounted by a <Show>; wait for that ref before init.
    queueMicrotask(() => {
      void pathChart.setChartOption(option).then(
        () => setChartError(null),
        (error: unknown) => setChartError(error instanceof Error ? error.message : String(error)),
      );
    });
  });

  const commit = async () => {
    const pending = getOptionsPaperState().pendingOrder;
    if (!pending) {
      setCommitBlocked("There is no pending structure to commit.");
      return;
    }
    setCommitBlocked(null);
    setLocalError(null);
    setReplayLoading(true);
    try {
      const placed = await placeOptionPaperOrder({
        ...pending,
        source: "replay",
        entryTs: pending.entryTs ?? asOf() ?? undefined,
      });
      if (placed.position) {
        upsertPosition(placed.position);
        setCommittedId(placed.position.id);
        setPendingOrder(null);
        setLocalError(null);
        props.onCommitted?.(placed.position.id);
      }
    } catch (error) {
      setLocalError(error instanceof Error ? error.message : String(error));
    } finally {
      setReplayLoading(false);
    }
  };

  const errorDetail = () => localError() ?? storeError();
  const errorCopy = () =>
    commitBlocked() ?? (localError() ? COMMIT_ERROR_COPY : storeError() ? LOAD_ERROR_COPY : null);
  const skipped = () => result()?.skipped ?? null;

  const expiryHasPassed = () => {
    const expiry = expiryLabel().slice(0, 10);
    return /^\d{4}-\d{2}-\d{2}$/.test(expiry) && expiry < istTodayKey();
  };
  /**
   * A position is no longer live when the book says expired/closed, when the
   * recorded window already reached expiry, or when a committed structure has
   * no frames left to replay and its expiry is behind us.
   */
  const closedState = (): "expired" | "closed" | null => {
    const status = heldPosition()?.status ?? null;
    if (status === "expired" || status === "closed") return status;
    if (result() == null) return null;
    if (/expir/i.test(result()!.skipped ?? "")) return "expired";
    // A paper-book position (or a result carrying one) cannot still be live
    // once its expiry date is behind us, even if the frames stopped early.
    const known = committedId() !== null || result()!.positionId !== null;
    if (known && expiryHasPassed()) return "expired";
    if (frames().length === 0) return null;
    const lastDay = frames().at(-1)!.t.slice(0, 10);
    const expiryDay = expiryLabel().slice(0, 10);
    return expiryDay && lastDay > expiryDay ? "expired" : null;
  };
  /** Realised/total P&L from the paper row first, then the replay summary. */
  const closedOutcome = (): string | null => {
    const held = heldPosition();
    if (held) {
      if (Number.isFinite(held.totalPnl)) return `total ${signed(held.totalPnl)}`;
      if (Number.isFinite(held.realizedPnl)) return `realised ${signed(held.realizedPnl)}`;
    }
    const summary = result()?.summary;
    if (summary) {
      if (Number.isFinite(summary.realized) && summary.realized !== 0) {
        return `realised ${signed(summary.realized)}`;
      }
      if (frames().length > 0 && Number.isFinite(summary.total)) return `total ${signed(summary.total)}`;
    }
    return null;
  };
  const closedCopy = () => {
    const state = closedState();
    if (!state) return null;
    const outcome = closedOutcome();
    return `${state}${outcome ? ` · ${outcome}` : " without a priced close"}`;
  };
  const inr = (value: number) =>
    `₹${value.toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;
  /** "If closed at 15:00" line from the backend close-bound summary. */
  const exitSummary = (): string | null => {
    const summary = result()?.summary;
    if (!summary) return null;
    const at = clockOf(summary.markAt) ?? exitClock();
    if (summary.netIfClosed != null && Number.isFinite(summary.netIfClosed)) {
      const costs =
        summary.exitCosts != null && Number.isFinite(summary.exitCosts)
          ? ` · exit costs ${inr(summary.exitCosts)}`
          : "";
      return `If closed at ${exitClock()} (mark ${at}) · net ${signed(summary.netIfClosed)}${costs}`;
    }
    // A preview has no close valuation yet: show the bounded mark honestly
    // instead of inventing exit costs.
    const last = frames().at(-1);
    if (last) {
      return `If closed at ${exitClock()} (mark ${clockOf(last.t)}) · mark ${signed(last.netPnl)} · exit costs after commit`;
    }
    return `If closed at ${exitClock()} · no priced mark`;
  };
  const exitApplicable = () => closedState() === null;
  const changeExit = (value: string) => {
    // The bound-change effect owns the request, so a no-op clock change does
    // not refetch and a real one reloads exactly once.
    setExitOverride(value || null);
  };
  const retry = () => {
    if (storeError() !== null) {
      loadReplay();
      return;
    }
    if (localError() !== null) void commit();
  };

  // The playhead index flips the transform target; the CSS transition does the
  // rest. No timers, no text changes, no extra DOM nodes — tests read the same
  // <span>s they always did, and only transform/opacity ever animate.
  const playheadMotion = () =>
    `${transitionClass("playhead")} ${reducedMotionClass()} ${index() % 2 === 0 ? "-translate-y-px" : "translate-y-0"}`;
  const tileMotion = () =>
    `${transitionClass("tile")} ${reducedMotionClass()} ${index() % 2 === 0 ? "translate-y-0" : "-translate-y-px"}`;
  const panelMotion = () =>
    `${transitionClass("panel")} ${reducedMotionClass()} ${index() % 2 === 0 ? "opacity-100" : "opacity-95"}`;
  const stateMotion = () =>
    `${transitionClass("state")} ${reducedMotionClass()} ${isCommitted() ? "scale-100 opacity-100" : "scale-[0.98] opacity-95"}`;
  const buttonMotion = () => `${transitionClass("button")} ${reducedMotionClass()}`;

  // The readout row in the DS slider is a single nowrap line, so at 390px it
  // cannot hold a full timestamp. Below 480px the same controls are composed
  // into stacked rows and the complete text gets its own wrapping line; above
  // that breakpoint the original one-row layout is untouched.
  const flowTextClass = () =>
    isCompact() ? "shrink-0 min-w-0 whitespace-normal break-words" : "shrink-0 truncate";
  const framePosition = () =>
    `Frame ${Math.min(index() + 1, frames().length)} of ${frames().length}`;
  const fullFrameText = () => `${framePosition()} at ${asOf() ?? "no priced frame"}`;
  // The slider header already shows the one visible frame readout; the line
  // under the compact scrubber shows only the friendly clock, with the full
  // frame+ISO caption kept for assistive tech.
  const friendlyFrameClock = () => {
    const clock = clockOf(asOf());
    return clock ? `${clock} IST` : "no priced frame";
  };

  const playControl = () => (
    <Button
      size="sm"
      variant="light"
      color="primary"
      data-testid="replay-play"
      className={`shrink-0 ${buttonMotion()}`}
      aria-label={playing() ? "Pause replay" : "Play replay"}
      title={playing() ? "Pause replay (Space)" : "Play replay (Space)"}
      onClick={() => {
        if (!playing() && index() >= frames().length - 1) setIndex(0);
        setPlaying(!playing());
      }}
    >
      <Show when={playing()} fallback={<PlayGlyph />}>
        <PauseGlyph />
      </Show>
      <span className="ml-1">{playing() ? "Pause" : "Play"}</span>
    </Button>
  );

  const speedControl = () => (
    <Select
      data-testid="replay-speed"
      size="xs"
      w={84}
      value={String(speed())}
      onChange={(value) => value && setSpeed(Number(value))}
      data={SPEEDS.map((value) => ({ value: String(value), label: `${value}×` }))}
      aria-label="Replay speed"
    />
  );

  const scrubberControl = () => (
    <Box className={isCompact() ? "w-full min-w-0" : "min-w-20 flex-1"}>
      <Slider
        testId="replay-scrubber"
        label="Replay playhead"
        hideHeader={!isCompact()}
        min={0}
        max={Math.max(0, frames().length - 1)}
        step={1}
        value={index()}
        onChange={(value) => {
          setPlaying(false);
          setIndex(value);
        }}
        formatValue={(value) =>
          `Frame ${Math.min(value + 1, frames().length)} of ${frames().length}`
        }
      />
    </Box>
  );

  const clockControl = () => (
    <Text
      size="xs"
      className={`font-mono tabular-nums shrink-0 ${playheadMotion()}`}
      data-testid="replay-clock"
    >
      {asOf() ? asOf()!.replace("T", " ").slice(0, 16) : "no priced frame"}
    </Text>
  );

  // Desktop readout group: frame position directly beside the clock at the
  // row's right edge, so the row reads Play | speed | scrubber | readout —
  // not three islands spread across the card. (Below 480px the slider's own
  // header carries the readout instead; see scrubberControl.)
  const frameClockControl = () => (
    <Box className="flex shrink-0 items-center gap-2">
      <Text size="xs" className="shrink-0 font-mono tabular-nums" data-testid="replay-scrubber-readout">
        {framePosition()}
      </Text>
      {clockControl()}
      <Show when={!isNarrow()}>
        <Badge
          size="xs"
          variant="outline"
          color="warning"
          className={`shrink-0 ${playheadMotion()}`}
          data-testid="replay-playhead"
        >
          PLAYHEAD
        </Badge>
      </Show>
    </Box>
  );

  const rangeSliderControl = () => (
    <Box className={isCompact() ? "w-full min-w-0" : "w-52 shrink-0"} title={`Spot range ±${rangePct()}%`}>
      <Slider
        testId="replay-range-slider"
        label="SPOT RANGE"
        min={0}
        max={RANGE_STEPS.length - 1}
        step={1}
        value={rangeIndex()}
        onChange={(value) => {
          if (Number.isInteger(value) && value >= 0 && value < RANGE_STEPS.length) setRangeIndex(value);
        }}
        formatValue={(value) => `±${RANGE_STEPS[value] ?? rangePct()}%`}
      />
    </Box>
  );

  // The slider header is the single ±% readout (DS single-readout contract);
  // IV is a compact status beside it, never a second range value and never a
  // full-width alert row. Both legacy testids stay: the readout names the
  // missing quote, the banner span completes the sentence and carries the
  // full explanation as its tooltip.
  const ivReadout = () => (
    <Show
      when={chainIv() === null}
      fallback={
        <Text size="xs" c="dimmed" className="font-mono tabular-nums shrink-0" data-testid="replay-iv-readout">
          {`${chainIv()!.toFixed(2)}% IV`}
        </Text>
      }
    >
      <Text
        size="xs"
        c="warning"
        className="font-mono tabular-nums shrink-0"
        data-testid="replay-iv-readout"
        title={IV_BANNER_TEXT}
      >
        IV unavailable
      </Text>
      <Text size="xs" c="warning" className="shrink-0" data-testid="replay-iv-banner" title={IV_BANNER_TEXT}>
        intrinsic P&L only
      </Text>
    </Show>
  );

  return (
    <div className="flex min-h-0 w-full flex-col gap-2 min-[1280px]:h-full" data-testid="options-replay-panel">
      {/* One meta line: structure chips | coverage | exit pricing | committed
          note. At desktop widths this is a single 24px row; it wraps instead
          of pushing the workbench down when the viewport narrows. */}
      <ToolbarRow gap={12} data-testid="replay-meta" className="shrink-0 min-h-6 flex-wrap">
        {/* The error banner already names the failure; a second "no structure"
            chip beside it is noise. */}
        <Show when={hasStructure() || errorCopy() === null}>
          <Badge
            size="xs"
            variant="outline"
            color={hasStructure() ? "primary" : "neutral"}
            className="truncate"
            title={`Underlying · ${symbolLabel()}`}
            data-testid="replay-symbol-chip"
          >
            {symbolLabel()}
          </Badge>
        </Show>
        <Show when={expiryLabel()}>
          <Badge size="xs" variant="outline" className="truncate" data-testid="replay-expiry-chip">
            {expiryLabel()}
          </Badge>
        </Show>
        <Show when={hasStructure()}>
          <Badge
            size="xs"
            variant="outline"
            color={statusColor()}
            className={`truncate ${stateMotion()}`}
            data-testid="replay-commit-badge"
          >
            {isCommitted()
              ? closedState()
                ? `COMMITTED · ${closedState()!.toUpperCase()}`
                : `COMMITTED · VIEWING ${exitClock()} EXIT`
              : "PREVIEW"}
          </Badge>
          <Badge size="xs" variant="outline" data-testid="replay-source-badge">
            {result()?.source === "replay" ? "REPLAY" : "PAPER"}
          </Badge>
        </Show>
        <Show when={result()}>
          <Text
            size="xs"
            c="dimmed"
            data-testid="replay-coverage"
            className={`font-mono tabular-nums ${isCompact() ? "basis-full whitespace-normal break-words" : "min-w-0 shrink truncate"}`}
            title={coverageLine(coverage()!)}
          >
            {coverageLine(coverage()!)}
          </Text>
          <Box className="flex min-w-0 flex-wrap items-center gap-1.5" data-testid="replay-exit-row">
            <Text size="xs" c="dimmed" className="uppercase" data-testid="replay-exit-label">
              {closedState() ? "CLOSE AT" : "EXIT"}
            </Text>
            <TextInput
              type="time"
              size="xs"
              w={96}
              value={exitClock()}
              onChange={changeExit}
              disabled={!exitApplicable()}
              data-testid="replay-exit-time"
              aria-label="Replay exit time"
            />
            <Text
              size="xs"
              c={closedState() ? "dimmed" : "primary"}
              className={`font-mono tabular-nums ${isCompact() ? "basis-full min-w-0 whitespace-normal break-words" : "min-w-0 truncate"}`}
              data-testid="replay-exit-summary"
              title={closedState() ? `Not applicable · ${closedCopy()}` : exitSummary() ?? undefined}
            >
              {closedState() ? `Not applicable · ${closedCopy()}` : exitSummary()}
            </Text>
          </Box>
        </Show>
        <Show when={isCommitted()}>
          {/* The COMMITTED badge already says this on small screens, so the
              prose note is desktop-only and truncates instead of wrapping. */}
          <Text
            size="xs"
            c={closedState() ? "dimmed" : "positive"}
            data-testid="replay-committed-note"
            className={`min-w-0 flex-1 truncate max-[639px]:hidden ${stateMotion()}`}
            title={
              closedState()
                ? `Position #${committedId() ?? result()!.positionId} ${closedCopy()}.`
                : `Position #${committedId() ?? result()!.positionId} stays open in the book; this view prices an exit at ${exitClock()}.`
            }
          >
            {closedState()
              ? `Position #${committedId() ?? result()!.positionId} ${closedCopy()}.`
              : `Position #${committedId() ?? result()!.positionId} stays open in the book; this view prices an exit at ${exitClock()}.`}
          </Text>
        </Show>
      </ToolbarRow>

      <Show when={errorCopy()}>
        <Alert color="error" data-testid="replay-error" className="shrink-0">
          <Text size="sm" title={errorDetail() ?? undefined}>{errorCopy()}</Text>
          <ErrorDetail detail={errorDetail()} />
          <Show when={storeError() !== null || localError() !== null}>
            <Button
              size="xs"
              variant="outline"
              color="error"
              className="mt-1"
              data-testid="replay-retry"
              onClick={retry}
            >
              RETRY
            </Button>
          </Show>
        </Alert>
      </Show>
      <Show when={skipped()}>
        <Alert color="warning" data-testid="replay-skipped" className="shrink-0">
          {skipped()}
        </Alert>
      </Show>
      <Show when={chartError()}>
        <Alert color="error" data-testid="replay-chart-error" className="shrink-0">
          <Text size="sm" title={chartError() ?? undefined}>{CHART_ERROR_COPY}</Text>
          <ErrorDetail detail={chartError()} />
        </Alert>
      </Show>
      <Show when={loading()}>
        <InlineLoader data-testid="replay-loading" />
      </Show>

      <Show
        when={result() && frames().length > 0}
        fallback={
          <Box className="flex-1 min-h-0 w-full flex items-center justify-center">
            <div className="flex flex-col items-center gap-2 max-w-[420px] py-8">
              <EmptyState
                data-testid="replay-empty"
                title={
                  missingFrames()
                    ? closedState() === "closed"
                      ? "Closed position"
                      : closedState() === "expired"
                        ? "Expired position"
                        : "No replay frames"
                    : props.hintUnderlying
                      ? `Replay ${symbolLabel()}`
                      : "No replay to show"
                }
                description={missingFrames()
                  ? closedState()
                    ? "The recorded window is over, so there is no path left to replay."
                    : "No priced frames in this session."
                  : props.hintUnderlying
                    ? "Buy call, or build a structure in the Options Dock, then replay it here."
                    : "Open a structure in the Options Dock to see its payoff path here."}
                action={
                  <ToolbarRow gap={8} justify="center" wrap={false} data-testid="replay-empty-actions">
                    <Button
                      size="sm"
                      variant="filled"
                      className={buttonMotion()}
                      data-testid="replay-open-dock"
                      onClick={() =>
                        navigate(
                          props.hintUnderlying
                            ? `/options?underlying=${encodeURIComponent(symbolLabel())}`
                            : "/options",
                        )
                      }
                    >
                      Open Options Dock
                    </Button>
                    {/* An id-backed replay has one request to repeat; a bare
                        deep link without a structure has nothing to retry.
                        When the error banner already offers RETRY, this second
                        one is hidden so only one retry action is visible. */}
                    <Show when={props.positionId != null && storeError() === null && localError() === null}>
                      <Button
                        size="sm"
                        variant="default"
                        className={buttonMotion()}
                        data-testid="replay-empty-retry"
                        onClick={loadReplay}
                      >
                        RETRY
                      </Button>
                    </Show>
                  </ToolbarRow>
                }
              />
              <Show when={missingFrames()}>
                <Text
                  size="xs"
                  c={closedState() ? "dimmed" : "warning"}
                  data-testid={closedState() ? "replay-expired" : "replay-missing-frames"}
                  className="shrink-0 text-center"
                >
                  {closedState()
                    ? closedOutcome()
                      ? `${closedState() === "closed" ? "Closed" : "Expired"} · ${closedOutcome()}.`
                      : "Expired without a priced close."
                    : "No frames were returned — try another expiry or re-run the scan."}
                </Text>
              </Show>
              <Show when={!missingFrames() && props.enableLauncher && props.hintUnderlying}>
                <Text
                  size="xs"
                  c="dimmed"
                  data-testid="replay-launcher-session"
                  className="shrink-0 text-center"
                >
                  {launcherCopy()}
                </Text>
              </Show>
            </div>
          </Box>
        }
      >
        {/* Below 1280px this is a plain stacked column at content height —
            no grid, no flex-1 — so the page root scrolls and every card
            keeps its natural height. The two-column grid exists only where
            the viewport can actually fill it. */}
        <div
          className="flex flex-col gap-3 min-[1280px]:grid min-[1280px]:flex-1 min-[1280px]:min-h-0 min-[1280px]:grid-cols-[minmax(0,1fr)_390px]"
          data-testid="replay-body"
        >
          <div className="flex min-h-0 min-w-0 flex-col gap-3">
            {/* Fixed-height transport strip: play/speed/scrubber/clock on one
                row, spot-range + IV status on the next. No title row — the
                controls name themselves. */}
            <Paper
              data-testid="replay-playback"
              className="min-w-0 shrink-0 overflow-hidden rounded-fin border border-fin-border-default bg-fin-surface"
            >
              <div className="flex flex-col gap-2 px-3 py-2">
                <Show
                  when={isCompact()}
                  fallback={
                <ToolbarRow gap={8} data-testid="replay-controls" className="shrink-0">
                  {playControl()}
                  {speedControl()}
                  {scrubberControl()}
                  {frameClockControl()}
                </ToolbarRow>
              }
            >
              <div className="flex flex-col gap-2 shrink-0 min-w-0" data-testid="replay-controls">
                <ToolbarRow gap={8} data-testid="replay-controls-primary" className="shrink-0 min-w-0">
                  {playControl()}
                  {speedControl()}
                  {clockControl()}
                </ToolbarRow>
                {scrubberControl()}
                <Text
                  size="xs"
                  c="dimmed"
                  data-testid="replay-frame-timestamp"
                  className={`font-mono tabular-nums ${flowTextClass()}`}
                >
                  {friendlyFrameClock()}
                  <span className="sr-only"> — {fullFrameText()}</span>
                </Text>
              </div>
            </Show>

            <Show when={gapCount() > 0 || view().priced === false}>
              <Text size="xs" c="warning" data-testid="replay-gaps" className="shrink-0">
                {gapCount() > 0
                  ? `${gapCount()} unpriced minute(s) skipped — the last known premium is carried, never invented.`
                  : "This frame is unpriced — the last known premium is carried, never invented."}
              </Text>
            </Show>

            {/* Range and IV controls are shared by the workbench, table and heatmap
                so a single pair of testids moves every payoff view together. */}
            <Show
              when={isCompact()}
              fallback={
                <ToolbarRow gap={8} className="shrink-0" data-testid="replay-range-controls">
                  {rangeSliderControl()}
                  {ivReadout()}
                </ToolbarRow>
              }
            >
              <div className="flex flex-col gap-2 shrink-0 min-w-0" data-testid="replay-range-controls">
                {rangeSliderControl()}
                <ToolbarRow gap={8} data-testid="replay-range-controls-primary" className="shrink-0 min-w-0 flex-wrap">
                  {ivReadout()}
                </ToolbarRow>
              </div>
            </Show>
              </div>
            </Paper>

            {/* Chart card: the tabs are the card header; the active view
                fills the rest and the payoff KPI strip anchors the bottom. */}
            <Paper
              data-testid="replay-chart-card"
              className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-fin border border-fin-border-default bg-fin-surface max-[1279px]:flex-none"
            >
              <Tabs
              value={viewTab()}
              onChange={(value) => {
                if (value === "table" || value === "matrix" || value === "path" || value === "payoff") setViewTab(value);
              }}
              className="flex flex-1 min-h-0 flex-col max-[1279px]:flex-none"
              data-testid="replay-view-tabs"
            >
              <TabsList
                className="shrink-0 overflow-x-auto"
                data-testid="replay-view-tablist"
                style={{ "border-bottom-color": "var(--color-fin-border-subtle)" }}
              >
                <Tab value="payoff" data-testid="replay-view-tab-payoff" className="shrink-0 whitespace-nowrap">
                  {isNarrow() ? "PAYOFF" : "EXPIRY PAYOFF"}
                </Tab>
                <Tab value="path" data-testid="replay-view-tab-path" className="shrink-0 whitespace-nowrap">
                  {isNarrow() ? "PATH" : "P&L PATH"}
                </Tab>
                <Tab value="table" data-testid="replay-view-tab-table" className="shrink-0 whitespace-nowrap">
                  {isNarrow() ? "TABLE" : `ADVANCED · TABLE${ivUnavailable() ? " · INTRINSIC ONLY" : ""}`}
                </Tab>
                <Tab value="matrix" data-testid="replay-view-tab-matrix" className="shrink-0 whitespace-nowrap">
                  {isNarrow() ? "MATRIX" : `ADVANCED · PAYOFF MATRIX${ivUnavailable() ? " · INTRINSIC ONLY" : ""}`}
                </Tab>
              </TabsList>

              <TabsPanel value="table" keepMounted className="flex flex-1 min-h-0 flex-col" data-testid="replay-table-panel">
                <div className="flex h-full flex-1 flex-col min-w-0 gap-2 p-2 max-[1279px]:min-h-[320px]">
                  {/* The payoff grid has a natural floor wider than 390px; give it a
                      scroll container instead of letting columns clip. The hint
                      sits above the grid (and a fade+arrow marks the cut edge)
                      so the affordance is visible before any scrolling. */}
                  <Text size="xs" c="dimmed" data-testid="replay-table-scroll-hint" className="shrink-0">
                    {isNarrow()
                      ? "Scroll sideways → to see more strikes."
                      : "Scroll sideways if the payoff matrix is wider than the panel."}
                  </Text>
                  <div className="relative flex-1 min-h-0 w-full">
                    <div
                      role="region"
                      aria-label="Payoff table, scroll sideways for more strikes"
                      data-testid="replay-table-scroll"
                      tabIndex={0}
                      className="h-full w-full overflow-x-auto overflow-y-hidden focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-fin-primary"
                    >
                      <div className="h-full min-w-[520px]">
                        <PayoffTable
                          legs={matrixLegs()}
                          spot={spot()}
                          iv={ivDecimal()}
                          rangePct={rangePct() / 100}
                          asOf={matrixAsOf()}
                          fill
                          onSelectCell={selectCell}
                          onRangeChange={changeTableRange}
                          onViewChange={changeTableView}
                          showRangeSlider={false}
                          showIvSlider={!ivUnavailable()}
                          scrollFade
                          testIdPrefix="replay-table"
                        />
                      </div>
                    </div>
                  </div>
                </div>
              </TabsPanel>

              <TabsPanel value="matrix" keepMounted className="flex flex-1 min-h-0 flex-col" data-testid="replay-matrix-panel">
                <div className="flex h-full min-w-0 flex-1 flex-col gap-2 p-2 max-[1279px]:min-h-[400px]">
                  <Text size="xs" c="dimmed" data-testid="replay-keyboard-hint" className="shrink-0">
                    Keyboard: arrow keys move the heatmap cell cursor, Enter selects and moves the playhead to that expiry.
                  </Text>
                  <div className="flex flex-1 flex-col min-h-0 min-w-0">
                    <PayoffHeatmap
                      legs={matrixLegs()}
                      spot={spot()}
                      expiries={matrixExpiryDates()}
                      iv={ivDecimal()}
                      rangePct={rangePct() / 100}
                      asOf={matrixAsOf()}
                      selectedExpiry={
                        selectedExpiry()
                          ? formatExpiryLabel(selectedExpiry()!, matrixAsOf())
                          : undefined
                      }
                      onSelectExpiry={selectExpiry}
                      onSelectCell={selectCell}
                      fill
                      testIdPrefix="replay-matrix"
                    />
                  </div>
                </div>
              </TabsPanel>

              {/* The tabs already name these views — no second internal label. */}
              <TabsPanel value="path" keepMounted className="flex flex-1 min-h-0 flex-col" data-testid="replay-path-panel">
                <div
                  ref={pathChart.ref}
                  data-testid="replay-path-chart"
                  className={`min-h-0 w-full min-w-0 flex-1 p-2 max-[1279px]:min-h-[240px] ${panelMotion()}`}
                />
              </TabsPanel>
              <TabsPanel value="payoff" keepMounted className={`flex flex-1 min-h-0 flex-col p-2 ${panelMotion()}`} data-testid="replay-payoff-panel">
                <PayoffWorkbench
                  legs={workbenchLegs()}
                  spot={spot()}
                  ivVolPoints={chainIv()}
                  asOf={asOf() ?? ""}
                  expiry={expiryLabel()}
                  rangePct={rangePct()}
                  dataTestId="replay-payoff-workbench"
                />
              </TabsPanel>
            </Tabs>

            <div className="flex shrink-0 flex-col gap-1 px-3 pb-2">
              {/* Shared across the table and heatmap: a click on either surface
                  announces through the same live region. */}
              <Show when={cellNote()}>
                <div role="status" aria-live="polite" className="shrink-0 min-w-0">
                  <Text size="xs" c="info" data-testid="replay-cell-note" className={`${flowTextClass()}`} title={cellNote()!}>
                    {cellNote()}
                  </Text>
                </div>
              </Show>
              {/* Matrix-only disclosure: on the payoff/path tabs it would be an
                  out-of-flow row over the BE / MAX P/L strip. */}
              <Show when={projectedNote() && (viewTab() === "table" || viewTab() === "matrix")}>
                <Text size="xs" c="dimmed" data-testid="replay-projected-note" className={`${flowTextClass()} shrink-0`}>
                  Projected expiries ({projectedLabels().join(", ")}) keep the structure's weekday; no prices are inferred.
                </Text>
              </Show>

              <Text size="xs" c="dimmed" className="shrink-0 truncate" title={footnote()}>
                {footnote()}
              </Text>
            </div>
            </Paper>
          </div>

          <div className="flex min-h-0 min-w-0 flex-col gap-3">

          {/* Right column, top: one candle panel per leg. With ≤2 legs the
              panels fill the card; with 3+ legs they keep a real minimum
              height and the grid scrolls inside the card instead of
              squeezing every chart unreadable. Each panel names its
              contract on the left and its entry/exit prints on the right;
              markers on the chart carry the same two prints. */}
          <Paper
            data-testid="replay-leg-candles"
            className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-fin border border-fin-border-default bg-fin-surface max-[1279px]:flex-none"
          >
            <Show when={(result()?.legs.length ?? 0) >= 3}>
              <Text
                size="xs"
                c="dimmed"
                className="shrink-0 px-3 pt-2 max-[1279px]:hidden"
                data-testid="replay-leg-candles-scroll-hint"
              >
                Scroll for all legs
              </Text>
            </Show>
            <div
              className={`flex min-h-0 flex-1 flex-col gap-2 p-2 max-[1279px]:flex-none ${
                (result()?.legs.length ?? 0) >= 3 ? "overflow-y-auto max-[1279px]:overflow-visible" : ""
              }`}
              data-testid="replay-leg-candles-grid"
              role={(result()?.legs.length ?? 0) >= 3 ? "region" : undefined}
              aria-label={(result()?.legs.length ?? 0) >= 3 ? "Leg candles, scroll for all legs" : undefined}
              tabIndex={(result()?.legs.length ?? 0) >= 3 ? 0 : undefined}
            >
              <For each={result()!.legs}>
                {(leg) => {
                  const key = legCandleKey(leg.strike, leg.opt);
                  const candles = () => result()?.legCandles?.[key] ?? [];
                  const mark = () => legMark(candles(), exitClock());
                  return (
                    <div
                      className={`flex min-w-0 flex-col gap-1 rounded-[4px] bg-fin-surface-alt/40 p-2 ${
                        (result()?.legs.length ?? 0) >= 3
                          ? "shrink-0 min-h-[160px] max-[1279px]:min-h-56"
                          : "min-h-0 flex-1 max-[1279px]:flex-none max-[1279px]:min-h-56"
                      }`}
                      data-testid={`replay-leg-candle-${key}`}
                    >
                      <div className="flex shrink-0 flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                        <Text size="xs" fw={700} className="uppercase">
                          {legCandleLabel(leg.strike, leg.opt, leg.action)}
                        </Text>
                        {/* Marker legend: the chart markers carry only short
                            BUY/SELL/EXIT text (long labels clip at the canvas
                            edges), so the exact prints live here, dot-matched
                            to the marker colors. */}
                        <Text size="xs" c="dimmed" className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 font-mono tabular-nums">
                          <span className="inline-flex items-center gap-1">
                            <span
                              aria-hidden="true"
                              className="inline-block h-2 w-2 shrink-0 rounded-full"
                              style={{
                                background:
                                  leg.action.toUpperCase() === "SELL" ? palette.TV_ENTRY_SELL : palette.TV_ENTRY_BUY,
                              }}
                            />
                            entry ₹{leg.entryPremium.toFixed(2)}
                          </span>
                          <Show
                            when={mark()}
                            fallback={<span>no exit candle</span>}
                          >
                            <span className="inline-flex items-center gap-1">
                              <span
                                aria-hidden="true"
                                className="inline-block h-2 w-2 shrink-0 rounded-full"
                                style={{ background: palette.TV_EXIT_OTHER }}
                              />
                              exit {mark()!.clock} ₹{mark()!.value.toFixed(2)}
                            </span>
                          </Show>
                        </Text>
                      </div>
                      <Show
                        when={candles().length > 0}
                        fallback={
                          <div className="flex flex-1 items-center justify-center max-[1279px]:min-h-44">
                            <Text
                              size="xs"
                              c="dimmed"
                              data-testid={`replay-leg-candle-empty-${key}`}
                            >
                              No priced candles
                            </Text>
                          </div>
                        }
                      >
                        <div
                          className="min-h-0 flex-1 max-[1279px]:min-h-44"
                          data-testid={`replay-leg-candle-chart-${key}`}
                        >
                          <TradingViewChart
                            chartType="candles"
                            candles={toChartCandles(candles())}
                            touchMarkers={legCandleMarkers(leg, candles(), exitClock())}
                            markLines={legCandleMarkLines(leg)}
                            leftOffsetBars={6}
                            rightOffsetBars={6}
                            hideLastValueTag
                          />
                        </div>
                      </Show>
                    </div>
                  );
                }}
              </For>
            </div>
          </Paper>

          {/* Right column, bottom: one aligned row per leg, then the playhead
              P&L strip under a single divider — no per-tile borders. */}
          <WorkstationPanel title="LEGS AT PLAYHEAD" testId="replay-legs" className="shrink-0">
            <For each={result()!.legs}>
              {(leg) => {
                const key = `${String(leg.strike)}-${leg.opt}`;
                const mark = () => view().current?.marks[key] ?? leg.entryPremium;
                const pnl = () =>
                  (leg.action === "BUY" ? 1 : -1) *
                  (mark() - leg.entryPremium) * Number(leg.qty);
                const valueText = () =>
                  `${leg.entryPremium.toFixed(2)} → ${mark().toFixed(2)} mark · ${signed(pnl())}`;
                return (
                  // Desktop: one aligned row. Narrow: label on its own line,
                  // value full-width below it — the exact signed P&L must
                  // never ellipsise (truncate is overridden <640px).
                  <div
                    className={`flex items-baseline justify-between gap-2 max-[639px]:flex-col max-[639px]:items-start max-[639px]:gap-1 ${tileMotion()}`}
                  >
                    <Text size="xs" fw={700} className="shrink-0">
                      {`${leg.action} ${leg.strike} ${leg.opt} ×${leg.lots}`}
                    </Text>
                    <Text
                      size="xs"
                      className="min-w-0 truncate text-right font-mono tabular-nums max-[639px]:overflow-visible max-[639px]:whitespace-nowrap max-[639px]:text-left"
                      style={{ color: tone(pnl()) }}
                      title={valueText()}
                    >
                      {valueText()}
                    </Text>
                  </div>
                );
              }}
            </For>
            <div
              className="grid grid-cols-2 gap-x-3 gap-y-2 border-t border-fin-border-subtle pt-2"
              data-testid="replay-pnl-stats"
            >
              <div className={tileMotion()} data-testid="replay-realized">
                <Text span size="xs" c="dimmed" className="block uppercase">
                  Realized
                </Text>
                <StatValue text={signed(view().realized)} />
              </div>
              <div className={tileMotion()} data-testid="replay-unrealized">
                <Text span size="xs" c="dimmed" className="block uppercase">
                  Unrealized
                </Text>
                <StatValue text={signed(view().unrealized)} color={tone(view().unrealized)} />
              </div>
              <div className={tileMotion()} data-testid="replay-total">
                <Text span size="xs" c="dimmed" className="block uppercase">
                  Total
                </Text>
                <StatValue text={signed(view().total)} color={tone(view().total)} />
              </div>
              <div className={tileMotion()} data-testid="replay-payoff-at-spot">
                <Text span size="xs" c="dimmed" className="block uppercase">
                  Payoff at spot
                </Text>
                <StatValue
                  text={expiryValue() === null ? "—" : signed(expiryValue()!)}
                  tooltip={expiryValue() === null ? NO_PAYOFF_NOTE : undefined}
                />
              </div>
            </div>
            <Show when={!isCommitted()}>
              <ToolbarRow justify="flex-end" gap={16} data-testid="replay-actions" className="shrink-0">
                <Button size="sm" className={buttonMotion()} data-testid="replay-commit" onClick={() => void commit()} disabled={loading()}>
                  COMMIT TO PAPER BOOK
                </Button>
              </ToolbarRow>
            </Show>
          </WorkstationPanel>
          </div>
        </div>
      </Show>
    </div>
  );
}

export default ReplayPanel;
