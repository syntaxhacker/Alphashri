/**
 * Global notifier store (plan §3.1/§4) — one poll for the whole app.
 *
 * Plain module store over a Solid `createStore` (notificationsSlice idiom),
 * deliberately separate from the legacy surge slice so its contracts stay
 * untouched. The bell polls `unread-count` every 15 s while visible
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
import { getAccessToken } from "./auth";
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
const toastedEventIds = new Set<number>();

let timer: ReturnType<typeof setInterval> | null = null;
let pollingStarted = false;
let consumers = 0;
let unownedStarted = false;

function isHidden(): boolean {
  // Same predicate as useMarketSnapshotSolid.ts:58-63.
  return (
    typeof document !== "undefined" &&
    (document.hidden === true || document.visibilityState === "hidden")
  );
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

function mergePollPage(page: NotifierEvent[]): void {
  const knownIds = new Set(notifierStore.events.map((event) => event.id));
  const newEvents = page.filter((event) => !knownIds.has(event.id));
  const pageIds = new Set(page.map((event) => event.id));
  const retained = notifierStore.events.filter((event) => !pageIds.has(event.id));
  setNotifierStore("events", [...page, ...retained].slice(0, MAX_RETAINED_EVENTS));
  if (hasSeededEvents) {
    // Page order is newest-first; toast oldest arrival first.
    for (const event of [...newEvents].reverse()) {
      toastForNewEvent(event);
    }
  }
  hasSeededEvents = true;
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

  const request = new AbortController();
  pollController = request;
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
        mergePollPage(eventsResult.value.events);
        setNotifierStore("cursor", eventsResult.value.next_cursor);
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
    if (upToId == null) {
      setNotifierStore("unreadCount", 0);
    } else {
      setNotifierStore(
        "unreadCount",
        Math.max(0, notifierStore.unreadCount - newlyRead),
      );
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
      const knownIds = new Set(notifierStore.events.map((event) => event.id));
      const older = page.events.filter((event) => !knownIds.has(event.id));
      setNotifierStore(
        "events",
        [...notifierStore.events, ...older].slice(0, MAX_RETAINED_EVENTS),
      );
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
    return saved;
  } catch (error) {
    if (!isAbortError(error)) setNotifierStore("prefsError", errorMessage(error));
    return null;
  } finally {
    setNotifierStore("prefsLoading", false);
  }
}

function stopTimer(): void {
  if (timer === null) return;
  clearInterval(timer);
  timer = null;
}

function startTimer(): void {
  if (timer !== null || !pollingStarted) return;
  timer = setInterval(() => {
    void pollNotifierOnce();
  }, NOTIFIER_POLL_MS);
}

function onVisibilityChange(): void {
  // Pause-on-hidden with catch-up on visible (catalystStore.ts:137-144):
  // hidden clears the timer; visible polls at once, then re-arms.
  if (isHidden()) {
    stopTimer();
    return;
  }
  void pollNotifierOnce();
  startTimer();
}

/**
 * Start the 15 s bell poll (idempotent). Returns the stop function;
 * `useNotifierStore` refcounts this per owner for the common case.
 */
export function startNotifierPolling(): () => void {
  if (!pollingStarted) {
    pollingStarted = true;
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
    void pollNotifierOnce();
    startTimer();
  }
  return stopNotifierPolling;
}

export function stopNotifierPolling(): void {
  pollingStarted = false;
  stopTimer();
  if (typeof document !== "undefined") {
    document.removeEventListener("visibilitychange", onVisibilityChange);
  }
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
  hasSeededEvents = false;
  toastedEventIds.clear();
  resetNotifierApiCache();
  setNotifierStore(createInitialState());
}
