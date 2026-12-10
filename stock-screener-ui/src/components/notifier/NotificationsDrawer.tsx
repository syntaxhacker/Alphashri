import {
  Show,
  For,
  createEffect,
  createMemo,
  createSignal,
  on,
} from "solid-js";
import { useNavigate } from "@solidjs/router";
import {
  Modal,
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
import { IconSettings } from "../common/Icons";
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
  /** Ack-on-view (PLAN §3.1): called once per open with the unread visible ids. */
  onAcknowledgeVisible?: (ids: Array<number | string>) => void;
  /** Full routing override; when set, the built-in routing below is skipped. */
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
 * sector -> /sector#overview (no ?sector= until phase 2 reads it),
 * pattern/level -> chart href with ?tf= from the payload,
 * symbol/index -> dock chart (the provider builds /chart/{sym}?market=usa
 * for US payloads). Unknown types with no routable entity return null (inert).
 */
export function resolveNotifierRoute(event: NotifierEventItem): NotifierRoute | null {
  const type = notifierEventType(event);
  const kind = event.entity_kind;
  const market = payloadString(event, "market");

  if (kind === "sector" || type.startsWith("sector_")) {
    return { kind: "navigate", href: "/sector#overview" };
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
    if (active === "all") return allEvents();
    return allEvents().filter((event) => eventGroup(event) === active);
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
      props.onEventActivate(event);
      return;
    }
    // Per-item ack on click-through (store-backed; server ack is idempotent
    // so racing the ack-on-view above is safe).
    if (storeMode() && typeof event.id === "number") void notifier.ackOne(event.id);
    const route = resolveNotifierRoute(event);
    if (!route) return;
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

  const rowActionLabel = (event: NotifierEventItem, route: NotifierRoute) => {
    const entity = entityLabel(event);
    const what =
      route.kind === "navigate"
        ? route.href.startsWith("/sector")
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

  return (
    <Modal
      opened={props.opened}
      onClose={props.onClose}
      title={`Notifications${unread() > 0 ? ` (${unread()})` : ""}`}
      size="sm"
      data-testid="notifier-drawer"
    >
      {/* max-h = Modal body height at the panel cap (100dvh - 32 margin - 37
          title bar - 2 borders): % heights resolve auto against the capped
          panel, so without this clamp both flex-1 scrollports size to
          content and the Modal body scrolls instead. */}
      <Stack gap="xs" className="h-full max-h-[calc(100dvh-71px)] min-h-0 px-3 pb-3">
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
                        ? "mb-1 border border-fin-border bg-fin-surface p-2 rounded-fin"
                        : "mb-1 border border-fin-border bg-fin-surface-alt p-2 rounded-fin"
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
    </Modal>
  );
}
