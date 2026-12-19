// @vitest-environment happy-dom
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, cleanup, fireEvent } from "@solidjs/testing-library";
import "@testing-library/jest-dom/vitest";
import { NavbarLinksGroup } from "./NavbarLinksGroup";
import { UIProvider } from "@/ui";
import { useNavigate } from "@solidjs/router";
import { setupBrowserMocks } from "../../test-utils/setupBrowser";

// Mock useNavigate
vi.mock("@solidjs/router", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, useNavigate: vi.fn(() => vi.fn()) };
});

describe("NavbarLinksGroup", () => {
  const MockIcon = () => <svg data-testid="mock-icon" />;

  beforeEach(() => {
    vi.clearAllMocks();
    setupBrowserMocks();
  });

  afterEach(() => {
    cleanup();
  });

  const defaultProps = {
    label: "Screener",
    link: "/",
    icon: MockIcon,
    active: false,
    collapsed: false,
    onNavigate: vi.fn(),
  };

  it("renders with active state data attribute", () => {
    render(() => (<UIProvider>
        <NavbarLinksGroup {...defaultProps} active={true} />
      </UIProvider>),
    );

    const navItem = screen.getByTestId("nav-screener");
    expect(navItem).toHaveAttribute("data-active", "true");
  });

  it("renders without data-active when inactive", () => {
    render(() => (<UIProvider>
        <NavbarLinksGroup {...defaultProps} active={false} />
      </UIProvider>),
    );

    const navItem = screen.getByTestId("nav-screener");
    expect(navItem).not.toHaveAttribute("data-active");
  });

  it("renders a real anchor link with href (native open/copy link support)", () => {
    render(() => (<UIProvider>
        <NavbarLinksGroup {...defaultProps} link="/patterns" label="Patterns" />
      </UIProvider>),
    );

    const link = screen.getByTestId("nav-patterns");
    expect(link.tagName.toLowerCase()).toBe("a");
    expect(link).toHaveAttribute("href", "/patterns");
    expect(link).not.toHaveAttribute("role", "button");
    expect(screen.getByRole("link", { name: "Patterns" })).toBe(link);
  });

  it("renders icon component", () => {
    render(() => (<UIProvider>
        <NavbarLinksGroup {...defaultProps} />
      </UIProvider>),
    );

    expect(screen.getByTestId("mock-icon")).toBeInTheDocument();
  });

  it("calls navigate and onNavigate when clicked", async () => {
    const onNavigate = vi.fn();

    render(() => (<UIProvider>
        <NavbarLinksGroup {...defaultProps} onNavigate={onNavigate} />
      </UIProvider>),
    );

    // Get the navigate function returned by the mocked useNavigate hook
    const navigateFn = (useNavigate as any).mock.results[0]?.value;

    const button = screen.getByTestId("nav-screener");
    await fireEvent.click(button);

    expect(navigateFn).toHaveBeenCalledWith("/");
    expect(onNavigate).toHaveBeenCalled();
  });

  it("renders with correct id based on label", () => {
    render(() => (<UIProvider>
        <NavbarLinksGroup {...defaultProps} />
      </UIProvider>),
    );

    const navItem = screen.getByTestId("nav-screener");
    expect(navItem).toHaveAttribute("id", "nav-link-screener");
  });

  it("handles special label transformations for Paper Trading", () => {
    const props = { ...defaultProps, label: "Paper Trading" };
    render(() => (<UIProvider>
        <NavbarLinksGroup {...props} />
      </UIProvider>),
    );

    expect(screen.getByTestId("nav-paper")).toBeInTheDocument();
  });

  it("handles Sector Analysis transformation", () => {
    const props = { ...defaultProps, label: "Sector Analysis" };
    render(() => (<UIProvider>
        <NavbarLinksGroup {...props} />
      </UIProvider>),
    );

    expect(screen.getByTestId("nav-sector")).toBeInTheDocument();
  });

  it("renders tooltip wrapper when collapsed", () => {
    render(() => (<UIProvider>
        <NavbarLinksGroup {...defaultProps} collapsed={true} />
      </UIProvider>),
    );

    const navItem = screen.getByTestId("nav-screener");
    // When collapsed, the component wraps content in Tooltip
    expect(navItem).toBeInTheDocument();
  });

  it("keeps its label at or above the 11px legibility floor", () => {
    render(() => (<UIProvider>
        <NavbarLinksGroup {...defaultProps} />
      </UIProvider>),
    );

    const navItem = screen.getByTestId("nav-screener");
    const label = navItem.querySelector("p");
    expect(label).not.toBeNull();
    const el = label as HTMLElement;
    const px = parseFloat(el.style.fontSize || getComputedStyle(el).fontSize);
    expect(px).toBeGreaterThanOrEqual(11);
    // Labels stay on one line so every nav row has the same height.
    expect(el.style.whiteSpace).toBe("nowrap");
  });

  it.each(["Strategy Runner", "Paper Trading", "Sector Analysis", "Profitability"])(
    "keeps the %s label on one line (nowrap + truncate) with a full title",
    (label) => {
      render(() => (<UIProvider>
          <NavbarLinksGroup {...defaultProps} label={label} active />
        </UIProvider>),
      );

      const navItem = screen.getByRole("link", { name: label });
      const labelEl = navItem.querySelector("p") as HTMLElement;
      expect(labelEl).toHaveTextContent(label);
      // The pill and the label both expose the untruncated name on hover.
      expect(navItem).toHaveAttribute("title", label);
      expect(labelEl).toHaveAttribute("title", label);
      // Single line: nowrap + truncate, with min-w-0 so truncation can engage
      // at narrow rail widths instead of the label wrapping to a second row.
      expect(labelEl.style.whiteSpace).toBe("nowrap");
      expect(labelEl).toHaveClass("truncate", "min-w-0", "flex-1");
      expect(labelEl).not.toHaveClass("break-words");
      // Tighter tracking is what lets the longest label fit the 148px rail.
      expect(labelEl.style.letterSpacing).toBe("0.02em");
      // The icon keeps its 20px slot so truncation cannot squeeze it.
      expect(navItem.firstElementChild).toHaveClass("shrink-0");
    },
  );
});
