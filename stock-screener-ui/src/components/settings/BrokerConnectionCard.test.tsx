// @vitest-environment happy-dom
import { describe, expect, test, vi, beforeEach, afterEach } from "vitest";
import { fireEvent, screen } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import { BrokerConnectionCard, formatExpiresIn, getStatusBadge } from "./BrokerConnectionCard";
import type { BrokerStatus } from "../../api/brokers";
import { setupBrowserMocks } from "../../test-utils/setupBrowser";
import { renderWithProviders } from "../../test-utils/renderWithProviders";

beforeEach(() => setupBrowserMocks());
afterEach(() => {
  vi.clearAllMocks();
});

const configuredToken: BrokerStatus = {
  connected: true,
  broker: "upstox",
  expires_in_hours: null,
  expires_at: null,
};

const missingToken: BrokerStatus = {
  connected: false,
  broker: "upstox",
  expires_in_hours: null,
  expires_at: null,
};

describe("BrokerConnectionCard helpers", () => {
  describe("formatExpiresIn", () => {
    test("formats hours and minutes correctly", () => {
      expect(formatExpiresIn(12.5)).toBe("12h 30m");
      expect(formatExpiresIn(1.0)).toBe("1h 0m");
      expect(formatExpiresIn(23.75)).toBe("23h 45m");
    });

    test("formats only minutes when less than 1 hour", () => {
      expect(formatExpiresIn(0.5)).toBe("30m");
      expect(formatExpiresIn(0.25)).toBe("15m");
      expect(formatExpiresIn(0.0)).toBe("0m");
    });

    test("returns empty string for null", () => {
      expect(formatExpiresIn(null)).toBe("");
    });
  });

  describe("getStatusBadge", () => {
    test("returns Unknown badge for null status", () => {
      renderWithProviders(() => getStatusBadge(null));
      expect(screen.getByText("Unknown")).toBeInTheDocument();
    });

    test("returns Disconnected badge when not connected", () => {
      renderWithProviders(() => getStatusBadge(missingToken));
      expect(screen.getByText("Disconnected")).toBeInTheDocument();
    });

    test("returns Connected badge when connected and not expired", () => {
      renderWithProviders(() => getStatusBadge(configuredToken));
      expect(screen.getByText("Connected")).toBeInTheDocument();
    });

    test("returns Expired badge when connected but expires_in_hours is negative", () => {
      renderWithProviders(() =>
        getStatusBadge({
          connected: true,
          broker: "fyers",
          expires_in_hours: -1,
          expires_at: new Date().toISOString(),
        }),
      );
      expect(screen.getByText("Expired")).toBeInTheDocument();
    });
  });
});

describe("BrokerConnectionCard — Upstox analytics token (informational)", () => {
  const baseProps = {
    status: null as BrokerStatus | null,
    loading: false,
  };

  test("renders card with Upstox Analytics Token title", () => {
    renderWithProviders(() => <BrokerConnectionCard {...baseProps} />);
    expect(screen.getByText("Upstox Analytics Token")).toBeInTheDocument();
  });

  test("shows configured state and copy when the token is present", () => {
    renderWithProviders(() => <BrokerConnectionCard {...baseProps} status={configuredToken} />);
    expect(screen.getByTestId("upstox-token-status-badge")).toHaveTextContent("Configured");
    expect(screen.getByText("Upstox analytics token configured.")).toBeInTheDocument();
  });

  test("shows plain-language guidance when the token is missing", () => {
    renderWithProviders(() => <BrokerConnectionCard {...baseProps} status={missingToken} />);
    expect(screen.getByTestId("upstox-token-status-badge")).toHaveTextContent("Not configured");
    expect(
      screen.getByText(
        "Upstox analytics token not configured — set it in the environment to load live data.",
      ),
    ).toBeInTheDocument();
  });

  test("shows a checking state while status is pending", () => {
    renderWithProviders(() => <BrokerConnectionCard {...baseProps} loading={true} />);
    expect(screen.getByTestId("upstox-token-status-badge")).toHaveTextContent("Checking");
    expect(screen.getByText("Checking the analytics token status.")).toBeInTheDocument();
  });

  test("has no connect, disconnect or refresh controls", () => {
    renderWithProviders(() => <BrokerConnectionCard {...baseProps} status={configuredToken} />);
    expect(screen.queryByTestId("connect-upstox-btn")).not.toBeInTheDocument();
    expect(screen.queryByTestId("disconnect-upstox-btn")).not.toBeInTheDocument();
    expect(screen.queryByTestId("refresh-broker-status-btn")).not.toBeInTheDocument();
    expect(screen.queryAllByRole("button")).toHaveLength(0);
  });

  test("does not call any callback when a legacy one is passed", () => {
    const onConnect = vi.fn();
    const onDisconnect = vi.fn();
    const onRefresh = vi.fn();
    renderWithProviders(() => (
      <BrokerConnectionCard
        {...baseProps}
        status={missingToken}
        onConnect={onConnect}
        onDisconnect={onDisconnect}
        onRefresh={onRefresh}
      />
    ));
    expect(onConnect).not.toHaveBeenCalled();
    expect(onDisconnect).not.toHaveBeenCalled();
    expect(onRefresh).not.toHaveBeenCalled();
  });
});

describe("BrokerConnectionCard — Fyers broker controls", () => {
  const fyersStatus: BrokerStatus = {
    connected: true,
    broker: "fyers",
    expires_in_hours: 12.5,
    expires_at: new Date().toISOString(),
  };

  test("renders Fyers title and connected badge", () => {
    renderWithProviders(() => (
      <BrokerConnectionCard
        broker="fyers"
        title="Fyers Connection"
        hint="Connect your Fyers account"
        status={fyersStatus}
        loading={false}
      />
    ));
    expect(screen.getByText("Fyers Connection")).toBeInTheDocument();
    expect(screen.getByTestId("fyers-status-badge")).toHaveTextContent("Connected");
  });

  test("keeps connect, disconnect and refresh interactions", () => {
    const onConnect = vi.fn();
    const onDisconnect = vi.fn();
    const onRefresh = vi.fn();
    const props = {
      broker: "fyers",
      title: "Fyers Connection",
      hint: "Connect your Fyers account",
      loading: false,
      onConnect,
      onDisconnect,
      onRefresh,
    };

    const disconnected = renderWithProviders(() => (
      <BrokerConnectionCard {...props} status={{ ...fyersStatus, connected: false }} />
    ));
    fireEvent.click(screen.getByTestId("connect-fyers-btn"));
    fireEvent.click(screen.getByTestId("refresh-fyers-status-btn"));
    expect(onConnect).toHaveBeenCalledTimes(1);
    expect(onRefresh).toHaveBeenCalledTimes(1);
    disconnected.unmount();

    renderWithProviders(() => <BrokerConnectionCard {...props} status={fyersStatus} />);
    fireEvent.click(screen.getByTestId("disconnect-fyers-btn"));
    expect(onDisconnect).toHaveBeenCalledTimes(1);
  });

  test("shows expires text when connected with expires_in_hours", () => {
    renderWithProviders(() => (
      <BrokerConnectionCard
        broker="fyers"
        title="Fyers Connection"
        status={fyersStatus}
        loading={false}
      />
    ));
    expect(screen.getByTestId("fyers-expires-text")).toBeInTheDocument();
    expect(screen.getByText("Expires in 12h 30m")).toBeInTheDocument();
  });

  test("shows hint text when Fyers is disconnected", () => {
    renderWithProviders(() => (
      <BrokerConnectionCard
        broker="fyers"
        title="Fyers Connection"
        hint="Connect your Fyers account to enable Fyers order flow (5-level depth)"
        status={{ ...fyersStatus, connected: false }}
        loading={false}
      />
    ));
    expect(
      screen.getByText("Connect your Fyers account to enable Fyers order flow (5-level depth)"),
    ).toBeInTheDocument();
  });

  test("shows data-loading attribute on Fyers buttons when loading", () => {
    renderWithProviders(() => (
      <BrokerConnectionCard
        broker="fyers"
        title="Fyers Connection"
        status={fyersStatus}
        loading={true}
      />
    ));
    expect(screen.getByTestId("disconnect-fyers-btn")).toHaveAttribute("data-loading");
    expect(screen.getByTestId("refresh-fyers-status-btn")).toHaveAttribute("data-loading");
  });
});
