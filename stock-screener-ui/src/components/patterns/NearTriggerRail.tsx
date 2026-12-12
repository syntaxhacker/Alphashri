import { For, Show, createMemo } from "solid-js";
import { Text } from "@/ui";
import type { PatternHitDTO } from "@/types/chartPatterns";
import { formatNumberIN } from "@/utils/ui-helpers";
import { formatSignedPct1 } from "./patternFormat";

export const NEAR_TRIGGER_MAX_PCT = 2;
export const NEAR_TRIGGER_VISIBLE_LIMIT = 12;

export interface NearTriggerRailProps {
  hits: PatternHitDTO[];
  onSelect: (hit: PatternHitDTO) => void;
}

export interface NearTriggerHit {
  hit: PatternHitDTO;
  distance: number;
}

function finite(value: number | null | undefined): number | null {
  return value != null && Number.isFinite(value) ? value : null;
}

// Backend `pct_to_trigger` is signed % from last_close to trigger_upper
// (positive = above); recompute with the same formula only when it is absent.
export function nearTriggerDistance(hit: PatternHitDTO): number | null {
  const pct = finite(hit.pct_to_trigger);
  if (pct != null) return pct;
  const lastClose = finite(hit.last_close);
  const level = finite(hit.trigger_upper) ?? finite(hit.breakout_level);
  if (lastClose == null || level == null || level === 0) return null;
  return ((lastClose - level) / level) * 100;
}

export function selectNearTriggerHits(hits: PatternHitDTO[]): NearTriggerHit[] {
  const qualifying: NearTriggerHit[] = [];
  for (const hit of hits) {
    if (hit.status !== "confirmed") continue;
    const display = hit.display_status?.trim().toLowerCase();
    if (display && display !== "armed") continue;
    const distance = nearTriggerDistance(hit);
    if (distance == null || Math.abs(distance) > NEAR_TRIGGER_MAX_PCT) continue;
    qualifying.push({ hit, distance });
  }
  return qualifying.sort(
    (a, b) =>
      Math.abs(a.distance) - Math.abs(b.distance) ||
      (b.hit.confidence ?? 0) - (a.hit.confidence ?? 0) ||
      (b.hit.id ?? 0) - (a.hit.id ?? 0),
  );
}

export function NearTriggerRail(props: NearTriggerRailProps) {
  const qualifying = createMemo(() => selectNearTriggerHits(props.hits ?? []));
  const visible = createMemo(() => qualifying().slice(0, NEAR_TRIGGER_VISIBLE_LIMIT));
  const hiddenCount = createMemo(() => qualifying().length - visible().length);

  return (
    <Show when={qualifying().length > 0}>
      <section
        data-testid="near-trigger-rail"
        aria-label="Near trigger patterns"
        className="mb-2 flex shrink-0 items-center gap-2 overflow-hidden"
      >
        <span className="flex shrink-0 items-center gap-1 whitespace-nowrap">
          <Text size="xs" fw={700} c="dimmed" className="uppercase tracking-wide">
            Near trigger
          </Text>
          <Text
            size="xs"
            fw={700}
            data-testid="near-trigger-count"
            className="font-mono tabular-nums"
          >
            {formatNumberIN(qualifying().length)}
          </Text>
        </span>
        <div
          role="region"
          aria-label="Near trigger patterns, scroll sideways for more"
          tabIndex={0}
          className="flex min-w-0 items-center gap-1.5 overflow-x-auto focus-visible:outline-2 focus-visible:outline-fin-primary"
        >
          <For each={visible()}>
            {(entry) => {
              const hit = entry.hit;
              const strong = Math.abs(entry.distance) <= 0.5;
              return (
                <button
                  type="button"
                  data-testid={`near-trigger-chip-${hit.symbol}-${hit.pattern_id}`}
                  data-symbol={hit.symbol}
                  data-pattern-id={hit.pattern_id}
                  data-timeframe={hit.timeframe}
                  data-nearness={strong ? "strong" : "normal"}
                  title={`${hit.symbol} ${hit.pattern_name} (${hit.timeframe})`}
                  onClick={() => props.onSelect(hit)}
                  className="inline-flex h-6 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-fin border border-fin-border bg-fin-surface px-2 text-fin-text hover:border-fin-primary focus-visible:outline-2 focus-visible:outline-fin-primary"
                >
                  <span className="text-xs font-bold">{hit.symbol}</span>
                  {/* No max-w/truncate: the chip is shrink-0 in the rail's
                      own overflow-x-auto region, so it sizes to its content
                      and the full pattern name shows at desktop widths. */}
                  <span className="whitespace-nowrap text-xs text-fin-text-muted">
                    {hit.pattern_name}
                  </span>
                  <span className="text-xs text-fin-text-muted">{hit.timeframe}</span>
                  <Text
                    size="xs"
                    fw={strong ? 700 : 600}
                    c={strong ? "success" : "dimmed"}
                    data-testid={`near-trigger-distance-${hit.symbol}`}
                    className="font-mono tabular-nums"
                  >
                    {formatSignedPct1(entry.distance)}
                  </Text>
                </button>
              );
            }}
          </For>
          <Show when={hiddenCount() > 0}>
            <span
              data-testid="near-trigger-more"
              className="shrink-0 whitespace-nowrap px-1 text-xs text-fin-text-muted"
            >
              {`+${formatNumberIN(hiddenCount())} more`}
            </span>
          </Show>
        </div>
      </section>
    </Show>
  );
}
