/** Shared ₹ formatting for the F&O screener table and its row detail. */

/** ₹ amount with en-IN grouping and exactly two decimals. */
export function money2(value: number): string {
  return `₹${value.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** `money2` for a value that may be missing: a dash, never ₹NaN. */
export function money2OrDash(value: number): string {
  return Number.isFinite(value) ? money2(value) : "—";
}
