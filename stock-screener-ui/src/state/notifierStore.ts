/**
 * Global notifier store (plan §3.1/§4) — one poll for the whole app.
 *
 * Plain module store over a Solid `createStore` (notificationsSlice idiom),
 * deliberately separate from the legacy surge slice so its contracts stay
 * untouched. Transport is SSE-first (`notifierTransport.ts`) with the 15 s
 * poll as fallback and a 60 s `unread-count` tombstone while SSE is live
 * (hidden pause + catch-up and in-flight skip mirror
 * `useMarketSnapshotSolid.ts:140-182`); each poll also refreshes the newest
 * events page so high-severity arrivals can toast through the existing
 * host (`showNotification`, `src/ui/notifications.tsx:22-28`) — `.sn-*`
 * styling is never touched.
 */

import { getOwner, onCleanup } from "solid-js";
import { createStore, produce } from "solid-js/store";
import { showNotification } from "@/ui/notifications";
import { isAbortError } from "../api/apiError";
import { deepEqual } from "../utils/equality";
import { getAccessToken } from "./auth";
import { onSessionReset } from "./session";
import { getSseLeaderState, startSseLeaderElection, subscribeSseLeader } from "./sseLeader";
import {
  PollingTransport,
  SseTransport,
  type NotifierTransport,
  type NotifierTransportOpts,
  type NotifierTransportStatus,
} from "./notifierTransport";
import {
  ackAllNotifierEvents as ackAllNotifierEventsApi,
  ackNotifierEvent as ackNotifierEventApi,
  fetchNotifierEvents as fetchNotifierEventsApi,
  fetchNotifierPrefs as fetchNotifierPrefsApi,
  fetchNotifierUnreadCount as fetchNotifierUnreadCountApi,
  notifierSeverityRank,
  resetNotifierApiCache,
  saveNotifierPrefs as saveNotifierPrefsApi,
  type NotifierEvent,
  type NotifierPrefs,
} from "../api/notifier";

/** Bell poll cadence while visible (plan §3.1: 15 s, detector tick is 30 s). */
export const NOTIFIER_POLL_MS = 15_000;
/** Unread-count tombstone cadence while SSE is live (authoritative badge). */
export const NOTIFIER_TOMBSTONE_MS = 60_000;
/** Newest-events page fetched per poll / per drawer load (plan §2.4 default). */
export const NOTIFIER_EVENTS_PAGE_SIZE = 50;

const MAX_RETAINED_EVENTS = 500;
const FALLBACK_ERROR = "Failed to load notifications";

export interface NotifierState {
  /** Newest-first merged feed (poll page + cursor-paged older events). */
  events: NotifierEvent[];
  /** Authoritative unread count from the server (prefs-filtered, plan §2.4). */
  unreadCount: number;
  todayCount: number;
  /** `next_cursor` of the last events page; `null` when no older page exists. */
  cursor: string | null;
  /** True only until the first successful events load (background polls stay quiet). */
  loading: boolean;
  error: string | null;
  prefs: NotifierPrefs | null;
  prefsLoading: boolean;
  prefsError: string | null;
}

export interface NotifierStoreHandle {
  store: NotifierState;
  pollOnce: () => Promise<void>;
  ackOne: (id: number) => Promise<boolean>;
  ackAll: (upToId?: number | null) => Promise<number | null>;
  loadMore: () => Promise<boolean>;
  loadPrefs: () => Promise<NotifierPrefs | null>;
  savePrefs: (prefs: NotifierPrefs) => Promise<NotifierPrefs | null>;
  start: () => () => void;
  stop: () => void;
}

// Factory, not a shared object: `createStore` mutates the object it wraps,
// so reusing one initial object would resurrect mutated scalars on reset.
function createInitialState(): NotifierState {
  return {
    events: [],
    unreadCount: 0,
    todayCount: 0,
    cursor: null,
    loading: false,
    error: null,
    prefs: null,
    prefsLoading: false,
    prefsError: null,
  };
}

const [notifierStore, setNotifierStore] = createStore<NotifierState>(createInitialState());
export { notifierStore };

let inFlightPoll: Promise<void> | null = null;
let pollController: AbortController | null = null;
let prefsInFlight: Promise<NotifierPrefs | null> | null = null;
let loadMoreInFlight: Promise<boolean> | null = null;
let hasSeededEvents = false;
/** Mirrors `notifierStore.events` ids so SSE dedupe is O(1) instead of `.some()`. */
const eventIds = new Set<number>();
const toastedEventIds = new Set<number>();
/** Prefs are bootstrapped once per store lifetime (see `pollNotifierOnce`). */
let prefsBootstrapped = false;

let pollingStarted = false;
let consumers = 0;
let unownedStarted = false;

// Transport manager state (SSE first, polling fallback; see notifierTransport).
let activeTransport: NotifierTransport | null = null;
let transportMode: "none" | "sse" | "polling" = "none";
let streamCursor: string | null = null;
let sseLive = false;
let tombstoneTimer: ReturnType<typeof setInterval> | null = null;
let tombstoneInFlight: Promise<void> | null = null;
let tombstoneController: AbortController | null = null;
let lastPollStartedAt = 0;
let leaderStop: (() => void) | null = null;
let leaderUnsubscribe: (() => void) | null = null;
/** Once SSE falls back (404/exhausted retries) only polling runs until restart. */
let sseFallbackLocked = false;

function isHidden(): boolean {
  // Same predicate as useMarketSnapshotSolid.ts:58-63.
  return (
    typeof document !== "undefined" &&
    (document.hidden === true || document.visibilityState === "hidden")
  );
}

function isVisibleLeader(): boolean {
  if (isHidden()) return false;
  const leader = getSseLeaderState();
  return leader.isLeader && leader.visible;
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message ? error.message : FALLBACK_ERROR;
}

function boundedUnread(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;
}

function abortInFlightPoll(): void {
  const current = pollController;
  pollController = null;
  inFlightPoll = null;
  current?.abort();
}

/**
 * Toast bridge: only `severity >= high` (plan §3.1/§6.12), only when the
 * type pref allows it, and only for events first seen after the seeding
 * poll — the login backlog badges in the bell instead of spamming toasts.
 * The id is burned before firing (surgeNotifications.tsx:126-129 precedent)
 * so a toast failure can never re-toast on the next poll.
 */
function toastForNewEvent(event: NotifierEvent): void {
  if (event.read) return;
  if (notifierSeverityRank(event.severity) < notifierSeverityRank("high")) return;
  const pref = notifierStore.prefs?.types[event.event_type];
  if (pref !== undefined) {
    if (pref.enabled === false || pref.toast === false) return;
    if (notifierSeverityRank(event.severity) < notifierSeverityRank(pref.min_severity)) return;
  }
  if (toastedEventIds.has(event.id)) return;
  toastedEventIds.add(event.id);
  try {
    showNotification({
      message: event.body ? `${event.title} — ${event.body}` : event.title,
      color: event.severity === "critical" ? "error" : "warning",
      autoClose: 8000,
    });
  } catch (error) {
    console.warn(
      `[notifierStore] toast failed for event ${event.id}; continuing with the poll`,
      error,
    );
  }
}

/**
 * Rebuild the id mirror and drop toast-dedupe ids for events that fell out of
 * the retained window. Without the prune `toastedEventIds` grows for the whole
 * session even though `eventIds`/`events` are capped at `MAX_RETAINED_EVENTS`.
 */
function rebuildEventIds(nextEvents: NotifierEvent[]): void {
  eventIds.clear();
  for (const event of nextEvents) eventIds.add(event.id);
  for (const id of toastedEventIds) {
    if (!eventIds.has(id)) toastedEventIds.delete(id);
  }
}

function mergePollPage(page: NotifierEvent[]): void {
  const newEvents = page.filter((event) => !eventIds.has(event.id));
  const pageIds = new Set(page.map((event) => event.id));
  const retained = notifierStore.events.filter((event) => !pageIds.has(event.id));
  const nextEvents = [...page, ...retained].slice(0, MAX_RETAINED_EVENTS);
  // The poll re-delivers the newest page every 15s (and the tombstone path can
  // race it); when the merged feed is content-equal, replacing the array would
  // wake every events subscriber (drawer grouping, badge memos, For lists) for
  // nothing. Keeping the old array also keeps row identities stable.
  if (!deepEqual(nextEvents, notifierStore.events)) setNotifierStore("events", nextEvents);
  rebuildEventIds(nextEvents);
  if (hasSeededEvents) {
    // Page order is newest-first; toast oldest arrival first.
    for (const event of [...newEvents].reverse()) {
      toastForNewEvent(event);
    }
  }
  hasSeededEvents = true;
}

/**
 * Cursor for the next page after a poll merge. A poll always fetches the
 * newest slice, so adopting its `next_cursor` unconditionally would rewind a
 * deeper cursor the drawer already paged to — the next "Show more" then
 * re-fetches rows that are already loaded (and, with a poll every 15 s,
 * can never get past them). Keep the deeper cursor; adopt the page's only
 * when the page reaches as deep as the retained feed, or when the server
 * declares the end of history. Runs after the merge, so `events` holds the
 * retained older rows too.
 */
function pollPageCursor(page: readonly NotifierEvent[], pageCursor: string | null): string | null {
  if (page.length === 0) return notifierStore.cursor;
  if (pageCursor === null) return null;
  const pageOldest = page.reduce((oldest, event) => Math.min(oldest, event.id), Number.MAX_SAFE_INTEGER);
  const storeOldest = notifierStore.events.reduce(
    (oldest, event) => Math.min(oldest, event.id),
    Number.MAX_SAFE_INTEGER,
  );
  return storeOldest >= pageOldest ? pageCursor : notifierStore.cursor;
}

/**
 * One bell poll: newest events page + authoritative unread count.
 * Returns the in-flight promise when a poll is already running (the
 * still-running tick is skipped, useMarketSnapshotSolid.ts:158-163) and
 * resolves without fetching while the tab is hidden or unauthenticated.
 */
export function pollNotifierOnce(): Promise<void> {
  if (inFlightPoll !== null) return inFlightPoll;
  if (isHidden()) return Promise.resolve();
  // Token-less shells (preview/story/unit mounts of AppLayout with no
  // access token in storage) must not spend notifications requests that
  // can only 401: checked per attempt so the next tick after a token
  // appears polls normally, no re-arm needed.
  if (!getAccessToken()) return Promise.resolve();

  // Toast gating reads `prefs`, but prefs are otherwise lazy (first
  // gear-open): a saved `toast: false` would be ignored for the whole
  // session. Bootstrap them with the first authenticated poll instead —
  // one attempt, no retry loop; the gear-open path still covers failures.
  if (!prefsBootstrapped) {
    prefsBootstrapped = true;
    void loadNotifierPrefs();
  }

  const request = new AbortController();
  pollController = request;
  lastPollStartedAt = Date.now();
  if (!hasSeededEvents && notifierStore.events.length === 0) {
    setNotifierStore("loading", true);
  }

  const task = (async () => {
    try {
      const [eventsResult, unreadResult] = await Promise.allSettled([
        fetchNotifierEventsApi({ limit: NOTIFIER_EVENTS_PAGE_SIZE }, request.signal),
        fetchNotifierUnreadCountApi(request.signal),
      ]);
      // Aborted/reset while in flight: a late response must not publish
      // over the newer state (abort/stale guard, plan §3.1).
      if (request.signal.aborted || pollController !== request) return;

      let firstError: unknown = null;
      if (eventsResult.status === "fulfilled") {
        const page = eventsResult.value.events;
        mergePollPage(page);
        setNotifierStore("cursor", pollPageCursor(page, eventsResult.value.next_cursor));
      } else {
        firstError = eventsResult.reason;
      }

      if (unreadResult.status === "fulfilled") {
        setNotifierStore("unreadCount", boundedUnread(unreadResult.value.unread));
        setNotifierStore("todayCount", boundedUnread(unreadResult.value.today_count));
      } else {
        firstError ??= unreadResult.reason;
        if (eventsResult.status === "fulfilled") {
          setNotifierStore("unreadCount", boundedUnread(eventsResult.value.unread_count));
        }
      }

      setNotifierStore(
        "error",
        firstError !== null && !isAbortError(firstError) ? errorMessage(firstError) : null,
      );
    } catch (error) {
      if (pollController === request && !isAbortError(error)) {
        setNotifierStore("error", errorMessage(error));
      }
    } finally {
      if (pollController === request) {
        pollController = null;
        setNotifierStore("loading", false);
      }
    }
  })();

  inFlightPoll = task;
  void task.finally(() => {
    if (inFlightPoll === task) inFlightPoll = null;
  });
  return task;
}

/** Ack one event; local state moves only on the server's confirmation. */
export async function ackNotifierEvent(id: number): Promise<boolean> {
  try {
    const result = await ackNotifierEventApi(id);
    let wasUnread = false;
    setNotifierStore(
      produce((state) => {
        const event = state.events.find((candidate) => candidate.id === id);
        if (event !== undefined) {
          wasUnread = !event.read;
          event.read = true;
          if (result.read_at !== null) event.read_at = result.read_at;
        }
      }),
    );
    if (wasUnread) {
      setNotifierStore("unreadCount", Math.max(0, notifierStore.unreadCount - 1));
    }
    setNotifierStore("error", null);
    return true;
  } catch (error) {
    if (!isAbortError(error)) setNotifierStore("error", errorMessage(error));
    return false;
  }
}

/**
 * Ack all visible events (optionally only those `<= upToId`). Returns the
 * server's acked count, or `null` when the write failed.
 */
export async function ackAllNotifierEvents(
  upToId?: number | null,
): Promise<number | null> {
  try {
    const result = await ackAllNotifierEventsApi(upToId ?? null);
    let newlyRead = 0;
    setNotifierStore(
      produce((state) => {
        for (const event of state.events) {
          if (!event.read && (upToId == null || event.id <= upToId)) {
            event.read = true;
            newlyRead += 1;
          }
        }
      }),
    );
    // Local rows can be fewer than the server backlog, so the decrement
    // alone leaves a stale badge; adopt the server count immediately.
    try {
      const unread = await fetchNotifierUnreadCountApi();
      setNotifierStore("unreadCount", boundedUnread(unread.unread));
      setNotifierStore("todayCount", boundedUnread(unread.today_count));
    } catch {
      if (upToId == null) {
        setNotifierStore("unreadCount", 0);
      } else {
        setNotifierStore(
          "unreadCount",
          Math.max(0, notifierStore.unreadCount - newlyRead),
        );
      }
    }
    setNotifierStore("error", null);
    return result.acked;
  } catch (error) {
    if (!isAbortError(error)) setNotifierStore("error", errorMessage(error));
    return null;
  }
}

/** Fetch the next older cursor page and append it (no toasts for history). */
export function loadMoreNotifierEvents(): Promise<boolean> {
  if (loadMoreInFlight !== null) return loadMoreInFlight;
  const cursor = notifierStore.cursor;
  if (cursor === null) return Promise.resolve(false);

  setNotifierStore("loading", true);
  const task = (async () => {
    try {
      const page = await fetchNotifierEventsApi({
        cursor,
        limit: NOTIFIER_EVENTS_PAGE_SIZE,
      });
      const older = page.events.filter((event) => !eventIds.has(event.id));
      const nextEvents = [...notifierStore.events, ...older].slice(0, MAX_RETAINED_EVENTS);
      setNotifierStore("events", nextEvents);
      rebuildEventIds(nextEvents);
      setNotifierStore("cursor", page.next_cursor);
      setNotifierStore("unreadCount", boundedUnread(page.unread_count));
      setNotifierStore("error", null);
      return true;
    } catch (error) {
      if (!isAbortError(error)) setNotifierStore("error", errorMessage(error));
      return false;
    } finally {
      setNotifierStore("loading", false);
    }
  })();

  loadMoreInFlight = task;
  void task.finally(() => {
    if (loadMoreInFlight === task) loadMoreInFlight = null;
  });
  return task;
}

/** Load merged prefs once; concurrent callers share the in-flight read. */
export function loadNotifierPrefs(): Promise<NotifierPrefs | null> {
  if (prefsInFlight !== null) return prefsInFlight;
  setNotifierStore("prefsLoading", true);
  setNotifierStore("prefsError", null);
  const task = (async () => {
    try {
      const prefs = await fetchNotifierPrefsApi();
      setNotifierStore("prefs", prefs);
      return prefs;
    } catch (error) {
      if (!isAbortError(error)) setNotifierStore("prefsError", errorMessage(error));
      return null;
    } finally {
      setNotifierStore("prefsLoading", false);
    }
  })();
  prefsInFlight = task;
  void task.finally(() => {
    if (prefsInFlight === task) prefsInFlight = null;
  });
  return task;
}

/**
 * Save prefs, adopt the server's stored copy, then refresh the badge count
 * (prefs filter `unread-count`, plan §4.3). A failed count refresh never
 * masks a successful save.
 */
export async function saveNotifierPrefs(
  prefs: NotifierPrefs,
): Promise<NotifierPrefs | null> {
  setNotifierStore("prefsLoading", true);
  setNotifierStore("prefsError", null);
  try {
    const saved = await saveNotifierPrefsApi(prefs);
    setNotifierStore("prefs", saved);
    try {
      const unread = await fetchNotifierUnreadCountApi();
      setNotifierStore("unreadCount", boundedUnread(unread.unread));
      setNotifierStore("todayCount", boundedUnread(unread.today_count));
    } catch {
      // The save landed; the next poll reconciles the badge.
    }
    // Server snapshots prefs per connection; restart a live stream so the
    // new prefs apply to pushed frames without waiting for a reconnect.
    if (transportMode === "sse") restartSseTransport();
    return saved;
  } catch (error) {
    if (!isAbortError(error)) setNotifierStore("prefsError", errorMessage(error));
    return null;
  } finally {
    setNotifierStore("prefsLoading", false);
  }
}

/**
 * Merge one SSE frame without rebuilding the feed. New events are prepended and
 * the oldest tail row trimmed in place; a replay of a known id updates/reorders
 * only that one row. `eventIds` keeps dedupe O(1) per frame.
 */
function mergeStreamEvent(event: NotifierEvent, frameCursor?: string | null): void {
  const known = eventIds.has(event.id);
  if (!known) {
    setNotifierStore(
      produce((state) => {
        state.events.unshift(event);
        if (state.events.length > MAX_RETAINED_EVENTS) {
          const evicted = state.events.splice(MAX_RETAINED_EVENTS);
          for (const old of evicted) eventIds.delete(old.id);
        }
      }),
    );
    eventIds.add(event.id);
    if (hasSeededEvents) toastForNewEvent(event);
  } else if (notifierStore.events[0]?.id === event.id) {
    setNotifierStore(produce((state) => {
      state.events[0] = event;
    }));
  } else {
    setNotifierStore(
      produce((state) => {
        const index = state.events.findIndex((candidate) => candidate.id === event.id);
        if (index > 0) {
          state.events.splice(index, 1);
          state.events.unshift(event);
        }
      }),
    );
  }
  hasSeededEvents = true;
  // Optimistic badge only; the tombstone unread-count stays authoritative.
  if (!known && !event.read) {
    setNotifierStore("unreadCount", boundedUnread(notifierStore.unreadCount + 1));
  }
  if (frameCursor) streamCursor = frameCursor;
}

/** Tombstone tick / visibility catch-up: authoritative unread count only. */
function pollUnreadCountOnly(): Promise<void> {
  if (tombstoneInFlight !== null) return tombstoneInFlight;
  if (isHidden()) return Promise.resolve();
  const request = new AbortController();
  tombstoneController = request;
  const task = (async () => {
    try {
      const unread = await fetchNotifierUnreadCountApi(request.signal);
      if (request.signal.aborted) return;
      setNotifierStore("unreadCount", boundedUnread(unread.unread));
      setNotifierStore("todayCount", boundedUnread(unread.today_count));
    } catch {
      // Background reconciliation: the next tick retries silently.
    } finally {
      if (tombstoneController === request) tombstoneController = null;
    }
  })();
  tombstoneInFlight = task;
  void task.finally(() => {
    if (tombstoneInFlight === task) tombstoneInFlight = null;
  });
  return task;
}

function stopTombstone(): void {
  if (tombstoneTimer === null) return;
  clearInterval(tombstoneTimer);
  tombstoneTimer = null;
}

function startTombstone(): void {
  if (tombstoneTimer !== null || !pollingStarted || transportMode !== "sse") return;
  tombstoneTimer = setInterval(() => {
    void pollUnreadCountOnly();
  }, NOTIFIER_TOMBSTONE_MS);
}

function handleTransportStatus(
  transport: NotifierTransport,
  status: NotifierTransportStatus,
): void {
  if (activeTransport !== transport) return;
  if (status === "fallback" && transportMode === "sse") {
    sseFallbackLocked = true;
    startPollingTransport();
  }
}

function transportOptsFor(transport: NotifierTransport): NotifierTransportOpts {
  return {
    cursor: streamCursor,
    onEvent: (evt, frameCursor) => mergeStreamEvent(evt, frameCursor),
    onConnected: (cursor) => {
      if (activeTransport !== transport) return;
      if (cursor) streamCursor = cursor;
      sseLive = true;
      startTombstone();
    },
    onResyncNeeded: () => {
      if (activeTransport !== transport) return;
      // Catch up from the newest page; the transport reconnects itself
      // from its last frame cursor and replay dedupes against this merge.
      void pollNotifierOnce();
    },
    onStatus: (status) => handleTransportStatus(transport, status),
  };
}

function startSseTransport(): void {
  stopTombstone();
  sseLive = false;
  transportMode = "sse";
  const transport = new SseTransport({ pollOnce: () => pollNotifierOnce() });
  activeTransport = transport;
  transport.start(transportOptsFor(transport));
}

function stopActiveTransport(): void {
  const transport = activeTransport;
  // Clear first so the outgoing transport's "stopped" status is ignored.
  activeTransport = null;
  transportMode = "none";
  sseLive = false;
  transport?.stop();
}

function restartSseTransport(): void {
  stopActiveTransport();
  startSseTransport();
}

function startPollingTransport(): void {
  const outgoing = activeTransport;
  activeTransport = null;
  transportMode = "polling";
  sseLive = false;
  stopTombstone();
  const transport = new PollingTransport({
    pollOnce: () => pollNotifierOnce(),
    intervalMs: NOTIFIER_POLL_MS,
    isHidden,
  });
  activeTransport = transport;
  outgoing?.stop();
  transport.start(transportOptsFor(transport));
  // Catch up unless a poll seeded moments ago (the immediate-404 path).
  if (Date.now() - lastPollStartedAt >= 5_000) {
    void pollNotifierOnce();
  }
}

function reconcileNotifierTransport(): void {
  if (!pollingStarted) return;
  const shouldUseSse = !sseFallbackLocked && isVisibleLeader();
  if (shouldUseSse) {
    if (transportMode === "sse") return;
    stopActiveTransport();
    startSseTransport();
    return;
  }
  if (transportMode === "polling") return;
  startPollingTransport();
}

function onVisibilityChange(): void {
  // Visibility changes also drive sseLeader (hidden releases leadership,
  // visible re-elects), so reconcile before deciding the catch-up action.
  reconcileNotifierTransport();
  if (isHidden()) {
    stopTombstone();
    return;
  }
  if (transportMode === "polling") {
    void pollNotifierOnce();
  } else if (transportMode === "sse") {
    void pollUnreadCountOnly();
    if (sseLive) startTombstone();
  } else {
    void pollNotifierOnce();
  }
}

/**
 * Start the notifier transport (idempotent): seed poll first, then SSE when
 * this tab is the visible leader, otherwise polling; polling also takes over
 * if SSE is gated off or exhausts its reconnects.
 * Returns the stop function; `useNotifierStore` refcounts this per owner.
 */
export function startNotifierPolling(): () => void {
  if (!pollingStarted) {
    pollingStarted = true;
    sseFallbackLocked = false;
    leaderStop = startSseLeaderElection();
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
    leaderUnsubscribe = subscribeSseLeader(() => {
      reconcileNotifierTransport();
    });
    void pollNotifierOnce();
    reconcileNotifierTransport();
  }
  return stopNotifierPolling;
}

export function stopNotifierPolling(): void {
  pollingStarted = false;
  sseFallbackLocked = false;
  leaderUnsubscribe?.();
  leaderUnsubscribe = null;
  leaderStop?.();
  leaderStop = null;
  stopTombstone();
  if (typeof document !== "undefined") {
    document.removeEventListener("visibilitychange", onVisibilityChange);
  }
  stopActiveTransport();
  streamCursor = null;
  tombstoneController?.abort();
  tombstoneController = null;
  tombstoneInFlight = null;
  abortInFlightPoll();
}

const HANDLE: NotifierStoreHandle = {
  store: notifierStore,
  pollOnce: pollNotifierOnce,
  ackOne: ackNotifierEvent,
  ackAll: ackAllNotifierEvents,
  loadMore: loadMoreNotifierEvents,
  loadPrefs: loadNotifierPrefs,
  savePrefs: saveNotifierPrefs,
  start: startNotifierPolling,
  stop: stopNotifierPolling,
};

/**
 * Consumer entry point (catalystStore idiom): first owner starts the poll,
 * last unmount stops it; non-component callers start exactly once.
 */
export function useNotifierStore(): NotifierStoreHandle {
  if (getOwner()) {
    consumers += 1;
    if (consumers === 1) startNotifierPolling();
    onCleanup(() => {
      consumers = Math.max(0, consumers - 1);
      if (consumers === 0) stopNotifierPolling();
    });
  } else if (!unownedStarted) {
    unownedStarted = true;
    consumers += 1;
    startNotifierPolling();
  }
  return HANDLE;
}

/** Test-only teardown, matching the store's `__resetX` convention. */
export function __resetNotifierStore(): void {
  stopNotifierPolling();
  consumers = 0;
  unownedStarted = false;
  prefsInFlight = null;
  loadMoreInFlight = null;
  lastPollStartedAt = 0;
  hasSeededEvents = false;
  prefsBootstrapped = false;
  toastedEventIds.clear();
  eventIds.clear();
  resetNotifierApiCache();
  setNotifierStore(createInitialState());
}

onSessionReset(__resetNotifierStore);
