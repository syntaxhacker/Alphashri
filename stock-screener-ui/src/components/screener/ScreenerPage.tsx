import { For, Match, Show, Suspense, Switch, createEffect, createMemo, createSignal, lazy, onCleanup, onMount, type Component } from "solid-js";
import { useParams, useNavigate, useSearchParams } from "@solidjs/router";
import { Box, Stack, Paper, Tabs, Text, Select, Skeleton, useMediaQuery } from "@/ui";
import { IconTable, IconChartDots, IconSettings, IconChartCandle, IconTrendingUp, IconWorld, type TablerIconProps } from "./icons";
import { IconBookmarkPlus } from "@/ui/icons";
import * as state from "../../state";
import type { ApiError } from "../../api/apiError";
import { ScreenerHeader } from "./ScreenerHeader";
// ScreenerContent pulls the table + its whole module tree — heavy module
// evaluation on the critical path of every landing. Load it on first render of
// the Screener tab, not at page boot.
const ScreenerContent = lazy(() =>
  import("./ScreenerContent").then((m) => ({ default: m.ScreenerContent })),
);
// The sector-group strip is the heaviest panel on this route and only the
// Screener tab needs it. Lazy-loading keeps its module (and its exclusive deps)
// out of the shell chunk, so every other tab — and the first paint of the shell
// itself — never pays for it.
const GroupPerformancePanel = lazy(() =>
  import("./GroupPerformancePanel").then((m) => ({ default: m.GroupPerformancePanel })),
);
import { SelectionBar } from "./SelectionBar";
import { IconAlertTriangle, IconChevronLeft, IconChevronRight } from "@/components/common/Icons";
import {
  SEGMENTED_SCROLL_STEP_PX,
  shouldShowSegmentedLeftCue,
  shouldShowSegmentedScrollCue,
} from "@/ui/inputs/SegmentedControl";
import { alpha, SURFACE } from "@/ui/palette";
import { ScreenerInlineFilters } from "./ScreenerInlineFilters";
import { hasScreenerResults } from "../../hooks/useScreenerState";
import { ErrorBoundary } from "../common/ErrorBoundary";
import {
  DEFAULT_VIS_MODE,
  MARKET_VIEW_OPTIONS,
  normalizeMarketView,
  normalizeVis,
} from "../market/MarketMapView";

const CorrelationTab = lazy(() => import("./CorrelationTab").then((m) => ({ default: m.CorrelationTab })));
const ScreenerConfigView = lazy(() => import("./ScreenerConfigView").then((m) => ({ default: m.ScreenerConfigView })));
const FnoScreenerTab = lazy(() =>
  import("./FnoScreenerTab").then((m) => ({ default: m.FnoScreenerTab })),
);
const Swing52wPanel = lazy(() =>
  import("./swing52w/Swing52wPanel").then((m) => ({ default: m.Swing52wPanel })),
);
const WatchlistPanel = lazy(() =>
  import("../market/WatchlistPanel").then((m) => ({ default: m.WatchlistPanel })),
);
const AbnormalRadarPage = lazy(() =>
  import("../abnormal/AbnormalRadarPage").then((m) => ({ default: m.AbnormalRadarPage })),
);
/** Common Icons uses IconProps; adapt to the tab strip's TablerIconProps. */
const IconAbnormalRadar: Component<TablerIconProps> = (props) => (
  <IconAlertTriangle size={props.size} className={props.className} />
);
/** Market view ids addressable as `?view=`, derived from the canonical registry. */
export const MARKET_VIEW_IDS = MARKET_VIEW_OPTIONS.map((o) => o.value);

// The Market panel owns the prop contract (`MarketScreenerPanelProps`), and the
// route is a thin pass-through to it, so the lazy import is typed directly
// rather than re-declared here — a second copy could silently drift.
const MarketTab = lazy(() =>
  import("../../pages/market/MarketScreenerPage").then((m) => ({ default: m.MarketScreenerPage })),
);
import {
  setSymbols,
  setTimeframe,
  setPeriod,
  setPeriodUnit,
} from "../../state/correlation";
import type { Stock } from "../../types";

let marketTabPrefetch: Promise<unknown> | null = null;
/**
 * Warm the Market chunk. Hover/focus/idle all share one promise, so the
 * chunk is requested at most once and never eagerly on mount.
 */
function prefetchMarketTab() {
  if (!marketTabPrefetch) {
    marketTabPrefetch = import("../../pages/market/MarketScreenerPage").catch(() => {
      // Failed chunk loads must not wedge future prefetch attempts.
      marketTabPrefetch = null;
    });
  }
  return marketTabPrefetch;
}

interface ScreenerPageProps {
  screenerOptions: Array<{ id: string; label: string; description?: string }>;
  activeScreener: string;
  onScreenerChange: (id: string) => void;
  onConfigScreenerSelect: (id: string) => void;
  title: string;
  status: string;
  isLoading: boolean;
  autoRefreshSeconds: number;
  provider: string;
  mode: string;
  onRefresh: () => void;
  onAutoRefreshChange: (value: number) => void;
  onProviderChange: (value: string) => void;
  onModeChange: (value: string) => void;
  approachingStocks: Stock[];
  touchedStocks: Stock[];
  onSymbolClick: (symbol: string) => void;
  onSymbolHover: (symbol: string | null) => void;
  onReplayOptions?: (symbol: string) => void;
  error?: string | null;
  /** Typed detail behind `error` (code + Retry-After) for the degraded notice. */
  apiError?: ApiError | null;
  warning?: string | null;
}

/** Shared fallback for every lazy tab: same skeleton, one per boundary. */
function PanelFallback() {
  return <Box className="p-2" data-testid="screener-panel-fallback"><Skeleton h={120} /><Skeleton h={200} className="mt-sm" /></Box>;
}

function firstParam(value: string | string[] | undefined): string | null {
  const raw = Array.isArray(value) ? value[0] : value;
  return raw ?? null;
}

/**
 * The one tab registry: strip rendering, route recognition and owned query
 * params all derive from it, so a tab is added/renamed in exactly one place
 * (its `Match` body below stays explicit — bodies genuinely differ).
 * `label` is the full text; `shortLabel` is the below-640px form, with the
 * remainder in the hidden-below-640 span (F&O's suffix keeps its leading
 * space as a sibling text node, Correlation joins directly).
 */
const SCREENER_TABS: ReadonlyArray<{
  id: string;
  label: string;
  shortLabel: string;
  icon: Component<TablerIconProps>;
  testId: string;
  ownedParams: readonly string[];
  /** Market only: hover/focus warms the lazy chunk (see prefetchMarketTab). */
  prefetch?: boolean;
}> = [
  { id: "screener", label: "Screener", shortLabel: "Screener", icon: IconTable, testId: "tab-screener", ownedParams: [] },
  { id: "fno", label: "F&O (India)", shortLabel: "F&O", icon: IconChartCandle, testId: "tab-fno", ownedParams: [] },
  { id: "watchlist", label: "Watchlist", shortLabel: "Watchlist", icon: IconBookmarkPlus, testId: "tab-watchlist", ownedParams: [] },
  { id: "swing52w", label: "52W Swing (High / Low)", shortLabel: "52W Swing", icon: IconTrendingUp, testId: "tab-swing52w", ownedParams: [] },
  { id: "market", label: "Market", shortLabel: "Market", icon: IconWorld, testId: "tab-market", ownedParams: ["view", "vis", "sector"], prefetch: true },
  { id: "correlation", label: "Correlation", shortLabel: "Corr", icon: IconChartDots, testId: "tab-correlation", ownedParams: ["symbols", "timeframe", "period"] },
  { id: "config", label: "Config", shortLabel: "Config", icon: IconSettings, testId: "tab-config", ownedParams: [] },
  { id: "abnormal", label: "Abnormal Radar", shortLabel: "Abnormal", icon: IconAbnormalRadar, testId: "tab-abnormal", ownedParams: ["severity"] },
];

/**
 * Query params a single tab owns. `navigate` rebuilds the query from scratch, so
 * leaving a tab has to drop its params explicitly — otherwise the next URL keeps
 * params that only mean something on the tab you just left.
 */
const TAB_OWNED_PARAMS: Readonly<Record<string, readonly string[]>> = Object.fromEntries(
  SCREENER_TABS.filter((t) => t.ownedParams.length > 0).map((t) => [t.id, t.ownedParams]),
);

/** Tabs addressable as `/screener/<tab>`. `dashboard` is the folded legacy tab. */
const KNOWN_TABS = new Set([...SCREENER_TABS.map((t) => t.id), "dashboard"]);

/** Market is the default tab, so it stays addressable as bare `/screener`. */
function tabPath(tab: string): string {
  return tab === "market" ? "/screener" : `/screener/${tab}`;
}

/** Legacy query URLs always carry the tab segment, including the default one. */
function legacyTabPath(tab: string): string {
  return `/screener/${tab}`;
}

/**
 * One strip height for every tab. The band owns the single bottom rule, so the
 * kit's own list rule is zeroed — two rules 1px apart read as a fat, fuzzy line.
 */
const TAB_STRIP_STYLE = { "min-height": "26px" } as const;

/** One-line notices for the context band. Never their own row. */
function useAlertNotes(props: { activeScreener: string; warning?: string | null }) {
  return createMemo(() => {
    const out: string[] = [];
    if (props.activeScreener === "52w_high") {
      out.push("52W from Upstox daily; LTP live when broker connected.");
    }
    if (props.warning) {
      out.push(props.warning);
    }
    return out;
  });
}

export function ScreenerPage(props: ScreenerPageProps) {
  const [searchParams, setSearchParams] = useSearchParams();
  const params = useParams<{ tab?: string }>();
  const navigate = useNavigate();

  const pathTab = () => {
    const raw = params.tab;
    const value = Array.isArray(raw) ? raw[0] : raw;
    return value && KNOWN_TABS.has(value) ? value : null;
  };
  /** Pre-path URLs (`/screener?tab=…`) still resolve; an effect moves them to the path form. */
  const legacyTab = () => {
    const raw = firstParam(searchParams.tab);
    return raw && KNOWN_TABS.has(raw) ? raw : null;
  };
  const activeTab = createMemo(() => pathTab() ?? legacyTab() ?? "market");
  const marketView = () => normalizeMarketView(firstParam(searchParams.view));
  const marketVis = () => normalizeVis(firstParam(searchParams.vis));
  // Notification deep links (`?sector=`): live read like `?view=`/`?vis=`.
  // The panel seeds once per distinct value, so a param present at mount
  // drills, a dropped param (tab-leave strips it via ownedParams) cannot
  // resurrect the drill on remount, and a mid-mount URL write — an in-page
  // Vis/Tailwind row navigating to `?sector=` — re-seeds the mounted panel.
  const initialSector = () => firstParam(searchParams.sector)?.trim() || undefined;
  const isMarketTab = () => activeTab() === "market";
  const isFnoTab = () => activeTab() === "fno";
  const isSwing52wTab = () => activeTab() === "swing52w";
  // ≥1024px on the Market tab the sub-tabs render inside the panel's command
  // bar instead of this header row (one 40px bar, not two stacked rows).
  const isNarrow1024 = useMediaQuery("(max-width: 1023px)");
  // Focus restore across the strip's two homes: arrows/Home/End activate
  // the next tab (ui Tabs automatic activation focuses it first), and
  // crossing Market↔other tabs at ≥1024px remounts the strip in the other
  // home, destroying the focused node. The Tabs onChange below arms the
  // restore when activation came from a focused strip tab (before it
  // navigates); once the remount settles, if focus fell to <body>, the
  // activated tab is re-focused in its new home.
  let tabFocusRestoreArmed = false;
  createEffect(() => {
    const tab = activeTab();
    if (!tabFocusRestoreArmed) return;
    tabFocusRestoreArmed = false;
    queueMicrotask(() => {
      if (document.activeElement && document.activeElement !== document.body) return;
      document
        .querySelector<HTMLElement>(`[data-testid="screener-tab-list"] button[data-value="${tab}"]`)
        ?.focus();
    });
  });

  const ownedByAnotherTab = (tab: string, key: string) =>
    Object.entries(TAB_OWNED_PARAMS).some(([owner, keys]) => owner !== tab && keys.includes(key));

  /**
   * Query for `tab`: drops the legacy `tab` param and every param owned by the
   * tab being left, keeps the rest (e.g. the `screener` profile).
   */
  const searchForTab = (tab: string): string => {
    const query = new URLSearchParams();
    for (const [key, raw] of Object.entries(searchParams)) {
      if (raw == null) continue;
      const value = Array.isArray(raw) ? raw.join(",") : raw;
      if (value === "" || key === "tab" || ownedByAnotherTab(tab, key)) continue;
      // Both Market selectors are canonicalised before the shell echoes them:
      // a retired `?view=map` or a bogus `?vis=` must never survive a redirect.
      const canonical =
        key === "view" ? normalizeMarketView(value)
        : key === "vis" ? normalizeVis(value)
        : value;
      // Table is the default view and is never written to the URL (the panel
      // writes `null` for it), so a canonical `table` — including a retired
      // `?view=movers` — drops out instead of surviving as `view=table`.
      if (key === "view" && canonical === "table") continue;
      query.append(key, canonical);
    }
    return query.toString();
  };

  /**
   * One navigation per tab change. The path carries the tab; the query is
   * rebuilt so a param written by the tab being left never survives, and the
   * navigation is pushed so Back walks the tabs.
   */
  const navigateToTab = (
    path: string,
    searchFor: string,
    extra?: Record<string, string>,
    options?: { replace?: boolean },
  ) => {
    const query = new URLSearchParams(searchFor);
    for (const [key, value] of Object.entries(extra ?? {})) query.set(key, value);
    const search = query.toString();
    navigate(`${path}${search ? `?${search}` : ""}`, options);
  };

  // Old `?tab=` links converge on the path form; `replace` keeps them out of history.
  createEffect(() => {
    const legacy = legacyTab();
    if (!legacy || legacy === "dashboard") return;
    navigateToTab(legacyTabPath(legacy), searchForTab(legacy), undefined, { replace: true });
  });

  // The retired Dashboard tab (and the retired Market movers view) lands on
  // the default Market table view; neither legacy spelling survives in the URL.
  createEffect(() => {
    if (activeTab() !== "dashboard" && firstParam(searchParams.view) !== "movers") return;
    const query = new URLSearchParams(searchForTab("market"));
    query.delete("view");
    navigateToTab(legacyTabPath("market"), query.toString(), undefined, { replace: true });
  });

  // Deep Value folded into Market as its `value` view. Its id is retired from
  // KNOWN_TABS, so the raw param/segment is read instead of `activeTab()`.
  createEffect(() => {
    if (firstParam(searchParams.tab) !== "deepvalue" && firstParam(params.tab) !== "deepvalue") return;
    navigateToTab(legacyTabPath("market"), searchForTab("market"), { view: "value" }, { replace: true });
  });

  // The retired Events tab lands on the default Market tab; neither legacy
  // spelling (`?tab=events` or `/screener/events`) survives in the URL. Its id
  // is retired from KNOWN_TABS, so the raw param/segment is read instead of
  // `activeTab()` (same pattern as Deep Value above).
  createEffect(() => {
    if (firstParam(searchParams.tab) !== "events" && firstParam(params.tab) !== "events") return;
    navigateToTab(legacyTabPath("market"), searchForTab("market"), undefined, { replace: true });
  });

  // Warm the Market chunk once the browser is idle after mount; hover/focus
  // on the tab does the same sooner. Never blocks the initial load.
  onMount(() => {
    const w = window;
    if (typeof w.requestIdleCallback === "function") {
      const id = w.requestIdleCallback(prefetchMarketTab, { timeout: 2500 });
      onCleanup(() => w.cancelIdleCallback?.(id));
      return;
    }
    const id = window.setTimeout(prefetchMarketTab, 1500);
    onCleanup(() => window.clearTimeout(id));
  });

  // Profile options for the toolbar Select. Memoised so the array identity is
  // stable across renders — an inline `.map` in JSX handed the select a new
  // `data` array on every store tick.
  const screenerSelectData = createMemo(() =>
    props.screenerOptions.map((o) => ({ value: o.id, label: o.label })),
  );

  const setActiveTab = (tab: string) => {
    if (tab === activeTab()) return;
    navigateToTab(tabPath(tab), searchForTab(tab));
  };

  const handleCompare = () => {
    const syms = state.selectedSymbols;
    if (syms.length < 2) return;
    setSymbols(syms);
    setTimeframe("daily");
    setPeriod(90);
    setPeriodUnit("days");
    // The tab fetches on mount from the params written below; fetching here too
    // would race it and could let the older response publish last.
    state.clearSelectedSymbols();
    navigateToTab(tabPath("correlation"), searchForTab("correlation"), {
      symbols: syms.join(","),
      timeframe: "daily",
      period: "90",
    });
  };

  const alertNotes = useAlertNotes(props);
  const hasResults = () => hasScreenerResults(props.approachingStocks, props.touchedStocks);

  // Market is both the default tab and the transient state while a legacy
  // `?tab=dashboard` URL converges on the path form, so one component serves
  // the explicit Match and the Switch fallback.
  // One tab strip, two homes: this header row below 1024px / on other tabs,
  // the Market panel's command bar at ≥1024px on the Market tab. The gates
  // are complementary, so exactly one instance is ever mounted. Below 640px
  // the decorative icons yield and tab padding tightens (five labels ≈280px
  // at phone metrics with F&O without "(India)" and Correlation shortened
  // to Corr, fitting beside the structural 32px left reserve); the strip is
  // a scrollport with
  // a fade cue like SegmentedControl's, so any residual overflow (narrower
  // widths, the command-bar home) stays reachable instead of clipping tabs.
  const ScreenerTabs = () => {
    let wrapEl: HTMLDivElement | undefined;
    const [showRightCue, setShowRightCue] = createSignal(false);
    const [showLeftCue, setShowLeftCue] = createSignal(false);
    const scrollerEl = () =>
      wrapEl?.querySelector<HTMLElement>("[data-testid='screener-tabs']") ?? null;
    const measure = () => {
      const el = scrollerEl();
      if (!el) return;
      setShowRightCue(
        shouldShowSegmentedScrollCue(el.scrollWidth, el.clientWidth, el.scrollLeft),
      );
      // First tab active rests at scroll start: no left cue/gutter over it.
      setShowLeftCue(
        shouldShowSegmentedLeftCue(el.scrollWidth, el.clientWidth, el.scrollLeft) &&
          activeTab() !== "screener",
      );
    };
    // Scroll and resize fire many times per frame and each measurement reads
    // layout (forced reflow). One read per frame is all the cue can show.
    let frame = 0;
    const scheduleMeasure = () => {
      if (typeof requestAnimationFrame !== "function") {
        measure();
        return;
      }
      if (frame !== 0) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        measure();
      });
    };
    const scrollTabs = (direction: 1 | -1) => {
      const el = scrollerEl();
      if (!el) return;
      el.scrollLeft = Math.max(
        0,
        Math.min(el.scrollLeft + direction * SEGMENTED_SCROLL_STEP_PX, el.scrollWidth),
      );
      scheduleMeasure();
    };
    onMount(() => {
      measure();
      const el = scrollerEl();
      el?.addEventListener("scroll", scheduleMeasure);
      window.addEventListener("resize", scheduleMeasure);
      const observer =
        typeof ResizeObserver !== "undefined" && el ? new ResizeObserver(scheduleMeasure) : undefined;
      if (observer && el) observer.observe(el);
      onCleanup(() => {
        el?.removeEventListener("scroll", scheduleMeasure);
        window.removeEventListener("resize", scheduleMeasure);
        observer?.disconnect();
        if (frame !== 0 && typeof cancelAnimationFrame === "function") cancelAnimationFrame(frame);
        frame = 0;
      });
    });
    return (
    <div
      ref={(el) => (wrapEl = el)}
      className="relative flex-1 min-w-0"
      style={{ "margin-left": showLeftCue() ? "32px" : "0px" }}
    >
    <Tabs
      data-testid="screener-tabs"
      value={activeTab()}
      onChange={(v) => {
        if (v && v !== "screener") state.setSelectedSymbols([]);
        // Arm focus restore when activation came from a focused strip tab
        // (arrow/Home/End focus the target before calling onChange), so a
        // cross-home remount can re-focus it instead of dropping to <body>.
        const active = document.activeElement as HTMLElement | null;
        if (
          v &&
          active?.dataset?.value &&
          document.querySelector('[data-testid="screener-tab-list"]')?.contains(active)
        ) {
          tabFocusRestoreArmed = true;
        }
        if (v) setActiveTab(v);
      }}
      className="flex-1 min-w-0 overflow-x-auto"
      style={{ "padding-right": showRightCue() ? "32px" : undefined }}
    >
      <Tabs.List
        data-testid="screener-tab-list"
        className="flex-1 min-w-0"
        style={{ "border-bottom-width": "0px", "min-height": "26px" }}
      >
        {/* `onFocus` is not on `UITabProps` (shared type) but `Tab`
            forwards unknown props to the DOM, so the focus path still
            warms the chunk instead of silently disappearing. */}
        <For each={SCREENER_TABS}>
          {(tab) => {
            const Icon = tab.icon;
            const suffix = tab.label.slice(tab.shortLabel.length);
            return (
              <Tabs.Tab
                value={tab.id}
                leftSection={<span class="hidden min-[640px]:inline-flex"><Icon size={14} /></span>}
                data-testid={tab.testId}
                style={TAB_STRIP_STYLE}
                className="max-[639px]:px-2"
                onMouseEnter={tab.prefetch ? () => void prefetchMarketTab() : undefined}
                {...(tab.prefetch ? ({ onFocus: () => void prefetchMarketTab() } as Record<string, unknown>) : {})}
              >
                <span class="whitespace-nowrap">
                  {tab.shortLabel}
                  {suffix.startsWith(" ") ? " " : ""}
                  {suffix.trim() ? <span class="hidden min-[640px]:inline">{suffix.trim()}</span> : null}
                </span>
              </Tabs.Tab>
            );
          }}
        </For>
      </Tabs.List>
    </Tabs>
    <Show when={showLeftCue()}>
      <div
        className="pointer-events-none absolute inset-y-0 flex w-8 items-center justify-center"
        style={{ left: "-32px" }}
      >
        <button
          type="button"
          aria-label="Scroll screener tabs left"
          data-testid="screener-tabs-scroll-left"
          tabIndex={-1}
          className="pointer-events-auto flex h-5 w-5 items-center justify-center text-fin-text hover:text-fin-primary"
          onClick={() => scrollTabs(-1)}
        >
          <IconChevronLeft size={14} />
        </button>
      </div>
    </Show>
    <Show when={showRightCue()}>
      <div
        className="pointer-events-none absolute inset-y-0 right-0 flex w-8 items-center justify-end"
        style={{ background: `linear-gradient(to right, ${alpha(SURFACE, 0)}, ${SURFACE})` }}
      >
        <button
          type="button"
          aria-label="Scroll screener tabs"
          data-testid="screener-tabs-scroll"
          tabIndex={-1}
          className="pointer-events-auto flex h-5 w-5 items-center justify-center text-fin-text hover:text-fin-primary"
          onClick={() => scrollTabs(1)}
        >
          <IconChevronRight size={14} />
        </button>
      </div>
    </Show>
    </div>
    );
  };

  const MarketPanel = () => (
    <div
      data-testid="market-tab-panel"
      class="min-w-0 min-h-0 overflow-hidden flex flex-1"
    >
      <Suspense fallback={<PanelFallback />}>
        <ErrorBoundary label="Market screener">
          <MarketTab
            headerTabs={<ScreenerTabs />}
            initialView={marketView()}
            onViewChange={(v) => {
              const view = normalizeMarketView(v);
              setSearchParams({ view: view === "table" ? null : view }, { replace: true });
            }}
            initialVis={marketVis()}
            initialSector={initialSector()}
            onVisChange={(v) => {
              const vis = normalizeVis(v);
              setSearchParams({ vis: vis === DEFAULT_VIS_MODE ? null : vis }, { replace: true });
            }}
          />
        </ErrorBoundary>
      </Suspense>
    </div>
  );

  // Only the Screener tab mounts the header controls; the other tabs keep the
  // compact single row and must not pay an empty second row below sm.
  const showsHeaderControls = () => !isMarketTab() && !isFnoTab() && !isSwing52wTab();

  return (
    <Box className="h-full min-h-0 w-full flex flex-col overflow-hidden p-4">
      <Stack id="screener-main" data-testid="screener-page" gap={12} className="min-h-0 w-full flex-1 overflow-hidden">
        {/* Hidden at ≥1024px on the Market tab: the panel command bar owns
            the tab segment there (single 40px top bar). */}
        <Show when={!isMarketTab() || isNarrow1024()}>
        <Paper
          radius={0}
          data-testid="screener-controls"
          // Below sm the header actions get their own row instead of squeezing
          // the profile select into a sliver at the left edge; sm+ is one 30px band.
          className={`flex items-center gap-2 flex-shrink-0 overflow-hidden border-b border-fin-border ${
            showsHeaderControls()
              ? "flex-wrap min-h-[30px] sm:h-[30px] sm:max-h-[30px] sm:flex-nowrap"
              : "h-[30px] max-h-[30px] flex-nowrap"
          }`}
        >
          <Box className={`flex items-center gap-2 min-w-0 flex-1 overflow-hidden ${showsHeaderControls() ? "max-[639px]:w-full" : ""}`}>
            <Show when={isMarketTab()} fallback={
              <Show when={isFnoTab()} fallback={
                <Show when={isSwing52wTab()} fallback={
                  <Select
                    value={props.activeScreener}
                    onChange={(v) => v && props.onScreenerChange(v)}
                    data={screenerSelectData()}
                    size="sm"
                    w={148}
                    data-testid="screener-select"
                    aria-label="Screener"
                  />
                }>
                  <Text
                    size="xs"
                    fw={600}
                    data-testid="swing52w-tab-label"
                    className="w-[148px] flex-shrink-0 hidden md:block"
                  >
                    52W Swing (High / Low)
                  </Text>
                </Show>
              }>
                <Text
                  size="xs"
                  fw={600}
                  data-testid="fno-tab-label"
                  className="w-[148px] flex-shrink-0 hidden md:block"
                >
                  F&O Momentum (India)
                </Text>
              </Show>
            }>
              <Text size="xs" fw={600} data-testid="market-tab-label" className="w-auto flex-shrink-0 min-[640px]:w-[148px]">
                Market
              </Text>
            </Show>
            <ScreenerTabs />
          </Box>
          <Box
            className={`flex-shrink-0 flex items-center flex-nowrap ml-auto ${
              showsHeaderControls() ? "max-[639px]:ml-0 max-[639px]:w-full" : ""
            }`}
            data-testid="screener-header-actions"
          >
            <Show when={showsHeaderControls()}>
              <ScreenerHeader
                status={props.status}
                isLoading={props.isLoading}
                autoRefreshSeconds={props.autoRefreshSeconds}
                provider={props.provider}
                mode={props.mode}
                onRefresh={props.onRefresh}
                onAutoRefreshChange={props.onAutoRefreshChange}
                onProviderChange={props.onProviderChange}
                onModeChange={props.onModeChange}
                hideStatus
                disableControls={props.isLoading && !hasResults()}
              />
            </Show>
          </Box>
        </Paper>
        </Show>
        <Box
          id="screener-content"
          data-testid="screener-content"
          flex={1}
          className="flex-1 min-h-0 flex overflow-hidden"
        >
          <Switch fallback={<MarketPanel />}>
            <Match when={activeTab() === "screener"}>
              <div
                data-testid="screener-panel"
                class="min-w-0 min-h-0 flex-1 flex flex-row items-start gap-1 overflow-hidden"
              >
                {/* Below 900px the results own the whole row; the rail stays
                    mounted (and keeps its testids) but is visually removed. */}
                <Box className="flex h-full min-h-0 max-[899px]:hidden" data-testid="screener-group-performance-host">
                  <Suspense fallback={<Box className="p-1"><Skeleton h={24} /></Box>}>
                    <ErrorBoundary label="Screener groups">
                      <GroupPerformancePanel />
                    </ErrorBoundary>
                  </Suspense>
                </Box>
                {/* F11 height contract (Market list-mode analogue): the results
                    panel follows its content instead of stretching to the
                    frame height, capped at max-h-full so long lists shrink
                    the inner regions and hand scrolling to each section
                    table's own scrollport. Residual space below is the
                    parent row's, never an empty tail inside this panel. */}
                <Paper
                  radius={2}
                  flex={1}
                  p={0}
                  data-testid="screener-results-panel"
                  className="min-w-0 min-h-0 max-h-full self-start flex flex-col overflow-hidden bg-fin-surface"
                >
                  {/* Always-mounted 24px band: status, warning notes and the first
                      filter all live here, so none of them can shift the table. */}
                  <ScreenerInlineFilters
                    activeScreener={props.activeScreener}
                    provider={props.provider}
                    mode={props.mode}
                    status={props.status}
                    // Initial loading: the centred ScreenerLoading is the sole
                    // labelled message (role=status); the band chip would
                    // repeat "Loading..." at the panel's top-right.
                    hideStatus={props.isLoading && !hasResults()}
                    notes={alertNotes()}
                    embedded
                  />
                  <Box flex={1} className="min-h-0 overflow-hidden flex flex-col gap-1">
                    <Suspense fallback={<PanelFallback />}>
                      <ErrorBoundary label="Screener">
                        <ScreenerContent
                          approachingStocks={props.approachingStocks}
                          touchedStocks={props.touchedStocks}
                          isLoading={props.isLoading}
                          error={props.error}
                          apiError={props.apiError}
                          onRefresh={props.onRefresh}
                          onSymbolClick={props.onSymbolClick}
                          onSymbolHover={props.onSymbolHover}
                          onReplayOptions={props.onReplayOptions}
                          activeScreener={props.activeScreener}
                        />
                      </ErrorBoundary>
                    </Suspense>
                    <SelectionBar onCompare={handleCompare} />
                  </Box>
                </Paper>
              </div>
            </Match>
            <Match when={isSwing52wTab()}>
              <div
                data-testid="swing52w-tab-panel"
                class="min-w-0 min-h-0 overflow-hidden flex flex-1"
              >
                <Suspense fallback={<PanelFallback />}>
                  <ErrorBoundary label="52W Swing screener">
                    <Swing52wPanel
                      provider={props.provider}
                      mode={props.mode}
                      onSymbolClick={props.onSymbolClick}
                      onSymbolHover={props.onSymbolHover}
                    />
                  </ErrorBoundary>
                </Suspense>
              </div>
            </Match>
            <Match when={isFnoTab()}>
              <div
                data-testid="fno-tab-panel"
                class="min-w-0 min-h-0 overflow-hidden flex flex-1"
              >
                <Suspense fallback={<PanelFallback />}>
                  <ErrorBoundary label="F&O screener">
                    <FnoScreenerTab />
                  </ErrorBoundary>
                </Suspense>
              </div>
            </Match>
            <Match when={activeTab() === "watchlist"}>
              <div
                data-testid="watchlist-tab-panel"
                class="min-w-0 min-h-0 overflow-hidden flex flex-1"
              >
                <Suspense fallback={<PanelFallback />}>
                  <ErrorBoundary label="Watchlist">
                    <WatchlistPanel />
                  </ErrorBoundary>
                </Suspense>
              </div>
            </Match>
            <Match when={isMarketTab()}>
              <MarketPanel />
            </Match>
            <Match when={activeTab() === "correlation"}>
              <div
                data-testid="correlation-tab-panel"
                class="min-w-0 min-h-0 flex-1 overflow-y-auto overflow-x-hidden flex"
              >
                <Suspense fallback={<PanelFallback />}>
                  <CorrelationTab />
                </Suspense>
              </div>
            </Match>
            <Match when={activeTab() === "config"}>
              <div
                data-testid="config-tab-panel"
                class="min-w-0 min-h-0 flex-1 overflow-y-auto overflow-x-hidden flex"
              >
                <Suspense fallback={<PanelFallback />}>
                  <ScreenerConfigView
                    screenerOptions={props.screenerOptions}
                    activeScreener={props.activeScreener}
                    onScreenerChange={props.onConfigScreenerSelect}
                    onSymbolClick={props.onSymbolClick}
                  />
                </Suspense>
              </div>
            </Match>
            <Match when={activeTab() === "abnormal"}>
              <div
                data-testid="abnormal-tab-panel"
                class="min-w-0 min-h-0 overflow-hidden flex flex-1"
              >
                <Suspense fallback={<PanelFallback />}>
                  <ErrorBoundary label="Abnormal Radar">
                    <AbnormalRadarPage />
                  </ErrorBoundary>
                </Suspense>
              </div>
            </Match>
          </Switch>
        </Box>
      </Stack>
    </Box>
  );
}
