import { For, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { Text } from "@/ui";
import { alpha } from "@/ui/palette";
import type { PatternHitDTO } from "@/types/chartPatterns";
import { fullscreenDedupeKey } from "@/utils/patterns/fullscreenKey";
import { DirectionGlyph } from "@/components/patterns/rowBadges";
import { directionGlyph, textToneChartColor } from "@/components/patterns/patternTone";
import {
  playFeedDisclosure,
  playFeedEntrance,
  settleDisclosure,
  type FeedDisclosureHandle,
  type FeedEntranceHandle,
} from "@/utils/patterns/feedEntrance";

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

/** Stable DOM id so aria-controls can name the row's detail wrapper. */
function detailIdFor(hit: PatternHitDTO): string {
  return `live-hit-detail-${fullscreenDedupeKey(hit).replace(/[^a-zA-Z0-9_-]+/g, "-")}`;
}

function DetailField(props: { label: string; value: string; testId: string }) {
  return (
    <span data-testid={props.testId} className="min-w-0 truncate text-ui-micro">
      <span className="text-fin-text-muted">{props.label}: </span>
      <span className="text-fin-text">{props.value}</span>
    </span>
  );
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
 * dimmer. Each row is a disclosure (click / Enter / Space) that expands a
 * compact detail with a height/fade transition; only one row is open at a
 * time and the disclosure timeline is independent of the entrance timeline.
 * Every animation is cancelled on cleanup.
 */
/** Stable DOM identity: a poll that re-sends equal fields keeps the old object. */
function shallowEqualHit(a: PatternHitDTO, b: PatternHitDTO): boolean {
  const keys = Object.keys(a) as Array<keyof PatternHitDTO>;
  if (keys.length !== Object.keys(b).length) return false;
  for (const key of keys) if (a[key] !== b[key]) return false;
  return true;
}

export function LiveHitsFeed(props: LiveHitsFeedProps) {
  const limit = () => Math.max(0, props.limit ?? LIVE_FEED_LIMIT);
  // Reuse the previous instance while a poll only re-sends equal fields, so
  // For keeps each row's DOM (and an open disclosure) across polls.
  let previousHits = new Map<string, PatternHitDTO>();
  const rows = createMemo(() => {
    const next = new Map<string, PatternHitDTO>();
    const batch = (props.hits ?? []).slice(0, limit()).map((hit) => {
      const key = fullscreenDedupeKey(hit);
      const previous = previousHits.get(key);
      const kept =
        previous && previous !== hit && shallowEqualHit(previous, hit) ? previous : hit;
      next.set(key, kept);
      return kept;
    });
    previousHits = next;
    return batch;
  });
  const [openKey, setOpenKey] = createSignal<string | null>(null);

  let host: HTMLDivElement | undefined;
  let entrance: FeedEntranceHandle | undefined;
  let disclosure: FeedDisclosureHandle | undefined;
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

  const detailFor = (key: string): HTMLElement | undefined =>
    mountedRows().get(key)?.querySelector<HTMLElement>("[data-hit-detail]") ?? undefined;

  // Entrance: one timeline per arriving batch. Toggling a row never touches
  // `rows()`, so expansion cannot re-create this timeline.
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

  const toggle = (hit: PatternHitDTO) => {
    const key = fullscreenDedupeKey(hit);
    const previous = openKey();
    const next = previous === key ? null : key;
    // One disclosure at a time: cancel whatever is mid-flight, then close the
    // previously open row before opening the next.
    disclosure?.cancel();
    disclosure = undefined;
    if (previous && previous !== key) {
      const previousDetail = detailFor(previous);
      if (previousDetail) settleDisclosure(previousDetail, false);
    }
    setOpenKey(next);
    const detail = detailFor(key);
    if (detail) {
      disclosure = playFeedDisclosure(detail, next !== null, {
        reducedMotion: props.reducedMotion,
      });
    }
  };

  const onToggleKeyDown = (event: KeyboardEvent, hit: PatternHitDTO) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    toggle(hit);
  };

  onCleanup(() => {
    entrance?.cancel();
    disclosure?.cancel();
  });

  return (
    <div ref={(element) => (host = element)} data-testid="live-hits-feed" className="flex min-w-0 flex-col gap-1">
      <For each={rows()}>
        {(hit, index) => {
          const key = () => fullscreenDedupeKey(hit);
          const open = () => openKey() === key();
          const accent = () => directionAccent(hit.direction);
          return (
            <div
              data-testid="patterns-live-fallback-row"
              data-hit-key={key()}
              data-age={index()}
              data-expanded={open() ? "true" : undefined}
              className="flex min-w-0 flex-col rounded-fin border border-l-2 border-fin-border bg-fin-surface-alt"
              style={{
                "border-left-color": accent(),
                "background-color": alpha(accent(), 0.08),
              }}
            >
              <div
                role="button"
                tabIndex={0}
                aria-expanded={open()}
                aria-controls={detailIdFor(hit)}
                data-testid={`live-hit-toggle-${hit.symbol}`}
                onClick={() => toggle(hit)}
                onKeyDown={(event) => onToggleKeyDown(event, hit)}
                className="flex min-w-0 cursor-pointer items-center gap-2 px-2 py-1 focus-visible:outline-2 focus-visible:outline-fin-primary"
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
              <div
                id={detailIdFor(hit)}
                data-hit-detail
                data-testid="live-hit-detail"
                aria-hidden={!open()}
                className="overflow-hidden"
                // Constant style object: Anime owns height/opacity after mount.
                style={{ height: "0px", opacity: 0 }}
              >
                <div className="grid grid-cols-2 gap-x-3 gap-y-0.5 border-t border-fin-border/60 px-2 pb-1 pt-1">
                  <DetailField
                    label="Pattern"
                    value={hit.pattern_name ?? hit.pattern_id}
                    testId="live-hit-detail-pattern"
                  />
                  <DetailField label="Symbol" value={hit.symbol} testId="live-hit-detail-symbol" />
                  <DetailField label="TF" value={hit.timeframe} testId="live-hit-detail-tf" />
                  <DetailField
                    label="Direction"
                    value={directionGlyph(hit.direction).label}
                    testId="live-hit-detail-direction"
                  />
                  <DetailField
                    label="Confidence"
                    value={hit.confidence != null ? `${Math.round(hit.confidence)}` : "—"}
                    testId="live-hit-detail-confidence"
                  />
                  <DetailField
                    label="Window"
                    value={`${hit.start_date ?? "?"} → ${hit.end_date ?? "?"}`}
                    testId="live-hit-detail-window"
                  />
                </div>
              </div>
            </div>
          );
        }}
      </For>
    </div>
  );
}
