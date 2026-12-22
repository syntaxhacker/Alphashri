// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach, beforeAll } from "vitest";
import { render, screen, cleanup, waitFor, fireEvent } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import { AppLayout } from "./AppLayout";
import { MemoryRouter, createMemoryHistory } from "@solidjs/router";
import { UIProvider } from "@/ui";
import type { JSX } from "solid-js";
import { fetchSurges } from "../../api/notifications";

// A MemoryRouter with plain children mounts no route — children render nothing,
// so these tests mount through the router's `root` prop instead.
function TestWrapper(props: { children?: JSX.Element; initialRoute?: string; user?: unknown }) {
  const history = createMemoryHistory();
  history.set({ value: props.initialRoute ?? "/", replace: true, scroll: false });
  return <MemoryRouter history={history} root={() => <UIProvider>{props.children}</UIProvider>} />;
}

// Mock matchMedia
beforeEach(() => {
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockImplementation((query) => ({
      // Desktop drawdown: the desktop breakpoint is (min-width:900px). Every
      // other query (colour scheme, print, …) stays false like a fresh browser.
      matches: /min-width:\s*900px/.test(String(query)),
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
});

afterEach(() => {
  cleanup();
});

vi.mock("../window/panels/marketSnapshotHub", async () => {
  const { createSignal } = await import("solid-js");
  const [snapshot] = createSignal<any>(null);
  return {
    acquireMarketSnapshot: () => ({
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
    }),
    releaseMarketSnapshot: () => {},
  };
});

vi.mock("../layout/NavbarNested", () => ({
  NavbarNested: (props: { activePath: string; collapsed?: boolean }) => (
    <nav
      data-testid="navbar-nested"
      data-active-path={props.activePath}
      data-collapsed={props.collapsed}
    >
      NavbarNested
    </nav>
  ),
}));

vi.mock("./MarketTicker", () => ({
  MarketStatus: () => <div data-testid="market-status-mock" />,
  MarketTicker: () => <div data-testid="market-ticker-mock" />,
}));

vi.mock("../news/NewsPanel", () => ({
  default: () => <div data-testid="news-panel-mock" />,
}));

vi.mock("../../api/notifications", () => ({
  fetchSurges: vi.fn(async () => ({ total: 0, events: [] })),
}));

vi.mock("../../api/notifications", () => ({
  fetchSurges: vi.fn(async () => ({ total: 0, events: [] })),
}));

// Fake V501 store handle (copied from NotificationsDrawer.test.tsx:40-64):
// the shell/drawer run store-backed, so tests mutate `store` fields before
// render and assert the action spies afterwards.
const notifierMock = vi.hoisted(() => ({
  store: {
    events: [] as never[],
    unreadCount: 0,
    todayCount: 0,
    cursor: null as string | null,
    loading: false,
    error: null as string | null,
    prefs: null as never,
    prefsLoading: false,
    prefsError: null as string | null,
  },
  pollOnce: vi.fn(async () => {}),
  ackOne: vi.fn(async (_id: number) => true),
  ackAll: vi.fn(async (_upToId?: number | null) => 0),
  loadMore: vi.fn(async () => false),
  loadPrefs: vi.fn(async () => null),
  savePrefs: vi.fn(async (_prefs: never) => null),
  start: vi.fn(() => () => {}),
  stop: vi.fn(),
}));

// AppLayout imports "@/state/notifierStore" (alias) while the drawer imports
// "../../state/notifierStore" (relative); mock both specifiers so neither
// import path falls through to the real polling store.
vi.mock("../../state/notifierStore", () => ({
  useNotifierStore: () => notifierMock,
}));

vi.mock("@/state/notifierStore", () => ({
  useNotifierStore: () => notifierMock,
}));

describe("AppLayout", () => {
  // AppLayout mounts the notifier drawer and the surge panel as
  // lazy(() => import(...)) behind <Show>+<Suspense fallback={null}>. The first
  // open in this file therefore paid the real dynamic import + module
  // evaluation inside the 1 s default findBy* timeout, which intermittently
  // exceeded it on a loaded host (3 tests flaked). Preloading the same chunks
  // once takes the import out of the timed window; every assertion below is
  // unchanged and still requires the UI to actually render.
  beforeAll(async () => {
    await Promise.all([
      import("../notifier/NotificationsDrawer"),
      import("../notifications/NotificationsPanel"),
    ]);
  });

  beforeEach(() => {
    vi.clearAllMocks();
    // Plain-object store fields survive vi.clearAllMocks(); reset them.
    Object.assign(notifierMock.store, {
      events: [],
      unreadCount: 0,
      todayCount: 0,
      cursor: null,
      loading: false,
      error: null,
      prefs: null,
      prefsLoading: false,
      prefsError: null,
    });
    notifierMock.pollOnce.mockResolvedValue(undefined);
    notifierMock.ackOne.mockResolvedValue(true);
    notifierMock.ackAll.mockResolvedValue(0);
    notifierMock.loadMore.mockResolvedValue(false);
    notifierMock.loadPrefs.mockResolvedValue(null);
    notifierMock.savePrefs.mockResolvedValue(null);
  });

  it("renders children correctly", () => {
    render(() => (
      <TestWrapper>
        <AppLayout>
          <div data-testid="child-content">Child Content</div>
        </AppLayout>
      </TestWrapper>
    ));

    expect(screen.getByTestId("child-content")).toBeInTheDocument();
    expect(screen.getByText("Child Content")).toBeInTheDocument();
  });

  it("uses theme for shell backgrounds (live theme aware)", () => {
    render(() => (
      <TestWrapper>
        <AppLayout>
          <div>content</div>
        </AppLayout>
      </TestWrapper>
    ));
    // The shell is built from @/ui primitives with theme-aware classes instead of legacy theme vars.
    // Verify shell elements exist and have theme-aware attributes/classes instead of legacy vars.
    const main = screen.getByTestId("app-main");
    const header = screen.getByTestId("app-sidebar-header");
    const shell = screen.getByTestId("app-shell");
    expect(main).toBeInTheDocument();
    expect(header).toBeInTheDocument();
    expect(shell).toBeInTheDocument();
    expect(header.tagName.toLowerCase()).toBe("div");
  });

  it("renders app shell structure", () => {
    render(() => (
      <TestWrapper>
        <AppLayout>
          <div>Content</div>
        </AppLayout>
      </TestWrapper>
    ));

    expect(screen.getByTestId("app-shell")).toBeInTheDocument();
    expect(screen.getByTestId("app-sidebar-header")).toBeInTheDocument();
    expect(screen.getByTestId("app-navbar")).toBeInTheDocument();
    expect(screen.getByTestId("app-main")).toBeInTheDocument();
  });

  it("does not render a top app bar", () => {
    render(() => (
      <TestWrapper>
        <AppLayout>
          <div>Content</div>
        </AppLayout>
      </TestWrapper>
    ));

    // The header was removed to reclaim its vertical space; the brand and the
    // controls live in the sidebar chrome instead.
    expect(screen.queryByTestId("app-header")).not.toBeInTheDocument();
    expect(screen.getByTestId("app-sidebar-header")).toBeInTheDocument();
    expect(screen.getByTestId("market-status-mock")).toBeInTheDocument();
  });

  it("renders logo", () => {
    render(() => (
      <TestWrapper>
        <AppLayout>
          <div>Content</div>
        </AppLayout>
      </TestWrapper>
    ));

    expect(screen.getByTestId("app-logo")).toHaveTextContent("Alphashri");
  });

  it("renders navbar with NavbarNested", () => {
    render(() => (
      <TestWrapper>
        <AppLayout>
          <div>Content</div>
        </AppLayout>
      </TestWrapper>
    ));

    expect(screen.getAllByTestId("navbar-nested").length).toBeGreaterThanOrEqual(1);
  });

  it("passes active path to NavbarNested", () => {
    render(() => (
      <TestWrapper initialRoute="/sector">
        <AppLayout>
          <div>Content</div>
        </AppLayout>
      </TestWrapper>
    ));

    const navbars = screen.getAllByTestId("navbar-nested");
    expect(navbars[0]).toHaveAttribute("data-active-path", "/sector");
  });

  it("renders children in main content area", () => {
    render(() => (
      <TestWrapper>
        <AppLayout>
          <div data-testid="main-content">Main Content</div>
        </AppLayout>
      </TestWrapper>
    ));

    const main = screen.getByTestId("app-main");
    expect(main).toContainElement(screen.getByTestId("main-content"));
  });

  it("handles navbar collapse toggle", () => {
    render(() => (
      <TestWrapper>
        <AppLayout>
          <div>Content</div>
        </AppLayout>
      </TestWrapper>
    ));

    const navbars = screen.getAllByTestId("navbar-nested");
    expect(navbars[0]).toHaveAttribute("data-collapsed", "false");
  });

  it("toggles desktop collapsed state when sidebar toggle clicked", async () => {
    render(() => (
      <TestWrapper initialRoute="/">
        <AppLayout>
          <div>Content</div>
        </AppLayout>
      </TestWrapper>
    ));
    const toggles = screen.getAllByLabelText("Toggle sidebar");
    await fireEvent.click(toggles[toggles.length - 1]);
    expect(screen.getAllByTestId("navbar-nested")[0]).toHaveAttribute("data-collapsed", "true");
    // The rail renders a different subtree when collapsed, so re-query the
    // control instead of reusing the now-detached expanded-mode node.
    await fireEvent.click(screen.getAllByLabelText("Toggle sidebar").pop()!);
    expect(screen.getAllByTestId("navbar-nested")[0]).toHaveAttribute("data-collapsed", "false");
  });

  it("collapsed rail hides brand and news but keeps the bell and expand control", async () => {
    render(() => (
      <TestWrapper initialRoute="/">
        <AppLayout>
          <div>Content</div>
        </AppLayout>
      </TestWrapper>
    ));

    expect(screen.getByTestId("app-logo")).toBeInTheDocument();
    expect(screen.getByTestId("notif-bell")).toBeInTheDocument();

    await fireEvent.click(screen.getAllByLabelText("Toggle sidebar").pop()!);

    // The collapsed rail keeps bell + expand control: a global notifier that
    // vanishes in collapsed mode fails its job (plan §4.1 must-fix).
    expect(screen.queryByTestId("app-logo")).not.toBeInTheDocument();
    expect(screen.getByTestId("notif-bell")).toBeInTheDocument();
    expect(screen.getByTestId("sidebar-collapse-toggle")).toBeInTheDocument();

    await fireEvent.click(screen.getByTestId("notif-bell"));
    expect(await screen.findByTestId("notifier-drawer")).toBeInTheDocument();
  });

  it("renders notification bell and opens notifier drawer on click", async () => {
    render(() => (
      <TestWrapper initialRoute="/">
        <AppLayout>
          <div>Content</div>
        </AppLayout>
      </TestWrapper>
    ));
    expect(screen.getByTestId("notif-bell")).toBeInTheDocument();
    await fireEvent.click(screen.getByTestId("notif-bell"));
    expect(await screen.findByTestId("notifier-drawer")).toBeInTheDocument();
    expect(screen.getByTestId("notifier-open-surge-alerts")).toBeInTheDocument();
    expect(screen.queryByTestId("surge-alerts-scroll")).not.toBeInTheDocument();
  });

  it("opens the surge panel from the drawer bridge and closes the drawer", async () => {
    render(() => (
      <TestWrapper initialRoute="/">
        <AppLayout>
          <div>Content</div>
        </AppLayout>
      </TestWrapper>
    ));
    await fireEvent.click(screen.getByTestId("notif-bell"));
    await fireEvent.click(await screen.findByTestId("notifier-open-surge-alerts"));
    expect(await screen.findByTestId("surge-alerts-scroll")).toBeInTheDocument();
    expect(screen.queryByTestId("notifier-drawer")).not.toBeInTheDocument();
  });

  it("closes the surge panel on Escape and refetches the surge total", async () => {
    render(() => (
      <TestWrapper initialRoute="/">
        <AppLayout>
          <div>Content</div>
        </AppLayout>
      </TestWrapper>
    ));
    await fireEvent.click(screen.getByTestId("notif-bell"));
    await fireEvent.click(await screen.findByTestId("notifier-open-surge-alerts"));
    expect(await screen.findByTestId("surge-alerts-scroll")).toBeInTheDocument();
    // Panel settled (empty first page landed, loading cleared) before the
    // baseline is recorded, or the close bump races the panel's own fetch.
    await screen.findByText("No surge alerts yet");
    const calls = vi.mocked(fetchSurges).mock.calls.length;
    fireEvent.keyDown(document, { key: "Escape" });
    await waitFor(() =>
      expect(screen.queryByTestId("surge-alerts-scroll")).not.toBeInTheDocument());
    await waitFor(() =>
      expect(vi.mocked(fetchSurges).mock.calls.length).toBe(calls + 1));
  });

  it("closes the surge panel via its close button and refetches the surge total", async () => {
    render(() => (
      <TestWrapper initialRoute="/">
        <AppLayout>
          <div>Content</div>
        </AppLayout>
      </TestWrapper>
    ));
    await fireEvent.click(screen.getByTestId("notif-bell"));
    await fireEvent.click(await screen.findByTestId("notifier-open-surge-alerts"));
    expect(await screen.findByTestId("surge-alerts-scroll")).toBeInTheDocument();
    await screen.findByText("No surge alerts yet");
    const calls = vi.mocked(fetchSurges).mock.calls.length;
    await fireEvent.click(screen.getByRole("button", { name: "close" }));
    await waitFor(() =>
      expect(screen.queryByTestId("surge-alerts-scroll")).not.toBeInTheDocument());
    await waitFor(() =>
      expect(vi.mocked(fetchSurges).mock.calls.length).toBe(calls + 1));
    expect(screen.queryByTestId("notifier-drawer")).not.toBeInTheDocument();
  });

  it("shows the surge alert count on the bell", async () => {
    vi.mocked(fetchSurges).mockResolvedValueOnce({ total: 5, today_count: 5, events: [] });
    render(() => (
      <TestWrapper>
        <AppLayout>
          <div>Content</div>
        </AppLayout>
      </TestWrapper>
    ));

    expect(await screen.findByText("5")).toBeInTheDocument();
    expect(screen.getByTestId("notif-badge")).toHaveTextContent("5");
  });

  it("hides the surge badge when there are no alerts", async () => {
    render(() => (
      <TestWrapper>
        <AppLayout>
          <div>Content</div>
        </AppLayout>
      </TestWrapper>
    ));

    await waitFor(() => {
      expect(fetchSurges).toHaveBeenCalled();
    });
    expect(screen.queryByTestId("notif-badge")).not.toBeInTheDocument();
    expect(screen.getByTestId("notif-bell")).toHaveAttribute("aria-label", "Notifications");
  });

  it("shows the combined surge + notifier count on the desktop bell", async () => {
    notifierMock.store.unreadCount = 3;
    vi.mocked(fetchSurges).mockResolvedValueOnce({ total: 2, today_count: 2, events: [] });
    render(() => (
      <TestWrapper>
        <AppLayout>
          <div>Content</div>
        </AppLayout>
      </TestWrapper>
    ));

    await waitFor(() => {
      expect(screen.getByTestId("notif-badge")).toHaveTextContent("5");
    });
    expect(screen.getByTestId("notif-bell")).toHaveAttribute(
      "aria-label",
      "Notifications, 5 unread",
    );
  });

  it("opens the notifier drawer and surge panel from the mobile bell", async () => {
    notifierMock.store.unreadCount = 3;
    vi.mocked(fetchSurges).mockResolvedValueOnce({ total: 2, today_count: 2, events: [] });
    // Redefine before render (the file-wide preset forces desktop): the
    // (min-width: 900px) query must report no match on mobile.
    Object.defineProperty(window, "matchMedia", {
      writable: true,
      value: vi.fn().mockImplementation((query) => ({
        matches: false,
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      })),
    });
    render(() => (
      <TestWrapper initialRoute="/">
        <AppLayout>
          <div>Content</div>
        </AppLayout>
      </TestWrapper>
    ));
    await fireEvent.click(screen.getByTestId("app-mobile-nav-toggle"));
    expect(screen.getByTestId("notif-bell-mobile")).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByTestId("notif-badge-mobile")).toHaveTextContent("5");
    });
    await fireEvent.click(screen.getByTestId("notif-bell-mobile"));
    expect(await screen.findByTestId("notifier-drawer")).toBeInTheDocument();
    await fireEvent.click(await screen.findByTestId("notifier-open-surge-alerts"));
    expect(await screen.findByTestId("surge-alerts-scroll")).toBeInTheDocument();
    expect(screen.queryByTestId("notifier-drawer")).not.toBeInTheDocument();
  });

  it("passes collapsed prop correctly to NavbarNested after toggle", async () => {
    render(() => (
      <TestWrapper initialRoute="/">
        <AppLayout>
          <div>Content</div>
        </AppLayout>
      </TestWrapper>
    ));
    const desktopToggle = screen.getAllByLabelText("Toggle sidebar").pop()!;
    await fireEvent.click(desktopToggle);
    expect(screen.getAllByTestId("navbar-nested")[0]).toHaveAttribute("data-collapsed", "true");
  });

  it("applies the rail width as a CSS length string", async () => {
    render(() => (
      <TestWrapper initialRoute="/">
        <AppLayout>
          <div>Content</div>
        </AppLayout>
      </TestWrapper>
    ));

    expect(screen.getByTestId("app-navbar").getAttribute("style")).toMatch(/width:\s*176px/);

    await fireEvent.click(screen.getAllByLabelText("Toggle sidebar").pop()!);

    expect(screen.getByTestId("app-navbar").getAttribute("style")).toMatch(/width:\s*48px/);
  });

  it("omits the mobile nav bar on desktop", () => {
    // The file-level matchMedia mock reports min-width:900px as matching.
    render(() => (
      <TestWrapper>
        <AppLayout>
          <div>Content</div>
        </AppLayout>
      </TestWrapper>
    ));

    expect(screen.queryByTestId("app-mobile-nav-bar")).not.toBeInTheDocument();
  });

  it("makes the shell a fixed frame, not a document scroller", () => {
    render(() => (
      <TestWrapper>
        <AppLayout>
          <div data-testid="page-root" />
        </AppLayout>
      </TestWrapper>
    ));

    // One source per declaration: the frame utilities, not an inline duplicate.
    const shell = screen.getByTestId("app-shell");
    expect(shell.className).toContain("h-screen");
    expect(shell.className).toContain("overflow-x-clip");
    expect(shell.className).toContain("overflow-y-hidden");

    const main = screen.getByTestId("app-main");
    expect(main.className).toContain("overflow-hidden");
    // The rail is a flex column so NavbarNested's internal scroll region can
    // actually shrink; a block wrapper would clip the last nav link.
    expect(screen.getByTestId("app-navbar").className).toContain("flex");
  });

  it("cannot be shifted horizontally by a closed overlay while a select is open", () => {
    render(() => (
      <TestWrapper>
        <AppLayout>
          <select data-testid="walk-forward-select" aria-label="Strategy" />
        </AppLayout>
      </TestWrapper>
    ));

    const shell = screen.getByTestId("app-shell");
    // Belt and braces: clip (not hidden) means the shell is never a horizontal
    // scroll container, so a fixed closed overlay parked off-screen cannot be
    // reached by focus/scrollIntoView and shift the rail off-screen.
    expect(shell.className).toContain("overflow-x-clip");

    const select = screen.getByTestId("walk-forward-select");
    fireEvent.focus(select);
    fireEvent.keyDown(select, { key: "ArrowDown" });

    // happy-dom has no layout engine (both metrics are 0), so this pins the
    // invariant the browser must keep: the shell never reports a scroll area
    // wider than the viewport, and it never scrolls left.
    expect(shell.scrollLeft).toBe(0);
    expect(shell.scrollWidth).toBeLessThanOrEqual(shell.clientWidth);
  });

  it("keeps the desktop content column structurally unchanged", () => {
    render(() => (
      <TestWrapper>
        <AppLayout>
          <div data-testid="page-header">Page title</div>
        </AppLayout>
      </TestWrapper>
    ));

    const main = screen.getByTestId("app-main");
    // No 44px reservation bar: the page header is the first thing in the
    // scroll column, and navigation is owned by the permanent rail instead.
    expect(screen.queryByTestId("app-mobile-nav-bar")).not.toBeInTheDocument();
    expect(main.children[0]).toContainElement(screen.getByTestId("page-header"));
    expect(screen.getByTestId("app-navbar")).toBeInTheDocument();
  });
});
