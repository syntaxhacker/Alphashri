import { createMemo, Show } from "solid-js";
import { Badge, Box, Card, Text, Tooltip, typeSize } from "@/ui";
import { IconArrowsMaximize } from "@/ui/icons";
import { formatPercentage } from "@/utils/ui-helpers";
import type { PatternHitDTO } from "@/types/chartPatterns";
import { QUALITY_INFO } from "@/config/patternCatalog";
import { SymbolLink } from "@/components/common/SymbolLink";
import { SymbolAvatar } from "@/components/screener/SymbolAvatar";
import { symbolLogoUrl } from "@/config/logos";
import { hasIndexMembers } from "@/config/indexGroups";
import { formatChartPrice } from "./chartFormat";
import { patternDisplayStatus } from "./patternDisplayStatus";
import {
  formatOneDecimal,
  formatRangePos,
  formatScore,
  formatSignedPct1,
  hitChangePct,
  hitLastPrice,
  patternAgeLabel,
  patternAgeTooltip,
} from "./patternFormat";
import { changeTextTone, directionGlyph, qualityLabel as qualityLabelFor } from "./patternTone";
import { triggerLevels } from "./triggerDistance";
import { hasTag } from "./rowBadges";
import { PatternMiniChart } from "./PatternMiniChart";

export interface PatternCardProps {
  hit: PatternHitDTO;
  selected?: boolean;
  onClick?: (hit: PatternHitDTO) => void;
  onExpand?: (hit: PatternHitDTO) => void;
  onShowMembers?: (symbol: string) => void;
  onSymbolPreview?: (symbol: string) => void;
  onSymbolPreviewEnd?: (symbol: string) => void;
  onSymbolOpen?: (symbol: string) => void;
  onChartPrefetch?: (symbol: string) => void;
}

const STATUS_BADGE_COLOR: Record<string, string> = {
  success: "success",
  warning: "warning",
  error: "error",
  info: "info",
  neutral: "default",
};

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
  const selected = () => props.selected ?? false;

  const lastPrice = createMemo(() => hitLastPrice(hit()));
  const changePct = createMemo(() => hitChangePct(hit()));
  const direction = createMemo(() => directionGlyph(hit().direction));
  const baseDays = createMemo(() => hit().base_days ?? 0);
  const isConsolidation = createMemo(() => hit().pattern_id === "consolidation" || baseDays() > 0);
  const missingCandles = () => (hit().candles ?? []).length === 0;
  const bounds = createMemo(() => {
    if (!isConsolidation()) return null;
    const { upper, lower } = triggerLevels(hit());
    return { lo: lower, hi: upper };
  });
  const triggerDistance = createMemo(() => {
    const last = lastPrice();
    if (!isConsolidation() || bounds()?.hi == null || last == null || last <= 0) return null;
    return ((last - bounds()!.hi!) / bounds()!.hi!) * 100;
  });
  const display = createMemo(() =>
    patternDisplayStatus({
      rawStatus: hit().status,
      isBase: isConsolidation(),
      lastClose: hit().last_close ?? null,
      upper: bounds()?.hi ?? null,
      lower: bounds()?.lo ?? null,
    }),
  );
  const qualityKey = createMemo(() => String(hit().quality ?? "").toLowerCase());
  const qualityInfo = () => QUALITY_INFO[qualityKey() as keyof typeof QUALITY_INFO];
  const quality = () => qualityLabelFor(qualityKey(), "—");
  const canShowMembers = () => Boolean(props.onShowMembers && hasIndexMembers(hit().symbol));

  return (
    <Card
      data-testid={`patterns-card-${hit().symbol}-${hit().pattern_id}`}
      onClick={() => props.onClick?.(hit())}
      role={props.onClick ? "button" : undefined}
      tabIndex={props.onClick ? 0 : undefined}
      onKeyDown={
        props.onClick
          ? (e: KeyboardEvent) => {
              // Inner controls (Members, expand) own their own keys; a bubbled
              // Enter must not also select the card.
              if (e.target !== e.currentTarget) return;
              if (e.key === "Enter" || e.key === " ") {
                e.preventDefault();
                props.onClick?.(hit());
              }
            }
          : undefined
      }
      className={`flex min-w-0 flex-col overflow-hidden rounded-fin border bg-fin-surface transition-[border-color] duration-[120ms] ${
        selected() ? "border-fin-primary" : missingCandles() ? "border-fin-negative" : "border-fin-border"
      } ${props.onClick ? "hover:border-fin-primary" : ""}`}
      style={{
        cursor: props.onClick ? "pointer" : "default",
        // Offscreen containment: the browser skips layout/paint for cards
        // outside the visible area while the user scrolls a long results grid.
        "content-visibility": "auto",
        "contain-intrinsic-size": "194px 196px",
      }}
    >
      <Box
        data-testid="patterns-card"
        data-selected={selected() ? "true" : undefined}
        className="flex min-w-0 flex-1 flex-col"
      >
        <Box className="flex min-w-0 items-start gap-2 px-1.5 pb-0.5 pt-1">
          <Box className="min-w-0 flex-1">
            <Box className="flex min-w-0 items-center gap-1.5">
              <SymbolAvatar symbol={hit().symbol} name={hit().name ?? undefined} logo={symbolLogoUrl(hit().symbol)} size={20} />
              <SymbolLink
              symbol={hit().symbol}
              testId={`patterns-card-tv-${hit().symbol}-${hit().pattern_id}`}
              chartTestId={`patterns-card-chart-${hit().symbol}-${hit().pattern_id}`}
              showOptions={hasTag(hit(), "F&O")}
              onOpen={props.onSymbolOpen}
              onChartPrefetch={props.onChartPrefetch}
              onPreview={props.onSymbolPreview}
              onPreviewEnd={props.onSymbolPreviewEnd}
              size="xs"
              weight={700}
              className="max-w-full"
            />
            </Box>
            <Box className="flex min-w-0 items-center justify-between gap-1">
              <Box className="flex min-w-0 items-center gap-1">
                <Text
                  component="span"
                  data-testid={`patterns-card-direction-${hit().symbol}`}
                  title={direction().label}
                  aria-label={direction().label}
                  c={direction().tone}
                  fw={700}
                  size="xs"
                  className="shrink-0"
                  style={{ "font-size": `${typeSize("micro")}px`, "line-height": 1 }}
                >
                  {direction().glyph}
                </Text>
                <Text size="xs" c="dimmed" truncate style={{ "font-size": `${typeSize("micro")}px`, "line-height": 1.2 }}>
                  {hit().pattern_name}
                </Text>
              </Box>
              <Tooltip label={qualityInfo()?.description ?? quality()} position="left" withArrow>
                <Text
                  data-testid={`patterns-quality-${qualityKey() || "unknown"}`}
                  size="xs"
                  c="dimmed"
                  className="cursor-help shrink-0"
                  style={{ "font-size": `${typeSize("micro")}px`, "line-height": 1 }}
                >
                  {quality()}
                </Text>
              </Tooltip>
            </Box>
          </Box>
          <Box className="flex shrink-0 flex-col items-end gap-1">
            <Tooltip label={display().tooltip} withArrow position="top">
              <Badge
                data-testid={`patterns-status-${String(hit().status ?? "").toLowerCase()}`}
                size="xs"
                variant="light"
                color={STATUS_BADGE_COLOR[display().tone]}
                style={{ border: "0", "text-transform": "none", "letter-spacing": "normal" }}
              >
                {display().label}
              </Badge>
            </Tooltip>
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
          </Box>
        </Box>

        <Box className="flex min-w-0 items-baseline gap-2 px-1.5 pb-1">
          <Text
            size="xs"
            fw={600}
            className="font-mono tabular-nums"
            style={{ "font-size": `${typeSize("micro")}px`, "line-height": 1.1 }}
          >
            {formatChartPrice(lastPrice())}
          </Text>
          <Text
            size="xs"
            c={changeTextTone(changePct())}
            className="font-mono tabular-nums"
            style={{
              "font-size": `${typeSize("micro")}px`,
              "line-height": 1.1,
            }}
          >
            {formatPercentage(changePct(), 2)}
          </Text>
          <Show when={triggerDistance() != null}>
            <Text
              data-testid={`patterns-card-to-trigger-${hit().symbol}`}
              size="xs"
              c={(triggerDistance() ?? 0) >= 0 ? "success" : "dimmed"}
              className="font-mono tabular-nums"
              style={{
                "font-size": `${typeSize("micro")}px`,
                "line-height": 1.1,
                "white-space": "nowrap",
              }}
            >
              {`${formatSignedPct1(triggerDistance()!)} to trigger`}
            </Text>
          </Show>
          <Show when={missingCandles()}>
            <Tooltip
              label="Chart data failed to load (rate limit or fetch error) — pattern levels only. Refresh or force-rescan to retry."
              withArrow
              position="top"
            >
              <Badge
                color="error"
                size="xs"
                variant="light"
                data-testid={`patterns-card-no-data-${hit().symbol}`}
                style={{ border: "0", "text-transform": "none", "letter-spacing": "normal" }}
              >
                No chart
              </Badge>
            </Tooltip>
          </Show>
        </Box>

        <Box className="relative min-w-0 flex-1 overflow-hidden bg-fin-bg">
          <PatternMiniChart hit={hit()} />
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

        <Show when={isConsolidation() && bounds()}>
          <Box className="flex h-5 min-w-0 items-center gap-2 px-1.5">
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
                truncate
                className="font-mono tabular-nums"
                style={{ "font-size": `${typeSize("micro")}px`, "line-height": 1 }}
              >
                {bounds()?.lo != null && bounds()?.hi != null
                  ? `${formatChartPrice(bounds()!.lo!)} – ${formatChartPrice(bounds()!.hi!)}`
                  : "—"}
              </Text>
            </Box>
            <Box
              data-testid={`patterns-card-breakout-both-${hit().symbol}`}
              className="ml-auto flex shrink-0 items-center gap-1.5"
            >
              <Text
                size="xs"
                fw={600}
                truncate
                c="success"
                className="font-mono tabular-nums"
                style={{ "font-size": `${typeSize("micro")}px` }}
              >
                ↑ {bounds()?.hi != null ? formatChartPrice(bounds()!.hi!) : "—"}
              </Text>
              <Text
                size="xs"
                fw={600}
                truncate
                c="error"
                className="font-mono tabular-nums"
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
                  ? `Base ${baseDays()}d · ${formatOneDecimal(hit().range_pct!)}%`
                  : `Base ${baseDays()}d`}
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
          <Metric label="Score" value={formatScore(hit().confidence)} />
          <Metric
            label="Pos"
            testId={`patterns-card-pos-${hit().symbol}`}
            // range_pos only exists for consolidation boxes; legacy/reversal
            // rows store 0.0 and must not read as "at the bottom of a base".
            value={isConsolidation() ? formatRangePos(hit().range_pos) : "—"}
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
    </Card>
  );
}
