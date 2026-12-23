import { createSubscriber } from "./createSubscriber";
import {
  AUTH_REFRESH_TOKEN_KEY,
  AUTH_TOKEN_KEY,
  AUTH_USER_KEY,
  SESSION_ENDED_EVENT,
  broadcastSessionReset,
  clearUserScopedStorage,
} from "./session";

import { ApiError, apiErrorFromResponse, asApiError, isAbortError } from "@/api/apiError";
import { API_BASE } from "@/api/config";
const REFRESH_ENDPOINT = "/api/auth/refresh";
// Refresh ahead of expiry: a token with 5 minutes left cannot finish every in-flight call.
const REFRESH_SKEW_MS = 300_000;

export interface User {
  id: number;
  email: string;
  display_name: string | null;
  initial_capital: number;
  created_at: string;
  is_admin?: boolean;
}

interface AuthState {
  isAuthenticated: boolean;
  user: User | null;
  loading: boolean;
  error: string | null;
}

export let authState: AuthState = {
  isAuthenticated: false,
  user: null,
  loading: true,
  error: null,
};

const { subscribe, notify: notifyAuth } = createSubscriber();
export { subscribe };

function updateState(newState: Partial<AuthState>): void {
  authState = { ...authState, ...newState };
  notifyAuth();
}

export function getAccessToken(): string | null {
  return localStorage.getItem(AUTH_TOKEN_KEY);
}

export function getRefreshToken(): string | null {
  return localStorage.getItem(AUTH_REFRESH_TOKEN_KEY);
}

export function setTokens(accessToken: string, refreshToken: string): void {
  localStorage.setItem(AUTH_TOKEN_KEY, accessToken);
  localStorage.setItem(AUTH_REFRESH_TOKEN_KEY, refreshToken);
}

export function clearTokens(): void {
  localStorage.removeItem(AUTH_TOKEN_KEY);
  localStorage.removeItem(AUTH_REFRESH_TOKEN_KEY);
  localStorage.removeItem(AUTH_USER_KEY);
}

/**
 * Drop the whole session: stored credentials, in-memory auth state and every
 * registered per-user cache. Only call it when the server proved the session
 * is gone (401/403 from the auth endpoints or a Bearer challenge), never for a
 * transient network or 5xx failure.
 */
export function endSession(): void {
  clearTokens();
  clearUserScopedStorage();
  updateState({ isAuthenticated: false, user: null, loading: false, error: null });
  broadcastSessionReset();
  if (typeof window !== "undefined") {
    window.dispatchEvent(new Event(SESSION_ENDED_EVENT));
  }
}

function base64UrlDecode(segment: string): string | null {
  try {
    const base64 = segment.replace(/-/g, "+").replace(/_/g, "/");
    const remainder = base64.length % 4;
    const padded = remainder === 0 ? base64 : base64 + "=".repeat(4 - remainder);
    return atob(padded);
  } catch {
    return null;
  }
}

function getTokenExpiry(token: string | null): number | null {
  if (!token) return null;
  const payload = token.split(".")[1];
  if (!payload) return null;
  const json = base64UrlDecode(payload);
  if (!json) return null;
  try {
    const claims = JSON.parse(json) as { exp?: unknown };
    return typeof claims.exp === "number" ? claims.exp * 1000 : null;
  } catch {
    return null;
  }
}

function isExpiringSoon(token: string, now: number = Date.now()): boolean {
  const expiry = getTokenExpiry(token);
  // An opaque token has no provable deadline, so refreshing it on every call would loop.
  return expiry !== null && expiry - now <= REFRESH_SKEW_MS;
}

export function getStoredUser(): User | null {
  const userStr = localStorage.getItem(AUTH_USER_KEY);
  if (userStr) {
    try {
      return JSON.parse(userStr);
    } catch {
      return null;
    }
  }
  return null;
}

export function setStoredUser(user: User): void {
  localStorage.setItem(AUTH_USER_KEY, JSON.stringify(user));
}

function withAuthHeaders(options: RequestInit, token: string | null): RequestInit {
  // FormData bodies must keep the browser-generated multipart Content-Type
  // (including its boundary); forcing application/json breaks file uploads.
  const isFormData =
    typeof FormData !== "undefined" && options.body instanceof FormData;
  const headers: Record<string, string> = {
    ...(isFormData ? {} : { "Content-Type": "application/json" }),
    ...(options.headers as Record<string, string>),
  };

  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }

  return { ...options, headers };
}

// Refreshing these would either recurse or spend a refresh token on a dying session.
const NO_PROACTIVE_REFRESH = [REFRESH_ENDPOINT, "/api/auth/logout"];

/**
 * A 401 from our own auth layer carries a Bearer challenge; a 401 from a
 * broker/upstream route (Upstox token missing) does not, and must not log the
 * user out of Alphashri.
 */
function isSessionRejection(response: Response): boolean {
  const challenge = response.headers?.get?.("www-authenticate") ?? "";
  return response.status === 401 && challenge.toLowerCase().includes("bearer");
}

async function fetchWithAuth(url: string, options: RequestInit = {}): Promise<Response> {
  const refreshable = !NO_PROACTIVE_REFRESH.some((path) => url.includes(path));
  let proactiveRefreshSucceeded = false;

  if (refreshable && getRefreshToken()) {
    const token = getAccessToken();
    if (!token || isExpiringSoon(token)) {
      proactiveRefreshSucceeded = await refreshTokensOnce();
    }
  }

  const response = await fetch(url, withAuthHeaders(options, getAccessToken()));

  // A token minted seconds ago that is still rejected means the session is gone;
  // refreshing again would just burn another rotation on the same failure.
  if (response.status !== 401 || !refreshable || proactiveRefreshSucceeded) {
    if (proactiveRefreshSucceeded && isSessionRejection(response)) endSession();
    return response;
  }
  if (!getRefreshToken()) {
    if (isSessionRejection(response)) endSession();
    return response;
  }
  if (!(await refreshTokensOnce())) {
    // A rejected refresh already ended the session; a network/5xx failure did not.
    return response;
  }
  const retried = await fetch(url, withAuthHeaders(options, getAccessToken()));
  if (isSessionRejection(retried)) endSession();
  return retried;
}

async function authenticateWithEndpoint(
  endpoint: string,
  body: Record<string, unknown>,
  fallbackLabel: string,
): Promise<{ success: boolean; error?: string }> {
  updateState({ loading: true, error: null });

  try {
    const response = await fetch(`${API_BASE}${endpoint}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });

    // Check ok before parsing: a response body can be read only once, and the
    // error branch must go through apiErrorFromResponse, which tolerates an
    // unparseable body (a dead API behind the Vite proxy is a 502 with an
    // empty body — its SyntaxError must never reach the login form).
    if (!response.ok) {
      const apiError = await apiErrorFromResponse(response, fallbackLabel);
      // The bare fallback means the body carried no readable detail at all.
      const error =
        apiError.message === fallbackLabel
          ? `${fallbackLabel} — the server could not be reached or returned an unexpected response. Please try again.`
          : apiError.message;
      updateState({ loading: false, error });
      return { success: false, error };
    }

    let data: { access_token: string; refresh_token: string };
    try {
      data = await response.json();
    } catch {
      const error = `${fallbackLabel} — the server returned an unexpected response`;
      updateState({ loading: false, error });
      return { success: false, error };
    }

    setTokens(data.access_token, data.refresh_token);

    const userResponse = await fetchWithAuth(`${API_BASE}/api/auth/me`);
    let user: User | null = null;
    if (userResponse.ok) {
      try {
        user = await userResponse.json();
      } catch {
        // An unparseable /me body keeps the login: fall through to the
        // stored-user branch below instead of flipping success to failure.
        user = null;
      }
    }
    if (user) {
      setStoredUser(user);
      updateState({
        isAuthenticated: true,
        user,
        loading: false,
        error: null,
      });
    } else {
      updateState({
        isAuthenticated: true,
        user: getStoredUser(),
        loading: false,
      });
    }

    return { success: true };
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : "Network error";
    updateState({ loading: false, error: errorMessage });
    return { success: false, error: errorMessage };
  }
}

export async function login(
  email: string,
  password: string,
): Promise<{ success: boolean; error?: string }> {
  return authenticateWithEndpoint("/api/auth/login", { email, password }, "Login failed");
}

export async function register(
  email: string,
  password: string,
  displayName?: string,
): Promise<{ success: boolean; error?: string }> {
  return authenticateWithEndpoint(
    "/api/auth/register",
    { email, password, display_name: displayName },
    "Registration failed",
  );
}

export async function logout(): Promise<void> {
  try {
    const refreshToken = getRefreshToken();
    if (refreshToken) {
      await fetchWithAuth(`${API_BASE}/api/auth/logout`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ refresh_token: refreshToken }),
      });
    }
  } catch {
    // Ignore logout errors
  }

  clearTokens();
  updateState({
    isAuthenticated: false,
    user: null,
    loading: false,
    error: null,
  });
}

export async function checkAuth(): Promise<boolean> {
  return checkAuthOnce(true);
}

async function checkAuthOnce(allowRefresh: boolean): Promise<boolean> {
  const token = getAccessToken();
  const storedUser = getStoredUser();

  if (!token) {
    updateState({
      isAuthenticated: false,
      user: null,
      loading: false,
    });
    return false;
  }

  if (storedUser) {
    updateState({
      isAuthenticated: true,
      user: storedUser,
      loading: true,
    });
  }

  // A 5xx (or any non-auth status) says the server failed, not the session:
  // clearing tokens there would log the user out and discard the refresh token
  // over one transient error. Only 401/403 prove the credentials are gone.
  const fail = (clearSession = true) => {
    if (clearSession) clearTokens();
    updateState({
      isAuthenticated: false,
      user: null,
      loading: false,
    });
    return false;
  };

  try {
    const response = await fetchWithAuth(`${API_BASE}/api/auth/me`);
    if (response.ok) {
      const user = await response.json();
      setStoredUser(user);
      updateState({
        isAuthenticated: true,
        user,
        loading: false,
      });
      return true;
    }
    // Only a 401 can be repaired by a refresh; a 500 (or any other status)
    // will fail identically on a retry and must not burn a rotation token.
    if (response.status !== 401 || !allowRefresh) {
      return fail(response.status === 401 || response.status === 403);
    }
    if (!(await refreshTokensOnce())) return fail();
    // One retry only: a still-failing /me clears auth instead of recursing.
    return checkAuthOnce(false);
  } catch {
    updateState({
      isAuthenticated: false,
      user: null,
      loading: false,
    });
    return false;
  }
}

async function performRefresh(): Promise<boolean> {
  const refreshToken = getRefreshToken();
  if (!refreshToken) {
    return false;
  }

  try {
    const response = await fetch(`${API_BASE}${REFRESH_ENDPOINT}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ refresh_token: refreshToken }),
    });

    if (!response.ok) {
      // A rejected refresh token means the session is gone for good; a 5xx or
      // network failure is transient and must keep the user logged in.
      if (response.status === 401 || response.status === 403) endSession();
      return false;
    }

    const data = await response.json();
    setTokens(data.access_token, data.refresh_token);
    return true;
  } catch {
    return false;
  }
}

// One in-flight refresh per tab: the refresh token rotates on use, so parallel
// callers would race and all but the winner would be left with a dead token.
let refreshInFlight: Promise<boolean> | null = null;

function refreshTokensOnce(): Promise<boolean> {
  refreshInFlight ??= performRefresh().finally(() => {
    refreshInFlight = null;
  });
  return refreshInFlight;
}

export { fetchWithAuth };

/**
 * Parse an ok body once. An ok-but-empty/invalid body must surface as a human
 * typed error, never the raw SyntaxError — `asApiError` would preserve that
 * parser message verbatim, so the ApiError is built explicitly. A malformed
 * success body is a server contract violation, hence kind "server".
 */
async function parseSuccessJson(response: Response): Promise<any> {
  try {
    return await response.json();
  } catch {
    throw new ApiError("Server returned an invalid response", response.status, null, "server");
  }
}

/** Fetch JSON from an API endpoint with auth, throwing a typed ApiError on non-2xx. */
export async function apiFetch(url: string, options?: RequestInit): Promise<any> {
  let response: Response;
  try {
    response = await fetchWithAuth(url, options);
  } catch (error) {
    // An abort keeps its AbortError identity for callers that treat it as a
    // silent no-op; any other transport failure joins the typed contract.
    if (isAbortError(error)) throw error;
    throw asApiError(error, "Request failed");
  }
  if (!response.ok) throw await apiErrorFromResponse(response, "Request failed");
  return parseSuccessJson(response);
}

/**
 * Typed JSON variant of `fetchWithAuth` for direct callers that need a
 * status-aware error. Additive: `fetchWithAuth` still returns a bare Response
 * and the token refresh / storage / redirect flow is untouched.
 */
export async function fetchJsonWithAuth<T>(
  url: string,
  options?: RequestInit,
  fallback: string = "Request failed",
): Promise<T> {
  const response = await fetchWithAuth(url, options);
  if (!response.ok) throw await apiErrorFromResponse(response, fallback);
  return (await parseSuccessJson(response)) as T;
}

/** Build a shared typed error from a non-ok Response without another request. */
export const toApiError = apiErrorFromResponse;
