export type Timeframe = "daily" | "intraday";
export type PeriodUnit = "days" | "minutes";

export interface PeriodOption {
  value: string;
  label: string;
  unit: PeriodUnit;
  /** Native tooltip text: the label alone cannot say what granularity the bars are. */
  title: string;
}

// `timeframe` selects the bar granularity (api/correlation.py:53); `period_unit`
// only sizes the lookback window (api/correlation.py:48-51). Intraday periods
// are therefore windows measured in *days* of 1-minute bars, not minutes.
export const DAILY_PERIODS: PeriodOption[] = [
  { value: "30", label: "30d", unit: "days", title: "30 days of daily bars" },
  { value: "90", label: "90d", unit: "days", title: "90 days of daily bars" },
  { value: "180", label: "180d", unit: "days", title: "180 days of daily bars" },
  { value: "365", label: "1Y", unit: "days", title: "1 year (365 days) of daily bars" },
];

export const INTRADAY_PERIODS: PeriodOption[] = [
  { value: "1", label: "1d", unit: "days", title: "1 day of 1-minute bars" },
  { value: "5", label: "5d", unit: "days", title: "5 days of 1-minute bars" },
];

const DEFAULT_PERIOD: Record<Timeframe, string> = { daily: "90", intraday: "1" };

export function periodsFor(timeframe: Timeframe): PeriodOption[] {
  return timeframe === "daily" ? DAILY_PERIODS : INTRADAY_PERIODS;
}

/** One derivation for UI clicks, timeframe switches and deep links alike. */
export function resolvePeriodOption(
  timeframe: Timeframe,
  raw: string | null | undefined,
): PeriodOption {
  const options = periodsFor(timeframe);
  return (
    options.find((option) => option.value === raw) ??
    options.find((option) => option.value === DEFAULT_PERIOD[timeframe]) ??
    options[0]
  );
}
