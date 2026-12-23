import { createFieldSubscriber, createSubscriber } from "./createSubscriber";
import type {
  ScreenerData,
  ScreenerOption,
  ProfileMeta,
  ChangeNotification,
  NotifFilter,
  SortDirection,
} from "../types";
import { DEFAULT_AUTO_REFRESH_SECONDS } from "../config/constants";
import type { ApiError } from "../api/apiError";

export const DEFAULT_SCREENER_DATA: ScreenerData = {
  approaching: [],
  touched: [],
  last_updated: "",
  provider: "upstox",
  mode: "intraday",
  screener: "trending",
};

const SCREENER_FIELDS = [
  "data",
  "isLoading",
  "error",
  "apiError",
  "autoRefreshSeconds",
  "sortColumn",
  "sortDirection",
  "screenerOptions",
  "activeScreener",
  "profileMetaById",
  "profileFilters",
] as const;

/** Fields a screener-store consumer may subscribe to individually (see {@link subscribeToFields}). */
export type ScreenerField = (typeof SCREENER_FIELDS)[number];

// `subscribe` keeps its old meaning: a global listener fires on every notify.
// `subscribeToFields` adds the narrow channel so a consumer can ignore writes
// to fields it does not read.
const { subscribe, subscribeToFields, notify } = createFieldSubscriber<ScreenerField>();
export { subscribe, subscribeToFields };

/** Global notification without a field list, kept for callers that predate the field channel. */
export function notifySubscribers() {
  // No field information means "everything may have changed": reach the field
  // listeners as well so this stays equivalent to the pre-field-channel notify.
  notify(SCREENER_FIELDS);
}

const { subscribe: subscribeToSelection, notify: notifySelectionSubscribers } = createSubscriber();
export { subscribeToSelection };

export let data: ScreenerData = { ...DEFAULT_SCREENER_DATA };
export let isLoading = false;
export let error: string | null = null;
/** Typed detail behind `error` (code + Retry-After); null for plain failures. */
export let apiError: ApiError | null = null;

export let autoRefreshInterval: ReturnType<typeof setInterval> | null = null;
export let autoRefreshSeconds = DEFAULT_AUTO_REFRESH_SECONDS;

export let sortColumn: string | null = null;
export let sortDirection: SortDirection = "desc";

export let screenerOptions: ScreenerOption[] = [];
export let activeScreener = "52w_high";
export let profileMetaById: Record<string, ProfileMeta> = {};
export let profileFilters: Record<string, number | string> = {};

export let notifications: ChangeNotification[] = [];
export let notifSeq = 1;
export let notifPanelOpen = true;
export let notifFilter: NotifFilter = "all";

export let recentAddedSymbols: Record<string, number> = {};

export function setData(newData: ScreenerData) {
  data = newData;
  notify(["data"]);
}

export function setIsLoading(loading: boolean) {
  isLoading = loading;
  notify(["isLoading"]);
}

export function setError(err: string | null, typed: ApiError | null = null) {
  error = err;
  apiError = typed;
  // One write for the pair: a consumer that reads both must not see a stale
  // code under a fresh message (or the reverse).
  notify(["error", "apiError"]);
}

export function setAutoRefreshInterval(interval: ReturnType<typeof setInterval> | null) {
  autoRefreshInterval = interval;
}

export function setAutoRefreshSeconds(seconds: number) {
  autoRefreshSeconds = seconds;
  notify(["autoRefreshSeconds"]);
}

export function setSortColumn(column: string | null) {
  sortColumn = column;
  notify(["sortColumn"]);
}

export function setSortDirection(direction: SortDirection) {
  sortDirection = direction;
  notify(["sortDirection"]);
}

export function setScreenerOptions(options: ScreenerOption[]) {
  screenerOptions = options;
  notify(["screenerOptions"]);
}

export function setActiveScreener(screener: string) {
  activeScreener = screener;
  notify(["activeScreener"]);
}

export function setActiveProvider(provider: string) {
  data = { ...data, provider };
  notify(["data"]);
}

export function setActiveMode(mode: string) {
  data = { ...data, mode };
  notify(["data"]);
}

export function setProfileMetaById(meta: Record<string, ProfileMeta>) {
  if (profileMetaById === meta) return;
  profileMetaById = meta;
  notify(["profileMetaById"]);
}

export function setProfileFilters(filters: Record<string, number | string>) {
  profileFilters = filters;
  notify(["profileFilters"]);
}

export function addNotification(notification: ChangeNotification) {
  notifications.push(notification);
}

export function setNotifications(newNotifications: ChangeNotification[]) {
  notifications = newNotifications;
}

export function clearNotifications() {
  notifications = [];
  notifSeq = 1;
}

export function incrementNotifSeq() {
  notifSeq++;
}

export function setNotifPanelOpen(open: boolean) {
  notifPanelOpen = open;
}

export function setNotifFilter(filter: NotifFilter) {
  notifFilter = filter;
}

export function setRecentAddedSymbols(symbols: Record<string, number>) {
  recentAddedSymbols = symbols;
}

export let selectedSymbols: string[] = [];

export function toggleSymbolSelection(symbol: string) {
  const idx = selectedSymbols.indexOf(symbol);
  if (idx >= 0) {
    selectedSymbols = [...selectedSymbols.slice(0, idx), ...selectedSymbols.slice(idx + 1)];
  } else {
    selectedSymbols = [...selectedSymbols, symbol];
  }
  notifySelectionSubscribers();
}

export function setSelectedSymbols(symbols: string[]) {
  selectedSymbols = symbols;
  notifySelectionSubscribers();
}

export function clearSelectedSymbols() {
  selectedSymbols = [];
  notifySelectionSubscribers();
}
