import { createEffect, createMemo, createResource, createSignal, For, lazy, onCleanup, onMount, Show, untrack, type JSX } from "solid-js";
import { useNavigate } from "@solidjs/router";
import {
  Alert, Badge, Box, Button, Paper, Select, Slider, Stack, Tab, Tabs, TabsList, TabsPanel, Text,
  TextInput, ToolbarRow, useMediaQuery, TYPE_CLASS, typeStyle,
} from "@/ui";
import { showNotification } from "@/ui/notifications";
import { EmptyState, InlineLoader } from "@/components/common/states";
import { LazyBoundary } from "@/components/common/LazyBoundary";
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
  subscribe,
  upsertPosition,
} from "@/state/optionsPaper";
import { useStoreSnapshot } from "@/hooks/useStoreSubscription";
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
import { SESSION_MINUTES, SESSION_START_MIN } from "@/utils/marketClock";
import * as palette from "@/ui/palette";
import { fetchChartPreview, previewDaysForDate } from "@/api/chartPreview";
import { IconChartBar } from "@/ui/icons";
import { IconPlayerPause, IconPlayerPlay } from "@/components/common/Icons";
import {
  pathChartBase,
  pathChartOptionAt,
  spotFallbackCandles as toFallbackCandles,
  toSpotChartCandles,
} from "./replayCharts";
import { prefersReducedMotion, reducedMotionClass, transitionClass } from "./replayMotion";
import { FOCUS_RING_INSET } from "@/ui/selection";

// The advanced payoff views are non-default tabs: their code (the TanStack
// payoff table, the expiry heatmap) only runs after the user opens them, so
// keep it out of the route chunk (same Show-gated lazy pattern as the patterns
// result surfaces).
const PayoffTable = lazy(() =>
  import("@/components/options/PayoffTable").then((m) => ({ default: m.PayoffTable })),
);
const PayoffHeatmap = lazy(() =>
  import("@/components/options/PayoffHeatmap").then((m) => ({ default: m.PayoffHeatmap })),
);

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

/** `Mon, 08 Dec 2026` for an ISO date/datetime; the raw string when unparseable. */
export function fmtDay(value: string | null | undefined): string {
  const raw = value ?? "";
  const day = raw.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return raw;
  const parsed = new Date(`${day}T00:00:00+05:30`);
  if (Number.isNaN(parsed.getTime())) return raw;
  return new Intl.DateTimeFormat("en-IN", {
    weekday: "short",
    day: "2-digit",
    month: "short",
    year: "numeric",
    timeZone: "Asia/Kolkata",
  }).format(parsed);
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
/** Pre-result end-of-day clock; the bound day is today (see exitDay). */
const REPLAY_PAST_EXIT_CLOCK = "23:59";

function isoAt(day: string, clock: string): string {
  return `${day}T${clock}:00+05:30`;
}

/**
 * Earliest usable snapshot timestamp for underlying+expiry on `day`, from
 * the sessions payload (`firstTs` is the backend's first usable stamp).
 * The recorder may start well after the 09:15 session open, so a preview
 * seeded at 09:15 has no chain snapshot to price from (backend 400) even
 * though the legs are fine — the entry must clamp up to this instant.
 */
export function earliestSnapshotTs(
  sessions: readonly ReplaySession[],
  underlying: string,
  expiry: string,
  day: string,
): string | null {
  let best: string | null = null;
  for (const session of sessions) {
    if (session.underlying?.toUpperCase() !== underlying.toUpperCase()) continue;
    if (session.expiry?.slice(0, 10) !== expiry.slice(0, 10)) continue;
    if (session.date?.slice(0, 10) !== day) continue;
    const ts = session.firstTs;
    if (ts && (best === null || ts < best)) best = ts;
  }
  return best;
}

/**
 * Clamp a requested preview entry up to the earliest available snapshot
 * when it precedes it (the next available snapshot ≥ requested, given the
 * payload carries only the first stamp). A requested time at/after the
 * first snapshot — or no session data at all — passes through unchanged,
 * preserving the backend's own validation for every other case.
 */
export function clampEntryTs(requested: string, earliest: string | null): string {
  if (!earliest) return requested;
  const requestedMs = Date.parse(requested);
  const earliestMs = Date.parse(earliest);
  if (!Number.isFinite(requestedMs) || !Number.isFinite(earliestMs)) return requested;
  return requestedMs < earliestMs ? earliest : requested;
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
 * One terse line for the recorded window: range + price count (+ shortfall
 * counts only when present). A sparse grid is named snapshots, a dense one
 * 1-minute prices — never a continuity claim the recording never had.
 */
export function coverageLine(
  coverage: ReplayCoverage,
  displayedFrames?: readonly ReplayFrame[],
): string {
  const first = clockOf(coverage.first);
  const last = clockOf(coverage.last);
  if (!first || !last) return "No priced minutes recorded.";
  const range = first === last ? first : `${first}–${last}`;
  const list = displayedFrames ?? null;
  const n = list ? list.length : coverage.frames;
  const median = list ? medianGapMinutes(list) : null;
  const snapshot = list ? n < 20 || (median !== null && median > 2) : n < 20;
  if (snapshot) {
    const unpricedAfterFill = list
      ? list.filter((frame) => frame.priced === false && hasAnyActiveLeg(frame)).length
      : coverage.gaps;
    const parts = [`${range} IST`, `${n} snapshot${n === 1 ? "" : "s"}`];
    if (unpricedAfterFill > 0) parts.push(`${unpricedAfterFill} unpriced`);
    return parts.join(" · ");
  }
  const parts = [`${range} IST`, `${coverage.frames} 1m prices`];
  if (coverage.gaps > 0) parts.push(`${coverage.gaps} missing`);
  return parts.join(" · ");
}

export interface PositionCommentSegment {
  text: string;
  href?: string;
}

/**
 * Splits a position comment into plain-text and link segments. Only the first
 * http(s) URL is linkified — trailing sentence punctuation and unbalanced
 * closers stay with the note text. With no reliably extractable URL the whole
 * comment stays plain text, apart from a sole http-prefixed token, which is
 * itself the link.
 */
export function parsePositionComment(raw: string): PositionCommentSegment[] {
  const text = raw.trim();
  if (!text) return [];
  const match = /https?:\/\/[^\s<>"']+/i.exec(text);
  if (!match) {
    return text.startsWith("http") && !/\s/.test(text)
      ? [{ text, href: text }]
      : [{ text }];
  }
  let url = match[0];
  let trailing = "";
  while (url.length > 0) {
    const last = url[url.length - 1]!;
    const isCloser =
      (last === ")" && !url.includes("(")) ||
      (last === "]" && !url.includes("[")) ||
      (last === "}" && !url.includes("{"));
    if (/[.,;:!?]/.test(last) || isCloser) {
      trailing = last + trailing;
      url = url.slice(0, -1);
      continue;
    }
    break;
  }
  if (!url || url === "http://" || url === "https://") return [{ text }];
  const segments: PositionCommentSegment[] = [];
  const before = text.slice(0, match.index);
  const after = trailing + text.slice(match.index + match[0].length);
  if (before) segments.push({ text: before });
  segments.push({ text: url, href: url });
  if (after) segments.push({ text: after });
  return segments;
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
  "Couldn't load the recorded prices for this replay. Press Retry — if it keeps failing, rebuild the same option legs in the Options Dock.";
const COMMIT_ERROR_COPY =
  "Couldn't commit this structure to the paper book. No order was placed — try again.";
const CHART_ERROR_COPY =
  "The P&L chart couldn't be drawn. The payoff figures below are still current.";
/** Full explanation behind the compact IV status in the playback row. */
const IV_BANNER_TEXT =
  "No implied volatility (IV) quote was recorded, so payoff uses intrinsic value only (no time value).";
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

function StatValue(props: { text: string; tooltip?: string; color?: string }) {
  return (
    <Text
      span
      className="block w-full min-w-0 truncate font-mono tabular-nums"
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
  /** "neutral" demotes the title ink from the amber primary to muted text. */
  titleTone?: "primary" | "neutral";
}) {
  return (
    <Paper
      data-testid={props.testId}
      className={`flex flex-col min-w-0 min-h-0 overflow-hidden rounded-fin border border-fin-border-default bg-fin-surface ${props.className ?? ""}`}
    >
      {/* Inset rules are intentionally fainter than the section's own boundary:
          a full-contrast rule here would read as a second border-on-border. */}
      <ToolbarRow gap={8} wrap={false} className="shrink-0 px-3 py-1.5 border-b border-fin-border-subtle">
        <Text
          fw={700}
          className="uppercase truncate"
          title={props.title}
          style={{
            ...typeStyle("label"),
            "font-family": palette.MONO,
            "letter-spacing": "0.08em",
            "line-height": "1.2",
            color: props.titleTone === "neutral" ? "var(--color-fin-text-muted)" : "var(--color-fin-primary)",
          }}
        >
          {props.title}
        </Text>
      </ToolbarRow>
      <Stack spacing="sm" className="flex-1 min-h-0 min-w-0 p-2">
        {props.children}
      </Stack>
    </Paper>
  );
}

export function ReplayPanel(props: ReplayPanelProps) {
  const [replayResult, setReplayResult] = createSignal<OptionReplayResult | null>(null);
  const [loading, setLoading] = createSignal(false);
  const [storeError, setStoreError] = createSignal<string | null>(null);
  const [index, setIndex] = createSignal(0);
  const [playing, setPlaying] = createSignal(false);
  /** Set only when a scrub interrupted playback; cleared on play/load. */
  const [scrubPaused, setScrubPaused] = createSignal(false);
  const [speed, setSpeed] = createSignal(1);
  let speedUserChanged = false;
  /** True while the frame-count default (≠1×) is in effect untouched. */
  const [speedAutoApplied, setSpeedAutoApplied] = createSignal(false);
  const applyDefaultSpeed = (frameCount: number) => {
    if (speedUserChanged) return;
    const next = defaultSpeedForFrameCount(frameCount);
    setSpeed(next);
    setSpeedAutoApplied(next !== 1);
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
  // Launcher/preview (no positionId): the P&L path is the primary view — it
  // is the one view that moves during the day, and IV availability never
  // auto-selects a different tab. Single-position view (from the book): the
  // expiry payoff is the answer the trader came for, so it opens first.
  const [viewTab, setViewTab] = createSignal<ViewTab>(props.positionId != null ? "payoff" : "path");
  // A tab body is imported after its tab is opened once. The Tabs stay
  // keepMounted, so once opened a panel keeps its state across switches; the
  // only change is that an unvisited tab has no body yet.
  const [openedTabs, setOpenedTabs] = createSignal<ReadonlySet<ViewTab>>(new Set([viewTab()]));
  const markTabOpened = (tab: ViewTab) =>
    setOpenedTabs((prev) => (prev.has(tab) ? prev : new Set(prev).add(tab)));
  const selectTab = (tab: ViewTab) => {
    setViewTab(tab);
    markTabOpened(tab);
  };
  const [rangeIndex, setRangeIndex] = createSignal<number>(DEFAULT_RANGE_INDEX);
  const [selectedExpiry, setSelectedExpiry] = createSignal<string | null>(null);
  const [cellNote, setCellNote] = createSignal<string | null>(null);
  const isNarrow = useMediaQuery("(max-width: 639px)");
  // The slider/readout rows are single nowrap lines; below 480px they must be
  // decomposed into stacked rows so the complete timestamps and labels are read.
  const isCompact = useMediaQuery("(max-width: 479px)");
  const navigate = useNavigate();
  const pathChart = createECharts();
  // Reactive snapshot of the paper book, read only by positionComment: a
  // cold-load positions arrival must re-render the comment on its own, not
  // wait for a later replay signal. Other store reads stay plain.
  const paperState = useStoreSnapshot(subscribe, getOptionsPaperState);

  const result = replayResult;
  const structure = () => result() ?? getOptionsPaperState().pendingOrder;
  const hasStructure = () => Boolean(structure()?.underlying);
  const symbolLabel = () =>
    structure()?.underlying || props.hintUnderlying || "No structure selected";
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
    return `Last recorded day: ${fmtDay(session.date)} · expiry ${fmtDay(session.expiry)} · ${session.frames} chain snapshots recorded that day`;
  };
  const [openingSession, setOpeningSession] = createSignal<string | null>(null);
  const [launcherError, setLauncherError] = createSignal<string | null>(null);
  const sessionKeyOf = (session: ReplaySession) =>
    `${session.underlying}|${session.date}|${session.expiry}`;
  const sessionTestId = (session: ReplaySession) => {
    const clean = (value: string) => value.replace(/[^a-zA-Z0-9]+/g, "-").replace(/^-+|-+$/g, "");
    return `replay-launcher-session-${clean(session.underlying)}-${clean(session.expiry || session.date)}`;
  };
  const sourceGloss = (session: ReplaySession): string => {
    const key = (session.source ?? "").toLowerCase();
    if (key === "snapshot") return "recorded chain snapshots";
    if (key === "chain10s") return "10-second chain recording";
    if (key === "upstops" || key === "upstox") return "Upstox prices";
    return session.source || "recorded chain snapshots";
  };
  const sessionRowLine1 = (session: ReplaySession) =>
    `${session.underlying} · recorded ${fmtDay(session.date)} · expiry ${fmtDay(session.expiry)} · ${session.frames} chain snapshots recorded that day${session.source === "snapshot" ? "" : ` · ${sourceGloss(session)}`}${
      session.usableFrames != null && session.usableFrames !== session.frames
        ? ` · ${session.usableFrames} usable for this expiry`
        : ""
    }`;
  const SESSION_ROW_LINE2 = "Replay as a buy call at the 09:15 ATM strike";
  /**
   * A launcher pick is only a proposal until the user confirms it: fetch the
   * chain at the session open and build the default ATM buy call, then wait
   * in `launcherConfirm` without touching the pending order. Starting the
   * replay is the existing `setPendingOrder` + `loadReplay` path, verbatim.
   */
  const [launcherConfirm, setLauncherConfirm] = createSignal<{
    session: ReplaySession;
    order: OptionPaperOrderRequest;
    strike: number;
    lots: number;
  } | null>(null);
  // Focus bookkeeping for the confirm box: the panel root scopes every
  // lookup, and the invoking session button is where focus returns on
  // cancel (its row is disabled while the session opens, which drops
  // focus to <body> — the confirm must claim it instead).
  let panelRootEl: HTMLDivElement | undefined;
  let launcherConfirmInvoker: HTMLElement | null = null;
  let launcherConfirmInvokerTestId: string | null = null;
  const openSession = async (session: ReplaySession) => {
    if (openingSession() !== null) return;
    setOpeningSession(sessionKeyOf(session));
    setLauncherError(null);
    setLauncherConfirm(null);
    try {
      // Price the default call from the earliest recorded snapshot, not
      // the 09:15 open: the recorder may have started later that morning.
      const entryClock = clockOf(session.firstTs) ?? REPLAY_ENTRY_CLOCK;
      const snapshot = await fetchChainAt(session.underlying, session.date, entryClock);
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
      const firstLeg = built[0];
      setLauncherConfirm({
        session,
        strike: Number(firstLeg.strike),
        lots: Math.max(1, firstLeg.lots),
        order: {
          underlying: session.underlying,
          expiry: session.expiry || snapshot.expiry,
          source: "replay",
          entryTs: session.firstTs ?? isoAt(session.date, entryClock),
          legs: built.map((leg) => ({
            action: leg.side === "sell" ? "SELL" : "BUY",
            opt: leg.type,
            strike: leg.strike,
            lots: Math.max(1, leg.lots),
          })),
        },
      });
    } catch {
      setLauncherError(LAUNCHER_ERROR_COPY);
    } finally {
      setOpeningSession(null);
    }
  };
  const startLauncherConfirm = () => {
    const pending = launcherConfirm();
    if (!pending) return;
    setLauncherConfirm(null);
    setPendingOrder(pending.order);
    loadReplay();
  };
  /** Cancel restores focus to the session button that opened the confirm. */
  const cancelLauncherConfirm = () => {
    if (!launcherConfirm()) return;
    setLauncherConfirm(null);
    const restoreFocus = () => {
      const stored = launcherConfirmInvoker;
      const byTestId = launcherConfirmInvokerTestId
        ? panelRootEl?.querySelector<HTMLElement>(`[data-testid="${launcherConfirmInvokerTestId}"]`)
        : null;
      const target = byTestId ?? (stored?.isConnected ? stored : null);
      if (target && !(target instanceof HTMLButtonElement && target.disabled)) target.focus();
    };
    restoreFocus();
    queueMicrotask(restoreFocus);
  };
  // Land focus on Start when the confirm opens; the session rows are
  // disabled while a session is opening, so none of them can hold it.
  createEffect(() => {
    if (!launcherConfirm()) return;
    queueMicrotask(() => {
      if (!launcherConfirm()) return;
      panelRootEl
        ?.querySelector<HTMLElement>('[data-testid="replay-launcher-confirm-start"]')
        ?.focus();
    });
  });

  /** The paper row behind the replay, when the book has loaded it. */
  const heldPosition = () => {
    const id = committedId() ?? result()?.positionId ?? props.positionId ?? null;
    if (id == null) return null;
    return getOptionsPaperState().positions.find((row) => row.id === id) ?? null;
  };

  /**
   * Provenance carried on the booked position; a pending order's comment shows
   * in preview until the position is committed and takes over.
   */
  const positionComment = () =>
    (heldPosition()?.comment ?? paperState().pendingOrder?.comment ?? "").trim();
  const commentSegments = () => parsePositionComment(positionComment());

  /** User-picked close time; null follows `?endTs=` or the smart default. */
  const [exitOverride, setExitOverride] = createSignal<string | null>(null);
  const entryDay = () =>
    (getOptionsPaperState().pendingOrder?.entryTs
      ?? heldPosition()?.entryTs
      ?? result()?.frames[0]?.t
      ?? "").slice(0, 10);
  // Before any result exists there is no last-frame settle yet: today and
  // unknown entry days follow the clock, while a known PAST entry day bounds
  // through TODAY at 23:59. A 15:00 bound was unsafe pre-result: on sparse
  // past recordings it can end at (or before) the fill frame, and gross P&L
  // needs a frame strictly after fill — the backend rejects the whole
  // request, so no result ever arrives to settle from. Entry-day 23:59 is
  // not a superset either: an evening booking whose leg fill lands on the
  // NEXT session (sparse multi-day recording) has no fill bar at/before
  // entry-day end, so the backend 400s. Through-today is the superset: the
  // backend clamps to the last recorded frame and the settle re-syncs from
  // the result (below). Once a result exists, the last-frame settle is only
  // a display/clamp bound: the backend bound is exclusive (frames t <
  // endTs), so reloading with that frame's own clock drops the last frame
  // and walks backward minute by minute — it is not a fixed point. The
  // reload guard stays stable because loadReplayNow re-syncs loadedEndTs to
  // the response-derived bound before publishing the result.
  const lastFrameIso = () => result()?.frames.at(-1)?.t ?? null;
  const defaultExitClock = () => {
    const lastClock = clockOf(lastFrameIso());
    if (lastClock) return lastClock;
    const day = entryDay();
    return day === "" || day === istTodayKey() ? istNowClock() : REPLAY_PAST_EXIT_CLOCK;
  };
  const exitClock = () => exitOverride() ?? clockOf(props.endTs) ?? defaultExitClock();
  const exitDay = () => {
    if (exitOverride()) return entryDay() || istTodayKey();
    if (props.endTs) return props.endTs.slice(0, 10);
    const last = lastFrameIso();
    if (last) return last.slice(0, 10);
    // Pre-result: today bounds every case — a known past entry day goes
    // through today (see defaultExitClock), today/unknown already are today.
    return istTodayKey();
  };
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
  /** Value-bearing name for the path chart canvas: playhead P&L, series
      range and span, mirroring the visible legend sentence. */
  const pathChartAriaLabel = (): string => {
    const list = frames();
    if (list.length === 0) return "Profit/loss over time: no recorded frames yet";
    const at = list[Math.min(index(), list.length - 1)]!;
    const values = list.map((frame) => (Number.isFinite(frame.netPnl) ? frame.netPnl : 0));
    const range = `range ${signed(Math.min(...values))} to ${signed(Math.max(...values))}`;
    const span = `${clockOf(list[0]!.t) ?? "—"} to ${clockOf(list[list.length - 1]!.t) ?? "—"}`;
    return `Profit/loss over time. Net P&L ${signed(Number.isFinite(at.netPnl) ? at.netPnl : 0)} at ${clockOf(at.t) ?? "—"} (replay playhead); ${range} over ${list.length} recorded frames, ${span}. Shaded = profit/loss · dashed = before entry fill · pale = rest of the day`;
  };

  /**
   * SPOT tab data: fetched lazily on first activation, then refetched only
   * when the underlying/session date changes (or RETRY bumps the key). The
   * preview endpoint walks back from today, so the session date becomes a
   * days-back window via `previewDaysForDate`; candles are then filtered to
   * the session day and clipped at the playhead in `toSpotChartCandles`.
   * (Below `spot`/`asOf` because the memo evaluates immediately.)
   */
  const SPOT_FETCH_TIMEOUT_MS = 10_000;
  const [spotActivated, setSpotActivated] = createSignal(false);
  const [spotTimedOut, setSpotTimedOut] = createSignal(false);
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
      setSpotTimedOut(false);
      // The preview endpoint can hang ~30s before answering empty; race it
      // against 10s so the error + Retry state arrives promptly instead.
      // The timeout rejection carries a marker so the panel can say so.
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("spot-fetch-timeout")), SPOT_FETCH_TIMEOUT_MS);
        });
        return await Promise.race([
          fetchChartPreview(key.underlying, 5, previewDaysForDate(key.date)),
          timeout,
        ]);
      } catch (error) {
        if (error instanceof Error && error.message === "spot-fetch-timeout") setSpotTimedOut(true);
        return null;
      } finally {
        if (timer) clearTimeout(timer);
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
  const spotFallbackCandles = createMemo(() => toFallbackCandles(frames(), asOf()));
  const spotFallbackUsable = (): boolean =>
    spotUnavailable() && spotFallbackCandles().length > 0;
  const playheadMarkerFor = (rows: readonly { time: string }[]) => {
    if (rows.length === 0) return [];
    const lastTime = rows[rows.length - 1]!.time;
    return [
      {
        time: lastTime,
        value: spot(),
        shape: "circle" as const,
        text: lastTime.length >= 16 ? lastTime.slice(11, 16) : lastTime,
        color: palette.PRIMARY,
      },
    ];
  };
  const spotMarkers = () => playheadMarkerFor(spotCandles());
  const spotFallbackMarkers = () => playheadMarkerFor(spotFallbackCandles());
  const spotMetaText = () =>
    `${symbolLabel()} · ${fmtDay(spotChart().date ?? spotSessionDate())} · 5-minute candles · replay time ${clockOf(asOf()) ?? "—"}`;
  const spotFallbackNote = (): string | null => {
    if (spotFallbackUsable()) {
      return "Showing recorded underlying snapshots — spot candles unavailable.";
    }
    const chosen = spotChart().date;
    const session = spotSessionDate();
    if (!chosen || !session || chosen === session) return null;
    return `Showing spot candles for ${fmtDay(chosen)} — the last trading day recorded before ${fmtDay(session)}.`;
  };
  const expiryValue = () => payoffAtSpot(result(), spot());
  const gapCount = () => coverage()?.gaps ?? 0;
  /** A structure can load successfully while the frame builder returns nothing. */
  const missingFrames = () => result() !== null && frames().length === 0;
  const isCommitted = () => committedId() !== null || result()?.positionId != null;

  const sortedRawFrames = () =>
    [...rawFrames()].sort((a, b) => (a.t < b.t ? -1 : a.t > b.t ? 1 : 0));
  /** Backend leg key when present; strike-opt is the legacy-payload fallback. */
  const strikeOptKeyOf = (leg: OptionReplayResult["legs"][number]) => `${leg.strike}-${leg.opt}`;
  const legKeyOf = (leg: OptionReplayResult["legs"][number]) => leg.key ?? strikeOptKeyOf(leg);
  const frameLegOf = (leg: OptionReplayResult["legs"][number], frame: ReplayFrame | null | undefined) =>
    frame?.legs?.[legKeyOf(leg)];
  const markOfLeg = (leg: OptionReplayResult["legs"][number], frame: ReplayFrame | null | undefined) =>
    frame?.marks?.[legKeyOf(leg)] ?? frame?.marks?.[strikeOptKeyOf(leg)] ?? leg.entryPremium;
  const activeOfLeg = (leg: OptionReplayResult["legs"][number], frame: ReplayFrame | null | undefined) =>
    frame?.active?.[legKeyOf(leg)] ?? frame?.active?.[strikeOptKeyOf(leg)];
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
      const rows = clipLegCandlesAtPlayhead(
        result()?.legCandles?.[legKeyOf(leg)] ?? result()?.legCandles?.[strikeOptKeyOf(leg)] ?? [],
        asOf(),
      );
      return rows.length > 0 && !isFlatLegSeries(rows);
    });
  const anyLegActiveAtPlayhead = (): boolean => {
    const cur = view().current;
    if (!cur) return false;
    if (frameAnyActive(cur) === null) return true;
    const legs = result()?.legs ?? [];
    if (legs.length > 0) return legs.some((leg) => activeOfLeg(leg, cur) === true);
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
    return `Exit time is before the fill (${fillClock}) — no P&L yet.`;
  };
  /** Spot and every leg mark identical across all displayed frames. */
  const flatFrames = (): boolean => {
    const list = frames();
    if (list.length < 2) return false;
    const legs = result()?.legs ?? [];
    if (legs.length === 0) return false;
    if (!list.every((frame) => frame.spot === list[0]!.spot)) return false;
    return legs.every((leg) => {
      const first = list[0]!.marks[legKeyOf(leg)] ?? list[0]!.marks[strikeOptKeyOf(leg)];
      return (
        first !== undefined &&
        list.every(
          (frame) => (frame.marks[legKeyOf(leg)] ?? frame.marks[strikeOptKeyOf(leg)]) === first,
        )
      );
    });
  };
  const snapshotNoteText = (): string | null => {
    const list = frames();
    if (list.length === 0 || !flatFrames()) return null;
    return `Recorded prices unchanged across all ${list.length} snapshots.`;
  };
  const playheadSignalSuffix = (): string => {
    const cur = view().current;
    if (!cur) return "";
    const isFirst = frames()[0]?.t === cur.t;
    const isEntryFrame = result()?.entryTime != null && result()!.entryTime === cur.t;
    if (!(isFirst || isEntryFrame) || anyLegActiveAtPlayhead()) return "";
    const fillClock = fillClockOverall();
    return fillClock ? ` · not yet entered — entry at ${fillClock}` : "";
  };
  const reconcileText = (): string | null => {
    const cur = view().current;
    if (!cur) return null;
    const fillClock = fillClockOverall();
    if (!anyLegActiveAtPlayhead()) {
      return fillClock ? `Charges book at fill ${fillClock}` : "Charges book at fill";
    }
    const gross = Number.isFinite(cur.grossPnl) ? cur.grossPnl : null;
    const charges = cur.chargesBooked != null && Number.isFinite(cur.chargesBooked) ? cur.chargesBooked : null;
    const net = Number.isFinite(cur.netPnl) ? cur.netPnl : null;
    // Backend fields only: a missing chargesBooked omits the charges segment
    // (legacy gross-only disclosure) instead of deriving it from gross/net.
    if (gross !== null && charges !== null && net !== null) {
      return `Gross ${money2(gross)} · entry charges booked ${money2(charges)} · net ${money2(net)}`;
    }
    if (gross !== null && charges !== null) {
      return `Gross ${money2(gross)} · entry charges booked ${money2(charges)}`;
    }
    if (gross !== null) return `Gross ${money2(gross)}`;
    return null;
  };
  /**
   * The commit bar's caption: what saving actually books, above the button.
   * The bound-before-fill variant outranks the flat variant because the
   * button is disabled then — its explanation must say how to fix it. The
   * visible line is terse; per-leg fill detail lives in the title tooltip.
   */
  const commitCaption = (): string => {
    const r = result();
    if (!r) return "No live order is placed.";
    const fillClock = fillClockOverall();
    if (noActiveFillWithinBound() && fillClock) {
      return `Exit time is before the fill (${fillClock}) — move it later to save.`;
    }
    if (flatFrames()) {
      return `Prices never changed in these snapshots — books recorded ${fillClock ? `${fillClock} prices` : "prices"}.`;
    }
    return fillClock
      ? `Books recorded fills at ${fillClock} — not live prices.`
      : "Books recorded fills — not live prices.";
  };
  const commitCaptionTitle = (): string => {
    const r = result();
    if (!r) return "No live order is placed.";
    const fillClock = fillClockOverall();
    if (noActiveFillWithinBound() && fillClock) {
      return `Your exit time is before the fill — move it to ${fillClock} or later, then save.`;
    }
    if (flatFrames()) {
      const where = fillClock ? `recorded ${fillClock} prices` : "recorded prices";
      return `Prices never changed in the snapshots shown — saving uses the ${where} above, not a live fill. No live order is placed.`;
    }
    // Per-leg fill prints, honestly omitted when a leg carries no fill data.
    const prints = r.legs
      .map((leg) => {
        const at = clockOf(leg.fillTime) ?? fillClock;
        if (!at || !Number.isFinite(leg.entryPremium)) return null;
        return `${leg.strike.toLocaleString("en-IN")} ${leg.opt} ₹${leg.entryPremium.toFixed(2)} at ${at}`;
      })
      .filter((print): print is string => print !== null);
    const entryCharges = r.summary.entryCosts ?? r.summary.costs;
    const segments = [...prints, `entry charges ${money2(entryCharges)}`];
    return `Books ${prints.length} leg${prints.length === 1 ? "" : "s"} at the recorded fills — ${segments.join(" · ")}. No live order is placed.`;
  };
  const sourceBadgeLabel = (): string => {
    const raw = (result()?.rawSource ?? result()?.source ?? "").toLowerCase();
    if (raw === "replay" || raw === "snapshot" || raw === "file" || result()?.source === "replay") {
      return "Recorded prices";
    }
    return "Paper position";
  };
  const footnote = () => {
    const cur = view().current ?? frames().at(-1) ?? null;
    const booked =
      cur?.chargesBooked != null && Number.isFinite(cur.chargesBooked) ? cur.chargesBooked : null;
    const total = result()!.summary.entryCosts ?? result()!.summary.costs;
    const totalText =
      total != null && Number.isFinite(total) ? money2(total) : null;
    if (booked !== null && totalText !== null) {
      return `Expiry payoff is intrinsic. Intraday P&L uses recorded premiums minus entry charges booked (${money2(booked)} of ${totalText}).`;
    }
    if (booked !== null) {
      return `Expiry payoff is intrinsic. Intraday P&L uses recorded premiums minus entry charges booked (${money2(booked)}).`;
    }
    return "Expiry payoff is intrinsic. Intraday P&L uses recorded premiums.";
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

  const selectExpiry = (expiry: string) => {
    setSelectedExpiry(expiry);
  };

  const selectCell = (strike: number, expiry: string) => {
    setSelectedExpiry(expiry);
    const idx = frameIndexForExpiry(frames(), expiry);
    setPlaying(false);
    setIndex(idx);
    const isProjected = expiries().find((entry) => entry.date === expiry)?.projected;
    const message = `₹${strike} · ${expiry}${isProjected ? " (projected)" : ""} · replay time moved to snapshot ${idx + 1} of ${frames().length} — the last recorded snapshot on that date.`;
    setCellNote(message);
    showNotification({ message, color: "info" });
  };

  const changeTableRange = (value: number) => {
    const next = rangeValueToIndex(value);
    if (next !== null) setRangeIndex(next);
  };

  const changeTableView = (view: string) => selectTab(bottomViewToTab(view));

  /** Request epoch: a retry (or unmount) invalidates an in-flight load. */
  let loadSeq = 0;
  /** Effective bound of the last request (or cached preview), for the reload guard. */
  let loadedEndTs: string | null = null;
  /**
   * Bound to record on success: the response-derived minute (endTs, else the
   * last frame). User-picked and `?endTs=` bounds are already fixed points, so
   * they keep the requested bound. Assigning this before publishing the result
   * keeps the reload guard from refiring on the settled display bound.
   */
  const settledBoundFor = (next: OptionReplayResult): string | null => {
    if (exitOverride() !== null || props.endTs != null) return loadedEndTs;
    const source = next.endTs ?? next.frames.at(-1)?.t ?? null;
    const clock = source ? clockOf(source) : null;
    return source && clock ? isoAt(source.slice(0, 10), clock) : loadedEndTs;
  };
  /** Exact entryTs the preview was loaded with; commit reuses it verbatim. */
  let previewEntryTs: string | null = null;
  /**
   * Legs/entry identity of the loaded replay, recorded when a result is
   * published. A bound move may be served by the local clamp only when this
   * still matches the live pending order (preview) or the mounted position
   * (book): different legs or a different entry need fresh frames even when
   * the new bound sits inside the loaded window.
   */
  let loadedStructureKey: string | null = null;
  const structureKeyOf = (): string | null => {
    if (props.positionId != null) return `position:${props.positionId}`;
    const pending = getOptionsPaperState().pendingOrder;
    if (!pending) return null;
    const legs = pending.legs
      .map((leg) => `${leg.action}:${leg.opt}:${Number(leg.strike)}:${leg.lots}`)
      .join(",");
    return `preview:${pending.underlying.toUpperCase()}|${pending.expiry.slice(0, 10)}|${pending.source}|${pending.entryTs ?? ""}|${legs}`;
  };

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
      loadedEndTs = settledBoundFor(store.replay) ?? endTsIso();
      // Keep an entryTs already stored by this mount's own preview load; a
      // cached preview from an earlier mount only contributes pending's own.
      previewEntryTs = pending?.entryTs ?? previewEntryTs;
      loadedStructureKey = structureKeyOf();
      setReplayResult(store.replay);
      applyDefaultSpeed(
        store.replay.frames.filter((frame) => frame.t <= loadedEndTs!).length,
      );
      setScrubPaused(false);
      setIndex(0);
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
    const task = id != null
      ? fetchReplayFrames(id, undefined, endTsIso())
      : (async () => {
          // Clamp the entry up to the earliest recorded snapshot when the
          // requested instant precedes it: the recorder may start well
          // after the 09:15 open, and the backend 400s ("no chain
          // snapshot") at instants with no snapshot. A sessions lookup
          // failure leaves the request untouched — the backend decides.
          // The clamped instant becomes previewEntryTs (commit reuses the
          // exact entry the preview was priced at).
          //
          // Sessions and preview now start together instead of sessions
          // blocking the dispatch: a one-microtask race lets an already-
          // settled (cached) sessions result clamp before dispatch, keeping
          // the common case to a single preview. When sessions is still in
          // flight the preview goes out with the requested entry; if the
          // clamp then moves the entry later, the preview is refetched once
          // with the clamped instant (a rejected first dispatch is absorbed
          // into that refetch rather than surfaced).
          const requestedEntryTs = previewTs!;
          const sessionsClamp: Promise<string> = fetchReplaySessions().then(
            (sessions) =>
              clampEntryTs(
                requestedEntryTs,
                earliestSnapshotTs(
                  sessions,
                  pending!.underlying,
                  pending!.expiry,
                  requestedEntryTs.slice(0, 10),
                ),
              ),
            () => requestedEntryTs,
          );
          const dispatchPreview = (entryTs: string) => {
            if (seq === loadSeq) previewEntryTs = entryTs;
            return previewOptionPaperOrder({
              ...pending!,
              source: "replay",
              entryTs,
              endTs: endTsIso(),
            });
          };
          const earlyClamp = await Promise.race([
            sessionsClamp,
            Promise.resolve().then(() => null),
          ]);
          let entryTs = earlyClamp ?? requestedEntryTs;
          let previewPromise = dispatchPreview(entryTs);
          if (earlyClamp === null) {
            const [outcome, clampedEntryTs] = await Promise.all([
              previewPromise.then(
                (value) => ({ ok: true as const, value }),
                (error: unknown) => ({ ok: false as const, error }),
              ),
              sessionsClamp,
            ]);
            if (clampedEntryTs !== entryTs) {
              if (seq === loadSeq) {
                entryTs = clampedEntryTs;
                previewPromise = dispatchPreview(entryTs);
              }
            } else if (!outcome.ok) {
              throw outcome.error;
            }
          }
          return previewPromise;
        })();
    task
      .then((next) => {
        if (seq !== loadSeq) return;
        // Re-sync before publishing: the reload effect then sees the derived
        // display bound equal to loadedEndTs instead of refiring backward.
        loadedEndTs = settledBoundFor(next);
        loadedStructureKey = structureKeyOf();
        setReplay(next);
        setReplayResult(next);
        applyDefaultSpeed(
          next.frames.filter((frame) => !loadedEndTs || frame.t <= loadedEndTs).length,
        );
        setScrubPaused(false);
        setIndex(0);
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
  // before positions load), which moves the effective bound, and the exit-time
  // picker moves it directly. Frames are clamped locally (`frames()`), so a
  // bound that stays within what was already loaded — at or before the last
  // request's horizon (`loadedEndTs`, which the backend already searched) on
  // the loaded session day, with the same legs/entry — needs no refetch: the
  // clamp alone moves the display bound. Only a bound past that horizon, a
  // different session day, empty frames, or a changed structure reloads.
  // `loadedEndTs` deliberately keeps the request horizon in the local case,
  // so moving back out past it still reloads exactly once. The whole check
  // and load are untracked so their own store writes cannot retrigger this
  // effect, and the in-flight load keeps its loadSeq/abort semantics.
  createEffect(() => {
    const bound = endTsIso();
    if (loadedEndTs === null || bound === loadedEndTs) return;
    untrack(() => {
      const loaded = result();
      const lastFrameTs = loaded?.frames.at(-1)?.t ?? null;
      const horizon =
        loadedEndTs && lastFrameTs
          ? loadedEndTs > lastFrameTs
            ? loadedEndTs
            : lastFrameTs
          : (loadedEndTs ?? lastFrameTs);
      const withinLoaded =
        loaded !== null &&
        lastFrameTs !== null &&
        horizon !== null &&
        bound.slice(0, 10) === lastFrameTs.slice(0, 10) &&
        bound <= horizon &&
        loadedStructureKey !== null &&
        loadedStructureKey === structureKeyOf();
      if (!withinLoaded) {
        loadReplay();
        return;
      }
      // Local clamp only: keep the playhead inside the trimmed window.
      const lastIndex = Math.max(0, frames().length - 1);
      if (index() > lastIndex) setIndex(lastIndex);
    });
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

  // The chart plots the same bound-filtered frames the panel displays, so its
  // playhead marker can never land on a frame outside the bound. Everything
  // frame-wide is derived once here: a playhead step only re-assembles the few
  // series that move with it, instead of re-mapping every frame.
  const pathBase = createMemo(() => {
    const current = result();
    return pathChartBase(current ? { ...current, frames: frames() } : null, isCompact());
  });

  createEffect(() => {
    const option = pathChartOptionAt(pathBase(), asOf());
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
  const skippedCode = () => result()?.skippedCode ?? result()?.skipped ?? null;
  const skippedRaw = () => result()?.skipped ?? result()?.skippedCode ?? null;
  const skippedCopy = (): string | null => {
    if (!skipped() && !result()?.skippedCode) return null;
    switch (skippedCode()) {
      case "no_fill_bar":
        return "No recorded price after the entry signal, so this trade could never fill. Try a later entry time or another day.";
      case "leg_unpriced_at_entry":
        return "A leg had no recorded price at its fill, so nothing is priced. Try another day or expiry.";
      case "no_marks_after_entry":
        return "No prices were recorded after entry, so profit/loss can't be shown.";
      case "provider_unavailable":
      case "no_chain_snapshot":
        return "Recorded prices aren't available right now — press Retry, or pick another day in the Options Dock.";
      default:
        return "No usable post-fill mark was recorded for these legs, so nothing is priced and no P&L is shown.";
    }
  };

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
  /** Short bound warnings appended to the exit line only when true. */
  const exitWarnSuffix = (boundClock: string, lastClock: string | null): string => {
    const parts: string[] = [];
    if (lastClock && minuteOf(boundClock) > minuteOf(lastClock)) parts.push("after last recording");
    const sessionEndMin = SESSION_START_MIN + SESSION_MINUTES;
    if (minuteOf(boundClock) < SESSION_START_MIN || minuteOf(boundClock) > sessionEndMin) {
      parts.push("after session");
    }
    return parts.length > 0 ? ` · ${parts.join(" · ")}` : "";
  };
  /** Sum of backend per-leg values, used only when no aggregate was sent. */
  const sumByLeg = (byLeg: Record<string, number | null> | undefined): number | null => {
    if (!byLeg) return null;
    const values = Object.values(byLeg).filter(
      (value): value is number => value != null && Number.isFinite(value),
    );
    return values.length > 0 ? values.reduce((sum, value) => sum + value, 0) : null;
  };
  /**
   * The backend close-bound summary is priced at the last frame it returned.
   * It describes the screen only while the bounded window still ends on that
   * frame; a locally clamped earlier bound ends on an older frame, so the
   * summary would mislabel a later mark as this bound's close.
   */
  const summaryAtDisplayedLast = (): boolean => {
    const displayedLast = frames().at(-1)?.t;
    return displayedLast !== undefined && displayedLast === rawFrames().at(-1)?.t;
  };
  /** "If closed at 15:00" line from the backend close-bound summary. */
  const exitSummary = (): string | null => {
    const summary = result()?.summary;
    if (!summary) return null;
    const boundClock = exitClock();
    const warn = exitWarnSuffix(boundClock, clockOf(frames().at(-1)?.t));
    const netIfClosed =
      summary.netIfClosed != null && Number.isFinite(summary.netIfClosed)
        ? summary.netIfClosed
        : sumByLeg(summary.netIfClosedByLeg);
    if (netIfClosed !== null && summaryAtDisplayedLast()) {
      const exitCosts =
        summary.exitCosts != null && Number.isFinite(summary.exitCosts)
          ? summary.exitCosts
          : sumByLeg(summary.exitCostsByLeg);
      const costs = exitCosts !== null ? ` · exit costs ${inr(exitCosts)}` : "";
      return `If closed at ${boundClock} · net ${signed(netIfClosed)}${costs}${warn}`;
    }
    // No applicable close valuation (a preview, or a bound locally clamped
    // before the summary's mark): show the bounded last frame honestly
    // instead of inventing exit costs. Charges come only from the backend
    // field; absent on legacy frames the segment is omitted.
    const last = frames().at(-1);
    if (last) {
      const gross = Number.isFinite(last.grossPnl) ? last.grossPnl : 0;
      const charges =
        last.chargesBooked != null && Number.isFinite(last.chargesBooked) ? last.chargesBooked : null;
      const chargesText = charges !== null ? ` − entry charges ${money2(charges)}` : "";
      return `If closed at ${boundClock} · premium move ${money2(gross)}${chargesText}; exit charges not included${warn}`;
    }
    return `If closed at ${exitClock()} · no priced mark`;
  };
  /** Mark time lives in the tooltip; the visible line carries the full summary. */
  const exitSummaryTitle = (): string | undefined => {
    const text = exitSummary();
    if (!text) return undefined;
    if (!summaryAtDisplayedLast()) return text;
    const mark = clockOf(result()?.summary?.markAt);
    return mark ? `Mark ${mark} · ${text}` : text;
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
        : index() === 0
          ? "READY"
          : "PAUSED";
  /** The one visible narration line under the transport controls. */
  const transportStatusText = (): string => {
    if (playing()) {
      return "Playing recording";
    }
    if (atLastFrame()) return "Ended — press Replay to watch again";
    if (scrubPaused() || index() > 0) {
      return `Paused at ${clockOf(asOf()) ?? "—"} — press Play or Space to continue`;
    }
    return `Ready — press Play to watch from ${clockOf(frames()[0]?.t) ?? "—"}`;
  };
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
    if (!playing()) setScrubPaused(false);
    setPlaying(!playing());
  };
  const onPanelKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape" && launcherConfirm()) {
      event.preventDefault();
      cancelLauncherConfirm();
      return;
    }
    const isSpace =
      event.key === " " || event.key === "Spacebar" || event.key === "Space" || event.code === "Space";
    if (!isSpace || event.ctrlKey || event.metaKey || event.altKey) return;
    const target = event.target as HTMLElement | null;
    if (target) {
      const tag = target.tagName?.toLowerCase();
      if (tag === "input" || tag === "select" || tag === "textarea" || tag === "button") return;
      // Grids, sliders, scroll regions and links own Space themselves
      // (select / scroll / activate); toggling playback on top of their
      // handler double-fires — heatmaps preventDefault without stopping
      // propagation, so the bail has to happen here via closest().
      if (
        target.closest?.(
          'button, a, [role="grid"], [role="gridcell"], [role="slider"], [role="region"]',
        )
      )
        return;
      if (target.isContentEditable) return;
    }
    if (frames().length < 2) return;
    event.preventDefault();
    togglePlay();
  };
  const scrubberTickLabels = (): string[] => {
    const list = frames();
    if (list.length === 0 || list.length > 12) return [];
    const clockAt = (i: number) => clockOf(list[i]!.t) ?? list[i]!.t;
    // Sparse recordings (≤8 frames): every frame's clock on desktop so the
    // few recorded moments are all visible; compact keeps first/mid/last.
    if (list.length <= 8 && !isCompact()) {
      const labels = list.map((_frame, i) => clockAt(i)).filter((label) => label.length > 0);
      return labels.filter((label, i) => i === 0 || label !== labels[i - 1]);
    }
    const mid = Math.floor((list.length - 1) / 2);
    const indices = [...new Set([0, mid, list.length - 1])];
    return indices.map((tick) => clockAt(tick)).filter((label) => label.length > 0);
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
      <Show when={playing()} fallback={<IconPlayerPlay size={14} />}>
        <IconPlayerPause size={14} />
      </Show>
      <span className="ml-1">
        {playing() ? "Pause" : atLastFrame() ? "Replay from start" : index() > 0 ? "Resume" : "Play"}
      </span>
    </Button>
  );

  const speedControl = () => (
    <Box className="flex min-w-0 max-w-[180px] shrink-0 flex-col gap-1" data-testid="replay-speed-control">
      <ToolbarRow gap={8} wrap={false} className="shrink-0">
        <Text size="xs" c="dimmed" className="shrink-0">
          Speed
        </Text>
        <Select
          data-testid="replay-speed"
          size="xs"
          w={84}
          value={String(speed())}
          onChange={(value) => {
            if (!value) return;
            speedUserChanged = true;
            setSpeedAutoApplied(false);
            setSpeed(Number(value));
          }}
          data={SPEEDS.map((value) => ({
            value: String(value),
            label: value === 1 ? "1× slow" : value === 15 ? "15× fast" : `${value}×`,
          }))}
          aria-label="Replay speed"
        />
      </ToolbarRow>
      <Show when={speedAutoApplied()}>
        {/* The long auto-speed sentence wraps visibly below the select in
            the capped box; the AUTO badge hugs its text, never stretches. */}
        <Text
          size="xs"
          c="dimmed"
          data-testid="replay-speed-auto-note"
          className="min-w-0 whitespace-normal break-words"
        >
          {`Set to ${speed()}× automatically for this long recording — change anytime.`}
        </Text>
        <Badge
          size="xs"
          variant="outline"
          color="neutral"
          className="w-fit shrink-0 self-start"
          data-testid="replay-speed-auto-badge"
          title={`Set to ${speed()}× automatically for this long recording — change anytime.`}
        >
          auto
        </Badge>
      </Show>
    </Box>
  );

  const scrubberControl = () => (
    <Box
      className={isCompact() ? "w-full min-w-0 min-h-11" : "min-w-0 flex-1"}
      title="Drag or use ←/→ — scrubbing pauses playback"
    >
      <Slider
        testId="replay-scrubber"
        label="Replay time"
        hideHeader={!isCompact()}
        trackHitHeight={isCompact() ? 44 : undefined}
        min={0}
        max={Math.max(0, frames().length - 1)}
        step={1}
        value={index()}
        onChange={(value) => {
          if (playing()) setScrubPaused(true);
          setPlaying(false);
          setIndex(value);
        }}
        formatValue={(value) =>
          `Frame ${Math.min(value + 1, frames().length)} of ${frames().length}`
        }
      />
      <Show when={scrubberTickLabels().length > 0}>
        <div
          className="flex min-w-0 overflow-hidden items-center justify-between text-ui-micro font-mono tabular-nums text-fin-text-muted"
          data-testid="replay-scrubber-ticks"
          aria-hidden="true"
        >
          <For each={scrubberTickLabels()}>{(label) => <span>{label}</span>}</For>
        </div>
      </Show>
    </Box>
  );

  // The effect replays a one-shot WAAPI fade on every frame change.
  // (Keying attempts — Show keyed / single-item For — reuse the text node
  // in place with this Text component, so a CSS animation would not
  // restart; the effect restarts it reliably.) Reduced motion gates both
  // the preset classes and this effect.
  let clockPulseEl: HTMLElement | undefined;
  createEffect(() => {
    const current = asOf();
    if (!current || !clockPulseEl || prefersReducedMotion()) return;
    try {
      clockPulseEl.animate?.([{ opacity: 0.35 }, { opacity: 1 }], { duration: 200, easing: "ease-out" });
    } catch {
      // A host without WAAPI support simply skips the pulse.
    }
  });
  const clockControl = () => {
    const label = asOf()
      ? `${asOf()!.replace("T", " ").slice(0, 16)}${playheadSignalSuffix()}`
      : "no priced frame";
    return (
      <span ref={(el) => (clockPulseEl = el)} className="min-w-0">
        <Text
          size="xs"
          className={`block min-w-0 truncate font-mono tabular-nums ${transitionClass("flow")} ${reducedMotionClass()} ${playheadMotion()}`}
          data-testid="replay-clock"
          title={label}
        >
          {label}
        </Text>
      </span>
    );
  };

  // Desktop readout group: frame position directly beside the clock at the
  // row's right edge, so the row reads Play | speed | scrubber | readout —
  // not three islands spread across the card. (Below 480px the slider's own
  // header carries the readout instead; see scrubberControl.)
  // One badge, two mutually exclusive branches: the desktop readout row
  // (wide only) and the compact readout row below the scrubber.
  // Keyed by playback state: Badge resolves its color once at creation, so
  // a state change must remount it for PLAYING to take the positive tone
  // (READY/PAUSED/ENDED stay neutral).
  const stateBadgeControl = () => (
    <Show keyed when={playbackState()}>
      {(state) => (
        <Badge
          size="xs"
          variant="outline"
          color={state === "playing" ? "positive" : "neutral"}
          className={`shrink-0 ${playheadMotion()}`}
          data-testid="replay-state-badge"
        >
          {stateBadgeText()}
        </Badge>
      )}
    </Show>
  );

  const frameClockControl = () => (
    <ToolbarRow gap={8} wrap={false} className="min-w-0" data-testid="replay-frame-clock-row">
      <Text
        size="xs"
        className="min-w-0 truncate font-mono tabular-nums"
        data-testid="replay-scrubber-readout"
        title={framePosition()}
      >
        {framePosition()}
      </Text>
      {clockControl()}
      <Show when={!isNarrow()}>{stateBadgeControl()}</Show>
    </ToolbarRow>
  );

  /** Prominent frame net P&L at the transport row's right edge. */
  const netPnlControl = () => (
    <ToolbarRow gap={8} wrap={false} className="shrink-0" data-testid="replay-transport-net">
      <Text size="xs" c="dimmed" className="shrink-0 whitespace-nowrap uppercase">
        Net P&amp;L
      </Text>
      <Text
        span
        className={`shrink-0 whitespace-nowrap font-mono tabular-nums ${TYPE_CLASS.heading}`}
        style={{
          color: noLegFilledAtPlayhead() ? palette.TEXT_MUTED : tone(view().total),
        }}
        data-testid="replay-transport-netpnl"
        title={noLegFilledAtPlayhead() ? "No leg has filled at this replay time." : "Net profit/loss at the replay time"}
      >
        {noLegFilledAtPlayhead() ? "—" : signed(view().total)}
      </Text>
    </ToolbarRow>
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
  // full-width alert row. The readout names the missing quote once and
  // carries the full explanation as its tooltip.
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
        className="font-mono tabular-nums min-w-0 max-w-44 truncate"
        data-testid="replay-iv-readout"
        title={IV_BANNER_TEXT}
      >
        No IV recorded — intrinsic value only
      </Text>
    </Show>
  );

  // One Dock CTA definition for both empty branches (centred panel action
  // and launcher-grid CTA card) — the branches are mutually exclusive, so
  // the shared testid never duplicates in the DOM.
  const dockButton = (extraClass = "") => (
    <Button
      size="sm"
      variant={!missingFrames() && launcherRows().length > 0 ? "outline" : "filled"}
      className={`${buttonMotion()} ${extraClass}`}
      data-testid="replay-open-dock"
      onClick={() =>
        navigate(
          props.hintUnderlying
            ? `/options?underlying=${encodeURIComponent(symbolLabel())}`
            : "/options",
        )
      }
    >
      Build a structure in the Options Dock
    </Button>
  );
  const emptyRetryButton = () => (
    <Button
      size="sm"
      variant="default"
      className={buttonMotion()}
      data-testid="replay-empty-retry"
      onClick={loadReplay}
    >
      Retry
    </Button>
  );
  const emptyRetryVisible = () =>
    props.positionId != null && storeError() === null && localError() === null;

  return (
    // Bottom padding clears the sticky commit bar (~62px incl. py-2) on
    // <1280px: this root is the scrollport's last flow content, so at max
    // scroll the final cards sit 76px above the viewport bottom, readable
    // clear of the bar. Desktop resets it (the bar is static there).
    // Height contract: definite (h-full, no internal scroll) only at
    // >=1280px. Below that the panel is content-height and the page/shell
    // scrolls — except the 1024-1279px embed band, where the workspace
    // shell is overflow-hidden: there the panel fills its definite host
    // slot and scrolls internally so nothing clips unreachable. On the
    // full page in that band the host height is indefinite, so h-full
    // resolves to auto and the page still scrolls.
    <div
      ref={(el) => (panelRootEl = el)}
      className="flex h-auto min-h-0 w-full flex-col gap-2 pb-[76px] min-[1280px]:h-full min-[1280px]:pb-0 min-[1024px]:max-[1279px]:h-full min-[1024px]:max-[1279px]:overflow-y-auto"
      data-testid="options-replay-panel"
      onKeyDown={onPanelKeyDown}
    >
      {/* One compact header row (~36px): back link | structure badges |
          coverage (truncate-safe, full text in title) | Value-at exit and
          its net summary pinned right. The row wraps and the summary wraps
          within its capped width, so the charges disclaimer is never clipped. */}
      <ToolbarRow gap={8} data-testid="replay-meta" className="shrink-0 min-h-9 px-2">
        <Button
          size="xs"
          variant="subtle"
          className="shrink-0"
          data-testid="replay-back-to-positions"
          onClick={() => navigate("/options?view=positions")}
        >
          ← Positions
        </Button>
        {/* The error banner already names the failure; a second "no structure"
            chip beside it is noise. */}
        <Show when={hasStructure() || errorCopy() === null}>
          <Badge
            size="xs"
            variant="outline"
            color="neutral"
            className="min-w-0 truncate"
            title={`Underlying · ${symbolLabel()}`}
            data-testid="replay-symbol-chip"
          >
            {symbolLabel()}
          </Badge>
        </Show>
        <Show when={expiryLabel()}>
          <Badge size="xs" variant="outline" className="min-w-0 truncate" data-testid="replay-expiry-chip">
            {`Expiry ${fmtDay(expiryLabel())}`}
          </Badge>
        </Show>
        <Show when={hasStructure()}>
          <Badge
            size="xs"
            variant="outline"
            color="neutral"
            className={`min-w-0 truncate ${stateMotion()}`}
            data-testid="replay-commit-badge"
          >
            {isCommitted()
              ? closedState()
                ? `Saved to paper book — ${closedState()}`
                : `Saved to paper book — viewing exit at ${exitClock()}`
              : "Preview — not saved"}
          </Badge>
          <Badge size="xs" variant="outline" color="neutral" className="shrink-0" data-testid="replay-source-badge">
            {sourceBadgeLabel()}
          </Badge>
        </Show>
        <Show when={result()}>
          <Text
            size="xs"
            c={snapshotNoteText() ? "warning" : "dimmed"}
            data-testid="replay-coverage"
            className="min-w-0 flex-1 truncate font-mono tabular-nums"
            title={coverageLine(coverage()!, frames())}
          >
            {coverageLine(coverage()!, frames())}
          </Text>
          <ToolbarRow gap={8} wrap={false} className="ml-auto min-w-0" data-testid="replay-exit-row">
            <Text size="xs" c="dimmed" className="shrink-0" data-testid="replay-exit-label">
              Value at
            </Text>
            {/* The time pill never shrinks below its 112px content width;
                the exit summary beside it wraps instead of truncating. */}
            <Box className="shrink-0 whitespace-nowrap" data-testid="replay-exit-time-pill">
              <TextInput
                type="time"
                size="xs"
                w={112}
                value={exitClock()}
                onChange={changeExit}
                disabled={!exitApplicable()}
                data-testid="replay-exit-time"
                aria-label="Replay exit time"
                {...({ lang: "en-GB" } as Record<string, string>)}
              />
            </Box>
            <Text
              size="xs"
              c={closedState() ? "dimmed" : exitBeyondRecorded() ? "warning" : "primary"}
              className="min-w-0 max-w-80 whitespace-normal break-words font-mono tabular-nums"
              data-testid="replay-exit-summary"
              title={closedState() ? `Not applicable · ${closedCopy()}` : exitSummaryTitle()}
            >
              {closedState() ? `Not applicable · ${closedCopy()}` : exitSummary()}
            </Text>
          </ToolbarRow>
        </Show>
      </ToolbarRow>

      <Show when={positionComment()}>
        <Box
          data-testid="replay-comment"
          className="flex min-w-0 shrink-0 flex-wrap items-baseline gap-2 px-2 whitespace-normal [overflow-wrap:anywhere]"
        >
          <Text span size="xs" c="dimmed" className="shrink-0 font-mono uppercase">
            Comment
          </Text>
          <Text span size="xs" className="min-w-0 whitespace-normal break-words [overflow-wrap:anywhere]">
            <For each={commentSegments()}>
              {(segment) =>
                segment.href ? (
                  <a
                    href={segment.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    data-testid="replay-comment-link"
                    className="break-all text-fin-primary underline"
                  >
                    {segment.text}
                  </a>
                ) : (
                  <span>{segment.text}</span>
                )
              }
            </For>
          </Text>
        </Box>
      </Show>

      <Show when={result()}>
        <Show when={snapshotNoteText()}>
          <Text
            size="xs"
            c="dimmed"
            data-testid="replay-snapshot-note"
            className="shrink-0 px-2 whitespace-normal break-words"
          >
            {snapshotNoteText()}
          </Text>
        </Show>
        <Show when={boundBeforeFillWarning()}>
          <Text
            size="xs"
            c="warning"
            data-testid="replay-bound-before-fill"
            className="shrink-0 px-2 whitespace-normal break-words"
          >
            {boundBeforeFillWarning()}
          </Text>
        </Show>
      </Show>

      <Show when={errorCopy()}>
        <Alert color="error" data-testid="replay-error" className="shrink-0 px-2">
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
              Retry
            </Button>
          </Show>
        </Alert>
      </Show>
      <Show when={skippedCopy()}>
        <Alert color="warning" data-testid="replay-skipped" className="shrink-0 px-2">
          <span title={skippedRaw() ?? undefined}>{skippedCopy()}</span>
        </Alert>
      </Show>
      <Show when={chartError()}>
        <Alert color="error" data-testid="replay-chart-error" className="shrink-0 px-2">
          <Text size="sm" title={chartError() ?? undefined}>{CHART_ERROR_COPY}</Text>
          <ErrorDetail detail={chartError()} />
        </Alert>
      </Show>
      <Show when={loading() && !result()}>
        <Box className="flex flex-1 min-h-0 items-center justify-center px-2">
          <InlineLoader data-testid="replay-loading" message="Loading replay…" />
        </Box>
      </Show>

      <Show
        when={result() && frames().length > 0}
        fallback={
          <Show
            when={!missingFrames() && props.enableLauncher}
            fallback={
              // No-structure / no-frames states (workspace embed included):
              // one bordered panel filling the slot, content centred.
              <Box className="flex flex-1 min-h-0 w-full items-center justify-center px-2 pb-2">
                <Paper className="flex w-full max-w-[480px] flex-col items-center overflow-hidden rounded-fin border border-fin-border-default bg-fin-surface">
                  <div className="flex flex-col items-center gap-2 py-8">
                    <EmptyState
                      data-testid="replay-empty"
                      title={errorCopy() !== null
                        ? undefined
                        : missingFrames()
                          ? closedState() === "closed"
                            ? "Closed position"
                            : closedState() === "expired"
                              ? "Expired position"
                              : "No recorded prices to replay"
                          : props.hintUnderlying
                            ? `Replay ${symbolLabel()}`
                            : "No replay to show"}
                      description={errorCopy() !== null
                        ? undefined
                        : missingFrames()
                          ? closedState() === "expired"
                            ? "This position is expired, so there is no price path left to replay."
                            : closedState() === "closed"
                              ? "This position is closed, so there is no price path left to replay."
                              : "No recorded prices for this day."
                          : props.hintUnderlying || props.enableLauncher
                            ? "Pick a recorded day to replay it as a buy call at the 09:15 ATM strike, or build your own structure in the Options Dock."
                            : "Open a structure in the Options Dock to see its payoff path here."}
                      action={
                        <div className="flex flex-col items-center gap-2">
                          <ToolbarRow gap={8} justify="center" wrap={false} data-testid="replay-empty-actions">
                            <Show when={errorCopy() === null}>{dockButton()}</Show>
                            <Show when={emptyRetryVisible()}>{emptyRetryButton()}</Show>
                          </ToolbarRow>
                        </div>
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
                          : "No prices came back for this expiry. Go to the Options Dock and try another expiry date."}
                      </Text>
                    </Show>
                  </div>
                </Paper>
              </Box>
            }
          >
            {/* Launcher: sessions fill the panel (list left, guidance + CTA
                right) at every width; below 1280 the columns stack and the
                page scrolls. The list owns the panel height and scrolls
                internally — no capped-height void. */}
            <Box
              data-testid="replay-launcher-grid"
              className="flex flex-1 min-h-0 w-full flex-col gap-2 px-2 pb-2 min-[1280px]:grid min-[1280px]:grid-cols-[minmax(0,1fr)_360px]"
            >
              <Paper className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden rounded-fin border border-fin-border-default bg-fin-surface max-[1279px]:flex-none">
                <ToolbarRow gap={8} wrap={false} className="shrink-0 border-b border-fin-border-subtle px-3 py-1.5">
                  <Text
                    size="xs"
                    c="dimmed"
                    fw={700}
                    data-testid="replay-launcher-heading"
                    className="min-w-0 font-mono uppercase"
                  >
                    {errorCopy() !== null ? "Pick a different recording:" : "1 · Pick a recorded day"}
                  </Text>
                  <Show when={launcherRows().length > 0}>
                    <Text
                      size="xs"
                      c="dimmed"
                      data-testid="replay-launcher-count"
                      className="ml-auto shrink-0 font-mono tabular-nums"
                    >
                      {`${launcherRows().length} recorded session${launcherRows().length === 1 ? "" : "s"}`}
                    </Text>
                  </Show>
                </ToolbarRow>
                <Stack spacing="sm" className="flex-1 min-h-0 min-w-0 p-2">
                  <Show
                    when={launcherRows().length > 0}
                    fallback={(
                      <Box className="flex flex-1 min-h-0 items-center justify-center">
                        <Text
                          size="xs"
                          c="dimmed"
                          data-testid="replay-launcher-session"
                          className="shrink-0 text-center whitespace-normal break-words"
                        >
                          {launcherCopy()}
                        </Text>
                      </Box>
                    )}
                  >
                    <Stack spacing="xs"
                      data-testid="replay-launcher-list"
                      role="region"
                      aria-label="Recorded sessions, scroll for all"
                      tabIndex={0}
                      className={`flex-1 min-h-0 overflow-y-auto ${FOCUS_RING_INSET} max-[1279px]:flex-none max-[1279px]:max-h-80`}
                    >
                      <For each={launcherRows()}>
                        {(session) => (
                          <Button
                            size="sm"
                            variant="light"
                            className="flex w-full shrink-0 flex-col items-start justify-start whitespace-normal text-left py-2 min-h-13"
                            style={{ height: "auto" }}
                            data-testid={sessionTestId(session)}
                            disabled={openingSession() !== null}
                            onClick={(event) => {
                              // Captured before the row disables (which drops
                              // focus): cancel/Escape returns focus here.
                              launcherConfirmInvoker = event.currentTarget as HTMLElement;
                              launcherConfirmInvokerTestId = sessionTestId(session);
                              void openSession(session);
                            }}
                          >
                            <span className="block w-full whitespace-normal break-words text-left">
                              {sessionRowLine1(session)}
                            </span>
                            <span className="block w-full whitespace-normal break-words text-left text-ui-micro text-fin-text-muted">
                              {openingSession() === sessionKeyOf(session)
                                ? `${SESSION_ROW_LINE2} · opening…`
                                : SESSION_ROW_LINE2}
                            </span>
                          </Button>
                        )}
                      </For>
                    </Stack>
                  </Show>
                  <Show when={launcherConfirm()}>
                    {(confirm) => (
                      <Stack spacing="sm"
                        data-testid="replay-launcher-confirm"
                        role="alertdialog"
                        aria-label="Confirm replay start"
                        className="w-full shrink-0 border-t border-fin-border-subtle pt-2"
                      >
                        <Text size="xs" className="whitespace-normal break-words text-center">
                          {`This starts a paper BUY of ATM ${confirm().strike.toLocaleString("en-IN")} CE ×${confirm().lots} lot from the ${fmtDay(confirm().session.date)} recording (entry 09:15). Your current Dock structure won't be used.`}
                        </Text>
                        <ToolbarRow gap={8} justify="center" className="shrink-0">
                          <Button
                            size="sm"
                            variant="filled"
                            data-testid="replay-launcher-confirm-start"
                            onClick={startLauncherConfirm}
                          >
                            Start replay
                          </Button>
                          <Button
                            size="sm"
                            variant="outline"
                            data-testid="replay-launcher-confirm-cancel"
                            onClick={cancelLauncherConfirm}
                          >
                            Cancel
                          </Button>
                        </ToolbarRow>
                      </Stack>
                    )}
                  </Show>
                  <Show when={launcherError()}>
                    <Text
                      size="xs"
                      c="warning"
                      data-testid="replay-launcher-error"
                      className="shrink-0 whitespace-normal break-words"
                    >
                      {launcherError()}
                    </Text>
                  </Show>
                </Stack>
              </Paper>
              {/* One full-height rail panel matching the session panel's
                  bottom edge; steps and CTA are sections inside it. Below
                  1280 the rail is auto-height in the stacked column. */}
              <Paper
                data-testid="replay-launcher-rail"
                className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-fin border border-fin-border-default bg-fin-surface max-[1279px]:h-auto"
              >
                <Box data-testid="replay-launcher-steps" className="shrink-0">
                  <ToolbarRow gap={8} wrap={false} className="shrink-0 border-b border-fin-border-subtle px-3 py-1.5">
                    <Text
                      fw={700}
                      className="uppercase"
                      title="How replay works"
                      style={{
                        ...typeStyle("label"),
                        "font-family": palette.MONO,
                        "letter-spacing": "0.08em",
                        "line-height": "1.2",
                        color: "var(--color-fin-text-muted)",
                      }}
                    >
                      How replay works
                    </Text>
                  </ToolbarRow>
                  <Stack spacing="xs" className="p-2">
                    <Text size="xs" className="whitespace-normal break-words">
                      Pick a recorded day — replay it as a buy call at the 09:15 ATM strike.
                    </Text>
                    <Text size="xs" className="whitespace-normal break-words">
                      Confirm the start — your current Dock structure won't be used.
                    </Text>
                    <Text size="xs" className="whitespace-normal break-words">
                      Press Play or scrub to any recorded time to watch the P&amp;L move.
                    </Text>
                  </Stack>
                </Box>
                {/* Hidden with a load error, whose banner already offers
                    Retry — the Dock CTA must not duplicate it. */}
                <Show when={errorCopy() === null}>
                  <Stack spacing="sm" className="shrink-0 border-t border-fin-border-subtle p-2">
                    <Text size="xs" c="dimmed" data-testid="replay-launcher-divider" className="mt-1 shrink-0">
                      2 · Or build your own structure
                    </Text>
                    <ToolbarRow gap={8} justify="center" wrap={false} data-testid="replay-empty-actions">
                      {dockButton("w-full")}
                      <Show when={emptyRetryVisible()}>{emptyRetryButton()}</Show>
                    </ToolbarRow>
                    <Text size="xs" c="dimmed" className="whitespace-normal break-words">
                      Saved positions open their replay from the Positions tab.
                    </Text>
                  </Stack>
                </Show>
              </Paper>
            </Box>
          </Show>
        }
      >
        {/* Below 1280px this is a plain stacked column at content height —
            no grid, no flex-1 — so the page root scrolls and every card
            keeps its natural height. The two-column grid exists only where
            the viewport can actually fill it. */}
        <Box
          className="flex flex-col gap-2 px-2 pb-2 min-[1280px]:grid min-[1280px]:flex-1 min-[1280px]:min-h-0 min-[1280px]:grid-cols-[minmax(0,1fr)_400px]"
          data-testid="replay-body"
        >
          <Stack spacing="sm" className="min-h-0 min-w-0">
            {/* One-row transport (~48px): play, speed, scrubber, frame+clock
                and the prominent net P&L. Spot range + IV live in the chart
                header row (compact viewports keep them here, stacked).
                No title row — the controls name themselves. */}
            <Paper
              data-testid="replay-playback"
              className="sticky top-0 z-20 min-w-0 shrink-0 overflow-hidden rounded-fin border border-fin-border-default bg-fin-surface min-[1280px]:static"
            >
              <Stack spacing="sm" className="px-3 py-2">
                <Show
                  when={isCompact()}
                  fallback={
                /* One transport row: play, speed, scrubber, the frame+clock
                    readout and the prominent net P&L share the line. */
                <Stack spacing="sm" className="shrink-0 min-w-0" data-testid="replay-controls">
                  <ToolbarRow gap={8} data-testid="replay-controls-row" className="shrink-0 min-w-0" wrap={false}>
                    {playControl()}
                    {speedControl()}
                    {scrubberControl()}
                    {frameClockControl()}
                    {netPnlControl()}
                  </ToolbarRow>
                </Stack>
              }
            >
              <Stack spacing="sm" className="shrink-0 min-w-0" data-testid="replay-controls">
                <ToolbarRow gap={8} data-testid="replay-controls-primary" className="shrink-0 min-w-0">
                  {playControl()}
                  {speedControl()}
                </ToolbarRow>
                {scrubberControl()}
                <ToolbarRow gap={8} className="min-w-0">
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
                  {netPnlControl()}
                </ToolbarRow>
              </Stack>
            </Show>

            <Text size="xs" c="dimmed" data-testid="replay-transport-status" className="sr-only">
              {transportStatusText()}
            </Text>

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

            {/* Range + IV are shared by the workbench, table and heatmap, so a
                single pair of testids moves every payoff view together. On
                desktop they sit in the chart header's right segment (below);
                only the compact stacked transport keeps them here. */}
            <Show when={isCompact()}>
              <Stack spacing="sm" className="shrink-0 min-w-0" data-testid="replay-range-controls">
                {rangeSliderControl()}
                <ToolbarRow gap={8} data-testid="replay-range-controls-primary" className="shrink-0 min-w-0 flex-wrap">
                  {ivReadout()}
                </ToolbarRow>
              </Stack>
            </Show>
              </Stack>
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
                  selectTab(value);
                  if (value === "spot") setSpotActivated(true);
                }
              }}
              className="flex flex-1 min-h-0 flex-col max-[1279px]:flex-none"
              data-testid="replay-view-tabs"
            >
              <ToolbarRow gap={8} wrap={false}
                className="shrink-0 border-b border-fin-border-subtle"
                data-testid="replay-chart-header"
              >
              <TabsList
                className={`min-w-0 flex-1 overflow-x-auto border-b-0 ${isNarrow() ? "[mask-image:linear-gradient(to_right,black_88%,transparent)] [-webkit-mask-image:linear-gradient(to_right,black_88%,transparent)]" : ""}`}
                data-testid="replay-view-tablist"
              >
                <Tab value="payoff" data-testid="replay-view-tab-payoff" className="shrink-0 whitespace-nowrap">
                  {isNarrow() ? "Payoff" : "Expiry payoff"}
                </Tab>
                <Tab value="path" data-testid="replay-view-tab-path" className="shrink-0 whitespace-nowrap">
                  {isNarrow() ? "Path" : "Profit/loss over time"}
                </Tab>
                <Tab value="spot" data-testid="replay-view-tab-spot" className="shrink-0 whitespace-nowrap">
                  {isNarrow() ? "Spot" : "Spot chart"}
                </Tab>
                <Tab value="table" data-testid="replay-view-tab-table" className="shrink-0 whitespace-nowrap">
                  {isNarrow() ? "Table" : `Table (advanced)${ivUnavailable() ? " · intrinsic only" : ""}`}
                </Tab>
                <Tab value="matrix" data-testid="replay-view-tab-matrix" className="shrink-0 whitespace-nowrap">
                  {isNarrow() ? "Heatmap" : `Payoff heatmap (advanced)${ivUnavailable() ? " · intrinsic only" : ""}`}
                </Tab>
              </TabsList>
              <Show when={!isCompact()}>
                <ToolbarRow gap={8} wrap={false} className="shrink-0 py-1 pr-2" data-testid="replay-range-controls">
                  {rangeSliderControl()}
                  {ivReadout()}
                </ToolbarRow>
              </Show>
              </ToolbarRow>

              <TabsPanel value="table" keepMounted className="flex flex-1 min-h-0 flex-col" data-testid="replay-table-panel">
                <div className="flex h-full flex-1 flex-col min-w-0 gap-2 p-2 max-[1279px]:min-h-80">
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
                      <div className="h-full min-w-130">
                        <Show when={openedTabs().has("table")}>
                          <LazyBoundary label="payoff table">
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
                          </LazyBoundary>
                        </Show>
                      </div>
                    </div>
                  </div>
                </div>
              </TabsPanel>

              <TabsPanel value="matrix" keepMounted className="flex flex-1 min-h-0 flex-col" data-testid="replay-matrix-panel">
                <div className="flex h-full min-w-0 flex-1 flex-col gap-2 p-2 max-[1279px]:min-h-100">
                  <Text size="xs" c="dimmed" data-testid="replay-keyboard-hint" className="shrink-0">
                    Keyboard: arrow keys move the cursor, Enter jumps the replay time to that expiry's recorded snapshot (or the last snapshot if that date wasn't recorded).
                  </Text>
                  <div className="flex flex-1 flex-col min-h-0 min-w-0">
                    <Show when={openedTabs().has("matrix")}>
                      <LazyBoundary label="payoff matrix">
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
                      </LazyBoundary>
                    </Show>
                  </div>
                </div>
              </TabsPanel>

              {/* The tabs already name these views — no second internal label. */}
              <TabsPanel value="path" keepMounted className="flex flex-1 min-h-0 flex-col" data-testid="replay-path-panel">
                <Text size="xs" c="dimmed" data-testid="replay-path-legend" className="shrink-0 pt-2">
                  Shaded = profit/loss · dashed = before entry fill · pale = rest of the day
                </Text>
                <div
                  ref={pathChart.ref}
                  data-testid="replay-path-chart"
                  role="img"
                  aria-label={pathChartAriaLabel()}
                  className="min-h-0 w-full min-w-0 flex-1 p-2 max-[1279px]:min-h-60"
                />
              </TabsPanel>
              <TabsPanel value="spot" keepMounted className="flex flex-1 min-h-0 flex-col" data-testid="replay-spot-panel">
                <div className="flex min-h-0 flex-1 flex-col gap-2 p-2 max-[1279px]:min-h-60">
                  <Text
                    size="xs"
                    c="dimmed"
                    data-testid="replay-spot-meta"
                    className="shrink-0 font-mono tabular-nums"
                  >
                    {spotMetaText()}
                  </Text>
                  <Show when={spotFallbackNote()}>
                    <Text size="xs" c="dimmed" data-testid="replay-spot-fallback-note" className="shrink-0 whitespace-normal break-words">
                      {spotFallbackNote()}
                    </Text>
                  </Show>
                  <Show
                    when={spotFallbackUsable()}
                    fallback={(
                      <Show
                        when={spotUnavailable()}
                        fallback={(
                      <Show
                        when={spotData.loading}
                        fallback={(
                          <Show
                            when={spotCandles().length > 0}
                            fallback={(
                              <div className="flex flex-1 flex-col items-center justify-center gap-2">
                                <IconChartBar size={20} aria-hidden="true" />
                                <Text size="xs" c="dimmed" data-testid="replay-spot-empty" className="text-center">
                                  {`No spot candles recorded at or before ${clockOf(asOf()) ?? "—"} yet`}
                                </Text>
                                <Button
                                  size="xs"
                                  variant="outline"
                                  data-testid="replay-spot-goto-payoff"
                                  onClick={() => selectTab("payoff")}
                                >
                                  ← Expiry payoff
                                </Button>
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
                        <div className="flex flex-1 items-center justify-center gap-2">
                          <InlineLoader data-testid="replay-spot-loading" />
                          <Text size="xs" c="dimmed" data-testid="replay-spot-loading-label">
                            Loading spot candles…
                          </Text>
                        </div>
                      </Show>
                    )}
                  >
                    <div
                      className="flex flex-1 flex-col items-center justify-center gap-2"
                      data-testid="replay-spot-error"
                    >
                      <Text size="xs" c="dimmed" className="text-center">
                        {spotTimedOut()
                          ? "Spot chart didn't load in time — press Retry. The rest of this replay is unaffected."
                          : "Spot chart unavailable for this session — candles could not be loaded."}
                      </Text>
                      <Button
                        size="xs"
                        variant="outline"
                        data-testid="replay-spot-retry"
                        onClick={() => setSpotRetry((count) => count + 1)}
                      >
                        Retry
                      </Button>
                    </div>
                      </Show>
                    )}
                  >
                    <div
                      className="min-h-0 flex-1 max-[1279px]:min-h-44"
                      data-testid="replay-spot-chart"
                    >
                      <TradingViewChart
                        chartType="line"
                        candles={spotFallbackCandles()}
                        touchMarkers={spotFallbackMarkers()}
                        hideLastValueTag
                      />
                    </div>
                  </Show>
                </div>
              </TabsPanel>
              <TabsPanel value="payoff" keepMounted className="flex flex-1 min-h-0 flex-col gap-2 p-2" data-testid="replay-payoff-panel">
                <Text size="xs" c="dimmed" data-testid="replay-payoff-static-note" className="shrink-0 whitespace-normal break-words">
                  Payoff if held to expiry — this curve barely moves during the day. Watching time pass? Use the Profit/loss over time tab.
                </Text>
                <PayoffWorkbench
                  legs={workbenchLegs()}
                  spot={spot()}
                  ivVolPoints={chainIv()}
                  asOf={asOf() ?? ""}
                  expiry={expiryLabel()}
                  rangePct={rangePct()}
                  chanceLabel={`Chance of profit at ${clockOf(asOf()) ?? "—"} IST`}
                  dataTestId="replay-payoff-workbench"
                />
              </TabsPanel>
            </Tabs>

            {/* Pinned one-row footer strip: cell note (table/heatmap clicks
                announce through the same live region), matrix-only projected
                disclosure, then the payoff footnote — all truncate-safe with
                full text in their titles. BE / MAX P&L / payoff-at-spot stay
                in the payoff workbench's own KPI strip above this row. */}
            <ToolbarRow gap={8} wrap={false}
              className="shrink-0 border-t border-fin-border-subtle px-3 py-1.5"
              data-testid="replay-chart-footer"
            >
              <Show when={cellNote()}>
                <div role="status" aria-live="polite" className="min-w-0 flex-1">
                  <Text size="xs" c="info" data-testid="replay-cell-note" className="block min-w-0 truncate" title={cellNote()!}>
                    {cellNote()}
                  </Text>
                </div>
              </Show>
              <Show when={projectedNote() && (viewTab() === "table" || viewTab() === "matrix")}>
                <Text size="xs" c="dimmed" data-testid="replay-projected-note" className="min-w-0 flex-1 truncate" title={`Expiry dates after ${expiryLabel()} (${expiries().filter((entry) => entry.projected).map((entry) => entry.date).join(", ")}) are estimated as the same weekday each month — no prices are invented for them.`}>
                  {`Expiry dates after ${expiryLabel()} (${expiries().filter((entry) => entry.projected).map((entry) => entry.date).join(", ")}) are estimated as the same weekday each month — no prices are invented for them.`}
                </Text>
              </Show>

              <Text
                size="xs"
                c="dimmed"
                className="min-w-0 flex-1 truncate"
                data-testid="replay-footnote"
                title={footnote()}
              >
                {footnote()}
              </Text>
            </ToolbarRow>
            </Paper>
          </Stack>

          <Stack spacing="sm" className="min-h-0 min-w-0">

          {/* Right column, top: one candle panel per leg at content height
              (shrink-0) so its leftover space flows to the legs card below;
              with 3+ legs the list caps at max-h and scrolls inside the card
              instead of squeezing every chart unreadable. Each panel names
              its contract on the left and its entry/exit prints on the
              right; markers on the chart carry the same two prints. */}
          <WorkstationPanel
            title="LEG CANDLES"
            titleTone="neutral"
            testId="replay-leg-candles"
            className="shrink-0 max-[1279px]:flex-none"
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
            <Stack spacing="sm"
              className={`min-h-0 ${FOCUS_RING_INSET} max-[1279px]:flex-none ${
                (result()?.legs.length ?? 0) >= 3 ? "max-h-96 overflow-y-auto max-[1279px]:max-h-none max-[1279px]:overflow-visible" : ""
              }`}
              data-testid="replay-leg-candles-grid"
              role={(result()?.legs.length ?? 0) >= 3 ? "region" : undefined}
              aria-label={(result()?.legs.length ?? 0) >= 3 ? "Leg candles, scroll for all legs" : undefined}
              tabIndex={(result()?.legs.length ?? 0) >= 3 ? 0 : undefined}
            >
              <For each={result()!.legs}>
                {(leg) => {
                  const key = legCandleKey(leg.strike, leg.opt);
                  const backendKey = legKeyOf(leg);
                  const allCandles = () =>
                    result()?.legCandles?.[backendKey] ?? result()?.legCandles?.[key] ?? [];
                  const candles = () => clipLegCandlesAtPlayhead(allCandles(), asOf());
                  const mark = () => legMark(allCandles(), exitClock());
                  const offsetBars = () => (candles().length < 10 ? 2 : 6);
                  const flatMessage = () => {
                    const rows = candles();
                    if (rows.length === 1) {
                      return `1 candle at ${rows[0]!.t.slice(11, 16)} — no movement yet`;
                    }
                    const first = rows[0]?.t.slice(11, 16) ?? "";
                    const last = rows[rows.length - 1]?.t.slice(11, 16) ?? first;
                    const span = first === last ? first : `${first}–${last}`;
                    return `Flat at ₹${(rows[0]?.c ?? 0).toFixed(2)} · ${rows.length} candles ${span}`;
                  };
                  const fillClock = () => clockOf(fillIsoForLeg(leg, backendKey));
                  // Pre-entry, the clipped series is empty but the leg has
                  // future candles: name the fill and the first candle
                  // instead of a generic empty line. The fill clock is the
                  // same value the legend above shows.
                  const emptyMessage = () => {
                    const rows = allCandles();
                    if (rows.length === 0) return "No priced candles";
                    const entry = fillClock();
                    const first = clockOf(rows[0]!.t);
                    return entry && first
                      ? `No candles yet — entry ${entry} · first candle ${first}`
                      : "No candles at or before the replay time";
                  };
                  // Flat and empty legs collapse to auto height — no flex-1 /
                  // min-h-56 void — so the sibling cards absorb the freed space.
                  const collapsed = () => candles().length === 0 || isFlatLegSeries(candles());
                  return (
                    <Stack spacing="xs"
                      className={`min-w-0 rounded-sm bg-fin-surface-alt/40 p-2 ${
                        collapsed()
                          ? "shrink-0"
                          : (result()?.legs.length ?? 0) >= 3
                            ? "shrink-0 min-h-40 max-[1279px]:min-h-56"
                            : "min-h-0 flex-1 max-[1279px]:flex-none max-[1279px]:min-h-56"
                      }`}
                      data-testid={`replay-leg-candle-${key}`}
                    >
                      <div className="flex shrink-0 flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
                        <Text size="xs" fw={700} className="uppercase">
                          {legCandleLabel(leg.strike, leg.opt, leg.action, leg.lots)}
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
                            {fillClock() ? `Entry fill ${fillClock()} · ₹${leg.entryPremium.toFixed(2)}` : `Entry fill ₹${leg.entryPremium.toFixed(2)}`}
                          </span>
                          <Show
                            when={mark()}
                            fallback={<span>No candle recorded at or before {exitClock()}</span>}
                          >
                            <span className="inline-flex items-center gap-1">
                              <span
                                aria-hidden="true"
                                className="inline-block h-2 w-2 shrink-0 rounded-full"
                                style={{ background: palette.TV_EXIT_OTHER }}
                              />
                              At {mark()!.clock}: ₹{mark()!.value.toFixed(2)}
                            </span>
                          </Show>
                        </Text>
                      </div>
                      <Show
                        when={candles().length > 0}
                        fallback={
                          <div className={`flex ${anyChartLeg() ? "min-h-44" : "min-h-11"} items-center justify-center`}>
                            <Text
                              size="xs"
                              c="dimmed"
                              data-testid={`replay-leg-candle-empty-${key}`}
                            >
                              {emptyMessage()}
                            </Text>
                          </div>
                        }
                      >
                        <Show
                          when={isFlatLegSeries(candles())}
                          fallback={
                            // The engine's own time axis inside TradingViewChart
                            // is the panel's only time axis — a second custom
                            // tick row below it duplicated the same clocks.
                            <div
                              className="min-h-28 flex-1 max-[1279px]:min-h-44"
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
                          }
                        >
                          <div
                            className={`flex ${anyChartLeg() ? "min-h-44" : "min-h-11"} items-center justify-center`}
                            data-testid={`replay-leg-flat-${key}`}
                          >
                            <Text size="xs" c="dimmed">
                              {flatMessage()}
                            </Text>
                          </div>
                        </Show>
                      </Show>
                    </Stack>
                  );
                }}
              </For>
            </Stack>
          </WorkstationPanel>

          {/* Right column, bottom: one framed tile per leg, then the playhead
              P&L strip under a single divider. The tiles list is flex-1 and
              each tile flex-1 with justify-between, so the card's leftover
              rail height lands inside the tiles (header top, fill/now
              middle, MTM bottom) instead of as one void block. */}
          <WorkstationPanel
            title="Legs at replay time"
            titleTone="neutral"
            testId="replay-legs"
            className="flex-1 max-[1279px]:flex-none"
          >
            <Stack spacing="sm"
              className={`min-h-0 min-w-0 flex-1 overflow-y-auto ${FOCUS_RING_INSET} max-[1279px]:flex-none max-[1279px]:overflow-visible`}
              data-testid="replay-legs-list"
              role="region"
              aria-label="Legs at replay time, scroll for all legs"
              tabIndex={0}
            >
            <For each={result()!.legs}>
              {(leg) => {
                const key = legKeyOf(leg);
                const inactive = () => activeOfLeg(leg, view().current) === false;
                const fillClock = () => clockOf(fillIsoForLeg(leg, key));
                const mark = () => markOfLeg(leg, view().current);
                // Backend-booked per-leg P&L only — never mark-minus-entry
                // recomputed here. Absent on legacy payloads: gross-only below.
                const frameLeg = () => frameLegOf(leg, view().current);
                const legGross = () =>
                  frameLeg()?.grossPnl != null && Number.isFinite(frameLeg()!.grossPnl!)
                    ? frameLeg()!.grossPnl!
                    : null;
                const legNet = () =>
                  frameLeg()?.netPnl != null && Number.isFinite(frameLeg()!.netPnl!)
                    ? frameLeg()!.netPnl!
                    : null;
                const legCharges = () =>
                  frameLeg()?.entryCostsBooked != null &&
                  Number.isFinite(frameLeg()!.entryCostsBooked!)
                    ? frameLeg()!.entryCostsBooked!
                    : null;
                const valueText = () => {
                  if (inactive()) {
                    return fillClock() ? `Not filled yet — fills at ${fillClock()}` : "Not filled yet";
                  }
                  const base = `₹${leg.entryPremium.toFixed(2)} → ₹${mark().toFixed(2)} premium`;
                  const gross = legGross();
                  const net = legNet();
                  const charges = legCharges();
                  if (net !== null) {
                    const parts = [base];
                    if (gross !== null) parts.push(`gross ${signed(gross)}`);
                    if (charges !== null) parts.push(`entry charges ${money2(charges)}`);
                    parts.push(`net ${signed(net)}`);
                    return parts.join(" · ");
                  }
                  if (gross !== null) return `${base} · gross ${signed(gross)}`;
                  return base;
                };
                const toneValue = () => legNet() ?? legGross() ?? 0;
                // Detail rows reuse only fields already in this frame state
                // (the same sources the LEG CANDLES header reads): the leg's
                // fill instant/qty and the raw playhead mark. A mark the
                // payload did not carry is omitted, never backfilled with
                // the entry premium the MTM line falls back to.
                const rawMark = () =>
                  view().current?.marks[key] ?? view().current?.marks[strikeOptKeyOf(leg)];
                const fillText = (): string | null => {
                  if (inactive()) return null;
                  const parts: string[] = [];
                  const at = fillClock();
                  if (at) parts.push(`Entry fill ${at}`);
                  if (Number.isFinite(leg.qty) && leg.qty > 0) {
                    parts.push(`Qty ${Number(leg.qty).toLocaleString("en-IN")}`);
                  }
                  return parts.length > 0 ? parts.join(" · ") : null;
                };
                const nowText = (): string | null => {
                  const value = rawMark();
                  const at = clockOf(view().current?.t);
                  if (inactive() || !at || typeof value !== "number" || !Number.isFinite(value)) {
                    return null;
                  }
                  return `At ${at}: ₹${value.toFixed(2)}`;
                };
                return (
                  <Stack spacing="xs" justify="space-between"
                    data-testid={`replay-leg-${key}`}
                    className={`min-h-23 min-w-0 flex-1 rounded-sm border border-fin-border-subtle bg-fin-surface-alt/40 p-2 max-[1279px]:flex-none ${tileMotion()}`}
                  >
                    {/* Distributed tile: header (contract + side/lots) pinned
                        top, fill/now rows in the middle, MTM line at the
                        bottom — a 1-leg tile fills the card with no void
                        reading as empty space. Pre-entry the MTM-slot text
                        ("Not filled yet …") is the centred middle instead. */}
                    <div className="flex items-baseline justify-between gap-2">
                      <Text size="xs" fw={700} className="shrink-0">
                        {legCandleLabel(leg.strike, leg.opt, leg.action, leg.lots)}
                      </Text>
                    </div>
                    <Show
                      when={inactive()}
                      fallback={(
                        <Stack spacing="xs">
                          <Show when={fillText()}>
                            <Text
                              size="xs"
                              c="dimmed"
                              data-testid={`replay-leg-fill-${key}`}
                              className="block whitespace-normal break-words text-right font-mono tabular-nums max-[639px]:text-left"
                            >
                              {fillText()}
                            </Text>
                          </Show>
                          <Show when={nowText()}>
                            <Text
                              size="xs"
                              c="dimmed"
                              data-testid={`replay-leg-now-${key}`}
                              className="block whitespace-normal break-words text-right font-mono tabular-nums max-[639px]:text-left"
                            >
                              {nowText()}
                            </Text>
                          </Show>
                        </Stack>
                      )}
                    >
                      <Text
                        size="xs"
                        data-testid={`replay-leg-mtm-${key}`}
                        className="min-w-0 whitespace-normal break-words text-center font-mono tabular-nums"
                        title={valueText()}
                      >
                        {valueText()}
                      </Text>
                    </Show>
                    <Show when={!inactive()}>
                      <Text
                        size="xs"
                        data-testid={`replay-leg-mtm-${key}`}
                        className="min-w-0 whitespace-normal break-words text-right font-mono tabular-nums max-[639px]:text-left"
                        style={{ color: tone(toneValue()) }}
                        title={valueText()}
                      >
                        {valueText()}
                      </Text>
                    </Show>
                  </Stack>
                );
              }}
            </For>
            </Stack>
            <Show when={reconcileText()}>
              <Text
                size="xs"
                c="dimmed"
                data-testid="replay-pnl-reconcile"
                className="shrink-0 font-mono tabular-nums whitespace-normal break-words"
                title={fillClockOverall() ? `Entry charges booked at the ${fillClockOverall()} fill` : undefined}
              >
                {reconcileText()}
              </Text>
            </Show>
            <Box
              className="grid shrink-0 grid-cols-2 gap-x-3 gap-y-2 border-t border-fin-border-subtle pt-2"
              data-testid="replay-pnl-stats"
            >
              <Box className={`${tileMotion()} min-w-0`} data-testid="replay-realized">
                <Text span size="xs" c="dimmed" className="block break-words uppercase">
                  {view().realized === 0 && (!isCommitted() || closedState() === null)
                    ? "Realised (still open)"
                    : "Realised"}
                </Text>
                <StatValue
                  text={noLegFilledAtPlayhead() ? "—" : signed(view().realized)}
                  tooltip={noLegFilledAtPlayhead() ? "No leg has filled at this replay time." : undefined}
                />
              </Box>
              <Box className={`${tileMotion()} min-w-0`} data-testid="replay-unrealized">
                <Text span size="xs" c="dimmed" className="block break-words uppercase">
                  Unrealised
                </Text>
                <StatValue
                  text={noLegFilledAtPlayhead() ? "—" : signed(view().unrealized)}
                  color={noLegFilledAtPlayhead() ? undefined : tone(view().unrealized)}
                  tooltip={noLegFilledAtPlayhead() ? "No leg has filled at this replay time." : undefined}
                />
              </Box>
              <Box className={`${tileMotion()} min-w-0`} data-testid="replay-total">
                <Text span size="xs" c="dimmed" className="block break-words uppercase">
                  Total profit/loss
                </Text>
                <StatValue
                  text={noLegFilledAtPlayhead() ? "—" : signed(view().total)}
                  color={noLegFilledAtPlayhead() ? undefined : tone(view().total)}
                  tooltip={noLegFilledAtPlayhead() ? "No leg has filled at this replay time." : "Unrealised plus any realised profit/loss"}
                />
              </Box>
              <Box className={`${tileMotion()} min-w-0`} data-testid="replay-payoff-at-spot">
                <Text span size="xs" c="dimmed" className="block break-words uppercase">
                  Expiry payoff at current underlying price
                </Text>
                <StatValue
                  text={expiryValue() === null ? "—" : signed(expiryValue()!)}
                  tooltip={expiryValue() === null ? NO_PAYOFF_NOTE : undefined}
                />
              </Box>
            </Box>
          </WorkstationPanel>
          <Box
            data-testid="replay-commit-bar"
            className="sticky bottom-0 z-10 shrink-0 bg-fin-surface py-2 min-[1280px]:static min-[1280px]:p-0"
          >
            <Show
              when={isCommitted()}
              fallback={(
                <>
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
              <Text
                size="xs"
                c="dimmed"
                data-testid="replay-commit-caption"
                className="mb-2 block whitespace-normal break-words"
                title={commitCaptionTitle()}
              >
                {commitCaption()}
              </Text>
              <ToolbarRow justify="flex-end" gap={16} data-testid="replay-actions" className="shrink-0">
                <Button
                  size="sm"
                  variant="filled"
                  className={`w-full min-[1280px]:w-auto ${buttonMotion()}`}
                  data-testid="replay-commit"
                  onClick={() => void commit()}
                  disabled={loading() || closedState() !== null || noActiveFillWithinBound()}
                  title={boundBeforeFillWarning() ?? undefined}
                >
                  Save to paper book
                </Button>
              </ToolbarRow>
                </>
              )}
            >
              <Text
                size="xs"
                c="dimmed"
                data-testid="replay-committed-bar-note"
                className="block whitespace-normal break-words"
              >
                {`Saved to paper book — this view only values an exit at ${exitClock()}.`}
              </Text>
            </Show>
          </Box>
          </Stack>
        </Box>
      </Show>
    </div>
  );
}

export default ReplayPanel;
