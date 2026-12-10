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
} from "@/ui";
import { Portal } from "@/ui/layout/Portal";
import * as palette from "@/ui/palette";
import { containBackground } from "@/ui/overlay/backgroundContainment";
import { IconSettings, IconX } from "../common/Icons";
import { displaySymbol } from "@/config/tvSymbols";
import { formatTimeAgo } from "../../utils/ui-helpers";
import { ErrorAlert } from "../common/states";
import {
  chartHrefForSymbol,
  useSymbolDock,
} from "../common/symbolDockContext";
import { useNotifierStore } from "../../state/notifierStore";
import type { NotifierPrefs, NotifierSeverity as StoreSeverity } from "../../api/notifier";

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
  watch_price_cross: "Watch price cross",
  index_move_spike: "Index move spike",
  index_level_cross: "Index level cross",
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
  // Clear/dismiss hides are optimistic and drawer-local: the store keeps
  // acked (read) rows in `events` and polls re-merge them, so clear-all also
  // records a watermark — numeric ids at/below it stay hidden for this
  // drawer's lifetime while newer arrivals (id above it) still show. The
  // store stays authoritative for the unread badge; this never fakes counts.
  const [dismissedIds, setDismissedIds] = createSignal<ReadonlySet<number | string>>(new Set());
  const [clearedWatermark, setClearedWatermark] = createSignal<number | null>(null);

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
  // per open — store-backed via one ackAll bounded by the newest visible id
  // (plan §2.4 read-all). The explicit Mark-all button covers the rest.
  createEffect(
    on(
      () => props.opened,
      (opened, wasOpened) => {
        if (!opened || wasOpened === true) return;
        seedDraft();
        setShowPrefs(false);
        if (storeMode()) void notifier.pollOnce();
        const unreadIds = allEvents().filter((event) => !event.read).map((event) => event.id);
        if (unreadIds.length === 0) return;
        if (props.onAcknowledgeVisible) {
          props.onAcknowledgeVisible(unreadIds);
        } else if (storeMode()) {
          const numeric = unreadIds.filter(
            (id): id is number => typeof id === "number" && Number.isFinite(id),
          );
          if (numeric.length > 0) void notifier.ackAll(Math.max(...numeric));
        }
      },
    ),
  );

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

  // Visible at a positive authoritative unread count; once a local clear has
  // happened, only while an unread row beyond the watermark remains (the
  // badge itself still comes from `unread()`/the store, never from this).
  const showClearAll = createMemo(() => {
    if (unread() <= 0) return false;
    const dismissed = dismissedIds();
    const watermark = clearedWatermark();
    if (watermark == null && dismissed.size === 0) return true;
    return allEvents().some((event) => {
      if (event.read || dismissed.has(event.id)) return false;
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
      setDismissedIds(new Set([...dismissedIds(), id]));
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
      setDismissedIds(new Set([...dismissedIds()].filter((candidate) => candidate !== id)));
    }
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
    setDismissedIds(new Set([...prevDismissed, ...current.map((event) => event.id)]));
    if (maxId != null) {
      setClearedWatermark(prevWatermark == null || maxId > prevWatermark ? maxId : prevWatermark);
    }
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
      setDismissedIds(new Set([...dismissedIds()].filter((id) => !addedIds.has(id))));
      setClearedWatermark(prevWatermark);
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
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    onCleanup(() => {
      window.cancelAnimationFrame(frame);
      document.removeEventListener("keydown", onDocKey, true);
      document.body.style.overflow = previousOverflow;
      // Restore the background before focusing the opener: it may have been
      // inert while this drawer was on top.
      releaseBackground?.();
      if (previous?.isConnected) previous.focus();
    });
  });

  const rowActionLabel = (event: NotifierEventItem, route: NotifierRoute) => {
    const entity = entityLabel(event);
    const what =
      route.kind === "navigate"
        ? route.href.startsWith("/screener/market?sector=")
          ? `Open ${entity} sector stocks`
          : route.href.startsWith("/sector")
            ? `Open ${entity} sector page`
            : `Open ${entity} chart`
        : `Open ${entity} chart`;
    return `${event.title}. ${notifierTypeLabel(notifierEventType(event))}. ${what}`;
  };

  // Severity dot + label + time-ago share one baseline row (time right);
  // the dot colour is decorative — the text label always carries meaning.
  const SEVERITY_DOT: Record<string, string> = {
    info: "bg-fin-info",
    warning: "bg-fin-warning",
    high: "bg-fin-negative",
    critical: "bg-fin-negative",
  };

  const rowBody = (event: NotifierEventItem) => (
    <Stack gap="xs">
      <Group justify="space-between" align="center" gap="sm">
        <Group align="center" gap="xs" className="min-w-0">
          <Text size="sm" fw={600} truncate title={entityLabel(event)} className="min-w-0">
            {entityLabel(event)}
          </Text>
          <Badge size="xs" variant="light" color="secondary">
            {notifierTypeLabel(notifierEventType(event))}
          </Badge>
        </Group>
      </Group>
      <Text size="sm" className="text-pretty">{event.title}</Text>
      <Show when={event.body}>
        <Text size="xs" c="dimmed" className="text-pretty">{event.body}</Text>
      </Show>
      <Group justify="space-between" align="center" gap="sm">
        <Group align="center" gap="xs">
          <span
            aria-hidden="true"
            data-testid={`notifier-row-dot-${event.id}`}
            className={`inline-block size-2 shrink-0 rounded-full ${SEVERITY_DOT[event.severity] ?? "bg-fin-primary"}`}
          />
          <Text size="xs" c="dimmed" data-testid={`notifier-row-severity-${event.id}`}>
            {event.severity}
          </Text>
          <Show when={!event.read}>
            <Text size="xs" fw={600}>Unread</Text>
          </Show>
        </Group>
        <Text
          size="xs"
          c="dimmed"
          className="font-mono tabular-nums"
          data-testid={`notifier-row-time-${event.id}`}
        >
          {formatTimeAgo(event.occurred_at ?? event.created_at ?? "")}
        </Text>
      </Group>
    </Stack>
  );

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
                          label="Enabled"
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
            <For each={filteredEvents()}>
              {(event) => {
                const route = () => resolveNotifierRoute(event);
                return (
                  <li
                    data-testid={`notifier-row-${event.id}`}
                    data-unread={event.read ? "false" : "true"}
                    className={
                      event.read
                        ? "relative mb-1 border border-fin-border bg-fin-surface p-2 rounded-fin"
                        : "relative mb-1 border border-fin-border bg-fin-surface-alt p-2 rounded-fin"
                    }
                  >
                    <Show
                      when={route()}
                      fallback={<div>{rowBody(event)}</div>}
                    >
                      {(activeRoute) => (
                        <button
                          type="button"
                          onClick={() => activate(event)}
                          aria-label={rowActionLabel(event, activeRoute())}
                          data-testid={`notifier-row-action-${event.id}`}
                          className="w-full cursor-pointer border-0 bg-transparent p-0 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--color-fin-primary)]"
                        >
                          {rowBody(event)}
                        </button>
                      )}
                    </Show>
                    {/* Sibling of the row-action button (never nested in it):
                        trailing-edge ghost dismiss; stopPropagation keeps a
                        click here from activating the row. */}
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
              }}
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
