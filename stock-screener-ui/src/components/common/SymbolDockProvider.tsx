import { lazy, Match, Show, Suspense, Switch, createEffect, createSignal, onCleanup, type JSX } from "solid-js";
import { createStore, produce } from "solid-js/store";
import { Box, Loader, Text, Badge, Tooltip, Portal, useMediaQuery } from "@/ui";
import { useLocation, useNavigate } from "@solidjs/router";
import {
  usePatternFullscreen,
  istSessionDate,
  type FullscreenChartState,
} from "@/hooks/usePatternFullscreenSolid";
import type { PatternHitDTO } from "@/types/chartPatterns";
import { FALLBACK_TIMEFRAMES } from "@/components/patterns/TimeframeSelect";
import { formatChartTick } from "@/utils/istChartTime";
import type { ChartMarket } from "@/utils/chart/time";
import {
  SymbolDockContext,
  chartHrefForSymbol,
  isIndianChartMarket,
  isUsMarket,
  type SymbolDockApi,
  type SymbolDockMode,
} from "./symbolDockContext";
import { ErrorBoundary } from "./ErrorBoundary";
import { close as closeOptionsDock, open as openOptionsDock } from "@/state/optionsDock";
import { getChartPatternsState } from "@/state/chartPatterns";

// The chart engine is heavy; only download it once a dock is actually opened.
const PatternFullscreenView = lazy(() =>
  import("@/components/patterns/PatternFullscreenView").then((m) => ({
    default: m.PatternFullscreenView,
  })),
);

// Same rule for the options chain: the panel (and its payoff ECharts) must not
// reach the entry chunk for the many sessions that never open it.
const OptionsDockPanel = lazy(() =>
  import("@/components/options-dock/OptionsDockPanel").then((m) => ({
    default: m.OptionsDockPanel,
  })),
);

const OrderBookPanel = lazy(() =>
  import("@/components/options-dock/orderbook/OrderBookPanel").then((m) => ({
    default: m.OrderBookPanel,
  })),
);

function loadPatternFullscreenChunk(): Promise<unknown> {
  // SSR has no first-open to warm; tests reach the mock through this import.
  if (typeof window === "undefined") return Promise.resolve(null);
  return import("@/components/patterns/PatternFullscreenView");
}

let patternFullscreenPreload: Promise<void> | null = null;
let patternFullscreenLoader: () => Promise<unknown> = loadPatternFullscreenChunk;

/**
 * Warm the lazy chart chunk once per session on hover/focus intent (via the
 * dock context), sharing one promise with `lazy()`'s module entry — so a
 * hovered symbol's first dock open skips the download behind Suspense. A
 * failed load resets the singleton (never wedges later intent) and is
 * swallowed: prefetch callers are fire-and-forget. Nothing warms the chunk
 * on mount: sessions that never open a pattern dock must not pay for it.
 */
export function preloadPatternFullscreen(): Promise<void> {
  if (!patternFullscreenPreload) {
    patternFullscreenPreload = patternFullscreenLoader().then(
      () => undefined,
      () => {
        patternFullscreenPreload = null;
      },
    );
  }
  return patternFullscreenPreload;
}

/** Test seam: swap the chunk loader and reset the singleton. */
export function __setPatternFullscreenLoaderForTests(
  loader: (() => Promise<unknown>) | null,
): void {
  patternFullscreenLoader = loader ?? loadPatternFullscreenChunk;
  patternFullscreenPreload = null;
}

/** App header height (matches `FIN_HEADER_H`). */
const DOCK_TOP = "48px";
const ORDERBOOK_DOCK_CLASS =
  "flex flex-1 min-h-0 w-full flex-col overflow-hidden border-l border-fin-border bg-fin-surface focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-fin-primary";
const PREVIEW_DEBOUNCE_MS = 300;
const PREVIEW_CLOSE_MS = 800;

/**
 * The dock's `options` mode is the same rail, not a second one: one pin state,
 * one outlet, one close gesture.
 *
 * Desktop only; below 1200px `open` navigates to `/chart/:symbol` and hover
 * does nothing (no hidden mid-screen panel). Options has no route to fall back
 * to, so below 1200px it opens the bottom sheet the same way.
 */
export function SymbolDockProvider(props: { children?: JSX.Element }) {
  const navigate = useNavigate();
  // This provider is the Router root's child (App.tsx `Shell`), so router
  // context is already available here — `useNavigate` above relies on it.
  const location = useLocation();
  const isDesktop = useMediaQuery("(min-width: 1200px)");
  const {
    fullscreen,
    openFromSymbol,
    previewFromSymbol,
    changeFullscreenTimeframe,
    pinFullscreen,
    closeFullscreen,
    selectFullscreenHit,
    refreshSymbolChart,
    prefetchSymbolChart: prefetchChartData,
  } = usePatternFullscreen({
    timeframe: "1D",
    // Stored hits resolve within the active patterns universe — the same
    // store state the Patterns list reads — not the newest copy across
    // universes. Residual: a global open before Patterns was ever visited
    // (e.g. Spotlight on a fresh session) has an empty store universe and
    // stays unscoped (newest-row); there is no list row it can contradict.
    universe: () => getChartPatternsState().universe,
  });

  let previewTimer: number | null = null;
  let closeTimer: number | null = null;
  let fullscreenSnapshot = fullscreen();

  const clearTimers = () => {
    if (previewTimer) {
      window.clearTimeout(previewTimer);
      previewTimer = null;
    }
    if (closeTimer) {
      window.clearTimeout(closeTimer);
      closeTimer = null;
    }
  };
  // Mirror the latest fullscreen state into a plain variable so the debounce
  // timers can read it without subscribing to every chart tick.
  createEffect(() => {
    fullscreenSnapshot = fullscreen() ?? null;
  });
  onCleanup(clearTimers);

  const [mode, setMode] = createSignal<SymbolDockMode>("chart");
  const [optionsSymbol, setOptionsSymbol] = createSignal<string | null>(null);
  const [orderbookSymbol, setOrderbookSymbol] = createSignal<string | null>(null);
  const [orderbookMarket, setOrderbookMarket] = createSignal<string | undefined>(undefined);
  const [maximized, setMaximized] = createSignal(false);

  // Focus management for explicit opens: `open()` is invoked by Enter/click
  // (and programmatic surfaces like search/notifications) alike, and in every
  // case the user just asked for the dock — so focus moves into it on open,
  // instead of staying on the card behind it with dock controls deep in the
  // Tab order. Hover `preview()` deliberately never captures or moves focus:
  // mouse hover users keep their place. The opener is remembered so Esc /
  // close-button returns focus to it, but only when focus is still in (or was
  // dropped by) the dock — never yanking it from elsewhere on the page.
  let dockOpener: HTMLElement | null = null;
  let dockFocusPending = false;
  const captureDockOpener = () => {
    const active = document.activeElement as HTMLElement | null;
    if (
      active &&
      active !== document.body &&
      document.body.contains(active) &&
      !(typeof active.closest === "function" &&
        active.closest('[data-testid="symbol-dock"]'))
    ) {
      dockOpener = active;
    }
  };
  const focusDockContainer = (): boolean => {
    const el = document.querySelector<HTMLElement>('[data-testid="symbol-dock"]');
    if (el) el.focus({ preventScroll: true });
    // A not-yet-connected container silently drops focus; only report success
    // once focus actually landed so the pending flag survives for a retry.
    return Boolean(el) && document.activeElement === el;
  };
  // Arm the post-open focus: the effect below retries on later dock-state
  // changes, this microtask covers the render flush right after `open()`.
  const armDockFocus = () => {
    captureDockOpener();
    dockFocusPending = true;
    queueMicrotask(() => {
      if (dockFocusPending && focusDockContainer()) dockFocusPending = false;
    });
  };
  const restoreDockFocus = () => {
    const opener = dockOpener;
    dockOpener = null;
    dockFocusPending = false;
    if (!opener?.isConnected) return;
    const active = document.activeElement as HTMLElement | null;
    const inDock =
      active && typeof active.closest === "function"
        ? active.closest('[data-testid="symbol-dock"]')
        : null;
    if (!active || active === document.body || inDock || !document.body.contains(active)) {
      opener.focus({ preventScroll: true });
    }
  };

  // The Modal restores the dock while its Escape is still dispatching, and the
  // provider reattaches the dock listener in that same tick. Chromium drains
  // microtasks between listeners, so only a macrotask keeps the flag armed
  // until the dock's bubble listener has seen the event.
  let suppressDockEscape = false;
  const restoreDock = () => {
    suppressDockEscape = true;
    setMaximized(false);
    window.setTimeout(() => {
      suppressDockEscape = false;
    }, 0);
  };

  const preview = (symbol: string, market?: string) => {
    if (!isDesktop()) return;
    // US symbols have no NSE chart data — never open the NSE dock for them.
    if (isUsMarket(market)) return;
    if (mode() === "options" || mode() === "orderbook") return;
    if (fullscreenSnapshot?.pinned) return;
    if (previewTimer) window.clearTimeout(previewTimer);
    // A close timer may be pending from leaving the previous symbol —
    // cancelling it keeps the new symbol's preview from being closed
    // when the old timer fires (A → B fast mouse move).
    if (closeTimer) {
      window.clearTimeout(closeTimer);
      closeTimer = null;
    }
    previewTimer = window.setTimeout(() => {
      previewFromSymbol(symbol, undefined, false, isUsMarket(market) ? "usa" : undefined);
    }, PREVIEW_DEBOUNCE_MS);
  };

  // Chunk-only intent: result rows already warm their own chart data at the
  // page's timeframe, so they only need the lazy module download started.
  const prefetchChartModule = () => {
    void preloadPatternFullscreen();
  };

  // Intent prefetch for every SymbolLink surface: chunk + chart data, both
  // deduped downstream (singleton promise; cache/in-flight join in the
  // patternsFullscreen store), so repeat hover/focus is free. Never touches
  // the displayed frame.
  const prefetch = (symbol: string, market?: string) => {
    // US rows route to the US chart page, which bundles the view itself;
    // there is no NSE chunk or chart data worth warming for them.
    if (isUsMarket(market)) return;
    prefetchChartModule();
    void prefetchChartData(symbol);
  };

  const endPreview = () => {
    if (previewTimer) {
      window.clearTimeout(previewTimer);
      previewTimer = null;
    }
    if (!isDesktop()) return;
    if (mode() === "options" || mode() === "orderbook") return;
    if (!fullscreenSnapshot || fullscreenSnapshot.pinned) return;
    if (closeTimer) window.clearTimeout(closeTimer);
    closeTimer = window.setTimeout(() => {
      if (fullscreenSnapshot && !fullscreenSnapshot.pinned) closeFullscreen();
    }, PREVIEW_CLOSE_MS);
  };

  const cancelClose = () => {
    if (closeTimer) {
      window.clearTimeout(closeTimer);
      closeTimer = null;
    }
  };

  const open = (symbol: string, nextMode: SymbolDockMode = "chart", market?: string) => {
    clearTimers();
    setMaximized(false);
    const chartMarket: ChartMarket | undefined = isUsMarket(market) ? "usa" : undefined;
    if (isUsMarket(market)) {
      // US listings have no NSE chart/options/depth data. Route to the US chart
      // provider at every width instead of leaving an NSE dock over the page.
      if (mode() === "options") {
        closeOptionsDock();
        setOptionsSymbol(null);
      }
      setOrderbookSymbol(null);
      setOrderbookMarket(undefined);
      closeFullscreen();
      setMode("chart");
      navigate(chartHrefForSymbol(symbol, market));
      return;
    }
    // Index tags (`nsi`) have no cash-equity order-book depth; ignore the mode
    // request and fall through to the chart instead of rendering an empty book.
    const normalizedMarket = String(market ?? "").trim().toLowerCase();
    const orderbookSupported =
      nextMode === "orderbook" &&
      (normalizedMarket === "" || isIndianChartMarket(market)) &&
      normalizedMarket !== "nsi";
    if (orderbookSupported) {
      if (mode() === "options") {
        closeOptionsDock();
        setOptionsSymbol(null);
      }
      armDockFocus();
      setMode("orderbook");
      setOrderbookSymbol(symbol);
      setOrderbookMarket(market);
      return;
    }
    if (nextMode === "options") {
      setOrderbookSymbol(null);
      setOrderbookMarket(undefined);
      armDockFocus();
      setMode("options");
      setOptionsSymbol(symbol);
      openOptionsDock(symbol, "options");
      return;
    }
    // Leaving options tears its polling down; the chart keeps its own state.
    if (mode() === "options") {
      closeOptionsDock();
      setOptionsSymbol(null);
    }
    setOrderbookSymbol(null);
    setOrderbookMarket(undefined);
    setMode("chart");
    if (!isDesktop()) {
      navigate(`/chart/${encodeURIComponent(symbol)}`);
      return;
    }
    armDockFocus();
    openFromSymbol(symbol, undefined, undefined, chartMarket);
  };

  const close = () => {
    // Restore first: the teardown writes flush the hidden-dock effect, which
    // clears the captured opener — restoring after them would find it gone.
    restoreDockFocus();
    clearTimers();
    setMaximized(false);
    if (mode() === "options") {
      closeOptionsDock();
      setOptionsSymbol(null);
    }
    setOrderbookSymbol(null);
    setOrderbookMarket(undefined);
    closeFullscreen();
    setMode("chart");
  };

  // Dock/modal state lives above the routed page, so an SPA navigation —
  // e.g. the maximized modal's "Open full chart page" link — would otherwise
  // leave the modal intercepting pointers and the rail squeezing the chart
  // route. Any pathname change drops the modal; a `/chart/*` destination also
  // closes the dock through the normal close path (preview timers cleared,
  // live poll stopped). Search/hash are never read, so `?view=`/`?tf=` edits
  // mid-work cannot close anything, and the seeded prevPathname keeps the
  // initial mount (and a later back-navigation) from resurrecting the dock.
  let prevPathname = location.pathname;
  createEffect(() => {
    const pathname = location.pathname;
    if (pathname === prevPathname) return;
    prevPathname = pathname;
    if (pathname === "/chart" || pathname.startsWith("/chart/")) {
      close();
    } else {
      setMaximized(false);
    }
  });

  // Resize handoff at the dock breakpoint: below 1200px `showDock` hides the
  // chart rail, so a pinned chart continues on its route instead of vanishing
  // (the route-cleanup effect above closes the dock there). The route reads
  // `tf` (and replay `asof`/`from`) from the URL, so non-default dock state
  // travels with the handoff. An unpinned preview just stays hidden — its
  // state is retained, so crossing back re-renders it as before. Options mode
  // has no route and keeps its bottom sheet at every width.
  let wasDesktop = isDesktop();
  createEffect(() => {
    const desktop = isDesktop();
    const crossedBelow = wasDesktop && !desktop;
    wasDesktop = desktop;
    if (!crossedBelow) return;
    clearTimers();
    if (mode() === "options" || mode() === "orderbook") return;
    const snap = fullscreen();
    if (!snap?.pinned || !snap.symbol) return;
    const href = chartHrefForSymbol(snap.symbol, snap.market);
    const extra = new URLSearchParams();
    if (snap.timeframe && snap.timeframe !== "1D") extra.set("tf", snap.timeframe);
    if (snap.asOf) extra.set("asof", snap.asOf);
    if (snap.fromDate) extra.set("from", snap.fromDate);
    const qs = extra.toString();
    navigate(qs ? `${href}${href.includes("?") ? "&" : "?"}${qs}` : href);
  });

  const [outlet, setOutlet] = createSignal<HTMLElement | null>(null);

  const [api, setApi] = createStore<SymbolDockApi>({
    preview,
    endPreview,
    prefetch,
    prefetchChartModule,
    open,
    close,
    pinned: Boolean(fullscreen()?.pinned),
    mode,
    symbol: () =>
      mode() === "options"
        ? optionsSymbol()
        : mode() === "orderbook"
          ? orderbookSymbol()
          : fullscreen()?.symbol ?? null,
    setOutlet,
  });
  createEffect(() => {
    const pinned = Boolean(fullscreen()?.pinned);
    setApi(produce((s) => { s.pinned = pinned; }));
  });

  /** Options and order book have no route fallback, so they open at any width. */
  const showDock = () => {
    if (mode() === "options") return optionsSymbol() != null;
    if (mode() === "orderbook") return orderbookSymbol() != null;
    return isDesktop() && Boolean(fullscreen());
  };

  // Hover previews and background refreshes can dismiss or replace the chart
  // without going through open()/close(); a new dock must never inherit a
  // modal left over from the previous frame.
  let dockKey: string | null = null;
  createEffect(() => {
    const key = showDock()
      ? `${mode()}:${mode() === "options" ? optionsSymbol() : mode() === "orderbook" ? orderbookSymbol() : fullscreen()?.symbol ?? ""}`
      : null;
    if (key === dockKey) return;
    dockKey = key;
    setMaximized(false);
  });

  // Land focus in the dock container once an explicit open has rendered it.
  // Keeping the pending flag if the container is not mounted yet lets the
  // next dock-state change retry; previews never set it, so they never steal
  // focus. A settled hidden dock clears the opener so a later preview-close
  // cannot restore focus to a stale element.
  createEffect(() => {
    if (showDock()) {
      if (dockFocusPending && focusDockContainer()) {
        dockFocusPending = false;
      }
    } else if (!dockFocusPending) {
      // Not while an explicit open is in flight: switching chart→options
      // passes through a transient hidden frame (mode flips before the
      // symbol lands) that must not discard the armed focus or the opener.
      dockOpener = null;
    }
  });

  // The inline outlet is a flex item with `basis-[38%]`. Solid's Portal leaves
  // its unclassed wrapper <div> in the outlet after the dock closes, so `:empty`
  // never matches and the table cannot reclaim the width. Mirror the open state
  // onto the outlet instead; style.css collapses it while the dock is closed.
  createEffect(() => {
    const el = outlet();
    if (el) {
      el.setAttribute("data-dock-open", showDock() ? "true" : "false");
    }
    // Desktop rail (fixed overlay, no inline outlet): reserve its width on
    // #app-main so page content can't hide behind it. Below 1200 px the dock
    // is a bottom sheet; with an outlet it ports inline — neither needs the
    // inset. The attribute mirrors open/close, width change, and unmount.
    const railOpen = showDock() && !el && isDesktop();
    document.documentElement.dataset.dockRailOpen = railOpen ? "true" : "false";
    onCleanup(() => {
      document.documentElement.dataset.dockRailOpen = "false";
    });
  });

  /**
   * Escape dismisses an open chart dock.
   *
   * The rail renders `PatternFullscreenView` docked, so its Modal Escape path is
   * unreachable there; this listener is the dock's only Escape gesture. While
   * maximized the Modal owns Escape and its own handler restores the dock, so
   * this listener is detached — one Escape can never close both layers.
   *
   * The options panel owns Escape itself (restore when maximized, close
   * otherwise), so this provider never closes in options mode — that avoids
   * double-firing with the panel's own handler. Escape is also ignored when it
   * originates in an input/textarea/select/contenteditable so the user can
   * dismiss a picker without losing the dock.
   */
  const onDockKeydown = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    if (suppressDockEscape) {
      suppressDockEscape = false;
      return;
    }
    if (mode() === "options") return;
    const target = event.target as HTMLElement | null;
    if (
      target &&
      (target.tagName === "INPUT" ||
        target.tagName === "TEXTAREA" ||
        target.tagName === "SELECT" ||
        target.isContentEditable)
    ) {
      return;
    }
    close();
  };

  createEffect(() => {
    const open = showDock() && !maximized();
    if (open) {
      document.addEventListener("keydown", onDockKeydown);
    } else {
      document.removeEventListener("keydown", onDockKeydown);
    }
    onCleanup(() => document.removeEventListener("keydown", onDockKeydown));
  });

  const renderPanel = () => (
    <Switch
      fallback={
        <Box
          data-testid="symbol-dock"
          tabIndex={-1}
          onMouseEnter={cancelClose}
          onMouseLeave={endPreview}
          onMouseDown={pinFullscreen}
          className="flex flex-1 min-h-0 w-full flex-col overflow-hidden border-l border-fin-border bg-fin-surface focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-fin-primary"
        >
          <DockContent
            state={fullscreen()!}
            onSelectHit={selectFullscreenHit}
            onTimeframeChange={changeFullscreenTimeframe}
            onRefresh={refreshSymbolChart}
            onClose={close}
            onMaximize={() => setMaximized(true)}
            onLive={() => undefined}
          />
        </Box>
      }
    >
      <Match when={mode() === "options"}>
        <Box
          data-testid="symbol-dock"
          data-mode="options"
          tabIndex={-1}
          className="flex flex-1 min-h-0 w-full flex-col overflow-hidden border-l border-fin-border bg-fin-surface focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-fin-primary"
        >
          <ErrorBoundary label="Options" resetKey={optionsSymbol() ?? undefined}>
            <Suspense
              fallback={
                <Box className="flex flex-1 items-center justify-center">
                  <Loader size="sm" />
                </Box>
              }
            >
              <OptionsDockPanel onClose={close} />
            </Suspense>
          </ErrorBoundary>
        </Box>
      </Match>
      <Match when={mode() === "orderbook"}>
        <Box
          data-testid="symbol-dock"
          data-mode="orderbook"
          tabIndex={-1}
          className={ORDERBOOK_DOCK_CLASS}
        >
          <Show
            when={orderbookSymbol()}
            fallback={
              <Box className="flex flex-1 items-center justify-center">
                <Loader size="sm" />
              </Box>
            }
          >
            {(symbol) => (
              <ErrorBoundary label="Order Book" resetKey={symbol()}>
                <Suspense
                  fallback={
                    <Box className="flex flex-1 items-center justify-center">
                      <Loader size="sm" />
                    </Box>
                  }
                >
                  <OrderBookPanel
                    symbol={symbol()}
                    exchange={orderbookMarket()}
                    onClose={close}
                  />
                </Suspense>
              </ErrorBoundary>
            )}
          </Show>
        </Box>
      </Match>
    </Switch>
  );

  return (
    <SymbolDockContext.Provider value={api}>
      {props.children}
      <Show when={showDock()}>
        <Show
          when={outlet()}
          fallback={
            <Show
              when={isDesktop()}
              fallback={
                // Below 1200 px the chart dock navigates away; options has no
                // route to fall back to, so it becomes a bottom sheet instead of
                // a rail that hangs off the left edge.
                <Box
                  onMouseEnter={cancelClose}
                  onMouseLeave={endPreview}
                  className="fixed bottom-0 left-0 right-0 z-[1100] flex flex-col overflow-hidden border-t border-fin-border bg-fin-surface shadow-lg"
                  style={{ height: "62dvh" }}
                  data-testid={mode() === "orderbook" ? "orderbook-dock-sheet" : "options-dock-sheet"}
                >
                  {renderPanel()}
                </Box>
              }
            >
              <Box
                onMouseEnter={cancelClose}
                onMouseLeave={endPreview}
                onMouseDown={pinFullscreen}
                className="fixed right-0 bottom-0 z-[1100] flex flex-col overflow-hidden border-l border-fin-border bg-fin-surface shadow-lg"
                style={{ top: DOCK_TOP, width: "clamp(480px, 36vw, 620px)" }}
              >
                {renderPanel()}
              </Box>
            </Show>
          }
        >
          <Portal target={outlet()!}>
            <Box
              onMouseEnter={cancelClose}
              onMouseLeave={endPreview}
              onMouseDown={pinFullscreen}
              className="flex flex-1 min-h-0 w-full flex-col overflow-hidden border-l border-fin-border bg-fin-surface"
            >
              {renderPanel()}
            </Box>
          </Portal>
        </Show>
      </Show>
      <Show when={maximized() && showDock() && mode() === "chart"}>
        {/* The rail is z-[1100] and the app header is z-[1299]; the maximized
            chart must sit above both. */}
        <Box className="fixed inset-0 z-[1300]">
          <Suspense
            fallback={
              <Box className="absolute inset-0 flex items-center justify-center">
                <Loader size="sm" />
              </Box>
            }
          >
            <ChartPanel
              state={fullscreen()!}
              patternsLoading={fullscreen()?.patternsLoading ?? false}
              docked={false}
              onSelectHit={selectFullscreenHit}
              onTimeframeChange={changeFullscreenTimeframe}
              onRefresh={refreshSymbolChart}
              onClose={restoreDock}
              onLive={() => undefined}
            />
          </Suspense>
        </Box>
      </Show>
    </SymbolDockContext.Provider>
  );
}

/** A component, not a `fn()` call, so the chart is not rebuilt on every state tick. */
function DockContent(props: {
  state: FullscreenChartState;
  onSelectHit: (hit: PatternHitDTO) => void;
  onTimeframeChange: (tf: string) => void;
  onRefresh: () => void;
  onClose: () => void;
  onMaximize: () => void;
  onLive: () => void;
}) {
  /**
   * Detection can trail the displayed series: the 1D chart appends today's tape
   * bar for display only, so `hits`/`bars_ago` stay on the completed-session
   * frame. Without this the dock presents a two-session-old pattern read as if
   * it described the last candle. `stale` already covers the opposite case (the
   * display itself lagging), so it stays untouched here.
   */
  const detectionNote = () => {
    const detected = props.state.detectionAsOf;
    if (!detected) return null;
    const candles = props.state.candles ?? [];
    const barDate = istSessionDate(candles.length ? candles[candles.length - 1].t : null);
    if (!barDate || detected >= barDate) return null;
    return `Detection through ${formatChartTick(detected).toUpperCase()}`;
  };

  return (
    <Box
      data-testid="symbol-dock-body"
      className="relative flex min-h-0 min-w-0 flex-1 flex-col"
    >
      <Show when={detectionNote() || props.state.stale}>
        <Box className="pointer-events-none absolute bottom-2 right-2 z-[1200] flex max-w-[70%] flex-col items-end gap-1">
          <Show when={detectionNote()}>
            {(note) => (
              <Text
                size="xs"
                c="dimmed"
                truncate
                maw={220}
                title="Patterns were detected on this session; the chart also shows newer display-only bars"
                data-testid="dock-detection-asof"
                className="pointer-events-auto text-ui-micro leading-none"
              >
                {note()}
              </Text>
            )}
          </Show>
          <Show when={props.state.stale}>
            <Box className="pointer-events-auto">
              <Tooltip label="Showing cached candles; refreshing in background">
                <Badge size="xs" variant="outline" color="warning" data-testid="dock-stale">
                  {props.state.dataAsOf ? `Cached ${props.state.dataAsOf}` : "Cached"}
                </Badge>
              </Tooltip>
            </Box>
          </Show>
        </Box>
      </Show>
      {/* Phase-2 detection behind an already-painted chart enhances silently;
          the chip is only for the frame with no candles yet. */}
      <Show when={props.state.patternsLoading && !(props.state.candles?.length ?? 0)}>
        <Box
          data-testid="dock-patterns-loading"
          className="pointer-events-none absolute top-2 right-2 z-[1200] flex items-center gap-1 rounded-fin border border-fin-border bg-fin-surface px-1.5 py-0.5"
        >
          <Loader size="xs" />
          <Text size="xs" fw="medium">
            Computing patterns…
          </Text>
        </Box>
      </Show>
      <ErrorBoundary label="Chart" resetKey={props.state.symbol}>
        <Suspense
          fallback={
            <Box className="flex flex-1 items-center justify-center">
              <Loader size="sm" />
            </Box>
          }
        >
          <ChartPanel
            state={props.state}
            patternsLoading={props.state.patternsLoading ?? false}
            docked
            onSelectHit={props.onSelectHit}
            onTimeframeChange={props.onTimeframeChange}
            onRefresh={props.onRefresh}
            onClose={props.onClose}
            onMaximize={props.onMaximize}
            onLive={props.onLive}
          />
        </Suspense>
      </ErrorBoundary>
    </Box>
  );
}

/** Both the rail and the maximized modal must read the same live chart frame. */
function ChartPanel(props: {
  state: FullscreenChartState;
  patternsLoading?: boolean;
  docked: boolean;
  onSelectHit: (hit: PatternHitDTO) => void;
  onTimeframeChange: (tf: string) => void;
  onRefresh: () => void;
  onClose: () => void;
  onLive: () => void;
  onMaximize?: () => void;
}) {
  return (
    <PatternFullscreenView
      opened
      docked={props.docked}
      symbol={props.state.symbol ?? null}
      hit={props.state.hit ?? null}
      hits={props.state.hits ?? []}
      onSelectHit={props.onSelectHit}
      candles={props.state.candles ?? []}
      indicators={props.state.indicators}
      srZones={props.state.srZones}
      timeframe={props.state.timeframe}
      timeframes={FALLBACK_TIMEFRAMES}
      onTimeframeChange={props.onTimeframeChange}
      onRefresh={props.onRefresh}
      loading={props.state.loading ?? false}
      patternsLoading={props.patternsLoading ?? false}
      asOf={props.state.asOf ?? null}
      appliedAsOf={props.state.appliedAsOf ?? null}
      fromDate={props.state.fromDate ?? null}
      chartError={props.state.chartError ?? null}
      chartNote={props.state.chartNote ?? null}
      livePrice={props.state.livePrice ?? null}
      liveChange={props.state.liveChange ?? null}
      market={props.state.market}
      onMaximize={props.onMaximize}
      onClose={props.onClose}
      onLive={props.onLive}
    />
  );
}
