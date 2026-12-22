import {
  Show,
  For,
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
} from "solid-js";
import { useNavigate } from "@solidjs/router";
import {
  Stack,
  Text,
  Badge,
  Group,
  Button,
  ScrollArea,
  Center,
  Skeleton,
  Switch,
  Checkbox,
  Select,
  ActionIcon,
  SegmentedControl,
} from "@/ui";
import { Portal } from "@/ui/layout/Portal";
import * as palette from "@/ui/palette";
import { containBackground } from "@/ui/overlay/backgroundContainment";
import { lockBodyScroll } from "@/ui/overlay/scrollLock";
import { IconSettings, IconX } from "../common/Icons";
import { displaySymbol } from "@/config/tvSymbols";
import { TZ_IST } from "@/config/constants";
import { formatCurrencyCompact, formatNumber, formatPercentage } from "../../utils/ui-helpers";
import { ErrorAlert } from "../common/states";
import {
  chartHrefForSymbol,
  useSymbolDock,
} from "../common/symbolDockContext";
import { useNotifierStore } from "../../state/notifierStore";
import { getStoredUser } from "../../state/auth";
import type { NotifierPrefs, NotifierSeverity as StoreSeverity } from "../../api/notifier";
import { IndexAlertsSection } from "./IndexAlertsSection";

/**
 * Wiring (V503, PLAN §3.1/§4.2): with no `events` prop the drawer is
 * store-backed — `useNotifierStore` supplies events/unread/loading/error
 * and the ack/prefs/paging actions, and its refcount owns poll start/stop
 * (first consumer polls, last unmount stops). Passing `events` keeps the
 * controlled contract for tests/storybook; explicit callbacks still win
 * over the store actions. No fetch path lives here — the store owns it.
 */
export type NotifierSeverity = "info" | "warning" | "high" | "critical";

export interface NotifierEventItem {
  id: number | string;
  /** Event type id from the catalog (PLAN §1), e.g. `pattern_breakout`.
   *  `event_type` is the V501 store/api field name; either is accepted. */
  type?: string;
  event_type?: string;
  entity_kind: string;
  entity_id: string;
  symbol?: string | null;
  sector?: string | null;
  direction?: string | null;
  severity: NotifierSeverity | string;
  title: string;
  body?: string | null;
  payload?: Record<string, unknown> | null;
  /** Raw server payload text, accepted when the store has not parsed it yet. */
  payload_json?: string | null;
  occurred_at?: string | null;
  created_at?: string | null;
  read: boolean;
}

export function notifierEventType(event: NotifierEventItem): string {
  return event.type ?? event.event_type ?? "";
}

export interface NotifierTypePref {
  type: string;
  label: string;
  enabled: boolean;
  min_severity: string;
  toast: boolean;
  telegram: boolean;
}

export interface NotificationsDrawerProps {
  opened: boolean;
  onClose: () => void;
  /** Controlled feed. Omit to run store-backed against `useNotifierStore`. */
  events?: NotifierEventItem[];
  unreadCount?: number;
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  /** Explicit ack-all (header button). */
  onMarkAllRead?: () => void;
  /** Clear one notification; wins over the store `ackOne`. Return `false`/`null` (or reject) to restore the row. */
  onClearEvent?: (id: number | string) => Promise<boolean | number | void | null> | boolean | number | void | null;
  /** Clear all visible notifications; wins over `onMarkAllRead`/store `ackAll`. Receives the max visible numeric id, if any. Return `false`/`null` (or reject) to restore rows. */
  onClearAll?: (maxId: number | undefined) => Promise<boolean | number | void | null> | boolean | number | void | null;
  /** Ack-on-view (PLAN §3.1): called once per open with the unread visible ids. */
  onAcknowledgeVisible?: (ids: Array<number | string>) => void;
  /**
   * Full routing override; when set, the built-in routing below is skipped
   * and the parent owns everything that follows — including closing the
   * drawer. The built-in paths close the drawer themselves (see `activate`).
   */
  onEventActivate?: (event: NotifierEventItem) => void;
  /** Prefs rows (from GET /catalog + /prefs). Defaults to DEFAULT_NOTIFIER_PREFS. */
  prefs?: NotifierTypePref[];
  /** Explicit-save callback (PLAN §4.3); toggles alone never call this. */
  onSavePrefs?: (prefs: NotifierTypePref[]) => void;
  /** Telegram row is enabled only when a chat id is configured (PLAN §4.3). */
  telegramConfigured?: boolean;
  /** Cursor paging (PLAN §4.2): older page exists in the store. */
  hasMore?: boolean;
  onLoadMore?: () => void;
  /** Transitional surge bridge: opens the legacy surge panel from the drawer. */
  onOpenSurgeAlerts?: () => void;
}

export type NotifierRoute =
  | { kind: "dock"; symbol: string; market?: string }
  | { kind: "navigate"; href: string };

export const NOTIFIER_TYPE_LABELS: Record<string, string> = {
  sector_turn_bullish: "Sector turn bullish",
  sector_turn_bearish: "Sector turn bearish",
  sector_velocity_spike: "Sector velocity spike",
  stock_52w_high_touch: "52W high touch",
  stock_52w_low_touch: "52W low touch",
  volume_spike_symbol: "Volume spike",
  price_move_spike: "Price move spike",
  nifty500_move_5m: "NIFTY 500 · 5m move",
  watch_price_cross: "Watch price cross",
  index_move_spike: "Index move spike",
  index_level_cross: "Index level cross",
  index_constituent_move: "Index constituent move",
  pattern_failed: "Pattern failed",
  pattern_breakout: "Pattern breakout",
  sr_level_touch: "S/R level touch",
  sr_level_break: "S/R level break",
  watch_sma_cross: "Watch SMA cross",
  price_surge_legacy: "Price surge",
};

export function notifierTypeLabel(type: string): string {
  return NOTIFIER_TYPE_LABELS[type] ?? type.replaceAll("_", " ");
}

// User-scoped watch types are exempt from per-type prefs (router §2.6.1: the
// watch rule's own severity_floor governs emission), so they never render as
// prefs toggles and never round-trip back in a saved prefs record.
export const NOTIFIER_USER_SCOPED_EXEMPT_TYPES: ReadonlySet<string> = new Set([
  "watch_price_cross",
  "watch_sma_cross",
]);

/** MVP prefs defaults from the PLAN §1 taxonomy (thresholds stay global — §2.5). */
export const DEFAULT_NOTIFIER_PREFS: NotifierTypePref[] = [
  { type: "sector_turn_bullish", label: "Sector turn bullish", enabled: true, min_severity: "warning", toast: false, telegram: false },
  { type: "sector_turn_bearish", label: "Sector turn bearish", enabled: true, min_severity: "warning", toast: false, telegram: false },
  { type: "sector_velocity_spike", label: "Sector velocity spike", enabled: true, min_severity: "info", toast: false, telegram: false },
  { type: "stock_52w_high_touch", label: "52W high touch", enabled: true, min_severity: "warning", toast: false, telegram: false },
  { type: "stock_52w_low_touch", label: "52W low touch", enabled: true, min_severity: "warning", toast: false, telegram: false },
  { type: "volume_spike_symbol", label: "Volume spike", enabled: true, min_severity: "info", toast: false, telegram: false },
  { type: "price_move_spike", label: "Price move spike", enabled: true, min_severity: "warning", toast: false, telegram: false },
  { type: "nifty500_move_5m", label: "NIFTY 500 · 5m move", enabled: true, min_severity: "info", toast: false, telegram: false },
  { type: "pattern_failed", label: "Pattern failed", enabled: true, min_severity: "high", toast: true, telegram: false },
  { type: "pattern_breakout", label: "Pattern breakout", enabled: true, min_severity: "high", toast: true, telegram: false },
  { type: "index_move_spike", label: "Index move spike", enabled: false, min_severity: "high", toast: true, telegram: false },
  { type: "sr_level_touch", label: "S/R level touch", enabled: false, min_severity: "info", toast: false, telegram: false },
  { type: "sr_level_break", label: "S/R level break", enabled: false, min_severity: "warning", toast: false, telegram: false },
  { type: "price_surge_legacy", label: "Price surge", enabled: true, min_severity: "info", toast: false, telegram: false },
];

const STORE_SEVERITIES: readonly StoreSeverity[] = ["info", "warning", "high", "critical"];

/** Store `NotifierPrefs` record → drawer rows: stored values win, catalog
 *  defaults (labels + MVP on/off) fill anything the record omits, and types
 *  the server knows beyond the MVP list still render with a derived label —
 *  except user-scoped exempt types, which never render as toggles. */
export function notifierPrefsToRows(prefs: NotifierPrefs | null): NotifierTypePref[] {
  if (!prefs) return DEFAULT_NOTIFIER_PREFS.map((pref) => ({ ...pref }));
  const rows = DEFAULT_NOTIFIER_PREFS.map((def) => {
    const stored = prefs.types[def.type];
    return stored
      ? {
          type: def.type,
          label: def.label,
          enabled: stored.enabled,
          min_severity: stored.min_severity,
          toast: stored.toast,
          telegram: stored.telegram,
        }
      : { ...def };
  });
  for (const [type, stored] of Object.entries(prefs.types)) {
    if (NOTIFIER_USER_SCOPED_EXEMPT_TYPES.has(type)) continue;
    if (!rows.some((row) => row.type === type)) {
      rows.push({
        type,
        label: notifierTypeLabel(type),
        enabled: stored.enabled,
        min_severity: stored.min_severity,
        toast: stored.toast,
        telegram: stored.telegram,
      });
    }
  }
  return rows;
}

/** Drawer rows → store record, preserving the global fields the matrix
 *  does not edit (cooldown scale + masked telegram ref, plan §2.5). */
export function notifierRowsToPrefs(
  rows: NotifierTypePref[],
  base?: NotifierPrefs | null,
): NotifierPrefs {
  const types: NotifierPrefs["types"] = {};
  for (const row of rows) {
    if (NOTIFIER_USER_SCOPED_EXEMPT_TYPES.has(row.type)) continue;
    types[row.type] = {
      enabled: row.enabled,
      min_severity: (STORE_SEVERITIES as readonly string[]).includes(row.min_severity)
        ? (row.min_severity as StoreSeverity)
        : "info",
      toast: row.toast,
      telegram: row.telegram,
    };
  }
  return {
    types,
    cooldown_scale: base?.cooldown_scale ?? 1,
    telegram_chat_ref: base?.telegram_chat_ref ?? null,
  };
}

const SEVERITY_OPTIONS = ["info", "warning", "high", "critical"].map((value) => ({
  value,
  label: value[0]!.toUpperCase() + value.slice(1),
}));

const SYMBOL_TYPES = new Set([
  "stock_52w_high_touch",
  "stock_52w_low_touch",
  "volume_spike_symbol",
  "price_move_spike",
  "nifty500_move_5m",
  "price_surge_legacy",
]);

function payloadObject(event: NotifierEventItem): Record<string, unknown> {
  if (event.payload) return event.payload;
  if (typeof event.payload_json === "string" && event.payload_json.length > 0) {
    try {
      const parsed: unknown = JSON.parse(event.payload_json);
      if (parsed && typeof parsed === "object") return parsed as Record<string, unknown>;
    } catch {
      return {};
    }
  }
  return {};
}

function payloadString(event: NotifierEventItem, key: string): string | undefined {
  const value = payloadObject(event)[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function eventSymbol(event: NotifierEventItem): string | null {
  if (event.symbol) return event.symbol;
  if (event.entity_kind === "symbol" || event.entity_kind === "index") return event.entity_id;
  if (event.entity_kind === "pattern" || event.entity_kind === "level") return event.entity_id;
  return null;
}

/**
 * Click-through routing (PLAN §4.2, verified surfaces only):
 * sector -> /screener/market?sector=<name> (the Market tab reads the param
 * and drills into that sector's stocks; /sector#overview only when no
 * sector name resolves),
 * pattern/level -> chart href with ?tf= from the payload,
 * symbol/index -> dock chart (the provider builds /chart/{sym}?market=usa
 * for US payloads). Unknown types with no routable entity return null (inert).
 */
export function resolveNotifierRoute(event: NotifierEventItem): NotifierRoute | null {
  const type = notifierEventType(event);
  const kind = event.entity_kind;
  const market = payloadString(event, "market");

  if (kind === "sector" || type.startsWith("sector_")) {
    // Sector events carry the name in the payload, the `sector` column, or
    // the entity (DB writes entity_id = sector shard name) — first hit wins.
    // Whitespace-only values fall through rather than short-circuiting: a
    // blank payload sector must not mask a real column/entity name.
    const sector = [payloadString(event, "sector"), event.sector, event.entity_id]
      .find((value): value is string => typeof value === "string" && value.trim().length > 0)
      ?.trim();
    return sector
      ? { kind: "navigate", href: `/screener/market?sector=${encodeURIComponent(sector)}` }
      : { kind: "navigate", href: "/sector#overview" };
  }

  if (kind === "pattern" || type.startsWith("pattern_") || kind === "level" || type.startsWith("sr_")) {
    const symbol = eventSymbol(event);
    if (!symbol) return null;
    const base = chartHrefForSymbol(symbol, market);
    const timeframe = payloadString(event, "timeframe") ?? payloadString(event, "tf");
    const href = timeframe
      ? `${base}${base.includes("?") ? "&" : "?"}tf=${encodeURIComponent(timeframe)}`
      : base;
    return { kind: "navigate", href };
  }

  if (kind === "index" || type.startsWith("index_")) {
    const symbol = eventSymbol(event);
    return symbol ? { kind: "dock", symbol, market } : null;
  }

  if (kind === "symbol" || SYMBOL_TYPES.has(type)) {
    const symbol = eventSymbol(event);
    return symbol ? { kind: "dock", symbol, market } : null;
  }

  return null;
}

function numericEventId(id: number | string): number | null {
  if (typeof id === "number") return Number.isFinite(id) ? id : null;
  if (id.trim() === "") return null;
  const parsed = Number(id);
  return Number.isFinite(parsed) ? parsed : null;
}

const MAX_PERSISTED_HIDDEN_IDS = 500;
const HIDDEN_STORAGE_PREFIX = "alphashri_notifier_hidden:";

// Server ack persists read state only; dismissed rows still list, so hides
// need a durable local record scoped per user.
function hiddenStorageKey(): string {
  let scope = "anon";
  try {
    const user = getStoredUser();
    if (user) scope = String(user.id ?? user.email ?? "anon");
  } catch {
    scope = "anon";
  }
  return `${HIDDEN_STORAGE_PREFIX}${scope}`;
}

function pruneHiddenIds(ids: Iterable<number | string>): Array<number | string> {
  const numeric = new Map<number, number | string>();
  const other: Array<number | string> = [];
  for (const id of ids) {
    const value = numericEventId(id);
    if (value != null) {
      if (!numeric.has(value)) numeric.set(value, id);
    } else if (!other.includes(id)) {
      other.push(id);
    }
  }
  const keptOther = other.slice(0, MAX_PERSISTED_HIDDEN_IDS);
  const sortedNumeric = [...numeric.entries()].sort((a, b) => b[0] - a[0]);
  return [
    ...sortedNumeric.slice(0, MAX_PERSISTED_HIDDEN_IDS - keptOther.length).map(([, id]) => id),
    ...keptOther,
  ];
}

function loadPersistedHidden(): { ids: Set<number | string>; watermark: number | null } {
  try {
    const raw = localStorage.getItem(hiddenStorageKey());
    if (!raw) return { ids: new Set(), watermark: null };
    const parsed = JSON.parse(raw) as { ids?: unknown; watermark?: unknown };
    const ids = new Set<number | string>(
      pruneHiddenIds(
        (Array.isArray(parsed.ids) ? parsed.ids : []).filter(
          (id): id is number | string =>
            (typeof id === "number" && Number.isFinite(id)) ||
            (typeof id === "string" && id.trim() !== ""),
        ),
      ),
    );
    const watermark =
      typeof parsed.watermark === "number" && Number.isFinite(parsed.watermark)
        ? parsed.watermark
        : null;
    return { ids, watermark };
  } catch {
    return { ids: new Set(), watermark: null };
  }
}

function savePersistedHidden(
  ids: ReadonlySet<number | string>,
  watermark: number | null,
): void {
  try {
    localStorage.setItem(
      hiddenStorageKey(),
      JSON.stringify({ ids: pruneHiddenIds(ids), watermark }),
    );
  } catch {
    // Storage full/unavailable: in-session hides still apply.
  }
}

function eventGroup(event: NotifierEventItem): string {
  const kind = event.entity_kind;
  if (["sector", "symbol", "pattern", "level", "index"].includes(kind)) return kind;
  const type = notifierEventType(event);
  if (type.startsWith("sector_")) return "sector";
  if (type.startsWith("pattern_")) return "pattern";
  if (type.startsWith("sr_")) return "level";
  if (type.startsWith("index_")) return "index";
  if (event.symbol) return "symbol";
  return "other";
}

const FILTERS: Array<{ id: string; label: string }> = [
  { id: "all", label: "All" },
  { id: "sector", label: "Sectors" },
  { id: "symbol", label: "Stocks" },
  { id: "pattern", label: "Patterns" },
  { id: "level", label: "Levels" },
  { id: "index", label: "Index" },
];

function entityLabel(event: NotifierEventItem): string {
  if (event.symbol) return displaySymbol(event.symbol);
  if (event.sector) return event.sector;
  const fallback = event.entity_id;
  return event.entity_kind === "symbol" ? displaySymbol(fallback) : fallback;
}

export interface DrawerEventGroup {
  kind: "group";
  // Display/testid label: the symbol, or the sector name for sector groups.
  // `groupKey` is the namespaced grouping key (`symbol:…`/`sector:…`) so a
  // sector and a symbol sharing a name never merge or share UI state.
  symbol: string;
  groupKey: string;
  events: NotifierEventItem[];
  latest: NotifierEventItem;
}

export interface DrawerEventSingle {
  kind: "event";
  event: NotifierEventItem;
}

export type DrawerListItem = DrawerEventGroup | DrawerEventSingle;

function eventTimeMs(event: NotifierEventItem): number {
  const raw = event.occurred_at ?? event.created_at ?? "";
  return raw ? Date.parse(raw) : Number.NaN;
}

function eventTimeOrNegInf(event: NotifierEventItem): number {
  const ms = eventTimeMs(event);
  return Number.isFinite(ms) ? ms : -Infinity;
}

function sectorNameOf(event: NotifierEventItem): string | null {
  for (const candidate of [event.entity_id, event.sector, payloadString(event, "sector")]) {
    const trimmed = candidate?.trim();
    if (trimmed) return trimmed;
  }
  return null;
}

// Symbol events (price move + volume spike) share a group per symbol and
// sector events share one per sector; every other type stays a flat row.
function drawerGroupOf(event: NotifierEventItem): { key: string; label: string } | null {
  const type = notifierEventType(event);
  if (type === "price_move_spike" || type === "volume_spike_symbol") {
    const symbol = eventSymbol(event)?.trim();
    return symbol ? { key: `symbol:${symbol.toUpperCase()}`, label: symbol } : null;
  }
  if (type === "sector_velocity_spike" || type.startsWith("sector_turn")) {
    const sector = sectorNameOf(event);
    return sector ? { key: `sector:${sector.toLowerCase()}`, label: sector } : null;
  }
  return null;
}

export function groupDrawerEvents(events: readonly NotifierEventItem[]): DrawerListItem[] {
  interface Slot {
    item: DrawerListItem;
    ms: number;
    order: number;
  }
  const slots: Slot[] = [];
  const groups = new Map<
    string,
    { slot: Slot; groupKey: string; rows: Array<{ event: NotifierEventItem; index: number }> }
  >();
  events.forEach((event, index) => {
    const grouping = drawerGroupOf(event);
    if (!grouping) {
      slots.push({ item: { kind: "event", event }, ms: eventTimeMs(event), order: index });
      return;
    }
    let group = groups.get(grouping.key);
    if (!group) {
      const slot: Slot = {
        item: { kind: "group", symbol: grouping.label, groupKey: grouping.key, events: [], latest: event },
        ms: eventTimeMs(event),
        order: index,
      };
      group = { slot, groupKey: grouping.key, rows: [] };
      groups.set(grouping.key, group);
      slots.push(slot);
    }
    group.rows.push({ event, index });
  });
  for (const group of groups.values()) {
    if (group.rows.length < 2) {
      const only = group.rows[0]!;
      const at = slots.indexOf(group.slot);
      slots[at] = { item: { kind: "event", event: only.event }, ms: eventTimeMs(only.event), order: only.index };
      continue;
    }
    const sorted = [...group.rows].sort((a, b) => {
      const am = eventTimeMs(a.event);
      const bm = eventTimeMs(b.event);
      const aMs = Number.isFinite(am) ? am : -Infinity;
      const bMs = Number.isFinite(bm) ? bm : -Infinity;
      return aMs !== bMs ? bMs - aMs : a.index - b.index;
    });
    const groupEvents = sorted.map((row) => row.event);
    const latest = groupEvents[0]!;
    group.slot.item = {
      kind: "group",
      symbol: group.groupKey.startsWith("sector:")
        ? (sectorNameOf(latest) ?? latest.entity_id)
        : (eventSymbol(latest) ?? latest.entity_id),
      groupKey: group.groupKey,
      events: groupEvents,
      latest,
    };
    group.slot.ms = eventTimeMs(latest);
    group.slot.order = sorted[0]!.index;
  }
  return [...slots]
    .sort((a, b) => {
      const aMs = Number.isFinite(a.ms) ? a.ms : -Infinity;
      const bMs = Number.isFinite(b.ms) ? b.ms : -Infinity;
      return aMs !== bMs ? bMs - aMs : a.order - b.order;
    })
    .map((slot) => slot.item);
}

function payloadText(event: NotifierEventItem, ...keys: string[]): string | undefined {
  for (const key of keys) {
    const value = payloadString(event, key);
    if (value) return value;
  }
  return undefined;
}

function payloadNumber(event: NotifierEventItem, ...keys: string[]): number | undefined {
  for (const key of keys) {
    const value = payloadString(event, key) ?? payloadObject(event)[key];
    if (typeof value === "number" && Number.isFinite(value)) return value;
    if (typeof value === "string" && value.trim() !== "") {
      const parsed = Number(value);
      if (Number.isFinite(parsed)) return parsed;
    }
  }
  return undefined;
}

function formatPriceValue(value: number): string {
  return value.toLocaleString("en-IN", { maximumFractionDigits: 2 });
}

function moneyValue(event: NotifierEventItem, value: number, signed = false): string {
  const currency = payloadString(event, "currency")?.toUpperCase() === "USD" ? "USD" : "INR";
  const body = formatCurrencyCompact(Math.abs(value), currency);
  return signed && value < 0 ? `-${body}` : body;
}

function clockLabel(event: NotifierEventItem, withSeconds = true): string {
  const raw = event.occurred_at ?? event.created_at ?? "";
  if (!raw) return "—";
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return "—";
  try {
    return new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      ...(withSeconds ? { second: "2-digit" as const } : {}),
      hourCycle: "h23",
      timeZone: TZ_IST,
    }).format(date);
  } catch {
    return "—";
  }
}

const SEVERITY_RANK: Record<string, number> = { info: 0, warning: 1, high: 2, critical: 3 };

function severityTextLabel(severity: string): string {
  const key = severity.toLowerCase();
  if (key === "warning") return "WARN";
  if (key === "info" || key === "high" || key === "critical") return key.toUpperCase();
  return severity.toUpperCase();
}

function peakSeverity(events: readonly NotifierEventItem[]): string {
  let peak = events[0]?.severity ?? "info";
  for (const event of events) {
    if ((SEVERITY_RANK[event.severity.toLowerCase()] ?? 0) > (SEVERITY_RANK[peak.toLowerCase()] ?? 0)) {
      peak = event.severity;
    }
  }
  return peak;
}

function triggerKindLabel(kind: string | undefined, fallback: string): string {
  const key = (kind ?? "").toLowerCase();
  if (key === "1m") return "1m move";
  if (key === "5m") return "5m move";
  if (key === "day") return "Day move";
  return kind ? `${kind} move` : fallback;
}

interface RowMove {
  text: string;
  tone?: "success" | "error";
}

function pctMove(value: number): RowMove {
  return { text: formatPercentage(value, 1), tone: value < 0 ? "error" : "success" };
}

function eventMove(event: NotifierEventItem): RowMove | null {
  const type = notifierEventType(event);
  const trigger = payloadNumber(event, "trigger_move_pct");
  if (trigger != null) return pctMove(trigger);
  const movePct = payloadNumber(event, "move_pct");
  if (movePct != null) return pctMove(movePct);
  if (type === "sector_velocity_spike") {
    const delta = payloadNumber(event, "delta_signed_5m");
    if (delta != null) return { text: moneyValue(event, delta, true), tone: delta < 0 ? "error" : "success" };
  }
  if (type.startsWith("sector_turn")) {
    const signed = payloadNumber(event, "signed_turnover");
    if (signed != null) return { text: moneyValue(event, signed, true), tone: signed < 0 ? "error" : "success" };
  }
  if (type === "volume_spike_symbol") {
    const relvol = payloadNumber(event, "relative_volume");
    if (relvol != null) return { text: `${relvol.toFixed(1)}x` };
  }
  if (type.startsWith("pattern_")) return null;
  if (type === "index_level_cross") {
    const level = payloadNumber(event, "level", "price");
    if (level != null) return { text: formatPriceValue(level) };
  }
  if (type.startsWith("watch_")) {
    const threshold = payloadNumber(event, "threshold", "level", "price", "close");
    if (threshold != null) return { text: formatPriceValue(threshold) };
  }
  if (type.startsWith("sr_")) {
    const level = payloadNumber(event, "level_price", "close", "far_edge");
    if (level != null) return { text: formatPriceValue(level) };
  }
  if (type.startsWith("stock_52w")) {
    const ref = payloadNumber(event, type.includes("high") ? "reference_high" : "reference_low", "close");
    if (ref != null) return { text: formatPriceValue(ref) };
  }
  if (type === "index_move_spike") {
    const change = payloadNumber(event, "change_percent", "change");
    if (change != null) return pctMove(change);
  }
  if (type === "nifty500_move_5m") {
    const change = payloadNumber(event, "change_5m");
    if (change != null) return pctMove(change);
  }
  const pct = event.title.match(/[+-]?\d+(?:\.\d+)?%/)?.[0];
  if (pct) {
    return { text: pct, tone: pct.startsWith("-") ? "error" : pct.startsWith("+") ? "success" : undefined };
  }
  const relvol = event.title.match(/\d+(?:\.\d+)?x\b/)?.[0];
  if (relvol) return { text: relvol };
  const crossed = event.title.match(/crossed (?:above |below )?([\d,]+(?:\.\d+)?)/i)?.[1];
  if (crossed) return { text: crossed };
  return null;
}

function eventMetric(event: NotifierEventItem): string {
  const type = notifierEventType(event);
  const parts: string[] = [];
  if (type === "price_move_spike" || type === "index_move_spike") {
    const label = triggerKindLabel(
      payloadString(event, "trigger_kind"),
      type === "price_move_spike" ? "Price move" : "Index move",
    );
    const movePct = payloadNumber(
      event,
      "trigger_move_pct",
      "move_pct",
      ...(type === "index_move_spike" ? ["change_percent"] : []),
    );
    const threshold = payloadNumber(event, "threshold_pct");
    if (movePct != null && threshold != null) {
      return `${label} ${formatPercentage(movePct, 1)} vs thr ${formatPercentage(threshold, 1, false)}`;
    }
    if (movePct != null) return `${label} ${formatPercentage(movePct, 1)}`;
    parts.push(label);
    if (threshold != null) parts.push(`thr ${formatPercentage(threshold, 1, false)}`);
    return parts.join(" · ");
  }
  if (type === "volume_spike_symbol") {
    const relvol = payloadNumber(event, "relative_volume");
    if (relvol != null) parts.push(`relvol ${relvol.toFixed(1)}x`);
    const avgVolume = payloadNumber(event, "avg_volume", "average_volume");
    if (avgVolume != null) parts.push(`avg ${formatNumber(avgVolume)}`);
    const traded = payloadNumber(event, "value_traded");
    if (traded != null) parts.push(`${moneyValue(event, traded)} traded`);
    const change = payloadNumber(event, "change");
    if (change != null) parts.push(`${formatPercentage(change, 2)} today`);
    if (parts.length) return parts.join(" · ");
  }
  if (type === "sector_velocity_spike") {
    const signed = payloadNumber(event, "signed_turnover");
    if (signed != null) parts.push(`signed turnover ${moneyValue(event, signed, true)}`);
    const relvol = payloadNumber(event, "turnover_relvol");
    if (relvol != null) parts.push(`turnover relvol ${relvol.toFixed(1)}x`);
    const mult = payloadNumber(event, "velocity_mult");
    if (mult != null) parts.push(`${mult.toFixed(1)}x median`);
    if (parts.length) return parts.join(" · ");
  }
  if (type.startsWith("sector_turn")) {
    const signed = payloadNumber(event, "signed_turnover");
    if (signed != null) {
      parts.push(`signed turnover ${moneyValue(event, signed, true)}`);
    } else {
      const turnover = payloadNumber(event, "turnover");
      if (turnover != null) parts.push(`turnover ${moneyValue(event, turnover)}`);
    }
    if (parts.length) return parts.join(" · ");
  }
  if (type.startsWith("watch_")) {
    const threshold = payloadNumber(event, "threshold", "level");
    if (threshold != null) {
      parts.push(`thr ${formatPriceValue(threshold)}`);
    } else {
      const sma = payloadNumber(event, "sma");
      if (sma != null) parts.push(`sma ${formatPriceValue(sma)}`);
    }
    const price = payloadNumber(event, "price", "close");
    if (price != null) parts.push(`px ${formatPriceValue(price)}`);
    const distance = payloadNumber(event, "distance_pct");
    if (distance != null) parts.push(`dist ${formatPercentage(distance, 2)}`);
    if (parts.length) return parts.join(" · ");
  }
  if (type === "index_level_cross") {
    const level = payloadNumber(event, "level", "threshold");
    if (level != null) parts.push(`level ${formatPriceValue(level)}`);
    const price = payloadNumber(event, "price");
    if (price != null) parts.push(`px ${formatPriceValue(price)}`);
    const direction = payloadText(event, "cross_direction", "direction");
    if (direction) parts.push(direction);
    if (parts.length) return parts.join(" · ");
  }
  if (type.startsWith("sr_")) {
    const level = payloadNumber(event, "level_price", "level");
    if (level != null) parts.push(`level ${formatPriceValue(level)}`);
    const px = payloadNumber(event, "close", "price");
    if (px != null) parts.push(`px ${formatPriceValue(px)}`);
    const distance = payloadNumber(event, "distance_pct");
    if (distance != null) parts.push(`dist ${formatPercentage(distance, 2)}`);
    const timeframe = payloadText(event, "timeframe", "tf");
    if (timeframe) parts.push(timeframe);
    const role = payloadText(event, "role", "kind");
    if (role) parts.push(role);
    if (parts.length) return parts.join(" · ");
  }
  if (type.startsWith("pattern_")) {
    const name = payloadText(event, "pattern_name", "pattern");
    if (name) parts.push(name);
    const pctToTrigger = payloadNumber(event, "pct_to_trigger");
    if (pctToTrigger != null) {
      parts.push(`pct_to_trigger ${formatPercentage(pctToTrigger, 2)}`);
    }
    if (
      payloadString(event, "trigger")?.toLowerCase() === "continuous_cross" ||
      payloadObject(event).continuous_cross === true
    ) {
      parts.push("continuous_cross");
    }
    const timeframe = payloadText(event, "timeframe", "tf");
    if (timeframe) parts.push(timeframe);
    const status = payloadString(event, "status");
    if (status) parts.push(status);
    if (parts.length) return parts.join(" · ");
  }
  if (type.startsWith("stock_52w")) {
    const isHigh = type.includes("high");
    const day = payloadNumber(event, isHigh ? "day_high" : "day_low");
    if (day != null) parts.push(`${isHigh ? "day high" : "day low"} ${formatPriceValue(day)}`);
    const ref = payloadNumber(event, isHigh ? "reference_high" : "reference_low");
    if (ref != null) parts.push(`${isHigh ? "ref high" : "ref low"} ${formatPriceValue(ref)}`);
    const broke = payloadObject(event).broke;
    if (broke === true || broke === "true") parts.push("broke");
    if (parts.length) return parts.join(" · ");
  }
  return "";
}

function eventDetailChips(event: NotifierEventItem): string[] {
  const chips: string[] = [];
  const add = (value: string | undefined) => {
    if (value && !chips.includes(value)) chips.push(value);
  };
  const move = eventMove(event);
  if (move) add(move.text);
  add(eventMetric(event) || undefined);
  const trigger = payloadString(event, "trigger_kind");
  if (trigger) add(triggerKindLabel(trigger, trigger));
  const thresholdPct = payloadNumber(event, "threshold_pct");
  if (thresholdPct != null) add(`thr ${formatPercentage(thresholdPct, 1, false)}`);
  const threshold = payloadNumber(event, "threshold");
  if (threshold != null) add(`thr ${formatPriceValue(threshold)}`);
  const level = payloadNumber(event, "level", "level_price");
  if (level != null) add(`level ${formatPriceValue(level)}`);
  const signedTurnover = payloadNumber(event, "signed_turnover");
  if (signedTurnover != null) add(`turnover ${moneyValue(event, signedTurnover, true)}`);
  const turnover = payloadNumber(event, "turnover");
  if (turnover != null) add(`turnover ${moneyValue(event, turnover)}`);
  const relvol = payloadNumber(event, "relative_volume", "turnover_relvol");
  if (relvol != null) add(`relvol ${relvol.toFixed(1)}x`);
  add(payloadText(event, "pattern_name", "pattern"));
  add(payloadText(event, "timeframe", "tf"));
  return chips;
}

function firstSentence(text: string): string {
  const flat = text.trim().replace(/\s+/g, " ");
  for (let i = 0; i < flat.length; i++) {
    const ch = flat[i]!;
    if ((ch === "." || ch === "!" || ch === "?") && (i === flat.length - 1 || /\s/.test(flat[i + 1]!))) {
      return flat.slice(0, i).trim();
    }
  }
  return flat;
}

function plainReason(event: NotifierEventItem): string {
  const type = notifierEventType(event);
  const fallback = () => {
    const body = event.body?.trim() ?? "";
    return firstSentence(body && body !== event.title.trim() ? body : event.title);
  };
  const moveNumber = () => {
    const value = payloadNumber(event, "trigger_move_pct", "move_pct", "change_percent");
    if (value != null) return value;
    const text = eventMove(event)?.text ?? "";
    const parsed = Number(text.replace(/[^0-9.+-]/g, ""));
    return Number.isFinite(parsed) && /[0-9]/.test(text) ? parsed : undefined;
  };

  if (type === "nifty500_move_5m") {
    const change = payloadNumber(event, "change_5m");
    if (change != null) return `NIFTY 500 · moved ${formatPercentage(change, 1)} in 5m`;
    const text = eventMove(event)?.text ?? "";
    const parsed = Number(text.replace(/[^0-9.+-]/g, ""));
    return /[0-9]/.test(text) && Number.isFinite(parsed)
      ? `NIFTY 500 · moved ${formatPercentage(parsed, 1)} in 5m`
      : fallback();
  }
  if (type === "price_move_spike" || type === "index_move_spike" || type === "price_surge_legacy") {
    const movePct = moveNumber();
    if (movePct == null) return fallback();
    const kind = payloadString(event, "trigger_kind")?.toLowerCase();
    const windowText = !kind || kind === "day" ? "today" : `in ${kind}`;
    return `${movePct < 0 ? "Down" : "Up"} ${formatPercentage(Math.abs(movePct), 1, false)} ${windowText}`;
  }
  if (type === "volume_spike_symbol") {
    const relvol = payloadNumber(event, "relative_volume");
    if (relvol != null) return `Volume spike ${relvol.toFixed(1)}×`;
    const text = eventMove(event)?.text ?? "";
    const parsed = Number(text.replace(/[^0-9.]/g, ""));
    return /[0-9]/.test(text) && Number.isFinite(parsed) ? `Volume spike ${parsed.toFixed(1)}×` : "Volume spike";
  }
  if (type === "stock_52w_high_touch") return "Hit 52-week high";
  if (type === "stock_52w_low_touch") return "Hit 52-week low";
  if (type === "sector_velocity_spike") return `Sector surge · ${sectorNameOf(event) ?? entityLabel(event)}`;
  if (type.startsWith("sector_turn")) {
    const sector = sectorNameOf(event) ?? entityLabel(event);
    if (type === "sector_turn_bullish") return `Turned bullish · ${sector}`;
    if (type === "sector_turn_bearish") return `Turned bearish · ${sector}`;
    const dir = (event.direction ?? payloadString(event, "direction") ?? "").toLowerCase();
    if (dir.includes("bear") || dir.includes("down") || dir.includes("neg")) return `Turned bearish · ${sector}`;
    if (dir.includes("bull") || dir.includes("up") || dir.includes("pos")) return `Turned bullish · ${sector}`;
    return `Sector turn · ${sector}`;
  }
  if (type.startsWith("pattern_")) {
    const name = payloadText(event, "pattern_name", "pattern");
    const outcome = type.includes("failed") ? "failed" : type.includes("breakout") ? "breakout" : undefined;
    if (name && outcome) return `${name} ${outcome}`;
    if (outcome) return `Pattern ${outcome}`;
    return name ?? fallback();
  }
  if (type.startsWith("sr_")) {
    const role = payloadText(event, "role");
    const hay = `${role ?? ""} ${payloadText(event, "kind") ?? ""}`.toLowerCase();
    const side = hay.includes("resistance") || /(^|\s)r\d/.test(hay) || hay.includes("pdh") || hay.includes("52w_high")
      ? "resistance"
      : hay.includes("support") || /(^|\s)s\d/.test(hay) || hay.includes("pdl") || hay.includes("52w_low")
        ? "support"
        : (role ?? "level");
    return type.includes("break") ? `Broke ${side}` : `At ${side} level`;
  }
  if (type === "index_level_cross") {
    const level = payloadNumber(event, "level", "threshold", "price");
    if (level == null) return fallback();
    const dir = (payloadText(event, "cross_direction", "direction") ?? "").toLowerCase();
    const below = dir.includes("below") || dir.includes("down") || dir.includes("bear");
    return `${entityLabel(event)} crossed ${below ? "below " : ""}${formatPriceValue(level)}`;
  }
  if (type.startsWith("watch_")) {
    if (type === "watch_sma_cross") {
      const sma = payloadNumber(event, "sma");
      return sma != null ? `Your alert · crossed SMA ${formatPriceValue(sma)}` : "Your alert";
    }
    const threshold = payloadNumber(event, "threshold", "level");
    if (threshold == null) return "Your alert";
    const market = payloadString(event, "market")?.toLowerCase();
    const symbol = payloadString(event, "currency")?.toUpperCase() === "USD" || market === "usa" || market === "us" ? "$" : "₹";
    const dir = (payloadText(event, "cross_direction", "direction") ?? "").toLowerCase();
    const below = dir.includes("below") || dir.includes("down") || dir.includes("bear");
    return `Your alert · price crossed ${below ? "below " : ""}${symbol}${formatPriceValue(threshold)}`;
  }
  return fallback();
}

// Same tab-sequence rules as the Modal focus cycle: `tabindex="-1"`,
// disabled and hidden controls are reachable programmatically, not by Tab.
const DRAWER_FOCUSABLE_SELECTOR = [
  "a[href]",
  "area[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "iframe",
  "object",
  "embed",
  "audio[controls]",
  "video[controls]",
  "summary",
  "[contenteditable]:not([contenteditable='false'])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

function focusablesInDrawer(root: HTMLElement | undefined): HTMLElement[] {
  if (!root) return [];
  return Array.from(root.querySelectorAll<HTMLElement>(DRAWER_FOCUSABLE_SELECTOR)).filter((el) => {
    if (el.getAttribute("tabindex") === "-1" || el.hasAttribute("disabled")) return false;
    if (el.hasAttribute("hidden") || el.getAttribute("aria-hidden") === "true") return false;
    if (el.closest("[inert]")) return false;
    const computed = window.getComputedStyle(el);
    return computed.display !== "none" && computed.visibility !== "hidden";
  });
}

export function NotificationsDrawer(props: NotificationsDrawerProps) {
  const navigate = useNavigate();
  const dock = useSymbolDock();
  // Always resolve the handle: the store refcounts poll start/stop per
  // consumer, and controlled callers simply never read its fields.
  const notifier = useNotifierStore();
  const storeMode = () => props.events === undefined;

  const [filter, setFilter] = createSignal("all");
  const [showPrefs, setShowPrefs] = createSignal(false);
  const [draftPrefs, setDraftPrefs] = createSignal<NotifierTypePref[]>([]);
  const [seededFrom, setSeededFrom] = createSignal("");
  const [prefsRequested, setPrefsRequested] = createSignal(false);
  // Hides are optimistic, then persisted per user: the store keeps acked
  // rows in `events`, so dismissed ids + the clear-all watermark must
  // survive reloads or polled rows resurrect. Newer arrivals still show.
  const persistedHidden = loadPersistedHidden();
  const [dismissedIds, setDismissedIds] = createSignal<ReadonlySet<number | string>>(
    persistedHidden.ids,
  );
  const [clearedWatermark, setClearedWatermark] = createSignal<number | null>(
    persistedHidden.watermark,
  );
  const persistHidden = (ids: ReadonlySet<number | string>, watermark: number | null) =>
    savePersistedHidden(ids, watermark);
  const [groupMode, setGroupMode] = createSignal<"symbol" | "chronological">("symbol");
  const [expandedGroups, setExpandedGroups] = createSignal<ReadonlySet<string>>(new Set());
  const [expandedIds, setExpandedIds] = createSignal<ReadonlySet<number | string>>(new Set());

  const allEvents = () => props.events ?? notifier.store.events;
  const isLoading = () => props.loading ?? (storeMode() ? notifier.store.loading : false);
  const errorMessage = () => props.error ?? (storeMode() ? notifier.store.error : null);
  // Filter here (not only in seedDraft, which consumes this) so the draft
  // seeded from controlled `props.prefs` never contains exempt rows and the
  // prefsDirty comparison stays coherent against the same filtered source.
  const sourcePrefs = () =>
    (props.prefs ??
      (storeMode() ? notifierPrefsToRows(notifier.store.prefs) : DEFAULT_NOTIFIER_PREFS)).filter(
      (pref) => !NOTIFIER_USER_SCOPED_EXEMPT_TYPES.has(pref.type),
    );
  const unread = () =>
    props.unreadCount ??
    (storeMode()
      ? notifier.store.unreadCount
      : allEvents().filter((event) => !event.read).length);
  const telegramConfigured = () =>
    props.telegramConfigured ??
    (storeMode() ? notifier.store.prefs?.telegram_chat_ref != null : false);
  const hasMore = () =>
    props.hasMore ?? (storeMode() ? notifier.store.cursor != null : false);

  const seedDraft = () => {
    const rows = sourcePrefs().map((pref) => ({ ...pref }));
    setDraftPrefs(rows);
    setSeededFrom(JSON.stringify(rows));
  };

  // Ack-on-view (PLAN §3.1): opening marks the visible unread ids read, once
  // per open - and again only when newer unread rows land while it stays open
  // (the catch-up poll is issued after the ack, so the first pass usually sees
  // an empty store). Store-backed via one ackAll bounded by the newest visible
  // id (plan §2.4 read-all). The explicit Mark-all button covers the rest.
  let ackedThroughId: number | null = null;
  createEffect(
    on(
      () => props.opened,
      (opened, wasOpened) => {
        if (!opened || wasOpened === true) return;
        ackedThroughId = null;
        seedDraft();
        setShowPrefs(false);
      },
    ),
  );
  createEffect(() => {
    if (!props.opened) return;
    const unreadIds = allEvents().filter((event) => !event.read).map((event) => event.id);
    if (unreadIds.length === 0) return;
    const numeric = unreadIds.filter(
      (id): id is number => typeof id === "number" && Number.isFinite(id),
    );
    const newest = numeric.length > 0 ? Math.max(...numeric) : null;
    // Already acked these rows: the post-ack republish (now read) arrives with
    // the same bound, so this guard stops the ack/poll feedback loop.
    if (newest !== null && newest === ackedThroughId) return;
    if (props.onAcknowledgeVisible) {
      props.onAcknowledgeVisible(unreadIds);
      if (newest !== null) ackedThroughId = newest;
      return;
    }
    if (!storeMode() || newest === null) return;
    ackedThroughId = newest;
    // Ack first, refresh second: a refresh issued before the ack commits can
    // resolve afterwards and re-publish the pre-ack rows and count,
    // resurrecting the badge until the next 15 s poll.
    void notifier.ackAll(newest).finally(() => void notifier.pollOnce());
  });

  // Prefs load lazily on first gear-open (store-backed); an untouched draft
  // reseeds when the loaded record lands so defaults never shadow saved prefs.
  createEffect(
    on(showPrefs, (open) => {
      if (!open) return;
      if (draftPrefs().length === 0) seedDraft();
      if (storeMode() && notifier.store.prefs == null && !prefsRequested()) {
        setPrefsRequested(true);
        void notifier.loadPrefs();
      }
    }),
  );
  createEffect(
    on(
      () => notifier.store.prefs,
      (prefs) => {
        if (!storeMode() || prefs == null || !showPrefs()) return;
        if (JSON.stringify(draftPrefs()) === seededFrom()) seedDraft();
      },
    ),
  );

  const filteredEvents = createMemo(() => {
    const active = filter();
    const dismissed = dismissedIds();
    const watermark = clearedWatermark();
    const base =
      active === "all"
        ? allEvents()
        : allEvents().filter((event) => eventGroup(event) === active);
    return base.filter((event) => {
      if (dismissed.has(event.id)) return false;
      if (watermark == null) return true;
      const numeric = numericEventId(event.id);
      return !(numeric != null && numeric <= watermark);
    });
  });

  const groupedItems = createMemo<DrawerListItem[]>(() => {
    if (groupMode() === "symbol") return groupDrawerEvents(filteredEvents());
    return filteredEvents()
      .map((event, index) => ({ event, index }))
      .sort((a, b) => {
        const aMs = eventTimeOrNegInf(a.event);
        const bMs = eventTimeOrNegInf(b.event);
        return aMs !== bMs ? bMs - aMs : a.index - b.index;
      })
      .map(({ event }) => ({ kind: "event" as const, event }));
  });

  // Ack-on-view zeroes unread on open, so gate on visible rows, not unread.
  const showClearAll = createMemo(() => {
    const dismissed = dismissedIds();
    const watermark = clearedWatermark();
    return allEvents().some((event) => {
      if (dismissed.has(event.id)) return false;
      if (watermark == null) return true;
      const numeric = numericEventId(event.id);
      return numeric == null || numeric > watermark;
    });
  });

  const prefsDirty = createMemo(
    () => JSON.stringify(draftPrefs()) !== JSON.stringify(sourcePrefs()),
  );

  const updateDraft = (type: string, patch: Partial<NotifierTypePref>) => {
    setDraftPrefs((prev) =>
      prev.map((pref) => (pref.type === type ? { ...pref, ...patch } : pref)),
    );
  };

  const activate = (event: NotifierEventItem) => {
    if (props.onEventActivate) {
      // Controlled parent owns routing AND closing — never auto-close here.
      props.onEventActivate(event);
      return;
    }
    // Per-item ack on click-through (store-backed; server ack is idempotent
    // so racing the ack-on-view above is safe).
    if (storeMode() && typeof event.id === "number") void notifier.ackOne(event.id);
    const route = resolveNotifierRoute(event);
    if (!route) return;
    // Close first: the drawer is a z-1300 slide-over, so a dock opened (or a
    // navigation issued) underneath it reads as dead. The guard keeps
    // callers that never wire onClose (stories/tests) inert-safe.
    props.onClose?.();
    if (route.kind === "dock") dock.open(route.symbol, "chart", route.market);
    else navigate(route.href);
  };

  const retry = () => {
    if (props.onRetry) props.onRetry();
    else if (storeMode()) void notifier.pollOnce();
  };
  const markAllRead = () => {
    if (props.onMarkAllRead) props.onMarkAllRead();
    else if (storeMode()) void notifier.ackAll();
  };
  // Store ackOne resolves `false` and ackAll `null` on failure; explicit
  // callbacks follow the same convention (void/number = success).
  const ackFailed = (result: unknown) => result === false || result === null;
  const dismissEvent = async (event: NotifierEventItem) => {
    const id = event.id;
    if (!dismissedIds().has(id)) {
      const next = new Set([...dismissedIds(), id]);
      setDismissedIds(next);
      persistHidden(next, clearedWatermark());
    }
    try {
      let result: unknown;
      if (props.onClearEvent) {
        result = await props.onClearEvent(id);
      } else {
        const numeric = numericEventId(id);
        result = numeric != null ? await notifier.ackOne(numeric) : true;
      }
      if (ackFailed(result)) throw new Error("Failed to clear notification");
    } catch {
      const next = new Set([...dismissedIds()].filter((candidate) => candidate !== id));
      setDismissedIds(next);
      persistHidden(next, clearedWatermark());
    }
  };
  // Group ids need not be contiguous, so dismiss is one ack per id (allSettled);
  // only failed ids roll back — succeeded acks stay dismissed.
  const dismissGroupEvents = async (events: readonly NotifierEventItem[]) => {
    const prevDismissed = dismissedIds();
    const prevWatermark = clearedWatermark();
    const addedIds = new Set(
      events.map((event) => event.id).filter((id) => !prevDismissed.has(id)),
    );
    const optimisticDismissed = new Set([...prevDismissed, ...events.map((event) => event.id)]);
    setDismissedIds(optimisticDismissed);
    persistHidden(optimisticDismissed, prevWatermark);
    const results = await Promise.allSettled(
      events.map(async (event) => {
        if (props.onClearEvent) return props.onClearEvent(event.id);
        const numeric = numericEventId(event.id);
        return numeric != null ? notifier.ackOne(numeric) : true;
      }),
    );
    const failedIds = new Set<number | string>();
    results.forEach((result, index) => {
      if (result.status === "rejected" || ackFailed(result.value)) {
        const id = events[index]!.id;
        if (addedIds.has(id)) failedIds.add(id);
      }
    });
    if (failedIds.size > 0) {
      const next = new Set([...dismissedIds()].filter((id) => !failedIds.has(id)));
      setDismissedIds(next);
      setClearedWatermark(prevWatermark);
      persistHidden(next, prevWatermark);
    }
  };
  const toggleExpanded = (id: number | string) => {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const toggleGroup = (groupKey: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(groupKey)) next.delete(groupKey);
      else next.add(groupKey);
      return next;
    });
  };
  const clearAllEvents = async () => {
    const current = allEvents();
    const numericIds = current
      .map((event) => numericEventId(event.id))
      .filter((value): value is number => value != null);
    const maxId = numericIds.length > 0 ? Math.max(...numericIds) : undefined;
    const prevDismissed = dismissedIds();
    const prevWatermark = clearedWatermark();
    const addedIds = new Set(
      current.map((event) => event.id).filter((id) => !prevDismissed.has(id)),
    );
    const optimisticDismissed = new Set([...prevDismissed, ...current.map((event) => event.id)]);
    const nextWatermark =
      maxId != null ? (prevWatermark == null || maxId > prevWatermark ? maxId : prevWatermark) : prevWatermark;
    setDismissedIds(optimisticDismissed);
    if (maxId != null) {
      setClearedWatermark(nextWatermark);
    }
    persistHidden(optimisticDismissed, nextWatermark);
    try {
      let result: unknown;
      if (props.onClearAll) {
        result = await props.onClearAll(maxId);
      } else if (props.onMarkAllRead) {
        result = await props.onMarkAllRead();
      } else {
        result = maxId != null ? await notifier.ackAll(maxId) : await notifier.ackAll();
      }
      if (ackFailed(result)) throw new Error("Failed to clear notifications");
    } catch {
      const next = new Set([...dismissedIds()].filter((id) => !addedIds.has(id)));
      setDismissedIds(next);
      setClearedWatermark(prevWatermark);
      persistHidden(next, prevWatermark);
    }
  };
  const loadMore = () => {
    if (props.onLoadMore) props.onLoadMore();
    else if (storeMode()) void notifier.loadMore();
  };
  const savePrefs = () => {
    if (props.onSavePrefs) {
      props.onSavePrefs(draftPrefs().map((pref) => ({ ...pref })));
    } else if (storeMode()) {
      void notifier.savePrefs(notifierRowsToPrefs(draftPrefs(), notifier.store.prefs));
    }
  };

  const hasPrefsUi = () =>
    storeMode() || props.prefs !== undefined || props.onSavePrefs !== undefined;
  const isLoadingEmpty = () => isLoading() && allEvents().length === 0;

  // Slide-over chrome (V852): docked right instead of a centred Modal, but
  // the keyboard/focus contract stays the Modal one — the dialog itself
  // takes initial focus (never the close button), Tab cycles inside, an
  // open popup owns Escape first, and the opener is restored on close.
  const [entered, setEntered] = createSignal(false);
  let wrapperEl: HTMLDivElement | undefined;
  let panelEl: HTMLDivElement | undefined;

  const escapeBelongsToPopup = () => {
    const active = document.activeElement as HTMLElement | null;
    if (active?.getAttribute("role") === "combobox" && active.getAttribute("aria-expanded") === "true") {
      return true;
    }
    if (active?.closest('[role="listbox"],[role="menu"]')) return true;
    if (panelEl?.querySelector('[role="combobox"][aria-expanded="true"]')) return true;
    return Boolean(panelEl?.querySelector('[role="menu"]'));
  };

  createEffect(() => {
    if (!props.opened) {
      setEntered(false);
      return;
    }
    const previous = document.activeElement as HTMLElement | null;
    // Resolved in the frame callback: the Portal subtree (and its refs)
    // flushes after this effect runs.
    let releaseBackground: (() => void) | undefined;
    const frame = window.requestAnimationFrame(() => {
      setEntered(true);
      panelEl?.focus();
      releaseBackground = wrapperEl ? containBackground(wrapperEl) : undefined;
    });
    const onDocKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !escapeBelongsToPopup()) {
        props.onClose();
        return;
      }
      if (e.key !== "Tab" || e.altKey || e.ctrlKey || e.metaKey) return;
      const focusables = focusablesInDrawer(panelEl);
      if (focusables.length === 0) {
        e.preventDefault();
        panelEl?.focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (active === last && !e.shiftKey) {
        e.preventDefault();
        first.focus();
      } else if (active === first && e.shiftKey) {
        e.preventDefault();
        last.focus();
      } else if (active == null || !focusables.includes(active)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    };
    document.addEventListener("keydown", onDocKey, true);
    const releaseScroll = lockBodyScroll();
    onCleanup(() => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener("keydown", onDocKey, true);
      releaseScroll();
      // Restore the background before focusing the opener: it may have been
      // inert while this drawer was on top.
      releaseBackground?.();
      if (previous?.isConnected) previous.focus();
    });
  });

  const openLabel = (route: NotifierRoute) =>
    route.kind === "dock"
      ? "Open chart"
      : route.href.startsWith("/screener/market?sector=") || route.href.startsWith("/sector")
        ? "View sector"
        : "Open";

  const eventDetail = (event: NotifierEventItem) => {
    const route = resolveNotifierRoute(event);
    const body = event.body?.trim();
    const chips = eventDetailChips(event);
    return (
      <div data-testid={`notifier-row-detail-${event.id}`} className="border-t border-fin-border px-3 py-2">
        <Show when={body}>
          <Text size="sm" className="whitespace-pre-wrap">
            {body}
          </Text>
        </Show>
        <Show when={chips.length > 0}>
          <div className="mt-1 flex flex-wrap gap-1">
            <For each={chips}>
              {(chip) => (
                <span className="border border-fin-border px-1">
                  <Text size="xs" c="secondary" className="font-mono tabular-nums">
                    {chip}
                  </Text>
                </span>
              )}
            </For>
          </div>
        </Show>
        <Show when={route}>
          {(activeRoute) => (
            <div className="mt-2">
              <Button
                variant="filled"
                size="xs"
                onClick={() => activate(event)}
                data-testid={`notifier-row-open-${event.id}`}
              >
                {openLabel(activeRoute())}
              </Button>
            </div>
          )}
        </Show>
      </div>
    );
  };

  const SEVERITY_TICK: Record<string, string> = {
    info: "bg-fin-info",
    warning: "bg-fin-warning",
    high: "bg-fin-negative",
    critical: "bg-fin-negative",
  };

  const rowBody = (event: NotifierEventItem) => {
    const move = eventMove(event);
    const line2 = plainReason(event);
    return (
      <div className="flex items-stretch">
        <span
          aria-hidden="true"
          data-testid={`notifier-row-dot-${event.id}`}
          className={`w-[2px] shrink-0 ${event.read ? "bg-transparent" : (SEVERITY_TICK[event.severity.toLowerCase()] ?? "bg-fin-primary")}`}
        />
        <div className="min-w-0 flex-1 py-2 pl-2 pr-7">
          <Group justify="space-between" align="center" gap="sm">
            <Group align="center" gap="xs" className="min-w-0">
              <Show when={!event.read}>
                <span className="sr-only">Unread</span>
              </Show>
              <Text size="sm" fw={700} truncate title={entityLabel(event)} className="min-w-0 font-mono">
                {entityLabel(event)}
              </Text>
            </Group>
            <Group align="center" gap="sm" className="shrink-0">
              <Text
                size="lg"
                fw={700}
                c={move ? move.tone : "secondary"}
                className="shrink-0 font-mono tabular-nums"
                data-testid={`notifier-row-move-${event.id}`}
              >
                {move?.text ?? "—"}
              </Text>
              <Text
                size="xs"
                c="secondary"
                className="shrink-0 font-mono tabular-nums"
                data-testid={`notifier-row-time-${event.id}`}
              >
                {clockLabel(event, false)}
              </Text>
            </Group>
          </Group>
          <Text
            size="xs"
            c="secondary"
            truncate
            title={line2}
            className="mt-1 block min-w-0 font-mono tabular-nums"
            data-testid={`notifier-row-line2-${event.id}`}
          >
            {line2}
          </Text>
        </div>
      </div>
    );
  };

  const eventRow = (event: NotifierEventItem) => {
    const body = rowBody(event);
    return (
      <li
        data-testid={`notifier-row-${event.id}`}
        data-unread={event.read ? "false" : "true"}
        className={
          event.read
            ? "relative mb-1 overflow-hidden border border-fin-border bg-fin-surface rounded-fin"
            : "relative mb-1 overflow-hidden border border-fin-border bg-fin-surface-alt rounded-fin"
        }
      >
        <button
          type="button"
          onClick={() => toggleExpanded(event.id)}
          aria-expanded={expandedIds().has(event.id)}
          aria-label={`${event.title}. ${severityTextLabel(event.severity)}. ${notifierTypeLabel(notifierEventType(event))}. Details`}
          data-testid={`notifier-row-action-${event.id}`}
          className="w-full cursor-pointer border-0 bg-transparent p-0 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--color-fin-primary)]"
        >
          {body}
        </button>
        <Show when={expandedIds().has(event.id)}>{eventDetail(event)}</Show>
        {/* Sibling of the row-action button (never nested in it): the ✕ keeps
            its row padding clear via pr-7 in rowBody; stopPropagation keeps a
            click here from expanding the row. */}
        <ActionIcon
          variant="subtle"
          size="xs"
          aria-label="Clear notification"
          onClick={(clickEvent) => {
            clickEvent.stopPropagation();
            void dismissEvent(event);
          }}
          data-testid={`notifier-clear-${event.id}`}
          className="absolute right-1 top-1 z-10"
        >
          ✕
        </ActionIcon>
      </li>
    );
  };

  const groupMiniRow = (event: NotifierEventItem, groupTestKey: string) => {
    const move = eventMove(event);
    const line2 = plainReason(event);
    const content = (
      <>
        <Text
          size="xs"
          c="secondary"
          truncate
          title={line2}
          className="min-w-0 flex-1"
          data-testid={`notifier-group-row-line2-${event.id}`}
        >
          {line2}
        </Text>
        <Text
          size="xs"
          fw={600}
          c={move?.tone ?? "secondary"}
          className="shrink-0 font-mono tabular-nums"
        >
          {move?.text ?? "—"}
        </Text>
        <Text size="xs" c="secondary" className="shrink-0 font-mono tabular-nums">
          {clockLabel(event, false)}
        </Text>
      </>
    );
    return (
      <div>
        <button
          type="button"
          onClick={() => toggleExpanded(event.id)}
          aria-expanded={expandedIds().has(event.id)}
          aria-label={`${entityLabel(event)}. ${severityTextLabel(event.severity)}. ${event.title}. Details`}
          data-testid={`notifier-group-row-${groupTestKey}-${event.id}`}
          className="flex w-full items-center gap-1 border-0 bg-transparent px-1 py-1 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--color-fin-primary)]"
        >
          {content}
        </button>
        <Show when={expandedIds().has(event.id)}>{eventDetail(event)}</Show>
      </div>
    );
  };

  const groupBody = (group: DrawerEventGroup) => {
    const peak = peakSeverity(group.events);
    const latestMove = eventMove(group.latest);
    const isSectorGroup = group.groupKey.startsWith("sector:");
    const groupTestKey = isSectorGroup ? `sector-${group.symbol}` : group.symbol;
    const headerText = latestMove?.text ?? "—";
    const anyUnread = group.events.some((event) => !event.read);
    const expanded = () => expandedGroups().has(group.groupKey);
    const visible = () => (expanded() ? group.events : group.events.slice(0, 3));
    const hiddenCount = group.events.length - 3;
    return (
      <li
        data-testid={`notifier-group-${groupTestKey}`}
        data-unread={anyUnread ? "true" : "false"}
        className="relative mb-1 overflow-hidden border border-fin-border bg-fin-surface-alt rounded-fin"
      >
        <div className="flex items-stretch">
          <span
            role="img"
            aria-label={`Severity ${severityTextLabel(peak)}`}
            data-testid={`notifier-group-dot-${groupTestKey}`}
            className={`w-[2px] shrink-0 ${anyUnread ? (SEVERITY_TICK[peak.toLowerCase()] ?? "bg-fin-primary") : "bg-transparent"}`}
          />
          <div className="min-w-0 flex-1 py-2 pl-2 pr-7">
            <Group justify="space-between" align="center" gap="sm">
              <Group align="center" gap="xs" className="min-w-0">
                <Text size="sm" fw={700} truncate title={entityLabel(group.latest)} className="min-w-0 font-mono">
                  {entityLabel(group.latest)}
                </Text>
                <Badge size="xs" variant="light" color="secondary" data-testid={`notifier-group-count-${groupTestKey}`}>
                  {group.events.length} alerts
                </Badge>
              </Group>
              <Text
                size="lg"
                fw={700}
                c={latestMove?.tone ?? "secondary"}
                className="shrink-0 font-mono tabular-nums"
                data-testid={`notifier-group-move-${groupTestKey}`}
              >
                {headerText}
              </Text>
            </Group>
            <div className="mt-1 border-t border-fin-border">
              <For each={visible()}>{(event) => groupMiniRow(event, groupTestKey)}</For>
            </div>
            <Show when={hiddenCount > 0}>
              <button
                type="button"
                aria-expanded={expanded()}
                onClick={() => toggleGroup(group.groupKey)}
                data-testid={`notifier-group-toggle-${groupTestKey}`}
                className="mt-1 w-full cursor-pointer border-0 bg-transparent p-0 text-left text-fin-text-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--color-fin-primary)]"
              >
                <Text size="xs" c="secondary">
                  {expanded() ? "Show fewer" : `+${hiddenCount} earlier`}
                </Text>
              </button>
            </Show>
          </div>
        </div>
        <ActionIcon
          variant="subtle"
          size="xs"
          aria-label="Clear notification group"
          onClick={(clickEvent) => {
            clickEvent.stopPropagation();
            void dismissGroupEvents(group.events);
          }}
          data-testid={`notifier-group-clear-${groupTestKey}`}
          className="absolute right-1 top-1 z-10"
        >
          ✕
        </ActionIcon>
      </li>
    );
  };

  const drawerTitle = () => `Notifications${unread() > 0 ? ` (${unread()})` : ""}`;

  return (
    <Show when={props.opened}>
      <Portal>
        <div
          ref={(el) => (wrapperEl = el)}
          data-testid="notifier-drawer"
          className="fixed inset-0 z-[1300]"
        >
          <div
            ref={(el) => (panelEl = el)}
            data-testid="notifier-drawer-panel"
            role="dialog"
            aria-modal="true"
            aria-label={drawerTitle()}
            tabIndex={-1}
            className="fixed right-0 top-0 z-10 flex h-dvh w-[min(420px,94vw)] flex-col border-l border-fin-border bg-fin-surface transition-transform duration-[var(--motion-duration-base)] ease-[var(--motion-easing-standard)] motion-reduce:transition-none"
            style={{
              transform: entered() ? "translateX(0)" : "translateX(100%)",
              "box-shadow": palette.ELEVATION_DRAWER,
            }}
          >
            <div className="sticky top-0 z-10 shrink-0 border-b border-fin-border bg-fin-surface px-3 py-2">
              <Group justify="space-between" align="center" gap="xs">
                <Text size="sm" fw={600}>
                  {drawerTitle()}
                </Text>
                <ActionIcon
                  variant="subtle"
                  size="sm"
                  aria-label="Close notifications"
                  onClick={() => props.onClose()}
                  data-testid="notifier-drawer-close"
                >
                  <IconX size={16} />
                </ActionIcon>
              </Group>
              <Group justify="space-between" align="center" gap="xs">
                <Group align="center" gap="xs">
                  <Show when={props.onMarkAllRead || storeMode()}>
                    <Button
                      variant="subtle"
                      size="xs"
                      disabled={unread() === 0}
                      onClick={markAllRead}
                      data-testid="notifier-mark-all-read"
                    >
                      Mark all read
                    </Button>
                  </Show>
                  <Show when={showClearAll()}>
                    <Button
                      variant="subtle"
                      size="xs"
                      onClick={() => void clearAllEvents()}
                      data-testid="notifier-clear-all"
                    >
                      Clear all
                    </Button>
                  </Show>
                  <Show when={props.onOpenSurgeAlerts}>
                    <Button
                      variant="subtle"
                      size="xs"
                      onClick={() => props.onOpenSurgeAlerts?.()}
                      data-testid="notifier-open-surge-alerts"
                    >
                      Price surge alerts
                    </Button>
                  </Show>
                </Group>
                <Show when={hasPrefsUi()}>
                  <ActionIcon
                    variant="subtle"
                    size="sm"
                    aria-label="Notification preferences"
                    aria-expanded={showPrefs()}
                    onClick={() => setShowPrefs((value) => !value)}
                    data-testid="notifier-prefs-toggle"
                  >
                    <IconSettings size={16} />
                  </ActionIcon>
                </Show>
              </Group>
              <div className="mt-2">
                <SegmentedControl
                  size="xs"
                  fullWidth
                  value={groupMode()}
                  onChange={(value) =>
                    setGroupMode(value === "chronological" ? "chronological" : "symbol")
                  }
                  aria-label="Group notifications"
                  data-testid="notifier-group-mode"
                  data={[
                    { value: "symbol", label: "By symbol" },
                    { value: "chronological", label: "Chronological" },
                  ]}
                />
              </div>
            </div>
            <Stack gap="xs" className="min-h-0 flex-1 px-3 pb-3 pt-2">

        <Show when={showPrefs() && hasPrefsUi()}>
          <Stack gap="xs" className="flex-1 min-h-0">
            <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
            <ScrollArea
              className="min-h-0 min-w-0 flex-1"
              data-testid="notifier-prefs-scroll"
            >
            <div data-testid="notifier-prefs" className="px-3 pb-3 [&>div:last-child]:border-b-0">
              <For each={draftPrefs()}>
                {(pref) => (
                  <div className="border-b border-fin-border py-2">
                    <Stack gap="xs">
                      <Group justify="space-between" align="center" gap="sm">
                        <Text size="sm" fw={600} truncate title={pref.label} className="min-w-0">
                          {pref.label}
                        </Text>
                        <Switch
                          className="shrink-0"
                          label={pref.enabled ? "Enabled" : "Disabled"}
                          size="sm"
                          checked={pref.enabled}
                          onChange={(value) => updateDraft(pref.type, { enabled: value })}
                          data-testid={`notifier-pref-enabled-${pref.type}`}
                        />
                      </Group>
                      <Group align="center" gap="sm">
                        <Select
                          w={144}
                          size="sm"
                          aria-label={`Minimum severity for ${pref.label}`}
                          value={pref.min_severity}
                          data={SEVERITY_OPTIONS}
                          onChange={(value) =>
                            value &&
                            updateDraft(pref.type, {
                              min_severity: value,
                              // Toast is only offered at a high/critical floor (§4.3).
                              toast:
                                value === "high" || value === "critical" ? pref.toast : false,
                            })
                          }
                          data-testid={`notifier-pref-min-severity-${pref.type}`}
                        />
                        <Checkbox
                          label="Toast"
                          size="sm"
                          checked={pref.toast}
                          disabled={pref.min_severity !== "high" && pref.min_severity !== "critical"}
                          onChange={(value) => updateDraft(pref.type, { toast: value })}
                          data-testid={`notifier-pref-toast-${pref.type}`}
                        />
                        <Checkbox
                          label="Telegram"
                          size="sm"
                          checked={pref.telegram}
                          disabled={!telegramConfigured()}
                          onChange={(value) => updateDraft(pref.type, { telegram: value })}
                          data-testid={`notifier-pref-telegram-${pref.type}`}
                        />
                      </Group>
                    </Stack>
                  </div>
                )}
              </For>
              {/* Index alert rules are server-backed, so the controlled
                  drawer (tests/storybook) never mounts the section. */}
              <Show when={storeMode()}>
                <IndexAlertsSection />
              </Show>
            </div>
            </ScrollArea>
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 top-0 h-3"
              style={{
                background:
                  "linear-gradient(to top, transparent, var(--color-fin-surface))",
              }}
            />
            <div
              aria-hidden="true"
              className="pointer-events-none absolute inset-x-0 bottom-0 h-3"
              style={{
                background:
                  "linear-gradient(to bottom, transparent, var(--color-fin-surface))",
              }}
            />
            </div>
            <Show when={storeMode() && notifier.store.prefsError}>
              {(message) => (
                <Text size="xs" c="error" data-testid="notifier-prefs-error">
                  {message()}
                </Text>
              )}
            </Show>
            <Show when={!telegramConfigured()}>
              <Text size="xs" c="dimmed">
                Set a chat id to enable Telegram alerts.
              </Text>
            </Show>
            <Group justify="flex-end" align="center" gap="xs">
              <Button
                variant="filled"
                size="xs"
                disabled={!prefsDirty()}
                onClick={savePrefs}
                data-testid="notifier-prefs-save"
              >
                Save preferences
              </Button>
            </Group>
          </Stack>
        </Show>

        <Group align="center" gap="xs" role="group" aria-label="Filter notifications">
          <For each={FILTERS}>
            {(item) => (
              <Button
                variant={filter() === item.id ? "filled" : "subtle"}
                size="xs"
                aria-pressed={filter() === item.id}
                onClick={() => setFilter(item.id)}
                data-testid={`notifier-filter-${item.id}`}
              >
                {item.label}
              </Button>
            )}
          </For>
        </Group>

        <Show when={errorMessage()}>
          {(message) => (
            <ErrorAlert
              title="Notifications unavailable"
              message={message()}
              withRetry={!!props.onRetry || storeMode()}
              onRetry={retry}
              data-testid="notifier-error"
            />
          )}
        </Show>

        <Show when={isLoadingEmpty()}>
          <div data-testid="notifier-loading" aria-busy="true">
            <span className="sr-only">Loading notifications…</span>
            <Stack gap="xs" aria-hidden="true">
              <Skeleton h={48} />
              <Skeleton h={48} />
              <Skeleton h={48} />
            </Stack>
          </div>
        </Show>

        <Show when={!isLoadingEmpty() && filteredEvents().length === 0 && !errorMessage()}>
          <Center py="xl">
            <Text c="dimmed" size="sm" data-testid="notifier-empty">
              No notifications yet — detectors run during market hours
            </Text>
          </Center>
        </Show>

        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        <ScrollArea
          className="min-h-45 min-w-0 flex-1"
          data-testid="notifier-scroll"
        >
          <ul className="m-0 list-none p-0 pb-3">
            <For each={groupedItems()}>
              {(item) => (item.kind === "group" ? groupBody(item) : eventRow(item.event))}
            </For>
          </ul>

          <Show when={hasMore() && (props.onLoadMore || storeMode())}>
            <Center py="md">
              <Button
                variant="subtle"
                size="xs"
                onClick={loadMore}
                data-testid="notifier-more"
              >
                Show more
              </Button>
            </Center>
          </Show>
        </ScrollArea>
        {/* Bottom fade (12px): melts a row clipped by the scrollport into
            the panel surface; the ul pb-3 strip keeps it off the last card. */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-3"
          style={{
            background:
              "linear-gradient(to bottom, transparent, var(--color-fin-surface))",
          }}
        />
        </div>
            </Stack>
          </div>
          <div
            data-testid="notifier-drawer-backdrop"
            aria-hidden="true"
            onClick={() => props.onClose()}
            className="fixed inset-0 z-0 bg-black/50"
          />
        </div>
      </Portal>
    </Show>
  );
}
