// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import { UIProvider } from "@/ui";
import { LoginForm, RegisterForm } from "./LoginForm";

const mockLogin = vi.fn();
const mockRegister = vi.fn();
const mockClearError = vi.fn();

const mockUseAuth = vi.fn(() => ({
  login: mockLogin,
  register: mockRegister,
  error: null,
  loading: false,
  clearError: mockClearError,
}));

vi.mock("./AuthProvider", () => ({
  useAuth: (...args: any[]) => mockUseAuth(...args),
}));

function renderWithProvider(ui: JSX.Element) {
  return render(() => (<UIProvider>{ui}</UIProvider>));
}

describe("LoginForm", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseAuth.mockReturnValue({
      login: mockLogin,
      register: mockRegister,
      error: null,
      loading: false,
      clearError: mockClearError,
    });
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it("renders login-form with email, password inputs, and submit button", () => {
    renderWithProvider(<LoginForm />);
    expect(screen.getByTestId("login-form")).toBeInTheDocument();
    expect(screen.getByTestId("login-email-input")).toBeInTheDocument();
    expect(screen.getByTestId("login-password-input")).toBeInTheDocument();
    expect(screen.getByTestId("login-submit-btn")).toBeInTheDocument();
  });

  it("renders a task-first header", () => {
    renderWithProvider(<LoginForm />);
    expect(screen.getByTestId("auth-header")).toHaveTextContent("Sign in");
  });

  it("shows error alert when error is set from useAuth", () => {
    mockUseAuth.mockReturnValue({
      login: mockLogin,
      register: mockRegister,
      error: "Invalid credentials",
      loading: false,
      clearError: mockClearError,
    });
    renderWithProvider(<LoginForm />);
    expect(screen.getByTestId("auth-error")).toHaveTextContent("Invalid credentials");
  });

  it.each([
    "Unexpected end of JSON input",
    "Failed to execute 'json' on 'Response': Unexpected end of JSON input",
  ])("never renders the raw JSON parser message %s verbatim", (parserMessage) => {
    mockUseAuth.mockReturnValue({
      login: mockLogin,
      register: mockRegister,
      error: parserMessage,
      loading: false,
      clearError: mockClearError,
    });
    renderWithProvider(<LoginForm />);
    const alert = screen.getByTestId("auth-error");
    expect(alert.textContent).not.toContain("Unexpected end of JSON input");
    expect(alert.textContent).not.toContain("Failed to execute 'json'");
    expect(alert.textContent).toContain("Please try again");
  });

  it("shows the login throttle notice and keeps Sign In disabled until the wait", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-23T12:00:00Z"));
    mockUseAuth.mockReturnValue({
      login: mockLogin,
      register: mockRegister,
      error: "Too many login attempts. Try again in 30s.",
      retryAfterMs: 30_000,
      loading: false,
      clearError: mockClearError,
    });
    renderWithProvider(<LoginForm />);

    expect(screen.getByTestId("login-rate-limit")).toHaveTextContent("Too many login attempts.");
    expect(screen.queryByTestId("auth-error")).not.toBeInTheDocument();
    expect(screen.getByTestId("login-submit-btn")).toBeDisabled();
    expect(screen.getByTestId("login-rate-limit-retry")).toBeDisabled();

    vi.advanceTimersByTime(30_000);
    expect(screen.getByTestId("login-submit-btn")).not.toBeDisabled();
    expect(screen.getByTestId("login-rate-limit-retry")).not.toBeDisabled();
  });

  it("calls login(email, password) on form submit", async () => {
        mockLogin.mockResolvedValue({ success: true });
    renderWithProvider(<LoginForm />);
    await fireEvent.input(screen.getByTestId("login-email-input"), { target: { value: "test@example.com" } });
    await fireEvent.input(screen.getByTestId("login-password-input"), { target: { value: "password123" } });
    await fireEvent.click(screen.getByTestId("login-submit-btn"));
    await waitFor(() => {
      expect(mockLogin).toHaveBeenCalledWith("test@example.com", "password123");
    });
  });

  it("calls onSuccess callback when login succeeds", async () => {
        const onSuccess = vi.fn();
    mockLogin.mockResolvedValue({ success: true });
    renderWithProvider(<LoginForm onSuccess={onSuccess} />);
    await fireEvent.input(screen.getByTestId("login-email-input"), { target: { value: "test@example.com" } });
    await fireEvent.input(screen.getByTestId("login-password-input"), { target: { value: "password123" } });
    await fireEvent.click(screen.getByTestId("login-submit-btn"));
    await waitFor(() => {
      expect(onSuccess).toHaveBeenCalled();
    });
  });

  it("shows loading state on submit button", () => {
    mockUseAuth.mockReturnValue({
      login: mockLogin,
      register: mockRegister,
      error: null,
      loading: true,
      clearError: mockClearError,
    });
    renderWithProvider(<LoginForm />);
    const submitBtn = screen.getByTestId("login-submit-btn");
    expect(submitBtn).toBeDisabled();
  });

  it("register link is shown when onSwitchToRegister is provided", () => {
    renderWithProvider(<LoginForm onSwitchToRegister={vi.fn()} />);
    expect(screen.getByTestId("register-link")).toBeInTheDocument();
  });

  it("clicking register link calls clearError then onSwitchToRegister", async () => {
        const onSwitchToRegister = vi.fn();
    mockClearError.mockImplementation(() => {});
    renderWithProvider(<LoginForm onSwitchToRegister={onSwitchToRegister} />);
    await fireEvent.click(screen.getByTestId("register-link"));
    expect(mockClearError).toHaveBeenCalled();
    expect(onSwitchToRegister).toHaveBeenCalled();
  });
});

describe("RegisterForm", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockUseAuth.mockReturnValue({
      login: mockLogin,
      register: mockRegister,
      error: null,
      loading: false,
      clearError: mockClearError,
    });
  });

  afterEach(() => {
    cleanup();
  });

  it("renders register-form with all required fields", () => {
    renderWithProvider(<RegisterForm />);
    expect(screen.getByTestId("register-form")).toBeInTheDocument();
    expect(screen.getByTestId("register-email-input")).toBeInTheDocument();
    expect(screen.getByTestId("display-name-input")).toBeInTheDocument();
    expect(screen.getByTestId("register-password-input")).toBeInTheDocument();
    expect(screen.getByTestId("confirm-password-input")).toBeInTheDocument();
    expect(screen.getByTestId("register-button")).toBeInTheDocument();
  });

  it("shows error from form validation on register render with error state", () => {
    const mockRegisterWithError = vi.fn();
    mockUseAuth.mockReturnValue({
      login: mockLogin,
      register: mockRegisterWithError,
      error: null,
      loading: false,
      clearError: mockClearError,
    });
    renderWithProvider(<RegisterForm />);
    expect(screen.getByTestId("register-form")).toBeInTheDocument();
  });

  it("shows error from useAuth.error when API call fails", () => {
    mockUseAuth.mockReturnValue({
      login: mockLogin,
      register: mockRegister,
      error: "Email already exists",
      loading: false,
      clearError: mockClearError,
    });
    renderWithProvider(<RegisterForm />);
    expect(screen.getByText("Email already exists")).toBeInTheDocument();
  });

  it("calls register(email, password, displayName) on submit", async () => {
        mockRegister.mockResolvedValue({ success: true });
    renderWithProvider(<RegisterForm />);
    const emailInput = screen.getByTestId("register-email-input");
    const nameInput = screen.getByTestId("display-name-input");
    const pwInput = screen.getByTestId("register-password-input");
    const confirmInput = screen.getByTestId("confirm-password-input");
    await fireEvent.input(emailInput, { target: { value: "new@test.com" } });
    await fireEvent.input(nameInput, { target: { value: "Test User" } });
    await fireEvent.input(pwInput, { target: { value: "password123" } });
    await fireEvent.input(confirmInput, { target: { value: "password123" } });
    await fireEvent.click(screen.getByTestId("register-button"));
    await waitFor(() => {
      expect(mockRegister).toHaveBeenCalledWith("new@test.com", "password123", "Test User");
    });
  });

  it("calls onSuccess callback when registration succeeds", async () => {
        const onSuccess = vi.fn();
    mockRegister.mockResolvedValue({ success: true });
    renderWithProvider(<RegisterForm onSuccess={onSuccess} />);
    const emailInput = screen.getByTestId("register-email-input");
    const pwInput = screen.getByTestId("register-password-input");
    const confirmInput = screen.getByTestId("confirm-password-input");
    await fireEvent.input(emailInput, { target: { value: "new@test.com" } });
    await fireEvent.input(pwInput, { target: { value: "password123" } });
    await fireEvent.input(confirmInput, { target: { value: "password123" } });
    await fireEvent.click(screen.getByTestId("register-button"));
    await waitFor(() => {
      expect(onSuccess).toHaveBeenCalled();
    });
  });

  it("login link is shown when onSwitchToLogin is provided", () => {
    renderWithProvider(<RegisterForm onSwitchToLogin={vi.fn()} />);
    expect(screen.getByTestId("login-link")).toBeInTheDocument();
  });

  it("clicking login link clears errors and calls onSwitchToLogin", async () => {
        const onSwitchToLogin = vi.fn();
    renderWithProvider(<RegisterForm onSwitchToLogin={onSwitchToLogin} />);
    await fireEvent.click(screen.getByTestId("login-link"));
    expect(mockClearError).toHaveBeenCalled();
    expect(onSwitchToLogin).toHaveBeenCalled();
  });
});
