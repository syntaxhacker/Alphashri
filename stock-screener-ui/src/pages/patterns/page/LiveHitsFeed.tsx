import { For, createEffect, createMemo, onCleanup } from "solid-js";
import { Text } from "@/ui";
import { alpha } from "@/ui/palette";
import type { PatternHitDTO } from "@/types/chartPatterns";
import { fullscreenDedupeKey } from "@/utils/patterns/fullscreenKey";
import { DirectionGlyph } from "@/components/patterns/rowBadges";
import { directionGlyph, textToneChartColor } from "@/components/patterns/patternTone";
import { playFeedEntrance, type FeedEntranceHandle } from "@/utils/patterns/feedEntrance";

/** Rows painted at once; the live feed is a glance, not an archive. */
export const LIVE_FEED_LIMIT = 8;
/** Each step down the feed loses this much opacity… */
export const LIVE_FEED_AGE_STEP = 0.07;
/** …but never fades past this floor (text stays legible). */
export const LIVE_FEED_MIN_OPACITY = 0.55;

/** Older hits settle dimmer so a new hit's accent reads at the top. */
export function agedHitOpacity(index: number): number {
  if (index <= 0) return 1;
  const faded = 1 - index * LIVE_FEED_AGE_STEP;
  return Math.max(LIVE_FEED_MIN_OPACITY, Math.round(faded * 100) / 100);
}

/** Direction accent (bullish green / bearish red / neutral muted) for a hit. */
export function directionAccent(direction: string | null | undefined): string {
  return textToneChartColor(directionGlyph(direction).tone);
}

export interface LiveHitsFeedProps {
  hits: PatternHitDTO[];
  /** Cap on painted rows; defaults to {@link LIVE_FEED_LIMIT}. */
  limit?: number;
  /** Force reduced motion (tests/hosts without matchMedia). */
  reducedMotion?: boolean;
}

/**
 * The live hits feed: a capped, newest-first list whose new hits enter with
 * one Anime.js spring-stagger timeline per batch while older hits settle
 * dimmer. Rows are deliberately read-only (the live pane is a glance, not an
 * interaction surface) and the animation cancels on cleanup.
 */
export function LiveHitsFeed(props: LiveHitsFeedProps) {
  const limit = () => Math.max(0, props.limit ?? LIVE_FEED_LIMIT);
  const rows = createMemo(() => (props.hits ?? []).slice(0, limit()));

  let host: HTMLDivElement | undefined;
  let entrance: FeedEntranceHandle | undefined;
  // Identity of every hit already offered to the entrance. Rebuilt from the
  // capped batch on each run, so it stays bounded no matter how long live runs.
  let seen = new Set<string>();

  const mountedRows = (): Map<string, HTMLElement> => {
    const map = new Map<string, HTMLElement>();
    for (const element of host?.querySelectorAll<HTMLElement>("[data-hit-key]") ?? []) {
      const key = element.dataset.hitKey;
      if (key) map.set(key, element);
    }
    return map;
  };

  createEffect(() => {
    const batch = rows();
    const keys = batch.map(fullscreenDedupeKey);
    const fresh = keys
      .map((key, index) => ({ key, index }))
      .filter(({ key }) => !seen.has(key));
    seen = new Set(keys);
    if (fresh.length === 0) return;

    // A running batch is superseded, not stacked: cancel settles its rows at
    // their final paint before the new batch restyles anything.
    entrance?.cancel();
    const mounted = mountedRows();
    const freshKeys = new Set(fresh.map(({ key }) => key));

    // Aged hits fade in place (cheap inline write, no tween): only rows that
    // are not part of this batch, and only when a batch actually arrived.
    batch.forEach((hit, index) => {
      const key = keys[index];
      if (freshKeys.has(key)) return;
      const element = mounted.get(key);
      if (element) element.style.opacity = String(agedHitOpacity(index));
    });

    const targets = fresh
      .map(({ key }) => mounted.get(key))
      .filter((element): element is HTMLElement => element != null);
    if (targets.length === 0) return;
    entrance = playFeedEntrance(targets, {
      reducedMotion: props.reducedMotion,
      finalOpacity: (index) => agedHitOpacity(fresh[index]?.index ?? 0),
    });
  });

  onCleanup(() => entrance?.cancel());

  return (
    <div ref={(element) => (host = element)} data-testid="live-hits-feed" className="flex min-w-0 flex-col gap-1">
      <For each={rows()}>
        {(hit, index) => {
          const accent = () => directionAccent(hit.direction);
          return (
            <div
              data-testid="patterns-live-fallback-row"
              data-hit-key={fullscreenDedupeKey(hit)}
              data-age={index()}
              className="flex min-w-0 items-center gap-2 rounded-fin border border-l-2 border-fin-border bg-fin-surface-alt px-2 py-1"
              style={{
                "border-left-color": accent(),
                "background-color": alpha(accent(), 0.08),
              }}
            >
              <Text size="xs" fw={600}>
                {hit.symbol}
              </Text>
              <Text size="xs" c="dimmed" className="truncate">
                {hit.pattern_name ?? hit.pattern_id}
              </Text>
              <Text size="xs" c="dimmed">
                {hit.timeframe}
              </Text>
              <DirectionGlyph direction={hit.direction} />
              <Text size="xs" c="dimmed" className="ml-auto shrink-0">
                {hit.bars_ago != null ? `${hit.bars_ago} bars ago` : ""}
              </Text>
            </div>
          );
        }}
      </For>
    </div>
  );
}
