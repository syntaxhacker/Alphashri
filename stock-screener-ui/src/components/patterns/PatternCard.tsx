import { createEffect, createMemo, createSignal, onCleanup, Show } from "solid-js";
import { Box, Card, Text, Tooltip, typeSize } from "@/ui";
import { IconArrowsMaximize } from "@/ui/icons";
import { formatNumberIN } from "@/utils/ui-helpers";
import type { PatternHitDTO } from "@/types/chartPatterns";
import { lookbackMinutesForTimeframe } from "@/config/patterns";
import { SymbolLink } from "@/components/common/SymbolLink";
import { SymbolAvatar } from "@/components/screener/SymbolAvatar";
import { symbolLogoUrl } from "@/config/logos";
import { hasIndexMembers } from "@/config/indexGroups";
import { toEpochMs } from "@/utils/chart/time";
import { formatChartPrice } from "./chartFormat";
import { displayStatusForHit } from "./patternDisplayStatus";
import {
  formatOneDecimal,
  formatRangePos,
  formatSignedPct1,
  hitChangePct,
  hitLastPrice,
  hitMissingCandles,
  isBaseHit,
  patternAgeLabel,
  patternAgeTooltip,
  patternFreshnessBucket,
} from "./patternFormat";
import {
  PATTERN_SLOT_CLASS,
  confidenceTitle,
  formatConfidence,
  formatPatternChange,
  formatPatternPrice,
} from "./patternAnatomy";
import { changeTextTone } from "./patternTone";
import { formatTfLabel } from "./symbolMatrix";
import { QualityBadge } from "./QualityBadge";
import { StatusBadge } from "./StatusBadge";
import { DirectionGlyph, hasTag } from "./rowBadges";
import { PatternMiniChart } from "./PatternMiniChart";
import { ChartDataBadge } from "./ChartDataBadge";
import { PatternFreshnessDot } from "./PatternFreshnessDot";

export interface PatternCardProps {
  hit: PatternHitDTO;
  /**
   * True while the results come from the live pseudo-universe (`LIVE_UNIVERSE`):
   * the grid reads that scope from the store and hands it down, keeping the
   * card presentational. A fresh hit in live scope gets the live badge + glow.
   */
  live?: boolean;
  /** Clock override for the ageing check (tests); defaults to `Date.now()` at render. */
  nowMs?: number;
  selected?: boolean;
  onClick?: (hit: PatternHitDTO) => void;
  onExpand?: (hit: PatternHitDTO) => void;
  onShowMembers?: (symbol: string) => void;
  onSymbolOpen?: (symbol: string) => void;
  onChartPrefetch?: (symbol: string) => void;
}

/** Grid cards are chart-first: the mini chart owns at least 72% of the card. */
const CARD_MIN_HEIGHT_PX = 200;
const CHART_MIN_HEIGHT_PX = 144;
/**
 * One-shot border glow window for a fresh live hit. CSS classes carry the
 * animation (`animate-pulse` + `motion-reduce:animate-none`); this timeout is
 * what makes it one-shot instead of a permanently pulsing border.
 */
export const LIVE_GLOW_MS = 1400;

/**
 * Intraday timeframe length in minutes (`5m`, `15m`, `1h`…); null for
 * daily/weekly/monthly and unknown timeframes.
 *
 * Resolve through the shared timeframe map instead of parsing the id: the
 * generic `M` suffix means minutes for `5M` but MONTH for `1M`, so uppercasing
 * and reading `M` as minutes aged every monthly hit 15 minutes after its bar.
 */
function timeframeMinutes(timeframe: string | null | undefined): number | null {
  const minutes = lookbackMinutesForTimeframe(timeframe ?? null);
  if (minutes == null || minutes <= 0 || minutes >= 1440) return null;
  return minutes;
}

/**
 * Wall-clock ageing: the pattern's last bar (`end_date`, parsed IST via
 * `toEpochMs` like every other pattern timestamp) is stale when it ended
 * more than `max(15min, 3 × timeframe)` ago. Daily/weekly/monthly and unknown
 * timeframes and unparseable dates are never aged — `1D` is never aged
 * intraday.
 */
function hitIsAged(hit: PatternHitDTO, nowMs: number): boolean {
  const minutes = timeframeMinutes(hit.timeframe);
  if (minutes == null) return false;
  const endMs = hit.end_date ? toEpochMs(hit.end_date) : NaN;
  if (!Number.isFinite(endMs)) return false;
  return nowMs - endMs > Math.max(15, 3 * minutes) * 60_000;
}

/**
 * Fresh live hit: the shared freshness bucket says the hit is fresh (≤2 bars
 * old, never a raw-failed hit). Scope is the caller's concern - the grid
 * filters/sorts on it while in the live pseudo-universe, and PatternCard adds
 * its own `live` prop for the badge.
 */
export function isFreshLiveHit(hit: PatternHitDTO): boolean {
  return patternFreshnessBucket(hit) === "fresh";
}

function Metric(props: { label: string; value: string; testId?: string }) {
  return (
    <Box className="flex min-w-0 flex-1 items-center justify-between gap-2 px-1.5">
      <Text size="xs" c="dimmed" fw={600} truncate style={{ "font-size": `${typeSize("micro")}px`, "line-height": 1 }}>
        {props.label}
      </Text>
      <Text
        size="xs"
        fw={600}
        truncate
        data-testid={props.testId}
        className="font-mono tabular-nums"
        style={{ "font-size": `${typeSize("micro")}px`, "line-height": 1 }}
      >
        {props.value}
      </Text>
    </Box>
  );
}

export function PatternCard(props: PatternCardProps) {
  const hit = () => props.hit;
  // A memo, not a plain getter: `selected` is read by the card's class,
  // `data-selected` and the mini-chart `animate` prop. As a getter, a single
  // active-hit change re-ran every one of those effects on all 200 cards; the
  // memo only notifies the two cards whose boolean actually changed.
  const selected = createMemo(() => props.selected ?? false);
  const [detailsOpen, setDetailsOpen] = createSignal(false);
  // Escape closes the details disclosure (a button toggles it, so the escape
  // key is the expected quick dismiss) and hands focus back to the toggle.
  let detailsToggle: HTMLButtonElement | undefined;
  const closeDetails = (refocusToggle: boolean) => {
    setDetailsOpen(false);
    if (refocusToggle) detailsToggle?.focus();
  };

  const lastPrice = createMemo(() => hitLastPrice(hit()));
  const changePct = createMemo(() => hitChangePct(hit()));
  const baseDays = createMemo(() => hit().base_days ?? 0);
  // Trigger levels and % to trigger are backend-computed (`trigger_upper` /
  // `trigger_lower` / `pct_to_trigger`); the card only formats them.
  const bounds = createMemo(() => {
    const level = (v: number | null | undefined) =>
      v != null && Number.isFinite(v) ? v : null;
    const hi = level(hit().trigger_upper);
    const lo = level(hit().trigger_lower);
    return hi != null || lo != null ? { lo, hi } : null;
  });
  const pctToTrigger = createMemo(() => {
    const v = hit().pct_to_trigger;
    return v != null && Number.isFinite(v) ? v : null;
  });
  const aged = createMemo(() => hitIsAged(hit(), props.nowMs ?? Date.now()));
  // Trigger-distance fill: 0% distance (at the trigger) = full bar.
  const triggerFillPct = createMemo(() => {
    const pct = pctToTrigger();
    return pct == null ? null : Math.min(100, Math.max(0, 100 - Math.abs(pct)));
  });
  const display = createMemo(() => displayStatusForHit(hit()));
  // Read twice per card (panel id + aria-controls): build the string once per
  // hit change instead of once per read.
  const detailsPanelId = createMemo(
    () => `patterns-card-details-panel-${hit().id ?? "hit"}-${hit().symbol}-${hit().pattern_id}`,
  );
  const canShowMembers = createMemo(() =>
    Boolean(props.onShowMembers && hasIndexMembers(hit().symbol)),
  );
  // Live badge: only in the live pseudo-universe, and only while this hit is
  // fresh (the shared freshness bucket: ≤2 bars, never a raw-failed hit). The
  // memo depends on this card's own hit + the scope boolean, so a neighbouring
  // card's update never invalidates it.
  const liveFresh = createMemo(() => (props.live ?? false) && isFreshLiveHit(hit()));
  // One-shot glow: entering the fresh-live state pulses the border once, then
  // the ring unmounts (the badge stays). Reduced motion drops the pulse via
  // `motion-reduce:animate-none`, so the glow is decoration, never information.
  const [glow, setGlow] = createSignal(false);
  createEffect(() => {
    if (!liveFresh()) {
      setGlow(false);
      return;
    }
    setGlow(true);
    const timer = setTimeout(() => setGlow(false), LIVE_GLOW_MS);
    onCleanup(() => clearTimeout(timer));
  });

  // Mouse click selects (whole-card); keyboard activation is the labelled
  // overlay button on the chart area below. The card itself is NOT
  // role=button: that nested the focusable SymbolLink/expand/Members
  // controls inside an interactive element (axe nested-interactive).
  return (
    <Card
      data-testid={`patterns-card-${hit().symbol}-${hit().pattern_id}`}
      onClick={() => props.onClick?.(hit())}
      onKeyDown={(event: KeyboardEvent) => {
        if (event.key !== "Escape" || !detailsOpen() || event.defaultPrevented) return;
        event.preventDefault();
        event.stopPropagation();
        closeDetails(true);
      }}
      className={`relative flex min-w-0 flex-col overflow-hidden rounded-fin border bg-fin-surface transition-[border-color] duration-[120ms] ${
        // A missing candle payload is routine, not a failure: keep the card
        // border neutral and let the availability marker carry the state.
        selected() ? "border-fin-primary" : "border-fin-border"
      } ${props.onClick ? "hover:border-fin-primary" : ""}`}
      style={{
        cursor: props.onClick ? "pointer" : "default",
        // Offscreen containment: the browser skips layout/paint for cards
        // outside the visible area while the user scrolls a long results grid.
        "content-visibility": "auto",
        "contain-intrinsic-size": `194px ${CARD_MIN_HEIGHT_PX}px`,
        "min-height": `${CARD_MIN_HEIGHT_PX}px`,
      }}
    >
      <Box
        data-testid="patterns-card"
        data-selected={selected() ? "true" : undefined}
        className="flex min-w-0 flex-1 flex-col"
      >
        {/* Identity line: symbol + pattern name always get this row. Status,
            score and Details moved to the line below so they cannot squeeze
            either one out at four grid columns. */}
        <Box className="flex min-w-0 items-center gap-1.5 px-1.5 pb-0.5 pt-1">
          <SymbolAvatar symbol={hit().symbol} name={hit().name ?? undefined} logo={symbolLogoUrl(hit().symbol)} size={16} />
          <SymbolLink
            symbol={hit().symbol}
            testId={`patterns-card-tv-${hit().symbol}-${hit().pattern_id}`}
            chartTestId={`patterns-card-chart-${hit().symbol}-${hit().pattern_id}`}
            showOptions={hasTag(hit(), "F&O")}
            onOpen={props.onSymbolOpen}
            onChartPrefetch={props.onChartPrefetch}
            size="xs"
            weight={700}
            className="max-w-full shrink-0"
            style={{ "min-width": "72px" }}
          />
          {/* The name is the row's flexible item and never ellipsizes: it
              wraps (breaking long tokens) so the whole pattern name stays
              readable even at four grid columns, while the symbol keeps its
              shrink-0/72px floor. Status/score/Details live below and cannot
              squeeze this row. */}
          <Text
            size="xs"
            c="dimmed"
            title={hit().pattern_name}
            className="min-w-0 flex-1 break-words"
            style={{ "font-size": `${typeSize("micro")}px`, "line-height": 1.2 }}
          >
            {hit().pattern_name}
          </Text>
        </Box>

        {/* Status line: status/score/Details can truncate here, never the
            identity row above. */}
        <Box className="flex min-w-0 items-center gap-1 overflow-hidden px-1.5 pb-0.5">
          <DirectionGlyph
            direction={hit().direction}
            data-testid={`patterns-card-direction-${hit().symbol}`}
            className="shrink-0 font-bold"
            style={{ "font-size": `${typeSize("micro")}px`, "line-height": 1 }}
          />
          <PatternFreshnessDot hit={hit()} testId={`patterns-card-freshness-${hit().symbol}`} />
          <Show when={liveFresh()}>
            <span
              data-testid={`patterns-card-live-${hit().symbol}`}
              data-live-fresh="true"
              title={`Live ${formatTfLabel(hit().timeframe)} hit · ${patternAgeTooltip(hit())}`}
              className="inline-flex min-w-0 shrink items-center gap-1 rounded-fin bg-fin-primary/12 px-1 text-ui-micro font-semibold text-[var(--ui-badge-primary-text)]"
              style={{ "line-height": 1 }}
            >
              <span aria-hidden="true" className="size-2 shrink-0 rounded-full bg-fin-primary" />
              <span className="shrink-0">{formatTfLabel(hit().timeframe)}</span>
              <span aria-hidden="true" className="shrink-0 opacity-60">·</span>
              <span className="truncate">{patternAgeLabel(hit())}</span>
            </span>
          </Show>
          <StatusBadge
            status={hit().status}
            display={display()}
            size="xs"
            tooltip={display().tooltip}
            data-testid={`patterns-status-${String(hit().status ?? "").toLowerCase()}`}
          />
          <Text
            size="xs"
            fw={600}
            title={confidenceTitle(hit().confidence)}
            data-testid={`patterns-card-confidence-${hit().symbol}`}
            className={PATTERN_SLOT_CLASS.confidence}
            style={{ "font-size": `${typeSize("micro")}px`, "line-height": 1 }}
          >
            {formatConfidence(hit().confidence)}
          </Text>
          <button
            type="button"
            ref={(element) => (detailsToggle = element)}
            data-testid={`patterns-card-details-toggle-${hit().symbol}-${hit().pattern_id}`}
            aria-expanded={detailsOpen()}
            aria-controls={detailsPanelId()}
            aria-label={detailsOpen() ? "Hide pattern details" : "Show pattern details"}
            title={detailsOpen() ? "Hide pattern details" : "Show pattern details"}
            onClick={(event) => {
              event.stopPropagation();
              setDetailsOpen((open) => !open);
            }}
            onKeyDown={(event) => {
              if (event.key !== "Escape" || !detailsOpen()) return;
              event.preventDefault();
              event.stopPropagation();
              closeDetails(false);
            }}
            className="ml-auto inline-flex h-4 shrink-0 cursor-pointer items-center justify-center gap-0.5 rounded border-0 bg-transparent px-0.5 text-fin-text-muted hover:text-fin-text"
          >
            <span
              aria-hidden="true"
              style={{ "font-size": `${typeSize("micro")}px`, "line-height": 1 }}
            >
              {detailsOpen() ? "▴" : "▾"}
            </span>
            <span style={{ "font-size": `${typeSize("micro")}px`, "line-height": 1 }}>
              Details
            </span>
          </button>
        </Box>

        {/* The single secondary line: price, day change, data availability. */}
        <Box className="flex min-w-0 items-baseline gap-2 px-1.5 pb-1">
          <Text
            size="xs"
            fw={600}
            data-testid={`patterns-card-price-${hit().symbol}`}
            className={PATTERN_SLOT_CLASS.price}
            style={{ "font-size": `${typeSize("micro")}px`, "line-height": 1.1 }}
          >
            {formatPatternPrice(lastPrice())}
          </Text>
          <Text
            size="xs"
            c={changeTextTone(changePct())}
            data-testid={`patterns-card-change-${hit().symbol}`}
            className={PATTERN_SLOT_CLASS.change}
            style={{
              "font-size": `${typeSize("micro")}px`,
              "line-height": 1.1,
            }}
          >
            {formatPatternChange(changePct())}
          </Text>
          <Show when={hitMissingCandles(hit())}>
            <ChartDataBadge
              symbol={hit().symbol}
              data-testid={`patterns-card-no-data-${hit().symbol}`}
            />
          </Show>
        </Box>

        {/* Chart-first body: full width and at least 72% of the card height.
            Bounded at the floor: a flex-1 chart with only a min-height absorbs
            the space the Details panel frees when it collapses; ECharts then
            resizes to the inflated box and its fixed px child height keeps the
            card tall, so every toggle ratcheted the card +112px. */}
        <Box
          data-aged={aged() ? "true" : undefined}
          className={`relative flex min-w-0 flex-1 overflow-hidden bg-fin-bg ${aged() ? "opacity-60" : ""}`}
          style={{
            "min-height": `${CHART_MIN_HEIGHT_PX}px`,
            "max-height": `${CHART_MIN_HEIGHT_PX}px`,
          }}
        >
          <PatternMiniChart hit={hit()} animate={selected()} />
          <Show when={props.onClick}>
            {/* Keyboard/mouse activation for the whole card, stretched over
                the (non-interactive) mini chart. Sibling of the expand
                button, which stays on top via z-[1]. */}
            <button
              type="button"
              data-testid={`patterns-card-open-${hit().symbol}-${hit().pattern_id}`}
              aria-label={`Open ${hit().symbol} ${hit().pattern_name} chart`}
              onClick={(e) => {
                e.stopPropagation();
                props.onClick?.(hit());
              }}
              className="absolute inset-0 z-0 cursor-pointer border-0 bg-transparent p-0 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-fin-primary"
            />
          </Show>
          <Box
            className="absolute right-[2px] top-[2px] z-[1] flex items-center gap-[2px]"
          >
            <Show when={props.onExpand}>
              <Tooltip label="Open fullscreen chart" withArrow position="left">
                <button
                  type="button"
                  aria-label={`Open fullscreen chart for ${hit().symbol} ${hit().pattern_name}`}
                  data-testid={`patterns-card-expand-${hit().symbol}-${hit().pattern_id}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    props.onExpand?.(hit());
                  }}
                  style={{ "background-color": "transparent" }}
                  className="inline-flex size-5 items-center justify-center rounded border-0 text-fin-text-muted transition-colors hover:text-fin-text"
                >
                  <IconArrowsMaximize size={12} />
                </button>
              </Tooltip>
            </Show>
          </Box>
        </Box>

        {/* Verbose metadata stays mounted (test ids and a11y preserved) but
            collapsed out of the way until the identity-line toggle opens it. */}
        <Box
          id={detailsPanelId()}
          data-testid={`patterns-card-details-${hit().symbol}-${hit().pattern_id}`}
          hidden={!detailsOpen()}
          onKeyDown={(event: KeyboardEvent) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            closeDetails(true);
          }}
          className={`flex max-h-28 min-w-0 flex-col overflow-y-auto bg-fin-surface-alt ${detailsOpen() ? "" : "hidden"}`}
        >
          <Box className="flex min-w-0 flex-wrap items-center gap-1 px-1.5 py-1">
            <Text
              size="xs"
              c="dimmed"
              truncate
              data-testid={`patterns-card-tf-${hit().symbol}-${hit().pattern_id}`}
              title={hit().timeframe}
              style={{ "font-size": `${typeSize("micro")}px`, "line-height": 1.2 }}
            >
              {formatTfLabel(hit().timeframe)}
            </Text>
            <Tooltip label={patternAgeTooltip(hit())} withArrow position="top">
              <Text
                data-testid={`patterns-card-age-${hit().symbol}`}
                size="xs"
                c="dimmed"
                style={{ "font-size": `${typeSize("micro")}px`, "line-height": 1, "white-space": "nowrap" }}
              >
                {patternAgeLabel(hit())}
              </Text>
            </Tooltip>
            <Show when={hit().provisional === true}>
              <span
                data-testid={`patterns-card-provisional-${hit().symbol}`}
                title="Provisional detection on the forming bar — may change or retract when the bar closes"
                className="inline-flex shrink-0 items-center whitespace-nowrap rounded-fin bg-fin-surface px-1 text-ui-micro font-semibold leading-[1.4] text-fin-text-muted"
              >
                PROVISIONAL
              </span>
            </Show>
            <Show when={aged()}>
              <span
                data-testid={`patterns-card-aged-${hit().symbol}`}
                title="Aged — the pattern's last bar ended well before the latest bars for this timeframe"
                className="inline-flex shrink-0 items-center whitespace-nowrap rounded-fin bg-fin-surface px-1 text-ui-micro font-semibold leading-[1.4] text-fin-text-muted"
              >
                AGED
              </span>
            </Show>
            <QualityBadge quality={hit().quality} variant="plain" />
          </Box>

          <Show when={pctToTrigger() != null}>
            <Box className="px-1.5 pb-1">
              <Text
                data-testid={`patterns-card-to-trigger-${hit().symbol}`}
                size="xs"
                title={`${formatSignedPct1(pctToTrigger()!)} to trigger`}
                c={(pctToTrigger() ?? 0) >= 0 ? "success" : "dimmed"}
                className="font-mono tabular-nums min-w-0 whitespace-normal break-words"
                style={{
                  "font-size": `${typeSize("micro")}px`,
                  "line-height": 1.1,
                }}
              >
                {`${formatSignedPct1(pctToTrigger()!)} to trigger`}
              </Text>
            </Box>
          </Show>

          <Show when={triggerFillPct() != null}>
            <Box className="px-1.5 pb-1">
              <Box
                className="h-1 w-full overflow-hidden rounded bg-fin-border"
                title={`Trigger distance ${formatSignedPct1(pctToTrigger()!)} (full bar = at the trigger)`}
              >
                <Box
                  data-testid={`patterns-card-trigger-bar-${hit().symbol}`}
                  className="h-full rounded bg-fin-primary"
                  style={{ width: `${triggerFillPct()!}%` }}
                />
              </Box>
            </Box>
          </Show>

          <Show when={bounds()}>
            {/* Range and breakout levels stack on separate lines: on one row
                they competed for the card width and the range values clipped
                mid-number. Numbers are shrink-0/nowrap and never truncate;
                only the "Range" label may ellipsize. */}
            <Box className="flex min-w-0 flex-col justify-center gap-[2px] px-1.5 py-[3px]">
              <Box
                data-testid={`patterns-card-range-${hit().symbol}`}
                className="flex min-w-0 items-center gap-1"
              >
                <Text
                  size="xs"
                  c="dimmed"
                  fw={600}
                  truncate
                  style={{ "font-size": `${typeSize("micro")}px`, "line-height": 1 }}
                >
                  Range
                </Text>
                <Text
                  size="xs"
                  fw={600}
                  title={
                    bounds()?.lo != null && bounds()?.hi != null
                      ? `${formatChartPrice(bounds()!.lo!)} – ${formatChartPrice(bounds()!.hi!)}`
                      : undefined
                  }
                  className="shrink-0 whitespace-nowrap font-mono tabular-nums"
                  style={{ "font-size": `${typeSize("micro")}px`, "line-height": 1 }}
                >
                  {bounds()?.lo != null && bounds()?.hi != null
                    ? `${formatChartPrice(bounds()!.lo!)} – ${formatChartPrice(bounds()!.hi!)}`
                    : "—"}
                </Text>
              </Box>
              <Box
                data-testid={`patterns-card-breakout-both-${hit().symbol}`}
                className="flex shrink-0 items-center gap-1.5"
              >
                <Text
                  size="xs"
                  fw={600}
                  c="success"
                  className="shrink-0 whitespace-nowrap font-mono tabular-nums"
                  style={{ "font-size": `${typeSize("micro")}px` }}
                >
                  ↑ {bounds()?.hi != null ? formatChartPrice(bounds()!.hi!) : "—"}
                </Text>
                <Text
                  size="xs"
                  fw={600}
                  c="error"
                  className="shrink-0 whitespace-nowrap font-mono tabular-nums"
                  style={{ "font-size": `${typeSize("micro")}px` }}
                >
                  ↓ {bounds()?.lo != null ? formatChartPrice(bounds()!.lo!) : "—"}
                </Text>
              </Box>
            </Box>
          </Show>

          <Show when={baseDays() > 0 || hit().to_52w_high != null}>
            <Box className="flex h-[18px] min-w-0 items-center justify-between gap-2 px-1.5">
              <Show when={baseDays() > 0} fallback={<Box className="flex-1" />}>
                <Text
                  size="xs"
                  c="dimmed"
                  truncate
                  data-testid={`patterns-card-base-${hit().symbol}-${hit().pattern_id}`}
                  style={{ "font-size": `${typeSize("micro")}px`, "line-height": 1.2 }}
                >
                  {hit().range_pct != null
                    ? `Base ${formatNumberIN(baseDays())}d · ${formatOneDecimal(hit().range_pct!)}%`
                    : `Base ${formatNumberIN(baseDays())}d`}
                </Text>
              </Show>
              <Show when={hit().to_52w_high != null}>
                <Text
                  size="xs"
                  c="dimmed"
                  truncate
                  data-testid="patterns-card-52w-gap"
                  style={{ "font-size": `${typeSize("micro")}px`, "line-height": 1.2, "text-align": "right" }}
                >
                  52W: {formatOneDecimal(hit().to_52w_high!)}%
                </Text>
              </Show>
            </Box>
          </Show>

          <Box className="flex h-[18px] min-w-0 items-center bg-fin-surface-alt">
            <Metric
              label="Pos"
              testId={`patterns-card-pos-${hit().symbol}`}
              // range_pos only exists for consolidation boxes; legacy/reversal
              // rows store 0.0 and must not read as "at the bottom of a base".
              value={isBaseHit(hit()) ? formatRangePos(hit().range_pos) : "—"}
            />
            <Show when={canShowMembers()}>
              <Box className="flex shrink-0 items-center pr-1.5">
                <button
                  type="button"
                  data-testid={`patterns-card-members-${hit().symbol}`}
                  onClick={(event) => {
                    event.stopPropagation();
                    props.onShowMembers?.(hit().symbol);
                  }}
                  className="cursor-pointer border-0 bg-transparent p-0 text-ui-micro font-semibold text-fin-primary hover:underline"
                >
                  Members
                </button>
              </Box>
            </Show>
          </Box>
        </Box>
      </Box>
      {/* One-shot live glow: a ring overlay (not the card's border) so the
          pulse never fades the card's contents. */}
      <Show when={glow()}>
        <span
          aria-hidden="true"
          data-testid={`patterns-card-live-glow-${hit().symbol}`}
          className="pointer-events-none absolute inset-0 z-[2] rounded-fin ring-1 ring-inset ring-fin-primary animate-pulse motion-reduce:animate-none"
        />
      </Show>
    </Card>
  );
}
