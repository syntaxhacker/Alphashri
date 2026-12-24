import {
  createEffect,
  createMemo,
  createSignal,
  For,
  lazy,
  Match,
  onCleanup,
  onMount,
  Show,
  Suspense,
  Switch,
} from "solid-js";
import { Box, Button, Select, Text } from "@/ui";
import { OPTIONS_BORDER, OPTIONS_MUTED, OPTIONS_SURFACE, OPTIONS_TEXT } from "@/ui/palette";
import {
  fetchChain,
  fetchUnderlying,
  fetchUnderlyings,
  type ChainRow as DockChainRow,
  type UnderlyingInfo,
} from "@/api/optionsDock";
import { fetchReplaySessions, placeOptionPaperOrder } from "@/api/optionsPaper";
import { getOptionsPaperState, setPendingOrder, upsertPosition } from "@/state/optionsPaper";
import { optionsWorkspace } from "@/state/optionsWorkspace";
import type {
  OptionPaperLegInput,
  OptionPaperPendingOrder,
  ReplaySession,
} from "@/types/optionsPaper";
import type { OptionLeg, OptionsView, OptionsWorkspaceStore } from "@/types/optionsWorkspace";
import type { DockLeg } from "@/state/optionsDock";
import type { ChainRow as StrategyChainRow } from "@/utils/optionsStrategies";
import {
  encodeOptionsWorkspace,
  readOptionsWorkspaceParam,
  readOptionsWorkspaceParamFromLocation,
} from "@/utils/optionsWorkspaceUrl";
import type { PaperOrderRequest } from "@/components/options-paper/optionOrder.spec";
import { createStableRows } from "@/utils/stableRows";
import { OPTIONS_VIEWS } from "./shell/WorkspaceViewTabs";
import { OptionsWorkspaceShell, WorkspaceToolbar } from "./shell";
import { LegEditor } from "./common/LegEditor";
import { OptionChainGrid, type ChainGridRow, type ChainRight } from "./common/OptionChainGrid";
import { StrategyPicker } from "./common/StrategyPicker";
import { WorkspaceState } from "./common/WorkspaceState";
import SymbolAutocomplete from "@/components/common/SymbolAutocomplete";
import { PayoffPanel } from "./build/PayoffPanel";
import { payoffColumnExpiries, type LegGreeks } from "./build/payoffModel";
import { PositionsPanel } from "./positions/PositionsPanel";
import type { OrderQuote } from "./order/OrderTicket";
import { ReplayWorkspace } from "./replay/ReplayWorkspace";
import { AnalyticsPanel } from "./analytics/AnalyticsPanel";

// Deferred so a route-module import does not evaluate the order helper's
// co-located describe() block outside a test suite registration.
const OrderTicket = lazy(() => import("./order/OrderTicket").then((m) => ({ default: m.OrderTicket })));

/** Tabs shown until (or unless) the fetched underlyings list replaces them. */
const FALLBACK_UNDERLYINGS = ["NIFTY", "BANKNIFTY", "FINNIFTY"] as const;
const DEFAULT_LOT_SIZE = 75;
const DEFAULT_TICK_SIZE = 0.05;
const REPLAY_ENTRY_TIME = "09:15:00+05:30";

type ChainStatus = "loading" | "ready" | "error";
type ReplayLookupStatus = "loading" | "ready" | "empty";

interface ReplayLookup {
  underlying: string;
  status: ReplayLookupStatus;
  error: string | null;
  entryTs?: string;
}

function todayIst(): string {
  const parts = new Intl.DateTimeFormat("en-GB", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date());
  const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return `${pick("year")}-${pick("month")}-${pick("day")}`;
}

/** Recorded sessions are the only source of a replay entry time — never invent one. */
function recordedEntryTs(
  sessions: readonly ReplaySession[],
  underlying: string,
  today: string,
): string | undefined {
  const candidates = sessions
    .filter(
      (session) =>
        session.underlying.toUpperCase() === underlying.toUpperCase() &&
        /^\d{4}-\d{2}-\d{2}$/.test(session.date) &&
        session.date <= today,
    )
    .map((session) => session.date)
    .sort((a, b) => b.localeCompare(a));
  return candidates[0] ? `${candidates[0]}T${REPLAY_ENTRY_TIME}` : undefined;
}

function legInstrumentKey(leg: OptionLeg, rows: readonly DockChainRow[]): string | undefined {
  const direct = (leg as OptionLeg & { instrumentKey?: string }).instrumentKey;
  if (direct) return direct;
  const row = rows.find((candidate) => candidate.strike === leg.strike);
  return (leg.right === "P" ? row?.pe : row?.ce)?.instrumentKey || undefined;
}

function samePendingOrder(
  pending: OptionPaperPendingOrder | null,
  next: OptionPaperPendingOrder,
): boolean {
  if (!pending) return false;
  if (pending.underlying.toUpperCase() !== next.underlying.toUpperCase()) return false;
  if (pending.expiry.slice(0, 10) !== next.expiry.slice(0, 10)) return false;
  if ((pending.source === "replay") !== (next.source === "replay")) return false;
  if (pending.legs.length !== next.legs.length) return false;
  return pending.legs.every((leg, index) => {
    const candidate = next.legs[index];
    return leg.action === candidate.action
      && leg.opt === candidate.opt
      && Number(leg.strike) === Number(candidate.strike)
      && leg.lots === candidate.lots
      && (leg.instrumentKey ?? "") === (candidate.instrumentKey ?? "");
  });
}

export interface OptionsWorkspaceContainerProps {
  /** Inject a store for tests or a host with its own persistence; one per workspace. */
  store?: OptionsWorkspaceStore;
  "data-testid"?: string;
  className?: string;
}

export function toChainGridRows(rows: readonly DockChainRow[]): ChainGridRow[] {
  return rows.map((row) => ({
    strike: row.strike,
    ce: { bid: row.ce.bid, ask: row.ce.ask, last: row.ce.ltp, oi: row.ce.oi, iv: row.ce.iv },
    pe: { bid: row.pe.bid, ask: row.pe.ask, last: row.pe.ltp, oi: row.pe.oi, iv: row.pe.iv },
  }));
}

export function toStrategyRows(rows: readonly DockChainRow[]): StrategyChainRow[] {
  return rows.map((row) => ({
    strike: row.strike,
    // NaN is an unpriced quote. A zero here would build a "free" premium leg.
    ce: { ltp: row.ce.ltp ?? Number.NaN, oi: row.ce.oi, iv: row.ce.iv },
    pe: { ltp: row.pe.ltp ?? Number.NaN, oi: row.pe.oi, iv: row.pe.iv },
  }));
}

function toDockLegs(legs: readonly OptionLeg[]): DockLeg[] {
  return legs.map((leg) => ({
    side: leg.side,
    type: leg.right === "P" ? "PE" : "CE",
    strike: leg.strike,
    premium: leg.entryPrice ?? 0,
    lots: Math.max(1, leg.qty),
    lotSize: leg.multiplier || DEFAULT_LOT_SIZE,
    key: `${leg.expiry}|${leg.right}|${leg.strike}|${leg.side}`,
    expiry: leg.expiry,
  }));
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readDeepLink(search: string): { underlying?: string; expiry?: string; view?: OptionsView } {
  const params = new URLSearchParams(search);
  const underlying = params.get("underlying")?.trim().toUpperCase();
  const expiry = params.get("expiry") ?? "";
  const view = params.get("view") ?? "";
  return {
    ...(underlying ? { underlying } : {}),
    ...(/^\d{4}-\d{2}-\d{2}$/.test(expiry) ? { expiry } : {}),
    ...((OPTIONS_VIEWS as readonly string[]).includes(view) ? { view: view as OptionsView } : {}),
  };
}

/**
 * The composed /options workspace. One store owns the strategy; this host owns
 * only the chain frame and the URL mirror, so tab switches and leg edits never
 * start a second workspace or a second chain request.
 */
export function OptionsWorkspaceContainer(props: OptionsWorkspaceContainerProps) {
  const store = props.store ?? optionsWorkspace;
  const [frameRows, setFrameRows] = createSignal<readonly DockChainRow[]>([]);
  const [frameSpot, setFrameSpot] = createSignal(0);
  const [frameIv, setFrameIv] = createSignal<number | null>(null);
  // Day-change % off the chain frame for the toolbar hero; null omits the segment.
  const [frameSpotChangePct, setFrameSpotChangePct] = createSignal<number | null>(null);
  // Backend ±1σ range (points) off the loaded chain frame; display-only for
  // the payoff σ readout — the what-if sliders stay local and never read it.
  const [frameExpectedMove, setFrameExpectedMove] = createSignal<number | null>(null);
  const [asOf, setAsOf] = createSignal<string | undefined>();
  // Session date the chain quotes belong to; the toolbar dates a closed-market
  // chain from it instead of showing the request time as the data time.
  const [asOfSessionDate, setAsOfSessionDate] = createSignal<string | null>(null);
  const [listing, setListing] = createSignal<UnderlyingInfo | null>(null);
  const [status, setStatus] = createSignal<ChainStatus>("loading");
  const [failure, setFailure] = createSignal("");
  const [expiry, setExpiry] = createSignal("");
  // Index tabs from GET /underlyings once it lands; the hard-coded three are
  // the pending/failed fallback so the hero never breaks or errors.
  const [indexTabs, setIndexTabs] = createSignal<readonly string[]>(FALLBACK_UNDERLYINGS);

  let underlyingsController: AbortController | null = null;
  let metaController: AbortController | null = null;
  let chainController: AbortController | null = null;
  let requestSeq = 0;
  let sessionsController: AbortController | null = null;
  let sessionsCache: ReplayLookup | null = null;
  let workspaceSeeded = false;
  const [replayLookup, setReplayLookup] = createSignal<ReplayLookup | null>(null);

  // URL wins over the saved workspace. Do this before any effect reads state,
  // so the first URL mirror cannot overwrite the incoming deep link.
  if (typeof window !== "undefined") {
    const encoded = readOptionsWorkspaceParamFromLocation();
    const hydrated = encoded ? store.hydrate(encoded) : false;
    const link = readDeepLink(window.location.search);
    if (!hydrated) {
      // Legs-clear on an underlying switch is the store's `setUnderlying`
      // seam (the store lane clears the structure); the container must not
      // pre-clear here or deep-link expiry/view hydration loses its legs.
      if (link.underlying) store.setUnderlying(link.underlying);
      if (link.view) store.setView(link.view);
    }
    // An explicit expiry outranks a saved leg's expiry; `?s=` still owns a
    // hydrated structure's leg expiries. With zero legs nothing else carries it.
    const hasLegs = store.state().strategy.legs.length > 0;
    if (link.expiry && (!hydrated || !hasLegs)) {
      if (hasLegs) store.setExpiry(link.expiry);
      setExpiry(link.expiry);
    } else {
      setExpiry(store.state().strategy.legs[0]?.expiry || "");
    }
  }

  let lastMirror: string | null = null;
  createEffect(() => {
    // encodeOptionsWorkspace(store.state()) subscribes to every leg/view/what-if field.
    const encoded = encodeOptionsWorkspace(store.state());
    const nextSymbol = store.state().strategy.underlying;
    const nextExpiry = expiry();
    const nextView = store.state().view;
    if (typeof window === "undefined") return;
    const signature = `${encoded}|${nextSymbol}|${nextExpiry}|${nextView}`;
    if (signature === lastMirror) return;
    lastMirror = signature;
    const params = new URLSearchParams(window.location.search);
    // Positions is book-wide: the chain-builder selection must not leak into
    // its URL as plain params (readers would take it for a book filter).
    if (nextView === "positions") {
      params.delete("underlying");
      params.delete("expiry");
    } else {
      params.set("underlying", nextSymbol);
      if (nextExpiry) params.set("expiry", nextExpiry);
      else params.delete("expiry");
    }
    params.set("view", nextView);
    params.set("s", encoded);
    const query = params.toString();
    window.history.replaceState(
      window.history.state,
      "",
      `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`,
    );
  });

  const symbol = () => store.state().strategy.underlying;
  // The search field shows only a stock underlying; an index is carried by
  // its tab. The component converges its input to this value on change, so
  // switching stock → tab clears the field without clobbering typed text.
  const stockSearchValue = () => (indexTabs().includes(symbol()) ? "" : symbol());
  const legs = () => store.state().strategy.legs;
  // A refresh re-parses every chain row, so without this reconcile each tick
  // handed the grid a brand-new object per strike and it rebuilt every mounted
  // row (and every cell in it). Rows keep their identity while content-equal;
  // one strike's real tick still arrives as a new object and renders.
  const keepGridRows = createStableRows<ChainGridRow>((row) => String(row.strike));
  const gridRows = createMemo(() => keepGridRows(toChainGridRows(frameRows())));
  const strategyRows = createMemo(() => toStrategyRows(frameRows()));
  const spot = () => (frameSpot() > 0 ? frameSpot() : listing()?.spot ?? 0);
  const iv = () => (frameIv() != null && frameIv()! > 0 ? frameIv()! / 100 : null);
  const expiries = createMemo(() => {
    const dates = new Set<string>((listing()?.expiries ?? []).map((entry) => entry.date));
    for (const leg of legs()) if (leg.expiry) dates.add(leg.expiry);
    if (expiry()) dates.add(expiry());
    return [...dates].sort();
  });
  // Payoff columns only: legs ∪ selected view expiry. The full listing above
  // stays for the expiry picker and LegEditor; feeding it to the payoff made
  // ~40 heatmap/table columns whose cell labels overprinted.
  const payoffExpiries = createMemo(() => payoffColumnExpiries(legs(), expiry()));
  const expiryMeta = createMemo(() =>
    (listing()?.expiries ?? []).find((entry) => entry.date === expiry()),
  );
  const lotSize = () => expiryMeta()?.lotSize || DEFAULT_LOT_SIZE;
  const tickSize = () => expiryMeta()?.tickSize || DEFAULT_TICK_SIZE;
  const marketStatus = () => {
    const raw = listing()?.marketState;
    if (raw === "open") return "live";
    if (raw === "pre_open") return "delayed";
    return "snapshot";
  };

  const quotes = createMemo<Readonly<Record<string, OrderQuote>>>(() => {
    const out: Record<string, OrderQuote> = {};
    for (const leg of legs()) {
      const row = frameRows().find((candidate) => candidate.strike === leg.strike);
      const quote = leg.right === "P" ? row?.pe : row?.ce;
      if (!quote) continue;
      const entry: OrderQuote = { lotSize: lotSize() };
      for (const key of ["ltp", "bid", "ask"] as const) {
        const value = quote[key];
        if (typeof value === "number" && Number.isFinite(value) && value > 0) entry[key] = value;
      }
      out[leg.id] = entry;
    }
    return out;
  });

  const greeksByLeg = (leg: OptionLeg): LegGreeks | null => {
    const row = frameRows().find((candidate) => candidate.strike === leg.strike);
    const quote = leg.right === "P" ? row?.pe : row?.ce;
    if (!quote) return null;
    return { delta: quote.delta, gamma: quote.gamma, theta: quote.theta, vega: quote.vega };
  };

  /** Invalidate before any await so a late response cannot paint a new selection. */
  function invalidateChain(): void {
    chainController?.abort();
    chainController = null;
    requestSeq++;
  }

  async function loadChain(): Promise<void> {
    const targetSymbol = symbol();
    const targetExpiry = expiry();
    if (!targetSymbol || !targetExpiry) {
      setStatus("error");
      setFailure("Select an underlying and expiry");
      return;
    }
    invalidateChain();
    const controller = new AbortController();
    chainController = controller;
    const seq = requestSeq;
    // A refresh must not blank a painted frame: loading only replaces the
    // grid when there is nothing on screen yet.
    if (frameRows().length === 0) setStatus("loading");
    setFailure("");
    try {
      const frame = await fetchChain(targetSymbol, targetExpiry, controller.signal);
      if (controller.signal.aborted || seq !== requestSeq) return;
      setFrameRows(frame?.rows ?? []);
      setFrameSpot(frame?.spot ?? 0);
      setFrameIv(frame?.atmIv ?? null);
      setFrameSpotChangePct(frame?.spotChangePct ?? null);
      setFrameExpectedMove(frame?.expectedMove?.range ?? null);
      setAsOf(frame?.asOf ?? undefined);
      setAsOfSessionDate(frame?.sessionDate ?? null);
      setStatus("ready");
    } catch (error) {
      if (controller.signal.aborted || seq !== requestSeq) return;
      if (frameRows().length > 0) {
        // Keep the working data; the failure rides as an inline notice.
        setFailure(errorText(error));
        setStatus("ready");
        return;
      }
      setFrameRows([]);
      setFrameSpot(0);
      setFrameIv(null);
      setFrameSpotChangePct(null);
      setFrameExpectedMove(null);
      setFailure(errorText(error));
      setStatus("error");
    }
  }

  /**
   * One-shot picker catalogue: index entries only (an `_INDEX|` instrument
   * key — NSE and BSE alike; stocks arrive via search). Any failure keeps
   * the fallback tabs; the hero never surfaces an error for this fetch.
   */
  async function loadIndexTabs(): Promise<void> {
    const controller = new AbortController();
    underlyingsController = controller;
    try {
      const entries = await fetchUnderlyings(controller.signal);
      if (controller.signal.aborted) return;
      const symbols = entries
        .filter((entry) => entry.instrumentKey.includes("_INDEX|"))
        .map((entry) => entry.symbol)
        .filter((symbol) => symbol.length > 0);
      if (symbols.length > 0) setIndexTabs(symbols);
    } catch {
      // Fallback tabs stay — a picker catalogue failure must not break the hero.
    }
  }

  async function loadUnderlying(): Promise<void> {
    invalidateChain();
    metaController?.abort();
    const controller = new AbortController();
    metaController = controller;
    if (frameRows().length === 0) setStatus("loading");
    setFailure("");
    try {
      const info = await fetchUnderlying(symbol(), controller.signal);
      if (controller.signal.aborted) return;
      setListing(info ?? null);
      const next =
        expiry() || info?.defaultExpiry || info?.expiries[0]?.date || "";
      if (!expiry() && next) setExpiry(next);
      if (legs().length > 0 && next) store.setExpiry(next);
      if (!next) {
        setStatus("error");
        setFailure("No listed expiry for this underlying");
        return;
      }
      await loadChain();
    } catch (error) {
      if (controller.signal.aborted) return;
      if (frameRows().length > 0) {
        // Refresh failure: keep the painted frame and listing, notice only.
        setFailure(errorText(error));
        setStatus("ready");
        return;
      }
      setListing(null);
      setFailure(errorText(error));
      setStatus("error");
    }
  }

  function pickStrike(strike: number, right: ChainRight) {
    const row = frameRows().find((candidate) => candidate.strike === strike);
    const quote = right === "P" ? row?.pe : row?.ce;
    const premium = quote?.ltp;
    store.addLeg({
      symbol: symbol(),
      expiry: expiry(),
      strike,
      right,
      side: "buy",
      qty: 1,
      ...(typeof premium === "number" && premium > 0 ? { entryPrice: premium } : {}),
      multiplier: lotSize(),
    });
    const legsNow = store.state().strategy.legs;
    const added = legsNow[legsNow.length - 1];
    if (added) store.setSelection({ legId: added.id, strike: added.strike });
  }

  function clearWorkspaceSeed(): void {
    if (!workspaceSeeded) return;
    setPendingOrder(null);
    workspaceSeeded = false;
  }

  function applyLookup(lookup: ReplayLookup): void {
    if (store.state().view !== "replay" || symbol() !== lookup.underlying || legs().length === 0) return;
    if (lookup.status !== "ready" || !lookup.entryTs) {
      clearWorkspaceSeed();
      setReplayLookup(lookup);
      return;
    }
    const pendingLegs: OptionPaperLegInput[] = legs().map((leg) => {
      const instrumentKey = legInstrumentKey(leg, frameRows());
      return {
        action: leg.side === "sell" ? "SELL" : "BUY",
        opt: leg.right === "P" ? "PE" : "CE",
        strike: leg.strike,
        lots: Math.max(1, leg.qty),
        ...(instrumentKey ? { instrumentKey } : {}),
      };
    });
    const next: OptionPaperPendingOrder = {
      underlying: symbol(),
      expiry: expiry(),
      source: "replay",
      entryTs: lookup.entryTs,
      legs: pendingLegs,
      atmIv: frameIv(),
    };
    if (!samePendingOrder(getOptionsPaperState().pendingOrder, next)) {
      setPendingOrder(next);
      workspaceSeeded = true;
    }
    // Mount the panel only after the global preview is in place: it reads the
    // pending order once on mount.
    setReplayLookup(lookup);
  }

  async function loadSessions(symbolValue: string): Promise<void> {
    sessionsController?.abort();
    const controller = new AbortController();
    sessionsController = controller;
    setReplayLookup({ underlying: symbolValue, status: "loading", error: null });
    try {
      const sessions = await fetchReplaySessions(controller.signal);
      if (controller.signal.aborted || symbol() !== symbolValue) return;
      const entryTs = recordedEntryTs(sessions, symbolValue, todayIst());
      const settled: ReplayLookup = entryTs
        ? { underlying: symbolValue, status: "ready", error: null, entryTs }
        : { underlying: symbolValue, status: "empty", error: null };
      sessionsCache = settled;
      applyLookup(settled);
    } catch (error) {
      if (controller.signal.aborted || symbol() !== symbolValue) return;
      const settled: ReplayLookup = { underlying: symbolValue, status: "empty", error: errorText(error) };
      sessionsCache = settled;
      applyLookup(settled);
    } finally {
      if (sessionsController === controller) sessionsController = null;
    }
  }

  createEffect(() => {
    const view = store.state().view;
    if (view !== "replay") {
      clearWorkspaceSeed();
      return;
    }
    const currentSymbol = symbol();
    if (legs().length === 0) {
      clearWorkspaceSeed();
      return;
    }
    if (sessionsCache?.underlying === currentSymbol) {
      applyLookup(sessionsCache);
      return;
    }
    if (sessionsController) return;
    void loadSessions(currentSymbol);
  });

  function changeUnderlying(symbolValue: string | null) {
    const next = symbolValue?.trim().toUpperCase();
    if (!next || next === symbol()) return;
    // Invalidate every in-flight chain/session response before state changes.
    invalidateChain();
    metaController?.abort();
    sessionsController?.abort();
    sessionsController = null;
    sessionsCache = null;
    setReplayLookup(null);
    clearWorkspaceSeed();
    // Legs-clear is the store's `setUnderlying` seam — no container preset reset.
    store.setUnderlying(next);
    setExpiry("");
    setFrameRows([]);
    setFrameSpot(0);
    setFrameIv(null);
    setFrameSpotChangePct(null);
    setFrameExpectedMove(null);
    setAsOf(undefined);
    setListing(null);
    setStatus("loading");
    setFailure("");
    void loadUnderlying();
  }

  function changeExpiry(value: string | null) {
    if (!value || value === expiry()) return;
    invalidateChain();
    setExpiry(value);
    store.setExpiry(value);
    setFrameRows([]);
    setFrameSpot(0);
    setFrameIv(null);
    setFrameSpotChangePct(null);
    setFrameExpectedMove(null);
    setAsOf(undefined);
    setStatus("loading");
    void loadChain();
  }

  const submitOrder = async (request: PaperOrderRequest): Promise<void> => {
    const result = await placeOptionPaperOrder(request);
    if (!result || result.dryRun || !result.position) {
      throw new Error("The paper order was not booked");
    }
    upsertPosition(result.position);
  };

  function onPopState(): void {
    const encoded = readOptionsWorkspaceParam(window.location.search);
    const link = readDeepLink(window.location.search);
    if (encoded && store.hydrate(encoded)) {
      const hasLegs = store.state().strategy.legs.length > 0;
      setExpiry(link.expiry && !hasLegs ? link.expiry : store.state().strategy.legs[0]?.expiry || "");
      return;
    }

    if (link.underlying) store.setUnderlying(link.underlying);
    if (link.view) store.setView(link.view);
    const hasLegs = store.state().strategy.legs.length > 0;
    if (link.expiry && !hasLegs) {
      setExpiry(link.expiry);
    } else {
      if (link.expiry && hasLegs) store.setExpiry(link.expiry);
      setExpiry(link.expiry || store.state().strategy.legs[0]?.expiry || "");
    }
  }

  onMount(() => {
    window.addEventListener("popstate", onPopState);
    void loadIndexTabs();
    void loadUnderlying();
  });
  onCleanup(() => {
    window.removeEventListener("popstate", onPopState);
    underlyingsController?.abort();
    metaController?.abort();
    chainController?.abort();
    sessionsController?.abort();
  });

  const toolbar = (
    <WorkspaceToolbar
      symbol={symbol()}
      spot={spot() > 0 ? spot() : undefined}
      spotChangePct={frameSpotChangePct()}
      asOf={asOf()}
      asOfSessionDate={asOfSessionDate()}
      expiry={expiry()}
      dte={expiryMeta()?.dteDays ?? null}
      atmIv={frameIv()}
      expectedMove={frameExpectedMove()}
      status={marketStatus()}
      onRefresh={() => void loadUnderlying()}
    >
      {/* D4: the tab cell owns a full mobile row and the group inside it
          never wraps (flex-nowrap + hidden-scrollbar scroll, the OptionsNav
          pattern). Desktop keeps lg:flex-none / lg:basis-auto inline. */}
      <Box className="flex min-w-0 basis-full items-center lg:basis-auto lg:flex-none">
        <Box
          role="group"
          aria-label="Underlying"
          className="flex min-w-0 flex-nowrap items-center gap-1 overflow-x-auto overscroll-x-contain [&::-webkit-scrollbar]:hidden"
          style={{ "scrollbar-width": "none" }}
        >
          <For each={indexTabs()}>
            {(value) => (
              <Button
                size="sm"
                variant={symbol() === value ? "light" : "subtle"}
                className="min-h-[34px] shrink-0 whitespace-nowrap"
                data-testid={`workspace-underlying-tab-${value}`}
                aria-pressed={symbol() === value}
                onClick={() => changeUnderlying(value)}
              >
                {value}
              </Button>
            )}
          </For>
        </Box>
      </Box>
      {/* F&O stock search beside the index tabs: always rendered so index ↔
          stock switches never reflow the hero. Owns a full mobile row under
          the tabs, inline on desktop (the tab-cell pattern). Selection goes
          through the same changeUnderlying path as the tabs. 160px (not 200)
          keeps the right cluster narrow enough at 1600 that the hero meta
          stays on two lines even with the Replay CTA present. */}
      <Box className="flex min-w-0 basis-full items-center lg:basis-auto lg:flex-none">
        <Box role="group" aria-label="Search F&O stocks" className="min-w-0">
          <SymbolAutocomplete
            value={stockSearchValue()}
            onChange={(value) => changeUnderlying(value)}
            compact
            size="sm"
            fnoOnly
            width={160}
            testid="workspace-underlying-search"
          />
        </Box>
      </Box>
      <Box className="flex min-w-0 flex-1 items-center lg:flex-none">
        <Select
          size="sm"
          className="w-[140px]"
          aria-label="Expiry"
          data-testid="workspace-expiry-select"
          data={expiries().map((date) => ({ value: date, label: date }))}
          value={expiry()}
          onChange={(value) => changeExpiry(value)}
        />
      </Box>
      {/* Once a structure exists the replay path is one click, not a hunt
          through the dock ticket. D4: it sits on the expiry row (after the
          expiry cell), never in the tab row, so its appearance/disappearance
          cannot reflow the tabs above it. */}
      <Show when={legs().length > 0 && store.state().view !== "replay"}>
        <Button
          size="xs"
          variant="subtle"
          className="shrink-0"
          data-testid="workspace-replay-cta"
          aria-label="Replay this structure"
          onClick={() => store.setView("replay")}
        >
          Replay
        </Button>
      </Show>
    </WorkspaceToolbar>
  );

  const buildView = (
    <>
      <Box className="flex min-h-0 min-w-0 flex-1 flex-col gap-2">
        <Show when={status() === "ready" && failure()}>
          <Box className="border" style={{ "border-color": OPTIONS_BORDER }}>
            <WorkspaceState
              kind="error"
              message={failure()}
              actionLabel="Retry"
              onAction={() => void loadUnderlying()}
              data-testid="workspace-chain-refresh-error"
              className="[&>span]:overflow-visible! [&>span]:whitespace-normal! [&>span]:break-words [&>span]:flex-1 [&>span]:min-w-0"
            />
          </Box>
        </Show>
        {/* The chain box stays mounted at ready geometry in every state:
            loading paints skeleton rows inside it and a no-data error fills
            it, so legs/ticket never jump when the frame arrives. */}
        <Box
          data-testid="workspace-chain-box"
          className="order-3 flex h-[360px] min-h-0 min-w-0 shrink-0 flex-col border lg:order-1 lg:h-auto lg:flex-1"
          style={{ "border-color": OPTIONS_BORDER }}
        >
          <Switch>
            <Match when={status() === "loading"}>
              <Box
                data-testid="workspace-chain-loading"
                className="flex h-full min-h-0 min-w-0 flex-col"
              >
                <WorkspaceState kind="loading" message="Loading chain" className="shrink-0" />
                <Box className="min-h-0 min-w-0 flex-1">
                  <OptionChainGrid
                    rows={gridRows()}
                    spot={spot()}
                    loading
                    onPick={pickStrike}
                    selectedStrike={store.state().selection.strike}
                  />
                </Box>
              </Box>
            </Match>
            <Match when={status() === "error"}>
              <WorkspaceState
                kind="error"
                message={failure() || "Could not load the option chain"}
                actionLabel="Retry"
                onAction={() => void loadUnderlying()}
                data-testid="workspace-chain-error"
                className="h-full [&>span]:overflow-visible! [&>span]:whitespace-normal! [&>span]:break-words [&>span]:flex-1 [&>span]:min-w-0"
              />
            </Match>
            <Match when={status() === "ready"}>
              <OptionChainGrid
                rows={gridRows()}
                spot={spot()}
                onPick={pickStrike}
                selectedStrike={store.state().selection.strike}
              />
            </Match>
          </Switch>
        </Box>
        <Box
          className="order-1 flex h-[260px] min-h-0 min-w-0 shrink-0 flex-col border lg:order-2 lg:h-auto lg:flex-1"
          style={{ "border-color": OPTIONS_BORDER }}
        >
          <LegEditor
            store={store}
            legs={legs()}
            symbol={symbol()}
            expiry={expiry()}
            spot={spot() > 0 ? spot() : undefined}
            strikes={frameRows().map((row) => row.strike)}
            expiries={expiries()}
            lotSize={lotSize()}
            selectedLegId={store.state().selection.legId}
            onSelectLeg={(id) => {
              const leg = store.state().strategy.legs.find((candidate) => candidate.id === id);
              if (leg) store.setSelection({ legId: id, strike: leg.strike });
            }}
          />
        </Box>
        <Box className="order-2 min-w-0 shrink-0 lg:order-3">
          <Suspense>
            <OrderTicket store={store} quotes={quotes()} tickSize={tickSize()} onSubmit={submitOrder} />
          </Suspense>
        </Box>
      </Box>
    </>
  );

  const replayContent = () => {
    const lookup = replayLookup();
    if (legs().length === 0 || !lookup || lookup.status !== "ready" || !lookup.entryTs) {
      const noLegs = legs().length === 0;
      const loading = !noLegs && (!lookup || lookup.status === "loading");
      const title = noLegs
        ? "Build a structure to replay"
        : loading
          ? "Loading recorded sessions"
          : `No recorded session for ${symbol()}`;
      const detail = loading
        ? null
        : lookup?.error ?? "Replay needs a recorded chain session.";
      return (
        <Box data-testid="workspace-replay" className="h-full min-h-0 min-w-0">
          <Box
            data-testid="workspace-replay-empty"
            bg={OPTIONS_SURFACE}
            className="flex h-full min-h-[180px] min-w-0 flex-col items-center justify-center gap-2 border px-4 py-4 text-center"
            style={{ "border-color": OPTIONS_BORDER }}
          >
            <Text component="span" fw="semibold" c={OPTIONS_TEXT} className="max-w-full break-words">
              {title}
            </Text>
            <Show when={detail}>
              {(message) => (
                <Text
                  component="span"
                  size="xs"
                  c={OPTIONS_MUTED}
                  data-testid="workspace-replay-empty-detail"
                  className="max-w-full break-words"
                >
                  {message()}
                </Text>
              )}
            </Show>
            <Button
              size="xs"
              variant="subtle"
              data-testid="workspace-state-action"
              onClick={() => store.setView("build")}
            >
              Build
            </Button>
          </Box>
        </Box>
      );
    }
    // No static greeks strip here: ReplayPanel's playhead-driven KPIs are the
    // replay source of truth, and the build payoff-footer RiskStrip would duplicate them.
    return <ReplayWorkspace underlying={symbol()} expiry={expiry()} />;
  };

  return (
    <OptionsWorkspaceShell
      toolbar={toolbar}
      view={store.state().view}
      onViewChange={(view) => store.setView(view)}
      data-testid={props["data-testid"]}
      className={props.className}
      leftRail={
        <Show when={store.state().view === "build"}>
          <StrategyPicker
            store={store}
            symbol={symbol()}
            expiry={expiry()}
            spot={spot()}
            rows={strategyRows()}
            lotSize={lotSize()}
          />
        </Show>
      }
      center={
        <Switch>
          <Match when={store.state().view === "positions"}>
            <PositionsPanel onBuild={() => store.setView("build")} className="h-full" />
          </Match>
          <Match when={store.state().view === "replay"}>{replayContent()}</Match>
          <Match when={store.state().view === "analytics"}>
            <AnalyticsPanel
              symbol={symbol()}
              rows={frameRows()}
              spot={spot()}
              atmIv={frameIv()}
              legs={toDockLegs(legs())}
              expiry={expiry() || null}
              dteYears={store.state().whatIf.dteDays / 365}
              className="h-full"
            />
          </Match>
          <Match when={store.state().view === "build"}>
            <PayoffPanel
              store={store}
              spot={spot()}
              iv={iv()}
              expectedMove={frameExpectedMove()}
              asOf={asOf()}
              expiries={payoffExpiries()}
              greeksByLeg={greeksByLeg}
            />
          </Match>
        </Switch>
      }
      right={<Show when={store.state().view === "build"}>{buildView}</Show>}
    />
  );
}

export default OptionsWorkspaceContainer;
