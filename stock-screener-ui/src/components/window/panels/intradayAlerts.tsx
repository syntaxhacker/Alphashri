import {
  For,
  Show,
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  onMount,
  type Accessor,
} from "solid-js";
import { ActionIcon, Box, Button, Loader, Text, ToolbarRow } from "@/ui";
import { TZ_IST } from "@/config/constants";
import { homeMarketDescriptor, normalizeHomeMarket } from "@/config/homeMarket";
import {
  fetchNotifierEvents,
  type NotifierEvent,
  type NotifierEventsResponse,
} from "@/api/notifier";
import { ruleSummary, useWatchlistStore, type WatchlistAlert, type WatchlistItem } from "@/state/watchlistStore";
import { watchTriggeredSymbol } from "@/components/market/WatchlistPanel";
import { isUsMarket, useSymbolDock } from "../../common/symbolDockContext";
import { formatChartTimeLabel, sessionDateKey, toEpochMs } from "@/utils/chart/time";
import { isRecord } from "@/utils/isRecord";
import type { DockPanelContext, DockPanelSpec } from "../../dock/types";

/* ------------------------------------------------------------------ */
/* Pure builders — IST-today filter, type chips, watching flatten.     */
/* Read-only by construction: no ack/mark-read/save call exists here.  */
/* ------------------------------------------------------------------ */

export const INTRADAY_ALERTS_MAX_ROWS = 60;
export const INTRADAY_ALERT_EVENT_TYPES = [
  "watch_price_cross",
  "watch_sma_cross",
  "price_move_spike",
] as const;
export const INTRADAY_ALERT_EVENTS_LIMIT = 100;

export type IntradayAlertsTab = "triggered" | "watching";
export type IntradayAlertTypeFilter = "all" | "watch" | "spike";
export type IntradayAlertClass = Exclude<IntradayAlertTypeFilter, "all">;

export const INTRADAY_ALERT_TABS: readonly { id: IntradayAlertsTab; label: string }[] = [
  { id: "triggered", label: "Triggered" },
  { id: "watching", label: "Watching" },
];

export const INTRADAY_ALERT_TYPE_FILTERS: readonly {
  id: IntradayAlertTypeFilter;
  label: string;
}[] = [
  { id: "all", label: "All" },
  { id: "watch", label: "Watch" },
  { id: "spike", label: "Spike" },
];

export interface IntradayTriggeredRow {
  id: number;
  eventType: string;
  classification: IntradayAlertClass;
  symbol: string | null;
  market: string | null;
  title: string;
  severity: string;
  read: boolean;
  timeMs: number;
  timeLabel: string;
}

export interface IntradayWatchingRow {
  key: string;
  itemId: string;
  ruleId: string;
  symbol: string;
  market: string;
  label: string;
  triggeredToday: boolean;
}

export interface IntradayTriggeredBuild {
  rows: IntradayTriggeredRow[];
  /** Symbols from any-market watch events (`watchTriggeredSymbol` join). */
  anyMarket: ReadonlySet<string>;
  /** `${market}:${symbol}` keys from market-scoped watch events. */
  byMarket: ReadonlySet<string>;
}

export interface PersistedIntradayAlertsSettings {
  tab?: IntradayAlertsTab;
  typeFilter?: IntradayAlertTypeFilter;
}

const TAB_VALUES = new Set<string>(INTRADAY_ALERT_TABS.map((t) => t.id));
const TYPE_FILTER_VALUES = new Set<string>(INTRADAY_ALERT_TYPE_FILTERS.map((f) => f.id));

export function parseIntradayAlertsSettings(raw: unknown): PersistedIntradayAlertsSettings {
  if (!isRecord(raw)) return {};
  const out: PersistedIntradayAlertsSettings = {};
  if (typeof raw.tab === "string" && TAB_VALUES.has(raw.tab)) {
    out.tab = raw.tab as IntradayAlertsTab;
  }
  if (typeof raw.typeFilter === "string" && TYPE_FILTER_VALUES.has(raw.typeFilter)) {
    out.typeFilter = raw.typeFilter as IntradayAlertTypeFilter;
  }
  return out;
}

export function serializeIntradayAlertsSettings(input: {
  tab: IntradayAlertsTab;
  typeFilter: IntradayAlertTypeFilter;
}): Record<string, unknown> {
  return { tab: input.tab, typeFilter: input.typeFilter };
}

function textOrNull(value: unknown): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

/**
 * Event instant in epoch ms, preferring `occurred_at` over `created_at`.
 * Naive stamps pin to IST (`toEpochMs` default zone), never the host zone.
 * Returns null when neither stamp parses.
 */
export function intradayAlertTimeMs(event: unknown): number | null {
  if (!isRecord(event)) return null;
  for (const stamp of [event.occurred_at, event.created_at]) {
    if (typeof stamp !== "string" || stamp.trim() === "") continue;
    const ms = toEpochMs(stamp, TZ_IST);
    if (Number.isFinite(ms)) return ms;
  }
  return null;
}

function stampOf(event: Record<string, unknown>, ms: number): string {
  for (const stamp of [event.occurred_at, event.created_at]) {
    if (typeof stamp !== "string" || stamp.trim() === "") continue;
    if (toEpochMs(stamp, TZ_IST) === ms) return stamp;
  }
  return new Date(ms).toISOString();
}

/**
 * Today-IST membership: the event's IST session date (`sessionDateKey` in
 * `TZ_IST`) equals today's IST session date, and the instant is not in the
 * future relative to `now`. Invalid stamps never qualify.
 */
export function isIntradayAlertToday(event: unknown, now: Date): boolean {
  const ms = intradayAlertTimeMs(event);
  if (ms === null || !Number.isFinite(now.getTime()) || ms > now.getTime()) return false;
  if (!isRecord(event)) return false;
  const todayKey = sessionDateKey(now.toISOString(), TZ_IST);
  return todayKey !== null && sessionDateKey(stampOf(event, ms), TZ_IST) === todayKey;
}

/** `Watch` = a `watch_*` event type; everything else counts as `Spike`. */
export function classifyIntradayAlertType(eventType: string): IntradayAlertClass {
  return eventType.startsWith("watch_") ? "watch" : "spike";
}

function eventSymbol(record: Record<string, unknown>): string | null {
  const direct =
    textOrNull(record.symbol) ??
    textOrNull(isRecord(record.payload) ? record.payload.symbol : null) ??
    (textOrNull(record.entity_kind) === "symbol" ? textOrNull(record.entity_id) : null);
  return direct === null ? null : direct.toUpperCase();
}

/** Backend market spellings (`america` included; `isUsMarket` covers exchange tags). */
function usaMarketText(raw: string): boolean {
  return raw.trim().toLowerCase() === "america" || isUsMarket(raw);
}

function payloadMarketText(record: Record<string, unknown>): string | null {
  const payload = isRecord(record.payload) ? record.payload : null;
  const watchRule = isRecord(payload?.watch_rule) ? payload.watch_rule : null;
  return textOrNull(payload?.market) ?? textOrNull(watchRule?.market);
}

function eventMarket(record: Record<string, unknown>): string | null {
  const raw = payloadMarketText(record);
  if (raw === null) return null;
  return usaMarketText(raw) ? "usa" : "india";
}

/**
 * Merge raw notifier events into today's triggered rows (IST session date,
 * future/invalid excluded), deduped by id, newest first. Malformed entries
 * are skipped one by one — a bad row never blanks the feed.
 */
export function buildIntradayTriggered(
  events: readonly unknown[],
  now: Date,
): IntradayTriggeredBuild {
  const byId = new Map<number, IntradayTriggeredRow>();
  const anyMarket = new Set<string>();
  const byMarket = new Set<string>();
  for (const raw of events) {
    if (!isRecord(raw)) continue;
    const id = raw.id;
    const eventType = textOrNull(raw.event_type);
    if (typeof id !== "number" || !Number.isFinite(id) || eventType === null) continue;
    if (!isIntradayAlertToday(raw, now)) continue;
    const ms = intradayAlertTimeMs(raw);
    if (ms === null) continue;
    const rowId = Math.trunc(id);
    byId.set(rowId, {
      id: rowId,
      eventType,
      classification: classifyIntradayAlertType(eventType),
      symbol: eventSymbol(raw),
      market: eventMarket(raw),
      title: textOrNull(raw.title) ?? textOrNull(raw.body) ?? eventType,
      severity: textOrNull(raw.severity) ?? "info",
      read: raw.read === true,
      timeMs: ms,
      timeLabel: formatChartTimeLabel(ms, "HM", TZ_IST),
    });
    const triggered = watchTriggeredSymbol(
      raw as unknown as Pick<NotifierEvent, "event_type" | "symbol" | "entity_kind" | "entity_id" | "payload">,
    );
    if (triggered !== null) {
      // `watchTriggeredSymbol` classifies by exchange tag only, so an
      // explicit payload market (`america`) would mis-scope to india; when
      // the payload names a market, that spelling wins (same sources).
      const rawMarket = payloadMarketText(raw);
      const scoped =
        rawMarket !== null ? (usaMarketText(rawMarket) ? "usa" : "india") : triggered.market;
      if (scoped !== null) byMarket.add(`${scoped}:${triggered.symbol}`);
      else anyMarket.add(triggered.symbol);
    }
  }
  const rows = [...byId.values()].sort((a, b) => b.timeMs - a.timeMs || b.id - a.id);
  return { rows, anyMarket, byMarket };
}

export function filterIntradayTriggeredRows(
  rows: readonly IntradayTriggeredRow[],
  filter: IntradayAlertTypeFilter,
): IntradayTriggeredRow[] {
  if (filter === "all") return [...rows];
  return rows.filter((row) => row.classification === filter);
}

export function countIntradayTriggeredRows(
  rows: readonly IntradayTriggeredRow[],
): Record<IntradayAlertTypeFilter, number> {
  const counts: Record<IntradayAlertTypeFilter, number> = { all: rows.length, watch: 0, spike: 0 };
  for (const row of rows) counts[row.classification] += 1;
  return counts;
}

function watchingLabel(rule: Record<string, unknown>, market: string): string {
  const kind = textOrNull(rule.kind)?.toLowerCase() ?? "";
  const safeRule = {
    ...rule,
    kind,
    params: isRecord(rule.params) ? rule.params : {},
  } as unknown as WatchlistAlert;
  try {
    return ruleSummary(safeRule, market === "usa" ? "$" : "₹");
  } catch {
    return kind === "" ? "Alert" : `Alert (${kind})`;
  }
}

/**
 * Flatten watchlist items to enabled rules (disabled excluded). Malformed
 * items/rules are skipped per row. `triggeredToday` joins on the
 * `watchTriggeredSymbol` sets built from today's triggered events.
 */
export function flattenIntradayWatchingRows(
  items: readonly unknown[],
  triggered: Pick<IntradayTriggeredBuild, "anyMarket" | "byMarket">,
): IntradayWatchingRow[] {
  const rows: IntradayWatchingRow[] = [];
  for (const rawItem of items) {
    if (!isRecord(rawItem)) continue;
    const symbolText = textOrNull(rawItem.symbol);
    if (symbolText === null) continue;
    const symbol = symbolText.toUpperCase();
    const market = usaMarketText(textOrNull(rawItem.market) ?? "") ? "usa" : "india";
    const alerts = Array.isArray(rawItem.alerts) ? rawItem.alerts : [];
    const itemId = textOrNull(rawItem.id) ?? symbol;
    alerts.forEach((rawRule, index) => {
      if (!isRecord(rawRule) || rawRule.enabled === false) return;
      const kind = textOrNull(rawRule.kind);
      if (kind === null) return;
      const ruleId = textOrNull(rawRule.id) ?? `${symbol}-${index}`;
      rows.push({
        key: `${itemId}:${ruleId}`,
        itemId,
        ruleId,
        symbol,
        market,
        label: watchingLabel(rawRule, market),
        triggeredToday:
          triggered.anyMarket.has(symbol) || triggered.byMarket.has(`${market}:${symbol}`),
      });
    });
  }
  return rows;
}

/* ------------------------------------------------------------------ */
/* Data hook — triggered fetch + watching read, isolated per tab.      */
/* ------------------------------------------------------------------ */

export interface IntradayAlertsWatchingSource {
  items: Accessor<readonly WatchlistItem[]>;
  loading: Accessor<boolean>;
  error: Accessor<string | null>;
  reload: () => Promise<unknown> | unknown;
}

export interface IntradayAlertsDeps {
  now?: () => Date;
  fetchEvents?: (type: string, signal: AbortSignal) => Promise<NotifierEventsResponse>;
  eventsLimit?: number;
}

const EMPTY_TRIGGERED: IntradayTriggeredBuild = {
  rows: [],
  anyMarket: new Set<string>(),
  byMarket: new Set<string>(),
};

function errorMessageOf(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/**
 * Owns both reads so the tabs fail independently: the triggered fetch
 * (three event types in parallel, `Promise.allSettled` like WatchlistPanel)
 * never touches watching state, and vice versa. Mount + manual refresh
 * only — no polling, no ack. The watching source is read-only here; the
 * panel wires it to the watchlist store (`load()` + reactive items).
 */
export function useIntradayAlerts(source: IntradayAlertsWatchingSource, deps: IntradayAlertsDeps = {}) {
  const now = deps.now ?? (() => new Date());
  const fetchEvents =
    deps.fetchEvents ??
    ((type: string, signal: AbortSignal) =>
      fetchNotifierEvents({ type, limit: deps.eventsLimit ?? INTRADAY_ALERT_EVENTS_LIMIT }, signal));

  const [triggered, setTriggered] = createSignal<IntradayTriggeredBuild>(EMPTY_TRIGGERED);
  const [triggeredLoading, setTriggeredLoading] = createSignal(true);
  const [triggeredError, setTriggeredError] = createSignal<string | null>(null);
  const [watchingSettled, setWatchingSettled] = createSignal(false);

  let disposed = false;
  let requestSeq = 0;
  let controller: AbortController | null = null;

  const fetchTriggered = async () => {
    controller?.abort();
    const mine = new AbortController();
    controller = mine;
    const seq = ++requestSeq;
    setTriggeredLoading(true);
    try {
      const results = await Promise.allSettled(
        INTRADAY_ALERT_EVENT_TYPES.map((type) => fetchEvents(type, mine.signal)),
      );
      if (disposed || seq !== requestSeq || mine.signal.aborted) return;
      const fulfilled = results.filter((r) => r.status === "fulfilled");
      if (fulfilled.length === 0) {
        const first = results.find((r) => r.status === "rejected");
        setTriggeredError(
          errorMessageOf(
            first?.status === "rejected" ? first.reason : null,
            "Failed to load today's alerts",
          ),
        );
        return;
      }
      const events = fulfilled.flatMap((r) =>
        r.status === "fulfilled" && Array.isArray(r.value?.events) ? r.value.events : [],
      );
      setTriggered(buildIntradayTriggered(events, now()));
      setTriggeredError(null);
    } catch (error) {
      if (disposed || seq !== requestSeq) return;
      setTriggeredError(errorMessageOf(error, "Failed to load today's alerts"));
    } finally {
      if (!disposed && seq === requestSeq) setTriggeredLoading(false);
    }
  };

  const reloadWatching = async () => {
    try {
      await source.reload();
    } catch {
      // The source surfaces its own error via `source.error`; settling only
      // stops the first-load spinner either way.
    } finally {
      if (!disposed) setWatchingSettled(true);
    }
  };

  const refresh = () => {
    void fetchTriggered();
    void reloadWatching();
  };

  onMount(refresh);
  onCleanup(() => {
    disposed = true;
    requestSeq += 1;
    controller?.abort();
    controller = null;
  });

  const watchingRows = createMemo(() =>
    flattenIntradayWatchingRows(source.items(), triggered()),
  );
  const triggeredCounts = createMemo(() => countIntradayTriggeredRows(triggered().rows));
  const watchingLoading = createMemo(() => !watchingSettled() || source.loading());

  return {
    triggeredRows: createMemo(() => triggered().rows),
    triggeredCounts,
    triggeredLoading,
    triggeredError,
    watchingRows,
    watchingLoading,
    watchingError: source.error,
    refresh,
  };
}

/* ------------------------------------------------------------------ */
/* Presentational view (stories mount this with frozen rows).          */
/* ------------------------------------------------------------------ */

const chipClass = (active: boolean): string =>
  active
    ? "rounded-sm border border-fin-border bg-fin-surface-alt px-1.5 py-0.5 text-ui-micro font-bold text-fin-text"
    : "rounded-sm border border-fin-border px-1.5 py-0.5 text-ui-micro text-fin-text-muted hover:bg-fin-surface-alt hover:text-fin-text";

export function IntradayAlertsView(props: {
  tab: IntradayAlertsTab;
  onTabChange: (tab: IntradayAlertsTab) => void;
  typeFilter: IntradayAlertTypeFilter;
  onTypeFilterChange: (filter: IntradayAlertTypeFilter) => void;
  triggeredRows: IntradayTriggeredRow[];
  triggeredCounts: Record<IntradayAlertTypeFilter, number>;
  triggeredLoading: boolean;
  triggeredError: string | null;
  watchingRows: IntradayWatchingRow[];
  watchingCount: number;
  watchingLoading: boolean;
  watchingError: string | null;
  onRefresh: () => void;
  onOpen: (symbol: string, market?: string | null) => void;
}) {
  const triggeredVisible = () => props.triggeredRows.length > 0;
  const watchingVisible = () => props.watchingRows.length > 0;
  const typeEmptyText = () =>
    props.typeFilter === "watch"
      ? "No watch alerts triggered today"
      : props.typeFilter === "spike"
        ? "No spike alerts triggered today"
        : "No alerts triggered today";

  return (
    <Box data-testid="intraday-alerts-panel" className="flex h-full min-h-0 min-w-0 flex-col">
      <Box className="shrink-0 border-b border-fin-border" data-testid="intraday-alerts-toolbar">
        <ToolbarRow gap={8} className="min-h-8 px-2 py-1" data-testid="intraday-alerts-tab-row">
          <For each={INTRADAY_ALERT_TABS}>
            {(option) => (
              <button
                type="button"
                data-testid={`intraday-alerts-tab-${option.id}`}
                aria-pressed={props.tab === option.id}
                onClick={() => props.onTabChange(option.id)}
                class={chipClass(props.tab === option.id)}
              >
                {option.label} (
                {option.id === "triggered" ? props.triggeredCounts.all : props.watchingCount})
              </button>
            )}
          </For>
          <Box className="ml-auto flex items-center">
            <ActionIcon
              size="xs"
              variant="subtle"
              aria-label="Refresh alerts"
              title="Refresh alerts"
              data-testid="intraday-alerts-refresh"
              onClick={() => props.onRefresh()}
            >
              <span aria-hidden="true">⟳</span>
            </ActionIcon>
          </Box>
        </ToolbarRow>
        <Show when={props.tab === "triggered"}>
          <ToolbarRow gap={8} className="px-2 pb-1" data-testid="intraday-alerts-type-row">
            <For each={INTRADAY_ALERT_TYPE_FILTERS}>
              {(option) => (
                <button
                  type="button"
                  data-testid={`intraday-alerts-type-${option.id}`}
                  aria-pressed={props.typeFilter === option.id}
                  onClick={() => props.onTypeFilterChange(option.id)}
                  class={chipClass(props.typeFilter === option.id)}
                >
                  {option.label} ({props.triggeredCounts[option.id]})
                </button>
              )}
            </For>
          </ToolbarRow>
        </Show>
        <Box className="px-2 pb-1">
          <Text size="xs" c="dimmed" className="truncate" data-testid="intraday-alerts-subtitle">
            {props.tab === "triggered"
              ? "Today (IST) · watch & spike alerts · read-only"
              : "Enabled watchlist rules · read-only"}
          </Text>
        </Box>
      </Box>

      <Box className="flex min-h-0 flex-1 flex-col">
        <Show when={props.tab === "triggered"}>
          <Show
            when={props.triggeredError === null || triggeredVisible()}
            fallback={
              <Box data-testid="intraday-alerts-triggered-error" role="alert" className="flex h-full min-h-0 flex-col items-center justify-center gap-1 p-2 text-center">
                <Text size="xs" fw={600}>Today's alerts unavailable</Text>
                <Text size="xs" c="dimmed">{props.triggeredError}</Text>
                <Button size="xs" variant="light" color="error" data-testid="intraday-alerts-triggered-error-retry" onClick={() => props.onRefresh()}>
                  Retry
                </Button>
              </Box>
            }
          >
            <Show
              when={props.triggeredLoading === false || triggeredVisible()}
              fallback={
                <Box data-testid="intraday-alerts-triggered-loading" className="flex h-full min-h-0 items-center justify-center gap-2 p-2">
                  <Loader size="sm" />
                  <Text size="xs" c="dimmed">Loading today's alerts…</Text>
                </Box>
              }
            >
              <Show
                when={triggeredVisible()}
                fallback={
                  <Box data-testid="intraday-alerts-triggered-empty" className="flex h-full min-h-0 flex-col items-center justify-center gap-2 p-2 text-center">
                    <Text size="xs" c="dimmed">{typeEmptyText()}</Text>
                  </Box>
                }
              >
                <Box data-testid="intraday-alerts-triggered-list" role="list" aria-label="Alerts triggered today" className="min-h-0 flex-1 overflow-y-auto pb-2">
                  <For each={props.triggeredRows}>
                    {(row) => (
                      <button
                        type="button"
                        role="listitem"
                        data-testid={`intraday-alerts-triggered-row-${row.id}`}
                        aria-label={row.symbol === null ? row.title : `Open ${row.symbol} chart`}
                        className="flex w-full items-center gap-2 border-b border-fin-border px-2 py-1.5 text-left hover:bg-fin-surface-alt"
                        onClick={() => {
                          if (row.symbol !== null) props.onOpen(row.symbol, row.market);
                        }}
                      >
                        <span className="shrink-0 font-mono text-ui-micro tabular-nums text-fin-text-muted" data-testid={`intraday-alerts-triggered-time-${row.id}`}>
                          {row.timeLabel}
                        </span>
                        <span className="shrink-0 text-ui-micro font-bold text-fin-text">{row.symbol ?? "—"}</span>
                        <span className="min-w-0 flex-1 truncate text-ui-micro text-fin-text">{row.title}</span>
                        <span className="shrink-0 rounded-sm border border-fin-border bg-fin-surface-alt px-1 text-ui-micro text-fin-text-muted">
                          {row.severity}
                        </span>
                        <Show when={!row.read}>
                          <span aria-hidden="true" className="shrink-0 text-ui-micro text-fin-text" data-testid={`intraday-alerts-triggered-unread-${row.id}`}>●</span>
                        </Show>
                      </button>
                    )}
                  </For>
                </Box>
                <Box className="shrink-0 border-t border-fin-border px-2 py-1">
                  <Text size="xs" c="dimmed" data-testid="intraday-alerts-footer">
                    {props.triggeredCounts.all} triggered today
                    <Show when={props.triggeredRows.length < props.triggeredCounts[props.typeFilter]}>
                      {` · Showing ${props.triggeredRows.length} of ${props.triggeredCounts[props.typeFilter]}`}
                    </Show>
                  </Text>
                </Box>
              </Show>
            </Show>
          </Show>
        </Show>

        <Show when={props.tab === "watching"}>
          <Show
            when={props.watchingError === null || watchingVisible()}
            fallback={
              <Box data-testid="intraday-alerts-watching-error" role="alert" className="flex h-full min-h-0 flex-col items-center justify-center gap-1 p-2 text-center">
                <Text size="xs" fw={600}>Watchlist unavailable</Text>
                <Text size="xs" c="dimmed">{props.watchingError}</Text>
                <Button size="xs" variant="light" color="error" data-testid="intraday-alerts-watching-error-retry" onClick={() => props.onRefresh()}>
                  Retry
                </Button>
              </Box>
            }
          >
            <Show
              when={props.watchingLoading === false || watchingVisible()}
              fallback={
                <Box data-testid="intraday-alerts-watching-loading" className="flex h-full min-h-0 items-center justify-center gap-2 p-2">
                  <Loader size="sm" />
                  <Text size="xs" c="dimmed">Loading watchlist rules…</Text>
                </Box>
              }
            >
              <Show
                when={watchingVisible()}
                fallback={
                  <Box data-testid="intraday-alerts-watching-empty" className="flex h-full min-h-0 flex-col items-center justify-center gap-2 p-2 text-center">
                    <Text size="xs" c="dimmed">No active alert rules — add one from the Market watchlist.</Text>
                  </Box>
                }
              >
                <Box data-testid="intraday-alerts-watching-list" role="list" aria-label="Watching alert rules" className="min-h-0 flex-1 overflow-y-auto pb-2">
                  <For each={props.watchingRows}>
                    {(row) => (
                      <button
                        type="button"
                        role="listitem"
                        data-testid={`intraday-alerts-watching-row-${row.key}`}
                        aria-label={`Open ${row.symbol} chart`}
                        className="flex w-full items-center gap-2 border-b border-fin-border px-2 py-1.5 text-left hover:bg-fin-surface-alt"
                        onClick={() => props.onOpen(row.symbol, row.market)}
                      >
                        <span className="shrink-0 text-ui-micro font-bold text-fin-text">{row.symbol}</span>
                        <span className="min-w-0 flex-1 truncate text-ui-micro text-fin-text-muted">{row.label}</span>
                        <Show when={row.triggeredToday}>
                          <span className="shrink-0 rounded-sm border border-fin-border bg-fin-surface-alt px-1 text-ui-micro text-fin-text" data-testid={`intraday-alerts-watching-triggered-${row.ruleId}`}>
                            Triggered today
                          </span>
                        </Show>
                      </button>
                    )}
                  </For>
                </Box>
                <Show when={props.watchingRows.length < props.watchingCount}>
                  <Box className="shrink-0 border-t border-fin-border px-2 py-1">
                    <Text size="xs" c="dimmed" data-testid="intraday-alerts-watching-footer">
                      Showing {props.watchingRows.length} of {props.watchingCount} active rules
                    </Text>
                  </Box>
                </Show>
              </Show>
            </Show>
          </Show>
        </Show>
      </Box>
    </Box>
  );
}

/* ------------------------------------------------------------------ */
/* Window panel wrapper — watchlist store read + own triggered fetch.  */
/* ------------------------------------------------------------------ */

function IntradayAlertsPanel(props: {
  context?: Accessor<DockPanelContext>;
  settings?: Accessor<Record<string, unknown>>;
  onSettingsChange?: (patch: Record<string, unknown>) => void;
}) {
  const dock = useSymbolDock();
  const descriptor = createMemo(() =>
    homeMarketDescriptor(normalizeHomeMarket(props.context?.().market)),
  );
  const watchlist = useWatchlistStore();
  const alerts = useIntradayAlerts({
    items: () => watchlist.store.items ?? [],
    loading: () => watchlist.store.loading ?? false,
    error: () => watchlist.store.error ?? null,
    reload: () => watchlist.load(),
  });

  const stored = createMemo(() => parseIntradayAlertsSettings(props.settings?.()));
  const [tab, setTab] = createSignal<IntradayAlertsTab>(stored().tab ?? "triggered");
  const [typeFilter, setTypeFilter] = createSignal<IntradayAlertTypeFilter>(
    stored().typeFilter ?? "all",
  );
  createEffect(
    on(stored, (value) => {
      if (value.tab !== undefined && value.tab !== tab()) setTab(value.tab);
      if (value.typeFilter !== undefined && value.typeFilter !== typeFilter()) {
        setTypeFilter(value.typeFilter);
      }
    }),
  );
  const chooseTab = (next: IntradayAlertsTab) => {
    setTab(next);
    props.onSettingsChange?.(serializeIntradayAlertsSettings({ tab: next, typeFilter: typeFilter() }));
  };
  const chooseTypeFilter = (next: IntradayAlertTypeFilter) => {
    setTypeFilter(next);
    props.onSettingsChange?.(serializeIntradayAlertsSettings({ tab: tab(), typeFilter: next }));
  };

  const visibleTriggered = createMemo(() =>
    filterIntradayTriggeredRows(alerts.triggeredRows(), typeFilter()).slice(
      0,
      INTRADAY_ALERTS_MAX_ROWS,
    ),
  );
  const visibleWatching = createMemo(() =>
    alerts.watchingRows().slice(0, INTRADAY_ALERTS_MAX_ROWS),
  );

  return (
    <IntradayAlertsView
      tab={tab()}
      onTabChange={chooseTab}
      typeFilter={typeFilter()}
      onTypeFilterChange={chooseTypeFilter}
      triggeredRows={visibleTriggered()}
      triggeredCounts={alerts.triggeredCounts()}
      triggeredLoading={alerts.triggeredLoading()}
      triggeredError={alerts.triggeredError()}
      watchingRows={visibleWatching()}
      watchingCount={alerts.watchingRows().length}
      watchingLoading={alerts.watchingLoading()}
      watchingError={alerts.watchingError()}
      onRefresh={() => alerts.refresh()}
      onOpen={(symbol, market) =>
        dock.open(symbol, "chart", market ?? descriptor().chartMarket)
      }
    />
  );
}

/** A real panel spec: no page-local signals, only the dock + own hook/store reads. */
export const INTRADAY_ALERTS_PANEL: DockPanelSpec = {
  id: "alerts.intraday",
  page: "screener",
  title: "INTRADAY ALERTS",
  size: 1,
  minWidth: 340,
  singleton: true,
  requires: [],
  mount: (ctx, api) => (
    <IntradayAlertsPanel
      context={ctx}
      settings={api.settings}
      onSettingsChange={api.onSettingsChange}
    />
  ),
};
