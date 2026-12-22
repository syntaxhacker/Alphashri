import {
  POSITIVE,
  NEGATIVE,
  MARKER_TP,
  MARKER_SL,
  MARKER_EOD,
  EXIT_DEFAULT,
} from "../config/colors";
import { formatChartTimeLabel } from "@/utils/chart/time";
import { normalizeShortMonthLabel, shortMonthName } from "@/utils/istChartTime";
import { currencyFor, type CurrencyCode } from "../config/currency";
import { TZ_IST } from "@/config/constants";

export function formatCurrency(
  amount: number | undefined | null,
  precision: number = 0,
  currency: CurrencyCode = "INR",
): string {
  if (amount === undefined || amount === null || !Number.isFinite(amount)) return "0";
  const spec = currencyFor(currency);
  return `${spec.symbol}${spec.formatFixed(amount, precision)}`;
}

// `Intl` formatters are reused: construction resolves locale data and costs
// far more than a `format()` call, and these helpers run per table row/cell.
// Options are fixed per formatter, so output is identical to constructing
// them inline on every call.
const inrNumber = new Intl.NumberFormat("en-IN", { maximumFractionDigits: 2 });
const inrInteger = new Intl.NumberFormat("en-IN");

export function formatCurrencyIN(amount: number | undefined | null): string {
  if (amount === undefined || amount === null || !Number.isFinite(amount)) return "0";
  return inrNumber.format(amount);
}

export function formatNumber(value: number | undefined | null): string {
  if (value === undefined || value === null || !Number.isFinite(value)) return "0";
  const absValue = Math.abs(value);
  const sign = value < 0 ? "-" : "";

  if (absValue >= 10000000) {
    return `${sign}${(absValue / 10000000).toFixed(1)}Cr`;
  } else if (absValue >= 100000) {
    return `${sign}${(absValue / 100000).toFixed(1)}L`;
  } else if (absValue >= 1000) {
    return `${sign}${(absValue / 1000).toFixed(1)}K`;
  }
  return `${sign}${absValue.toFixed(0)}`;
}

export function formatCurrencyCompact(
  amount: number | undefined | null,
  currency: CurrencyCode = "INR",
): string {
  const spec = currencyFor(currency);
  const safe = amount != null && Number.isFinite(amount) ? amount : 0;
  return `${spec.symbol}${spec.compact(safe)}`;
}

export function formatPnl(value: number, currency: CurrencyCode = "INR"): string {
  if (!Number.isFinite(value)) return "—";
  const sign = value >= 0 ? "+" : "";
  return `${sign}${currencyFor(currency).symbol}${(value / 1000).toFixed(1)}K`;
}

export function formatSignedPnl(value: number, currency: CurrencyCode = "INR"): string {
  const sign = value >= 0 ? "+" : "";
  const spec = currencyFor(currency);
  return `${sign}${spec.symbol}${spec.compact(value)}`;
}

/** Returns "—" for missing or non-finite values instead of throwing on toFixed. */
export function formatPercentage(
  value: number | null | undefined,
  precision: number = 2,
  showSign: boolean = true,
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return "—";
  const magnitude = Math.abs(value).toFixed(precision);
  // A nonzero move below display precision rounds to zero; a signed "-0.00%"
  // (or "+0.00%" for a positive move) invents a direction the number cannot
  // support (mirrors `formatSignedPct1`). Exact zero keeps the app-wide signed
  // convention so callers that explicitly render parity are unchanged.
  if (value !== 0 && Number(magnitude) === 0) return `${magnitude}%`;
  const sign = showSign && value >= 0 ? "+" : "";
  return `${sign}${value.toFixed(precision)}%`;
}

/**
 * Epoch ms for a backend scan stamp (`finished_at` / `started_at` /
 * `last_scan_at` / `reused_finished_at`).
 *
 * Those values come from naive `Column(DateTime)` rows written in UTC, so a
 * stamp without an explicit offset must be read as UTC — never as the
 * browser's local zone or IST wall time. Stamps that already carry `Z`/an
 * offset are honoured as the true instant. Returns NaN for missing or
 * unparseable input.
 */
export function parseUtcTimestampMs(value: string | null | undefined): number {
  if (typeof value !== "string") return NaN;
  const trimmed = value.trim();
  if (!trimmed) return NaN;
  const hasOffset = /(?:Z|[+-]\d{2}:?\d{2})$/i.test(trimmed);
  const normalised = trimmed.includes(" ") ? trimmed.replace(" ", "T") : trimmed;
  return Date.parse(hasOffset ? normalised : `${normalised}Z`);
}

/** Grouped integer/float formatting in the app's Indian locale. */
export const formatNumberIN = (value: number): string => inrInteger.format(value);

// ===========================================
// Date/Time Formatting
// ============================================

// Lazily-built, reused `Intl.DateTimeFormat` instances for the hot date/time
// helpers below (same rationale as the number formatters above).
let istPartsFormat: Intl.DateTimeFormat | null = null;
let istDayKeyFormat: Intl.DateTimeFormat | null = null;
let istDayMonthYearFormat: Intl.DateTimeFormat | null = null;
let istTimeFormat: Intl.DateTimeFormat | null = null;
let istHourMinuteFormat: Intl.DateTimeFormat | null = null;

// `formatDateHeader` reads the browser-local zone, so its formatters are keyed
// by the resolved zone name instead of being singletons.
const dateHeaderFormats = new Map<string, Intl.DateTimeFormat>();
let localZone: string | null = null;
let localZoneOffset = Number.NaN;

/**
 * Resolved local time zone. `Intl` binds the zone when a formatter is built, so
 * a cached formatter would freeze it; the UTC offset is the cheap change signal
 * that tells us to re-probe after a runtime TZ switch.
 */
function currentLocalZone(): string {
  const offset = new Date().getTimezoneOffset();
  if (localZone === null || offset !== localZoneOffset) {
    localZone = new Intl.DateTimeFormat().resolvedOptions().timeZone;
    localZoneOffset = offset;
  }
  return localZone;
}

function extractDateTimeParts(isoStr: string) {
  const parts = isoStr.split("T");
  const datePart = parts[0];
  const timePart = parts[1]
    ?.replace("Z", "")
    .replace(/\+00:00/g, "")
    .replace(/\+05:30/g, "")
    .substring(0, 5);
  return { datePart, timePart };
}

/** An explicit offset (`Z`, `+05:30`, `-0800`) marks a true instant, not wall time. */
const EXPLICIT_OFFSET_RE = /(?:Z|[+-]\d{2}:?\d{2})$/i;

/**
 * Wall-clock parts of an instant in IST. Offset-bearing stamps are real
 * instants, so they are converted (09:30Z reads 15:00 IST) rather than having
 * the suffix stripped off.
 */
function parseIstDateTimeParts(
  isoStr: string,
): { y: number; d: number; m: number; timePart: string } | null {
  const date = new Date(isoStr);
  if (Number.isNaN(date.getTime())) return null;
  istPartsFormat ??= new Intl.DateTimeFormat("en-GB", {
    timeZone: TZ_IST,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
  const parts = istPartsFormat.formatToParts(date);
  const part = (type: string) => Number(parts.find((item) => item.type === type)?.value);
  const y = part("year");
  const m = part("month") - 1;
  const d = part("day");
  const hour = part("hour") % 24; // some engines render midnight as 24
  const minute = part("minute");
  if ([y, m, d, hour, minute].some((value) => Number.isNaN(value))) return null;
  return { y, d, m, timePart: `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}` };
}

function parseDateParts(isoStr: string): { y: number; d: number; m: number; timePart: string } | null {
  const { datePart, timePart } = extractDateTimeParts(isoStr);
  if (!datePart) return null;
  const [year, month, day] = datePart.split("-");
  const y = parseInt(year);
  const m = parseInt(month) - 1;
  const d = parseInt(day);
  if (Number.isNaN(y) || Number.isNaN(m) || Number.isNaN(d)) return null;
  return { y, d, m, timePart };
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];

/**
 * Format date to human readable: "12th Thu Jan 2025 10:30".
 * The year is omitted for the current year so recent trades stay compact.
 * Naive stamps are already IST wall clock and are kept verbatim; stamps with
 * an explicit offset are instants and are rendered in IST.
 */
export function formatDateTimeHuman(isoStr: string): string {
  if (!isoStr) return "-";
  try {
    const trimmed = isoStr.trim();
    const parsed =
      (EXPLICIT_OFFSET_RE.test(trimmed) ? parseIstDateTimeParts(trimmed) : null) ??
      parseDateParts(isoStr);
    if (!parsed) return "-";
    const { y, d, m, timePart } = parsed;
    const date = new Date(y, m, d);
    const dayName = DAYS[date.getDay()];
    const monthName = shortMonthName(m + 1);
    const yearPart = y === new Date().getFullYear() ? "" : ` ${y}`;
    return `${d}${getOrdinalSuffix(d)} ${dayName} ${monthName}${yearPart} ${timePart || ""}`;
  } catch {
    return "-";
  }
}

/**
 * Exchange-local chain timestamp: "05 Dec 2026, 12:18 PM IST", or
 * "Today, 12:18 PM IST" when the instant falls on the current IST day.
 * Unparseable input is returned verbatim so debugging is never hidden.
 */
export function formatChainAsOf(isoStr: string | null | undefined, now: Date = new Date()): string {
  if (!isoStr) return "—";
  const date = new Date(isoStr);
  if (Number.isNaN(date.getTime())) return isoStr;
  istDayKeyFormat ??= new Intl.DateTimeFormat("en-CA", {
    timeZone: TZ_IST,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const dayKeyFormat = istDayKeyFormat;
  const dayKey = (value: Date) => dayKeyFormat.format(value);
  const dateLabel =
    dayKey(date) === dayKey(now)
      ? "Today"
      : normalizeShortMonthLabel(
          (istDayMonthYearFormat ??= new Intl.DateTimeFormat("en-GB", {
            timeZone: TZ_IST,
            day: "2-digit",
            month: "short",
            year: "numeric",
          })).format(date),
        );
  // ICU may render a narrow no-break space before AM/PM; normalise it so the
  // label is one predictable string.
  istTimeFormat ??= new Intl.DateTimeFormat("en-US", {
    timeZone: TZ_IST,
    hour: "2-digit",
    minute: "2-digit",
    hour12: true,
  });
  const timeLabel = istTimeFormat
    .format(date)
    .replace(/\s/g, " ")
    .toUpperCase();
  return `${dateLabel}, ${timeLabel} IST`;
}

/**
 * Format date compact: "12th Jan 10:30"
 */
export function formatDateTimeCompact(isoStr: string): string {
  if (!isoStr) return "-";
  try {
    const parsed = parseDateParts(isoStr);
    if (!parsed) return "-";
    const { d, m, timePart } = parsed;
    return `${d}${getOrdinalSuffix(d)} ${shortMonthName(m + 1)} ${timePart || ""}`;
  } catch {
    return "-";
  }
}

/**
 * Format date for trade display: "24 Feb 2026, 10:38:36"
 */
export function formatTradeTime(isoStr: string): string {
  if (!isoStr) return "-";

  const date = new Date(isoStr);
  if (!Number.isFinite(date.getTime())) return "-";

  const day = date.getDate();
  const month = shortMonthName(date.getMonth() + 1);
  const year = date.getFullYear();

  const hours = String(date.getHours()).padStart(2, "0");
  const minutes = String(date.getMinutes()).padStart(2, "0");
  const seconds = String(date.getSeconds()).padStart(2, "0");

  return `${day} ${month} ${year}, ${hours}:${minutes}:${seconds}`;
}

/**
 * Format duration in minutes to human readable: "2h 30m" or "45m".
 * Negative or non-finite input has no duration to show and renders "--".
 */
export function formatDuration(minutes: number): string {
  if (!Number.isFinite(minutes) || minutes < 0) return "--";
  if (minutes === 0) return "0m";

  const h = Math.floor(minutes / 60);
  const m = minutes % 60;

  if (h > 0) {
    return m > 0 ? `${h}h ${m}m` : `${h}h`;
  }
  return `${m}m`;
}

/**
 * Get ordinal suffix for a number (1st, 2nd, 3rd, 4th, etc.)
 */
export function getOrdinalSuffix(n: number): string {
  if (n === 1 || n === 21 || n === 31) return "st";
  if (n === 2 || n === 22) return "nd";
  if (n === 3 || n === 23) return "rd";
  return "th";
}

// ============================================
// Class/Style Helpers
// ============================================

/**
 * Get CSS class for positive/negative values
 */
export function getPnLClass(value: number): "positive" | "negative" | "" {
  if (value > 0) return "positive";
  if (value < 0) return "negative";
  return "";
}

/**
 * Get color for P&L value
 */
export function getPnLColor(value: number): string {
  if (value >= 0) return POSITIVE;
  return NEGATIVE;
}

export function getExitReasonColor(reason: string): string {
  switch (reason) {
    case "TP":
      return MARKER_TP;
    case "SL":
      return MARKER_SL;
    case "EOD":
      return MARKER_EOD;
    default:
      return EXIT_DEFAULT;
  }
}

// ============================================
// Sort Helpers
// ============================================

/**
 * Render sort indicator arrow
 */
export function renderSortIndicator(
  column: string,
  sortColumn: string,
  sortDirection: "asc" | "desc",
): string {
  if (column !== sortColumn) return "";
  return sortDirection === "asc" ? " ▲" : " ▼";
}

/**
 * Get sort direction when clicking a column
 */
export function getNextSortDirection(
  currentColumn: string,
  clickedColumn: string,
  currentDirection: "asc" | "desc",
): "asc" | "desc" {
  if (currentColumn !== clickedColumn) {
    return "desc"; // Default to descending for new column
  }
  return currentDirection === "asc" ? "desc" : "asc";
}

export function sortByField<T>(
  items: T[],
  field: keyof T | ((item: T) => string | number | null | undefined),
  direction: "asc" | "desc",
): T[] {
  const sorted = [...items];
  const accessor = typeof field === "function" ? field : (item: T) => item[field];
  const dir = direction === "asc" ? 1 : -1;

  sorted.sort((a, b) => {
    const aVal = accessor(a);
    const bVal = accessor(b);

    if (aVal == null && bVal == null) return 0;
    if (aVal == null) return 1;
    if (bVal == null) return -1;

    if (typeof aVal === "string" && typeof bVal === "string") {
      return dir * aVal.localeCompare(bVal);
    }

    return dir * ((aVal as number) - (bVal as number));
  });

  return sorted;
}

// ============================================
// Time Normalization (for chart candle matching)
// ============================================

/**
 * Normalize time string for matching
 * Strips timezone info and returns consistent format for matching.
 * All times are in IST.
 */
export function normalizeTime(time: string): string {
  if (!time) return "";

  // Handle date-only format (YYYY-MM-DD) - for daily candles
  if (/^\d{4}-\d{2}-\d{2}$/.test(time)) {
    return time;
  }

  // Strip timezone suffixes and return YYYY-MM-DDTHH:MM format
  return time
    .replace(/\+00:00$/, "")
    .replace(/\+05:30$/, "")
    .replace(/Z$/, "")
    .substring(0, 16);
}

// ============================================
// Duration Formatting
// ============================================

export function formatElapsed(entryTime: string | null | undefined): string {
  if (!entryTime) return "-";
  try {
    const entry = new Date(entryTime);
    const now = new Date();
    const diffMs = now.getTime() - entry.getTime();
    const diffMins = Math.floor(diffMs / 60000);
    return formatDuration(Math.max(0, diffMins));
  } catch {
    return "-";
  }
}

// ============================================
// Time-Only Formatting
// ============================================

export function formatTimeOnly(isoStr: string): string {
  if (!isoStr) return "-";
  const date = new Date(isoStr);
  if (Number.isNaN(date.getTime())) return isoStr;
  return date.toLocaleTimeString("en-IN", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

/**
 * IST wall time for a market snapshot stamp. The desk clock is IST on every
 * browser zone (same options/formatter as ThemeBoard's `asOfTime`), so one
 * instant reads one as-of time across the market chrome — never the
 * browser-local rendering of `formatTimeOnly`.
 */
export function formatTimeOnlyIst(isoStr: string): string {
  if (!isoStr) return "-";
  const date = new Date(isoStr);
  if (Number.isNaN(date.getTime())) return isoStr;
  try {
    istHourMinuteFormat ??= new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZone: TZ_IST,
    });
    return istHourMinuteFormat.format(date);
  } catch {
    return isoStr;
  }
}

export function formatDateHeader(date: string): string {
  // A bare YYYY-MM-DD is a calendar day, not an instant. `new Date("2026-03-20")`
  // parses it as UTC midnight, which renders as the previous day west of UTC.
  const dateOnly = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  const dateObj = dateOnly
    ? new Date(Number(dateOnly[1]), Number(dateOnly[2]) - 1, Number(dateOnly[3]))
    : new Date(date);
  // Reads the browser-local zone, so the formatter is cached per resolved zone.
  // The zone is re-probed only when the current UTC offset changes: a runtime
  // TZ switch (tests, devtools) still rebuilds, while steady-state calls cost a
  // Map lookup. Two zones that share an offset also share formatting rules for
  // current dates; historical differences are not observable without a probe.
  const zone = currentLocalZone();
  let format = dateHeaderFormats.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-IN", {
      weekday: "short",
      day: "2-digit",
      month: "short",
    });
    dateHeaderFormats.set(zone, format);
  }
  return normalizeShortMonthLabel(format.format(dateObj));
}

// ============================================
// PnL color helpers (for table cells)
// ============================================

export type PnLTextTone = "success" | "error" | "neutral";

/**
 * The one-argument form keeps the historical non-negative bucket for callers
 * outside the P&L text family; P&L text/badges opt into `neutralZero` so a flat
 * zero never reads as a gain. Non-finite values carry no direction and are
 * always neutral (never green, never red); call sites that cannot render the
 * neutral tone should map it (or guard with `Number.isFinite`).
 */
export function getPnLTextColor(value: number): "success" | "error" | "neutral";
export function getPnLTextColor(value: number, options: { neutralZero: true }): PnLTextTone;
export function getPnLTextColor(value: number, options?: { neutralZero?: boolean }): PnLTextTone {
  if (!Number.isFinite(value)) return "neutral";
  if (value > 0) return "success";
  if (value < 0) return "error";
  return options?.neutralZero ? "neutral" : "success";
}

export function getValueColor(value: number | null | undefined): "success" | "error" | undefined {
  if (value === null || value === undefined) return undefined;
  if (isNaN(value)) return undefined;
  if (value > 0) return "success";
  if (value < 0) return "error";
  return undefined;
}

/**
 * Win-rate tone: success at 50%+, dimmed at 40%+, error below. A missing or
 * non-finite rate has no tone to grade, so it lands in the neutral (dimmed)
 * bucket instead of reading as a failure.
 */
export function getWinRateColor(value: number): string {
  if (!Number.isFinite(value)) return "dimmed";
  if (value >= 50) return "success";
  if (value >= 40) return "dimmed";
  return "error";
}

export function getScoreColor(_score: number): string {
  return "default";
}

// ============================================
// Domain Utilities
// ============================================

export function formatExitReason(reason: string): string {
  const reasons: Record<string, string> = {
    target: "Target",
    stop_loss: "Stop Loss",
    signal: "Signal",
    manual: "Manual",
    timeout: "Timeout",
  };
  return reasons[reason] || reason;
}

export function getStatusColor(status: string): string {
  switch (status.toLowerCase()) {
    case "success":
      return "success";
    case "error":
      return "error";
    case "pending":
      return "warning";
    default:
      return "secondary";
  }
}

export function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

/**
 * Coarse relative age from a millisecond delta: `just now`, `12 min ago`,
 * `3 h ago`, `2 d ago`. The spaced style used by scan stats/progress panels.
 */
export function formatAgeLong(ms: number): string {
  if (!Number.isFinite(ms)) return "-";
  const mins = Math.floor(ms / 60_000);
  if (mins <= 0) return "just now";
  if (mins < 60) return `${mins} min ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.floor(hours / 24)} d ago`;
}

export function formatTimeAgo(isoString: string): string {
  const date = new Date(isoString);
  if (!Number.isFinite(date.getTime())) return "-";
  const now = new Date();
  const diffMs = now.getTime() - date.getTime();
  const diffMins = Math.floor(diffMs / 60000);
  const diffHours = Math.floor(diffMs / 3600000);
  const diffDays = Math.floor(diffMs / 86400000);

  if (diffMins < 1) return "just now";
  if (diffMins < 60) return `${diffMins}m ago`;
  if (diffHours < 24) return `${diffHours}h ago`;
  if (diffDays < 7) return `${diffDays}d ago`;
  return date.toLocaleDateString();
}

export function getStrategyTypeFromName(name: string | undefined | null): string | null {
  if (!name) return null;
  const upper = name.toUpperCase();
  if (upper.includes("ORB")) return "ORB";
  if (upper.includes("S/R BREAKOUT") || upper.includes("SR BREAKOUT")) return "SR_BREAKOUT";
  if (upper.includes("EMA CROSS")) return "EMA_CROSS";
  if (upper.includes("52W")) return "52W_CHASER";
  return null;
}

export function parseTimeToHHMM(isoTime: string): string {
  return formatChartTimeLabel(isoTime);
}
