import { Show, createSignal, onCleanup, onMount } from "solid-js";
import {
  ActionIcon,
  Box,
  CopyButton,
  Menu,
  MenuDropdown,
  MenuItem,
  MenuTarget,
  Modal,
  Text,
  Tooltip,
} from "@/ui";
import {
  IconArrowsMaximize,
  IconChevronLeft,
  IconChevronRight,
  IconRefresh,
  IconX,
} from "@/ui/icons";
import {
  IconChartArea,
  IconCheck,
  IconCopy,
  IconDotsVertical,
  IconExternalLink,
} from "../common/Icons";
import { displaySymbol, stripExchange, tradingViewChartUrl } from "@/config/tvSymbols";
import type {
  ChartCandle,
  ChartIndicators,
  PatternHitDTO,
  PatternOverlay,
  SRZone,
  TFSpec,
} from "@/types/chartPatterns";
import { PatternChartBody } from "./PatternChartBody";
import { PatternChartSkeleton } from "./PatternSkeleton";
import { PatternChartToolbar } from "./PatternChartToolbar";
import { chartHrefForSymbol, useSymbolDock } from "@/components/common/symbolDockContext";
import { useLevelBook } from "@/hooks/useLevelBook";
import type { LevelBookPayload } from "@/types/levels";
import type { ChartMarket } from "@/utils/chart/time";

export interface PatternFullscreenViewProps {
  opened: boolean;
  onClose: () => void;
  /**
   * Render as a docked right-rail panel instead of a modal. The panel fills
   * its parent (`height: 100%`) — the caller owns width/position.
   */
  docked?: boolean;
  onMaximize?: () => void;
  /**
   * Retained for API compatibility while no pin/hover-preview model exists:
   * the dock renders no pin control, so these props have no effect.
   */
  pinned?: boolean;
  onPin?: () => void;
  onPrev?: () => void;
  onNext?: () => void;
  positionLabel?: string;
  onLive?: () => void;
  symbol?: string | null;
  hit: PatternHitDTO | null;
  candles: ChartCandle[];
  hits?: PatternHitDTO[];
  onSelectHit?: (hit: PatternHitDTO) => void;
  /**
   * Kept for API compatibility; the parent passes an empty list so only the
   * active pattern is drawn (no dashed siblings).
   */
  overlays?: PatternOverlay[];
  /** Indicator series from the chart payload, forwarded to the body/menu. */
  indicators?: ChartIndicators | null;
  /** Historical reaction zones from the chart payload. */
  srZones?: SRZone[];
  /** Precomputed LevelBook; authoritative source for all reference levels. */
  levelBook?: LevelBookPayload | null;
  timeframe?: string | null;
  /** Pattern-detection phase pending; keeps the docked panel slot reserved. */
  patternsLoading?: boolean;
  /** Timeframe ladder for the selector (falls back to the contract ladder). */
  timeframes?: TFSpec[];
  onTimeframeChange?: (timeframe: string) => void;
  loading?: boolean;
  asOf?: string | null;
  appliedAsOf?: string | null;
  fromDate?: string | null;
  onAsOfChange?: (asOf: string | null, fromDate: string | null) => void;
  /** Chart endpoint failure code (`no_data`, `fetch_timeout`, …). */
  chartError?: string | null;
  chartNote?: string | null;
  /** Candle feed id from the chart payload (`source`), e.g. "upstox". */
  source?: string;
  /** Vendor-advertised feed delay in seconds (`latency_seconds`). */
  latencySeconds?: number;
  /** Source badge text from the chart payload (`feed`). */
  feedLabel?: string;
  /** Delay badge text from the chart payload (`delay_label`). */
  delayLabel?: string;
  /** Live quote from the market snapshot; the LTP line is omitted when null. */
  livePrice?: number | null;
  liveChange?: number | null;
  /** Session gate for the quote label; forwarded so hosts/tests can pin it. */
  marketOpen?: boolean;
  /** Exchange whose session defines axis/session dates (India by default). */
  market?: ChartMarket;
  /** Re-fetch the symbol chart, bypassing the in-memory chart cache. */
  onRefresh?: () => void;
  /**
   * Two-phase mount for a view opened synchronously inside a click: the
   * header paints in the click, the chart body on the next painted frame.
   * Default false keeps the synchronous render contract for page hosts.
   */
  deferBody?: boolean;
}

interface SourceChipParts {
  source?: string;
  latencySeconds?: number;
  feedLabel?: string;
  delayLabel?: string;
}

/**
 * Source chip parts that never claim "live" for a nonzero vendor delay.
 * PatternChartBody's `sourceChipLabel` calls anything at or below 30s live, so
 * a 20s global feed would render "Upstox · live"; only 0s is genuinely
 * real-time. Fold this back into PatternChartBody once its
 * LIVE_MAX_LATENCY_SECONDS threshold is fixed.
 */
function honestSourceChip(
  source: string | null | undefined,
  latencySeconds: number | null | undefined,
): SourceChipParts {
  if (!source) return {};
  const name = source
    .trim()
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((part) =>
      part.toLowerCase() === "iex"
        ? "IEX"
        : part.charAt(0).toUpperCase() + part.slice(1).toLowerCase(),
    )
    .join(" ");
  if (!name) return {};
  const latency =
    typeof latencySeconds === "number" &&
    Number.isFinite(latencySeconds) &&
    latencySeconds >= 0
      ? latencySeconds
      : null;
  if (latency == null) return { source };
  if (latency <= 0) return { source, latencySeconds: latency };
  const rounded = Math.max(0, Math.ceil(latency));
  const delay =
    rounded < 60
      ? `${rounded}s`
      : rounded < 3600
        ? `${Math.ceil(rounded / 60)}m`
        : `${Math.ceil(rounded / 3600)}h`;
  return { feedLabel: name, delayLabel: `${delay} delayed` };
}

export function PatternFullscreenView(props: PatternFullscreenViewProps) {
  // The chart page owns its own 52W read and passes the prop. Other surfaces
  // (patterns results, symbol dock) rely on this fallback; an explicit null
  // means the owner is still loading, so do not duplicate the request.
  const fallbackSymbol = () => props.symbol ?? props.hit?.symbol ?? "";
  const ownsLevelBookRead = () =>
    props.levelBook === undefined &&
    (props.market ?? "india") !== "usa" &&
    !props.asOf;
  const fallbackLevelBook = useLevelBook(fallbackSymbol, ownsLevelBookRead);
  const levelBook = () =>
    props.levelBook !== undefined
      ? props.levelBook
      : (fallbackLevelBook() ?? null);

  const [impliedMoveRefreshKey, setImpliedMoveRefreshKey] = createSignal(0);

  // `deferBody` hosts open this view synchronously inside a click. The header
  // (title, timeframe, close/expand controls, focus targets) is cheap and must
  // exist immediately; the body is the heavy part (chart init, legend, panel)
  // and mounts one painted frame later so the click task stays short (INP).
  // Double rAF: the inner callback runs after the frame that painted the
  // header. Switching hits inside an open chart never re-defers.
  const [bodyPainted, setBodyPainted] = createSignal(props.deferBody !== true);
  onMount(() => {
    if (props.deferBody !== true) return;
    let inner: number | undefined;
    const outer = requestAnimationFrame(() => {
      inner = requestAnimationFrame(() => setBodyPainted(true));
    });
    onCleanup(() => {
      cancelAnimationFrame(outer);
      if (inner !== undefined) cancelAnimationFrame(inner);
    });
  });

  const dock = useSymbolDock();
  const dockMode = dock.mode;
  const inDock = dockMode != null;
  const showOptionChain = inDock && dockMode() === "chart" && props.symbol != null;

  const openOptionChain = () => {
    if (props.symbol) dock.open(props.symbol, "options");
  };

  const optionChainButton = showOptionChain ? (
    <Tooltip label="Open option chain">
      <ActionIcon
        variant="transparent"
        size="xs"
        aria-label="Open option chain"
        title="Open option chain"
        data-testid="dock-option-chain"
        onClick={openOptionChain}
        className="text-fin-text-muted hover:text-fin-primary"
      >
        <IconChartArea size={12} />
      </ActionIcon>
    </Tooltip>
  ) : null;

  const title = () => {
    const symbol = props.hit?.symbol ?? props.symbol;
    // The fullscreen header identifies the instrument *and* frame so the
    // toolbar context is readable before parsing the controls.
    if (symbol && props.timeframe) return `${symbol} · ${props.timeframe}`;
    if (props.hit) return `${props.hit.symbol} · ${props.hit.pattern_name}`;
    return props.symbol || "Pattern chart";
  };

  // Render functions, not stored JSX: Modal reads its `title` prop more than
  // once, and re-inserting the same pre-built node left the header empty.
  // Docked, the compact rail keeps only title + timeframe on one row: the
  // From/As-of editors belong to the modal/chart page, while an applied
  // as-of frame still paints (and banners) via the body below.
  const renderToolbar = () => (
    <PatternChartToolbar
      title={title()}
      leading={optionChainButton}
      timeframe={props.timeframe}
      timeframes={props.timeframes}
      onTimeframeChange={props.onTimeframeChange}
      loading={props.loading ?? false}
      asOf={props.asOf ?? null}
      fromDate={props.fromDate ?? null}
      onAsOfChange={props.docked ? undefined : props.onAsOfChange}
      wrap={props.docked ? false : undefined}
    />
  );

  const renderBody = () => {
    // PatternChartBody treats every latency at or below 30s as live, so a
    // nonzero vendor delay must never reach it as a structured source (20s
    // would read "Upstox · live"). Only a genuinely real-time feed (0s) keeps
    // source/latency; delayed feeds render the honest name + delay label.
    const sourceChip = () =>
      props.source
        ? honestSourceChip(props.source, props.latencySeconds)
        : { feedLabel: props.feedLabel, delayLabel: props.delayLabel };
    return (
      <PatternChartBody
        hit={props.hit}
        candles={props.candles}
        hits={props.hits}
        onSelectHit={props.onSelectHit}
        overlays={props.overlays}
        timeframe={props.timeframe ?? null}
        indicators={props.indicators ?? null}
        srZones={props.srZones ?? []}
        levelBook={levelBook()}
        asOf={props.asOf ?? null}
        appliedAsOf={props.appliedAsOf}
        docked={props.docked ?? false}
        fill={props.docked ?? false}
        chartError={props.chartError ?? null}
        chartNote={props.chartNote ?? null}
        onRetry={props.onRefresh}
        loading={props.loading ?? false}
        patternsLoading={props.patternsLoading ?? false}
        livePrice={props.livePrice}
        liveChange={props.liveChange}
        marketOpen={props.marketOpen}
        market={props.market}
        symbol={fallbackSymbol()}
        impliedMoveRefreshKey={impliedMoveRefreshKey()}
        source={sourceChip().source}
        latencySeconds={sourceChip().latencySeconds}
        feedLabel={sourceChip().feedLabel}
        delayLabel={sourceChip().delayLabel}
      />
    );
  };

  const renderStepper = () =>
    props.onPrev || props.onNext ? (
      <Box className="flex shrink-0 items-center gap-[2px]">
        <Tooltip label="Previous pattern (↑)">
          <ActionIcon
            size="xs"
            variant="subtle"
            aria-label="Previous pattern"
            title="Previous pattern (↑)"
            onClick={props.onPrev}
            data-testid="patterns-chart-prev"
          >
            <IconChevronLeft size={14} />
          </ActionIcon>
        </Tooltip>
        {props.positionLabel ? (
          <Text
            size="xs"
            c="dimmed"
            data-testid="patterns-chart-position"
            className="min-w-[38px] text-center font-mono tabular-nums"
          >
            {props.positionLabel}
          </Text>
        ) : null}
        <Tooltip label="Next pattern (↓)">
          <ActionIcon
            size="xs"
            variant="subtle"
            aria-label="Next pattern"
            title="Next pattern (↓)"
            onClick={props.onNext}
            data-testid="patterns-chart-next"
          >
            <IconChevronRight size={14} />
          </ActionIcon>
        </Tooltip>
      </Box>
    ) : null;

  const handleRefresh = () => {
    props.onRefresh?.();
    // No-op when the parent owns the read (passes `levelBook`); the fallback
    // owner recomputes this symbol's book from candles.
    fallbackLevelBook.refreshLive();
    setImpliedMoveRefreshKey((k: number) => k + 1);
  };

  const renderRefreshButton = () =>
    props.onRefresh ? (
      <Tooltip label="Refresh chart data">
        <ActionIcon
          size="xs"
          variant="subtle"
          aria-label="Refresh chart data"
          title="Refresh chart data"
          loading={props.loading ?? false}
          onClick={handleRefresh}
          data-testid="patterns-dock-refresh"
          className="mt-[2px] shrink-0"
        >
          <IconRefresh size={14} />
        </ActionIcon>
      </Tooltip>
    ) : null;

  const dockSymbol = () => props.hit?.symbol ?? props.symbol ?? "";
  const dockTvUrl = () => {
    const raw = dockSymbol();
    if (!raw) return "";
    // `tradingViewChartUrl(raw, "usa")` would emit the invalid `USA:` prefix;
    // a bare ticker lets TradingView resolve the listing exchange itself.
    if (props.market === "usa") {
      const bare = stripExchange(raw);
      return bare ? `https://www.tradingview.com/chart/?symbol=${encodeURIComponent(bare)}` : "";
    }
    return tradingViewChartUrl(raw, props.market);
  };

  const dockLabel = () => displaySymbol(dockSymbol());
  const dockMenuRowClass =
    "flex w-full items-center gap-2 rounded-sm px-3 py-1.5 text-left text-ui-label border-none bg-transparent outline-none text-fin-text cursor-pointer hover:bg-fin-surface-alt focus:bg-fin-surface-alt focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-fin-state-focus)]";
  // MenuItem forwards rest props onto its button at runtime, but
  // UIMenuItemProps does not declare the native `title` tooltip.
  const titleProp = (value: string) => ({ title: value }) as Record<string, unknown>;

  // One overflow row for the secondary dock actions so the header keeps only
  // title/TF, prev/next, Expand and Close.
  const renderDockOverflow = () => {
    const hasActions = () =>
      Boolean(props.onRefresh) || Boolean(dockSymbol()) || Boolean(props.asOf && props.onLive);
    return (
      <Show when={hasActions()}>
        <Menu position="bottom-end" offset={4} data-testid="patterns-dock-actions-menu">
          <MenuTarget>
            <button
              type="button"
              aria-label="More chart actions"
              title="More chart actions"
              data-testid="patterns-dock-actions"
              className="inline-flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-fin text-fin-text-muted hover:bg-fin-surface-alt hover:text-fin-text focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--color-fin-primary)]"
            >
              <IconDotsVertical size={14} />
            </button>
          </MenuTarget>
          <MenuDropdown data-testid="patterns-dock-actions-dropdown">
            <Show when={props.onRefresh}>
              <MenuItem
                leftSection={<IconRefresh size={14} />}
                onClick={handleRefresh}
                disabled={props.loading}
                aria-busy={props.loading || undefined}
                {...titleProp("Refresh chart data")}
                aria-label="Refresh chart data"
                data-testid="patterns-dock-refresh"
              >
                Refresh chart
              </MenuItem>
            </Show>
            <Show when={dockSymbol()}>
              <Show when={dockTvUrl()}>
                {(href) => (
                  <a
                    href={href()}
                    target="_blank"
                    rel="noopener noreferrer"
                    role="menuitem"
                    aria-label={`Open ${dockLabel()} on TradingView`}
                    title={`View ${dockLabel()} on TradingView`}
                    data-testid="patterns-dock-tv"
                    className={`pattern-tv-link ${dockMenuRowClass}`}
                  >
                    <IconExternalLink size={14} />
                    <span className="min-w-0 flex-1 truncate">TradingView</span>
                  </a>
                )}
              </Show>
              <CopyButton value={dockLabel()}>
                {({ copied, copy }) => (
                  <MenuItem
                    leftSection={copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
                    onClick={() => copy()}
                    {...titleProp(copied ? `Copied ${dockLabel()}` : `Copy ${dockLabel()}`)}
                    aria-label={copied ? `Copied ${dockLabel()}` : `Copy ${dockLabel()}`}
                    data-testid="patterns-dock-copy"
                  >
                    {copied ? "Copied" : "Copy symbol"}
                  </MenuItem>
                )}
              </CopyButton>
            </Show>
            <Show when={props.asOf && props.onLive}>
              <MenuItem
                onClick={() => props.onLive?.()}
                {...titleProp("Return to live data")}
                data-testid="patterns-chart-live"
              >
                Return to live
              </MenuItem>
            </Show>
          </MenuDropdown>
        </Menu>
      </Show>
    );
  };

  const openChartPageHref = () => {
    if (props.docked || !props.symbol) return null;
    const base = chartHrefForSymbol(props.symbol, props.market);
    // The chart route reads `?tf=`; dropping it would silently land the user
    // on the default timeframe after they switched frames in the dock/modal.
    if (!props.timeframe) return base;
    return `${base}${base.includes("?") ? "&" : "?"}tf=${encodeURIComponent(props.timeframe)}`;
  };

  const renderOpenChartPageLink = () => (
    <Show when={openChartPageHref()}>
      {(href) => (
        <a
          href={href()}
          aria-label="Open full chart page"
          title="Open full chart page"
          data-testid="patterns-open-chart-page"
          className="mt-[2px] shrink-0 rounded-fin border border-fin-border px-1.5 py-0.5 text-ui-micro text-fin-text-muted hover:text-fin-text max-[640px]:order-last"
        >
          Open full chart page
        </a>
      )}
    </Show>
  );

  if (props.docked ?? false) {
    return (
      <Box
        data-testid="patterns-chart-dock"
        className="flex h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-fin border border-fin-border bg-fin-surface"
      >
        <Box className="flex min-w-0 shrink-0 items-center gap-1 border-b border-fin-border px-2 py-1">
          <Box className="min-w-0 flex-1">{renderToolbar()}</Box>
          {renderStepper()}
          {renderDockOverflow()}
          {props.onMaximize ? (
            <Tooltip label="Expand to full screen">
              <ActionIcon
                size="xs"
                variant="subtle"
                aria-label="Expand chart"
                title="Expand to full screen"
                onClick={props.onMaximize}
                data-testid="patterns-chart-expand"
                className="shrink-0"
              >
                <IconArrowsMaximize size={14} />
              </ActionIcon>
            </Tooltip>
          ) : null}
          <Tooltip label="Close preview">
            <ActionIcon
              size="xs"
              variant="subtle"
              aria-label="Close chart preview"
              title="Close preview"
              onClick={props.onClose}
              data-testid="patterns-chart-close"
              className="shrink-0"
            >
              <IconX size={14} />
            </ActionIcon>
          </Tooltip>
        </Box>
        <Box className="flex min-h-0 flex-1 flex-col overflow-hidden">
          <Show when={bodyPainted()} fallback={<PatternChartSkeleton />}>
            {renderBody()}
          </Show>
        </Box>
      </Box>
    );
  }

  return (
    <Modal
      opened={props.opened}
      onClose={props.onClose}
      withCloseButton
      titleClassName="min-w-0 whitespace-normal overflow-visible"
      title={
        <Box
          className="flex w-full min-w-0 items-center gap-1 max-[640px]:flex-wrap max-[640px]:items-start"
        >
          <Box className="min-w-0 flex-1 max-[640px]:basis-full max-[640px]:min-w-full">
            {renderToolbar()}
          </Box>
          {renderStepper()}
          {renderRefreshButton()}
          {renderOpenChartPageLink()}
        </Box>
      }
      fullScreen
      padding={0}
      data-testid="patterns-fullscreen-modal"
    >
      <Show when={bodyPainted()} fallback={<PatternChartSkeleton />}>
        {renderBody()}
      </Show>
    </Modal>
  );
}
