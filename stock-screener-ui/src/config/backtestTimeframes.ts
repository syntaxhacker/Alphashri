/**
 * Backtest chart timeframe helpers.
 *
 * Shared by the all-trades chart header and the per-trade chart header so the
 * current timeframe label and the Native option always agree (e.g. a daily
 * pattern backtest shows `1D` instead of an ambiguous `Native`).
 */

export interface BacktestTimeframeOption {
  value: string;
  label: string;
}

export const BACKTEST_TF_OPTIONS: BacktestTimeframeOption[] = [
  { value: "", label: "Native" },
  { value: "1", label: "1m" },
  { value: "5", label: "5m" },
  { value: "15", label: "15m" },
  { value: "30", label: "30m" },
  { value: "60", label: "1H" },
  { value: "240", label: "4H" },
  { value: "1440", label: "1D" },
  { value: "10080", label: "1W" },
  { value: "43200", label: "1M" },
];

const MINUTE_LABELS: Record<number, string> = {
  1: "1m",
  3: "3m",
  5: "5m",
  10: "10m",
  15: "15m",
  30: "30m",
  60: "1H",
  120: "2H",
  180: "3H",
  240: "4H",
  1440: "1D",
  10080: "1W",
  43200: "1M",
};

const LABEL_TO_MINUTES: Record<string, number> = {
  "1m": 1,
  "3m": 3,
  "5m": 5,
  "10m": 10,
  "15m": 15,
  "30m": 30,
  "60m": 60,
  "1h": 60,
  "2h": 120,
  "3h": 180,
  "4h": 240,
  "1d": 1440,
  "1w": 10080,
  "1mo": 43200,
  "1month": 43200,
  "1mth": 43200,
};

function labelMinutes(text: string): number | null {
  if (!text) return null;
  // Uppercase M is month in the backend timeframe vocabulary; lowercase m is minute.
  if (text === "1M") return 43200;
  return LABEL_TO_MINUTES[text.toLowerCase()] ?? null;
}

export function timeframeLabel(value: unknown): string {
  if (value == null) return "";
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) return "";
    return MINUTE_LABELS[Math.round(value)] ?? `${Math.round(value)}m`;
  }
  const text = String(value).trim();
  if (!text) return "";
  const numeric = Number(text);
  if (Number.isFinite(numeric) && numeric > 0) {
    return MINUTE_LABELS[Math.round(numeric)] ?? `${Math.round(numeric)}m`;
  }
  const mapped = labelMinutes(text);
  if (mapped) return MINUTE_LABELS[mapped] ?? text;
  return text.toUpperCase();
}

function timeframeMinutes(value: unknown): number | null {
  if (value == null) return null;
  if (typeof value === "number") {
    return Number.isFinite(value) && value > 0 ? Math.round(value) : null;
  }
  const text = String(value).trim();
  if (!text) return null;
  const numeric = Number(text);
  if (Number.isFinite(numeric) && numeric > 0) return Math.round(numeric);
  return labelMinutes(text);
}

function parseCandleTime(time: string | undefined): number {
  if (!time) return Number.NaN;
  const iso = time.includes("T") ? time : time.replace(" ", "T");
  const hasTz = /[zZ]$|[+-]\d{2}:?\d{2}$/.test(iso);
  return Date.parse(hasTz ? iso : `${iso}+05:30`);
}

/**
 * Best-effort timeframe minutes for a chart payload: explicit `timeframe`
 * first, then the median spacing of the first few candles (covers legacy
 * payloads without the field, e.g. old `/chart` cache entries).
 */
export function inferChartTimeframeMinutes(
  data:
    | {
        timeframe?: number | string | null;
        candles?: Array<{ time?: string }>;
      }
    | null
    | undefined,
): number | null {
  if (!data) return null;
  const declared = timeframeMinutes(data.timeframe);
  if (declared) return declared;
  const candles = data.candles ?? [];
  if (candles.length < 2) return null;
  const diffs: number[] = [];
  for (let i = 1; i < Math.min(candles.length, 12); i++) {
    const prev = parseCandleTime(candles[i - 1]?.time);
    const curr = parseCandleTime(candles[i]?.time);
    if (!Number.isFinite(prev) || !Number.isFinite(curr)) continue;
    const diff = curr - prev;
    if (diff > 0) diffs.push(diff);
  }
  if (diffs.length === 0) return null;
  diffs.sort((a, b) => a - b);
  const medianMs = diffs[Math.floor(diffs.length / 2)]!;
  return Math.max(1, Math.round(medianMs / 60_000));
}

export function chartTimeframeLabel(
  data: Parameters<typeof inferChartTimeframeMinutes>[0],
  selectedTf?: string | null,
): string {
  if (selectedTf != null && String(selectedTf).trim() !== "") {
    return timeframeLabel(selectedTf);
  }
  return timeframeLabel(inferChartTimeframeMinutes(data));
}

export function chartTfOptions(
  data: Parameters<typeof inferChartTimeframeMinutes>[0],
): BacktestTimeframeOption[] {
  const nativeLabel = timeframeLabel(inferChartTimeframeMinutes(data));
  return BACKTEST_TF_OPTIONS.map((option) =>
    option.value === ""
      ? { value: "", label: nativeLabel ? `Native (${nativeLabel})` : "Native" }
      : option,
  );
}
