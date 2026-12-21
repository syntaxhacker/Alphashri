import { createSubscriber } from "./createSubscriber";
import { fetchHolidays, fetchHolidayCheck } from "../api/holidays_api";
import { isMarketOpenIst } from "../utils/marketClock";
import type { MarketHoliday, HolidayCheck } from "../types/holidays";
import dayjs from "dayjs";
import utc from "dayjs/plugin/utc";
import timezone from "dayjs/plugin/timezone";
dayjs.extend(utc);
dayjs.extend(timezone);

const { subscribe, notify } = createSubscriber();

interface HolidayState {
  holidays: MarketHoliday[];
  tradingDates: Set<string>;
  clearingDates: Set<string>;
  loaded: boolean;
  loading: boolean;
}

const initialState: HolidayState = {
  holidays: [],
  tradingDates: new Set(),
  clearingDates: new Set(),
  loaded: false,
  loading: false,
};

let state: HolidayState = { ...initialState };

export function getHolidayState() {
  return state;
}

export function subscribeToHolidays(callback: () => void) {
  return subscribe(callback);
}

function update(partial: Partial<HolidayState>) {
  state = { ...state, ...partial };
  notify();
}

function indexHolidays(holidays: MarketHoliday[]) {
  const tradingDates = new Set<string>();
  const clearingDates = new Set<string>();
  for (const h of holidays) {
    if (h.type === "trading") tradingDates.add(h.date);
    else clearingDates.add(h.date);
  }
  return { tradingDates, clearingDates };
}

export async function loadHolidays(year?: number) {
  if (state.loading) return;
  update({ loading: true });
  try {
    const holidays = await fetchHolidays(year);
    const { tradingDates, clearingDates } = indexHolidays(holidays);
    update({ holidays, tradingDates, clearingDates, loaded: true, loading: false });
  } catch {
    update({ loading: false });
  }
}

/**
 * Calendar weekday (0 = Sunday) of a `YYYY-MM-DD` string.
 *
 * `new Date("2026-11-16")` is parsed as **UTC midnight**, so `getDay()` answers
 * for the previous day everywhere west of Greenwich — every Monday in
 * `America/New_York` read as Sunday (a "holiday") and every Saturday as Friday.
 * Build the date from its parts so the weekday is the one on the label, and use
 * noon rather than midnight so a zone whose DST transition happens at midnight
 * cannot push it into the previous day.
 */
export function calendarWeekday(dateStr: string): number {
  const [y, m, d] = dateStr.slice(0, 10).split("-").map(Number);
  if (!y || !m || !d) return Number.NaN;
  return new Date(y, m - 1, d, 12).getDay();
}

export function isTradingHoliday(dateStr: string): boolean {
  if (state.tradingDates.has(dateStr)) return true;
  const day = calendarWeekday(dateStr);
  return day === 0 || day === 6;
}

export function isMarketClosedToday(): boolean {
  if (typeof window !== "undefined" && (window as any).__E2E_MOCK_MARKET_OPEN__) return false;
  const today = dayjs().tz("Asia/Kolkata").format("YYYY-MM-DD");
  return isTradingHoliday(today);
}

export function isMarketOpenNow(now: Date = new Date()): boolean {
  if (typeof window !== "undefined" && (window as any).__E2E_MOCK_MARKET_OPEN__) return true;
  if (Number.isNaN(now.getTime())) return false;
  if (isTradingHoliday(dayjs(now).tz("Asia/Kolkata").format("YYYY-MM-DD"))) return false;
  // The 09:15–15:30 IST weekday window is marketClock's rule; only the holiday gate is ours.
  return isMarketOpenIst(now);
}

export function isClearingHoliday(dateStr: string): boolean {
  return state.clearingDates.has(dateStr);
}

export async function checkDate(dateStr: string): Promise<HolidayCheck> {
  if (isTradingHoliday(dateStr)) {
    const h = state.holidays.find((h) => h.date === dateStr);
    return {
      date: dateStr,
      is_holiday: true,
      type: "trading",
      description: h?.description ?? null,
    };
  }
  if (isClearingHoliday(dateStr)) {
    const h = state.holidays.find((h) => h.date === dateStr);
    return {
      date: dateStr,
      is_holiday: true,
      type: "clearing",
      description: h?.description ?? null,
    };
  }
  try {
    return await fetchHolidayCheck(dateStr);
  } catch {
    return { date: dateStr, is_holiday: false, type: null, description: null };
  }
}

export function resetHolidays() {
  state = { ...initialState };
  notify();
}
