// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import { createMemoryHistory, MemoryRouter, Route } from "@solidjs/router";
import { SettingsPage } from "./SettingsPage";
import { UIProvider } from "@/ui";
import { setupBrowserMocks } from "../../test-utils/setupBrowser";
import { setDensity } from "@/ui";
import { fetchHolidays } from "../../api/holidays_api";
import { loadHolidays, resetHolidays } from "../../state/holidays";

// Fixed IST instants are injected into the real session helper; the holiday-only
// helper stays holiday-only so the after-hours regressions fail on the old code.
const clock = vi.hoisted(() => ({ now: new Date("2026-11-16T05:30:00Z") })); // Mon 11:00 IST

const {
  mockGetBrokerStatus,
  mockConnectFyers,
  mockDisconnectFyers,
  mockAddNotification,
} = vi.hoisted(() => ({
  mockGetBrokerStatus: vi.fn(),
  mockConnectFyers: vi.fn(),
  mockDisconnectFyers: vi.fn(),
  mockAddNotification: vi.fn(),
}));

vi.mock("../../api/brokers", () => ({
  getBrokerStatus: (broker: string) => mockGetBrokerStatus(broker),
  connectFyers: () => mockConnectFyers(),
  disconnectFyers: () => mockDisconnectFyers(),
}));

vi.mock("../../state/store/notificationsSlice", () => ({
  addNotification: (...args: any[]) => mockAddNotification(...args),
}));

vi.mock("../../api/holidays_api", () => ({
  fetchHolidays: vi.fn(async () => []),
  fetchHolidayCheck: vi.fn(),
}));

vi.mock("../../state/holidays", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../state/holidays")>();
  const istDate = (now: Date) =>
    new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Kolkata" }).format(now);
  return {
    ...actual,
    isMarketClosedToday: (now?: Date) => actual.isTradingHoliday(istDate(now ?? clock.now)),
    isMarketOpenNow: (now?: Date) => actual.isMarketOpenNow(now ?? clock.now),
  };
});

// Stub BrokerConnectionCard so these page-level tests exercise SettingsPage's
// broker wiring without pulling in the card's own broker API/polling stream.
// Same testids/buttons as the real card, including the Upstox read-only card.
vi.mock("../../components/settings/BrokerConnectionCard", () => ({
  BrokerConnectionCard: (props: any) => {
    const suffix = props.broker ?? "upstox";
    if (suffix === "upstox") {
      return (
        <div data-testid="upstox-token-card">
          <span>Upstox Analytics Token</span>
          <span data-testid="upstox-token-status-badge">
            {props.status?.connected ? "Configured" : "Not configured"}
          </span>
        </div>
      );
    }
    const isConnected = () =>
      props.status?.connected &&
      (props.status.expires_in_hours === null || props.status.expires_in_hours >= 0);
    return (
      <div data-testid={`${suffix}-connection-card`}>
        <span>{props.title ?? "Fyers Connection"}</span>
        <span data-testid={`${suffix}-status-badge`}>
          {isConnected() ? "Connected" : "Disconnected"}
        </span>
        {isConnected() ? (
          <button data-testid={`disconnect-${suffix}-btn`} onClick={() => props.onDisconnect()}>
            Disconnect
          </button>
        ) : (
          <button data-testid={`connect-${suffix}-btn`} onClick={() => props.onConnect()}>
            Connect
          </button>
        )}
        <button
          data-testid={`refresh-${suffix}-status-btn`}
          onClick={() => props.onRefresh()}
        >
          Refresh
        </button>
      </div>
    );
  },
}));

const renderSettings = (entry = "/") => {
  const history = createMemoryHistory();
  history.set({ value: entry, replace: true });
  return render(() => (
    <MemoryRouter history={history}>
      <Route
        path="/"
        component={() => (
          <UIProvider>
            <SettingsPage />
          </UIProvider>
        )}
      />
    </MemoryRouter>
  ));
};

const upstoxStatus = (connected: boolean) => ({
  connected,
  broker: "upstox",
  expires_in_hours: null,
  expires_at: null,
});

const fyersStatus = {
  connected: true,
  broker: "fyers",
  expires_in_hours: 24,
  expires_at: new Date().toISOString(),
};

describe("SettingsPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setupBrowserMocks();
    localStorage.removeItem("alphashri_ui_density");
    localStorage.removeItem("alphashri_show_market_ticker_v2");
    setDensity("compact");
    mockGetBrokerStatus.mockReset();
    mockConnectFyers.mockReset();
    mockDisconnectFyers.mockReset();
    mockGetBrokerStatus.mockImplementation((broker: string) =>
      Promise.resolve(broker === "fyers" ? fyersStatus : upstoxStatus(true)),
    );
  });

  afterEach(() => {
    cleanup();
  });

  it("renders settings page container", () => {
    mockGetBrokerStatus.mockResolvedValue(null);

    renderSettings();

    expect(screen.getByTestId("settings-page")).toBeInTheDocument();
  });

  it("uses an internal scroll region while the page frame stays fixed", () => {
    mockGetBrokerStatus.mockResolvedValue(null);

    renderSettings();

    const page = screen.getByTestId("settings-page");
    expect(page).toHaveClass("h-full", "min-h-0", "overflow-hidden");

    const scroll = screen.getByTestId("settings-scroll");
    expect(scroll).toHaveClass("flex-1", "min-h-0", "overflow-y-auto");
    expect(scroll).toHaveAttribute("role", "region");
    expect(scroll).toHaveAttribute("tabindex", "0");
    // Title stays outside the scroll region so it is always visible.
    expect(scroll).not.toContainElement(screen.getByText("Settings"));
  });

  it("renders settings page inside the app router", () => {
    mockGetBrokerStatus.mockResolvedValue(null);

    renderSettings();

    expect(screen.getByTestId("settings-page")).toBeInTheDocument();
  });

  it("keeps controls in a readable column instead of pinning them across the viewport", () => {
    mockGetBrokerStatus.mockResolvedValue(upstoxStatus(false));

    renderSettings();

    const column = screen.getByTestId("settings-form-column");
    expect(column).toHaveClass(
      "w-full",
      "grid",
      "grid-cols-1",
      "md:grid-cols-[minmax(0,1.6fr)_minmax(0,1fr)]",
    );
    expect(column.className).not.toMatch(/\bmax-w-\[\d+px\]/);
    expect(column).toContainElement(screen.getByTestId("upstox-token-card"));
    expect(column).toContainElement(screen.getByTestId("fyers-connection-card"));
    expect(column).toContainElement(screen.getByTestId("refresh-fyers-status-btn"));
    expect(column).toContainElement(screen.getByTestId("market-ticker-toggle"));
    expect(column).toContainElement(screen.getByTestId("density-control"));
    // No fixed pixel width: the same column stacks naturally at 390px.
    expect(column.className).not.toMatch(/(?:^|\s)w-\[\d+px\](?:\s|$)/);
  });

  it("renders page title", async () => {
    renderSettings();

    await waitFor(() => {
      expect(screen.getByText("Settings")).toBeInTheDocument();
    });
  });

  it("fetches broker status on mount", async () => {
    renderSettings();

    await waitFor(() => {
      // One card per broker (upstox + fyers).
      expect(mockGetBrokerStatus).toHaveBeenCalledTimes(2);
    });
    expect(mockGetBrokerStatus).toHaveBeenCalledWith("upstox");
    expect(mockGetBrokerStatus).toHaveBeenCalledWith("fyers");
  });

  it("renders the Upstox analytics token card", async () => {
    renderSettings();

    await waitFor(() => {
      expect(screen.getByText("Upstox Analytics Token")).toBeInTheDocument();
    });
  });

  it("displays configured status when the Upstox token is present", async () => {
    renderSettings();

    await waitFor(() => {
      expect(screen.getByTestId("upstox-token-status-badge")).toHaveTextContent("Configured");
    });
  });

  it("displays not-configured status when the Upstox token is absent", async () => {
    mockGetBrokerStatus.mockImplementation((broker: string) =>
      Promise.resolve(broker === "fyers" ? fyersStatus : upstoxStatus(false)),
    );

    renderSettings();

    await waitFor(() => {
      expect(screen.getByTestId("upstox-token-status-badge")).toHaveTextContent("Not configured");
    });
  });

  it("never exposes Upstox connect, disconnect or refresh controls", async () => {
    renderSettings();

    await waitFor(() => {
      expect(screen.getByTestId("upstox-token-card")).toBeInTheDocument();
    });
    expect(screen.queryByTestId("connect-upstox-btn")).not.toBeInTheDocument();
    expect(screen.queryByTestId("disconnect-upstox-btn")).not.toBeInTheDocument();
    expect(screen.queryByTestId("refresh-broker-status-btn")).not.toBeInTheDocument();
  });

  it("ignores the legacy upstox=connected query parameter", async () => {
    renderSettings("/?upstox=connected");

    await waitFor(() => {
      expect(mockGetBrokerStatus).toHaveBeenCalledTimes(2);
    });
    expect(mockAddNotification).not.toHaveBeenCalled();
  });

  it("still notifies and clears the fyers=connected query parameter", async () => {
    renderSettings("/?fyers=connected");

    await waitFor(() => {
      expect(mockAddNotification).toHaveBeenCalledWith({
        type: "success",
        message: "Fyers connected successfully!",
        duration: 5000,
      });
    });
    expect(mockGetBrokerStatus).toHaveBeenCalled();
  });

  it("keeps the Fyers connect interaction", async () => {
    mockGetBrokerStatus.mockImplementation((broker: string) =>
      Promise.resolve(broker === "fyers" ? { ...fyersStatus, connected: false } : upstoxStatus(false)),
    );

    renderSettings();

    await waitFor(() => {
      expect(screen.getByTestId("connect-fyers-btn")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId("connect-fyers-btn"));
    expect(mockConnectFyers).toHaveBeenCalledTimes(1);
  });

  it("shows success notification on successful Fyers disconnect", async () => {
    mockDisconnectFyers.mockResolvedValue({});

    renderSettings();

    await waitFor(() => {
      expect(screen.getByTestId("disconnect-fyers-btn")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId("disconnect-fyers-btn"));

    await waitFor(() => {
      expect(mockAddNotification).toHaveBeenCalledWith({
        type: "success",
        message: "Fyers disconnected successfully",
        duration: 5000,
      });
    });
  });

  it("shows error notification on failed Fyers disconnect", async () => {
    mockDisconnectFyers.mockRejectedValue(new Error("Failed"));

    renderSettings();

    await waitFor(() => {
      expect(screen.getByTestId("disconnect-fyers-btn")).toBeInTheDocument();
    });
    fireEvent.click(screen.getByTestId("disconnect-fyers-btn"));

    await waitFor(() => {
      expect(mockAddNotification).toHaveBeenCalledWith({
        type: "error",
        message: "Failed to disconnect Fyers",
        duration: 5000,
      });
    });
  });

  it("polls broker status every minute", async () => {
    const setIntervalSpy = vi.spyOn(global, "setInterval");

    renderSettings();

    await waitFor(() => {
      expect(setIntervalSpy).toHaveBeenCalledWith(expect.any(Function), 60000);
    });

    setIntervalSpy.mockRestore();
  });

  it("renders market ticker toggle section", async () => {
    renderSettings();

    await waitFor(() => {
      expect(screen.getByText("Market Ticker")).toBeInTheDocument();
    });
  });

  it("shows market ticker toggle checked by default", async () => {
    renderSettings();

    await waitFor(() => {
      expect(screen.getByRole("switch")).toBeChecked();
    });
  });

  it("updates market ticker preference when toggle is changed", async () => {
    renderSettings();

    await waitFor(() => {
      expect(screen.getByRole("switch")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId("market-ticker-toggle"));

    expect(localStorage.getItem("alphashri_show_market_ticker_v2")).toBe("false");
  });

  it("renders table density control defaulting to Compact", async () => {
    localStorage.removeItem("alphashri_ui_density");

    renderSettings();

    await waitFor(() => {
      expect(screen.getByTestId("density-control")).toBeInTheDocument();
    });
    expect(screen.getByRole("button", { name: "Compact" })).toHaveAttribute("aria-pressed", "true");
  });

  it("persists Comfortable density to localStorage when selected", async () => {
    localStorage.removeItem("alphashri_ui_density");

    renderSettings();

    await waitFor(() => {
      expect(screen.getByTestId("density-control")).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole("button", { name: "Comfortable" }));

    await waitFor(() => {
      expect(localStorage.getItem("alphashri_ui_density")).toBe("comfortable");
    });
  });
});

async function setHoliday(date: string, description: string) {
  vi.mocked(fetchHolidays).mockResolvedValueOnce([{ date, description, type: "trading" }]);
  resetHolidays();
  await loadHolidays();
}

describe("SettingsPage — broker-status poll session guard", () => {
  const brokerStatus = upstoxStatus(false);

  beforeEach(() => {
    vi.clearAllMocks();
    setupBrowserMocks();
    localStorage.removeItem("alphashri_ui_density");
    localStorage.removeItem("alphashri_show_market_ticker_v2");
    setDensity("compact");
    mockGetBrokerStatus.mockReset();
    mockGetBrokerStatus.mockResolvedValue(brokerStatus);
    vi.useFakeTimers();
    clock.now = new Date("2026-11-16T05:30:00Z");
    delete (window as any).__E2E_MOCK_MARKET_OPEN__;
    vi.mocked(fetchHolidays).mockResolvedValue([]);
    resetHolidays();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  async function mountAndRecordInitialCalls(): Promise<number> {
    renderSettings();
    await Promise.resolve();
    await Promise.resolve();
    return mockGetBrokerStatus.mock.calls.length;
  }

  it("skips the 60s broker poll at 17:11 IST on a weekday", async () => {
    clock.now = new Date("2026-11-16T11:41:00Z"); // Monday 17:11 IST
    expect(await mountAndRecordInitialCalls()).toBe(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mockGetBrokerStatus).toHaveBeenCalledTimes(2);
  });

  it("runs the 60s broker poll at 11:00 IST on a weekday", async () => {
    expect(await mountAndRecordInitialCalls()).toBe(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mockGetBrokerStatus).toHaveBeenCalledTimes(4);
  });

  it("skips the 60s broker poll on a holiday at 11:00 IST", async () => {
    clock.now = new Date("2026-01-26T05:30:00Z"); // Republic Day, Monday 11:00 IST
    await setHoliday("2026-01-26", "Republic Day");
    expect(await mountAndRecordInitialCalls()).toBe(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mockGetBrokerStatus).toHaveBeenCalledTimes(2);
  });

  it("__E2E_MOCK_MARKET_OPEN__ runs the 60s poll even on a holiday at 11:00 IST", async () => {
    clock.now = new Date("2026-01-26T05:30:00Z");
    await setHoliday("2026-01-26", "Republic Day");
    (window as any).__E2E_MOCK_MARKET_OPEN__ = true;
    expect(await mountAndRecordInitialCalls()).toBe(2);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(mockGetBrokerStatus).toHaveBeenCalledTimes(4);
    delete (window as any).__E2E_MOCK_MARKET_OPEN__;
  });
});
