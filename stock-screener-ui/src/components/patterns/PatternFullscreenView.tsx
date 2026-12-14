import { Show, createSignal } from "solid-js";
import { ActionIcon, Box, Button, CopyButton, Modal, Text, Tooltip } from "@/ui";
import {
  IconArrowsMaximize,
  IconChevronLeft,
  IconChevronRight,
  IconRefresh,
  IconX,
} from "@/ui/icons";
import { IconCheck, IconCopy, IconExternalLink, IconChartArea } from "../common/Icons";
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
  /** Pinned dock state, shown when `onPin` is wired. */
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
  /** Live quote from the market snapshot; the LTP line is omitted when null. */
  livePrice?: number | null;
  liveChange?: number | null;
  /** Session gate for the quote label; forwarded so hosts/tests can pin it. */
  marketOpen?: boolean;
  /** Exchange whose session defines axis/session dates (India by default). */
  market?: ChartMarket;
  /** Re-fetch the symbol chart, bypassing the in-memory chart cache. */
  onRefresh?: () => void;
}

function PinIcon(props: { size?: number; filled?: boolean }) {
  const size = () => props.size ?? 24;
  return (
    <svg
      width={size()}
      height={size()}
      viewBox="0 0 24 24"
      fill={props.filled ? "currentColor" : "none"}
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      aria-hidden="true"
    >
      <path d="M12 17v5" />
      <path d="M9 10.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24V16a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1v-.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1z" />
    </svg>
  );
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

  const renderBody = () => (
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
    />
  );

  const renderStepper = () =>
    props.onPrev || props.onNext ? (
      <Box className="mt-[2px] flex shrink-0 items-center gap-[2px]">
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

  const renderRefreshButton = () =>
    props.onRefresh ? (
      <Tooltip label="Refresh chart data">
        <ActionIcon
          size="xs"
          variant="subtle"
          aria-label="Refresh chart data"
          title="Refresh chart data"
          loading={props.loading ?? false}
          onClick={() => {
            props.onRefresh?.();
            // No-op when the parent owns the read (passes `levelBook`); the
            // fallback owner recomputes this symbol's book from candles.
            fallbackLevelBook.refreshLive();
            setImpliedMoveRefreshKey((k: number) => k + 1);
          }}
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
        <Box
          className="flex min-w-0 shrink-0 items-start gap-1 border-b border-fin-border px-2 py-1"
        >
          <Box className="min-w-0 flex-1">{renderToolbar()}</Box>
          {renderStepper()}
          {renderRefreshButton()}
          {/* Labels read dockSymbol() inline: Show children run once, so a
              captured const would stay on the first symbol through Next/Prev. */}
          <Show when={dockSymbol()}>
            <>
              <Show when={dockTvUrl()}>
                {(href) => (
                  <Tooltip label={`View ${displaySymbol(dockSymbol())} on TradingView`}>
                    <Box
                      component="a"
                      href={href()}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={`Open ${displaySymbol(dockSymbol())} on TradingView`}
                      title={`View ${displaySymbol(dockSymbol())} on TradingView`}
                      data-testid="patterns-dock-tv"
                      className="pattern-tv-link mt-[2px] inline-flex h-[22px] w-[22px] shrink-0 items-center justify-center rounded-fin text-fin-text-muted hover:text-fin-primary focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--color-fin-primary)]"
                    >
                      <IconExternalLink size={14} />
                    </Box>
                  </Tooltip>
                )}
              </Show>
              <CopyButton value={displaySymbol(dockSymbol())}>
                {({ copied, copy }) => (
                  <Tooltip
                    label={
                      copied
                        ? `Copied ${displaySymbol(dockSymbol())}`
                        : `Copy ${displaySymbol(dockSymbol())}`
                    }
                  >
                    <ActionIcon
                      size="xs"
                      variant="subtle"
                      color={copied ? "info" : undefined}
                      aria-label={`Copy ${displaySymbol(dockSymbol())}`}
                      title={
                        copied
                          ? `Copied ${displaySymbol(dockSymbol())}`
                          : `Copy ${displaySymbol(dockSymbol())}`
                      }
                      data-testid="patterns-dock-copy"
                      className="mt-[2px] shrink-0"
                      onClick={(event) => {
                        event.stopPropagation();
                        copy();
                      }}
                    >
                      {copied ? <IconCheck size={14} /> : <IconCopy size={14} />}
                    </ActionIcon>
                  </Tooltip>
                )}
              </CopyButton>
            </>
          </Show>
          {props.asOf && props.onLive ? (
            <Tooltip label="Return to live data">
              <Button
                size="xs"
                variant="outline"
                title="Return to live data"
                onClick={props.onLive}
                data-testid="patterns-chart-live"
                className="mt-[2px] shrink-0"
              >
                Live
              </Button>
            </Tooltip>
          ) : null}
          {props.onPin ? (
            <Tooltip label={props.pinned ? "Chart pinned" : "Pin chart"}>
              <ActionIcon
                size="xs"
                variant="subtle"
                aria-label={props.pinned ? "Chart pinned" : "Pin chart"}
                title={props.pinned ? "Chart pinned" : "Pin chart"}
                aria-pressed={props.pinned ?? false}
                onClick={props.onPin}
                data-testid="patterns-chart-pin"
                className={`mt-[2px] ${props.pinned ? "text-fin-primary" : ""}`}
              >
                <PinIcon size={14} filled={props.pinned ?? false} />
              </ActionIcon>
            </Tooltip>
          ) : null}
          {props.onMaximize ? (
            <Tooltip label="Expand to full screen">
              <ActionIcon
                size="xs"
                variant="subtle"
                aria-label="Expand chart"
                title="Expand to full screen"
                onClick={props.onMaximize}
                data-testid="patterns-chart-expand"
                className="mt-[2px]"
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
              className="mt-[2px]"
            >
              <IconX size={14} />
            </ActionIcon>
          </Tooltip>
        </Box>
        <Box className="flex min-h-0 flex-1 flex-col overflow-hidden">{renderBody()}</Box>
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
      {renderBody()}
    </Modal>
  );
}
