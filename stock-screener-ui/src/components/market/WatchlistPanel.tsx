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
import { isUsMarket, useSymbolDock } from "../common/symbolDockContext";
import {
  acquireMarketSnapshot,
  releaseMarketSnapshot,
  type MarketSnapshotEntry,
} from "../window/panels/marketSnapshotHub";
import type { MarketRow } from "../../types/marketScreener";
import { descriptorForCurrency, formatPrice } from "../../config/marketUniverses";
import { WATCHLIST_MAX_SYMBOLS } from "@/api/watchlist";
import {
  useWatchlistStore,
  type WatchlistAlert,
  type WatchlistItem,
  type WatchlistMarket,
  type WatchlistRuleDraft,
  type WatchlistRulePatch,
  type WatchlistStoreHandle,
} from "@/state/watchlistStore";
import { IconBellRinging, IconX } from "@/ui/icons";
import type { AlertRuleDraft, AlertRuleDialogExistingRule } from "./AlertRuleDialog";
import {
  closestAlertProximity,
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
   * `store.addRuleOptimistic`, and per-rule edits (`updateRuleOptimistic`,
   * id preserved), per-rule deletes and clear-all live in that dialog's
   * existing-rules list, not in the table cell.
   */
  onManageAlerts?: (item: WatchlistItem) => void;
  /** Symbol cap override; defaults to `WATCHLIST_MAX_SYMBOLS` (api/watchlist). */
  maxSymbols?: number;
}

export type { WatchlistItem, WatchlistMarket };

const DASH = "–";

function finite(value: number | null | undefined): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function fmtPct(value: number | null | undefined): string {
  if (!finite(value)) return DASH;
  return `${value > 0 ? "+" : ""}${value.toFixed(2)}%`;
}

function pctColor(value: number | null | undefined): "success" | "error" | undefined {
  if (!finite(value)) return undefined;
  return value >= 0 ? "success" : "error";
}

function alertProximityLabel(rule: AlertProximityRuleInput, proximity: AlertProximity): string {
  const kind = rule.kind === "sma20_daily_cross" ? "sma_cross" : rule.kind;
  if (kind === "sma_cross") {
    const period = rule.params?.period ?? 20;
    return `${Math.abs(proximity.distancePct).toFixed(1)}% to SMA${period} cross`;
  }
  if (proximity.distancePct < 0) return "past trigger";
  return `${Math.abs(proximity.distancePct).toFixed(1)}% away`;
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
    return proximity.distancePct < 0
      ? `Closest alert: ${amount} past trigger`
      : `Closest alert: ${amount} to trigger`;
  }
  if (proximity.displayPctPoints != null) {
    return proximity.displayPctPoints > 0
      ? `Closest alert: ${proximity.displayPctPoints.toFixed(1)}pt to trigger`
      : "Closest alert: past trigger";
  }
  return `Closest alert: ${alertProximityLabel(rule, proximity)}`;
}

/**
 * One-line summary of a stored rule for the manage dialog's existing-rules
 * list. The dialog cannot read `WatchlistAlert`, so the panel owns this
 * rendering of kind + params + market currency.
 */
function watchlistAlertLabel(rule: WatchlistAlert, market: WatchlistMarket): string {
  const prefix = isUsMarket(market) ? "$" : "₹";
  // Captured as string first: the exhaustive switch would narrow the
  // default branch's `rule` to `never` under strict TS. The switch itself
  // stays on `rule.kind` so each case keeps its params narrowing.
  const kind: string = rule.kind;
  let label: string;
  switch (rule.kind) {
    case "price_above":
      label =
        rule.params.threshold != null
          ? `Price above ${prefix}${rule.params.threshold}`
          : "Price above";
      break;
    case "price_below":
      label =
        rule.params.threshold != null
          ? `Price below ${prefix}${rule.params.threshold}`
          : "Price below";
      break;
    case "price_crosses":
      label =
        rule.params.threshold != null
          ? `Price crosses ${prefix}${rule.params.threshold}`
          : "Price crosses";
      break;
    case "pct_move_1m":
    case "pct_move_5m":
    case "pct_move_day": {
      const moveWindow =
        rule.kind === "pct_move_1m" ? "1m" : rule.kind === "pct_move_5m" ? "5m" : "day";
      label =
        rule.params.threshold_pct != null
          ? `Move in ${moveWindow} ${rule.params.threshold_pct}%`
          : `Move in ${moveWindow} (catalog default)`;
      break;
    }
    case "sma_cross": {
      const period = rule.params.period ?? 20;
      label = `SMA${period} ${
        rule.params.direction === "below" ? "crosses below" : "crosses above"
      }`;
      break;
    }
    default:
      label = kind;
      break;
  }
  return rule.enabled ? label : `${label} · disabled`;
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
    enabled: true,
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
 * disabled rules (dialog drafts are `enabled: true`), non-default SMA
 * timeframe/period, non-default hysteresis, pct direction up/down, pct
 * rules still following the catalog threshold, telegram opted in below a
 * high/critical floor, and out-of-bounds stored values.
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

  if (!rule.enabled) {
    return excluded("Disabled alert — the dialog only edits enabled alerts.");
  }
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
    enabled: true,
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

  const [sortMode, setSortMode] = createSignal<"added" | "closest">("added");
  const [addMarket, setAddMarket] = createSignal<WatchlistMarket>("india");
  const [draftSymbol, setDraftSymbol] = createSignal("");
  const [addMessage, setAddMessage] = createSignal<string | null>(null);
  const [adding, setAdding] = createSignal(false);
  const [usaQuery, setUsaQuery] = createSignal("");
  const [usaOpen, setUsaOpen] = createSignal(false);
  // `rule: null` = create on this item; a stored rule = edit that rule (id preserved by the store patch).
  const [alertDialogTarget, setAlertDialogTarget] = createSignal<{
    item: WatchlistItem;
    rule: WatchlistAlert | null;
  } | null>(null);
  // Delete confirms live in the manage dialog; these keys only guard the
  // store calls below against concurrent invocation while one is in flight.
  const [deletingRuleKey, setDeletingRuleKey] = createSignal<string | null>(null);
  const [clearingAllItem, setClearingAllItem] = createSignal<string | null>(null);
  // Delete failures surface only inside the manage dialog (the panel
  // handlers throw), so the banner shows store save errors alone.
  const saveErrorText = createMemo(() => storeError());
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

  const rows = createMemo<WatchlistRowVM[]>(() => {
    const byKey = new Map<string, MarketRow>();
    for (const row of indiaHook()?.rows() ?? []) {
      byKey.set(`india:${row.symbol.toUpperCase()}`, row);
    }
    for (const row of usHook()?.rows() ?? []) {
      byKey.set(`usa:${row.symbol.toUpperCase()}`, row);
    }
    // "Added" keeps insertion order; "Closest first" is a session-only display sort.
    const mapped = items().map((item) => {
      const market = isUsMarket(item.market) ? "usa" : "india";
      return {
        item,
        quote: byKey.get(`${market}:${item.symbol.toUpperCase()}`) ?? null,
        key: item.id || `${market}:${item.symbol}`,
      };
    });
    if (sortMode() !== "closest") return mapped;
    return mapped
      .map((row, index) => ({
        row,
        index,
        distancePct: closestAlertProximity(row.item.alerts ?? [], row.quote)?.proximity
          .distancePct,
      }))
      .sort((a, b) => {
        if (a.distancePct == null && b.distancePct == null) return a.index - b.index;
        if (a.distancePct == null) return 1;
        if (b.distancePct == null) return -1;
        return a.distancePct - b.distancePct || a.index - b.index;
      })
      .map((entry) => entry.row);
  });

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

  // Called only from the manage dialog's existing-rules list. Failures throw
  // so the dialog keeps the list open with its own error as the only surface.
  const deleteAlertRule = async (item: WatchlistItem, rule: WatchlistAlert) => {
    if (deletingRuleKey() !== null) return;
    setDeletingRuleKey(`${item.id}:${rule.id}`);
    try {
      const saved = await storeHandle().removeRule(item.id, rule.id);
      if (!saved) throw new Error("Could not delete the alert.");
    } catch (failure) {
      throw failure instanceof Error && failure.message
        ? failure
        : new Error("Could not delete the alert.");
    } finally {
      setDeletingRuleKey(null);
    }
  };

  const clearAllAlertRules = async (item: WatchlistItem) => {
    if (clearingAllItem() !== null) return;
    const rules = [...(item.alerts ?? [])];
    if (rules.length === 0) return;
    setClearingAllItem(item.id);
    try {
      // Bulk = one queued PUT; per-rule removes serialised to one PUT each.
      const saved = await storeHandle().removeRules(
        item.id,
        rules.map((rule) => rule.id),
      );
      if (!saved) throw new Error("Could not delete all alerts.");
    } catch (failure) {
      throw failure instanceof Error && failure.message
        ? failure
        : new Error("Could not delete all alerts.");
    } finally {
      setClearingAllItem(null);
    }
  };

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
    setAddMessage(null);
  };

  const usaOptions = createMemo(() => searchUsHubRows(usaQuery(), usHook()?.rows() ?? []));

  const pickUsaRow = (row: MarketRow) => {
    setDraftSymbol(row.symbol.toUpperCase());
    setUsaQuery(row.symbol);
    setUsaOpen(false);
    setAddMessage(null);
  };

  const commitUsaQuery = () => {
    const query = usaQuery().trim().toUpperCase();
    if (!query) return;
    setDraftSymbol(query);
    setUsaOpen(false);
    setAddMessage(null);
  };

  const columns: Array<TableColumnDef<WatchlistRowVM>> = [
    {
      id: "symbol",
      header: "SYMBOL",
      size: 210,
      accessorFn: (row) => row.item.symbol,
      enableSorting: false,
      meta: { align: "left" },
      cell: ({ row }) => {
        const vm = row.original;
        const item = vm.item;
        const name = vm.quote?.name ?? "";
        return (
          <Box className="flex min-w-0 items-center gap-1">
            <button
              type="button"
              className="whitespace-nowrap text-ui-micro font-semibold text-fin-text hover:text-fin-primary"
              aria-label={`Open ${item.symbol} chart`}
              data-testid={`watchlist-symbol-${item.symbol}`}
              onClick={() => openItem(item)}
            >
              {item.symbol}
            </button>
            {name ? (
              <Text
                size="xs"
                truncate
                c="dimmed"
                title={name}
                data-testid={`watchlist-name-${item.symbol}`}
                className="block max-w-[110px]"
              >
                {name}
              </Text>
            ) : null}
            <Badge
              size="xs"
              variant="light"
              color="default"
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
            <Text size="xs" fw={600}>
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
            <Text size="xs" fw={600} c={pctColor(quote.change)}>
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
    // 208px kept: with no wrapping, line 2's longest label ("x.x% to SMA20
    // cross") plus the w-16 bar and "+N" needs the full width.
    {
      id: "alerts",
      header: "ALERTS",
      size: 208,
      accessorFn: (row) => row.item.alerts?.length ?? 0,
      enableSorting: false,
      meta: { align: "center" },
      cell: ({ row }) => {
        const item = row.original.item;
        const count = item.alerts?.length ?? 0;
        const closest = closestAlertProximity(item.alerts ?? [], row.original.quote);
        return (
          <Box className="flex flex-col items-center justify-center gap-[2px]">
            <div className="flex h-5 items-center justify-center gap-1 whitespace-nowrap">
              <Show
                when={count > 0}
                fallback={<DashCell testId={`watchlist-dash-${item.symbol}-alerts`} />}
              >
                <Badge
                  size="xs"
                  variant="light"
                  color="info"
                  data-testid={`watchlist-alerts-count-${item.symbol}`}
                >
                  {`Alerts · ${count}`}
                </Badge>
              </Show>
              <ActionIcon
                size="xs"
                variant="subtle"
                aria-label={`Manage alerts for ${item.symbol}`}
                data-testid={`watchlist-alerts-${item.symbol}`}
                onClick={() => manageAlerts(item)}
              >
                <IconBellRinging size={12} />
              </ActionIcon>
            </div>
            <div className="flex h-4 items-center justify-center gap-1 whitespace-nowrap">
              <Show
                when={closest}
                fallback={
                  <div
                    aria-hidden="true"
                    className="h-4"
                    data-testid={`watchlist-alert-proximity-placeholder-${item.symbol}`}
                  />
                }
              >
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
                return (
                  <div
                    className="flex items-center justify-center gap-1 whitespace-nowrap"
                    data-testid={`watchlist-alert-proximity-${item.symbol}`}
                    title={title}
                  >
                    <div
                      role="img"
                      aria-label={title}
                      data-testid={`watchlist-alert-proximity-bar-${item.symbol}`}
                      className="h-1 w-16 shrink-0 overflow-hidden rounded bg-fin-border"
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
                      className="whitespace-nowrap"
                      data-testid={`watchlist-alert-proximity-label-${item.symbol}`}
                    >
                      {alertProximityLabel(closestRule, proximity)}
                    </Text>
                    <Show when={count > 1}>
                      <Text
                        size="xs"
                        c="dimmed"
                        data-testid={`watchlist-alert-proximity-more-${item.symbol}`}
                      >{`+${count - 1}`}</Text>
                    </Show>
                  </div>
                );
              }}
              </Show>
            </div>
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

  const usaPicker = (
    <div className="relative inline-block" style={{ width: "220px" }}>
      <TextInput
        size="xs"
        value={usaQuery()}
        onChange={(value) => {
          setUsaQuery(value);
          setUsaOpen(true);
          setDraftSymbol("");
        }}
        onFocus={() => setUsaOpen(true)}
        onBlur={() => window.setTimeout(() => setUsaOpen(false), 150)}
        onKeyDown={(event) => {
          if (event.key === "Enter") {
            event.preventDefault();
            commitUsaQuery();
          } else if (event.key === "Escape") {
            setUsaOpen(false);
          }
        }}
        placeholder="Symbol"
        aria-label="Symbol"
        data-testid="watchlist-add-symbol"
        style={{ width: "100%" }}
      />
      <Show when={usaOpen() && usaOptions().length > 0}>
        <div
          role="listbox"
          data-testid="watchlist-add-symbol-list"
          className="absolute left-0 top-full z-50 mt-0.5 max-h-[240px] w-full overflow-y-auto rounded border border-fin-border bg-fin-surface"
        >
          <For each={usaOptions()}>
            {(row) => (
              <button
                type="button"
                role="option"
                aria-selected="false"
                data-testid={`watchlist-add-symbol-option-${row.symbol}`}
                className="flex w-full items-center gap-2 px-2 py-1.5 text-left text-ui-micro text-fin-text hover:text-fin-primary"
                onMouseDown={(event) => event.preventDefault()}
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
      className="flex h-full min-h-0 flex-col gap-2"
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
        <div
          data-testid="watchlist-empty"
          className="flex flex-1 items-center justify-center p-4"
        >
          <Text size="sm" fw={600}>
            No symbols yet — add one above
          </Text>
        </div>
      </Show>

      <Show when={items().length > 0}>
        <div className="min-h-0 flex-1 overflow-hidden">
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
          />
        </div>
      </Show>

      <Show when={alertTarget()}>
        {(target) => {
          // Capture once: reading the accessor in reactive child props
          // re-runs after disposal and throws stale-<Show> access on close.
          const { item, rule } = target();
          // Re-resolve by id from the live store so the dialog's list reflects
          // deletes made inside it; the captured item is a stale snapshot.
          const currentItem = () => items().find((candidate) => candidate.id === item.id) ?? item;
          return (
            <Suspense fallback={null}>
              <AlertRuleDialog
                opened
                onClose={() => setAlertDialogTarget(null)}
                symbol={item.symbol}
                market={item.market}
                initialRule={rule ? watchlistRuleToDialogDraft(rule).draft : null}
                onSave={(draft) => saveAlertRule(item, draft, draft.id ?? rule?.id ?? null)}
                existingRules={(currentItem().alerts ?? []).map(
                  (alertRule): AlertRuleDialogExistingRule => {
                    const seed = watchlistRuleToDialogDraft(alertRule);
                    return {
                      id: alertRule.id,
                      label: watchlistAlertLabel(alertRule, currentItem().market),
                      draft: seed.draft,
                      excludedFromEdit: seed.excludedFromEdit,
                      excludedReason: seed.excludedReason,
                    };
                  },
                )}
                onDeleteRule={async (ruleId) => {
                  const current = currentItem();
                  const ruleToDelete = (current.alerts ?? []).find(
                    (candidate) => candidate.id === ruleId,
                  );
                  if (ruleToDelete) await deleteAlertRule(current, ruleToDelete);
                }}
                onClearAllRules={async () => {
                  await clearAllAlertRules(currentItem());
                }}
              />
            </Suspense>
          );
        }}
      </Show>
    </div>
  );
}
