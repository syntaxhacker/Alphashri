// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import AdminPage from "./AdminPage";
import { setupBrowserMocks } from "../test-utils/setupBrowser";

const { mockAuth } = vi.hoisted(() => ({
  mockAuth: { user: null as { id: number; email: string; is_admin?: boolean } | null },
}));

vi.mock("../components/auth/AuthProvider", () => ({
  useAuth: () => ({ user: mockAuth.user }),
}));

// The @/ui Box/Flex/... stubs from src/pages/solidTestStubs.tsx render as
// intrinsic elements; page tests exercise page wiring, not the theme runtime.
// Minimal faithful Tabs mock with the compound API
// (Tabs / Tabs.Tab / Tabs.Panel) and the same testids.
vi.mock("@/ui", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  const { uiLayoutStub } = await import("@/pages/solidTestStubs");
  const { createSignal, Show } = await import("solid-js");
  const stubbed = await uiLayoutStub(actual);

  let currentTabs: {
    value: () => string | null | undefined;
    set: (v: string | null) => void;
  } | null = null;

  const Tabs = (props: any) => {
    const [value, setValue] = createSignal<string | null>(props.defaultValue ?? null);
    currentTabs = { value, set: setValue };
    return <>{props.children}</>;
  };
  const TabsList = (props: any) => (
    <div role="tablist" data-testid={props["data-testid"]} className={props.className}>
      {props.children}
    </div>
  );
  const Tab = (props: any) => (
    <button
      role="tab"
      aria-selected={currentTabs?.value() === props.value}
      data-testid={props["data-testid"]}
      onClick={() => currentTabs?.set(props.value)}
    >
      {props.children}
    </button>
  );
  const Panel = (props: any) => (
    <Show when={currentTabs?.value() === props.value}>
      <div role="tabpanel" data-testid={props["data-testid"]} className={props.className}>
        {props.children}
      </div>
    </Show>
  );

  const TabsMock = Object.assign(Tabs, { List: TabsList, Tab, Panel });

  return { ...stubbed, Tabs: TabsMock };
});

// Mock the admin panel components
vi.mock("./admin/LLMStatsPanel", () => ({
  LLMStatsPanel: () => <div data-testid="llm-stats-panel">LLM Stats Content</div>,
}));

vi.mock("./admin/Admin52wRangePanel", () => ({
  Admin52wRangePanel: () => <div data-testid="admin-52w-range-panel-mock" />,
}));

vi.mock("./admin/NewsQueuePanel", () => ({
  NewsQueuePanel: () => <div data-testid="news-queue-panel-mock" />,
}));

vi.mock("./admin/AdminPatternTimeframesPanel", () => ({
  AdminPatternTimeframesPanel: () => <div data-testid="admin-pattern-timeframes-panel-mock" />,
}));

vi.mock("../components/patterns/PatternImageManager", () => ({
  PatternImageManager: () => <div data-testid="pattern-image-manager-mock" />,
}));

describe("AdminPage", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setupBrowserMocks();
    mockAuth.user = { id: 1, email: "admin@test.com", is_admin: true };
  });

  afterEach(() => {
    cleanup();
  });

  it("renders the admin page with tabs", () => {
    render(() => <AdminPage />);
    expect(screen.getByText("Admin")).toBeInTheDocument();
    expect(screen.getByText("LLM stats")).toBeInTheDocument();
    expect(screen.getByText("LevelBook refresh")).toBeInTheDocument();
    expect(screen.getByText("Pattern timeframes")).toBeInTheDocument();
    expect(screen.getByText("News Queue")).toBeInTheDocument();
  });

  it("shows LLM stats tab by default", () => {
    render(() => <AdminPage />);
    expect(screen.getByTestId("llm-stats-panel")).toBeInTheDocument();
  });

  it("keeps the admin frame fixed and scrolls each panel internally", () => {
    render(() => <AdminPage />);

    const page = screen.getByTestId("admin-page");
    expect(page).toHaveClass("h-full", "min-h-0", "flex-col", "overflow-hidden");
    expect(screen.getByTestId("admin-tabs")).toBeInTheDocument();

    const tabScroller = screen.getByLabelText("Admin tabs");
    expect(tabScroller).toHaveClass("overflow-x-auto");
    expect(tabScroller).toHaveAttribute("role", "region");
  });

  it("switches to 52W tab", () => {
    render(() => <AdminPage />);
    fireEvent.click(screen.getByTestId("admin-tab-52w"));
    expect(screen.getByTestId("admin-52w-range-panel-mock")).toBeInTheDocument();
  });

  it("switches to News Queue tab", () => {
    render(() => <AdminPage />);
    fireEvent.click(screen.getByTestId("admin-tab-news-queue"));
    expect(screen.getByTestId("news-queue-panel-mock")).toBeInTheDocument();
  });

  it("renders a compact header without a page description", () => {
    render(() => <AdminPage />);
    expect(screen.getByText("Admin")).toBeInTheDocument();
    expect(screen.queryByText(/LLM telemetry/)).not.toBeInTheDocument();
  });

  it("shows the full console to an admin", () => {
    render(() => <AdminPage />);
    expect(screen.getByTestId("admin-tabs")).toBeInTheDocument();
    expect(screen.getByTestId("llm-stats-panel")).toBeInTheDocument();
    expect(screen.queryByTestId("admin-denied")).not.toBeInTheDocument();
  });

  it("denies a non-admin with no admin controls and a link back", () => {
    mockAuth.user = { id: 2, email: "user@test.com", is_admin: false };

    render(() => <AdminPage />);

    expect(screen.getByTestId("admin-denied")).toHaveTextContent("Access denied — admin only");
    expect(screen.getByRole("link", { name: /back to dashboard/i })).toHaveAttribute(
      "href",
      "/home",
    );
    expect(screen.queryByTestId("admin-tabs")).not.toBeInTheDocument();
    expect(screen.queryByTestId("llm-stats-panel")).not.toBeInTheDocument();
    expect(screen.queryByText("LevelBook refresh")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /refresh/i })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /clear logs/i })).not.toBeInTheDocument();
  });

  it("denies when the user flag is missing", () => {
    mockAuth.user = { id: 3, email: "legacy@test.com" };

    render(() => <AdminPage />);
    expect(screen.getByTestId("admin-denied")).toBeInTheDocument();
    expect(screen.queryByTestId("admin-tabs")).not.toBeInTheDocument();
  });
});
