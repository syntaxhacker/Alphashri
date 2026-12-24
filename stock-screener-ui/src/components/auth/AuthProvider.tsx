import {
  createContext,
  createEffect,
  createSignal,
  onCleanup,
  onMount,
  useContext,
  type JSX,
} from "solid-js";
import { Box } from "@/ui";

import { apiErrorFromResponse } from "@/api/apiError";
import { API_BASE } from "@/api/config";
import {
  endSession,
  fetchWithAuth,
  getAccessToken,
  getRefreshToken,
  getStoredUser,
  setStoredUser,
  setTokens,
  type User,
} from "@/state/auth";
import {
  AUTH_RETURN_TO_KEY,
  AUTH_TOKEN_KEY,
  SESSION_ENDED_EVENT,
  broadcastSessionReset,
} from "@/state/session";

export type { User };

// In-memory mirror so the return path survives when sessionStorage is
// unavailable (storage disabled, private modes, SSR).
let memoryReturnTo: string | null = null;

function currentUrl(): string {
  if (typeof window === "undefined") return "";
  return `${window.location.pathname}${window.location.search}${window.location.hash}`;
}

/**
 * Only same-origin app paths are valid post-login destinations. `//evil.com`,
 * `/\evil.com` and `https://evil.com` would all turn the login redirect into
 * an open redirect, so they are rejected rather than normalised.
 */
export function sanitizeReturnTo(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length === 0) return null;
  if (!raw.startsWith("/") || raw.startsWith("//") || raw.includes("\\")) return null;
  // Scheme-looking values (`/http://…`, `javascript:…`) are not paths.
  if (/^\/?[a-z][a-z0-9+.-]*:/i.test(raw)) return null;
  if (typeof window === "undefined") return raw;
  try {
    const url = new URL(raw, window.location.origin);
    if (url.origin !== window.location.origin) return null;
    return `${url.pathname}${url.search}${url.hash}`;
  } catch {
    return null;
  }
}

/** Remember the page the auth gate interrupted so login can return to it. */
export function rememberReturnTo(target: string = currentUrl()): void {
  const safe = sanitizeReturnTo(target);
  // "/" is the app root and already redirects to the default /screener page, so
  // a fresh visit there drops any stale deep link from an earlier page load.
  if (!safe || safe === "/") {
    clearReturnTo();
    return;
  }
  memoryReturnTo = safe;
  try {
    window.sessionStorage.setItem(AUTH_RETURN_TO_KEY, safe);
  } catch {
    // The in-memory copy is enough for this tab.
  }
}

/** Read and clear the remembered destination (single use). */
export function takeReturnTo(): string | null {
  let raw = memoryReturnTo;
  try {
    raw = window.sessionStorage.getItem(AUTH_RETURN_TO_KEY) ?? raw;
    window.sessionStorage.removeItem(AUTH_RETURN_TO_KEY);
  } catch {
    // Fall back to the in-memory copy.
  }
  memoryReturnTo = null;
  return sanitizeReturnTo(raw);
}

/**
 * Point the address bar back at the gated page. The router mounts after login
 * and reads window.location, so replacing the URL here is what makes it land
 * on the original deep link instead of the default route.
 */
export function restoreReturnTo(): string | null {
  const target = takeReturnTo();
  if (!target || typeof window === "undefined") return null;
  if (target !== currentUrl()) {
    window.history.replaceState(window.history.state, "", target);
  }
  return target;
}

export function clearReturnTo(): void {
  memoryReturnTo = null;
  try {
    window.sessionStorage.removeItem(AUTH_RETURN_TO_KEY);
  } catch {
    // Nothing to clear.
  }
}

interface AuthContextType {
  user: User | null;
  isAuthenticated: boolean;
  loading: boolean;
  error: string | null;
  /** Retry-After carried by the last 429 (login/register throttle), else null. */
  retryAfterMs: number | null;
  login: (email: string, password: string) => Promise<{ success: boolean; error?: string }>;
  register: (
    email: string,
    password: string,
    displayName?: string,
  ) => Promise<{ success: boolean; error?: string }>;
  logout: () => Promise<void>;
  getAccessToken: () => string | null;
  fetchWithAuth: (url: string, options?: RequestInit) => Promise<Response>;
  clearError: () => void;
}

export const AuthContext = createContext<AuthContextType | null>(null);

export function useAuth(): AuthContextType {
  const context = useContext(AuthContext);
  if (!context) throw new Error("useAuth must be used within an AuthProvider");
  return context;
}

async function fetchMe(fetchFn: (url: string) => Promise<Response>): Promise<User | null> {
  const res = await fetchFn(`${API_BASE}/api/auth/me`);
  if (!res.ok) return null;
  let data: User;
  try {
    data = await res.json();
  } catch {
    // An unparseable /me body is a failed /me, not an exception: callers fall
    // back to the stored user (or their existing null handling) as they do
    // for a non-ok response.
    return null;
  }
  setStoredUser(data);
  return data;
}

export function AuthProvider(props: { children?: JSX.Element }) {
  const [user, setUser] = createSignal<User | null>(getStoredUser());
  const [loading, setLoading] = createSignal(true);
  const [error, setError] = createSignal<string | null>(null);
  const [retryAfterMs, setRetryAfterMs] = createSignal<number | null>(null);
  const authed = () => !!user() && !!getAccessToken();
  // The URL this app booted at, captured before any router can normalise it.
  // If the session turns out to be missing or expired, this is where login
  // should return instead of the default route.
  const entryUrl = currentUrl();

  const refreshTokens = async (): Promise<boolean> => {
    const rt = getRefreshToken();
    if (!rt) return false;
    try {
      const res = await fetch(`${API_BASE}/api/auth/refresh`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refresh_token: rt }),
      });
      if (!res.ok) return false;
      const data = await res.json();
      setTokens(data.access_token, data.refresh_token);
      return true;
    } catch {
      return false;
    }
  };

  const checkAuth = async () => {
    const token = getAccessToken();
    const storedUser = getStoredUser();
    if (!token) {
      rememberReturnTo(entryUrl);
      setUser(null);
      setLoading(false);
      return;
    }
    if (storedUser) setUser(storedUser);
    try {
      let userData = await fetchMe(fetchWithAuth);
      if (!userData) {
        const refreshed = await refreshTokens();
        userData = refreshed ? await fetchMe(fetchWithAuth) : null;
      }
      if (userData) setUser(userData);
      else {
        rememberReturnTo(entryUrl);
        endSession();
        setUser(null);
      }
    } catch {
      if (!storedUser) setUser(null);
    } finally {
      setLoading(false);
    }
  };

  createEffect(() => {
    void checkAuth();
  });

  // Follow session changes made in other tabs. The token key is the storage
  // event that identifies a login, logout or refresh rotation; without this a
  // tab logged out elsewhere keeps rendering the previous user's data.
  onMount(() => {
    const onStorage = (event: StorageEvent) => {
      // A null key is a full storage.clear().
      if (event.key !== AUTH_TOKEN_KEY && event.key !== null) return;
      if (!getAccessToken()) {
        clearReturnTo();
        setUser(null);
        broadcastSessionReset();
        return;
      }
      const stored = getStoredUser();
      // Same user, new token (refresh rotation): keep the warm caches.
      if (stored && stored.id === user()?.id) return;
      // Another account signed in: drop the previous user's caches first.
      broadcastSessionReset();
      void checkAuth();
    };
    // `state/auth` ends the session when a refresh is rejected; mirror it here.
    const onSessionEnded = () => setUser(null);
    window.addEventListener("storage", onStorage);
    window.addEventListener(SESSION_ENDED_EVENT, onSessionEnded);
    onCleanup(() => {
      window.removeEventListener("storage", onStorage);
      window.removeEventListener(SESSION_ENDED_EVENT, onSessionEnded);
    });
  });

  const authenticate = async (
      endpoint: string,
      body: Record<string, unknown>,
      fallback: string,
    ): Promise<{ success: boolean; error?: string }> => {
      setLoading(true);
      setError(null);
      setRetryAfterMs(null);
      try {
        const res = await fetch(`${API_BASE}${endpoint}`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        });
        // Check ok before parsing: a response body can be read only once, and
        // the error branch must go through apiErrorFromResponse, which
        // tolerates an unparseable body (a dead API behind the Vite proxy is
        // a 502 with an empty body — its SyntaxError must never reach state).
        if (!res.ok) {
          const apiError = await apiErrorFromResponse(res, fallback);
          // The bare fallback means the body carried no readable detail at all.
          const msg =
            apiError.message === fallback
              ? `${fallback} — the server could not be reached or returned an unexpected response. Please try again.`
              : apiError.message;
          setError(msg);
          setRetryAfterMs(apiError.retryAfterMs);
          return { success: false, error: msg };
        }
        let data: { access_token: string; refresh_token: string };
        try {
          data = await res.json();
        } catch {
          const msg = `${fallback} — the server returned an unexpected response`;
          setError(msg);
          return { success: false, error: msg };
        }
        setTokens(data.access_token, data.refresh_token);
        const userData = await fetchMe(async (url) =>
          fetch(url, { headers: { Authorization: `Bearer ${data.access_token}` } }),
        );
        if (userData) setUser(userData);
        // The gated router mounts right after this resolves; restore the
        // interrupted deep link while it is still unread.
        restoreReturnTo();
        return { success: true };
      } catch (err) {
        const msg = err instanceof Error ? err.message : "Network error";
        setError(msg);
        setRetryAfterMs(null);
        return { success: false, error: msg };
      } finally {
        setLoading(false);
      }
    };

  const login = (email: string, password: string) =>
    authenticate("/api/auth/login", { email, password }, "Login failed");

  const register = (email: string, password: string, displayName?: string) =>
    authenticate(
      "/api/auth/register",
      { email, password, display_name: displayName },
      "Registration failed",
    );

  const logout = async () => {
    try {
      const rt = getRefreshToken();
      if (rt)
        await fetchWithAuth(`${API_BASE}/api/auth/logout`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ refresh_token: rt }),
        });
    } catch {
      void 0;
    }
    // Do not carry one session's destination into the next login.
    clearReturnTo();
    // Storage, the legacy auth store and every registered per-user cache.
    endSession();
    setUser(null);
  };

  const clearError = () => {
    setError(null);
    setRetryAfterMs(null);
  };

  // Accessor properties, not snapshots: Solid JSX reads these lazily, so
  // consumers always see the live session without extra subscriptions.
  const value: AuthContextType = {
    get user() {
      return user();
    },
    get isAuthenticated() {
      return authed();
    },
    get loading() {
      return loading();
    },
    get error() {
      return error();
    },
    get retryAfterMs() {
      return retryAfterMs();
    },
    login,
    register,
    logout,
    getAccessToken,
    fetchWithAuth,
    clearError,
  };

  return (
    <Box data-testid="auth-provider">
      <AuthContext.Provider value={value}>{props.children}</AuthContext.Provider>
    </Box>
  );
}
