import { For, Show } from "solid-js";
import { Badge, Box, Text } from "@/ui";
import { SymbolAvatar } from "@/components/screener/SymbolAvatar";
import { symbolLogoUrl } from "@/config/logos";
import type { PatternHitDTO } from "@/types/chartPatterns";
import { formatChartPrice } from "./chartFormat";
import { formatMatrixPct, formatRangePos, formatScore, hitChangePct, hitLastPrice, hitMissingCandles, isBaseHit } from "./patternFormat";
import { changeTextTone } from "./patternTone";
import { displayStatusForHit } from "./patternDisplayStatus";
import { directionGlyph, formatTfLabel } from "./symbolMatrix";
import { ChartDataBadge } from "./ChartDataBadge";
import { StatusBadge } from "./StatusBadge";

export interface PatternNarrowResultsProps {
  hits: PatternHitDTO[];
  onSelect: (hit: PatternHitDTO) => void;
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
      tabIndex={0}
      class="min-h-0 min-w-0 flex-1 overflow-y-auto pr-0.5 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-fin-primary"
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
                <span title={String(hit.direction ?? "")} class="text-ui-micro font-bold text-fin-text-muted">
                  {/* sr-only text, not aria-label: prohibited on a generic span. */}
                  <span aria-hidden="true">{directionGlyph(hit.direction)}</span>
                  <span class="sr-only">{String(hit.direction ?? "")}</span>
                </span>
                <Badge
                  data-testid={`patterns-narrow-pattern-${suffix()}`}
                  size="xs"
                  variant="light"
                  color="default"
                  title={`${hit.pattern_name} · ${String(hit.timeframe ?? "")}`}
                  // The pattern name is the only element allowed to shrink: at
                  // 360–390px a long label plus CONFIRMED plus the change would
                  // push the change outside the card (this line stays single).
                  // The full name remains available through the native title.
                  className="min-w-0 truncate border-0 [&>span]:block [&>span]:w-full [&>span]:min-w-0 [&>span]:truncate"
                  style={{ "flex-shrink": 1, "min-width": 0 }}
                >
                  {`${hit.pattern_name} · ${formatTfLabel(hit.timeframe)}`}
                </Badge>
                <StatusBadge
                  status={hit.status}
                  display={display()}
                  size="xs"
                  uppercase
                  data-tone={display().tone}
                  title={display().tooltip}
                  className="shrink-0 border-0"
                  style={{ border: "0", "text-transform": "none", "letter-spacing": "normal" }}
                  data-testid={`patterns-narrow-status-${suffix()}`}
                />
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
                <Show when={hitMissingCandles(hit)}>
                  <ChartDataBadge
                    symbol={hit.symbol}
                    data-testid={`patterns-narrow-no-chart-${suffix()}`}
                  />
                </Show>
                <Text size="xs" c="dimmed" class="ml-auto shrink-0 font-mono tabular-nums">
                  {formatChartPrice(hitLastPrice(hit))}
                </Text>
              </Box>
            </Box>
          );
        }}
      </For>
    </Box>
  );
}
