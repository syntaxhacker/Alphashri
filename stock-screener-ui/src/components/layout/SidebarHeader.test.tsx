// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import { UIProvider } from "@/ui";
import { SidebarHeader, type SidebarHeaderProps } from "./SidebarHeader";

vi.mock("../news/NewsPanel", () => ({
  default: () => <div data-testid="news-panel-mock" />,
}));

vi.mock("./MarketTicker", () => ({
  MarketStatus: () => <div data-testid="market-status-mock" />,
  MarketTicker: () => <div data-testid="market-ticker-mock" />,
}));

function renderHeader(props: Partial<SidebarHeaderProps> = {}) {
  const onOpenNotifications = props.onOpenNotifications ?? vi.fn();
  const onToggleCollapse = props.onToggleCollapse ?? vi.fn();
  render(() => (
    <UIProvider>
      <SidebarHeader
        surgeTotal={0}
        onToggleCollapse={onToggleCollapse}
        onOpenNotifications={onOpenNotifications}
        {...props}
      />
    </UIProvider>
  ));
  return { onOpenNotifications, onToggleCollapse };
}

describe("SidebarHeader notifier bell (V503)", () => {
  afterEach(() => cleanup());

  it("expanded rail: combined surge + notifier badge with generalised aria-label", async () => {
    renderHeader({ surgeTotal: 2, notifierUnread: 3 });
    const bell = await screen.findByTestId("notif-bell");
    expect(screen.getByTestId("notif-badge")).toHaveTextContent("5");
    expect(bell).toHaveAttribute("aria-label", "Notifications, 5 unread");
  });

  it("expanded rail: badge and aria cap at 99+", async () => {
    renderHeader({ surgeTotal: 60, notifierUnread: 60 });
    const bell = await screen.findByTestId("notif-bell");
    expect(screen.getByTestId("notif-badge")).toHaveTextContent("99+");
    expect(bell).toHaveAttribute("aria-label", "Notifications, 99+ unread");
  });

  it("expanded rail: badge hidden at zero unread in combined mode", async () => {
    renderHeader({ surgeTotal: 0, notifierUnread: 0 });
    const bell = await screen.findByTestId("notif-bell");
    expect(bell).toHaveAttribute("aria-label", "Notifications");
    expect(screen.queryByTestId("notif-badge")).not.toBeInTheDocument();
  });

  it("collapsed rail keeps the bell with its badge under the expand toggle", async () => {
    renderHeader({ rail: true, surgeTotal: 1, notifierUnread: 4 });
    const bell = await screen.findByTestId("notif-bell");
    expect(bell).toHaveAttribute("aria-label", "Notifications, 5 unread");
    expect(screen.getByTestId("notif-badge")).toHaveTextContent("5");
    expect(screen.getByTestId("sidebar-collapse-toggle")).toBeInTheDocument();
    expect(screen.queryByTestId("app-logo")).not.toBeInTheDocument();
  });

  it("legacy surge-only mode (no notifierUnread) keeps the 9+ badge and today label", async () => {
    renderHeader({ surgeTotal: 15 });
    const bell = await screen.findByTestId("notif-bell");
    expect(screen.getByTestId("notif-badge")).toHaveTextContent("9+");
    expect(bell).toHaveAttribute("aria-label", "Notifications, 15 unread today");
  });

  it("bell click opens notifications and reflects the open state", async () => {
    const { onOpenNotifications } = renderHeader({
      surgeTotal: 0,
      notifierUnread: 1,
      notificationsOpen: true,
    });
    const bell = await screen.findByTestId("notif-bell");
    expect(bell).toHaveAttribute("aria-expanded", "true");
    await fireEvent.click(bell);
    expect(onOpenNotifications).toHaveBeenCalledTimes(1);
  });
});
