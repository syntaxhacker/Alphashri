/** CSV helpers for the Patterns/Watch copy actions. */
import { tradingViewSymbol } from "@/config/tvSymbols";

export interface CsvColumn {
  key: string;
  header?: string;
  /** Optional getter for derived columns not stored directly on the row. */
  value?: (row: Record<string, unknown>) => unknown;
}

/** Stringify one cell: null/undefined → "", objects → JSON, rest → String(). */
function cellToString(value: unknown): string {
  if (value == null) return "";
  if (typeof value === "object") {
    try {
      return JSON.stringify(value);
    } catch {
      return String(value);
    }
  }
  return String(value);
}

/** RFC-4180-ish field escaping: quote when the value holds `,`/`"`/CR/LF. */
function escapeField(value: string): string {
  if (value.includes(",") || value.includes('"') || value.includes("\n") || value.includes("\r")) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function inferColumns(rows: Array<Record<string, unknown>>): CsvColumn[] {
  const keys: string[] = [];
  const seen = new Set<string>();
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      if (!seen.has(key)) {
        seen.add(key);
        keys.push(key);
      }
    }
  }
  return keys.map((key) => ({ key }));
}

/**
 * Render rows as CSV with `\n` line endings. Header row comes from the column
 * keys/headers (or the union of row keys when `columns` is omitted).
 */
export function toCsv(rows: Array<Record<string, unknown>>, columns?: CsvColumn[]): string {
  const cols = columns ?? inferColumns(rows);
  const header = cols.map((c) => escapeField(c.header ?? c.key)).join(",");
  const lines = rows.map((row) =>
    cols
      .map((c) => escapeField(cellToString(c.value ? c.value(row) : row[c.key])))
      .join(","),
  );
  return [header, ...lines].join("\n");
}

export const CSV_MIME_TYPE = "text/csv;charset=utf-8";

/** Filesystem-safe UTC timestamp suffix (YYYYMMDD-HHMMSSZ) for export names. */
export function csvExportFilename(prefix: string, now: Date = new Date()): string {
  const stamp = now
    .toISOString()
    .replace(/\.\d{3}Z$/, "Z")
    .replace(/[-:]/g, "")
    .replace("T", "-");
  return `${prefix}-${stamp}.csv`;
}

/**
 * Trigger a browser download of CSV text. UTF-8 without a BOM, matching the
 * other CSV exports in the app. Returns false when no DOM/blob URL exists.
 */
export function downloadCsv(filename: string, csv: string): boolean {
  if (typeof document === "undefined" || typeof Blob === "undefined") return false;
  if (typeof URL === "undefined" || typeof URL.createObjectURL !== "function") return false;
  const url = URL.createObjectURL(new Blob([csv], { type: CSV_MIME_TYPE }));
  try {
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    document.body?.appendChild(anchor);
    anchor.click();
    anchor.remove();
    return true;
  } finally {
    if (typeof URL.revokeObjectURL === "function") URL.revokeObjectURL(url);
  }
}

/** Bare symbol list (comma-separated) for pasting into TradingView. */
export function toSymbolList(
  rows: Array<Record<string, unknown>>,
  key = "symbol",
  prefix = "NSE:",
): string {
  const values = rows
    .map((row) => row[key])
    .filter((v): v is string | number => typeof v === "string" || typeof v === "number")
    .map((v) => String(v).trim())
    .filter((v) => v.length > 0);
  // A symbol paste list is a set: repeats (the same symbol once per
  // matrix section, or written both bare and with a Yahoo suffix) collapse
  // to their first occurrence, preserving order.
  const mapped = !prefix
    ? values
    : values.map((v) => tradingViewSymbol(v, prefix.replace(/:$/, "").trim().toUpperCase() || "NSE"));
  return [...new Set(mapped)].join(",");
}

/**
 * Copy text to the clipboard. Uses `navigator.clipboard.writeText` when
 * available, otherwise falls back to a hidden-textarea `execCommand("copy")`
 * (insecure contexts). Resolves `false` on failure.
 */
export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    const nav = globalThis.navigator as Navigator | undefined;
    if (nav?.clipboard?.writeText) {
      await nav.clipboard.writeText(text);
      return true;
    }
  } catch {
    return false;
  }
  try {
    const doc = globalThis.document;
    if (!doc?.body) return false;
    const ta = doc.createElement("textarea");
    ta.value = text;
    ta.setAttribute("readonly", "");
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    doc.body.appendChild(ta);
    try {
      ta.select();
      const ok = doc.execCommand("copy");
      return ok !== false;
    } finally {
      doc.body.removeChild(ta);
    }
  } catch {
    return false;
  }
}
