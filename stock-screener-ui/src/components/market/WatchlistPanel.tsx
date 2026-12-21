import {
  For,
  Show,
  Suspense,
  createEffect,
  createMemo,
  createSignal,
  lazy,
  on,
  onCleanup,
  onMount,
} from "solid-js";
import {
  ActionIcon,
  Badge,
  Box,
  Button,
  Checkbox,
  Popover,
  PopoverDropdown,
  PopoverTarget,
  SegmentedControl,
  Skeleton,
  Text,
  TextInput,
  ToolbarRow,
  Tooltip,
} from "@/ui";
import { TanStackTable, type TableColumnDef } from "../common/TanStackTable";
import SymbolAutocomplete from "../common/SymbolAutocomplete";
import { DashCell, FlashValue } from "../common/tableCells";
import { ErrorAlert } from "../common/states";
import { hasIndianOptionsChain, isUsMarket, useSymbolDock } from "../common/symbolDockContext";
import { SymbolLink } from "../common/SymbolLink";
import { SymbolAvatar } from "../screener/SymbolAvatar";
import { Portal } from "solid-js/web";
import {
  acquireMarketSnapshot,
  releaseMarketSnapshot,
  type MarketSnapshotEntry,
} from "../window/panels/marketSnapshotHub";
import type { MarketRow } from "../../types/marketScreener";
import { descriptorForCurrency, formatPrice } from "../../config/marketUniverses";
import { WATCHLIST_MAX_SYMBOLS } from "@/api/watchlist";
import { fetchNotifierEvents, type NotifierEvent } from "@/api/notifier";
import { useNotifierStore } from "@/state/notifierStore";
import { isIntradayAlertToday } from "@/utils/notifierToday";
import {
  ruleSummary,
  useWatchlistStore,
  type WatchlistAlert,
  type WatchlistItem,
  type WatchlistMarket,
  type WatchlistRuleDraft,
  type WatchlistRulePatch,
  type WatchlistStoreHandle,
} from "@/state/watchlistStore";
import { IconBellRinging, IconPencil, IconTrash, IconX } from "@/ui/icons";
import { useCopyFeedback } from "@/hooks/useCopyFeedback";
import type { CsvColumn } from "@/utils/copyCsv";
import type { AlertRuleDraft } from "./AlertRuleDialog";
import {
  closestAlertProximity,
  isPastAlertProximity,
  type AlertProximity,
  type AlertProximityQuote,
  type AlertProximityRuleInput,
} from "./alertProximity";

// Only reachable from the manage-alerts click, so it stays out of the panel
// chunk until first use (ScreenerPage lazy-panel precedent).
const AlertRuleDialog = lazy(() =>
  import("./AlertRuleDialog").then((m) => ({ default: m.AlertRuleDialog })),
);

export interface WatchlistPanelProps {
  /**
   * Store handle override (tests / alternate hosts). Defaults to
   * `useWatchlistStore()`; the hook is still called unconditionally (Solid
   * rule) and the prop wins when supplied.
   */
  store?: WatchlistStoreHandle;
  /** Symbol activation. Defaults to `dock.open(symbol, "chart", market)`. */
  onOpenSymbol?: (item: WatchlistItem) => void;
  /**
   * Alert-management opener for hosts that own the dialog themselves. When
   * absent (the ScreenerPage wiring), the panel opens the W9
   * `AlertRuleDialog` directly, same folder: creates save through
   * `store.addRuleOptimistic`, per-rule edits through
   * `store.updateRuleOptimistic` (id preserved), and per-rule deletes /
   * clear-all live in the alerts cell.
   */
  onManageAlerts?: (item: WatchlistItem) => void;
  /** Symbol cap override; defaults to `WATCHLIST_MAX_SYMBOLS` (api/watchlist). */
  maxSymbols?: number;
}

export type { WatchlistItem, WatchlistMarket };

const DASH = "–";

export const WATCHLIST_UI_STORAGE_KEY = "alphashri.watchlist_ui.v1";

interface WatchlistUiState {
  sortMode: "added" | "closest";
  triggeredOnly: boolean;
  selectedItemIds: string[];
}

function safeWatchlistSessionStorage(): Storage | null {
  try {
    return typeof sessionStorage === "undefined" ? null : sessionStorage;
  } catch {
    return null;
  }
}

function defaultWatchlistUiState(): WatchlistUiState {
  return { sortMode: "added", triggeredOnly: false, selectedItemIds: [] };
}

function readWatchlistUiState(): WatchlistUiState {
  const storage = safeWatchlistSessionStorage();
  if (!storage) return defaultWatchlistUiState();
  let raw: string | null = null;
  try {
    raw = storage.getItem(WATCHLIST_UI_STORAGE_KEY);
  } catch {
    return defaultWatchlistUiState();
  }
  if (!raw) return defaultWatchlistUiState();
  try {
    const parsed = JSON.parse(raw) as Partial<WatchlistUiState> | null;
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("not an object");
    }
    if (parsed.sortMode !== "added" && parsed.sortMode !== "closest") {
      throw new Error("bad sortMode");
    }
    if (typeof parsed.triggeredOnly !== "boolean") throw new Error("bad triggeredOnly");
    if (
      !Array.isArray(parsed.selectedItemIds) ||
      !parsed.selectedItemIds.every((id) => typeof id === "string")
    ) {
      throw new Error("bad selectedItemIds");
    }
    return {
      sortMode: parsed.sortMode,
      triggeredOnly: parsed.triggeredOnly,
      selectedItemIds: [...new Set(parsed.selectedItemIds)],
    };
  } catch {
    try {
      storage.removeItem(WATCHLIST_UI_STORAGE_KEY);
    } catch {
      // storage went away mid-read
    }
    return defaultWatchlistUiState();
  }
}

function writeWatchlistUiState(state: WatchlistUiState): void {
  const storage = safeWatchlistSessionStorage();
  if (!storage) return;
  try {
    storage.setItem(
      WATCHLIST_UI_STORAGE_KEY,
      JSON.stringify({
        sortMode: state.sortMode,
        triggeredOnly: state.triggeredOnly,
        selectedItemIds: [...state.selectedItemIds],
      }),
    );
  } catch {
    // quota exceeded or storage unavailable — persistence is best-effort
  }
}

const WATCHLIST_BULK_CSV_COLUMNS: CsvColumn[] = [
  { key: "symbol", header: "Symbol" },
  { key: "market", header: "Market" },
  { key: "close", header: "Close" },
  { key: "change", header: "Change%" },
  { key: "alerts", header: "Alerts" },
];

function finite(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function fmtPct(value: number | null | undefined): string {
  if (!finite(value)) return DASH;
  return `${value > 0 ? "+" : ""}${value.toFixed(2)}%`;
}

function pctColor(value: number | null | undefined): "success" | "error" | undefined {
  if (!finite(value) || value === 0) return undefined;
  return value > 0 ? "success" : "error";
}

function alertProximityLabel(rule: AlertProximityRuleInput, proximity: AlertProximity): string {
  const kind = rule.kind === "sma20_daily_cross" ? "sma_cross" : rule.kind;
  if (kind === "sma_cross") {
    const period = rule.params?.period ?? 20;
    return `${Math.abs(proximity.distancePct).toFixed(1)}% SMA${period}`;
  }
  if (isPastAlertProximity(proximity)) return "past";
  return `${Math.abs(proximity.distancePct).toFixed(1)}% away`;
}

export interface WatchTriggeredSymbol {
  symbol: string;
  market: "india" | "usa" | null;
}

function watchEventRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function watchEventText(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function watchTriggeredSymbol(
  event: Pick<NotifierEvent, "event_type" | "symbol" | "entity_kind" | "entity_id" | "payload">,
): WatchTriggeredSymbol | null {
  const payload = watchEventRecord(event.payload);
  const watchRule = watchEventRecord(payload?.watch_rule);
  const isWatch = payload?.watch === true || watchRule !== null || (event.event_type ?? "").startsWith("watch_");
  if (!isWatch) return null;
  const symbol =
    watchEventText(event.symbol) ??
    watchEventText(payload?.symbol) ??
    watchEventText(watchRule?.symbol) ??
    (event.entity_kind === "symbol" ? watchEventText(event.entity_id) : null);
  if (!symbol) return null;
  const rawMarket = watchEventText(payload?.market) ?? watchEventText(watchRule?.market);
  return {
    symbol: symbol.toUpperCase(),
    market: rawMarket == null ? null : isUsMarket(rawMarket) ? "usa" : "india",
  };
}

export function watchEventRuleId(event: Pick<NotifierEvent, "payload">): string | null {
  const payload = watchEventRecord(event.payload);
  const watchRule = watchEventRecord(payload?.watch_rule);
  return (
    watchEventText(payload?.watch_rule_id) ??
    watchEventText(payload?.alert_id) ??
    watchEventText(watchRule?.id) ??
    watchEventText(watchRule?.alert_id)
  );
}

function alertProximityTitle(
  rule: AlertProximityRuleInput,
  proximity: AlertProximity,
  quote: AlertProximityQuote & { currency?: MarketRow["currency"] },
): string {
  const kind = rule.kind === "sma20_daily_cross" ? "sma_cross" : rule.kind;
  if (proximity.absoluteDistance != null) {
    const descriptor = descriptorForCurrency(quote.currency);
    const amount = `${descriptor.currencySymbol}${formatPrice(proximity.absoluteDistance, descriptor)}`;
    if (kind === "sma_cross") {
      const period = rule.params?.period ?? 20;
      return `Closest alert: ${amount} to SMA${period} cross`;
    }
    return isPastAlertProximity(proximity)
      ? `Closest alert: ${amount} past trigger`
      : `Closest alert: ${amount} to trigger`;
  }
  if (proximity.displayPctPoints != null) {
    return !isPastAlertProximity(proximity) && proximity.displayPctPoints > 0
      ? `Closest alert: ${proximity.displayPctPoints.toFixed(1)}pt to trigger`
      : "Closest alert: past trigger";
  }
  return `Closest alert: ${alertProximityLabel(rule, proximity)}`;
}

/** Client-side Vs-SMA20 distance from the shipped snapshot fields (no new backend field). */
function vsSma20Pct(quote: MarketRow | null): number | null {
  if (!quote || !finite(quote.close) || !finite(quote.sma20) || quote.sma20 === 0) return null;
  return ((quote.close - quote.sma20) / quote.sma20) * 100;
}

/**
 * Hub-row search for the USA picker (FRONTEND §2.2): the symbol endpoint has
 * no market passthrough yet, so USA picks search the acquired `us` frame
 * client-side — prefix matches first, then contains, capped at 10.
 */
export function searchUsHubRows(
  query: string,
  rows: readonly MarketRow[],
  limit = 10,
): MarketRow[] {
  const q = query.trim().toUpperCase();
  if (!q) return [];
  const seen = new Set<string>();
  const ranked: Array<{ row: MarketRow; rank: number }> = [];
  for (const row of rows) {
    const symbol = row.symbol.toUpperCase();
    if (seen.has(symbol)) continue;
    seen.add(symbol);
    const name = (row.name ?? "").toUpperCase();
    let rank = -1;
    if (symbol.startsWith(q)) rank = 0;
    else if (name.startsWith(q)) rank = 1;
    else if (symbol.includes(q)) rank = 2;
    else if (name.includes(q)) rank = 3;
    if (rank >= 0) ranked.push({ row, rank });
  }
  ranked.sort((a, b) => a.rank - b.rank);
  return ranked.slice(0, limit).map((entry) => entry.row);
}

/** Map the W9 dialog draft onto the store's rule draft (kind renamed for SMA). */
export function alertRuleDraftToStoreDraft(rule: AlertRuleDraft): WatchlistRuleDraft {
  const base: Omit<WatchlistRuleDraft, "kind"> = {
    id: rule.id,
    enabled: rule.enabled ?? true,
    cooldown_sec: rule.cooldown_sec ?? null,
    severity_floor: rule.severity ?? null,
    telegram: rule.telegram,
  };
  if (rule.kind === "sma20_daily_cross") {
    return {
      ...base,
      kind: "sma_cross",
      params: {
        period: rule.period ?? 20,
        timeframe: rule.timeframe ?? "1D",
        direction: rule.operator === "crosses_below" ? "below" : "above",
      },
    };
  }
  if (rule.kind === "pct_move_1m" || rule.kind === "pct_move_5m" || rule.kind === "pct_move_day") {
    return { ...base, kind: rule.kind, params: { threshold_pct: rule.threshold ?? null } };
  }
  return { ...base, kind: rule.kind, params: { threshold: rule.threshold ?? 0 } };
}

export interface WatchlistRuleDialogSeed {
  /** Dialog-ready draft when representable; `null` iff `excludedFromEdit`. */
  draft: AlertRuleDraft | null;
  /** True when the dialog cannot represent this stored rule without changing its semantics. */
  excludedFromEdit: boolean;
  /** Panel-facing reason (edit-button title + aria-label) when excluded. */
  excludedReason: string | null;
}

/** Seeding a null cooldown must preserve each kind's effective default (1m: 300s, others: 900s). */
const EFFECTIVE_DEFAULT_COOLDOWN_SEC = 900;
const EFFECTIVE_1M_COOLDOWN_SEC = 300;

/** The lowest severity floor; seeding it for a stored `severity_floor: null` ("no floor") emits identically. */
const NO_FLOOR_SEVERITY = "info" as const;

const SEVERITY_VALUES = ["info", "warning", "high", "critical"] as const;

/**
 * Reverse-map a stored/API rule onto a W9 dialog draft for editing.
 *
 * Representable rules seed the dialog (id preserved). Rules the dialog
 * cannot express without semantic change return `excludedFromEdit` with a
 * reason — the panel disables their edit button instead of coercing them:
 * non-default SMA timeframe/period, non-default hysteresis, pct direction
 * up/down, pct rules still following the catalog threshold, telegram opted
 * in below a high/critical floor, and out-of-bounds stored values.
 * A disabled rule seeds with `enabled: false` (the dialog's Enabled
 * checkbox carries it), so re-enabling is a plain edit save.
 *
 * Two nulls are coerce-on-seed (documented, semantics-preserving): a null
 * cooldown seeds its effective kind default (900; 300 for pct_move_1m), a null severity floor
 * seeds `info` (the minimum floor, equivalent to "no floor"). Both change
 * only the stored spelling on save, never the effective behaviour.
 */
export function watchlistRuleToDialogDraft(rule: WatchlistAlert): WatchlistRuleDialogSeed {
  const excluded = (excludedReason: string): WatchlistRuleDialogSeed => ({
    draft: null,
    excludedFromEdit: true,
    excludedReason,
  });
  const seeded = (draft: AlertRuleDraft): WatchlistRuleDialogSeed => ({
    draft,
    excludedFromEdit: false,
    excludedReason: null,
  });

  if (
    rule.severity_floor != null &&
    !(SEVERITY_VALUES as readonly string[]).includes(rule.severity_floor)
  ) {
    return excluded(`Unknown severity floor "${rule.severity_floor}".`);
  }
  const severity = rule.severity_floor ?? NO_FLOOR_SEVERITY;
  if (
    rule.cooldown_sec != null &&
    (!finite(rule.cooldown_sec) || rule.cooldown_sec < 60 || rule.cooldown_sec > 86_400)
  ) {
    return excluded(`Cooldown ${rule.cooldown_sec}s is outside the supported 60–86400s range.`);
  }
  const cooldownSec =
    rule.cooldown_sec ??
    (rule.kind === "pct_move_1m" ? EFFECTIVE_1M_COOLDOWN_SEC : EFFECTIVE_DEFAULT_COOLDOWN_SEC);
  if (rule.telegram && severity !== "high" && severity !== "critical") {
    return excluded("Telegram is on below a high/critical severity floor — the dialog cannot represent that.");
  }
  const base: Omit<AlertRuleDraft, "kind" | "threshold" | "operator" | "timeframe" | "period"> = {
    id: rule.id,
    enabled: rule.enabled !== false,
    cooldown_sec: cooldownSec,
    severity,
    telegram: rule.telegram,
  };

  switch (rule.kind) {
    case "price_above":
    case "price_below":
    case "price_crosses": {
      if (!finite(rule.params.threshold) || rule.params.threshold <= 0) {
        return excluded("Price threshold is missing or not positive.");
      }
      const hysteresisPct = rule.params.hysteresis_pct ?? 0;
      if (hysteresisPct !== 0) {
        return excluded(`Hysteresis ${hysteresisPct}% is not representable in the dialog.`);
      }
      return seeded({ ...base, kind: rule.kind, threshold: rule.params.threshold });
    }
    case "pct_move_1m":
    case "pct_move_5m":
    case "pct_move_day": {
      const direction = rule.params.direction ?? "any";
      if (direction !== "any") {
        return excluded(`Pct direction "${direction}" is not representable in the dialog.`);
      }
      const thresholdPct = rule.params.threshold_pct ?? null;
      if (thresholdPct === null) {
        return excluded("Follows the catalog default % — the dialog needs an explicit percentage.");
      }
      if (!finite(thresholdPct) || thresholdPct < 0.1 || thresholdPct > 50) {
        return excluded(`Pct threshold ${thresholdPct}% is outside the supported 0.1–50% range.`);
      }
      return seeded({ ...base, kind: rule.kind, threshold: thresholdPct });
    }
    case "sma_cross": {
      const period = rule.params.period ?? 20;
      if (period !== 20) {
        return excluded(`SMA period ${period} — the dialog is fixed at SMA20. (backend allows SMA20/50/200 on 1D; this dialog edits SMA20 only)`);
      }
      if (rule.params.timeframe !== "1D") {
        return excluded(`SMA timeframe ${rule.params.timeframe} — the dialog is fixed at 1D.`);
      }
      const hysteresisPct = rule.params.hysteresis_pct ?? 0.1;
      if (hysteresisPct !== 0.1) {
        return excluded(`SMA hysteresis ${hysteresisPct}% is not representable in the dialog.`);
      }
      return seeded({
        ...base,
        kind: "sma20_daily_cross",
        operator: rule.params.direction === "below" ? "crosses_below" : "crosses_above",
        timeframe: "1D",
        period: 20,
      });
    }
    default:
      return excluded(`Unknown alert kind "${(rule as { kind: string }).kind}".`);
  }
}

// 48×6 geometry copied verbatim from marketColumns' Week52Bar — it is not
// exported there, and marketColumns.tsx is outside this lane's ownership.
const WEEK52_TRACK_CLASS =
  "relative mx-auto h-[6px] w-[48px] overflow-hidden rounded-[3px] bg-fin-border";
const WEEK52_FILL_CLASS = "absolute left-0 top-0 bottom-0 rounded-[3px] bg-fin-primary";

function Week52Bar(props: { quote: MarketRow | null; symbol: string }) {
  const pos = () => props.quote?.pos52w;
  const clamped = () => Math.max(0, Math.min(100, pos()!));
  const title = () => {
    const low = props.quote?.low52w;
    const high = props.quote?.high52w;
    if (finite(low) && finite(high)) {
      const descriptor = descriptorForCurrency(props.quote?.currency);
      const symbol = descriptor.currencySymbol;
      return `52W range ${symbol}${low.toLocaleString(descriptor.priceLocale)}–${symbol}${high.toLocaleString(descriptor.priceLocale)} · at ${clamped().toFixed(0)}%`;
    }
    return `52W position ${clamped().toFixed(0)}%`;
  };
  return (
    <Show
      when={finite(pos())}
      fallback={<DashCell testId={`watchlist-dash-${props.symbol}-week52`} />}
    >
      <Tooltip label={title()}>
        <Box
          role="img"
          aria-label={title()}
          data-testid={`watchlist-52w-${props.symbol}`}
          className={WEEK52_TRACK_CLASS}
        >
          <Box className={WEEK52_FILL_CLASS} style={{ width: `${clamped()}%` }} />
        </Box>
      </Tooltip>
    </Show>
  );
}

interface WatchlistRowVM {
  item: WatchlistItem;
  quote: MarketRow | null;
  key: string;
}

export function WatchlistPanel(props: WatchlistPanelProps) {
  const dock = useSymbolDock();
  // Always called (Solid hook rules); a supplied `props.store` wins.
  const hookStore = useWatchlistStore();
  const storeHandle = () => props.store ?? hookStore;
  const state = () => storeHandle().store;

  const items = createMemo<WatchlistItem[]>(() => state().items ?? []);
  const isLoading = createMemo(() => state().loading ?? false);
  const storeError = createMemo(() => state().error ?? null);
  const hasConflict = createMemo(() => state().conflict != null);
  const maxSymbols = createMemo(() => props.maxSymbols ?? WATCHLIST_MAX_SYMBOLS);
  const atCap = createMemo(() => items().length >= maxSymbols());

  const persistedUiState = readWatchlistUiState();
  const [sortMode, setSortMode] = createSignal<"added" | "closest">(persistedUiState.sortMode);
  const [triggeredOnly, setTriggeredOnly] = createSignal(persistedUiState.triggeredOnly);
  const [itemsReady, setItemsReady] = createSignal(false);
  const notifierHandle = useNotifierStore();
  const [fetchedWatchEvents, setFetchedWatchEvents] = createSignal<NotifierEvent[]>([]);
  const triggeredRuleIds = createMemo(() => {
    const ruleIds = new Set<string>();
    const now = new Date();
    for (const event of [...(notifierHandle.store.events ?? []), ...fetchedWatchEvents()]) {
      if (!isIntradayAlertToday(event, now)) continue;
      const ruleId = watchEventRuleId(event);
      if (ruleId !== null) ruleIds.add(ruleId);
    }
    return ruleIds;
  });
  let triggeredFetchController: AbortController | null = null;
  const refreshTriggeredWatchEvents = () => {
    triggeredFetchController?.abort();
    const controller = new AbortController();
    triggeredFetchController = controller;
    void (async () => {
      try {
        const results = await Promise.allSettled(
          (["watch_price_cross", "watch_sma_cross", "price_move_spike"] as const).map((type) =>
            fetchNotifierEvents({ type, limit: 100 }, controller.signal),
          ),
        );
        if (controller.signal.aborted || triggeredFetchController !== controller) return;
        const fetched = results.flatMap((result) =>
          result.status === "fulfilled" ? result.value.events : [],
        );
        if (fetched.length === 0) return;
        setFetchedWatchEvents((previous) => {
          const byId = new Map(previous.map((event) => [event.id, event]));
          for (const event of fetched) byId.set(event.id, event);
          return [...byId.values()];
        });
      } catch {
        // Silent: the store-derived rule ids remain the fallback.
      }
    })();
  };
  onMount(() => refreshTriggeredWatchEvents());
  let wasTriggeredOnly = false;
  createEffect(() => {
    const isTriggeredOnly = triggeredOnly();
    if (isTriggeredOnly && !wasTriggeredOnly) refreshTriggeredWatchEvents();
    wasTriggeredOnly = isTriggeredOnly;
  });
  onCleanup(() => {
    triggeredFetchController?.abort();
    triggeredFetchController = null;
  });
  const isItemTriggered = (item: WatchlistItem): boolean => {
    if (!(item.alerts?.length ?? 0)) return false;
    return item.alerts.some((a) => a.enabled !== false && triggeredRuleIds().has(a.id));
  };
  const triggeredCount = createMemo(() => items().filter((item) => isItemTriggered(item)).length);
  const [addMarket, setAddMarket] = createSignal<WatchlistMarket>("india");
  const [draftSymbol, setDraftSymbol] = createSignal("");
  const [addMessage, setAddMessage] = createSignal<string | null>(null);
  const [adding, setAdding] = createSignal(false);
  const [usaQuery, setUsaQuery] = createSignal("");
  const [usaOpen, setUsaOpen] = createSignal(false);
  const [usaActive, setUsaActive] = createSignal(-1);
  // `rule: null` = create on this item; a stored rule = edit that rule (id preserved by the store patch).
  const [alertDialogTarget, setAlertDialogTarget] = createSignal<{
    item: WatchlistItem;
    rule: WatchlistAlert | null;
  } | null>(null);
  // Two-step inline delete: a confirm is armed per rule (`${itemId}:${ruleId}`)
  // or per symbol for clear-all; the second click calls the store.
  const [confirmingDeleteRule, setConfirmingDeleteRule] = createSignal<string | null>(null);
  const [confirmingClearAllItem, setConfirmingClearAllItem] = createSignal<string | null>(null);
  const [deletingRuleKey, setDeletingRuleKey] = createSignal<string | null>(null);
  const [clearingAllItem, setClearingAllItem] = createSignal<string | null>(null);
  const [alertDeleteError, setAlertDeleteError] = createSignal<string | null>(null);
  // The store's own save error wins; a resolved-false delete has no store
  // error of its own in mocks/edge paths, so it surfaces here too.
  const saveErrorText = createMemo(() => storeError() ?? alertDeleteError());
  const [selectedItemIds, setSelectedItemIds] = createSignal<Set<string>>(
    new Set(persistedUiState.selectedItemIds),
  );
  createEffect(() => {
    writeWatchlistUiState({
      sortMode: sortMode(),
      triggeredOnly: triggeredOnly(),
      selectedItemIds: [...selectedItemIds()],
    });
  });
  const [confirmingBulkDelete, setConfirmingBulkDelete] = createSignal(false);
  const [bulkDeleting, setBulkDeleting] = createSignal(false);
  const bulkCopy = useCopyFeedback();
  const selectedCount = createMemo(() => selectedItemIds().size);
  let addBarEl: HTMLDivElement | undefined;

  const needsIndia = createMemo(() => items().some((item) => !isUsMarket(item.market)));
  // Holding the us hub while the USA segment is merely selected (not only
  // while the picker is open) is intentional: switching segment then lands on
  // a warm frame, so picker options are ready without a fetch stall.
  const needsUs = createMemo(
    () => items().some((item) => isUsMarket(item.market)) || addMarket() === "usa",
  );

  // Ref-counted hub acquire per present universe (≤2 polls, shared with the
  // Market tab) — the USA picker also needs the `us` frame while it is open.
  const [hubRevision, setHubRevision] = createSignal(0);
  let indiaEntry: MarketSnapshotEntry | null = null;
  let usEntry: MarketSnapshotEntry | null = null;
  const attachHub = () => {
    let changed = false;
    if (needsIndia() && !indiaEntry) {
      indiaEntry = acquireMarketSnapshot("all_equity");
      changed = true;
    } else if (!needsIndia() && indiaEntry) {
      releaseMarketSnapshot(indiaEntry);
      indiaEntry = null;
      changed = true;
    }
    if (needsUs() && !usEntry) {
      usEntry = acquireMarketSnapshot("us");
      changed = true;
    } else if (!needsUs() && usEntry) {
      releaseMarketSnapshot(usEntry);
      usEntry = null;
      changed = true;
    }
    if (changed) setHubRevision((n) => n + 1);
  };
  onMount(attachHub);
  createEffect(on([needsIndia, needsUs], () => attachHub()));
  onCleanup(() => {
    releaseMarketSnapshot(indiaEntry);
    releaseMarketSnapshot(usEntry);
    indiaEntry = null;
    usEntry = null;
  });
  const indiaHook = () => {
    hubRevision();
    return indiaEntry?.hook ?? null;
  };
  const usHook = () => {
    hubRevision();
    return usEntry?.hook ?? null;
  };

  const quoteByKey = createMemo(() => {
    const byKey = new Map<string, MarketRow>();
    for (const row of indiaHook()?.rows() ?? []) {
      byKey.set(`india:${row.symbol.toUpperCase()}`, row);
    }
    for (const row of usHook()?.rows() ?? []) {
      byKey.set(`usa:${row.symbol.toUpperCase()}`, row);
    }
    return byKey;
  });

  const rows = createMemo<WatchlistRowVM[]>(() => {
    const byKey = quoteByKey();
    // "Added" keeps insertion order; "Closest first" is a session-only display sort.
    const sourceItems = triggeredOnly() ? items().filter((item) => isItemTriggered(item)) : items();
    const mapped = sourceItems.map((item) => {
      const market = isUsMarket(item.market) ? "usa" : "india";
      return {
        item,
        quote: byKey.get(`${market}:${item.symbol.toUpperCase()}`) ?? null,
        key: item.id || `${market}:${item.symbol}`,
      };
    });
    if (sortMode() !== "closest") return mapped;
    return mapped
      .map((row, index) => {
        const picked = closestAlertProximity(row.item.alerts ?? [], row.quote);
        return {
          row,
          index,
          distancePct: picked?.proximity.distancePct,
          past: picked ? isPastAlertProximity(picked.proximity) : false,
        };
      })
      .sort((a, b) => {
        if (a.distancePct == null && b.distancePct == null) return a.index - b.index;
        if (a.distancePct == null) return 1;
        if (b.distancePct == null) return -1;
        if (a.past !== b.past) return a.past ? 1 : -1;
        if (a.past) return a.index - b.index;
        return a.distancePct - b.distancePct || a.index - b.index;
      })
      .map((entry) => entry.row);
  });

  createEffect(() => {
    if (isLoading() || !(itemsReady() || items().length > 0)) return;
    const ids = new Set(items().map((item) => item.id));
    setSelectedItemIds((previous) => {
      let changed = false;
      const next = new Set<string>();
      for (const id of previous) {
        if (ids.has(id)) next.add(id);
        else changed = true;
      }
      return changed ? next : previous;
    });
  });

  const visibleSelectedAll = createMemo(() => {
    const visible = rows();
    return visible.length > 0 && visible.every((row) => selectedItemIds().has(row.item.id));
  });
  const visibleSelectedSome = createMemo(() =>
    rows().some((row) => selectedItemIds().has(row.item.id)),
  );
  const toggleSelected = (id: string, checked: boolean) => {
    setConfirmingBulkDelete(false);
    setSelectedItemIds((previous) => {
      const next = new Set(previous);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
  };
  const toggleSelectAllVisible = (checked: boolean) => {
    setConfirmingBulkDelete(false);
    const visibleIds = rows().map((row) => row.item.id);
    setSelectedItemIds((previous) => {
      const next = new Set(previous);
      for (const id of visibleIds) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  };
  const clearSelection = () => {
    setConfirmingBulkDelete(false);
    setSelectedItemIds(new Set<string>());
  };
  const deleteSelectedItems = async () => {
    if (bulkDeleting()) return;
    const ids = [...selectedItemIds()];
    if (ids.length === 0) return;
    setBulkDeleting(true);
    try {
      const saved = await storeHandle().removeItems(ids);
      if (!saved) {
        setAlertDeleteError("Could not delete selected symbols.");
        return;
      }
      setSelectedItemIds(new Set<string>());
      setConfirmingBulkDelete(false);
    } catch (failure) {
      setAlertDeleteError(
        failure instanceof Error && failure.message
          ? failure.message
          : "Could not delete selected symbols.",
      );
    } finally {
      setBulkDeleting(false);
    }
  };
  const copySelectedCsv = async () => {
    const byKey = quoteByKey();
    const selectedRows = items()
      .filter((item) => selectedItemIds().has(item.id))
      .map((item) => {
        const market = isUsMarket(item.market) ? "usa" : "india";
        const quote = byKey.get(`${market}:${item.symbol.toUpperCase()}`) ?? null;
        return {
          symbol: item.symbol,
          market: market === "usa" ? "USA" : "INDIA",
          close: quote?.close ?? "",
          change: quote?.change ?? "",
          alerts: item.alerts?.length ?? 0,
        };
      });
    if (selectedRows.length === 0) return;
    await bulkCopy.copyRows(selectedRows, WATCHLIST_BULK_CSV_COLUMNS);
  };

  const delayed = createMemo(() => {
    for (const hook of [indiaHook(), usHook()]) {
      const mode = hook?.updateMode()?.toLowerCase();
      if (mode && mode !== "streaming") return true;
    }
    return false;
  });
  const asOf = createMemo(() => indiaHook()?.asOf() ?? usHook()?.asOf() ?? null);

  const load = async () => {
    try {
      await storeHandle().load();
    } catch {
      // The store surfaces load failures in its own error state.
    } finally {
      setItemsReady(true);
    }
  };
  onMount(() => {
    void load();
  });

  const resolveConflict = async () => {
    try {
      await storeHandle().resolveConflictReload();
    } catch {
      // The store surfaces the failure; the draft stays visible meanwhile.
    }
  };

  const openItem = (item: WatchlistItem) => {
    if (props.onOpenSymbol) props.onOpenSymbol(item);
    else dock.open(item.symbol, "chart", item.market);
  };

  const removeItem = (item: WatchlistItem) => {
    try {
      void Promise.resolve(storeHandle().removeSymbol(item.id)).catch(() => {});
    } catch {
      // The store surfaces save failures in its own error state.
    }
  };

  const manageAlerts = (item: WatchlistItem) => {
    if (props.onManageAlerts) props.onManageAlerts(item);
    else setAlertDialogTarget({ item, rule: null });
  };

  const editAlertRule = (item: WatchlistItem, rule: WatchlistAlert) => {
    // Re-check at click time: an excluded rule never opens the dialog, even
    // if its button was rendered before a state change made it unrepresentable.
    if (watchlistRuleToDialogDraft(rule).excludedFromEdit) return;
    setAlertDialogTarget({ item, rule });
  };

  const deleteKeyOf = (item: WatchlistItem, ruleId: string) => `${item.id}:${ruleId}`;

  const armDeleteRule = (item: WatchlistItem, rule: WatchlistAlert) => {
    setConfirmingClearAllItem(null);
    setConfirmingDeleteRule(deleteKeyOf(item, rule.id));
  };

  const armClearAll = (item: WatchlistItem) => {
    setConfirmingDeleteRule(null);
    setConfirmingClearAllItem(item.id);
  };

  const deleteAlertRule = async (item: WatchlistItem, rule: WatchlistAlert) => {
    const key = deleteKeyOf(item, rule.id);
    if (deletingRuleKey() !== null) return;
    setDeletingRuleKey(key);
    setAlertDeleteError(null);
    try {
      const saved = await storeHandle().removeRule(item.id, rule.id);
      if (!saved) {
        setAlertDeleteError("Could not delete the alert.");
        return;
      }
      if (confirmingDeleteRule() === key) setConfirmingDeleteRule(null);
    } catch (failure) {
      setAlertDeleteError(
        failure instanceof Error && failure.message
          ? failure.message
          : "Could not delete the alert.",
      );
    } finally {
      setDeletingRuleKey(null);
    }
  };

  const toggleRuleEnabledForItem = (item: WatchlistItem, rule: WatchlistAlert, enabled: boolean) => {
    try {
      void Promise.resolve(storeHandle().toggleRuleEnabled(item.id, rule.id, enabled)).catch(() => {});
    } catch {
      // The store surfaces save failures in its own error state.
    }
  };

  const clearAllAlertRules = async (item: WatchlistItem) => {
    if (clearingAllItem() !== null) return;
    const rules = [...(item.alerts ?? [])];
    if (rules.length === 0) return;
    setClearingAllItem(item.id);
    setAlertDeleteError(null);
    try {
      // Bulk = one queued PUT; per-rule removes serialised to one PUT each.
      const saved = await storeHandle().removeRules(
        item.id,
        rules.map((rule) => rule.id),
      );
      if (!saved) {
        setAlertDeleteError("Could not delete all alerts.");
        return;
      }
      if (confirmingClearAllItem() === item.id) setConfirmingClearAllItem(null);
      setConfirmingDeleteRule((current) =>
        current?.startsWith(`${item.id}:`) ? null : current,
      );
    } catch (failure) {
      setAlertDeleteError(
        failure instanceof Error && failure.message
          ? failure.message
          : "Could not delete all alerts.",
      );
    } finally {
      setClearingAllItem(null);
    }
  };

  const alertRulePair = (item: WatchlistItem, rule: WatchlistAlert) => {
    const seed = watchlistRuleToDialogDraft(rule);
    const reason = seed.excludedReason ?? `Edit alert for ${item.symbol}`;
    const key = deleteKeyOf(item, rule.id);
    return (
      <Show
        when={confirmingDeleteRule() === key}
        fallback={
          <>
            <ActionIcon
              size="xs"
              variant="subtle"
              className="shrink-0"
              disabled={seed.excludedFromEdit}
              title={reason}
              aria-label={
                seed.excludedFromEdit
                  ? `Edit alert for ${item.symbol} unavailable: ${reason}`
                  : reason
              }
              data-testid={`watchlist-alert-edit-${item.symbol}-${rule.id}`}
              onClick={() => editAlertRule(item, rule)}
            >
              <IconPencil size={12} />
            </ActionIcon>
            {/* Delete stays enabled for excluded-from-edit rules:
                it is the escape hatch for rules the dialog cannot edit. */}
            <ActionIcon
              size="xs"
              variant="subtle"
              color="error"
              className="shrink-0"
              disabled={deletingRuleKey() !== null || clearingAllItem() !== null}
              title={`Delete alert for ${item.symbol}`}
              aria-label={`Delete alert for ${item.symbol}`}
              data-testid={`watchlist-alert-delete-${item.symbol}-${rule.id}`}
              onClick={() => armDeleteRule(item, rule)}
            >
              <IconTrash size={12} />
            </ActionIcon>
          </>
        }
      >
        <Box className="flex shrink-0 items-center gap-1">
          <Button
            size="xs"
            color="error"
            disabled={deletingRuleKey() === key}
            loading={deletingRuleKey() === key}
            aria-label={`Confirm delete alert for ${item.symbol}`}
            data-testid={`watchlist-alert-delete-confirm-${item.symbol}-${rule.id}`}
            onClick={() => void deleteAlertRule(item, rule)}
          >
            Delete?
          </Button>
          <ActionIcon
            size="xs"
            variant="subtle"
            className="shrink-0"
            disabled={deletingRuleKey() === key}
            aria-label={`Cancel delete alert for ${item.symbol}`}
            data-testid={`watchlist-alert-delete-cancel-${item.symbol}-${rule.id}`}
            onClick={() => setConfirmingDeleteRule(null)}
          >
            <IconX size={12} />
          </ActionIcon>
        </Box>
      </Show>
    );
  };

  const extraRulesForItem = (item: WatchlistItem): WatchlistAlert[] => {
    const market = isUsMarket(item.market) ? "usa" : "india";
    const quote = quoteByKey().get(`${market}:${item.symbol.toUpperCase()}`) ?? null;
    const primary =
      (closestAlertProximity(item.alerts ?? [], quote)?.rule ?? item.alerts?.[0]) as
        | WatchlistAlert
        | undefined;
    return (item.alerts ?? []).filter((rule) => rule !== primary);
  };

  // One popover at a time: each row's Popover is controlled by the open item
  // id. Placement, outside-click dismissal and Escape are @/ui Popover's job.
  const [alertsPopoverItemId, setAlertsPopoverItemId] = createSignal<string | null>(null);
  const alertsPopoverItem = createMemo(() => {
    const itemId = alertsPopoverItemId();
    return itemId ? (items().find((item) => item.id === itemId) ?? null) : null;
  });
  createEffect(() => {
    const item = alertsPopoverItem();
    if (item && (item.alerts?.length ?? 0) <= 1) setAlertsPopoverItemId(null);
  });

  const alertsPopoverBody = (itemId: string) => (
    <Show when={items().find((item) => item.id === itemId)}>
      {(picked) => {
        const popoverItem = picked();
        const popoverMarket = isUsMarket(popoverItem.market) ? "usa" : "india";
        const popoverQuote =
          quoteByKey().get(`${popoverMarket}:${popoverItem.symbol.toUpperCase()}`) ?? null;
        const currency = popoverQuote
          ? descriptorForCurrency(popoverQuote.currency).currencySymbol
          : undefined;
        return (
          <div className="flex min-w-0 flex-col">
            <div className="flex min-w-0 items-center gap-1">
              <Text size="xs" fw={600} className="min-w-0 flex-1">
                {`All alerts · ${popoverItem.symbol}`}
              </Text>
              <ActionIcon
                size="xs"
                variant="subtle"
                className="shrink-0"
                aria-label={`Close all alerts for ${popoverItem.symbol}`}
                data-testid={`watchlist-alerts-popover-close-${popoverItem.symbol}`}
                onClick={() => setAlertsPopoverItemId(null)}
              >
                <IconX size={12} />
              </ActionIcon>
            </div>
            <For each={extraRulesForItem(popoverItem)}>
              {(rule) => {
                // The popover item is captured once, so read the live rule for
                // toggle state (a toggle flips it in the store).
                const liveRule = () =>
                  (picked().alerts ?? []).find((candidate) => candidate.id === rule.id) ?? rule;
                return (
                  <div className="flex min-w-0 items-center gap-2 border-t border-fin-border py-1">
                    <Text size="xs" truncate className="min-w-0 flex-1">
                      {ruleSummary(rule, currency)}
                    </Text>
                    <span className="shrink-0" onClick={(event) => event.stopPropagation()}>
                      <Checkbox
                        size="xs"
                        checked={liveRule().enabled !== false}
                        aria-label={`${liveRule().enabled === false ? "Enable" : "Disable"} ${liveRule().kind} alert for ${popoverItem.symbol}`}
                        data-testid={`watchlist-rule-enabled-${rule.id}`}
                        onChange={(checked) =>
                          toggleRuleEnabledForItem(popoverItem, liveRule(), checked)
                        }
                      />
                    </span>
                    {alertRulePair(popoverItem, rule)}
                  </div>
                );
              }}
            </For>
            <Show
              when={confirmingClearAllItem() === popoverItem.id}
              fallback={
                <Button
                  size="xs"
                  variant="subtle"
                  color="error"
                  className="mt-1 shrink-0"
                  disabled={deletingRuleKey() !== null || clearingAllItem() !== null}
                  aria-label={`Clear all alerts for ${popoverItem.symbol}`}
                  data-testid={`watchlist-alert-clear-all-${popoverItem.symbol}`}
                  onClick={() => armClearAll(popoverItem)}
                >
                  Clear all
                </Button>
              }
            >
              <Box className="mt-1 flex shrink-0 items-center gap-1">
                <Button
                  size="xs"
                  color="error"
                  disabled={clearingAllItem() === popoverItem.id}
                  loading={clearingAllItem() === popoverItem.id}
                  aria-label={`Confirm clear all alerts for ${popoverItem.symbol}`}
                  data-testid={`watchlist-alert-clear-all-confirm-${popoverItem.symbol}`}
                  onClick={() => void clearAllAlertRules(popoverItem)}
                >
                  Clear all?
                </Button>
                <ActionIcon
                  size="xs"
                  variant="subtle"
                  className="shrink-0"
                  disabled={clearingAllItem() === popoverItem.id}
                  aria-label={`Cancel clear all alerts for ${popoverItem.symbol}`}
                  data-testid={`watchlist-alert-clear-all-cancel-${popoverItem.symbol}`}
                  onClick={() => setConfirmingClearAllItem(null)}
                >
                  <IconX size={12} />
                </ActionIcon>
              </Box>
            </Show>
          </div>
        );
      }}
    </Show>
  );

  const saveAlertRule = async (item: WatchlistItem, rule: AlertRuleDraft, editRuleId: string | null) => {
    const draft = alertRuleDraftToStoreDraft(rule);
    // Resolving at optimistic apply (not server ack) is what closes the
    // dialog immediately; a later PUT failure rolls back in the store queue
    // and surfaces via storeError in the banner below.
    if (editRuleId) {
      const patch: WatchlistRulePatch = {
        kind: draft.kind,
        enabled: draft.enabled,
        cooldown_sec: draft.cooldown_sec,
        severity_floor: draft.severity_floor,
        telegram: draft.telegram,
        params: draft.params,
      };
      const applied = await storeHandle().updateRuleOptimistic(item.id, editRuleId, patch);
      if (!applied) throw new Error("Could not save the alert.");
      return;
    }
    const applied = await storeHandle().addRuleOptimistic(item.id, draft);
    if (!applied) throw new Error("Could not save the alert.");
  };

  // The Show `when` value itself is the dialog target — a boolean `when`
  // would collapse the {item, rule} pair to `true` and lose both.
  const alertTarget = createMemo(() => (props.onManageAlerts ? null : alertDialogTarget()));

  const isDuplicate = (symbol: string, market: WatchlistMarket) =>
    items().some(
      (item) =>
        item.symbol.toUpperCase() === symbol &&
        isUsMarket(item.market) === isUsMarket(market),
    );

  const refocusAddField = () => {
    queueMicrotask(() => {
      addBarEl
        ?.querySelector<HTMLElement>(
          '[data-testid="watchlist-add-symbol"] input, input[data-testid="watchlist-add-symbol"]',
        )
        ?.focus();
    });
  };

  const handleAdd = async () => {
    const symbol = draftSymbol().trim().toUpperCase();
    if (!symbol || adding()) return;
    const market = addMarket();
    if (isDuplicate(symbol, market)) {
      setAddMessage(`${symbol} already in your watchlist`);
      return;
    }
    setAdding(true);
    setAddMessage(null);
    try {
      // No exchange is forwarded: the store item shape has no exchange field
      // and the API canonical PUT rebuild keeps only id/symbol/market/alerts,
      // so a picked USA row's exchange is display-only in the picker.
      const saved = await storeHandle().addSymbol(symbol, market);
      if (!saved) throw new Error("Could not add the symbol.");
      setDraftSymbol("");
      setUsaQuery("");
      setUsaActive(-1);
      refocusAddField();
    } catch (addError) {
      setAddMessage(addError instanceof Error ? addError.message : "Could not add the symbol.");
    } finally {
      setAdding(false);
    }
  };

  const switchAddMarket = (value: string) => {
    const market = value === "usa" ? "usa" : "india";
    setAddMarket(market);
    // A draft typed against the other universe is meaningless.
    setDraftSymbol("");
    setUsaQuery("");
    setUsaOpen(false);
    setUsaActive(-1);
    setAddMessage(null);
  };

  const usaOptions = createMemo(() => searchUsHubRows(usaQuery(), usHook()?.rows() ?? []));
  const usaListVisible = () => usaOpen() && usaOptions().length > 0;
  const usaOptionId = (index: number) => `watchlist-add-symbol-option-${index}`;

  const moveUsaActive = (delta: 1 | -1) => {
    const length = usaOptions().length;
    if (length === 0) return;
    setUsaActive((current) => {
      if (current < 0) return delta === 1 ? 0 : length - 1;
      return Math.max(0, Math.min(length - 1, current + delta));
    });
  };

  const pickUsaRow = (row: MarketRow) => {
    setDraftSymbol(row.symbol.toUpperCase());
    setUsaQuery(row.symbol);
    setUsaOpen(false);
    setUsaActive(-1);
    setAddMessage(null);
  };

  const commitUsaQuery = () => {
    const query = usaQuery().trim().toUpperCase();
    if (!query) return;
    setDraftSymbol(query);
    setUsaOpen(false);
    setUsaActive(-1);
    setAddMessage(null);
  };

  const columns: Array<TableColumnDef<WatchlistRowVM>> = [
    {
      id: "__bulk_select",
      header: () => (
        <Checkbox
          size="xs"
          aria-label="Select all visible rows"
          data-testid="watchlist-select-all"
          checked={visibleSelectedAll()}
          indeterminate={visibleSelectedSome() && !visibleSelectedAll()}
          onChange={(checked) => toggleSelectAllVisible(checked)}
        />
      ),
      size: 36,
      enableSorting: false,
      accessorFn: (row) => row.item.id,
      meta: { align: "center" },
      cell: ({ row }) => (
        <Box
          className="flex justify-center"
          onClick={(event: MouseEvent) => event.stopPropagation()}
        >
          <Checkbox
            size="xs"
            aria-label={`Select ${row.original.item.symbol} for watchlist`}
            data-testid={`watchlist-select-${row.original.item.symbol}`}
            checked={selectedItemIds().has(row.original.item.id)}
            onChange={(checked) => toggleSelected(row.original.item.id, checked)}
          />
        </Box>
      ),
    },
    {
      id: "symbol",
      header: "SYMBOL",
      size: 248,
      accessorFn: (row) => row.item.symbol,
      enableSorting: false,
      meta: { align: "left" },
      cell: ({ row }) => {
        const vm = row.original;
        const item = vm.item;
        const quote = vm.quote;
        const name = quote?.name ?? "";
        const exchange = quote?.exchange ?? (isUsMarket(item.market) ? "NASDAQ" : "NSE");
        return (
          <Box className="flex min-w-0 items-center gap-1">
            <SymbolAvatar
              symbol={item.symbol}
              name={name || undefined}
              logoid={quote?.logoid}
              size={16}
            />
            <SymbolLink
              symbol={item.symbol}
              market={exchange}
              testId={`watchlist-symbol-${item.symbol}`}
              chartTestId={`watchlist-chart-${item.symbol}`}
              size="xs"
              weight={600}
              className="min-w-0 flex-[1_1_auto]"
              inAppText
              tvLink
              tvIcon
              showChart
              showCopy
              showOptions={Boolean(quote?.fno) && !quote?.etf && hasIndianOptionsChain(quote?.exchange)}
              onTextClick={() => openItem(item)}
              onOpen={() => openItem(item)}
            />
            {name ? (
              <Text
                size="xs"
                truncate
                c="dimmed"
                title={name}
                data-testid={`watchlist-name-${item.symbol}`}
                className="block max-w-[110px] shrink"
              >
                {name}
              </Text>
            ) : null}
            {quote?.fno && !quote.etf ? (
              <Badge
                size="xs"
                variant="light"
                color="info"
                className="shrink-0"
                data-testid={`watchlist-fno-${item.symbol}`}
              >
                F&O
              </Badge>
            ) : null}
            {quote?.etf ? (
              <Badge
                size="xs"
                variant="light"
                color="default"
                className="shrink-0"
                data-testid={`watchlist-etf-${item.symbol}`}
              >
                ETF
              </Badge>
            ) : null}
            <Badge
              size="xs"
              variant="light"
              color="default"
              className="shrink-0"
              data-testid={`watchlist-market-${item.symbol}`}
            >
              {isUsMarket(item.market) ? "USA" : "INDIA"}
            </Badge>
          </Box>
        );
      },
    },
    {
      id: "price",
      header: "PRICE",
      size: 84,
      accessorFn: (row) => row.quote?.close ?? null,
      enableSorting: false,
      meta: { align: "right" },
      cell: ({ row }) => {
        const vm = row.original;
        const quote = vm.quote;
        if (!quote || !finite(quote.close)) {
          return (
            <DashCell
              testId={`watchlist-dash-${vm.item.symbol}-price`}
              title="No quote in the current snapshot"
            />
          );
        }
        const descriptor = descriptorForCurrency(quote.currency);
        return (
          <FlashValue
            value={quote.close}
            flashKey={`watchlist-price-${vm.item.symbol}`}
            testId={`watchlist-price-${vm.item.symbol}`}
            align="right"
          >
            <Text size="xs" fw={600} className="font-mono tabular-nums">
              {descriptor.currencySymbol}
              {formatPrice(quote.close, descriptor)}
            </Text>
          </FlashValue>
        );
      },
    },
    {
      id: "change",
      header: "CHANGE",
      size: 76,
      accessorFn: (row) => row.quote?.change ?? null,
      enableSorting: false,
      meta: { align: "right" },
      cell: ({ row }) => {
        const vm = row.original;
        const quote = vm.quote;
        if (!quote || !finite(quote.change)) {
          return (
            <DashCell
              testId={`watchlist-dash-${vm.item.symbol}-change`}
              title="No quote in the current snapshot"
            />
          );
        }
        return (
          <FlashValue
            value={quote.change}
            flashKey={`watchlist-change-${vm.item.symbol}`}
            testId={`watchlist-change-${vm.item.symbol}`}
            align="right"
          >
            <Text size="xs" fw={600} c={pctColor(quote.change)} className="font-mono tabular-nums">
              {fmtPct(quote.change)}
            </Text>
          </FlashValue>
        );
      },
    },
    {
      id: "vs_sma20",
      header: "VS SMA20",
      size: 84,
      accessorFn: (row) => vsSma20Pct(row.quote),
      enableSorting: false,
      meta: { align: "right" },
      cell: ({ row }) => {
        const vm = row.original;
        const value = vsSma20Pct(vm.quote);
        if (value === null) {
          return (
            <DashCell
              testId={`watchlist-dash-${vm.item.symbol}-vs-sma20`}
              title="No quote in the current snapshot"
            />
          );
        }
        return (
          <Text
            size="xs"
            c={pctColor(value)}
            className="font-mono tabular-nums"
            data-testid={`watchlist-vs-sma20-${vm.item.symbol}`}
          >
            {fmtPct(value)}
          </Text>
        );
      },
    },
    {
      id: "week52",
      header: "52W",
      size: 64,
      accessorFn: (row) => row.quote?.pos52w ?? null,
      enableSorting: false,
      meta: { align: "center" },
      cell: ({ row }) => (
        <Week52Bar quote={row.original.quote} symbol={row.original.item.symbol} />
      ),
    },
    {
      id: "alerts",
      header: "ALERTS",
      size: 248,
      accessorFn: (row) => row.item.alerts?.length ?? 0,
      enableSorting: false,
      meta: { align: "center" },
      cell: ({ row }) => {
        const item = row.original.item;
        const count = item.alerts?.length ?? 0;
        const closest = closestAlertProximity(item.alerts ?? [], row.original.quote);
        const primaryRule = (closest?.rule ?? item.alerts?.[0]) as WatchlistAlert | undefined;
        const extraRules = (item.alerts ?? []).filter((rule) => rule !== primaryRule);
        return (
          <Box
            className="flex min-w-0 flex-nowrap items-center justify-center gap-1"
            data-testid={`watchlist-alerts-cell-${item.symbol}`}
          >
            <ActionIcon
              size="xs"
              variant="subtle"
              className="shrink-0"
              aria-label={`Manage alerts for ${item.symbol}`}
              data-testid={`watchlist-alerts-${item.symbol}`}
              onClick={() => manageAlerts(item)}
            >
              <IconBellRinging size={12} />
            </ActionIcon>
            <Show
              when={count > 0}
              fallback={<DashCell testId={`watchlist-dash-${item.symbol}-alerts`} />}
            >
              <Show
                when={count > 1 && !props.onManageAlerts}
                fallback={
                  <Badge
                    size="xs"
                    variant="light"
                    color="info"
                    className="shrink-0"
                    title={`Alerts · ${count}`}
                    data-testid={`watchlist-alerts-count-${item.symbol}`}
                  >
                    {`${count}`}
                  </Badge>
                }
              >
                <Popover
                  opened={alertsPopoverItemId() === item.id}
                  onChange={(opened) => setAlertsPopoverItemId(opened ? item.id : null)}
                  onClose={() => setAlertsPopoverItemId(null)}
                  position="bottom-end"
                  offset={4}
                  width={264}
                >
                  <PopoverTarget>
                    <button
                      type="button"
                      className="shrink-0 cursor-pointer p-0"
                      aria-label={`Show all alerts for ${item.symbol}`}
                    >
                      <Badge
                        size="xs"
                        variant="light"
                        color="info"
                        className="shrink-0"
                        title={`Alerts · ${count}`}
                        data-testid={`watchlist-alerts-count-${item.symbol}`}
                      >
                        {`${count}`}
                      </Badge>
                    </button>
                  </PopoverTarget>
                  <Portal>
                    <PopoverDropdown
                      role="dialog"
                      aria-label={`All alerts for ${item.symbol}`}
                      data-testid={`watchlist-alerts-popover-${item.symbol}`}
                      p={2}
                    >
                      <div className="max-h-[70vh] overflow-auto">
                        {alertsPopoverBody(item.id)}
                      </div>
                    </PopoverDropdown>
                  </Portal>
                </Popover>
              </Show>
            </Show>
            <Show when={closest}>
              {(picked) => {
                const { rule: closestRule, proximity } = picked();
                const quote = row.original.quote;
                const fillClass =
                  proximity.band === "close"
                    ? "bg-fin-negative"
                    : proximity.band === "near"
                      ? "bg-fin-warning"
                      : "bg-fin-text-muted";
                const labelColor =
                  proximity.band === "close"
                    ? "error"
                    : proximity.band === "near"
                      ? "warning"
                      : "dimmed";
                const title = quote ? alertProximityTitle(closestRule, proximity, quote) : "";
                const summaries = extraRules
                  .map((rule) =>
                    ruleSummary(
                      rule,
                      quote ? descriptorForCurrency(quote.currency).currencySymbol : undefined,
                    ),
                  )
                  .join(" · ");
                return (
                  <div
                    className="flex min-w-0 flex-nowrap items-center gap-1"
                    data-testid={`watchlist-alert-proximity-${item.symbol}`}
                    title={title}
                  >
                    <div
                      role="img"
                      aria-label={title}
                      data-testid={`watchlist-alert-proximity-bar-${item.symbol}`}
                      className="h-1 w-10 shrink-0 overflow-hidden rounded bg-fin-border"
                    >
                      <div
                        className={`h-full ${fillClass}`}
                        style={{ width: `${proximity.progress * 100}%` }}
                      />
                    </div>
                    <Text
                      size="xs"
                      c={labelColor}
                      fw={proximity.band === "close" ? 700 : 600}
                      className="min-w-0 truncate font-mono tabular-nums"
                      data-testid={`watchlist-alert-proximity-label-${item.symbol}`}
                    >
                      {alertProximityLabel(closestRule, proximity)}
                    </Text>
                    <Show when={count > 1}>
                      <Text
                        size="xs"
                        c="dimmed"
                        className="shrink-0"
                        title={summaries || undefined}
                        data-testid={`watchlist-alert-proximity-more-${item.symbol}`}
                      >{`+${count - 1}`}</Text>
                    </Show>
                  </div>
                );
              }}
            </Show>
            <Show when={!props.onManageAlerts}>
              <Show when={primaryRule}>{(rule) => alertRulePair(item, rule())}</Show>
            </Show>
          </Box>
        );

      },
    },
    {
      id: "actions",
      header: "",
      size: 40,
      accessorFn: (row) => row.item.symbol,
      enableSorting: false,
      meta: { align: "center" },
      cell: ({ row }) => {
        const item = row.original.item;
        return (
          <ActionIcon
            size="xs"
            variant="subtle"
            aria-label={`Remove ${item.symbol} from watchlist`}
            data-testid={`watchlist-remove-${item.symbol}`}
            onClick={() => removeItem(item)}
          >
            <IconX size={12} />
          </ActionIcon>
        );
      },
    },
  ];

  // Deliberately not @/ui Select: this is an editable combobox with free-text
  // commit (Enter accepts a typed symbol even when the hub has no matching
  // row) and each option carries three fields (symbol, name, exchange).
  // Select only commits a known option and flattens every row to one label;
  // Popover/Menu would stamp aria-haspopup="dialog"/"menu" on the input
  // instead of the combobox contract it needs. The listbox therefore stays
  // local, with the combobox/option aria wiring spelled out below.
  const usaPicker = (
    <div className="relative inline-block w-[220px]">
      <TextInput
        size="xs"
        value={usaQuery()}
        onChange={(value) => {
          setUsaQuery(value);
          setUsaOpen(true);
          setUsaActive(-1);
          setDraftSymbol("");
        }}
        onFocus={() => setUsaOpen(true)}
        onBlur={() => window.setTimeout(() => setUsaOpen(false), 150)}
        onKeyDown={(event) => {
          if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            setUsaOpen(true);
            moveUsaActive(event.key === "ArrowDown" ? 1 : -1);
          } else if (event.key === "Home" && usaListVisible()) {
            event.preventDefault();
            setUsaActive(0);
          } else if (event.key === "End" && usaListVisible()) {
            event.preventDefault();
            setUsaActive(usaOptions().length - 1);
          } else if (event.key === "Enter") {
            event.preventDefault();
            const active = usaActive();
            const picked = usaListVisible() ? usaOptions()[active] : undefined;
            if (picked) pickUsaRow(picked);
            else commitUsaQuery();
          } else if (event.key === "Escape") {
            setUsaOpen(false);
            setUsaActive(-1);
          }
        }}
        placeholder="Symbol"
        aria-label="Symbol"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={usaListVisible()}
        aria-controls={usaListVisible() ? "watchlist-add-symbol-list" : undefined}
        aria-activedescendant={
          usaListVisible() && usaActive() >= 0 ? usaOptionId(usaActive()) : undefined
        }
        data-testid="watchlist-add-symbol"
        style={{ width: "100%" }}
      />
      <Show when={usaListVisible()}>
        <div
          id="watchlist-add-symbol-list"
          role="listbox"
          aria-label="USA symbols"
          data-testid="watchlist-add-symbol-list"
          className="absolute left-0 top-full z-50 mt-0.5 max-h-[240px] w-full overflow-y-auto rounded border border-fin-border bg-fin-surface"
        >
          <For each={usaOptions()}>
            {(row, index) => (
              <button
                type="button"
                id={usaOptionId(index())}
                role="option"
                tabIndex={-1}
                aria-selected={index() === usaActive()}
                data-active={index() === usaActive() ? "1" : undefined}
                data-testid={`watchlist-add-symbol-option-${row.symbol}`}
                className={`flex w-full items-center gap-2 px-2 py-1.5 text-left text-ui-micro text-fin-text hover:text-fin-primary ${index() === usaActive() ? "text-fin-primary" : ""}`}
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => setUsaActive(index())}
                onClick={() => pickUsaRow(row)}
              >
                <span className="font-semibold">{row.symbol}</span>
                <Show when={row.name}>
                  <span className="text-fin-text-muted">{row.name}</span>
                </Show>
                <Show when={row.exchange}>
                  <span className="text-fin-text-muted">{row.exchange}</span>
                </Show>
              </button>
            )}
          </For>
        </div>
      </Show>
    </div>
  );

  return (
    <div
      ref={(el) => (addBarEl = el)}
      className="flex min-h-0 flex-1 flex-col gap-2"
      data-testid="watchlist-panel"
    >
      <ToolbarRow gap={8} data-testid="watchlist-toolbar">
        <div role="group" aria-label="Market for new symbol">
          <SegmentedControl
            size="xs"
            value={addMarket()}
            onChange={switchAddMarket}
            data={[
              { value: "india", label: "India" },
              { value: "usa", label: "USA" },
            ]}
            data-testid="watchlist-add-market"
          />
        </div>
        <Show when={addMarket() === "india"} fallback={usaPicker}>
          <SymbolAutocomplete
            compact
            label="Symbol"
            width={220}
            value={draftSymbol()}
            testid="watchlist-add-symbol"
            onChange={(symbol) => {
              setDraftSymbol(symbol);
              setAddMessage(null);
            }}
          />
        </Show>
        <Button
          size="sm"
          disabled={!draftSymbol().trim() || atCap() || adding()}
          loading={adding()}
          onClick={() => void handleAdd()}
          data-testid="watchlist-add-button"
        >
          Add
        </Button>
        <Box className="ml-auto flex items-center gap-2">
          <div role="group" aria-label="Triggered alerts">
            <SegmentedControl
              size="xs"
              value={triggeredOnly() ? "triggered" : "all"}
              onChange={(value) => setTriggeredOnly(value === "triggered")}
              data={[
                { value: "all", label: "All" },
                {
                  value: "triggered",
                  label:
                    triggeredCount() > 0
                      ? `Triggered today (${triggeredCount()})`
                      : "Triggered today",
                },
              ]}
              data-testid="watchlist-triggered-filter"
            />
          </div>
          <div role="group" aria-label="Watchlist order">
            <SegmentedControl
              size="xs"
              value={sortMode()}
              onChange={(value) => setSortMode(value === "closest" ? "closest" : "added")}
              data={[
                { value: "added", label: "Added" },
                { value: "closest", label: "Closest first" },
              ]}
              data-testid="watchlist-sort-mode"
            />
          </div>
          <Show when={delayed()}>
            <Badge size="xs" variant="light" color="warning" data-testid="watchlist-delayed">
              Delayed
            </Badge>
          </Show>
          <Show when={asOf()}>
            {(value) => (
              <Text size="xs" c="dimmed" data-testid="watchlist-as-of">
                {`As of ${value()}`}
              </Text>
            )}
          </Show>
          <Text size="xs" c="dimmed" data-testid="watchlist-count">
            {`${items().length} of ${maxSymbols()} symbols`}
          </Text>
        </Box>
      </ToolbarRow>

      <Show when={selectedCount() > 0}>
        <div
          role="group"
          aria-label="Bulk actions"
          data-testid="watchlist-bulk-bar"
          className="flex flex-shrink-0 flex-wrap items-center gap-2 rounded-sm border border-fin-border bg-fin-surface px-2 py-1"
        >
          <Text size="xs" fw={600} data-testid="watchlist-bulk-count">
            {`${selectedCount()} selected`}
          </Text>
          <Show
            when={confirmingBulkDelete()}
            fallback={
              <Button
                size="xs"
                variant="light"
                color="error"
                aria-label="Delete selected watchlist items"
                data-testid="watchlist-bulk-delete"
                onClick={() => setConfirmingBulkDelete(true)}
              >
                Delete
              </Button>
            }
          >
            <Box className="flex shrink-0 items-center gap-1">
              <Button
                size="xs"
                color="error"
                disabled={bulkDeleting()}
                loading={bulkDeleting()}
                aria-label="Confirm delete selected watchlist items"
                data-testid="watchlist-bulk-delete-confirm"
                onClick={() => void deleteSelectedItems()}
              >
                Delete?
              </Button>
              <ActionIcon
                size="xs"
                variant="subtle"
                className="shrink-0"
                disabled={bulkDeleting()}
                aria-label="Cancel delete selected watchlist items"
                data-testid="watchlist-bulk-delete-cancel"
                onClick={() => setConfirmingBulkDelete(false)}
              >
                <IconX size={12} />
              </ActionIcon>
            </Box>
          </Show>
          <Button
            size="xs"
            variant="subtle"
            aria-label="Copy selected rows as CSV"
            data-testid="watchlist-bulk-copy"
            onClick={() => void copySelectedCsv()}
          >
            Copy CSV
          </Button>
          <Show when={bulkCopy.copyMsg()}>
            <div role="status" data-testid="watchlist-bulk-copy-status">
              <Text size="xs" c={bulkCopy.copyFailed() ? "error" : "success"}>
                {bulkCopy.copyMsg()}
              </Text>
            </div>
          </Show>
          <ActionIcon
            size="xs"
            variant="subtle"
            className="ml-auto shrink-0"
            aria-label="Clear selection"
            data-testid="watchlist-bulk-clear"
            onClick={clearSelection}
          >
            <IconX size={12} />
          </ActionIcon>
        </div>
      </Show>

      <Show when={addMessage()}>
        {(message) => (
          <div role="status" data-testid="watchlist-add-message">
            <Text size="xs" c="warning">
              {message()}
            </Text>
          </div>
        )}
      </Show>

      <Show when={hasConflict()}>
        <div
          role="alert"
          data-testid="watchlist-conflict"
          className="flex flex-wrap items-center gap-2"
        >
          <Text size="xs" c="warning" fw={600}>
            Watchlist changed in another tab.
          </Text>
          <Button
            size="xs"
            variant="subtle"
            onClick={() => void resolveConflict()}
            data-testid="watchlist-conflict-reload"
          >
            Reload
          </Button>
        </div>
      </Show>

      <Show when={!hasConflict() && saveErrorText() && items().length > 0}>
        <div role="alert" data-testid="watchlist-save-error">
          <Text size="xs" c="error">
            {saveErrorText()}
          </Text>
        </div>
      </Show>

      <Show when={isLoading() && items().length === 0}>
        <div role="status" data-testid="watchlist-loading" className="flex flex-col gap-1 p-1">
          <span class="sr-only">Loading watchlist…</span>
          <For each={[0, 1, 2, 3, 4]}>
            {() => (
              <div aria-hidden="true">
                <Skeleton h={28} />
              </div>
            )}
          </For>
        </div>
      </Show>

      <Show when={!isLoading() && storeError() && items().length === 0}>
        <ErrorAlert
          title="Watchlist unavailable"
          message={storeError() ?? "Failed to load watchlist"}
          withRetry
          onRetry={() => void load()}
          data-testid="watchlist-error"
        />
      </Show>

      <Show when={!isLoading() && !storeError() && items().length === 0}>
        <div data-testid="watchlist-empty" className="p-4">
          <Text size="xs" c="dimmed">
            No symbols yet — add one above
          </Text>
        </div>
      </Show>

      <Show
        when={
          triggeredOnly() && !isLoading() && !storeError() && items().length > 0 && rows().length === 0
        }
      >
        <div data-testid="watchlist-triggered-empty" className="p-4">
          <Text size="xs" c="dimmed">
            No triggered alerts yet
          </Text>
        </div>
      </Show>

      <Show when={rows().length > 0}>
        <div
          data-testid="watchlist-table-scroll"
          className="flex min-h-0 flex-1 flex-col overflow-hidden"
        >
          <TanStackTable
            data={rows()}
            columns={columns}
            dense
            stickyHeader
            fillContainer
            rowWindowSize={80}
            tableId="watchlist.grid"
            ariaLabel="Watchlist"
            enableSorting={false}
            getRowKey={(row) => row.key}
            getRowTestId={(row) => `watchlist-row-${row.item.symbol}`}
            onRowClick={(row) => openItem(row.item)}
          />
        </div>
      </Show>

      <Show when={alertTarget()}>
        {(target) => {
          // Capture once: reading the accessor in reactive child props
          // re-runs after disposal and throws stale-<Show> access on close.
          const { item, rule } = target();
          return (
            <Suspense fallback={null}>
              <AlertRuleDialog
                opened
                onClose={() => setAlertDialogTarget(null)}
                symbol={item.symbol}
                market={item.market}
                initialRule={rule ? watchlistRuleToDialogDraft(rule).draft : null}
                onSave={(draft) => saveAlertRule(item, draft, rule?.id ?? null)}
              />
            </Suspense>
          );
        }}
      </Show>
    </div>
  );
}
