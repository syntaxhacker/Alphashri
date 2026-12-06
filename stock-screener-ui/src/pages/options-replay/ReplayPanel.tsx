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
  clipLegCandlesAtPlayhead,
  isFlatLegSeries,
  legCandleKey,
  legCandleLabel,
  legCandleMarkLines,
  legCandleMarkers,
  legMark,
  toChartCandles,
} from "./legCandles";
import { createECharts } from "../report/echartsSolid";
import {
  fetchChainAt,
  fetchOptionPaperPositions,
  fetchReplayFrames,
  fetchReplaySessions,
  placeOptionPaperOrder,
  previewOptionPaperOrder,
} from "@/api/optionsPaper";
import {
  getOptionsPaperState,
  setPendingOrder,
  setPositions,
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
import { frameAnyActive, optionsReplayViewAt, payoffAtSpot } from "@/utils/optionsReplayView";
import { buildPreset } from "@/utils/optionsStrategies";
import { SESSION_END_MIN, SESSION_MINUTES, SESSION_START_MIN } from "@/utils/marketClock";
import * as palette from "@/ui/palette";
import { fetchChartPreview, previewDaysForDate } from "@/api/chartPreview";
import { pathChartOption, toSpotChartCandles } from "./replayCharts";
import { prefersReducedMotion, reducedMotionClass, transitionClass } from "./replayMotion";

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

const SPEEDS = [1, 5, 15];

/** Initial speed by recording size; a manual pick is never overridden. */
function defaultSpeedForFrameCount(count: number): number {
  return count <= 12 ? 1 : count <= 60 ? 5 : 15;
}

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

type ViewTab = "table" | "matrix" | "path" | "payoff" | "spot";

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

/** ₹ with two decimals, sign first (`-₹90.00`, `₹0.00`) — never `₹-…`. */
function money2(value: number): string {
  return value < 0 ? `-₹${Math.abs(value).toFixed(2)}` : `₹${value.toFixed(2)}`;
}

/** Median gap between consecutive frames, in minutes; null below two frames. */
export function medianGapMinutes(frameList: readonly ReplayFrame[]): number | null {
  if (frameList.length < 2) return null;
  const times = frameList
    .map((frame) => Date.parse(frame.t))
    .filter((value) => Number.isFinite(value))
    .sort((a, b) => a - b);
  if (times.length < 2) return null;
  const gaps = times.slice(1).map((value, index) => (value - times[index]!) / 60000).sort((a, b) => a - b);
  const mid = Math.floor(gaps.length / 2);
  return gaps.length % 2 === 1 ? gaps[mid]! : (gaps[mid - 1]! + gaps[mid]!) / 2;
}

function hasAnyActiveLeg(frame: ReplayFrame, fillIso?: string | null): boolean {
  const known = frameAnyActive(frame);
  if (known !== null) return known;
  if (fillIso) return frame.t >= fillIso;
  return true;
}

/**
 * One human line for the recorded window. A dense 1-minute grid keeps the
 * minute/gap reading; anything sparser is named for what it is — recorded
 * snapshots — because "N of 375 minutes · 0 gaps" would claim a continuity
 * the recording never had.
 */
export function coverageLine(
  coverage: ReplayCoverage,
  displayedFrames?: readonly ReplayFrame[],
): string {
  const first = clockOf(coverage.first);
  const last = clockOf(coverage.last);
  const gaps = `${coverage.gaps} gap${coverage.gaps === 1 ? "" : "s"}`;
  if (!first || !last) return `No priced minutes recorded · ${gaps}.`;
  const range = first === last ? first : `${first}–${last}`;
  const list = displayedFrames ?? null;
  const n = list ? list.length : coverage.frames;
  const median = list ? medianGapMinutes(list) : null;
  const snapshot = list ? n < 20 || (median !== null && median > 2) : n < 20;
  if (snapshot) {
    const unpricedAfterFill = list
      ? list.filter((frame) => frame.priced === false && hasAnyActiveLeg(frame)).length
      : coverage.gaps;
    return `${range} · ${n} recorded snapshots · ${unpricedAfterFill} unpriced-after-fill frames · no recording before ${first} or after ${last}`;
  }
  const parts = [`${range} priced`, `${coverage.frames} of ${SESSION_MINUTES} minutes`, gaps];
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
/** Inline launcher failure: the session never became a pending structure. */
const LAUNCHER_ERROR_COPY =
  "Couldn't open this recorded session with a default buy call — open the Options Dock to build a structure instead.";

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
  const [speed, setSpeed] = createSignal(1);
  let speedUserChanged = false;
  const applyDefaultSpeed = (frameCount: number) => {
    if (!speedUserChanged) setSpeed(defaultSpeedForFrameCount(frameCount));
  };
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
   * Launcher context: which recorded sessions the replay could open. `null`
   * means the lookup failed, `[]` means nothing is recorded yet. The key is
   * the hinted underlying, or "" for every session on the plain page.
   */
  const [launcherSessions] = createResource<ReplaySession[] | null, string | null>(
    () =>
      props.enableLauncher && !hasStructure()
        ? props.hintUnderlying?.trim().toUpperCase() ?? ""
        : null,
    async (hint) => {
      try {
        const sessions = await fetchReplaySessions();
        const rows = hint
          ? sessions.filter((session) => session.underlying?.toUpperCase() === hint)
          : sessions;
        return [...rows].sort((a, b) => b.date.localeCompare(a.date));
      } catch {
        return null;
      }
    },
  );
  const launcherRows = (): ReplaySession[] => {
    const rows = launcherSessions();
    if (!rows) return [];
    return [...rows].sort((a, b) => b.date.localeCompare(a.date));
  };
  const lastRecordedSession = () => launcherRows()[0] ?? null;
  const launcherCopy = () => {
    if (launcherSessions.loading) return "Checking recorded sessions…";
    if (launcherSessions() === null) return "Recorded sessions are unavailable right now.";
    const session = lastRecordedSession();
    if (!session) {
      return props.hintUnderlying
        ? `No recorded replay session for ${symbolLabel()} yet.`
        : "No recorded replay sessions yet.";
    }
    return `Last recorded session: ${session.date} · expiry ${session.expiry} · ${session.frames} frames`;
  };
  const [openingSession, setOpeningSession] = createSignal<string | null>(null);
  const [launcherError, setLauncherError] = createSignal<string | null>(null);
  const sessionKeyOf = (session: ReplaySession) =>
    `${session.underlying}|${session.date}|${session.expiry}`;
  const sessionTestId = (session: ReplaySession) => {
    const clean = (value: string) => value.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    return `replay-launcher-session-${clean(session.underlying)}-${clean(session.expiry || session.date)}`;
  };
  const sessionRowText = (session: ReplaySession) =>
    `${session.underlying} · expiry ${session.expiry} · ${session.date} · ${session.frames} frames${session.source ? ` · ${session.source}` : ""}`;
  /**
   * Open a recorded session as a default ATM buy call: chain snapshot at the
   * session open → preset legs → pending order (the workspace seeder's shape)
   * → the existing preview path in `loadReplay`.
   */
  const openSession = async (session: ReplaySession) => {
    if (openingSession() !== null) return;
    setOpeningSession(sessionKeyOf(session));
    setLauncherError(null);
    try {
      const snapshot = await fetchChainAt(session.underlying, session.date, REPLAY_ENTRY_CLOCK);
      // The recorded snapshot carries no lot size or instrument keys (wire
      // rows are strike/ceLtp/ceOi/ceVol/peLtp/peOi/peVol): the preset only
      // picks the ATM strike here, and the server resolves qty from
      // strike+expiry exactly as on the workspace-seeded replay path.
      const rows = snapshot.legs.map((leg) => ({
        strike: leg.strike,
        ce: { ltp: leg.ceLtp, oi: leg.ceOi, iv: null },
        pe: { ltp: leg.peLtp, oi: leg.peOi, iv: null },
      }));
      const dockMatches = optionsDockState.symbol?.toUpperCase() === session.underlying.toUpperCase();
      const dockLotSize = dockMatches
        ? optionsDockState.expiries.find((entry) => entry.date === session.expiry)?.lotSize
        : undefined;
      const built = buildPreset("long_call", {
        spot: snapshot.spot,
        rows,
        lotSize: dockLotSize && dockLotSize > 0 ? dockLotSize : 1,
      });
      if (!built || built.length === 0) throw new Error("no default buy call for this snapshot");
      setPendingOrder({
        underlying: session.underlying,
        expiry: session.expiry || snapshot.expiry,
        source: "replay",
        entryTs: isoAt(session.date, REPLAY_ENTRY_CLOCK),
        legs: built.map((leg) => ({
          action: leg.side === "sell" ? "SELL" : "BUY",
          opt: leg.type,
          strike: leg.strike,
          lots: Math.max(1, leg.lots),
        })),
      });
      loadReplay();
    } catch {
      setLauncherError(LAUNCHER_ERROR_COPY);
    } finally {
      setOpeningSession(null);
    }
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
  // the clock, so a future 15:00 is never silently assumed. An unknown entry
  // day (the positions book has not landed yet) follows today's clock too:
  // a blind 15:00 bound can end before the fill mark exists and the backend
  // rejects it, while now-clock is after any same-day fill.
  const defaultExitClock = () => {
    const day = entryDay();
    return day === "" || day === istTodayKey() ? istNowClock() : REPLAY_EXIT_CLOCK;
  };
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
    // When the bound trims the payload, the backend gap count no longer
    // describes this window — recompute it from the displayed frames.
    const trimmed = list.length !== base.frames;
    const fillIso = result()?.fillTime ?? null;
    const localGaps = list
      .filter((frame) => frame.priced === false && hasAnyActiveLeg(frame, fillIso))
      .map((frame) => frame.t);
    return {
      ...base,
      frames: list.length,
      first: list[0].t,
      last: list[list.length - 1].t,
      gaps: trimmed ? localGaps.length : base.gaps,
      gapList: trimmed ? localGaps : (base.gapList ?? []),
    };
  };
  const asOf = () => frames()[Math.min(index(), Math.max(0, frames().length - 1))]?.t ?? null;
  const view = createMemo(() => optionsReplayViewAt(result(), asOf()));
  const spot = () => view().current?.spot ?? 0;

  /**
   * SPOT tab data: fetched lazily on first activation, then refetched only
   * when the underlying/session date changes (or RETRY bumps the key). The
   * preview endpoint walks back from today, so the session date becomes a
   * days-back window via `previewDaysForDate`; candles are then filtered to
   * the session day and clipped at the playhead in `toSpotChartCandles`.
   * (Below `spot`/`asOf` because the memo evaluates immediately.)
   */
  const [spotActivated, setSpotActivated] = createSignal(false);
  const [spotRetry, setSpotRetry] = createSignal(0);
  const spotSessionDate = () => entryDay() || frames()[0]?.t.slice(0, 10) || "";
  const [spotData] = createResource(
    () => {
      if (!spotActivated()) return false;
      const underlying = structure()?.underlying ?? "";
      const date = spotSessionDate();
      return underlying && date ? { underlying, date, retry: spotRetry() } : false;
    },
    async (key) => {
      if (!key) return null;
      try {
        return await fetchChartPreview(key.underlying, 5, previewDaysForDate(key.date));
      } catch {
        return null;
      }
    },
  );
  const spotChart = createMemo(() =>
    toSpotChartCandles(spotData(), asOf(), spotSessionDate() || null),
  );
  const spotCandles = createMemo(() => spotChart().candles);
  const spotUnavailable = (): boolean => {
    if (!spotActivated() || spotData.loading) return false;
    const data = spotData();
    return !data || Boolean(data.error) || (data.candles?.length ?? 0) === 0;
  };
  const spotMarkers = () => {
    const rows = spotCandles();
    if (rows.length === 0) return [];
    return [
      {
        time: rows[rows.length - 1]!.time,
        value: spot(),
        shape: "circle" as const,
        text: "PLAYHEAD",
        color: palette.PRIMARY,
      },
    ];
  };
  const spotMetaText = () =>
    `${symbolLabel()} · ${spotChart().date ?? spotSessionDate()} · 5m · playhead ${clockOf(asOf()) ?? "—"}`;
  const expiryValue = () => payoffAtSpot(result(), spot());
  const gapCount = () => coverage()?.gaps ?? 0;
  /** A structure can load successfully while the frame builder returns nothing. */
  const missingFrames = () => result() !== null && frames().length === 0;
  const isCommitted = () => committedId() !== null || result()?.positionId != null;
  const statusColor = () => (isCommitted() ? "positive" : "warning");

  const sortedRawFrames = () =>
    [...rawFrames()].sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
  const legKeyOf = (leg: OptionReplayResult["legs"][number]) => `${leg.strike}-${leg.opt}`;
  const firstActiveFrame = (key?: string | null) =>
    sortedRawFrames().find((frame) =>
      key ? frame.active?.[key] === true : frameAnyActive(frame) === true,
    ) ?? null;
  const fillIsoOverall = () => result()?.fillTime ?? firstActiveFrame()?.t ?? null;
  const fillClockOverall = () => clockOf(fillIsoOverall());
  const fillIsoForLeg = (leg: OptionReplayResult["legs"][number], key: string) =>
    leg.fillTime ?? result()?.fillTime ?? firstActiveFrame(key)?.t ?? null;
  // The LEG CANDLES card fills the rail only while a real chart needs the
  // height; an all-flat/empty stack shrink-wraps so no void is left inside it.
  const anyChartLeg = (): boolean =>
    (result()?.legs ?? []).some((leg) => {
      const rows = clipLegCandlesAtPlayhead(result()?.legCandles?.[legKeyOf(leg)] ?? [], asOf());
      return rows.length > 0 && !isFlatLegSeries(rows);
    });
  const anyLegActiveAtPlayhead = (): boolean => {
    const cur = view().current;
    if (!cur) return false;
    if (frameAnyActive(cur) === null) return true;
    const legs = result()?.legs ?? [];
    if (legs.length > 0) return legs.some((leg) => cur.active?.[legKeyOf(leg)] === true);
    return frameAnyActive(cur) ?? false;
  };
  const noLegFilledAtPlayhead = () => view().current !== null && !anyLegActiveAtPlayhead();
  /** Every displayed frame is known pre-fill: the bound closes before any fill. */
  const noActiveFillWithinBound = (): boolean => {
    const list = frames();
    return (
      list.some((frame) => frameAnyActive(frame) !== null) &&
      list.every((frame) => frameAnyActive(frame) === false)
    );
  };
  const boundBeforeFillWarning = (): string | null => {
    if (!noActiveFillWithinBound()) return null;
    const fillClock = fillClockOverall();
    if (!fillClock) return null;
    return `Exit bound ${exitClock()} is before the ${fillClock} fill — no post-fill mark exists in this bound; extend the bound to replay.`;
  };
  /** Spot and every leg mark identical across all displayed frames. */
  const flatFrames = (): boolean => {
    const list = frames();
    if (list.length < 2) return false;
    const legs = result()?.legs ?? [];
    if (legs.length === 0) return false;
    if (!list.every((frame) => frame.spot === list[0]!.spot)) return false;
    return legs.every((leg) => {
      const key = legKeyOf(leg);
      const first = list[0]!.marks[key];
      return first !== undefined && list.every((frame) => frame.marks[key] === first);
    });
  };
  const timelineText = (): string | null => {
    const r = result();
    if (!r) return null;
    const segments: string[] = [];
    const requested = clockOf(r.entryTime);
    if (requested) segments.push(`Requested ${requested}`);
    const firstFrame = sortedRawFrames()[0];
    const firstClock = firstFrame ? clockOf(firstFrame.t) : null;
    if (firstClock) segments.push(`first recorded snapshot ${firstClock} (signal)`);
    const fillClock = fillClockOverall();
    if (fillClock) {
      const premiums = r.legs.map((leg) => `₹${leg.entryPremium.toFixed(2)}`).join(" / ");
      segments.push(premiums ? `fill ${fillClock} at ${premiums}` : `fill ${fillClock}`);
    }
    const candleTimes = Object.values(r.legCandles ?? {}).flatMap((rows) => rows.map((row) => row.t));
    const firstCandleClock = candleTimes.length ? clockOf([...candleTimes].sort()[0]) : null;
    if (firstCandleClock) segments.push(`first 5-min candle bucket ${firstCandleClock}`);
    return segments.length > 0 ? `${segments.join(" → ")}.` : null;
  };
  const snapshotNoteText = (): string | null => {
    const list = frames();
    if (list.length === 0) return null;
    const median = medianGapMinutes(list);
    const flat = flatFrames();
    if (!((median !== null && median > 5) || list.length < 10 || flat)) return null;
    const clocks = list.map((frame) => clockOf(frame.t)).filter((clock): clock is string => clock !== null);
    const sentence = `Snapshot replay — ${list.length} recorded chain snapshots (${clocks.join(", ")}), prices exactly as recorded and not interpolated between them.`;
    return flat
      ? `${sentence} Recorded spot and leg premiums are identical in all ${list.length} frames — shown exactly as recorded.`
      : sentence;
  };
  const playheadSignalSuffix = (): string => {
    const cur = view().current;
    if (!cur) return "";
    const isFirst = frames()[0]?.t === cur.t;
    const isEntryFrame = result()?.entryTime != null && result()!.entryTime === cur.t;
    if (!(isFirst || isEntryFrame) || anyLegActiveAtPlayhead()) return "";
    const fillClock = fillClockOverall();
    return fillClock ? ` · signal frame — entry fills ${fillClock}` : "";
  };
  const reconcileText = (): string | null => {
    const cur = view().current;
    if (!cur) return null;
    const fillClock = fillClockOverall();
    if (!anyLegActiveAtPlayhead()) {
      return fillClock
        ? `Gross — · entry charges booked at fill ${fillClock} — · Total —`
        : "Gross — · entry charges booked — · Total —";
    }
    const gross = cur.grossPnl;
    const chargesBooked = gross - cur.netPnl;
    const bookedSegment = fillClock
      ? `entry charges booked at fill ${fillClock} ${money2(-chargesBooked)}`
      : `entry charges booked ${money2(-chargesBooked)}`;
    return `Gross ${money2(gross)} · ${bookedSegment} · Total ${money2(cur.netPnl)}`;
  };
  const flatCommitNote = (): string | null => {
    if (!flatFrames()) return null;
    const legs = result()?.legs ?? [];
    if (legs.length === 0) return null;
    const prints = legs.map((leg) => `₹${leg.entryPremium.toFixed(2)}`).join(" / ");
    const fillClock = fillClockOverall();
    const where = fillClock ? `recorded ${fillClock} fill prints` : "recorded fill prints";
    return `Premiums never moved in the recorded frames. Committing books the ${where} (${prints}) — not a live fill.`;
  };
  const sourceBadgeLabel = (): string => {
    const raw = (result()?.rawSource ?? result()?.source ?? "").toLowerCase();
    if (raw === "replay" || raw === "snapshot" || raw === "file") return "RECORDED";
    return result()?.source === "replay" ? "REPLAY" : "PAPER";
  };
  const footnote = () => {
    const cur = view().current ?? frames().at(-1) ?? null;
    const booked = cur ? cur.netPnl - cur.grossPnl : 0;
    return `Expiry payoff is intrinsic value at expiry (gross of costs). The path and P&L above are mark-to-market net of entry charges only. Entry charges booked at this playhead ${money2(booked)} (${money2(result()!.summary.costs)} total).`;
  };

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
  /** Exact entryTs the preview was loaded with; commit reuses it verbatim. */
  let previewEntryTs: string | null = null;

  /**
   * The id-backed path needs the held position's entry day before the first
   * bound is computed (a blind bound can precede the fill mark and 400), and
   * nothing on this page loads the book — so load it here, once per mount,
   * with the same loader the positions panels use. A failed/absent book
   * resolves anyway: `loadReplayNow` then proceeds on the now-clock fallback
   * bound instead of blocking the replay.
   */
  let positionsLoadPromise: Promise<void> | null = null;
  let disposed = false;
  const ensurePositionsLoaded = (): Promise<void> => {
    if (heldPosition() !== null) return Promise.resolve();
    positionsLoadPromise ??= fetchOptionPaperPositions("all")
      .then((rows) => setPositions(rows))
      .catch(() => undefined);
    return positionsLoadPromise;
  };
  const loadReplay = () => {
    if (props.positionId != null && heldPosition() === null) {
      setLoading(true);
      void ensurePositionsLoaded().then(() => {
        if (!disposed) loadReplayNow();
      });
      return;
    }
    loadReplayNow();
  };

  const loadReplayNow = () => {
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
      // Keep an entryTs already stored by this mount's own preview load; a
      // cached preview from an earlier mount only contributes pending's own.
      previewEntryTs = pending?.entryTs ?? previewEntryTs;
      setReplayResult(store.replay);
      applyDefaultSpeed(
        store.replay.frames.filter((frame) => frame.t <= loadedEndTs!).length,
      );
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
    const previewTs =
      id == null ? (pending!.entryTs ?? isoAt(entryDay() || istTodayKey(), REPLAY_ENTRY_CLOCK)) : null;
    if (previewTs !== null) previewEntryTs = previewTs;
    const task = id != null
      ? fetchReplayFrames(id, undefined, endTsIso())
      : previewOptionPaperOrder({
          ...pending!,
          source: "replay",
          entryTs: previewTs!,
          endTs: endTsIso(),
        });
    task
      .then((next) => {
        if (seq !== loadSeq) return;
        setReplay(next);
        setReplayResult(next);
        applyDefaultSpeed(
          next.frames.filter((frame) => !loadedEndTs || frame.t <= loadedEndTs).length,
        );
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
    disposed = true;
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
    const floor = prefersReducedMotion() ? 600 : 40;
    const timer = window.setInterval(() => {
      // Compute the next index outside the updater so landing on the last
      // frame stops playback in the same tick, not one tick later.
      const last = frames().length - 1;
      if (last < 1) {
        setPlaying(false);
        return;
      }
      const current = index();
      if (current >= last) {
        setPlaying(false);
        return;
      }
      const next = current + 1;
      setIndex(next);
      if (next >= last) setPlaying(false);
    }, Math.max(floor, Math.round(600 / speed())));
    onCleanup(() => window.clearInterval(timer));
  });

  createEffect(() => {
    // The chart plots the same bound-filtered frames the panel displays, so
    // its playhead marker can never land on a frame outside the bound.
    const current = result();
    const option = pathChartOption(
      current ? { ...current, frames: frames() } : null,
      asOf(),
      isCompact(),
    );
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
        // Reuse the exact entryTs the preview was loaded with — never the
        // playhead position, which is a viewing cursor, not an entry print.
        entryTs: previewEntryTs ?? pending.entryTs ?? undefined,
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
  // commitBlocked renders adjacent to the commit button (replay-commit-blocked
  // in the commit bar), never duplicated in this top alert.
  const errorCopy = () => (localError() ? COMMIT_ERROR_COPY : storeError() ? LOAD_ERROR_COPY : null);
  const skipped = () => result()?.skipped ?? null;
  const skippedCopy = () =>
    skipped()
      ? `No usable post-fill mark was recorded for these legs, so nothing is priced and no P&L is shown. (${skipped()})`
      : null;
  /** Flat recordings and skipped previews demote COMMIT from filled to outline. */
  const commitDemoted = () => flatFrames() || skipped() !== null;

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
      // The priced close is the last displayed frame's mark, never a summary
      // total computed over a different (unbounded) window.
      const last = frames().at(-1);
      if (last && frameAnyActive(last) !== false && Number.isFinite(last.netPnl)) {
        return `total ${signed(last.netPnl)}`;
      }
    }
    return null;
  };
  const closedCopy = () => {
    const state = closedState();
    if (!state) return null;
    const outcome = closedOutcome();
    if (outcome) return `${state} · ${outcome}`;
    return state === "closed" ? "Closed without a priced close" : `${state} without a priced close`;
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
    // A preview has no close valuation yet: show the bounded last frame
    // honestly instead of inventing exit costs.
    const last = frames().at(-1);
    if (last) {
      const lastClock = clockOf(last.t) ?? "";
      const boundClock = exitClock();
      const gross = Number.isFinite(last.grossPnl) ? last.grossPnl : 0;
      const booked = gross - (Number.isFinite(last.netPnl) ? last.netPnl : 0);
      const warnings: string[] = [];
      if (lastClock && minuteOf(boundClock) > minuteOf(lastClock)) {
        warnings.push(`after last recorded frame ${lastClock}`);
      }
      const sessionEndMin = SESSION_START_MIN + SESSION_MINUTES;
      if (minuteOf(boundClock) < SESSION_START_MIN || minuteOf(boundClock) > sessionEndMin) {
        warnings.push("outside the 09:15–15:30 session");
      }
      const warn = warnings.length > 0 ? ` · ${warnings.join(" · ")}` : "";
      return `Exit bound ${boundClock} — last recorded frame ${lastClock}: premium move ${money2(gross)} − entry charges ${money2(booked)}; exit charges not included${warn}.`;
    }
    return `If closed at ${exitClock()} · no priced mark`;
  };
  /** Exit bound past the last recorded frame (or past 15:30) — the summary warns. */
  const exitBeyondRecorded = (): boolean => {
    const bound = minuteOf(exitClock());
    if (bound > minuteOf("15:30")) return true;
    const lastClock = clockOf(frames().at(-1)?.t);
    return lastClock !== null && bound > minuteOf(lastClock);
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
  // <span>s they always did, and only transform/opacity ever animate. The
  // parity flips are dropped under reduced motion and at the top speed, where
  // flipping every tick reads as shimmer rather than motion.
  const parityMotionEnabled = () => !prefersReducedMotion() && speed() < 15;
  const playheadMotion = () =>
    parityMotionEnabled()
      ? `${transitionClass("playhead")} ${reducedMotionClass()} ${index() % 2 === 0 ? "-translate-y-px" : "translate-y-0"}`
      : "";
  const tileMotion = () =>
    parityMotionEnabled()
      ? `${transitionClass("tile")} ${reducedMotionClass()} ${index() % 2 === 0 ? "translate-y-0" : "-translate-y-px"}`
      : "";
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
    return clock ? `${clock} IST${playheadSignalSuffix()}` : "no priced frame";
  };

  const atLastFrame = () => frames().length > 0 && index() >= frames().length - 1;
  const playbackState = () => (playing() ? "playing" : atLastFrame() ? "ended" : "paused") as
    | "playing"
    | "paused"
    | "ended";
  const playAriaLabel = () =>
    playing()
      ? "Pause replay"
      : atLastFrame()
        ? "Replay from start"
        : index() > 0
          ? "Resume replay"
          : "Play replay";
  const playButtonTitle = () =>
    frames().length < 2 ? "Only one frame recorded" : `${playAriaLabel()} (Space)`;
  const stateBadgeText = () =>
    playbackState() === "playing"
      ? `PLAYING ${speed()}×`
      : playbackState() === "ended"
        ? "ENDED"
        : "PAUSED";
  const playStatusText = () => {
    const count = frames().length;
    if (count === 0) return "";
    if (playing()) return "Playing";
    if (atLastFrame()) return `Ended · Frame ${count} of ${count}`;
    return `Paused at frame ${Math.min(index() + 1, count)} of ${count}`;
  };
  /** One toggle path for the button and the Space shortcut, reset included. */
  const togglePlay = () => {
    if (frames().length < 2) return;
    if (!playing() && index() >= frames().length - 1) setIndex(0);
    setPlaying(!playing());
  };
  const onPanelKeyDown = (event: KeyboardEvent) => {
    const isSpace =
      event.key === " " || event.key === "Spacebar" || event.key === "Space" || event.code === "Space";
    if (!isSpace || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target as HTMLElement | null;
    if (target) {
      const tag = target.tagName?.toLowerCase();
      if (tag === "input" || tag === "select" || tag === "textarea" || tag === "button") return;
      if (target.closest?.("button")) return;
      if (target.isContentEditable) return;
    }
    if (frames().length < 2) return;
    event.preventDefault();
    togglePlay();
  };
  const scrubberTickLabels = (): string[] => {
    const list = frames();
    if (list.length === 0 || list.length > 12) return [];
    const mid = Math.floor((list.length - 1) / 2);
    const indices = [...new Set([0, mid, list.length - 1])];
    return indices
      .map((tick) => clockOf(list[tick].t) ?? list[tick].t)
      .filter((label) => label.length > 0);
  };

  const playControl = () => (
    <Button
      size="sm"
      variant="light"
      color="primary"
      data-testid="replay-play"
      className={`shrink-0 ${buttonMotion()}`}
      aria-label={playAriaLabel()}
      aria-keyshortcuts={frames().length >= 2 ? "Space" : undefined}
      title={playButtonTitle()}
      disabled={frames().length < 2}
      onClick={togglePlay}
    >
      <Show when={playing()} fallback={<PlayGlyph />}>
        <PauseGlyph />
      </Show>
      <span className="ml-1">
        {playing() ? "Pause" : atLastFrame() ? "↺ Replay" : "Play"}
      </span>
    </Button>
  );

  const speedControl = () => (
    <Select
      data-testid="replay-speed"
      size="xs"
      w={84}
      value={String(speed())}
      onChange={(value) => {
        if (!value) return;
        speedUserChanged = true;
        setSpeed(Number(value));
      }}
      data={SPEEDS.map((value) => ({ value: String(value), label: `${value}×` }))}
      aria-label="Replay speed"
    />
  );

  const scrubberControl = () => (
    <Box
      className={isCompact() ? "w-full min-w-0 min-h-11" : "min-w-20 flex-1"}
      title="Drag or use ←/→ — scrubbing pauses playback"
    >
      <Slider
        testId="replay-scrubber"
        label="Replay playhead"
        hideHeader={!isCompact()}
        trackHitHeight={isCompact() ? 44 : undefined}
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
      <Show when={scrubberTickLabels().length > 0}>
        <div
          className="flex items-center justify-between text-ui-micro font-mono tabular-nums text-fin-text-muted"
          data-testid="replay-scrubber-ticks"
          aria-hidden="true"
        >
          <For each={scrubberTickLabels()}>{(label) => <span>{label}</span>}</For>
        </div>
      </Show>
    </Box>
  );

  const clockControl = () => (
    <Text
      size="xs"
      className={`font-mono tabular-nums shrink-0 ${playheadMotion()}`}
      data-testid="replay-clock"
    >
      {asOf() ? `${asOf()!.replace("T", " ").slice(0, 16)}${playheadSignalSuffix()}` : "no priced frame"}
    </Text>
  );

  // Desktop readout group: frame position directly beside the clock at the
  // row's right edge, so the row reads Play | speed | scrubber | readout —
  // not three islands spread across the card. (Below 480px the slider's own
  // header carries the readout instead; see scrubberControl.)
  // One badge, two mutually exclusive branches: the desktop readout row
  // (wide only) and the compact readout row below the scrubber.
  const stateBadgeControl = () => (
    <Badge
      size="xs"
      variant="outline"
      color={playbackState() === "playing" ? "positive" : "warning"}
      className={`shrink-0 ${playheadMotion()}`}
      data-testid="replay-state-badge"
    >
      {stateBadgeText()}
    </Badge>
  );

  const frameClockControl = () => (
    <Box className="flex shrink-0 items-center gap-2">
      <Text size="xs" className="shrink-0 font-mono tabular-nums" data-testid="replay-scrubber-readout">
        {framePosition()}
      </Text>
      {clockControl()}
      <Show when={!isNarrow()}>{stateBadgeControl()}</Show>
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
    // Bottom padding clears the sticky commit bar (~62px incl. py-2) on
    // <1280px: this root is the scrollport's last flow content, so at max
    // scroll the final cards sit 76px above the viewport bottom, readable
    // clear of the bar. Desktop resets it (the bar is static there).
    <div
      className="flex min-h-0 w-full flex-col gap-2 pb-[76px] min-[1280px]:pb-0 min-[1280px]:h-full"
      data-testid="options-replay-panel"
      onKeyDown={onPanelKeyDown}
    >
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
            {sourceBadgeLabel()}
          </Badge>
        </Show>
        <Show when={result()}>
          <Text
            size="xs"
            c={snapshotNoteText() ? "warning" : "dimmed"}
            data-testid="replay-coverage"
            className={`font-mono tabular-nums ${isCompact() ? "basis-full whitespace-normal break-words" : "min-w-0 whitespace-normal break-words"}`}
            title={coverageLine(coverage()!, frames())}
          >
            {coverageLine(coverage()!, frames())}
          </Text>
          <Box className="flex min-w-0 flex-wrap items-center gap-1.5" data-testid="replay-exit-row">
            <Text size="xs" c="dimmed" data-testid="replay-exit-label">
              Price legs at
            </Text>
            <TextInput
              type="time"
              size="xs"
              w={112}
              value={exitClock()}
              onChange={changeExit}
              disabled={!exitApplicable()}
              data-testid="replay-exit-time"
              aria-label="Replay exit time"
            />
            <Text
              size="xs"
              c={closedState() ? "dimmed" : exitBeyondRecorded() ? "warning" : "primary"}
              className={`font-mono tabular-nums ${isCompact() ? "basis-full min-w-0 whitespace-normal break-words" : "min-w-0 whitespace-normal break-words"}`}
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

      <Show when={result()}>
        <Show when={timelineText()}>
          <Text
            size="xs"
            c="dimmed"
            data-testid="replay-timeline"
            className="shrink-0 font-mono tabular-nums whitespace-normal break-words"
          >
            {timelineText()}
          </Text>
        </Show>
        <Show when={snapshotNoteText()}>
          <Text
            size="xs"
            c="dimmed"
            data-testid="replay-snapshot-note"
            className="shrink-0 whitespace-normal break-words"
          >
            {snapshotNoteText()}
          </Text>
        </Show>
        <Show when={boundBeforeFillWarning()}>
          <Text
            size="xs"
            c="warning"
            data-testid="replay-bound-before-fill"
            className="shrink-0 whitespace-normal break-words"
          >
            {boundBeforeFillWarning()}
          </Text>
        </Show>
      </Show>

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
          {skippedCopy()}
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
                    ? "Pick a recorded session to replay a default buy call, or build a structure in the Options Dock."
                    : props.enableLauncher
                      ? "Pick a recorded session to replay a default buy call, or open a structure in the Options Dock to see its payoff path here."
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
                      : closedState() === "closed"
                        ? "Closed without a priced close."
                        : "Expired without a priced close."
                    : "No frames were returned — try another expiry or re-run the scan."}
                </Text>
              </Show>
              <Show when={!missingFrames() && props.enableLauncher}>
                <Show
                  when={launcherRows().length > 0}
                  fallback={(
                    <Text
                      size="xs"
                      c="dimmed"
                      data-testid="replay-launcher-session"
                      className="shrink-0 text-center"
                    >
                      {launcherCopy()}
                    </Text>
                  )}
                >
                  <div
                    data-testid="replay-launcher-list"
                    className="flex max-h-56 w-full flex-col gap-1 overflow-y-auto"
                  >
                    <For each={launcherRows()}>
                      {(session) => (
                        <Button
                          size="sm"
                          variant="outline"
                          className="w-full shrink-0 justify-start"
                          data-testid={sessionTestId(session)}
                          disabled={openingSession() !== null}
                          onClick={() => void openSession(session)}
                        >
                          {openingSession() === sessionKeyOf(session)
                            ? `${sessionRowText(session)} · opening…`
                            : sessionRowText(session)}
                        </Button>
                      )}
                    </For>
                  </div>
                </Show>
                <Show when={launcherError()}>
                  <Text
                    size="xs"
                    c="warning"
                    data-testid="replay-launcher-error"
                    className="shrink-0 text-center whitespace-normal break-words"
                  >
                    {launcherError()}
                  </Text>
                </Show>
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
                </ToolbarRow>
                {scrubberControl()}
                <Box className="flex min-w-0 flex-wrap items-center gap-2">
                  <Text
                    size="xs"
                    c="dimmed"
                    data-testid="replay-frame-timestamp"
                    className={`font-mono tabular-nums ${flowTextClass()}`}
                  >
                    {friendlyFrameClock()}
                    <span className="sr-only"> — {fullFrameText()}</span>
                  </Text>
                  {stateBadgeControl()}
                </Box>
              </div>
            </Show>

            <div className="sr-only" role="status" aria-live="polite" data-testid="replay-play-status">
              {playStatusText()}
            </div>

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
                if (value === "table" || value === "matrix" || value === "path" || value === "payoff" || value === "spot") {
                  setViewTab(value);
                  if (value === "spot") setSpotActivated(true);
                }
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
                <Tab value="spot" data-testid="replay-view-tab-spot" className="shrink-0 whitespace-nowrap">
                  {isNarrow() ? "SPOT" : "SPOT CHART"}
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
                  className="min-h-0 w-full min-w-0 flex-1 p-2 max-[1279px]:min-h-[240px]"
                />
              </TabsPanel>
              <TabsPanel value="spot" keepMounted className="flex flex-1 min-h-0 flex-col" data-testid="replay-spot-panel">
                <div className="flex min-h-0 flex-1 flex-col gap-2 p-2 max-[1279px]:min-h-[240px]">
                  <Text
                    size="xs"
                    c="dimmed"
                    data-testid="replay-spot-meta"
                    className="shrink-0 font-mono tabular-nums"
                  >
                    {spotMetaText()}
                  </Text>
                  <Show
                    when={spotUnavailable()}
                    fallback={(
                      <Show
                        when={spotData.loading}
                        fallback={(
                          <Show
                            when={spotCandles().length > 0}
                            fallback={(
                              <div className="flex flex-1 items-center justify-center">
                                <Text size="xs" c="dimmed" data-testid="replay-spot-empty">
                                  No spot candles at or before the playhead yet.
                                </Text>
                              </div>
                            )}
                          >
                            <div
                              className="min-h-0 flex-1 max-[1279px]:min-h-44"
                              data-testid="replay-spot-chart"
                            >
                              <TradingViewChart
                                chartType="candles"
                                candles={spotCandles()}
                                touchMarkers={spotMarkers()}
                                hideLastValueTag
                              />
                            </div>
                          </Show>
                        )}
                      >
                        <div className="flex flex-1 items-center justify-center">
                          <InlineLoader data-testid="replay-spot-loading" />
                        </div>
                      </Show>
                    )}
                  >
                    <div
                      className="flex flex-1 flex-col items-center justify-center gap-2"
                      data-testid="replay-spot-error"
                    >
                      <Text size="xs" c="dimmed" className="text-center">
                        Spot chart unavailable for this session — candles could not be loaded.
                      </Text>
                      <Button
                        size="xs"
                        variant="outline"
                        data-testid="replay-spot-retry"
                        onClick={() => setSpotRetry((count) => count + 1)}
                      >
                        RETRY
                      </Button>
                    </div>
                  </Show>
                </div>
              </TabsPanel>
              <TabsPanel value="payoff" keepMounted className="flex flex-1 min-h-0 flex-col p-2" data-testid="replay-payoff-panel">
                <PayoffWorkbench
                  legs={workbenchLegs()}
                  spot={spot()}
                  ivVolPoints={chainIv()}
                  asOf={asOf() ?? ""}
                  expiry={expiryLabel()}
                  rangePct={rangePct()}
                  chanceLabel="CHANCE AT PLAYHEAD"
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

              <Text
                size="xs"
                c="dimmed"
                className="shrink-0 whitespace-normal break-words"
                data-testid="replay-footnote"
                title={footnote()}
              >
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
          <WorkstationPanel
            title="LEG CANDLES"
            testId="replay-leg-candles"
            className={anyChartLeg() ? "flex-1 max-[1279px]:flex-none" : "shrink-0 max-[1279px]:flex-none"}
          >
            <Show when={(result()?.legs.length ?? 0) >= 3}>
              <Text
                size="xs"
                c="dimmed"
                className="shrink-0 max-[1279px]:hidden"
                data-testid="replay-leg-candles-scroll-hint"
              >
                Scroll for all legs
              </Text>
            </Show>
            <div
              className={`flex min-h-0 flex-1 flex-col gap-2 max-[1279px]:flex-none ${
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
                  const allCandles = () => result()?.legCandles?.[key] ?? [];
                  const candles = () => clipLegCandlesAtPlayhead(allCandles(), asOf());
                  const mark = () => legMark(allCandles(), exitClock());
                  const offsetBars = () => (candles().length < 10 ? 2 : 6);
                  const flatMessage = () => {
                    const rows = candles();
                    if (rows.length === 1) {
                      return `Only one recorded candle (${rows[0]!.t.slice(11, 16)}) — movement cannot be assessed from one print.`;
                    }
                    const first = rows[0]?.t.slice(11, 16) ?? "";
                    const last = rows[rows.length - 1]?.t.slice(11, 16) ?? first;
                    const span = first === last ? first : `${first}–${last}`;
                    const where = rows.length === 2 ? "in both" : `in all ${rows.length}`;
                    return `No recorded price movement between the ${rows.length} five-minute candles (${span}) — premium ₹${(rows[0]?.c ?? 0).toFixed(2)} ${where}.`;
                  };
                  const fillClock = () => clockOf(fillIsoForLeg(leg, key));
                  // Flat and empty legs collapse to auto height — no flex-1 /
                  // min-h-56 void — so the sibling cards absorb the freed space.
                  const collapsed = () => candles().length === 0 || isFlatLegSeries(candles());
                  const axisLabels = (): [string, string] | null => {
                    const rows = candles();
                    if (rows.length < 2) return null;
                    const first = clockOf(rows[0]!.t) ?? rows[0]!.t.slice(11, 16);
                    const last = clockOf(rows[rows.length - 1]!.t) ?? rows[rows.length - 1]!.t.slice(11, 16);
                    return [first, last];
                  };
                  return (
                    <div
                      className={`flex min-w-0 flex-col gap-1 rounded-[4px] bg-fin-surface-alt/40 p-2 ${
                        collapsed()
                          ? "shrink-0"
                          : (result()?.legs.length ?? 0) >= 3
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
                            {fillClock() ? `entry ${fillClock()} ₹${leg.entryPremium.toFixed(2)}` : `entry ₹${leg.entryPremium.toFixed(2)}`}
                          </span>
                          <Show
                            when={mark()}
                            fallback={<span>no exit candle at or before {exitClock()}</span>}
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
                          <div className="flex min-h-11 items-center justify-center">
                            <Text
                              size="xs"
                              c="dimmed"
                              data-testid={`replay-leg-candle-empty-${key}`}
                            >
                              {allCandles().length > 0
                                ? "No candles at or before the playhead"
                                : "No priced candles"}
                            </Text>
                          </div>
                        }
                      >
                        <Show
                          when={isFlatLegSeries(candles())}
                          fallback={
                            <>
                              <div
                                className="min-h-0 flex-1 max-[1279px]:min-h-44"
                                data-testid={`replay-leg-candle-chart-${key}`}
                              >
                                <TradingViewChart
                                  chartType="candles"
                                  candles={toChartCandles(candles())}
                                  touchMarkers={legCandleMarkers(leg, allCandles(), exitClock(), asOf())}
                                  markLines={legCandleMarkLines(leg)}
                                  leftOffsetBars={offsetBars()}
                                  rightOffsetBars={offsetBars()}
                                  hideLastValueTag
                                />
                              </div>
                              <Show when={axisLabels()}>
                                {(labels) => (
                                  <div
                                    className="flex shrink-0 items-center justify-between gap-2 font-mono tabular-nums text-ui-micro text-fin-text-muted"
                                    data-testid={`replay-leg-axis-${key}`}
                                    aria-hidden="true"
                                  >
                                    <span>{`${labels()[0]} `}</span>
                                    <span className="flex-1 text-center">·····</span>
                                    <span>{` ${labels()[1]}`}</span>
                                  </div>
                                )}
                              </Show>
                            </>
                          }
                        >
                          <div
                            className="flex min-h-11 items-center justify-center"
                            data-testid={`replay-leg-flat-${key}`}
                          >
                            <Text size="xs" c="dimmed">
                              {flatMessage()}
                            </Text>
                          </div>
                        </Show>
                      </Show>
                    </div>
                  );
                }}
              </For>
            </div>
          </WorkstationPanel>

          {/* Right column, bottom: one aligned row per leg, then the playhead
              P&L strip under a single divider — no per-tile borders. */}
          <WorkstationPanel title="LEGS AT PLAYHEAD" testId="replay-legs" className="shrink-0">
            <For each={result()!.legs}>
              {(leg) => {
                const key = `${String(leg.strike)}-${leg.opt}`;
                const inactive = () => view().current?.active?.[key] === false;
                const fillClock = () => clockOf(fillIsoForLeg(leg, key));
                const mark = () => view().current?.marks[key] ?? leg.entryPremium;
                const pnl = () =>
                  (leg.action === "BUY" ? 1 : -1) *
                  (mark() - leg.entryPremium) * Number(leg.qty);
                const valueText = () =>
                  inactive()
                    ? `— not filled yet${fillClock() ? ` (fill ${fillClock()})` : ""}`
                    : `${leg.entryPremium.toFixed(2)} → ${mark().toFixed(2)} mark · ${signed(pnl())} (gross, excl. charges)`;
                return (
                  // Desktop: one aligned row, but the value wraps within its
                  // min-w-0 cell — in the ~356px rail the `(gross, excl.
                  // charges)` suffix drops to a second line instead of
                  // clipping mid-word. Narrow: label above, value below.
                  <div
                    className={`flex items-baseline justify-between gap-2 max-[639px]:flex-col max-[639px]:items-start max-[639px]:gap-1 ${tileMotion()}`}
                  >
                    <Text size="xs" fw={700} className="shrink-0">
                      {`${leg.action} ${leg.strike} ${leg.opt} ×${leg.lots}`}
                    </Text>
                    <Text
                      size="xs"
                      className="min-w-0 whitespace-normal break-words text-right font-mono tabular-nums max-[639px]:text-left"
                      style={{ color: inactive() ? undefined : tone(pnl()) }}
                      title={valueText()}
                    >
                      {valueText()}
                    </Text>
                  </div>
                );
              }}
            </For>
            <Show when={reconcileText()}>
              <Text
                size="xs"
                c="dimmed"
                data-testid="replay-pnl-reconcile"
                className="shrink-0 font-mono tabular-nums whitespace-normal break-words"
              >
                {reconcileText()}
              </Text>
            </Show>
            <div
              className="grid grid-cols-2 gap-x-3 gap-y-2 border-t border-fin-border-subtle pt-2"
              data-testid="replay-pnl-stats"
            >
              <div className={tileMotion()} data-testid="replay-realized">
                <Text span size="xs" c="dimmed" className="block uppercase">
                  {view().realized === 0 && (!isCommitted() || closedState() === null)
                    ? "Realized — none yet (position open)"
                    : "Realized"}
                </Text>
                <StatValue
                  text={noLegFilledAtPlayhead() ? "—" : signed(view().realized)}
                  tooltip={noLegFilledAtPlayhead() ? "No leg has filled at this playhead." : undefined}
                />
              </div>
              <div className={tileMotion()} data-testid="replay-unrealized">
                <Text span size="xs" c="dimmed" className="block uppercase">
                  Unrealized
                </Text>
                <StatValue
                  text={noLegFilledAtPlayhead() ? "—" : signed(view().unrealized)}
                  color={noLegFilledAtPlayhead() ? undefined : tone(view().unrealized)}
                  tooltip={noLegFilledAtPlayhead() ? "No leg has filled at this playhead." : undefined}
                />
              </div>
              <div className={tileMotion()} data-testid="replay-total">
                <Text span size="xs" c="dimmed" className="block uppercase">
                  Total
                </Text>
                <StatValue
                  text={noLegFilledAtPlayhead() ? "—" : signed(view().total)}
                  color={noLegFilledAtPlayhead() ? undefined : tone(view().total)}
                  tooltip={noLegFilledAtPlayhead() ? "No leg has filled at this playhead." : undefined}
                />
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
              <Show when={flatCommitNote()}>
                <Text
                  size="xs"
                  c="warning"
                  data-testid="replay-flat-commit-note"
                  className="shrink-0 whitespace-normal break-words"
                >
                  {flatCommitNote()}
                </Text>
              </Show>
            </Show>
          </WorkstationPanel>
          <Show when={!isCommitted()}>
            <div
              data-testid="replay-commit-bar"
              className="sticky bottom-0 z-10 shrink-0 bg-fin-surface py-2 min-[1280px]:static min-[1280px]:p-0"
            >
              <Show when={commitBlocked()}>
                <Text
                  size="xs"
                  c="warning"
                  data-testid="replay-commit-blocked"
                  className="mb-2 block whitespace-normal break-words"
                >
                  {commitBlocked()}
                </Text>
              </Show>
              <ToolbarRow justify="flex-end" gap={16} data-testid="replay-actions" className="shrink-0">
                <Button
                  size="sm"
                  variant={commitDemoted() ? "outline" : "filled"}
                  className={`w-full min-[1280px]:w-auto ${buttonMotion()}`}
                  data-testid="replay-commit"
                  onClick={() => void commit()}
                  disabled={loading() || closedState() !== null || noActiveFillWithinBound()}
                  title={boundBeforeFillWarning() ?? undefined}
                >
                  COMMIT TO PAPER BOOK
                </Button>
              </ToolbarRow>
            </div>
          </Show>
          </div>
        </div>
      </Show>
    </div>
  );
}

export default ReplayPanel;
