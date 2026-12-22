import { toEpochMs } from "@/utils/chart/time";

/** Daily/weekly/monthly bars are session dates: their clock time is noise. */
export const SESSION_TIMEFRAMES: ReadonlySet<string> = new Set(["1D", "1W", "1M"]);

/**
 * One formatter per (market zone, timeframe class). `Intl.DateTimeFormat`
 * construction is the expensive part of formatting a bar stamp, and the chart
 * header formats several stamps per live frame; the options are constant per
 * key, so the instances are safe to share for the life of the page.
 */
const BAR_TIME_FORMATTERS = new Map<string, Intl.DateTimeFormat>();

function barTimeFormatter(timeZone: string, coarse: boolean): Intl.DateTimeFormat {
  const key = `${timeZone}|${coarse ? "date" : "minute"}`;
  let formatter = BAR_TIME_FORMATTERS.get(key);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en-GB", {
      timeZone,
      day: "2-digit",
      month: "short",
      ...(coarse ? {} : { hour: "2-digit", minute: "2-digit", hourCycle: "h23" as const }),
    });
    BAR_TIME_FORMATTERS.set(key, formatter);
  }
  return formatter;
}

/**
 * Humanize a bar timestamp in the chart's market zone. A daily/weekly/monthly
 * bar is a session date, so its clock time would be midnight noise.
 */
export function formatBarTime(
  raw: string | null,
  timeZone: string,
  timeframe: string,
): string | null {
  if (!raw) return null;
  const ms = toEpochMs(raw, timeZone);
  if (!Number.isFinite(ms)) return null;
  return barTimeFormatter(timeZone, SESSION_TIMEFRAMES.has(timeframe)).format(new Date(ms));
}
