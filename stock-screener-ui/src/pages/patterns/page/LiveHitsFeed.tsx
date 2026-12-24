import { For, createEffect, createMemo, createSignal, onCleanup } from "solid-js";
import { Text } from "@/ui";
import { tokenVar } from "@/ui/tokens";
import type { PatternHitDTO } from "@/types/chartPatterns";
import { fullscreenDedupeKey } from "@/utils/patterns/fullscreenKey";
import { sameHitContent } from "@/utils/patterns/hitEquality";
import { DirectionGlyph } from "@/components/patterns/rowBadges";
import { changeTextTone, directionGlyph, textToneChartColor } from "@/components/patterns/patternTone";
import { displayStatusForHit } from "@/components/patterns/patternDisplayStatus";
import { StatusBadge } from "@/components/patterns/StatusBadge";
import { formatTfLabel } from "@/components/patterns/symbolMatrix";
import {
  PATTERN_SLOT_CLASS,
  confidenceTitle,
  formatConfidence,
  formatHitPrice,
  formatPatternChange,
} from "@/components/patterns/patternAnatomy";
import {
  hitChangePct,
  patternAgeLabel,
  patternAgeTooltip,
} from "@/components/patterns/patternFormat";
import { focusWasLost, focusWhenReady } from "@/components/patterns/keyboardFocus";
import {
  playFeedDisclosure,
  playFeedEntrance,
  playFeedExit,
  playFeedFlash,
  prefersReducedMotion,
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
  const tone = directionGlyph(direction).tone;
  return tone === "success"
    ? `var(${tokenVar("positive")})`
    : tone === "error"
      ? `var(${tokenVar("negative")})`
      : `var(${tokenVar("text-muted")})`;
}

/** Stable DOM id so aria-controls can name the row's detail wrapper. */
function detailIdFor(hit: PatternHitDTO): string {
  return `live-hit-detail-${fullscreenDedupeKey(hit).replace(/[^a-zA-Z0-9_-]+/g, "-")}`;
}

type FlashField = "confidence" | "price";

/** Fields whose change earns a value flash instead of an entrance replay. */
function changedFlashFields(previous: PatternHitDTO, next: PatternHitDTO): FlashField[] {
  const fields: FlashField[] = [];
  if (previous.confidence !== next.confidence) fields.push("confidence");
  if (previous.last_close !== next.last_close || previous.day_change_pct !== next.day_change_pct) {
    fields.push("price");
  }
  return fields;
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
 * dimmer. Rows dropped by the cap collapse/fade out (one exit timeline)
 * before they leave the DOM, a changed confidence/price flashes in place
 * instead of replaying the entrance, and each row is a disclosure (click /
 * Enter / Space) that expands a compact detail. Only one row is open at a
 * time. Every timeline is cancelled on cleanup.
 */
export function LiveHitsFeed(props: LiveHitsFeedProps) {
  const limit = () => Math.max(0, props.limit ?? LIVE_FEED_LIMIT);
  // Reuse the previous instance while a poll only re-sends equal content
  // (nested candle/trendline arrays included), so For keeps each row's DOM
  // (and an open disclosure) across polls.
  let previousHits = new Map<string, PatternHitDTO>();
  const rows = createMemo(() => {
    const next = new Map<string, PatternHitDTO>();
    const batch = (props.hits ?? []).slice(0, limit()).map((hit) => {
      const key = fullscreenDedupeKey(hit);
      const previous = previousHits.get(key);
      const kept =
        previous && previous !== hit && sameHitContent(previous, hit) ? previous : hit;
      next.set(key, kept);
      return kept;
    });
    previousHits = next;
    return batch;
  });

  // Rows that left the list but are still collapsing before removal.
  const [exiting, setExiting] = createSignal<PatternHitDTO[]>([]);
  const painted = createMemo(() => {
    const incoming = rows();
    const incomingKeys = new Set(incoming.map(fullscreenDedupeKey));
    const leaving = exiting().filter((hit) => !incomingKeys.has(fullscreenDedupeKey(hit)));
    return leaving.length === 0 ? incoming : [...incoming, ...leaving];
  });
  const [openKey, setOpenKey] = createSignal<string | null>(null);

  // ----- announcements -----------------------------------------------------
  // Screen readers hear new hits through one polite live region. The first
  // paint seeds the known keys silently (a live region must not announce its
  // initial content), and every later batch announces only the genuinely new
  // keys, so a poll that re-sends equal hits stays quiet.
  const [announcement, setAnnouncement] = createSignal("");
  let announcedKeys: Set<string> | null = null;
  createEffect(() => {
    const batch = rows();
    const keys = batch.map(fullscreenDedupeKey);
    if (!announcedKeys) {
      announcedKeys = new Set(keys);
      return;
    }
    const fresh = batch.filter((hit) => !announcedKeys!.has(fullscreenDedupeKey(hit)));
    announcedKeys = new Set(keys);
    if (fresh.length === 0) return;
    const names = fresh
      .map((hit) => `${hit.symbol} ${hit.pattern_name ?? hit.pattern_id} ${hit.timeframe}`)
      .join("; ");
    setAnnouncement(`${fresh.length === 1 ? "New hit" : `${fresh.length} new hits`}: ${names}`);
  });

  let host: HTMLDivElement | undefined;
  let entrance: FeedEntranceHandle | undefined;
  let exit: FeedEntranceHandle | undefined;
  let flash: FeedEntranceHandle | undefined;
  let disclosure: FeedDisclosureHandle | undefined;
  // Identity of every hit already offered to the entrance. Rebuilt from the
  // painted batch on each run, so it stays bounded no matter how long live runs.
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

  // ----- exits -------------------------------------------------------------
  /** Undo the collapse styles on rows that are staying after all. */
  const restoreExitingRows = () => {
    for (const element of host?.querySelectorAll<HTMLElement>('[data-exiting="true"]') ?? []) {
      delete element.dataset.exiting;
      element.style.height = "";
      element.style.opacity = "";
      element.style.transform = "";
      element.style.overflow = "";
    }
  };

  const dropExiting = (keys: Set<string>) => {
    setExiting((current) => current.filter((hit) => !keys.has(fullscreenDedupeKey(hit))));
  };

  const runExit = () => {
    if (exit) return;
    const batch = exiting();
    if (batch.length === 0) return;
    const batchKeys = new Set(batch.map(fullscreenDedupeKey));
    const mounted = mountedRows();
    const targets = batch
      .map((hit) => mounted.get(fullscreenDedupeKey(hit)))
      .filter((element): element is HTMLElement => element != null);
    if (targets.length === 0) {
      dropExiting(batchKeys);
      return;
    }
    for (const element of targets) element.dataset.exiting = "true";
    exit = playFeedExit(targets, {
      // Reduced motion never reaches here (the effect skips retention).
      reducedMotion: false,
      onComplete: () => {
        exit = undefined;
        dropExiting(batchKeys);
        // A later batch may have queued while this one collapsed.
        runExit();
      },
    });
  };

  let previousIncoming: PatternHitDTO[] = [];
  createEffect(() => {
    const incoming = rows();
    const incomingKeys = new Set(incoming.map(fullscreenDedupeKey));
    const previous = previousIncoming;
    previousIncoming = incoming;

    // A row that came back while exiting: abort the collapse, restore it and
    // keep it painted (rare filter-toggle race).
    if (exiting().some((hit) => incomingKeys.has(fullscreenDedupeKey(hit)))) {
      if (exit) {
        exit.cancel();
        exit = undefined;
      }
      restoreExitingRows();
      dropExiting(incomingKeys);
    }

    if (props.reducedMotion ?? prefersReducedMotion()) return;
    if (previous.length === 0) return;
    const dropped = previous.filter((hit) => !incomingKeys.has(fullscreenDedupeKey(hit)));
    if (dropped.length === 0) return;
    const droppedKeys = new Set(dropped.map(fullscreenDedupeKey));
    // Only a tail drop (the cap) collapses in place; a middle removal would
    // jump to the end of the list, so it leaves instantly instead.
    const tail = previous.slice(previous.length - dropped.length);
    if (!tail.every((hit) => droppedKeys.has(fullscreenDedupeKey(hit)))) return;

    setExiting((current) => {
      const known = new Set(current.map(fullscreenDedupeKey));
      return [...current, ...dropped.filter((hit) => !known.has(fullscreenDedupeKey(hit)))];
    });
  });

  // Start the collapse once the exiting rows are actually in the painted list
  // (signal writes inside an effect apply after it returns).
  createEffect(() => {
    if (exiting().length === 0 || exit) return;
    runExit();
  });

  // ----- entrance ----------------------------------------------------------
  // One timeline per arriving batch. Toggling a row or collapsing an exit never
  // creates a fresh batch, so neither can re-run this timeline.
  createEffect(() => {
    const batch = painted();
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
      if (element && !element.dataset.exiting) {
        element.style.opacity = String(agedHitOpacity(index));
      }
    });

    const targets = fresh
      .map(({ key }) => mounted.get(key))
      .filter((element): element is HTMLElement => element != null && !element.dataset.exiting);
    if (targets.length === 0) return;
    entrance = playFeedEntrance(targets, {
      reducedMotion: props.reducedMotion,
      finalOpacity: (index) => agedHitOpacity(fresh[index]?.index ?? 0),
    });
  });

  // ----- update flash ------------------------------------------------------
  // A poll that changes an already-painted hit's confidence or price pulses
  // that value cell; it never replays the row entrance.
  let flashedHits = new Map<string, PatternHitDTO>();
  createEffect(() => {
    const batch = rows();
    const changed: Array<{ key: string; fields: FlashField[] }> = [];
    for (const hit of batch) {
      const key = fullscreenDedupeKey(hit);
      const previous = flashedHits.get(key);
      if (!previous || previous === hit) continue;
      const fields = changedFlashFields(previous, hit);
      if (fields.length > 0) changed.push({ key, fields });
    }
    flashedHits = new Map(batch.map((hit) => [fullscreenDedupeKey(hit), hit]));
    if (changed.length === 0) return;
    const mounted = mountedRows();
    const targets = changed.flatMap(({ key, fields }) => {
      const row = mounted.get(key);
      return fields
        .map((field) => row?.querySelector<HTMLElement>(`[data-flash="${field}"]`))
        .filter((element): element is HTMLElement => element != null);
    });
    flash?.cancel();
    flash = playFeedFlash(targets, { reducedMotion: props.reducedMotion });
  });

  // ----- disclosure --------------------------------------------------------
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
    const detail = detailFor(key);
    // Start the animation before flipping openKey: the re-settle effect below
    // must see the new (running) disclosure, not the old finished one.
    disclosure = detail
      ? playFeedDisclosure(detail, next !== null, { reducedMotion: props.reducedMotion })
      : undefined;
    setOpenKey(next);
  };

  // A poll can recreate the open row's DOM (changed values): re-settle its
  // detail when no disclosure animation is in flight.
  createEffect(() => {
    painted();
    const key = openKey();
    if (!key) return;
    if (disclosure && !disclosure.finished) return;
    const detail = detailFor(key);
    if (detail) settleDisclosure(detail, true);
  });

  const onToggleKeyDown = (event: KeyboardEvent, hit: PatternHitDTO) => {
    if (event.key === "Escape") {
      const open = openKey();
      if (!open) return;
      event.preventDefault();
      if (open === fullscreenDedupeKey(hit)) {
        toggle(hit);
      } else {
        // Escape closes the one open disclosure even when focus sits on a
        // different row's toggle.
        disclosure?.cancel();
        disclosure = undefined;
        const detail = detailFor(open);
        if (detail) settleDisclosure(detail, false);
        setOpenKey(null);
      }
      return;
    }
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    toggle(hit);
  };

  // A poll that changes a hit's values recreates its row DOM (new hit object)
  // and a cap drop removes the tail; either way the focused toggle unmounts
  // and focus falls to <body>. Put focus back on the same hit's new toggle
  // (or the first surviving row when that hit is gone).
  let focusedKey: string | null = null;
  const toggleFor = (key: string): HTMLElement | null => {
    for (const row of host?.querySelectorAll<HTMLElement>("[data-hit-key]") ?? []) {
      if (row.dataset.hitKey === key) {
        return row.querySelector<HTMLElement>('[role="button"]') ?? row;
      }
    }
    return null;
  };
  const firstToggle = (): HTMLElement | null => {
    const row = host?.querySelector<HTMLElement>("[data-hit-key]");
    return row ? (row.querySelector<HTMLElement>('[role="button"]') ?? row) : null;
  };
  createEffect(() => {
    painted();
    const key = focusedKey;
    if (!key) return;
    queueMicrotask(() => {
      if (focusedKey !== key || !focusWasLost()) return;
      const same = toggleFor(key);
      const target = same ?? firstToggle();
      if (!target) return;
      const nextKey = target.closest<HTMLElement>("[data-hit-key]")?.dataset.hitKey ?? null;
      if (nextKey) focusedKey = nextKey;
      focusWhenReady(() => (same?.isConnected ? same : toggleFor(key) ?? firstToggle()));
    });
  });

  onCleanup(() => {
    entrance?.cancel();
    exit?.cancel();
    flash?.cancel();
    disclosure?.cancel();
  });

  return (
    <div
      ref={(element) => (host = element)}
      data-testid="live-hits-feed"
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
          // A normal blur leaves the toggle connected; a removed row does not,
          // so keep the key only for the update-driven recreation path.
          if (focusedKey === key && source?.isConnected) focusedKey = null;
        });
      }}
      className="flex min-w-0 flex-col gap-1"
    >
      {/* Polite live region: only newly arrived hits are announced. */}
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        data-testid="live-hits-announcer"
        className="sr-only"
      >
        {announcement()}
      </div>
      <For each={painted()}>
        {(hit, index) => {
          const key = () => fullscreenDedupeKey(hit);
          const open = () => openKey() === key();
          const accent = () => directionAccent(hit.direction);
          const status = () => displayStatusForHit(hit);
          const change = () => hitChangePct(hit);
          const changeClass = () => {
            const tone = changeTextTone(change());
            return tone === "success"
              ? "text-fin-positive"
              : tone === "error"
                ? "text-fin-negative"
                : "";
          };
          return (
            <div
              data-testid="patterns-live-fallback-row"
              data-hit-key={key()}
              data-age={index()}
              data-expanded={open() ? "true" : undefined}
              className="flex min-w-0 flex-col rounded-fin border border-l-2 border-fin-border bg-fin-surface-alt"
              style={{
                "border-left-color": accent(),
                "background-color": `color-mix(in srgb, ${accent()} 8%, var(--color-fin-surface-alt))`,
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
                <DirectionGlyph direction={hit.direction} />
                <Text size="xs" c="dimmed" className="truncate">
                  {hit.pattern_name ?? hit.pattern_id}
                </Text>
                <Text size="xs" c="dimmed" className="shrink-0">
                  {formatTfLabel(hit.timeframe)}
                </Text>
                <StatusBadge
                  status={hit.status}
                  display={status()}
                  size="xs"
                  className="shrink-0"
                  data-testid={`live-hit-status-${hit.symbol}`}
                />
                <span className="ml-auto flex shrink-0 items-center gap-2 font-mono text-ui-micro tabular-nums text-fin-text-muted">
                  <span
                    data-flash="confidence"
                    data-testid={`live-hit-confidence-${hit.symbol}`}
                    title={confidenceTitle(hit.confidence)}
                    className={PATTERN_SLOT_CLASS.confidence}
                  >
                    {formatConfidence(hit.confidence)}
                  </span>
                  <span
                    data-flash="price"
                    data-testid={`live-hit-price-${hit.symbol}`}
                    className={PATTERN_SLOT_CLASS.price}
                  >
                    {formatHitPrice(hit)}
                  </span>
                  <span
                    data-flash="price"
                    data-testid={`live-hit-change-${hit.symbol}`}
                    title="Day change %"
                    className={`${PATTERN_SLOT_CLASS.change} ${changeClass()}`}
                  >
                    {formatPatternChange(change())}
                  </span>
                  <span
                    data-testid={`live-hit-age-${hit.symbol}`}
                    title={patternAgeTooltip(hit)}
                    className={PATTERN_SLOT_CLASS.age}
                  >
                    {patternAgeLabel(hit)}
                  </span>
                </span>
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
                  <DetailField label="TF" value={formatTfLabel(hit.timeframe)} testId="live-hit-detail-tf" />
                  <DetailField
                    label="Direction"
                    value={directionGlyph(hit.direction).label}
                    testId="live-hit-detail-direction"
                  />
                  <DetailField
                    label="Status"
                    value={status().label}
                    testId="live-hit-detail-status"
                  />
                  <DetailField
                    label="Confidence"
                    value={formatConfidence(hit.confidence)}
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
