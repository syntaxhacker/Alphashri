// @vitest-environment happy-dom
import "@testing-library/jest-dom/vitest";
import { afterEach, describe, expect, test, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@solidjs/testing-library";
import { createSignal } from "solid-js";
import { UIProvider } from "@/ui";
import { DOCK_HELP, DeskDock } from "./DeskDock";
import type { DeskDockKey, DeskDockTab } from "./DeskDock";

afterEach(cleanup);

const tabs = (): DeskDockTab[] => [
  { key: "flow", label: "DELTA", summary: <span>balanced</span>, content: <div>flow</div> },
  { key: "setup", label: "GEX", summary: <span>short</span>, content: <div>gamma</div> },
  { key: "market", label: "IV", summary: <span>30 strikes</span>, content: <div>iv</div> },
  { key: "strips", label: "DESK", summary: <span>walls · breadth</span>, content: <div>desk</div> },
  { key: "analytics", label: "DATA", summary: <span>tape · flow</span>, content: <div>data</div> },
];

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** useMediaQuery reads matchMedia at render time; pin the 390px branch. */
function withMobile(fn: () => void) {
  const original = window.matchMedia;
  Object.defineProperty(window, "matchMedia", {
    writable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query === "(max-width: 600px)",
      media: query,
      onchange: null,
      addListener: vi.fn(),
      removeListener: vi.fn(),
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
  try {
    fn();
  } finally {
    Object.defineProperty(window, "matchMedia", { writable: true, value: original });
  }
}

/** happy-dom may or may not implement scrollIntoView; pin a recording spy. */
function withScrollIntoView(fn: (calls: { args: unknown[]; target: HTMLElement }[]) => void) {
  const original = HTMLElement.prototype.scrollIntoView;
  const calls: { args: unknown[]; target: HTMLElement }[] = [];
  Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
    configurable: true,
    writable: true,
    value: function (this: HTMLElement, ...args: unknown[]) {
      calls.push({ args, target: this });
    },
  });
  try {
    fn(calls);
  } finally {
    Object.defineProperty(HTMLElement.prototype, "scrollIntoView", {
      configurable: true,
      writable: true,
      value: original,
    });
  }
}

/** What a sighted desktop user reads in a closed bar tab, including its live value. */
const visibleTabText = (button: HTMLElement, key: DeskDockKey, index: number) => {
  const summary = button.querySelector(`[id$="-bar-summary-${key}"]`)?.textContent ?? "";
  return `${index + 1} ${DOCK_HELP[key].label} ${summary}`;
};

describe("desk dock help", () => {
  test("every dock button has a descriptive title and an accessible name", () => {
    render(() => <DeskDock tabs={tabs()} active={null} onActiveChange={() => {}} />, {
      wrapper: UIProvider,
    });

    for (const tab of tabs()) {
      const button = screen.getByTestId(`desk-dock-${tab.key}`);
      const title = button.getAttribute("title") ?? "";
      expect(title.trim(), `${tab.key} title`).not.toBe("");
      // A real explanation, not the tab name repeated back to the user.
      expect(title.length, `${tab.key} title length`).toBeGreaterThan(30);
      expect(button, `${tab.key} accessible name`).toHaveAccessibleName(/.+/);
    }
  });

  test("titles explain the panel once, without the repeated 'opens' boilerplate", () => {
    for (const help of Object.values(DOCK_HELP)) {
      expect(help.title).not.toMatch(/The value shows|Opens the/i);
      // Still a real explanation, not the label echoed back.
      expect(help.title.length).toBeGreaterThan(30);
    }
  });

  test("the keyboard hint lives in the bar, not again in the idle state", () => {
    render(() => <DeskDock tabs={tabs()} active={null} onActiveChange={() => {}} />, {
      wrapper: UIProvider,
    });
    const idle = screen.getByTestId("desk-dock-idle");
    expect(idle).toHaveTextContent("Select a desk panel below");
    expect(idle.textContent).not.toMatch(/ALT|ESC/);
    expect(screen.getByTestId("desk-dock-hint")).toHaveTextContent("ALT+1..5 · ESC");
  });

  test("each bar tab's accessible name contains its visible desktop text", () => {
    render(() => <DeskDock tabs={tabs()} active={null} onActiveChange={() => {}} />, {
      wrapper: UIProvider,
    });

    tabs().forEach((tab, index) => {
      const button = screen.getByTestId(`desk-dock-${tab.key}`);
      const visible = visibleTabText(button, tab.key, index);
      // label-content-name-mismatch (axe/wcag21a): a voice-control user must be
      // able to say what they see, including the live value after the colon.
      expect(button, `${tab.key} visible text "${visible}"`).toHaveAccessibleName(
        new RegExp(escapeRegExp(visible)),
      );
    });
  });

  test("the drawer has no tab strip: the title names the panel and the bar is the switcher", () => {
    render(() => <DeskDock tabs={tabs()} active="setup" onActiveChange={() => {}} />, {
      wrapper: UIProvider,
    });

    expect(screen.getByTestId("panel-modal")).toHaveAttribute("data-variant", "drawer");
    expect(screen.getByTestId("panel-modal-title")).toHaveTextContent("2 · Dealer gamma");
    const drawer = screen.getByTestId("desk-dock-drawer");
    expect(drawer.querySelectorAll("button").length).toBe(0);
    expect(screen.getByTestId("desk-dock-body-setup")).toHaveTextContent("gamma");
    expect(screen.getByTestId("desk-dock-setup")).toHaveAttribute("aria-pressed", "true");
  });

  test("the bottom bar switches drawer content and the active tab closes it", () => {
    const [active, setActive] = createSignal<DeskDockKey | null>("flow");
    render(() => <DeskDock tabs={tabs()} active={active()} onActiveChange={setActive} />, {
      wrapper: UIProvider,
    });

    fireEvent.click(screen.getByTestId("desk-dock-market"));
    expect(active()).toBe("market");
    expect(screen.getByTestId("panel-modal-title")).toHaveTextContent("3 · IV skew");
    expect(screen.getByTestId("desk-dock-body-market")).toHaveTextContent("iv");
    expect(screen.queryByTestId("desk-dock-body-flow")).not.toBeInTheDocument();
    expect(screen.getByTestId("desk-dock-market")).toHaveAttribute("aria-pressed", "true");

    fireEvent.click(screen.getByTestId("desk-dock-market"));
    expect(active()).toBeNull();
    expect(screen.queryByTestId("panel-modal")).not.toBeInTheDocument();
  });

  test("mobile keeps its full-height bottom sheet instead of the drawer", () => {
    withMobile(() => {
      const onActiveChange = vi.fn();
      render(() => <DeskDock tabs={tabs()} active="setup" onActiveChange={onActiveChange} />, {
        wrapper: UIProvider,
      });

      expect(screen.getByTestId("desk-dock-region")).toHaveAttribute("data-dock-mode", "sheet");
      const sheet = screen.getByTestId("desk-dock-drawer");
      // The sticky app-mobile-nav-bar is 44px tall and paints above the sheet.
      expect(sheet.style.top).toBe("44px");
      expect(sheet.style.height).toBe("calc(100% - 44px)");
      expect(sheet.style.maxHeight).toBe("calc(100% - 44px)");
      expect(sheet.className).toContain("bottom-0");
      expect(screen.queryByTestId("desk-dock-backdrop")).not.toBeInTheDocument();
      expect(screen.queryByTestId("panel-modal")).not.toBeInTheDocument();
      expect(sheet).toHaveAttribute("role", "dialog");
      expect(sheet).toHaveAttribute("aria-modal", "true");
      expect(sheet).toHaveAccessibleName(/Dealer gamma/);

      const scroller = screen.getByTestId("desk-dock-sheet-tabs");
      expect(scroller.className).toContain("flex-1");
      expect(scroller.className).toContain("min-w-0");
      expect(scroller.className).toContain("overflow-x-auto");
      for (const tab of tabs()) {
        expect(within(scroller).getByTestId(`desk-dock-sheet-tab-${tab.key}`)).toBeInTheDocument();
      }

      const close = screen.getByTestId("desk-dock-sheet-close");
      expect(close.parentElement).toBe(scroller.parentElement);
      expect(close.parentElement).not.toBe(scroller);
      expect(close.className).toContain("shrink-0");
      expect(close.style.backgroundColor).not.toBe("");
      expect(close.style.borderColor).not.toBe("");
      expect(document.activeElement).toBe(close);
      fireEvent.click(close);
      expect(onActiveChange).toHaveBeenCalledWith(null);
    });
  });

  test("mobile sheet scrolls the active tab into view when the drawer opens", () => {
    withMobile(() => {
      withScrollIntoView((calls) => {
        render(() => <DeskDock tabs={tabs()} active="analytics" onActiveChange={() => {}} />, {
          wrapper: UIProvider,
        });

        expect(calls.length).toBeGreaterThan(0);
        expect(calls[0].args).toEqual([{ block: "nearest", inline: "nearest" }]);
        expect(calls[0].target).toBe(screen.getByTestId("desk-dock-sheet-tab-analytics"));
      });
    });
  });

  test("mobile sheet re-scrolls when the active tab changes", () => {
    withMobile(() => {
      withScrollIntoView((calls) => {
        const [active, setActive] = createSignal<DeskDockKey | null>("flow");
        render(() => <DeskDock tabs={tabs()} active={active()} onActiveChange={setActive} />, {
          wrapper: UIProvider,
        });

        expect(calls.at(-1)?.target).toBe(screen.getByTestId("desk-dock-sheet-tab-flow"));

        fireEvent.click(screen.getByTestId("desk-dock-sheet-tab-analytics"));
        expect(active()).toBe("analytics");
        expect(calls.at(-1)?.target).toBe(screen.getByTestId("desk-dock-sheet-tab-analytics"));
        expect(calls.at(-1)?.args).toEqual([{ block: "nearest", inline: "nearest" }]);
      });
    });
  });

  test("mobile sheet: Escape closes from either the bar or the close button", () => {
    withMobile(() => {
      const onActiveChange = vi.fn();
      render(() => <DeskDock tabs={tabs()} active="setup" onActiveChange={onActiveChange} />, {
        wrapper: UIProvider,
      });

      const barTab = screen.getByTestId("desk-dock-market");
      barTab.focus();
      fireEvent.keyDown(barTab, { key: "Escape" });
      expect(onActiveChange).toHaveBeenCalledWith(null);

      onActiveChange.mockClear();
      const bubble = vi.fn();
      document.addEventListener("keydown", bubble);
      const close = screen.getByTestId("desk-dock-sheet-close");
      close.focus();
      fireEvent.keyDown(close, { key: "Escape" });
      expect(onActiveChange).toHaveBeenCalledWith(null);
      expect(bubble, "stopImmediatePropagation").not.toHaveBeenCalled();
      document.removeEventListener("keydown", bubble);
    });
  });

  test("mobile sheet: Tab and Shift+Tab stay inside the dialog", () => {
    withMobile(() => {
      render(() => <DeskDock tabs={tabs()} active="setup" onActiveChange={() => {}} />, {
        wrapper: UIProvider,
      });
      const sheet = screen.getByTestId("desk-dock-drawer");
      const first = screen.getByTestId("desk-dock-sheet-tab-flow");
      const close = screen.getByTestId("desk-dock-sheet-close");
      expect(document.activeElement).toBe(close);

      fireEvent.keyDown(document, { key: "Tab" });
      expect(document.activeElement, "Tab from close wraps to first tab").toBe(first);
      fireEvent.keyDown(document, { key: "Tab", shiftKey: true });
      expect(document.activeElement, "Shift+Tab from first wraps to close").toBe(close);

      screen.getByTestId("desk-dock-market").focus();
      expect(sheet.contains(document.activeElement)).toBe(false);
      fireEvent.keyDown(document, { key: "Tab" });
      expect(document.activeElement, "focus outside returns to first control").toBe(first);
      expect(sheet.contains(document.activeElement)).toBe(true);
    });
  });

  test("the dock uses plain language, not the gamma acronym or Greek letter", () => {
    render(() => <DeskDock tabs={tabs()} active={null} onActiveChange={() => {}} />, {
      wrapper: UIProvider,
    });

    const bar = screen.getByTestId("desk-dock").textContent ?? "";
    expect(bar).toContain("Dealer gamma");
    expect(bar).not.toMatch(/GEX|Γ/);
  });

  test("tabs sit in one tight left cluster with the hint alone on the right", () => {
    render(() => <DeskDock tabs={tabs()} active={null} onActiveChange={() => {}} />, {
      wrapper: UIProvider,
    });

    const bar = screen.getByTestId("desk-dock");
    expect(bar.className).not.toContain("justify-between");
    const cluster = within(bar).getByTestId("desk-dock-tabs");
    expect(cluster.className).toContain("gap-1");
    expect(cluster.className).not.toContain("justify-between");
    expect(cluster.parentElement).toBe(bar);
    for (const tab of tabs()) {
      expect(within(cluster).getByTestId(`desk-dock-${tab.key}`)).toBeInTheDocument();
    }

    const hint = screen.getByTestId("desk-dock-hint");
    expect(hint.parentElement).toBe(bar);
    expect(hint.className).toContain("ml-auto");
    expect(Array.from(bar.children).at(-1)).toBe(hint);
    expect(hint).toHaveTextContent("ALT+1..5 · ESC");
  });

  test("Alt+1..7 still toggles every dock key", () => {
    const onActiveChange = vi.fn();
    const all: DeskDockTab[] = (Object.keys(DOCK_HELP) as DeskDockKey[]).map((key) => ({
      key,
      label: DOCK_HELP[key].label,
      summary: <span>value</span>,
      content: <div>{key}</div>,
    }));
    render(() => <DeskDock tabs={all} active={null} onActiveChange={onActiveChange} />, {
      wrapper: UIProvider,
    });

    for (const tab of all) {
      expect(screen.getByTestId(`desk-dock-${tab.key}`)).toBeInTheDocument();
    }
    for (let i = 1; i <= all.length; i++) {
      onActiveChange.mockClear();
      fireEvent.keyDown(window, { key: String(i), altKey: true });
      expect(onActiveChange, `ALT+${i}`).toHaveBeenCalledWith(all[i - 1].key);
    }
  });
});
