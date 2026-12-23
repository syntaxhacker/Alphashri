/**
 * Session lifecycle shared by the two auth surfaces: the `AuthProvider`
 * context and the legacy `state/auth` store used by `fetchWithAuth`.
 *
 * Keeping the storage keys here means a rename can never leave one of them
 * behind on logout, and the reset registry lets each store drop its own
 * per-user memory without the auth gate importing half the app.
 */

export const AUTH_TOKEN_KEY = "alphashri_token";
export const AUTH_REFRESH_TOKEN_KEY = "alphashri_refresh_token";
export const AUTH_USER_KEY = "alphashri_user";
export const AUTH_RETURN_TO_KEY = "alphashri_auth_return_to";

/** Fired on `window` when the session is gone (logout, revoked/expired refresh). */
export const SESSION_ENDED_EVENT = "alphashri:session-ended";

type SessionResetListener = () => void;

const resetListeners = new Set<SessionResetListener>();

/**
 * Register in-memory per-user state to drop when the session ends. Stores
 * register themselves at module scope: a module that never loaded holds no
 * state, so it has nothing to register.
 */
export function onSessionReset(listener: SessionResetListener): () => void {
  resetListeners.add(listener);
  return () => {
    resetListeners.delete(listener);
  };
}

export function broadcastSessionReset(): void {
  for (const listener of resetListeners) {
    try {
      listener();
    } catch {
      // One stale store must not keep the rest of the previous user's data alive.
    }
  }
}

/**
 * Persisted per-user data that must not greet the next account on a shared
 * machine. Exact keys and prefixes only: device preferences (theme, density,
 * layouts, ticker visibility) deliberately survive.
 */
const USER_SCOPED_KEYS = [
  "options.workspace.v1",
  "options.workspace.migrated.v1",
  "options-simulator-saved-v1",
  "premium-paper-setups",
  "premium-paper-trades",
  "news_read_ids",
  "news_last_seen_id",
  "alphashri.patternPresets",
  "alphashri.patternWatchDismissed",
];
const USER_SCOPED_PREFIXES = [
  "options.legs.v1.",
  "premium-lesson-",
  "alphashri_surge_seen:",
  "alphashri_notifier_hidden:",
];

export function clearUserScopedStorage(): void {
  if (typeof localStorage === "undefined") return;
  try {
    for (const key of USER_SCOPED_KEYS) localStorage.removeItem(key);
    for (const prefix of USER_SCOPED_PREFIXES) {
      const keys: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (key?.startsWith(prefix)) keys.push(key);
      }
      for (const key of keys) localStorage.removeItem(key);
    }
  } catch {
    // Storage blocked: the rest of the session teardown still runs.
  }
}
