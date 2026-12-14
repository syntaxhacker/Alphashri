import { createMemo, For, Show } from "solid-js";
import { Box, Text, ToolbarRow, UnstyledButton } from "@/ui";
import type { PatternHitDTO } from "@/types/chartPatterns";
import { StatusBadge } from "./StatusBadge";
import { displayStatusForHit } from "./patternDisplayStatus";
import { formatScore, PATTERNS_EMPTY_COPY, patternAgeLabel, patternAgeTooltip } from "./patternFormat";

/** Canonical identity for a fullscreen pattern hit (re-exported as `fullscreenHitIdentity` by patternsFullscreen). */
export function fullscreenHitKey(
  hit: Pick<PatternHitDTO, "id" | "symbol" | "timeframe" | "pattern_id" | "start_date">,
): string {
  return `${hit.id ?? `${hit.symbol}|${hit.timeframe}|${hit.pattern_id}|${hit.start_date}`}`;
}

/**
 * Newest-first order: `end_date` DESC (ISO-ish "YYYY-MM-DD HH:MM" sorts
 * lexicographically), tie-break `bars_ago` ASC, then `confidence` DESC.
 */
export function sortHitsNewest<T extends Pick<PatternHitDTO, "end_date" | "bars_ago" | "confidence">>(
  hits: T[],
): T[] {
  return [...hits].sort((a, b) => {
    const endA = a.end_date ?? "";
    const endB = b.end_date ?? "";
    if (endA !== endB) return endB < endA ? -1 : 1;
    const barsA = a.bars_ago ?? Number.POSITIVE_INFINITY;
    const barsB = b.bars_ago ?? Number.POSITIVE_INFINITY;
    if (barsA !== barsB) return barsA - barsB;
    return (b.confidence ?? Number.NEGATIVE_INFINITY) - (a.confidence ?? Number.NEGATIVE_INFINITY);
  });
}

export function newestHit<T extends Pick<PatternHitDTO, "end_date" | "bars_ago" | "confidence">>(
  hits: T[],
): T | null {
  const sorted = sortHitsNewest(hits);
  return sorted.length > 0 ? sorted[0] : null;
}

export interface FullscreenPatternListProps {
  hits: PatternHitDTO[];
  activeKey: string | null;
  onSelect: (hit: PatternHitDTO) => void;
}

export function FullscreenPatternList(props: FullscreenPatternListProps) {
  const sorted = createMemo(() => sortHitsNewest(props.hits).slice(0, 1));
  return (
    <Box data-testid="patterns-fullscreen-list" className="flex flex-col gap-2">
      <Text
        size="xs"
        c="dimmed"
        fw={700}
        className="text-ui-micro uppercase tracking-[0.4px]"
      >
        {`Patterns (${sorted().length})`}
      </Text>
      <Show
        when={sorted().length > 0}
        fallback={
          <Text size="xs" c="dimmed">
            {PATTERNS_EMPTY_COPY}
          </Text>
        }
      >
        <For each={sorted()}>
          {(hit, i) => {
            const key = () => fullscreenHitKey(hit);
            const active = () => props.activeKey != null && key() === props.activeKey;
            // Confidence policy: `formatScore` (one decimal), `%` appended here.
            const score = () => formatScore(hit.confidence);
            return (
              <UnstyledButton
                onClick={() => props.onSelect(hit)}
                data-testid={`patterns-fullscreen-list-item-${i()}`}
                data-selected={active() ? "true" : undefined}
                aria-pressed={active()}
                className={`flex w-full flex-col gap-2 rounded-fin px-2 py-2 text-left transition-colors hover:bg-fin-surface-alt ${
                  active() ? "bg-fin-surface-alt" : "bg-transparent"
                }`}
              >
                <ToolbarRow justify="space-between" gap={8}>
                  <Text
                    size="xs"
                    fw={600}
                    truncate
                    title={hit.pattern_name}
                    className="min-w-0"
                    style={{ flex: 1, "min-width": 0 }}
                    lh={1.15}
                  >
                    {hit.pattern_name}
                  </Text>
                  <StatusBadge status={hit.status} display={displayStatusForHit(hit)} />
                </ToolbarRow>
                <ToolbarRow justify="space-between" gap={8}>
                  <Text size="xs" c="dimmed" truncate lh={1.15} className="text-ui-micro" title={patternAgeTooltip(hit)}>
                    {patternAgeLabel(hit)}
                  </Text>
                  <Text
                    size="xs"
                    c="dimmed"
                    lh={1.15}
                    className="shrink-0 font-mono tabular-nums text-ui-micro"
                    data-testid="patterns-fullscreen-list-confidence"
                  >
                    {score() === "—" ? "—" : `${score()}%`}
                  </Text>
                </ToolbarRow>
              </UnstyledButton>
            );
          }}
        </For>
      </Show>
    </Box>
  );
}
