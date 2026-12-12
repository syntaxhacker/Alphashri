// @vitest-environment happy-dom
// Harness first: its vi.mock registrations must run before PatternsPage loads.
import { makeProps, r, resetHarness, testHooks } from "./PatternsPage.appliedHarness";
import { PatternsPage } from "./PatternsPage";

const { afterEach, beforeEach, describe, expect, test, cleanup, fireEvent, screen, waitFor, vi } =
  testHooks;

const desktopMatchMedia = (query: string) => ({
  matches: query.includes("1200px"),
  media: query,
  onchange: null,
  addListener: vi.fn(),
  removeListener: vi.fn(),
  addEventListener: vi.fn(),
  removeEventListener: vi.fn(),
  dispatchEvent: vi.fn(),
});

/** A stand-in open popup: the harness Menu is a passthrough, so the test
 * mounts the same `[role="menu"]` surface the real dropdown renders. */
function mountOpenMenu() {
  const menu = document.createElement("div");
  menu.setAttribute("role", "menu");
  menu.setAttribute("data-testid", "qa-open-menu");
  const item = document.createElement("button");
  item.type = "button";
  item.textContent = "Copy CSV";
  menu.appendChild(item);
  document.body.appendChild(menu);
  return { menu, item };
}

describe("PatternsPage shortcuts: popup and typing guards", () => {
  beforeEach(resetHarness);
  afterEach(() => {
    cleanup();
    document.querySelectorAll('[data-testid="qa-open-menu"]').forEach((e) => e.remove());
    vi.unstubAllGlobals();
  });

  test("f does not open Filters while a menu is open (focus on the menu item)", async () => {
    r(() => <PatternsPage {...makeProps()} />);
    const { item } = mountOpenMenu();
    fireEvent.keyDown(item, { key: "f" });
    expect(screen.queryByTestId("patterns-filter-modal")).not.toBeInTheDocument();
  });

  test("f does not open Filters while a menu is open (focus outside the menu)", async () => {
    r(() => <PatternsPage {...makeProps()} />);
    mountOpenMenu();
    fireEvent.keyDown(document.body, { key: "f" });
    expect(screen.queryByTestId("patterns-filter-modal")).not.toBeInTheDocument();
  });

  test("/ inside a combobox types instead of focusing the results search", async () => {
    r(() => <PatternsPage {...makeProps()} />);
    const search = screen.getByTestId("patterns-results-search");
    const combo = document.createElement("div");
    combo.setAttribute("role", "combobox");
    combo.setAttribute("data-testid", "qa-combo");
    const inner = document.createElement("span");
    inner.textContent = "1D";
    combo.appendChild(inner);
    document.body.appendChild(combo);
    try {
      fireEvent.keyDown(inner, { key: "/" });
      expect(document.activeElement).not.toBe(search);
    } finally {
      combo.remove();
    }
  });

  test("f inside a contentEditable does not open Filters", async () => {
    r(() => <PatternsPage {...makeProps()} />);
    const editable = document.createElement("div");
    editable.setAttribute("contenteditable", "true");
    Object.defineProperty(editable, "isContentEditable", { value: true, configurable: true });
    document.body.appendChild(editable);
    try {
      fireEvent.keyDown(editable, { key: "f" });
      expect(screen.queryByTestId("patterns-filter-modal")).not.toBeInTheDocument();
    } finally {
      editable.remove();
    }
  });

});

describe("PatternsPage shortcuts: dock Escape priority", () => {
  beforeEach(resetHarness);
  afterEach(() => {
    cleanup();
    document.querySelectorAll('[data-testid="qa-open-menu"]').forEach((e) => e.remove());
    vi.unstubAllGlobals();
  });

  test("Escape with a menu open closes only the menu layer, never the dock", async () => {
    vi.stubGlobal("matchMedia", desktopMatchMedia);
    try {
      r(() => <PatternsPage {...makeProps()} />);
      fireEvent.click(screen.getByTestId("patterns-list-chart-IRCON"));
      expect(await screen.findByTestId("patterns-chart-dock")).toBeInTheDocument();

      const { menu } = mountOpenMenu();
      fireEvent.keyDown(document.body, { key: "Escape" });

      // The dock survives: Escape belonged to the open menu.
      expect(screen.getByTestId("patterns-chart-dock")).toBeInTheDocument();
      menu.remove();

      // With the menu gone, Escape closes the dock again.
      fireEvent.keyDown(document.body, { key: "Escape" });
      await waitFor(() =>
        expect(screen.queryByTestId("patterns-chart-dock")).not.toBeInTheDocument(),
      );
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
