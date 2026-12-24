import { createMemo, For, Show } from "solid-js";
import { Box, Text, ToolbarRow, UnstyledButton } from "@/ui";
import type { PatternHitDTO } from "@/types/chartPatterns";
import { StatusBadge } from "./StatusBadge";
import { displayStatusForHit } from "./patternDisplayStatus";
import { PATTERNS_EMPTY_COPY, patternAgeLabel, patternAgeTooltip } from "./patternFormat";
import { formatConfidence } from "./patternAnatomy";
import { newestHit, sortHitsNewest } from "./selectLastN";

// One newest-first comparator for the fullscreen list and the selection
// helpers: re-exported so existing imports from this module keep working.
export { newestHit, sortHitsNewest };

/**
 * Canonical identity for a fullscreen pattern hit (re-exported as
 * `fullscreenHitIdentity` by patternsFullscreen). The id-less branch includes
 * `end_date`: two instances of the same pattern can share a start but end on
 * different bars, and collapsing them loses one instance.
 */
export function fullscreenHitKey(
  hit: Pick<PatternHitDTO, "id" | "symbol" | "timeframe" | "pattern_id" | "start_date" | "end_date">,
): string {
  if (hit.id != null) return String(hit.id);
  return `${hit.symbol}|${hit.timeframe}|${hit.pattern_id}|${hit.start_date}|${hit.end_date ?? ""}`;
}

export interface FullscreenPatternListProps {
  hits: PatternHitDTO[];
  activeKey: string | null;
  onSelect: (hit: PatternHitDTO) => void;
}

export function FullscreenPatternList(props: FullscreenPatternListProps) {
  // One-slot list: pick the newest hit in O(n); the caller already keeps
  // `hits` newest-first, so this never re-sorts the payload.
  const newest = createMemo(() => {
    const hit = newestHit(props.hits);
    return hit ? [hit] : [];
  });
  return (
    <Box data-testid="patterns-fullscreen-list" className="flex flex-col gap-2">
      <Text
        size="xs"
        c="dimmed"
        fw={700}
        className="text-ui-micro uppercase tracking-[0.4px]"
      >
        {`Patterns (${newest().length})`}
      </Text>
      <Show
        when={newest().length > 0}
        fallback={
          <Text size="xs" c="dimmed">
            {PATTERNS_EMPTY_COPY}
          </Text>
        }
      >
        <For each={newest()}>
          {(hit, i) => {
            const key = () => fullscreenHitKey(hit);
            const active = () => props.activeKey != null && key() === props.activeKey;
            // Confidence policy: one decimal + "%" via the shared anatomy helper.
            const score = () => formatConfidence(hit.confidence);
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
                    {score()}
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
