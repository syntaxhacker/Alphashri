// @vitest-environment happy-dom
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import { UIProvider } from "@/ui";
import type { MarketSnapshot } from "@/types/marketScreener";
import { SidebarHeader, type SidebarHeaderProps } from "./SidebarHeader";

vi.mock("../news/NewsPanel", () => ({
  default: () => <div data-testid="news-panel-mock" />,
}));

vi.mock("./MarketTicker", () => ({
  MarketStatus: () => <div data-testid="market-status-mock" />,
  MarketTicker: () => <div data-testid="market-ticker-mock" />,
}));

const hubCtl = vi.hoisted(() => ({
  acquire: vi.fn(),
  release: vi.fn(),
  setSnapshot: null as ((snapshot: MarketSnapshot | null) => void) | null,
}));

vi.mock("../window/panels/marketSnapshotHub", async () => {
  const { createSignal } = await import("solid-js");
  const [snapshot, setSnapshot] = createSignal<MarketSnapshot | null>(null);
  hubCtl.setSnapshot = setSnapshot;
  return {
    acquireMarketSnapshot: (universe: string) => {
      hubCtl.acquire(universe);
      return {
        refs: 1,
        dispose: () => {},
        hook: {
          snapshot,
          rows: () => snapshot()?.rows ?? [],
          total: () => snapshot()?.total ?? 0,
          updateMode: () => snapshot()?.updateMode ?? null,
          asOf: () => snapshot()?.asOf ?? null,
          isLoading: () => false,
          error: () => null,
          refresh: () => {},
          lastUpdated: () => snapshot()?.asOf ?? null,
          stale: () => false,
          ageSec: () => null,
          warming: () => false,
        },
      };
    },
    releaseMarketSnapshot: (entry: unknown) => hubCtl.release(entry),
  };
});

function breadthSnapshot(advances: number, declines: number): MarketSnapshot {
  return {
    asOf: "2026-12-10T09:41:07+05:30",
    universe: "all_equity",
    total: advances + declines,
    updateMode: "streaming",
    rows: [],
    aggregates: { breadth: { advances, declines } },
  };
}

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
  beforeEach(() => {
    hubCtl.acquire.mockClear();
    hubCtl.release.mockClear();
    hubCtl.setSnapshot?.(null);
  });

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

describe("SidebarHeader breadth pill (V902)", () => {
  beforeEach(() => {
    hubCtl.acquire.mockClear();
    hubCtl.release.mockClear();
    hubCtl.setSnapshot?.(null);
  });

  afterEach(() => cleanup());

  it("expanded rail shows the pill from the hub snapshot beside the bell row", async () => {
    hubCtl.setSnapshot?.(breadthSnapshot(62, 38));
    renderHeader({ surgeTotal: 0, notifierUnread: 0 });
    const pill = await screen.findByTestId("market-breadth-pill");
    expect(pill).toHaveTextContent("▲ 62% advancing");
    expect(screen.getByTestId("notif-bell")).toBeInTheDocument();
    expect(hubCtl.acquire).toHaveBeenCalledWith("all_equity");
  });

  it("collapsed rail hides the pill (and never acquires the hub) but keeps the bell", async () => {
    hubCtl.setSnapshot?.(breadthSnapshot(62, 38));
    renderHeader({ rail: true, surgeTotal: 0, notifierUnread: 2 });
    expect(await screen.findByTestId("notif-bell")).toBeInTheDocument();
    expect(screen.queryByTestId("market-breadth-pill")).not.toBeInTheDocument();
    expect(hubCtl.acquire).not.toHaveBeenCalledWith("all_equity");
  });

  it("mobile drawer shows the pill under the mobile test id", async () => {
    hubCtl.setSnapshot?.(breadthSnapshot(30, 70));
    renderHeader({ mobile: true, surgeTotal: 0, notifierUnread: 0 });
    expect(await screen.findByTestId("market-breadth-pill-mobile")).toHaveTextContent(
      "▼ 30% advancing",
    );
  });
});
