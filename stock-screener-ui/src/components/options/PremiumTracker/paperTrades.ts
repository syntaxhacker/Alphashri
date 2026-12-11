import { sessionDateKey } from "@/utils/chart/time";
import { payoffAt, type Side } from "@/utils/optionsMath";

export type Conviction = "LOW" | "MEDIUM" | "HIGH";

export interface PaperTrade {
  id: string;
  date: string;
  underlying: "NIFTY" | "BANKNIFTY";
  /** Option type only — not buy/sell direction (see `direction`). */
  side: "CE" | "PE";
  /**
   * Buy/sell direction in canonical optionsMath vocabulary. Diary records
   * saved before this field existed have none and load as "buy" (the journal
   * recorded long fills only in that shape); a record created from a SELL
   * setup leg must carry "sell" or its P&L sign flips. The panel's paperFill
   * stamps this from leg.action ("SELL" -> "sell", else "buy"); only
   * pre-direction records fall back to the "buy" default above.
   */
  direction?: Side;
  strike: number;
  qty: number;
  entry: number;
  exit: number | null;
  note: string;
  conviction: Conviction;
  plan: string;
  review: string;
}

const STORAGE_KEY = "premium-paper-trades";

/**
 * Diary/paper-fill day key in IST. `toISOString().slice(0, 10)` is the UTC
 * date — before 05:30 IST that is the previous session and mis-files the fill.
 */
export function todaySessionDate(nowMs: number = Date.now()): string {
  return sessionDateKey(new Date(nowMs).toISOString()) ?? "";
}

function uid(): string {
  return `${Date.now()}-${Math.floor(Math.random() * 1e6)}`;
}

export function loadPaperTrades(): PaperTrade[] {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    // Backward compat: diary entries saved before conviction/plan/review/direction existed.
    return parsed.map((t) => ({
      conviction: "MEDIUM" as Conviction,
      plan: "",
      review: "",
      direction: "buy" as Side,
      ...t,
    }));
  } catch {
    return [];
  }
}

export function savePaperTrades(trades: PaperTrade[]): void {
  localStorage.setItem(STORAGE_KEY, JSON.stringify(trades));
}

export function newPaperTrade(
  input: Omit<PaperTrade, "id" | "exit" | "conviction" | "plan" | "review"> &
    Partial<Pick<PaperTrade, "conviction" | "plan" | "review">>,
): PaperTrade {
  return {
    conviction: "MEDIUM",
    plan: "",
    review: "",
    direction: "buy",
    ...input,
    id: uid(),
    exit: null,
  };
}

export function updateTrade(
  trades: PaperTrade[],
  id: string,
  patch: Partial<Omit<PaperTrade, "id">>,
): PaperTrade[] {
  return trades.map((t) => (t.id === id ? { ...t, ...patch } : t));
}

/**
 * Gross realised premium P&L (before charges — the journal stores no charge
 * data, so no charge schedule is invented here). Sign/units follow the
 * canonical single-leg payoff: the diary exit is a realised premium rather
 * than spot at expiry, so payoffAt is evaluated on a synthetic strike-0 CE
 * leg, whose intrinsic at `exit` (>= 0) is `exit` itself — collapsing the
 * canonical payoff to sign·qty·(exit−entry) with direction from the record.
 * Legacy records without `direction` load as buy, i.e. long-fill economics.
 */
export function tradePnl(trade: PaperTrade): number | null {
  if (trade.exit === null || trade.exit === undefined || !Number.isFinite(trade.exit)) return null;
  return payoffAt(trade.exit, [
    {
      side: trade.direction === "sell" ? "sell" : "buy",
      type: "CE",
      strike: 0,
      premium: trade.entry,
      lots: trade.qty,
      lotSize: 1,
    },
  ]);
}

export function tradePnlPct(trade: PaperTrade): number | null {
  if (trade.exit === null || trade.exit === undefined || !Number.isFinite(trade.exit)) return null;
  // entry <= 0 has no meaningful premium return base (and must never render Infinity).
  if (!Number.isFinite(trade.entry) || trade.entry <= 0) return null;
  const sign = trade.direction === "sell" ? -1 : 1;
  return ((sign * (trade.exit - trade.entry)) / trade.entry) * 100;
}

function lessonKey(date: string): string {
  return `premium-lesson-${date}`;
}

export function loadLesson(date: string): string {
  try {
    const raw = localStorage.getItem(lessonKey(date));
    if (!raw) return "";
    return JSON.parse(raw);
  } catch {
    return "";
  }
}

export function saveLesson(date: string, text: string): void {
  localStorage.setItem(lessonKey(date), JSON.stringify(text));
}

export function uniqueDays(trades: PaperTrade[]): string[] {
  return [...new Set(trades.map((t) => t.date))].sort().reverse();
}

export interface DaySummary {
  day: string;
  trades: number;
  wins: number;
  total: number;
}

/** Presentation sum over the day's closed local-journal entries (gross, before charges). */
export function summarizeDay(trades: PaperTrade[], day: string): DaySummary {
  const dayTrades = trades.filter((t) => t.date === day);
  const closed = dayTrades.filter((t) => t.exit !== null && t.exit !== undefined);
  const wins = closed.filter((t) => (tradePnl(t) ?? 0) > 0).length;
  const total = closed.reduce((sum, t) => sum + (tradePnl(t) ?? 0), 0);
  return { day, trades: dayTrades.length, wins, total };
}
