/**
 * Shared entrance motion for streaming hit feeds (Anime.js).
 *
 * One timeline per batch, never per row and never per render: a batch of new
 * hits is animated by a single `createTimeline().add(targets, …)` call with a
 * stagger, so a poll that appends 20 hits still costs one animation. The
 * returned handle lets the owning component cancel the timeline on cleanup
 * (unmount or the next batch) and settle every row at its final paint, so a
 * cancelled batch can never leave a row stuck at opacity 0.
 *
 * Reduced motion is honoured before any style is hidden: the rows jump
 * straight to their final opacity with no transform and no timeline.
 */
import { createTimeline, spring, stagger } from "animejs";

/** Rows animated per batch; older overflow rows land instantly. */
export const FEED_ENTRANCE_MAX_ROWS = 16;
export const FEED_ENTRANCE_DURATION_MS = 460;
export const FEED_ENTRANCE_STAGGER_MS = 45;
export const FEED_ENTRANCE_OFFSET_Y = 8;
export const FEED_ENTRANCE_SCALE_FROM = 0.96;

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

/**
 * Mirrors the check the other motion surfaces use (`useValueFlash`,
 * `PatternMiniChart`). A missing `matchMedia` (SSR, jsdom without a stub)
 * means "no preference" rather than "reduce": animation stays on.
 */
export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return false;
  try {
    return window.matchMedia(REDUCED_MOTION_QUERY).matches;
  } catch {
    return false;
  }
}

export interface FeedEntranceOptions {
  /** Override the media query (tests, storybook, forced-motion hosts). */
  reducedMotion?: boolean;
  /** Cap on rows animated by this batch; the rest settle instantly. */
  maxRows?: number;
  duration?: number;
  staggerMs?: number;
  /** Final opacity per animated row (older feed rows settle dimmer). */
  finalOpacity?: (index: number) => number;
  onComplete?: () => void;
}

export interface FeedEntranceHandle {
  readonly finished: boolean;
  /** Cancel the batch and settle every row at its final paint. */
  cancel(): void;
}

/**
 * Animate one row's detail disclosure open or closed with a height/fade
 * transition. `element` is the always-mounted detail wrapper: its content
 * height is measured at play time, so a long pattern name is not clipped.
 * One handle per toggle; the caller cancels the previous one first.
 */
export const FEED_DISCLOSURE_DURATION_MS = 240;
export const FEED_DISCLOSURE_OFFSET_Y = 4;

export interface FeedDisclosureOptions {
  reducedMotion?: boolean;
  duration?: number;
  onComplete?: () => void;
}

export interface FeedDisclosureHandle {
  readonly finished: boolean;
  cancel(): void;
}

/** Final paint for a disclosure wrapper. */
export function settleDisclosure(element: HTMLElement, expanded: boolean): void {
  element.style.height = expanded ? "auto" : "0px";
  element.style.opacity = expanded ? "1" : "0";
  element.style.transform = "";
  element.style.overflow = "hidden";
}

export function playFeedDisclosure(
  element: HTMLElement,
  expanded: boolean,
  options: FeedDisclosureOptions = {},
): FeedDisclosureHandle {
  if (options.reducedMotion ?? prefersReducedMotion()) {
    settleDisclosure(element, expanded);
    options.onComplete?.();
    return { finished: true, cancel() {} };
  }

  element.style.overflow = "hidden";
  // Collapsing from `auto` needs a concrete start height; expanding starts at
  // the current (0px) height and grows to the measured content height.
  const contentHeight = element.scrollHeight;
  if (!expanded) element.style.height = `${contentHeight}px`;
  const targetHeight = expanded ? contentHeight : 0;

  let finished = false;
  const timeline = createTimeline({
    id: "feed-disclosure",
    onComplete: () => {
      finished = true;
      settleDisclosure(element, expanded);
      options.onComplete?.();
    },
  });
  timeline.add(element, {
    height: targetHeight,
    opacity: expanded ? 1 : 0,
    translateY: expanded ? 0 : -FEED_DISCLOSURE_OFFSET_Y,
    duration: options.duration ?? FEED_DISCLOSURE_DURATION_MS,
    ease: "outCubic",
  });

  return {
    get finished() {
      return finished;
    },
    cancel() {
      timeline.cancel();
      settleDisclosure(element, expanded);
    },
  };
}

export const FEED_EXIT_DURATION_MS = 220;
export const FEED_EXIT_STAGGER_MS = 20;
export const FEED_EXIT_OFFSET_Y = -4;
export const FEED_EXIT_SCALE_TO = 0.98;

export interface FeedExitOptions {
  reducedMotion?: boolean;
  duration?: number;
  onComplete?: () => void;
}

/**
 * Collapse + fade rows that are leaving the feed. One timeline for the whole
 * exit batch (staggered), so a cap drop is a single animation and the rows
 * below move up as the height shrinks instead of jumping after removal.
 * `onComplete` runs after the rows are settled hidden; the caller removes
 * them from its rendered list there.
 */
export function playFeedExit(
  elements: readonly HTMLElement[],
  options: FeedExitOptions = {},
): FeedEntranceHandle {
  const targets = [...elements];
  const settle = (element: HTMLElement) => {
    element.style.height = "0px";
    element.style.opacity = "0";
    element.style.transform = "";
    element.style.overflow = "hidden";
  };

  if (targets.length === 0 || (options.reducedMotion ?? prefersReducedMotion())) {
    targets.forEach(settle);
    options.onComplete?.();
    return { finished: true, cancel() {} };
  }

  for (const element of targets) {
    element.style.overflow = "hidden";
    // Pin the real row height first: collapsing from `auto` would jump.
    element.style.height = `${element.offsetHeight}px`;
  }

  let finished = false;
  const timeline = createTimeline({
    id: "feed-exit",
    onComplete: () => {
      finished = true;
      targets.forEach(settle);
      options.onComplete?.();
    },
  });
  timeline.add(targets, {
    height: 0,
    opacity: 0,
    translateY: FEED_EXIT_OFFSET_Y,
    scale: FEED_EXIT_SCALE_TO,
    duration: options.duration ?? FEED_EXIT_DURATION_MS,
    delay: stagger(FEED_EXIT_STAGGER_MS),
    ease: "inCubic",
  });

  return {
    get finished() {
      return finished;
    },
    cancel() {
      timeline.cancel();
      targets.forEach(settle);
    },
  };
}

export const FEED_FLASH_DURATION_MS = 480;

export interface FeedFlashOptions {
  reducedMotion?: boolean;
}

/**
 * Brief opacity dip on a changed value cell (one timeline per update batch,
 * two steps: down then back). Never replays the row entrance.
 */
export function playFeedFlash(
  elements: readonly HTMLElement[],
  options: FeedFlashOptions = {},
): FeedEntranceHandle {
  const targets = [...elements];
  const clear = (element: HTMLElement) => {
    element.style.opacity = "";
  };
  if (targets.length === 0 || (options.reducedMotion ?? prefersReducedMotion())) {
    targets.forEach(clear);
    return { finished: true, cancel() {} };
  }

  let finished = false;
  const timeline = createTimeline({
    id: "feed-flash",
    onComplete: () => {
      finished = true;
      targets.forEach(clear);
    },
  });
  timeline.add(targets, { opacity: 0.35, duration: 90, ease: "outQuad" });
  timeline.add(targets, {
    opacity: 1,
    duration: Math.max(1, FEED_FLASH_DURATION_MS - 90),
    ease: "outQuad",
  });

  return {
    get finished() {
      return finished;
    },
    cancel() {
      timeline.cancel();
      targets.forEach(clear);
    },
  };
}

/** Final paint for one row: visible at `opacity`, no transform. */
export function settleRow(element: HTMLElement, opacity = 1): void {
  element.style.opacity = String(opacity);
  element.style.transform = "";
}

/**
 * Play one staggered spring entrance for `elements`.
 *
 * The caller owns initial markup; this helper only writes inline
 * opacity/transform, so it composes with a row's static accent styling.
 */
export function playFeedEntrance(
  elements: readonly HTMLElement[],
  options: FeedEntranceOptions = {},
): FeedEntranceHandle {
  const finalOpacity = options.finalOpacity ?? (() => 1);
  const maxRows = Math.max(0, options.maxRows ?? FEED_ENTRANCE_MAX_ROWS);
  const animated = elements.slice(0, maxRows);
  // Overflow rows are outside the batch budget: land them immediately instead
  // of letting the timeline grow with the feed.
  elements.slice(maxRows).forEach((element, index) => {
    settleRow(element, finalOpacity(maxRows + index));
  });

  if (animated.length === 0 || (options.reducedMotion ?? prefersReducedMotion())) {
    animated.forEach((element, index) => settleRow(element, finalOpacity(index)));
    options.onComplete?.();
    return { finished: true, cancel() {} };
  }

  for (const element of animated) {
    element.style.opacity = "0";
    element.style.transform = `translateY(${FEED_ENTRANCE_OFFSET_Y}px) scale(${FEED_ENTRANCE_SCALE_FROM})`;
  }

  let finished = false;
  const timeline = createTimeline({
    id: "feed-entrance",
    onComplete: () => {
      finished = true;
      options.onComplete?.();
    },
  });
  timeline.add(animated, {
    opacity: (_target: unknown, index?: number) => finalOpacity(index ?? 0),
    translateY: 0,
    scale: 1,
    duration: options.duration ?? FEED_ENTRANCE_DURATION_MS,
    delay: stagger(options.staggerMs ?? FEED_ENTRANCE_STAGGER_MS),
    // Spring rather than a fixed curve: the slight overshoot is what makes the
    // entrance read as "lively" without moving the row far enough to jitter.
    ease: spring({ stiffness: 170, damping: 16, mass: 1 }),
  });

  return {
    get finished() {
      return finished;
    },
    cancel() {
      timeline.cancel();
      animated.forEach((element, index) => settleRow(element, finalOpacity(index)));
    },
  };
}
