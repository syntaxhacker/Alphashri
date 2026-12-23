// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import { UIProvider } from "@/ui";
import { AuthProvider, clearReturnTo, useAuth } from "./AuthProvider";
import { onSessionReset, SESSION_ENDED_EVENT } from "@/state/session";

const TOKEN_KEY = "alphashri_token";
const REFRESH_TOKEN_KEY = "alphashri_refresh_token";
const USER_KEY = "alphashri_user";

const mockFetch = vi.fn();
global.fetch = mockFetch;

function TestConsumer() {
  const auth = useAuth();
  return (
    <div>
      <div data-testid="auth-user">{auth.user ? auth.user.email : "null"}</div>
      <div data-testid="auth-authenticated">{String(auth.isAuthenticated)}</div>
      <div data-testid="auth-loading">{String(auth.loading)}</div>
      <div data-testid="auth-error">{auth.error || "null"}</div>
      <button data-testid="btn-login" onClick={() => auth.login("a@b.com", "pw")}>
        Login
      </button>
      <button
        data-testid="btn-register"
        onClick={() => auth.register("a@b.com", "pw", "User")}
      >
        Register
      </button>
      <button data-testid="btn-logout" onClick={() => auth.logout()}>
        Logout
      </button>
      <button data-testid="btn-clear-error" onClick={() => auth.clearError()}>
        ClearError
      </button>
    </div>
  );
}

function renderWithProvider() {
  return render(() => (<UIProvider>
      <AuthProvider>
        <TestConsumer />
      </AuthProvider>
    </UIProvider>),
  );
}

describe("AuthProvider2", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    clearReturnTo();
    window.history.replaceState({}, "", "/");
    mockFetch.mockReset();
    // Default: /api/auth/me returns 401 (no auth)
    mockFetch.mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({}),
    });
  });

  afterEach(() => {
    cleanup();
    window.history.replaceState({}, "", "/");
    sessionStorage.clear();
    clearReturnTo();
  });

  it("provides AuthContext and renders wrapper", () => {
    renderWithProvider();
    expect(screen.getByTestId("auth-provider")).toBeInTheDocument();
  });

  it("useAuth throws if used outside AuthProvider", () => {
    expect(() =>
      render(() => (<UIProvider>
          <TestConsumer />
        </UIProvider>),
      ),
    ).toThrow("useAuth must be used within an AuthProvider");
  });

  it("getAccessToken returns token from localStorage", () => {
    localStorage.setItem(TOKEN_KEY, "test-token");
    let token: string | null = null;
    function Consumer() {
      const auth = useAuth();
      token = auth.getAccessToken();
      return null;
    }
    render(() => (<UIProvider>
        <AuthProvider>
          <Consumer />
        </AuthProvider>
      </UIProvider>),
    );
    expect(token).toBe("test-token");
  });

  it("fetchWithAuth adds Authorization header when token exists", async () => {
          localStorage.setItem(TOKEN_KEY, "test-token");
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ id: 1, email: "test@test.com" }),
    });

    function Consumer() {
      const auth = useAuth();
      return (
        <button
          onClick={async () => {
            await auth.fetchWithAuth("http://example.com/api/data");
          }}
        >
          Fetch
        </button>
      );
    }
    render(() => (<UIProvider>
        <AuthProvider>
          <Consumer />
        </AuthProvider>
      </UIProvider>),
    );
    await fireEvent.click(screen.getByText("Fetch"));
    await waitFor(() => {
      expect(mockFetch).toHaveBeenCalled();
      const call = mockFetch.mock.calls[0];
      const headers = (call[1] as any)?.headers;
      expect(headers["Authorization"]).toBe("Bearer test-token");
    });
  });

  it("login calls /api/auth/login and stores tokens on success", async () => {
          mockFetch
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          access_token: "new-token",
          refresh_token: "new-refresh",
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          id: 1,
          email: "test@test.com",
          display_name: "Test",
          initial_capital: 0,
          created_at: "2025-01-01T00:00:00Z",
        }),
      });

    renderWithProvider();

    await fireEvent.click(screen.getByTestId("btn-login"));

    await waitFor(() => {
      const loginCalls = mockFetch.mock.calls.filter(
        (c) => typeof c[0] === "string" && (c[0] as string).includes("/api/auth/login"),
      );
      expect(loginCalls.length).toBeGreaterThanOrEqual(1);
    });

    // Tokens and user are stored on successful login.
    await waitFor(() => {
      expect(localStorage.getItem(TOKEN_KEY)).toBe("new-token");
      expect(localStorage.getItem(REFRESH_TOKEN_KEY)).toBe("new-refresh");
      expect(screen.getByTestId("auth-user")).toHaveTextContent("test@test.com");
    });
  });

  it("login returns error on failure", async () => {
          mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 401,
      json: async () => ({ detail: "Invalid credentials" }),
    });

    renderWithProvider();
    await fireEvent.click(screen.getByTestId("btn-login"));

    await waitFor(() => {
      expect(screen.getByTestId("auth-error")).toHaveTextContent("Invalid credentials");
    });
  });

  it("login shows a human error, not the parser error, when a 502 has an empty body", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 502,
      json: async () => {
        throw new SyntaxError("Unexpected end of JSON input");
      },
    });

    renderWithProvider();
    await fireEvent.click(screen.getByTestId("btn-login"));

    await waitFor(() => {
      const errorText = screen.getByTestId("auth-error").textContent ?? "";
      expect(errorText).toContain("try again");
      expect(errorText).not.toContain("Unexpected end of JSON input");
      expect(errorText).not.toContain("Failed to execute 'json'");
    });
    expect(screen.getByTestId("auth-authenticated")).toHaveTextContent("false");
    expect(localStorage.getItem(TOKEN_KEY)).toBeNull();
  });

  it("login shows the throttle wait on a 429 and clears it with ClearError", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 429,
      headers: { get: (name: string) => (name === "Retry-After" ? "30" : null) },
      json: async () => ({ detail: "Too many login attempts. Try again later." }),
    });

    renderWithProvider();
    await fireEvent.click(screen.getByTestId("btn-login"));

    await waitFor(() => {
      expect(screen.getByTestId("auth-error")).toHaveTextContent(
        "Too many login attempts. Try again in 30s.",
      );
    });

    await fireEvent.click(screen.getByTestId("btn-clear-error"));
    await waitFor(() => expect(screen.getByTestId("auth-error")).toHaveTextContent("null"));
  });

  it("login shows the backend detail verbatim on a 401", async () => {    mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 401,
      json: async () => ({ detail: "Invalid email or password" }),
    });

    renderWithProvider();
    await fireEvent.click(screen.getByTestId("btn-login"));

    await waitFor(() => {
      expect(screen.getByTestId("auth-error")).toHaveTextContent("Invalid email or password");
    });
  });

  it("login treats an ok-but-invalid-JSON response as a human failure without tokens", async () => {
    mockFetch.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError("Unexpected end of JSON input");
      },
    });

    renderWithProvider();
    await fireEvent.click(screen.getByTestId("btn-login"));

    await waitFor(() => {
      const errorText = screen.getByTestId("auth-error").textContent ?? "";
      expect(errorText).toContain("unexpected response");
      expect(errorText).not.toContain("Unexpected end of JSON input");
    });
    expect(screen.getByTestId("auth-authenticated")).toHaveTextContent("false");
    expect(localStorage.getItem(TOKEN_KEY)).toBeNull();
    expect(localStorage.getItem(REFRESH_TOKEN_KEY)).toBeNull();
  });

  it("login does not surface a parser error when /me returns an unparseable ok body", async () => {
    // /me parse failure takes the same fallback as a non-ok /me: tokens stay
    // stored, no error state, login still succeeds.
    mockFetch
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ access_token: "new-token", refresh_token: "new-refresh" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => {
          throw new SyntaxError("Unexpected end of JSON input");
        },
      });

    renderWithProvider();
    await fireEvent.click(screen.getByTestId("btn-login"));

    await waitFor(() => {
      expect(localStorage.getItem(TOKEN_KEY)).toBe("new-token");
      expect(screen.getByTestId("auth-error")).toHaveTextContent("null");
      expect(screen.getByTestId("auth-loading")).toHaveTextContent("false");
    });
  });

  it("logout calls /api/auth/logout and clears stored tokens/user", async () => {
    // Mount-time checkAuth would race the click; settle it first (default
    // mock returns 401 → it finds nothing and stores nothing), then seed.
    mockFetch.mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({}),
    });
    renderWithProvider();
    await waitFor(() => {
      expect(screen.getByTestId("auth-loading")).toHaveTextContent("false");
    });

    localStorage.setItem(TOKEN_KEY, "test-token");
    localStorage.setItem(REFRESH_TOKEN_KEY, "test-refresh");
    localStorage.setItem(USER_KEY, JSON.stringify({ id: 1, email: "test@test.com" }));

    mockFetch.mockResolvedValue({ ok: true, json: async () => ({}) });
    await fireEvent.click(screen.getByTestId("btn-logout"));

    await waitFor(() => {
      expect(localStorage.getItem(TOKEN_KEY)).toBeNull();
      expect(localStorage.getItem(REFRESH_TOKEN_KEY)).toBeNull();
      expect(localStorage.getItem(USER_KEY)).toBeNull();
    });

    const logoutCalls = mockFetch.mock.calls.filter(
      (c) => typeof c[0] === "string" && (c[0] as string).includes("/api/auth/logout"),
    );
    expect(logoutCalls.length).toBeGreaterThanOrEqual(1);
  });

  it("checkAuth validates stored token via /api/auth/me", async () => {
    localStorage.setItem(TOKEN_KEY, "test-token");
    localStorage.setItem(USER_KEY, JSON.stringify({ id: 1, email: "stored@test.com" }));

    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        id: 1,
        email: "stored@test.com",
        display_name: "Stored",
        initial_capital: 0,
        created_at: "2025-01-01T00:00:00Z",
      }),
    });

    renderWithProvider();

    await waitFor(() => {
      expect(screen.getByTestId("auth-user")).toHaveTextContent("stored@test.com");
    });
  });

  it("clearError sets error state to null", async () => {
          mockFetch.mockResolvedValueOnce({
      ok: false,
      status: 401,
      json: async () => ({ detail: "Some error" }),
    });

    renderWithProvider();

    await fireEvent.click(screen.getByTestId("btn-login"));

    await waitFor(() => {
      expect(screen.getByTestId("auth-error")).not.toHaveTextContent("null");
    });

    await fireEvent.click(screen.getByTestId("btn-clear-error"));

    await waitFor(() => {
      expect(screen.getByTestId("auth-error")).toHaveTextContent("null");
    });
  });

  it("login restores the deep link the gate interrupted", async () => {
    window.history.replaceState({}, "", "/backtest?strategy=orb#trades");

    renderWithProvider();
    await waitFor(() => {
      expect(screen.getByTestId("auth-loading")).toHaveTextContent("false");
    });

    // The address bar can be normalised while the gate is open; the remembered
    // destination must still win.
    window.history.replaceState({}, "", "/screener");

    mockFetch
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ access_token: "new-token", refresh_token: "new-refresh" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ id: 1, email: "test@test.com" }),
      });

    await fireEvent.click(screen.getByTestId("btn-login"));

    await waitFor(() => {
      expect(screen.getByTestId("auth-authenticated")).toHaveTextContent("true");
    });
    expect(window.location.pathname).toBe("/backtest");
    expect(window.location.search).toBe("?strategy=orb");
    expect(window.location.hash).toBe("#trades");
    expect(sessionStorage.getItem("alphashri_auth_return_to")).toBeNull();
  });

  it("keeps the default /screener redirect when no deep link was gated", async () => {
    window.history.replaceState({}, "", "/");

    renderWithProvider();
    await waitFor(() => {
      expect(screen.getByTestId("auth-loading")).toHaveTextContent("false");
    });

    mockFetch
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ access_token: "new-token", refresh_token: "new-refresh" }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ id: 1, email: "test@test.com" }),
      });

    await fireEvent.click(screen.getByTestId("btn-login"));

    await waitFor(() => {
      expect(screen.getByTestId("auth-authenticated")).toHaveTextContent("true");
    });
    // AuthProvider leaves "/" alone; the router's RootRedirect owns /screener.
    expect(window.location.pathname).toBe("/");
    expect(sessionStorage.getItem("alphashri_auth_return_to")).toBeNull();
  });

  it.each(["//evil.com", "https://evil.com", "/\\evil.com"])(
    "ignores an unsafe stored return path (%s)",
    async (unsafe) => {
      window.history.replaceState({}, "", "/");

      renderWithProvider();
      await waitFor(() => {
        expect(screen.getByTestId("auth-loading")).toHaveTextContent("false");
      });

      // Seeded after the gate captured its entry URL, so this is the value the
      // post-login restore actually has to reject.
      sessionStorage.setItem("alphashri_auth_return_to", unsafe);

      mockFetch
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ access_token: "new-token", refresh_token: "new-refresh" }),
        })
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({ id: 1, email: "test@test.com" }),
        });

      await fireEvent.click(screen.getByTestId("btn-login"));

      await waitFor(() => {
        expect(screen.getByTestId("auth-authenticated")).toHaveTextContent("true");
      });
      expect(window.location.pathname).toBe("/");
      expect(sessionStorage.getItem("alphashri_auth_return_to")).toBeNull();
    },
  );

  it("does not capture or move an already-authenticated deep link", async () => {
    localStorage.setItem(TOKEN_KEY, "test-token");
    localStorage.setItem(USER_KEY, JSON.stringify({ id: 1, email: "stored@test.com" }));
    window.history.replaceState({}, "", "/backtest?x=1#y");
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ id: 1, email: "stored@test.com" }),
    });

    renderWithProvider();

    await waitFor(() => {
      expect(screen.getByTestId("auth-user")).toHaveTextContent("stored@test.com");
    });
    expect(window.location.pathname + window.location.search + window.location.hash).toBe(
      "/backtest?x=1#y",
    );
    expect(sessionStorage.getItem("alphashri_auth_return_to")).toBeNull();
  });

  it("logout clears every auth location and every registered per-user cache", async () => {
    mockFetch.mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({}),
    });
    renderWithProvider();
    await waitFor(() => {
      expect(screen.getByTestId("auth-loading")).toHaveTextContent("false");
    });

    localStorage.setItem(TOKEN_KEY, "test-token");
    localStorage.setItem(REFRESH_TOKEN_KEY, "test-refresh");
    localStorage.setItem(USER_KEY, JSON.stringify({ id: 1, email: "test@test.com" }));
    localStorage.setItem("premium-paper-trades", "[]");
    sessionStorage.setItem("alphashri_auth_return_to", "/backtest");
    const reset = vi.fn();
    const off = onSessionReset(reset);

    mockFetch.mockResolvedValue({ ok: true, json: async () => ({}) });
    await fireEvent.click(screen.getByTestId("btn-logout"));

    await waitFor(() => {
      expect(localStorage.getItem(TOKEN_KEY)).toBeNull();
      expect(localStorage.getItem(REFRESH_TOKEN_KEY)).toBeNull();
      expect(localStorage.getItem(USER_KEY)).toBeNull();
      expect(localStorage.getItem("premium-paper-trades")).toBeNull();
      expect(sessionStorage.getItem("alphashri_auth_return_to")).toBeNull();
    });
    expect(reset).toHaveBeenCalled();
    off();
  });

  it("logs this tab out when another tab clears the token", async () => {
    localStorage.setItem(TOKEN_KEY, "test-token");
    localStorage.setItem(USER_KEY, JSON.stringify({ id: 1, email: "stored@test.com" }));
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ id: 1, email: "stored@test.com" }),
    });
    renderWithProvider();
    await waitFor(() => {
      expect(screen.getByTestId("auth-user")).toHaveTextContent("stored@test.com");
    });

    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
    window.dispatchEvent(new StorageEvent("storage", { key: TOKEN_KEY, newValue: null }));

    await waitFor(() => {
      expect(screen.getByTestId("auth-authenticated")).toHaveTextContent("false");
      expect(screen.getByTestId("auth-user")).toHaveTextContent("null");
    });
  });

  it("adopts another tab's login as a different user and drops the old caches", async () => {
    mockFetch.mockResolvedValue({
      ok: false,
      status: 401,
      json: async () => ({}),
    });
    renderWithProvider();
    await waitFor(() => {
      expect(screen.getByTestId("auth-loading")).toHaveTextContent("false");
    });

    const reset = vi.fn();
    const off = onSessionReset(reset);
    localStorage.setItem(TOKEN_KEY, "other-token");
    localStorage.setItem(USER_KEY, JSON.stringify({ id: 2, email: "other@test.com" }));
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ id: 2, email: "other@test.com" }),
    });
    window.dispatchEvent(new StorageEvent("storage", { key: TOKEN_KEY, newValue: "other-token" }));

    await waitFor(() => {
      expect(screen.getByTestId("auth-user")).toHaveTextContent("other@test.com");
    });
    expect(reset).toHaveBeenCalled();
    off();
  });

  it("logs out when a refresh rejection ends the session", async () => {
    localStorage.setItem(TOKEN_KEY, "test-token");
    localStorage.setItem(USER_KEY, JSON.stringify({ id: 1, email: "stored@test.com" }));
    mockFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ id: 1, email: "stored@test.com" }),
    });
    renderWithProvider();
    await waitFor(() => {
      expect(screen.getByTestId("auth-user")).toHaveTextContent("stored@test.com");
    });

    window.dispatchEvent(new Event(SESSION_ENDED_EVENT));

    await waitFor(() => {
      expect(screen.getByTestId("auth-authenticated")).toHaveTextContent("false");
      expect(screen.getByTestId("auth-user")).toHaveTextContent("null");
    });
  });
});
