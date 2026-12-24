import { For, Show, createEffect } from "solid-js";
import { Badge, Box, Text } from "@/ui";
import { InlineLoader } from "@/components/common/states";
import { fullscreenDedupeKey } from "@/utils/patterns/fullscreenKey";
import { focusWasLost, focusWhenReady } from "./keyboardFocus";
import { SymbolAvatar } from "@/components/screener/SymbolAvatar";
import { symbolLogoUrl } from "@/config/logos";
import type { PatternHitDTO, PatternMatrixHitDTO } from "@/types/chartPatterns";
import { formatRangePos, hitChangePct, hitKnownMissingCandles, hitLastPrice, isBaseHit } from "./patternFormat";
import {
  PATTERN_CONFIDENCE_TOOLTIP,
  formatConfidence,
  formatPatternChange,
  formatPatternPrice,
} from "./patternAnatomy";
import { changeTextTone } from "./patternTone";
import { displayStatusForHit } from "./patternDisplayStatus";
import { formatTfLabel } from "./symbolMatrix";
import { ChartDataBadge } from "./ChartDataBadge";
import { DirectionGlyph } from "./rowBadges";
import { StatusBadge } from "./StatusBadge";

export interface PatternNarrowResultsProps {
  hits: Array<PatternHitDTO | PatternMatrixHitDTO>;
  /**
   * A reload is pending with no row painted yet: render one honest loading
   * state instead of an empty list. Painted rows are never replaced.
   */
  loading?: boolean;
  onSelect: (hit: PatternHitDTO | PatternMatrixHitDTO) => void;
}

/**
 * Phone-sized result list. One row carries the whole answer — symbol, the
 * pattern found, fit score, range position and the day's move — so the result
 * never has to be recovered by scrolling a dense table sideways.
 */
export function PatternNarrowResults(props: PatternNarrowResultsProps) {
  let host: HTMLDivElement | undefined;
  let focusedKey: string | null = null;
  const rowFocusKey = (hit: PatternHitDTO | PatternMatrixHitDTO): string =>
    `${fullscreenDedupeKey(hit)}|${hit.id ?? ""}`;
  const rowFor = (key: string): HTMLElement | null => {
    for (const row of host?.querySelectorAll<HTMLElement>("[data-hit-key]") ?? []) {
      if (row.dataset.hitKey === key) return row;
    }
    return null;
  };
  const firstRow = (): HTMLElement | null =>
    host?.querySelector<HTMLElement>("[data-hit-key]") ?? null;

  // A live/filter update can recreate or remove the focused row, dropping
  // focus to <body>. Restore it on the same row's new node, the next surviving
  // row, or the labelled results region when the list empties.
  createEffect(() => {
    const currentHits = props.hits;
    const key = focusedKey;
    if (!key) return;
    queueMicrotask(() => {
      if (focusedKey !== key || !focusWasLost()) return;
      const same = rowFor(key);
      const fallback = currentHits.length > 0 ? firstRow() : null;
      const target = same ?? fallback ?? host ?? null;
      focusedKey = target?.dataset.hitKey ?? null;
      focusWhenReady(() => rowFor(key) ?? firstRow() ?? host ?? null);
    });
  });

  return (
    <div
      ref={(element) => (host = element)}
      data-testid="patterns-narrow-results"
      role="region"
      aria-label="Pattern results"
      aria-busy={props.loading ? "true" : undefined}
      tabIndex={0}
      onFocusIn={(event) => {
        const row = (event.target as HTMLElement | null)?.closest?.<HTMLElement>("[data-hit-key]");
        if (row && host?.contains(row)) focusedKey = row.dataset.hitKey ?? null;
      }}
      onFocusOut={(event) => {
        const next = (event as FocusEvent).relatedTarget as Node | null;
        if (next && host?.contains(next)) return;
        const key = focusedKey;
        const source = event.target as HTMLElement | null;
        queueMicrotask(() => {
          if (focusedKey === key && source?.isConnected) focusedKey = null;
        });
      }}
      class="min-h-0 min-w-0 flex-1 overflow-y-auto pr-0.5 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-fin-primary"
    >
      <Show when={props.hits.length === 0 && props.loading}>
        <InlineLoader data-testid="patterns-narrow-loading" message="Loading patterns…" />
      </Show>
      <For each={props.hits}>
        {(hit) => {
          const suffix = () => `${hit.symbol}-${hit.pattern_id}${hit.id != null ? `-${hit.id}` : ""}`;
          const display = () => displayStatusForHit(hit);
          return (
            <Box
              data-testid={`patterns-narrow-result-${suffix()}`}
              data-hit-key={rowFocusKey(hit)}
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
                <DirectionGlyph direction={hit.direction} className="text-ui-micro font-bold" />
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
                  title={display().tooltip}
                  className="shrink-0 border-0"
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
                  {formatPatternChange(hitChangePct(hit))}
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
                  title={PATTERN_CONFIDENCE_TOOLTIP}
                  class="font-mono tabular-nums"
                >
                  {formatConfidence(hit.confidence)}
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
                <Show when={hitKnownMissingCandles(hit)}>
                  <ChartDataBadge
                    symbol={hit.symbol}
                    data-testid={`patterns-narrow-no-chart-${suffix()}`}
                  />
                </Show>
                <Text size="xs" c="dimmed" class="ml-auto shrink-0 font-mono tabular-nums">
                  {formatPatternPrice(hitLastPrice(hit))}
                </Text>
              </Box>
            </Box>
          );
        }}
      </For>
    </div>
  );
}
