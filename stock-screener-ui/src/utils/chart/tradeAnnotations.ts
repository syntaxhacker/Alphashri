/**
 * Human-readable execution annotation helpers shared by chart overlays and
 * per-trade headers. Kept outside the chart component so tests that stub the
 * chart can still format prices without loading lightweight-charts.
 */

import * as palette from "@/ui/palette";

/** Buy unless explicitly a short/sell side. Accepts BUY/SELL and LONG/SHORT. */
export function isBuyTradeSide(side?: string): boolean {
  const value = (side || "BUY").toUpperCase();
  return value !== "SELL" && value !== "SHORT";
}

/** Entry marker ink: cyan for LONG/BUY, lavender for SHORT/SELL. */
export function entrySideColor(side?: string): string {
  return isBuyTradeSide(side) ? palette.TV_ENTRY_LONG : palette.TV_ENTRY_SHORT;
}

/** TP / SL / neutral tone of an exit reason, shared by engine markers and overlay pills. */
export function classifyExitReason(reason: string | null | undefined): "tp" | "sl" | "other" {
  const r = (reason ?? "").trim().toUpperCase();
  if (r.startsWith("TP") || r.startsWith("TARGET")) return "tp";
  if (r.startsWith("SL") || r.startsWith("TRAIL") || r.includes("STOP")) return "sl";
  return "other";
}

/** Exit marker ink by reason: emerald profit, coral loss, sand for EOD/time/other. */
export function exitReasonColor(reason: string | null | undefined): string {
  const tone = classifyExitReason(reason);
  return tone === "tp"
    ? palette.TV_EXIT_PROFIT
    : tone === "sl"
      ? palette.TV_EXIT_LOSS
      : palette.TV_EXIT_NEUTRAL;
}

/** Canonical LONG/SHORT word for execution annotations. */
export function tradeSideWord(side?: string): "LONG" | "SHORT" {
  return isBuyTradeSide(side) ? "LONG" : "SHORT";
}

/** Chart-friendly price formatting: grouped, two decimals (matches the price axis). */
export function formatTradePrice(price: number | null | undefined): string {
  if (price == null || !Number.isFinite(price)) return "—";
  return price.toLocaleString("en-IN", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/** Entry annotation text, e.g. `ENTRY SHORT 3,132.30`. */
export function formatTradeEntryLabel(
  trade: { side?: string; entry_price?: number | null },
  opts: { withPrice?: boolean } = {},
): string {
  const base = `ENTRY ${tradeSideWord(trade.side)}`;
  return opts.withPrice === false ? base : `${base} ${formatTradePrice(trade.entry_price)}`;
}

/** Exit annotation text, e.g. `EXIT EOD 3,162.05`. */
export function formatTradeExitLabel(
  trade: {
    exit_price?: number | null;
    exit_reason?: string | null;
    entry_price?: number | null;
  },
  opts: { withPrice?: boolean } = {},
): string {
  const reason = (trade.exit_reason || "").trim().toUpperCase();
  const parts = ["EXIT"];
  if (reason) parts.push(reason);
  if (opts.withPrice !== false) {
    const price = trade.exit_price ?? trade.entry_price;
    if (price != null && Number.isFinite(price)) parts.push(formatTradePrice(price));
  }
  return parts.join(" ");
}
