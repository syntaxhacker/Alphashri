import {
  For,
  Index,
  Show,
  createEffect,
  createMemo,
  createSignal,
  createUniqueId,
  onCleanup,
  onMount,
} from "solid-js";
import { Box, Button, Select, Skeleton, Text, ToolbarRow, useMediaQuery } from "@/ui";
import {
  NEGATIVE,
  POSITIVE,
  VIZ_BG,
  VIZ_DOWN,
  VIZ_GRID,
  VIZ_MUTED,
  VIZ_PANEL,
  VIZ_TEXT,
  VIZ_UP,
} from "@/ui/palette";
import { TZ_IST } from "@/config/constants";
import { hasLogo, symbolLogoUrl } from "@/config/logos";
import { displaySymbol } from "@/config/tvSymbols";
import { SymbolLink } from "@/components/common/SymbolLink";
import { SymbolAvatar } from "@/components/screener/SymbolAvatar";
import { marketColorRampCss, marketTileColor } from "./marketTreemap";
import { robustScaleMax } from "./vis/visScale";
import { BarSpringBank } from "./themeBarSprings";
import { fetchSectorGroups } from "@/api/sector";
import { fetchThemeDetail } from "@/api/rotation";
import type { SectorGroup, SectorPeriod } from "@/types/sector";
import type { MarketRow } from "@/types/marketScreener";
import type { ThemeDetailResponse, ThemeMemberDetail } from "@/types/rotation";
import type { VisRenderProps } from "./MarketMapView";

export const THEME_PERIODS = ["1D", "1W", "1M", "3M", "6M", "YTD", "1Y"] as const;
const PERIOD_OPTIONS = THEME_PERIODS.map((value) => ({ value, label: value }));
const PERIOD_SET = new Set<string>(THEME_PERIODS);

/** One template per breakpoint, shared by every board row so columns stay aligned. */
const BOARD_GRID_COLUMNS = {
  wide: "160px minmax(0,1fr) 56px 72px 112px",
  narrow: "110px minmax(0,1fr) 56px 72px",
} as const;

function isThemePeriod(value: unknown): value is SectorPeriod {
  return typeof value === "string" && PERIOD_SET.has(value);
}

/**
 * The backend's stable theme key. Sectors/industries have no slug, so there is
 * deliberately no name-derived fallback — that would request a URL the API
 * cannot resolve.
 */
export function themeSlug(group: SectorGroup): string | null {
  const slug = group.slug;
  return typeof slug === "string" && slug.trim() !== "" ? slug.trim() : null;
}


/** Plain-words legend for the H/L codes; kept short enough for both footers. */
const BREADTH_LEGEND = "H/L = % within 5% of 52W high / 10% of 52W low";

const finite = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;

/**
 * Heatmap-tab red → neutral → green ramp with a square-root move. A small
 * signed change stays visible beside a large one; zero is the ramp midpoint.
 * Bar *length* stays linear (themeBarTransform) — only the fill is curved.
 */
export function themeBarColor(change: number, extent: number): string {
  const value = finite(change);
  const span = Number.isFinite(extent) && extent > 0 ? extent : 1;
  const curved = Math.sign(value) * span * Math.sqrt(Math.min(Math.abs(value) / span, 1));
  return marketTileColor(curved, -span, span);
}

export interface ThemeBarScale {
  /** Scale for the left half-track (negative change), 0..1. */
  negative: number;
  /** Scale for the right half-track (positive change), 0..1. */
  positive: number;
}

/**
 * Zero-centred bar as per-half scales: each half-track is 50% of the track,
 * scaled to max |change|. Both halves render full size and animate with
 * `transform: scaleX()`, so a data update never relayouts the row.
 */
export function themeBarTransform(change: number, extent: number): ThemeBarScale {
  const span = Number.isFinite(extent) && extent > 0 ? extent : 1;
  const value = finite(change);
  const t = Math.min(Math.abs(value) / span, 1);
  return value < 0 ? { negative: t, positive: 0 } : { negative: 0, positive: t };
}

/**
 * Shared bar-length and colour extent: the largest |change| (floor 0.5), with a
 * robust ceiling so one outlier theme cannot flatten every other bar. With no
 * dominating value the ceiling is the plain maximum, so normal boards are
 * unchanged. A bar past the ceiling clamps to the rail; its printed change
 * stays exact.
 */
export function themeExtent(groups: readonly Pick<SectorGroup, "change">[]): number {
  const magnitudes = groups.map((group) => Math.abs(finite(group.change)));
  return Math.max(0.5, robustScaleMax(magnitudes) ?? 0);
}

/** Backend timestamps are UTC; the desk clock is IST, like every other UI time. */
export function asOfTime(raw: string | undefined): string {
  if (!raw) return "—";
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return "—";
  try {
    return new Intl.DateTimeFormat("en-GB", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZone: TZ_IST,
    }).format(date);
  } catch {
    return "—";
  }
}

/** A quoted row with no change prints a dash, never a fabricated +0.00%. */
const changeText = (value: number | null | undefined): string =>
  typeof value === "number" && Number.isFinite(value)
    ? `${value > 0 ? "+" : ""}${value.toFixed(2)}%`
    : "—";

const breadthPct = (value: number | null | undefined): string =>
  typeof value === "number" && Number.isFinite(value) ? `${Math.round(value)}%` : "—";

const isValidPct = (value: number | null | undefined): value is number =>
  typeof value === "number" && Number.isFinite(value);

/** Both sides missing reads plainly; a single missing side keeps its dash. */
const breadthText = (group: SectorGroup): string => {
  if (!isValidPct(group.near_high_pct) && !isValidPct(group.near_low_pct)) return "52W n/a";
  return `H ${breadthPct(group.near_high_pct)} · L ${breadthPct(group.near_low_pct)}`;
};

/** Words for the detail header; a missing side keeps its H/L code + dash. */
const detailBreadthText = (
  group: Pick<SectorGroup, "near_high_pct" | "near_low_pct" | "median_pos_52w"> | null | undefined,
): string => {
  const high = group?.near_high_pct;
  const low = group?.near_low_pct;
  const median = group?.median_pos_52w;
  if (!isValidPct(high) && !isValidPct(low)) {
    return isValidPct(median) ? `52W n/a · median ${breadthPct(median)} of range` : "52W n/a";
  }
  const highText = isValidPct(high) ? `${breadthPct(high)} near high` : "H —";
  const lowText = isValidPct(low) ? `${breadthPct(low)} near low` : "L —";
  const medianText = isValidPct(median) ? `median ${breadthPct(median)} of range` : "median —";
  return `${highText} · ${lowText} · ${medianText}`;
};

/** Breadth in words for tooltips; a missing side is omitted, both missing is `52W n/a`. */
const breadthWords = (group: SectorGroup): string => {
  const parts: string[] = [];
  if (isValidPct(group.near_high_pct)) parts.push(`${breadthPct(group.near_high_pct)} near 52W high`);
  if (isValidPct(group.near_low_pct)) parts.push(`${breadthPct(group.near_low_pct)} near 52W low`);
  return parts.length > 0 ? parts.join(" · ") : "52W n/a";
};

const medianTip = (group: SectorGroup): string =>
  `median ${breadthPct(group.median_pos_52w)} of 52W range`;

const tooltipText = (group: SectorGroup): string =>
  `${group.name} · ${changeText(group.change)} · ${group.stock_count} stocks · ` +
  `${group.advances} advances / ${group.declines} declines · ${breadthWords(group)}`;

/** Fixed human copy for load failures; the raw upstream detail goes to the console only. */
const THEME_LOAD_ERROR = "Themes could not be loaded. Try again.";
const THEME_DETAIL_ERROR = "Theme details could not be loaded. Try again.";

interface ThemeMember {
  symbol: string;
  name: string;
  logoid: string | null;
  price: number | null;
  change: number | null;
  cap: number | null;
  relVol: number | null;
  hasQuote: boolean;
}

/** The columns the member join needs from the all-equity snapshot. */
type JoinRow = Pick<
  MarketRow,
  "symbol" | "name" | "logoid" | "close" | "change" | "relativeVolume" | "marketCapCr"
>;

/** Scale endpoint for the change axis, e.g. `2.8%` at extent 2.8. */
const extentText = (value: number): string => `${Number(value.toFixed(2))}%`;

/**
 * Tile row 2 spells a missing amount out in the tile itself ("no change" /
 * "no rel vol") — a bare dash read as `-- 1.4×` and only the footnote
 * explained it. Present values keep the compact signed / × forms.
 */
const memberChangeText = (value: number | null): string =>
  value === null ? "no change" : changeText(value);

const relVolText = (value: number | null): string =>
  value === null ? "no rel vol" : `${value.toFixed(1)}×`;

const relVolTip = (value: number | null): string =>
  value === null ? "rel vol n/a" : `rel vol ${value.toFixed(1)}×`;

/**
 * Market → Vis "Themes": a sorted, zero-centred diverging bar chart (the D3
 * horizontal-bar form, with ECharts-style negative bars). One fetch per period
 * with an AbortController; a superseded response is dropped even if it lands
 * last. Selection opens the constituents beside the chart (wide); at narrow
 * widths the detail is the single surface while open (the board hides
 * beneath it, mounted but display:none, and returns on close), and the full
 * name is always printed in the row.
 */
export function ThemeBoard(props: VisRenderProps) {
  const [period, setPeriod] = createSignal<SectorPeriod>("1D");
  const [reload, setReload] = createSignal(0);
  const [groups, setGroups] = createSignal<SectorGroup[]>([]);
  const [lastUpdated, setLastUpdated] = createSignal<string | undefined>(undefined);
  const [loading, setLoading] = createSignal(true);
  const [error, setError] = createSignal<string | null>(null);
  const [selected, setSelected] = createSignal<SectorGroup | null>(null);
  const [detail, setDetail] = createSignal<ThemeDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = createSignal(false);
  const [detailError, setDetailError] = createSignal<string | null>(null);
  const [detailReload, setDetailReload] = createSignal(0);
  const [focusRequested, setFocusRequested] = createSignal(false);
  const [boardAtBottom, setBoardAtBottom] = createSignal(false);
  const [boardOverflows, setBoardOverflows] = createSignal(false);
  const desktop = useMediaQuery("(min-width: 900px)", true);
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const detailId = createUniqueId();

  // One spring bank for every row bar: a data update retargets transform-only
  // halves, so no row relayouts, and the loop only runs while the board is on
  // screen, the tab is visible and something is still moving.
  const barBank = new BarSpringBank();
  createEffect(() => barBank.setReduced(reducedMotion()));
  onCleanup(() => barBank.dispose());

  let listController: AbortController | null = null;
  let detailController: AbortController | null = null;
  /** The row that opened the detail, so closing it can put focus back. */
  let selectedRowEl: HTMLElement | null = null;

  /** Only an explicit selection moves focus; an initial render never does. */
  const selectTheme = (group: SectorGroup, origin?: HTMLElement) => {
    selectedRowEl = origin ?? null;
    setFocusRequested(true);
    setSelected(group);
  };

  /**
   * The detail is an in-flow disclosure, not a modal, so closing it must return
   * focus to the row instead of dropping it on <body>. Escape is the keyboard
   * equivalent of the visible "All themes" control.
   */
  const closeDetail = () => {
    const origin = selectedRowEl;
    selectedRowEl = null;
    setSelected(null);
    queueMicrotask(() => {
      if (origin?.isConnected) origin.focus();
    });
  };

  createEffect(() => {
    const selectedPeriod = period();
    // Read to register the retry counter as a dependency; the value is not used.
    const _attempt = reload();
    listController?.abort();
    const controller = new AbortController();
    listController = controller;
    setLoading(true);
    setError(null);
    setSelected(null);
    setDetail(null);

    const us = props.currency === "USD";
    void fetchSectorGroups({
      classify: "theme",
      period: selectedPeriod,
      market: us ? "america" : "india",
      signal: controller.signal,
    })
      .then((payload) => {
        if (controller.signal.aborted || listController !== controller) return;
        setGroups(payload.groups ?? []);
        setLastUpdated(payload.last_updated);
        setLoading(false);
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted || listController !== controller) return;
        console.error("[ThemeBoard] Failed to load themes", reason);
        setError(THEME_LOAD_ERROR);
        setGroups([]);
        setLoading(false);
      });
  });

  createEffect(() => {
    const group = selected();
    const slug = group ? themeSlug(group) : null;
    const _attempt = detailReload();
    detailController?.abort();
    if (!slug) {
      setDetail(null);
      setDetailLoading(false);
      setDetailError(null);
      return;
    }
    const controller = new AbortController();
    detailController = controller;
    setDetail(null);
    setDetailLoading(true);
    setDetailError(null);

    void fetchThemeDetail(slug, controller.signal)
      .then((payload) => {
        if (controller.signal.aborted || detailController !== controller) return;
        setDetail(payload);
        setDetailLoading(false);
      })
      .catch((reason: unknown) => {
        if (controller.signal.aborted || detailController !== controller) return;
        console.error("[ThemeBoard] Failed to load theme detail", reason);
        setDetailError(THEME_DETAIL_ERROR);
        setDetailLoading(false);
      });
  });

  createEffect(() => {
    const group = selected();
    if (!group) {
      setFocusRequested(false);
      return;
    }
    if (!focusRequested()) return;
    queueMicrotask(() => {
      document
        .querySelector<HTMLElement>('[data-testid="theme-board-detail-close"]')
        ?.focus();
    });
  });

  onCleanup(() => {
    listController?.abort();
    detailController?.abort();
  });

  /** The panel's snapshot. India themes read the all-equity snapshot (curated
   * members can sit outside the selected universe); the US board aggregates the
   * selected US rows against the US taxonomy and never seeds from India's
   * all_equity snapshot. */
  const isUs = () => props.currency === "USD";
  const universe = () => {
    if (isUs()) return props.rows ?? [];
    return (props.overallRows && props.overallRows.length > 0)
      ? props.overallRows
      : (props.rows ?? []);
  };

  // Backend groups are the only board source: an empty payload is an honest
  // empty state, never a client-side recompute from the snapshot rows.
  const displayGroups = createMemo(() => groups());
  /** Stale-while-revalidate: once rows are painted, a refetch keeps them up. */
  const hasGroups = () => displayGroups().length > 0;

  const rows = createMemo(() =>
    [...displayGroups()].sort(
      (a, b) => finite(b.change) - finite(a.change) || a.name.localeCompare(b.name),
    ),
  );
  const rawExtent = createMemo(() =>
    Math.max(0.5, ...displayGroups().map((group) => Math.abs(finite(group.change)))),
  );
  const extent = createMemo(() => themeExtent(displayGroups()));
  /** True only while the anti-dominance ceiling actually shortens the scale. */
  const extentCapped = createMemo(() => extent() < rawExtent());
  const selectedKey = () => {
    const group = selected();
    return group ? themeSlug(group) : null;
  };
  const themeName = () => detail()?.theme.name ?? selected()?.name ?? "";
  /** Null while the stamp is missing/invalid, so the header never prints a bare dash. */
  const asOfLabel = () => {
    const label = asOfTime(lastUpdated());
    return label === "—" ? null : label;
  };

  /**
   * Members come from the detail payload itself (backend-enriched quotes);
   * the snapshot row, when present, only enriches/overrides. A member with
   * neither a backend quote nor a snapshot row stays listed as a dash tile.
   */
  const members = createMemo(() => {
    const bySymbol = new Map<string, JoinRow>();
    for (const row of universe() ?? []) {
      if (typeof row?.symbol === "string") bySymbol.set(row.symbol.trim().toUpperCase(), row);
    }
    const finiteOrNull = (value: unknown): number | null =>
      typeof value === "number" && Number.isFinite(value) ? value : null;
    const detailMembers = detail()?.members;
    const base: ThemeMemberDetail[] =
      detailMembers && detailMembers.length > 0
        ? detailMembers.filter(
            (member) => typeof member?.symbol === "string" && member.symbol.trim() !== "",
          )
        : (detail()?.constituents ?? []).map((symbol) => ({ symbol: String(symbol) }));
    const quoted: ThemeMember[] = [];
    const noQuote: ThemeMember[] = [];
    for (const baseMember of base) {
      const symbol = baseMember.symbol;
      const row = bySymbol.get(String(symbol).trim().toUpperCase());
      const backendPrice = finiteOrNull(baseMember.price);
      const backendChange = finiteOrNull(baseMember.change);
      const backendRelVol = finiteOrNull(baseMember.relative_volume);
      const hasQuote =
        Boolean(row) || backendPrice !== null || backendChange !== null || backendRelVol !== null;
      const member: ThemeMember = {
        symbol,
        name: row?.name || baseMember.name || symbol,
        logoid: row?.logoid ?? baseMember.logoid ?? null,
        price:
          row && typeof row.close === "number" && Number.isFinite(row.close)
            ? row.close
            : backendPrice,
        change: finiteOrNull(row?.change) ?? backendChange,
        cap: finiteOrNull(row?.marketCapCr),
        relVol: finiteOrNull(row?.relativeVolume) ?? backendRelVol,
        hasQuote,
      };
      (hasQuote ? quoted : noQuote).push(member);
    }
    const changeValue = (change: number | null): number => change ?? Number.NEGATIVE_INFINITY;
    quoted.sort(
      (a, b) => changeValue(b.change) - changeValue(a.change) || a.symbol.localeCompare(b.symbol),
    );
    noQuote.sort((a, b) => a.symbol.localeCompare(b.symbol));
    return { quoted, noQuote, all: [...quoted, ...noQuote] };
  });

  // Rows reconcile by theme key (a string), not by the group object: the
  // registry panel polls `rows` every few seconds and hands back fresh objects,
  // so an object-keyed For would replace every row on each poll (and drop focus
  // from an interactive row). The keyed list keeps the DOM node while the row
  // content updates in place from rowsByKey(). Name-less groups get an
  // occurrence suffix so duplicate names still get distinct keys.
  const rowEntries = createMemo(() => {
    const seen = new Map<string, number>();
    return rows().map((group) => {
      const base = themeSlug(group) ?? `no-slug:${group.name}`;
      const occurrence = seen.get(base) ?? 0;
      seen.set(base, occurrence + 1);
      return { key: occurrence === 0 ? base : `${base}#${occurrence}`, group };
    });
  });
  const rowKeys = createMemo(() => rowEntries().map((entry) => entry.key));
  const rowsByKey = createMemo(() => {
    const byKey = new Map<string, SectorGroup>();
    for (const entry of rowEntries()) byKey.set(entry.key, entry.group);
    return byKey;
  });

  // Overflow is measured on the scrollport itself (scrollHeight vs
  // clientHeight), like Range52View's list: the cue keys off real
  // overflow at every width, so a fitting board never shows it and a
  // tall desktop board always does.
  const measureBoardOverflow = (el?: HTMLElement | null) => {
    const target =
      el ?? document.querySelector<HTMLElement>('[data-testid="theme-board"]');
    if (target) setBoardOverflows(target.scrollHeight > target.clientHeight + 1);
  };
  // Resize and scroll both fire many times per frame, and each measurement
  // reads layout (scrollHeight/clientHeight). Coalesce them into one read per
  // animation frame instead of forcing a reflow for every event.
  let measureFrame = 0;
  let pendingMeasureEl: HTMLElement | null | undefined;
  const flushBoardMeasure = () => {
    measureFrame = 0;
    const target = pendingMeasureEl;
    pendingMeasureEl = undefined;
    if (target) {
      setBoardAtBottom(target.scrollTop + target.clientHeight >= target.scrollHeight - 4);
    }
    measureBoardOverflow(target);
  };
  const scheduleBoardMeasure = (el?: HTMLElement | null) => {
    pendingMeasureEl = el ?? pendingMeasureEl;
    if (measureFrame) return;
    if (typeof requestAnimationFrame !== "function") {
      flushBoardMeasure();
      return;
    }
    measureFrame = requestAnimationFrame(flushBoardMeasure);
  };
  const onBoardResize = () => scheduleBoardMeasure();
  onMount(() => window.addEventListener("resize", onBoardResize));
  onCleanup(() => {
    window.removeEventListener("resize", onBoardResize);
    if (measureFrame) cancelAnimationFrame(measureFrame);
    measureFrame = 0;
  });

  createEffect(() => {
    rowKeys();
    setBoardAtBottom(false);
    measureBoardOverflow();
  });

  // F11 empty-panel policy (1600px): panels shrink to content and rows never
  // stretch. The scrollport sizes to its rows (basis auto + shrink, capped
  // at the available height via max-h-full, shrinking via min-h-0 when the
  // legend and cue below need their height) so a short board pulls its
  // legend up instead of letterboxing empty space between the last row and
  // the legend. Residual space below the legend is parent-owned frame
  // height: MarketScreenerPanel.tsx mounts this vis via Dynamic inside its
  // flex row (renderer roots are flex-1), so the panel height itself is
  // that file's, not this board's — do not chase it here.
  // Narrow rows tighten (gap/py) so a 7-row board fits the 390px pane.
  const BarChart = () => (
    <Box
      className="min-w-0 min-h-0 max-h-full shrink flex flex-col overflow-y-auto overflow-x-hidden gap-0.5 px-2 py-1 min-[900px]:gap-1 min-[900px]:p-2"
      style={{ "background-color": VIZ_PANEL }}
      data-testid="theme-board"
      ref={(el: HTMLElement) => {
        barBank.attach(el);
        onCleanup(() => barBank.detach());
      }}
      onScroll={(event: Event) => {
        const el = event.currentTarget as HTMLElement;
        scheduleBoardMeasure(el);
      }}
    >
      {/* Column labels on the rows' own grid, so `12 · 9/3` and the H/L codes
          are named where they are read — tooltips alone left the denominators
          to hover. Narrow rows carry breadth under the name instead of in a
          column, so the theme cell labels that line. */}
      <Box
        className="grid w-full min-w-0 flex-shrink-0 items-center gap-x-2 px-2 pb-0.5 min-[900px]:pb-1"
        style={{
          "grid-template-columns": desktop()
            ? BOARD_GRID_COLUMNS.wide
            : BOARD_GRID_COLUMNS.narrow,
        }}
        data-testid="theme-board-col-header"
      >
        <Box className="min-w-0">
          <Text span size="xs" fw={600} c={VIZ_MUTED} class="block leading-tight">
            Theme
          </Text>
          <Show when={!desktop()}>
            <Text span size="xs" c={VIZ_MUTED} class="block leading-tight">
              52W H/L %
            </Text>
          </Show>
        </Box>
        <Box className="min-w-0" title={`${period()} change`}>
          <Text span size="xs" c={VIZ_MUTED} class="block min-w-0 truncate leading-tight">
            {period()} change
          </Text>
          {/* Minimal axis scale on the change column itself: endpoints name
              the extent every bar track is drawn against, so a bar's length
              is readable without hovering. At narrow widths the endpoints
              collide with the centred 0, so they drop and only 0 + the
              footer legend carry the scale. */}
          <Box
            className="relative h-3 min-w-0"
            data-testid="theme-board-change-scale"
            aria-hidden="true"
          >
            <Show when={desktop()}>
              <Text
                span
                size="xs"
                c={VIZ_MUTED}
                class="absolute left-0 leading-none"
                data-testid="theme-board-scale-min"
              >
                -{extentText(extent())}
              </Text>
            </Show>
            <Text
              span
              size="xs"
              c={VIZ_MUTED}
              class="absolute left-1/2 -translate-x-1/2 leading-none"
              data-testid="theme-board-scale-zero"
            >
              0
            </Text>
            <Show when={desktop()}>
              <Text
                span
                size="xs"
                c={VIZ_MUTED}
                class="absolute right-0 leading-none"
                data-testid="theme-board-scale-max"
              >
                +{extentText(extent())}
              </Text>
            </Show>
          </Box>
        </Box>
        <Text span size="xs" c={VIZ_MUTED} class="min-w-0 text-right">
          %
        </Text>
        <Text
          span
          size="xs"
          c={VIZ_MUTED}
          class="min-w-0 text-right"
          title="stocks · advances/declines"
          data-testid="theme-board-col-count"
        >
          n · A/D
        </Text>
        <Show when={desktop()}>
          <Text
            span
            size="xs"
            c={VIZ_MUTED}
            class="min-w-0 text-right"
            title={BREADTH_LEGEND}
            data-testid="theme-board-col-breadth"
          >
            52W H/L %
          </Text>
        </Show>
      </Box>
      <For each={rowKeys()}>
        {(rowKey, index) => {
          const group = () => rowsByKey().get(rowKey)!;
          const key = () => themeSlug(group()) ?? `no-slug-${index()}`;
          const marked = () => selectedKey() !== null && themeSlug(group()) === selectedKey();
          const rawChange = () => group().change;
          const change = () => finite(rawChange());
          const barTransform = () => themeBarTransform(change(), extent());
          const barKey = (half: "negative" | "positive") => `${rowKey}:${half}`;
          createEffect(() => {
            const halves = barTransform();
            barBank.setTarget(barKey("negative"), halves.negative);
            barBank.setTarget(barKey("positive"), halves.positive);
          });
          const changeTone = () => {
            const value = rawChange();
            if (typeof value !== "number") return VIZ_MUTED;
            return value >= 0 ? VIZ_UP : VIZ_DOWN;
          };
          // Content-height rows (flex-shrink-0): stretching rows to fill the
          // panel made a short board a stack of tall rows with a large empty
          // centre around the centred bar, and under a squeezed narrow detail
          // the stretched rows spilled past the scroll region into the legend.
          const rowClass = (clickable: boolean) =>
            `grid w-full min-w-0 flex-shrink-0 items-center gap-x-2 rounded-fin border px-2 py-0.5 min-[900px]:py-1 text-left ${
              clickable ? "cursor-pointer hover:brightness-110" : "cursor-default"
            } ${marked() ? "ring-1 ring-fin-primary" : ""}`;
          const rowStyle = () => ({
            "border-color": VIZ_GRID,
            "background-color": VIZ_BG,
            "grid-template-columns": desktop()
              ? BOARD_GRID_COLUMNS.wide
              : BOARD_GRID_COLUMNS.narrow,
          });
          const title = () => tooltipText(group());
          const RowContent = () => (
            <>
              <Box className="min-w-0">
                <Text
                  span
                  size="xs"
                  fw={600}
                  title={group().name}
                  data-testid={`theme-board-name-${key()}`}
                  class="block whitespace-normal break-words leading-tight"
                  c={VIZ_TEXT}
                >
                  {group().name}
                </Text>
                <Show when={!desktop()}>
                  <Text
                    span
                    size="xs"
                    class="block font-mono tabular-nums leading-tight"
                    title={`${breadthText(group())} · ${medianTip(group())}`}
                    data-testid={`theme-board-breadth-narrow-${key()}`}
                    c={VIZ_MUTED}
                  >
                    {breadthText(group())}
                  </Text>
                </Show>
              </Box>
              <Box
                className="relative w-full min-w-0 h-4"
                data-testid={`theme-board-bar-track-${key()}`}
              >
                {/* Quarter ticks flank the zero line; the bar paints over
                    them where it passes, so they read in the empty track. */}
                <Box
                  className="theme-board-bar-tick absolute inset-y-0 w-px"
                  style={{ left: "25%", "background-color": VIZ_GRID }}
                />
                <Box
                  className="theme-board-bar-tick absolute inset-y-0 w-px"
                  style={{ left: "50%", "background-color": VIZ_GRID }}
                />
                <Box
                  className="theme-board-bar-tick absolute inset-y-0 w-px"
                  style={{ left: "75%", "background-color": VIZ_GRID }}
                />
                {/* Two full-size half-track bars scaled from the zero line:
                    updates only write transform, never left/width, so the
                    row never relayouts. */}
                <Box
                  data-testid={`theme-board-bar-negative-${key()}`}
                  className="absolute inset-y-1 left-0 w-1/2 origin-right rounded-fin"
                  style={{ "background-color": themeBarColor(change(), extent()) }}
                  ref={(el: HTMLElement) => {
                    barBank.register(barKey("negative"), el, barTransform().negative);
                    onCleanup(() => barBank.unregister(barKey("negative"), el));
                  }}
                />
                <Box
                  data-testid={`theme-board-bar-positive-${key()}`}
                  className="absolute inset-y-1 left-1/2 w-1/2 origin-left rounded-fin"
                  style={{ "background-color": themeBarColor(change(), extent()) }}
                  ref={(el: HTMLElement) => {
                    barBank.register(barKey("positive"), el, barTransform().positive);
                    onCleanup(() => barBank.unregister(barKey("positive"), el));
                  }}
                />
              </Box>
              <Text
                span
                size="xs"
                class="w-14 min-w-0 text-right font-mono tabular-nums"
                c={changeTone()}
              >
                {changeText(rawChange())}
              </Text>
              <Text
                span
                size="xs"
                class="min-w-0 text-right font-mono tabular-nums"
                title={`${group().advances} advances / ${group().declines} declines`}
                c={VIZ_MUTED}
              >
                {group().stock_count} · {group().advances}/{group().declines}
                <span class="sr-only">
                  {` ${group().stock_count} stocks, ${group().advances} advances, ${group().declines} declines, ${breadthWords(group())}. Opens theme details.`}
                </span>
              </Text>
              <Show when={desktop()}>
                <Text
                  span
                  size="xs"
                  class="min-w-0 text-right font-mono tabular-nums"
                  title={medianTip(group())}
                  data-testid={`theme-board-breadth-${key()}`}
                  c={VIZ_MUTED}
                >
                  {breadthText(group())}
                </Text>
              </Show>
            </>
          );
          return themeSlug(group()) ? (
            <button
              type="button"
              data-testid={`theme-board-row-${key()}`}
              title={title()}
              aria-expanded={marked()}
              aria-controls={marked() ? detailId : undefined}
              onClick={(event) => selectTheme(group(), event.currentTarget)}
              className={rowClass(true)}
              style={rowStyle()}
            >
              <RowContent />
            </button>
          ) : (
            <div
              data-testid={`theme-board-row-${key()}`}
              title={title()}
              className={rowClass(false)}
              style={rowStyle()}
            >
              <RowContent />
            </div>
          );
        }}
      </For>
    </Box>
  );

  // One bounded column owns the board: the scroll region is flex-1/min-h-0
  // and the legend is its later flex-shrink-0 sibling in the same column, so
  // the legend flows after the scrollport and can never paint over a row —
  // the narrow detail frames showed it doing exactly that when the rows
  // above it stretched past a squeezed scrollport.
  const BoardView = () => (
    <Box
      className="flex flex-1 min-h-0 min-w-0 flex-col"
      data-testid="theme-board-board-region"
      aria-busy={loading() ? "true" : "false"}
    >
      {/* Skeleton only before the first rows exist; a refetch keeps the board
          mounted so incoming data retargets the bar springs in place. */}
      <Show
        when={!loading() || hasGroups()}
        fallback={
          <Box
            className="flex-1 min-w-0 min-h-0 flex flex-col gap-2 overflow-auto p-2"
            role="status"
            aria-label="Loading themes"
            data-testid="theme-board-loading"
          >
            <Text span size="xs" c={VIZ_MUTED} data-testid="theme-board-loading-label">
              Loading themes...
            </Text>
            <For each={Array.from({ length: 12 }, (_, index) => index)}>
              {() => <Skeleton h={24} radius={6} />}
            </For>
          </Box>
        }
      >
        <Show
          when={!error()}
          fallback={
            <Box
              className="flex-1 min-w-0 min-h-0 flex flex-col items-center justify-center gap-3 p-4"
              role="alert"
              data-testid="theme-board-error"
            >
              <Text span size="sm" c={VIZ_DOWN}>
                {error()}
              </Text>
              <Button size="xs" onClick={() => setReload((value) => value + 1)} data-testid="theme-board-retry">
                Retry
              </Button>
            </Box>
          }
        >
          <Show
            when={hasGroups()}
            fallback={
              <Box
                className="flex-1 min-w-0 min-h-0 flex flex-col items-center justify-center gap-1 p-4 text-center"
                data-testid="theme-board-empty"
              >
                <Text span size="sm" c={VIZ_MUTED}>
                  No themes for this period.
                </Text>
              </Box>
            }
          >
            <BarChart />
          </Show>
        </Show>
      </Show>
      {/* Overflow-conditioned scroll cue in a reserved strip (in-flow,
          never an overlay over a row) at every width: shows only while the
          scrollport actually overflows (measured, not a row-count guess)
          and is not scrolled to its end; a fitting board shows no cue. */}
      <Show
        when={
          !error() &&
          hasGroups() &&
          boardOverflows() &&
          !boardAtBottom()
        }
      >
        <Box
          className="flex h-6 flex-shrink-0 items-center justify-center border-t px-2"
          style={{ "border-color": VIZ_GRID, "background-color": VIZ_BG }}
          data-testid="theme-board-scroll-cue"
        >
          <Text span size="xs" c={VIZ_MUTED}>
            Scroll for more ↓
          </Text>
        </Box>
      </Show>
      {/* The legend explains bars that are on screen: with rows displayed it
          survives a refetch, and only error or empty removes it. */}
      <Show when={!error() && hasGroups()}>
      <Show
        when={desktop()}
        fallback={
          <Box
            className="relative flex flex-shrink-0 flex-col gap-1 border-t px-2 py-1"
            style={{ "border-color": VIZ_GRID, "background-color": VIZ_BG }}
            data-testid="theme-board-legend"
          >
            <Box className="flex items-center gap-2">
              <Box
                className="h-2 w-24 rounded-fin"
                style={{ background: marketColorRampCss() }}
              />
              <Text
                span
                size="xs"
                class="whitespace-nowrap"
                c={VIZ_MUTED}
                data-testid="theme-board-legend-text"
              >
                loss ← 0 → gain
              </Text>
            </Box>
            <Text span size="xs" class="whitespace-nowrap" c={VIZ_MUTED}>
              bar = {period()} change · length = |change|
            </Text>
            <Show when={extentCapped()}>
              <Text
                span
                size="xs"
                class="whitespace-nowrap"
                c={VIZ_MUTED}
                data-testid="theme-board-scale-capped"
              >
                scale capped at ±{extentText(extent())}
              </Text>
            </Show>
            <Text span size="xs" c={VIZ_MUTED} data-testid="theme-board-breadth-legend">
              {BREADTH_LEGEND}
            </Text>
          </Box>
        }
      >
        <ToolbarRow
          gap={8}
          wrap={false}
          clip
          className="relative h-8 flex-shrink-0 border-t px-2"
          style={{ "border-color": VIZ_GRID, "background-color": VIZ_BG }}
          data-testid="theme-board-legend"
        >
          <Box
            className="h-2 w-24 rounded-fin"
            style={{ background: marketColorRampCss() }}
          />
          <Text span size="xs" c={VIZ_MUTED} data-testid="theme-board-legend-text">
            loss ← 0 → gain
          </Text>
          <Box className="flex-1 min-w-0" />
          <Text span size="xs" c={VIZ_MUTED}>
            bar = {period()} change · length = |change| · {BREADTH_LEGEND}
          </Text>
          <Show when={extentCapped()}>
            <Text
              span
              size="xs"
              c={VIZ_MUTED}
              class="whitespace-nowrap"
              data-testid="theme-board-scale-capped"
            >
              scale capped at ±{extentText(extent())}
            </Text>
          </Show>
        </ToolbarRow>
      </Show>
      </Show>
    </Box>
  );

  const DetailView = () => (
    <Box
      id={detailId}
      className="flex-1 min-w-0 min-h-0 flex flex-col gap-2 p-2"
      style={{ "background-color": VIZ_PANEL }}
      data-testid="theme-board-detail"
      onKeyDown={(event: KeyboardEvent) => {
        if (event.key !== "Escape") return;
        event.preventDefault();
        event.stopPropagation();
        closeDetail();
      }}
    >
      <ToolbarRow gap={8} wrap={false} clip className="flex-shrink-0">
        <Button
          size="xs"
          variant="subtle"
          onClick={closeDetail}
          data-testid="theme-board-detail-close"
        >
          ← All themes
        </Button>
        <Box className="flex-1 min-w-0" />
        <Text span size="xs" c={VIZ_MUTED} data-testid="theme-board-detail-change">
          {changeText(selected()?.change)}
        </Text>
      </ToolbarRow>
      <Text span size="sm" fw={700} c={VIZ_TEXT} data-testid="theme-board-detail-name">
        {selected()?.name ?? ""}
      </Text>
      <Text span size="xs" c={VIZ_MUTED} data-testid="theme-board-detail-count">
        {detail()?.theme.member_count ?? finite(selected()?.stock_count)}{" "}
        {(detail()?.theme.member_count ?? finite(selected()?.stock_count)) === 1
          ? "member"
          : "members"}
      </Text>
      <Text span size="xs" c={VIZ_MUTED} data-testid="theme-board-detail-breadth">
        {detailBreadthText(selected())}
      </Text>
      {/* No second as-of here: the toolbar stamp is the frame's one canonical
          as-of, so the detail can never show a different clock beside it. */}

      <Show when={detailLoading()}>
        <Box className="flex flex-wrap gap-2" data-testid="theme-board-detail-loading">
          <For each={Array.from({ length: 6 }, (_, index) => index)}>
            {() => <Skeleton h={24} w={72} radius={6} />}
          </For>
        </Box>
      </Show>

      <Show when={detailError()}>
        <Box className="flex items-center gap-2" role="alert" data-testid="theme-board-detail-error">
          <Text span size="xs" c={VIZ_DOWN}>
            {detailError()}
          </Text>
          <Button size="xs" onClick={() => setDetailReload((value) => value + 1)} data-testid="theme-board-detail-retry">
            Retry
          </Button>
        </Box>
      </Show>

      <Show when={detail()}>
        <Box className="flex flex-1 min-h-0 flex-col gap-1" data-testid="theme-board-member-heatmap">
          {/* Tiles are borderless neutral surfaces (signed text carries the
              value), so the ramp scale is explained once by the board footer
              legend — repeating its swatch here duplicated the legend and
              implied a tile fill. Only the × code stays as a note: a missing
              change / rel vol is spelled out in its own tile, not here. */}
          <Box className="flex flex-shrink-0 items-center gap-2" data-testid="theme-board-member-legend">
            <Text span size="xs" c={VIZ_MUTED} data-testid="theme-board-relvol-note">
              × = rel vol
            </Text>
          </Box>
          {/* One scroll surface for the detail's own content: tiles grow to fit
              their labels. It is flex-1/min-h-0 inside its (capped, on
              narrow) container, so the container's height — not the tiles'
              content — bounds it. */}
          <Box
            className="min-h-0 flex-1 overflow-auto"
            data-testid="theme-board-member-scroll"
          >
            <Box
              className="grid grid-cols-2 gap-1"
              style={{
                "grid-auto-rows": desktop() ? "minmax(60px, auto)" : "minmax(44px, auto)",
              }}
              data-testid="theme-board-member-tiles"
            >
              {/* Index keeps the tile (and its symbol text) nodes across a poll. `members()` returns
                  fresh objects on every snapshot, so a keyed For would replace
                  every tile and drop the keyboard focus mid-interaction. */}
              <Index each={members().all}>
                {(member) => {
                  // Semantic P&L tones clear 4.5:1 as text on VIZ_PANEL where
                  // VIZ_DOWN (4.19:1) and mid-ramp fills do not — the signed
                  // text carries the value, colour reinforces it.
                  const changeTone = () => {
                    const change = member().change;
                    if (change === null) return VIZ_MUTED;
                    if (change > 0) return POSITIVE;
                    if (change < 0) return NEGATIVE;
                    return VIZ_TEXT;
                  };
                  const label = () =>
                    `${member().name} (${displaySymbol(member().symbol)}) · ${themeName()} · ${
                      member().hasQuote ? memberChangeText(member().change) : "—"
                    } · ${relVolTip(member().relVol)}`;
                  return (
                    <button
                      type="button"
                      title={label()}
                      data-testid={`theme-board-member-${member().symbol}`}
                      onClick={() => props.onSymbolClick?.(member().symbol)}
                      className={`flex w-full min-w-0 cursor-pointer flex-col justify-center rounded-fin px-2 py-1 text-left hover:brightness-110 ${
                        desktop() ? "min-h-[60px]" : "min-h-[44px]"
                      }`}
                      style={{
                        "background-color": VIZ_PANEL,
                      }}
                    >
                      {/* Two rows, never one: on a single row the mono numbers
                          starved the symbol to ~16px at the 320px pane, so an
                          8-char name ellipsised to a stub. Row 2 cannot take
                          row 1's width, whatever the numbers print. */}
                      <Box
                        className="flex w-full min-w-0 flex-col gap-0.5 leading-tight"
                        data-testid={`theme-board-member-label-${member().symbol}`}
                      >
                        <Box className="flex w-full min-w-0 items-center gap-1.5">
                          {/* The symbol text beside it already names the stock;
                              the avatar's alt would repeat it in the tile name. */}
                          <div aria-hidden="true" class="contents">
                            <SymbolAvatar
                              size={18}
                              symbol={member().symbol}
                              name={displaySymbol(member().symbol)}
                              logo={
                                hasLogo(member().logoid)
                                  ? undefined
                                  : symbolLogoUrl(displaySymbol(member().symbol))
                              }
                              logoid={member().logoid ?? undefined}
                            />
                          </div>
                          <Box
                            className="min-w-0 flex-1"
                            title={displaySymbol(member().symbol)}
                          >
                            {/* The tile button owns the action; the symbol keeps
                                SymbolLink's presentation without a nested control. */}
                            <SymbolLink
                              symbol={member().symbol}
                              tvLink={false}
                              showChart={false}
                              showOptions={false}
                              size="xs"
                              weight={700}
                              textClassName="text-fin-text"
                              testId={`theme-board-member-symbol-${member().symbol}`}
                            />
                          </Box>
                        </Box>
                        <Box className="flex w-full min-w-0 flex-wrap items-center justify-end gap-1.5">
                          <Text
                            span
                            size="xs"
                            class="min-w-0 shrink-0 overflow-hidden text-right font-mono tabular-nums"
                            style={{ color: changeTone() }}
                          >
                            {member().hasQuote ? memberChangeText(member().change) : "—"}
                          </Text>
                          <Text
                            span
                            size="xs"
                            class="min-w-0 shrink-0 overflow-hidden text-right font-mono tabular-nums"
                            style={{ color: VIZ_MUTED }}
                          >
                            {member().hasQuote ? relVolText(member().relVol) : "—"}
                          </Text>
                        </Box>
                      </Box>
                      {/* The visible tile is symbol + signed change + multiple;
                          the theme and the words behind the × are only here. */}
                      <span class="sr-only">{`${themeName()} · ${relVolTip(member().relVol)}`}</span>
                    </button>
                  );
                }}
              </Index>
            </Box>
            <Show when={members().all.length === 0}>
              <Box
                className="flex items-center justify-center p-4"
                data-testid="theme-board-members-empty"
              >
                <Text span size="xs" c={VIZ_MUTED}>
                  No members in this theme.
                </Text>
              </Box>
            </Show>
          </Box>
        </Box>
      </Show>
    </Box>
  );

  return (
    <Box
      className="flex-1 min-w-0 min-h-0 flex flex-col"
      style={{ "background-color": VIZ_BG, color: VIZ_TEXT }}
      data-testid="theme-board-view"
    >
      <ToolbarRow
        gap={8}
        wrap={false}
        clip
        className="h-10 flex-shrink-0 border-b px-2"
        style={{ "border-color": VIZ_GRID }}
        data-testid="theme-board-toolbar"
      >
        <Text span size="xs" c={VIZ_MUTED}>
          Period
        </Text>
        <Select
          size="xs"
          w={72}
          className="min-w-[72px]"
          value={period()}
          data={PERIOD_OPTIONS}
          onChange={(value: string | null) => {
            if (isThemePeriod(value)) setPeriod(value);
          }}
          aria-label="Theme period"
          data-testid="theme-board-period"
        />
        <Box className="flex-1 min-w-0" />
        {/* Count + stamp describe the rows on screen, so they survive a
            refetch with stale rows; only error or an empty board removes
            them (the initial skeleton has neither). */}
        <Show when={!error() && hasGroups()}>
          <Text span size="xs" c={VIZ_MUTED} data-testid="theme-board-count">
            {displayGroups().length} {displayGroups().length === 1 ? "theme" : "themes"}
          </Text>
          <Show when={asOfLabel()}>
            <Text span size="xs" c={VIZ_MUTED} data-testid="theme-board-asof">
              as of {asOfLabel()}
            </Text>
          </Show>
        </Show>
      </ToolbarRow>

      <Show
        when={desktop()}
        fallback={
          <Box className="flex-1 min-w-0 min-h-0 flex flex-col">
            <Show when={selected()}>
              {/* Single narrow surface while a theme is open: the detail
                  fills the frame (divider + background step, not a nested
                  bordered card) and the board beneath hides instead of
                  leaving a clipped row visible under the detail. The board
                  stays mounted (display:none) so closing restores the same
                  rows, scroll position and focus target. */}
              <Box
                className="flex flex-1 min-h-0 flex-col border-t"
                style={{ "border-color": VIZ_GRID, "background-color": VIZ_PANEL }}
                data-testid="theme-board-detail-card"
              >
                <DetailView />
              </Box>
            </Show>
            <Box
              className={
                selected()
                  ? "hidden min-w-0 min-h-0 flex-col"
                  : "flex flex-1 min-w-0 min-h-0 flex-col"
              }
              data-testid="theme-board-narrow-board-wrap"
            >
              <BoardView />
            </Box>
          </Box>
        }
      >
        <Box className="flex-1 min-w-0 min-h-0 flex flex-row">
          <Box className="flex-1 min-w-0 min-h-0 flex flex-col"><BoardView /></Box>
          <Show when={selected()}>
            <Box
              className="w-[320px] flex-shrink-0 min-h-0 flex flex-col border-l"
              style={{ "border-color": VIZ_GRID }}
              data-testid="theme-board-detail-pane"
            >
              <DetailView />
            </Box>
          </Show>
        </Box>
      </Show>
    </Box>
  );
}
