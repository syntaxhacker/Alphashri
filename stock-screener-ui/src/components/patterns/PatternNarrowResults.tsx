import { For, Show } from "solid-js";
import { Badge, Box, Text } from "@/ui";
import { SymbolAvatar } from "@/components/screener/SymbolAvatar";
import { symbolLogoUrl } from "@/config/logos";
import type { PatternHitDTO } from "@/types/chartPatterns";
import { formatChartPrice } from "./chartFormat";
import { formatMatrixPct, formatRangePos, formatScore, hitChangePct } from "./patternFormat";
import { changeTextTone } from "./patternTone";
import { displayStatusForHit } from "./patternDisplayStatus";
import { directionGlyph } from "./symbolMatrix";

export interface PatternNarrowResultsProps {
  hits: PatternHitDTO[];
  onSelect: (hit: PatternHitDTO) => void;
}

const STATUS_BADGE_COLOR: Record<string, string> = {
  success: "success",
  warning: "warning",
  error: "error",
  info: "info",
  neutral: "default",
};

/** range_pct/range_pos describe a consolidation box only. */
function isBaseHit(hit: PatternHitDTO): boolean {
  return hit.pattern_id === "consolidation" || (hit.base_days ?? 0) > 0;
}

function missingCandles(hit: PatternHitDTO): boolean {
  return (hit.candles ?? []).length === 0;
}

/**
 * Phone-sized result list. One row carries the whole answer — symbol, the
 * pattern found, fit score, range position and the day's move — so the result
 * never has to be recovered by scrolling a dense table sideways.
 */
export function PatternNarrowResults(props: PatternNarrowResultsProps) {
  return (
    <Box
      data-testid="patterns-narrow-results"
      role="region"
      aria-label="Pattern results"
      class="min-h-0 min-w-0 flex-1 overflow-y-auto pr-0.5"
    >
      <For each={props.hits}>
        {(hit) => {
          const suffix = () => `${hit.symbol}-${hit.pattern_id}${hit.id != null ? `-${hit.id}` : ""}`;
          const display = () => displayStatusForHit(hit);
          return (
            <Box
              data-testid={`patterns-narrow-result-${suffix()}`}
              role="button"
              tabIndex={0}
              aria-label={`Open ${hit.symbol} ${hit.pattern_name} chart`}
              onClick={() => props.onSelect(hit)}
              onKeyDown={(event: KeyboardEvent) => {
                if (event.key !== "Enter" && event.key !== " ") return;
                event.preventDefault();
                props.onSelect(hit);
              }}
              class="mb-1 cursor-pointer rounded-fin border border-fin-border bg-fin-surface px-2 py-1 transition-colors hover:border-fin-primary focus-visible:outline-2 focus-visible:outline-fin-primary"
            >
              <Box class="flex min-w-0 items-center gap-1.5">
                <SymbolAvatar symbol={hit.symbol} logo={symbolLogoUrl(hit.symbol)} size={16} />
                <Text size="xs" fw={700} class="shrink-0 font-mono tabular-nums">
                  {hit.symbol}
                </Text>
                <span title={String(hit.direction ?? "")} aria-label={String(hit.direction ?? "")} class="text-ui-micro font-bold text-fin-text-muted">
                  {directionGlyph(hit.direction)}
                </span>
                <Badge
                  data-testid={`patterns-narrow-pattern-${suffix()}`}
                  size="xs"
                  variant="light"
                  color="default"
                  title={`${hit.pattern_name} · ${String(hit.timeframe ?? "")}`}
                  // The pattern name is the only element allowed to shrink: at
                  // 360–390px a long label plus CONFIRMED plus the change would
                  // push the change outside the card (the rows are one line).
                  className="min-w-0 truncate border-0 [&>span]:block [&>span]:w-full [&>span]:min-w-0 [&>span]:truncate"
                  style={{ "flex-shrink": 1, "min-width": 0 }}
                >
                  {hit.pattern_name}
                </Badge>
                <Badge
                  data-testid={`patterns-narrow-status-${suffix()}`}
                  data-tone={display().tone}
                  size="xs"
                  variant="light"
                  color={STATUS_BADGE_COLOR[display().tone]}
                  title={display().tooltip}
                  className="shrink-0 border-0"
                  style={{ border: "0", "text-transform": "none", "letter-spacing": "normal" }}
                >
                  {display().label}
                </Badge>
                <Show when={missingCandles(hit)}>
                  <Badge
                    color="error"
                    size="xs"
                    variant="light"
                    data-testid={`patterns-narrow-no-chart-${suffix()}`}
                    title="Chart data failed to load (rate limit or fetch error) — pattern levels only."
                    className="shrink-0 border-0"
                    style={{ border: "0", "text-transform": "none", "letter-spacing": "normal" }}
                  >
                    No chart
                  </Badge>
                </Show>
                <Text
                  data-testid={`patterns-narrow-chg-${suffix()}`}
                  size="xs"
                  fw={600}
                  c={changeTextTone(hitChangePct(hit))}
                  title="Day change %"
                  class="ml-auto shrink-0 font-mono tabular-nums"
                >
                  {formatMatrixPct(hitChangePct(hit))}
                </Text>
              </Box>
              <Box class="mt-0.5 flex min-w-0 items-baseline gap-3">
                <Text size="xs" c="dimmed" class="shrink-0 text-ui-micro uppercase">
                  Score
                </Text>
                <Text
                  data-testid={`patterns-narrow-score-${suffix()}`}
                  size="xs"
                  fw={600}
                  title="Pattern-fit confidence (geometry fit, R², volume) — not breakout conviction."
                  class="font-mono tabular-nums"
                >
                  {formatScore(hit.confidence)}
                </Text>
                <Text size="xs" c="dimmed" class="shrink-0 text-ui-micro uppercase">
                  Pos %
                </Text>
                <Text
                  data-testid={`patterns-narrow-pos-${suffix()}`}
                  size="xs"
                  fw={600}
                  title="Position within the pattern's price range, 0% at the low and 100% at the high."
                  class="font-mono tabular-nums"
                >
                  {isBaseHit(hit) ? formatRangePos(hit.range_pos) : "—"}
                </Text>
                <Text size="xs" c="dimmed" class="ml-auto shrink-0 font-mono tabular-nums">
                  {formatChartPrice(hit.last_close ?? hit.end_price)}
                </Text>
              </Box>
            </Box>
          );
        }}
      </For>
    </Box>
  );
}
