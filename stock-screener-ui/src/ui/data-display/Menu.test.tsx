// @vitest-environment happy-dom
import { createSignal, Show } from "solid-js";
import { cleanup, fireEvent, render, screen } from "@solidjs/testing-library";
import { afterEach, describe, expect, test, vi } from "vitest";
import { Menu } from "./Menu";
import { Button } from "../inputs/Button";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

/**
 * Solid does not treat an effect's return value as cleanup (that is a React
 * idiom; Solid's is onCleanup). The outside-dismiss and Escape effects used to
 * return their removeEventListener calls, so every open of a menu leaked one
 * document mousedown + keydown listener for the life of the page.
 */
describe("Menu — listener lifecycle", () => {
  const listenerCounts = (spy: ReturnType<typeof vi.spyOn>, type: string) =>
    spy.mock.calls.filter(([registered]) => registered === type).length;

  test("open/close cycles balance every document listener", () => {
    const addSpy = vi.spyOn(document, "addEventListener");
    const removeSpy = vi.spyOn(document, "removeEventListener");
    render(() => <OpenableMenu />);

    for (let i = 0; i < 5; i += 1) {
      fireEvent.click(screen.getByTestId("menu-trigger"));
      fireEvent.click(screen.getByTestId("menu-trigger"));
    }

    for (const type of ["mousedown", "keydown"]) {
      expect(listenerCounts(addSpy, type)).toBeGreaterThan(0);
      expect(listenerCounts(removeSpy, type)).toBe(listenerCounts(addSpy, type));
    }
  });

  test("unmounting an open menu removes its document listeners", () => {
    const addSpy = vi.spyOn(document, "addEventListener");
    const removeSpy = vi.spyOn(document, "removeEventListener");
    render(() => <OpenableMenu />);
    fireEvent.click(screen.getByTestId("menu-trigger"));

    cleanup();

    for (const type of ["mousedown", "keydown"]) {
      expect(listenerCounts(removeSpy, type)).toBe(listenerCounts(addSpy, type));
    }
  });
});

describe("Menu.Label / Menu.Divider", () => {  test("label children follow a signal", () => {
    const [label, setLabel] = createSignal("Alpha");

    render(() => <Menu.Label data-testid="menu-label">{label()}</Menu.Label>);

    expect(screen.getByTestId("menu-label").textContent).toBe("Alpha");
    setLabel("Beta");
    expect(screen.getByTestId("menu-label").textContent).toBe("Beta");
  });

  test("divider className follows a signal", () => {
    const [extra, setExtra] = createSignal("first");

    render(() => <Menu.Divider className={extra()} />);

    const divider = screen.getByRole("separator");
    expect(divider.className).toContain("first");
    setExtra("second");
    expect(divider.className).toContain("second");
    expect(divider.className).not.toContain("first");
  });
});

function OpenableMenu(props: { closeOnClickOutside?: boolean; onPick?: () => void }) {
  const [opened, setOpened] = createSignal(false);
  return (
    <Menu opened={opened()} onChange={setOpened} closeOnClickOutside={props.closeOnClickOutside}>
      <Menu.Target>
        <button type="button" data-testid="menu-trigger">
          Open
        </button>
      </Menu.Target>
      <Menu.Dropdown data-testid="menu-dropdown">
        <Menu.Item data-testid="menu-item" onClick={props.onPick}>
          Action
        </Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
}

/**
 * Dismiss was gated on `closeOnClickOutside` (no caller passes it) and the
 * dropdown registered itself into a discarded local setter, so an open menu
 * could only be closed by clicking its target again.
 */
describe("Menu — outside dismiss", () => {
  test("closes when the pointer goes down outside target and dropdown", () => {
    render(() => <OpenableMenu />);
    fireEvent.click(screen.getByTestId("menu-trigger"));
    expect(screen.getByTestId("menu-dropdown")).toBeInTheDocument();

    fireEvent.mouseDown(document.body);

    expect(screen.queryByTestId("menu-dropdown")).toBeNull();
  });

  test("stays open for a mousedown inside the dropdown", () => {
    render(() => <OpenableMenu />);
    fireEvent.click(screen.getByTestId("menu-trigger"));
    const item = screen.getByTestId("menu-item");

    fireEvent.mouseDown(item);

    expect(screen.getByTestId("menu-dropdown")).toBeInTheDocument();
  });

  test("stays open for a mousedown on the target", () => {
    render(() => <OpenableMenu />);
    const trigger = screen.getByTestId("menu-trigger");
    fireEvent.click(trigger);

    fireEvent.mouseDown(trigger);

    expect(screen.getByTestId("menu-dropdown")).toBeInTheDocument();
  });

  test("an explicit closeOnClickOutside={false} opts out", () => {
    render(() => <OpenableMenu closeOnClickOutside={false} />);
    fireEvent.click(screen.getByTestId("menu-trigger"));

    fireEvent.mouseDown(document.body);

    expect(screen.getByTestId("menu-dropdown")).toBeInTheDocument();
  });

  test("Escape still closes", () => {
    render(() => <OpenableMenu />);
    fireEvent.click(screen.getByTestId("menu-trigger"));

    fireEvent.keyDown(document, { key: "Escape" });

    expect(screen.queryByTestId("menu-dropdown")).toBeNull();
  });
});

/**
 * `Menu`'s children expression used to read the `children` props getter twice
 * (`typeof children === "function" ? children(...) : children`). Each read
 * builds a fresh subtree, so two `MenuDropdown`s mounted per open; the one that
 * was never inserted registered itself into the dropdown ref last, and the
 * outside-click handler then saw `dropdown.contains(target) === false` for a
 * genuine click inside the live menu. `dispatchEvent` hides this — the menu is
 * already gone by the time a bare `click` fires — so the sequence below is the
 * only honest reproduction: mousedown, mouseup, then click.
 */
describe("Menu — the live dropdown is the registered dropdown", () => {
  const clickSequence = (el: HTMLElement) => {
    fireEvent.mouseDown(el);
    fireEvent.mouseUp(el);
    fireEvent.click(el);
  };

  test("a real click sequence inside the dropdown selects the item", () => {
    const onPick = vi.fn();
    render(() => <OpenableMenu onPick={onPick} />);
    fireEvent.click(screen.getByTestId("menu-trigger"));

    clickSequence(screen.getByTestId("menu-item"));

    expect(onPick).toHaveBeenCalledTimes(1);
  });

  test("stays open across a close/reopen cycle, then selects", () => {
    const onPick = vi.fn();
    render(() => <OpenableMenu onPick={onPick} />);
    const trigger = screen.getByTestId("menu-trigger");

    fireEvent.click(trigger);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByTestId("menu-dropdown")).toBeNull();

    fireEvent.click(trigger);
    const item = screen.getByTestId("menu-item");
    expect(screen.getByTestId("menu-dropdown")).toContainElement(item);

    clickSequence(item);

    // The item click closes by default, so both facts matter: it fired, and the
    // menu was still open when the click landed.
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("menu-dropdown")).toBeNull();
  });

  test("only one dropdown subtree is built per open", () => {
    const built: HTMLElement[] = [];
    const [opened, setOpened] = createSignal(false);
    render(() => (
      <Menu opened={opened()} onChange={setOpened}>
        <Menu.Target>
          <button type="button" data-testid="menu-trigger">
            Open
          </button>
        </Menu.Target>
        <Menu.Dropdown data-testid="menu-dropdown">
          {/* `ref` fires on construction, so this counts every subtree built —
              including the detached duplicate the old double read created. */}
          <span ref={(el) => built.push(el)} data-testid="menu-item">
            Action
          </span>
        </Menu.Dropdown>
      </Menu>
    ));

    fireEvent.click(screen.getByTestId("menu-trigger"));
    expect(built).toHaveLength(1);

    // Reopening legitimately rebuilds the DOM (Show disposes it), but exactly
    // once — the duplicate subtree used to double every open.
    fireEvent.click(screen.getByTestId("menu-trigger"));
    fireEvent.click(screen.getByTestId("menu-trigger"));

    expect(built).toHaveLength(2);
    expect(document.querySelectorAll('[data-testid="menu-dropdown"]')).toHaveLength(1);
  });
});

/**
 * The old dropdown opened downward unconditionally and never clamped: in the
 * options dock a bottom-row trigger at 1280×720 put all 12 items below the
 * viewport. These assert the measurable outcome (top / left / max-height), not
 * that a helper was called.
 */
describe("Menu — viewport placement", () => {
  const VIEWPORT = { width: 1280, height: 720 };
  const rect = (top: number, left: number, width: number, height: number): DOMRect =>
    ({
      top,
      bottom: top + height,
      left,
      right: left + width,
      width,
      height,
      x: left,
      y: top,
      toJSON: () => ({}),
    }) as DOMRect;

  /** Opens the menu with `anchor` and a fixed natural menu size, then reads the placement. */
  const openAt = async (
    anchor: DOMRect,
    menu: { width: number; height: number },
    menuProps: { offset?: number; position?: "right-start" } = {},
  ) => {
    vi.spyOn(window, "innerWidth", "get").mockReturnValue(VIEWPORT.width);
    vi.spyOn(window, "innerHeight", "get").mockReturnValue(VIEWPORT.height);

    function Controlled() {
      const [opened, setOpened] = createSignal(false);
      return (
        <Menu
          opened={opened()}
          onChange={setOpened}
          offset={menuProps.offset}
          // `right-start` is used by the rail's account menu but missing from
          // the shared prop union.
          position={menuProps.position as "right" | undefined}
        >
          <Menu.Target data-testid="menu-anchor">
            <button type="button" data-testid="menu-trigger">
              Open
            </button>
          </Menu.Target>
          <Menu.Dropdown data-testid="menu-dropdown">
            <Menu.Item data-testid="menu-item">Action</Menu.Item>
          </Menu.Dropdown>
        </Menu>
      );
    }
    render(() => <Controlled />);

    // The target span is what `Menu.Target` records as the anchor.
    vi.spyOn(screen.getByTestId("menu-anchor"), "getBoundingClientRect").mockReturnValue(anchor);
    fireEvent.click(screen.getByTestId("menu-trigger"));

    const dropdown = screen.getByTestId("menu-dropdown");
    // happy-dom performs no layout, so the natural size is supplied here — the
    // same measurement a browser would report.
    vi.spyOn(dropdown, "getBoundingClientRect").mockReturnValue(rect(0, 0, menu.width, menu.height));
    // The resize handler re-measures with the mocked size, exactly as a browser
    // would after layout.
    fireEvent(window, new Event("resize"));
    await Promise.resolve();

    return dropdown;
  };

  test("flips above the target when there is no room below", async () => {
    // 30px trigger whose bottom sits 40px above the viewport floor.
    const dropdown = await openAt(rect(650, 40, 120, 30), { width: 220, height: 400 });

    const top = Number.parseFloat(dropdown.style.top);
    const maxHeight = Number.parseFloat(dropdown.style.maxHeight);

    expect(top).toBeLessThan(650);
    expect(maxHeight).toBe(400);
    // Whole box inside the viewport, above the trigger, never past the top edge.
    expect(top).toBeGreaterThanOrEqual(8);
    expect(top + maxHeight).toBeLessThanOrEqual(650);
  });

  test("shrinks max-height to the room above when the menu is taller than it", async () => {
    // 600px menu, 492px above and 182px below: it flips up and must be capped
    // at the 492px it can actually occupy, not left 600px tall and pushed off
    // the top edge.
    const dropdown = await openAt(rect(500, 40, 120, 30), { width: 220, height: 600 });

    const top = Number.parseFloat(dropdown.style.top);
    const maxHeight = Number.parseFloat(dropdown.style.maxHeight);

    expect(maxHeight).toBeLessThan(600);
    expect(top).toBeGreaterThanOrEqual(8);
    expect(top + maxHeight).toBeLessThanOrEqual(500);
  });

  test("clamps to the right edge gutter", async () => {
    // Trigger flush against the right edge; a start-aligned 300px menu would
    // otherwise end at x=1272 and overflow by 292px.
    const dropdown = await openAt(rect(100, 1200, 60, 30), { width: 300, height: 200 });

    const left = Number.parseFloat(dropdown.style.left);
    const right = left + 300;

    expect(left).toBeGreaterThanOrEqual(8);
    expect(right).toBeLessThanOrEqual(VIEWPORT.width - 8);
  });

  test("opens below when there is room, with the configured offset", async () => {
    const dropdown = await openAt(rect(100, 400, 120, 30), { width: 220, height: 200 }, { offset: 8 });

    const top = Number.parseFloat(dropdown.style.top);

    expect(top).toBe(138);
    expect(Number.parseFloat(dropdown.style.maxHeight)).toBe(200);
    expect(dropdown.style.visibility).toBe("visible");
  });

  test("side-anchored menus stay on their side and inside the vertical gutter", async () => {
    // `position="right-start"` is the rail's account menu: it must not be
    // flipped horizontally over its trigger, and its bottom edge must stay in.
    const dropdown = await openAt(
      rect(700, 20, 120, 30),
      { width: 220, height: 200 },
      { position: "right-start", offset: 8 },
    );

    const top = Number.parseFloat(dropdown.style.top);
    const left = Number.parseFloat(dropdown.style.left);
    const maxHeight = Number.parseFloat(dropdown.style.maxHeight);

    expect(left).toBe(148);
    expect(top).toBeGreaterThanOrEqual(8);
    expect(top + maxHeight).toBeLessThanOrEqual(VIEWPORT.height - 8);
  });

  test("repositions when the page scrolls under an open menu", async () => {
    const dropdown = await openAt(rect(100, 400, 120, 30), { width: 220, height: 200 });
    const before = Number.parseFloat(dropdown.style.top);

    vi.spyOn(screen.getByTestId("menu-anchor"), "getBoundingClientRect").mockReturnValue(rect(40, 400, 120, 30));
    fireEvent(window, new Event("scroll"));

    expect(Number.parseFloat(dropdown.style.top)).toBeLessThan(before);
  });
});

function KeyMenu(props: { loop?: boolean; onPick?: (label: string) => void }) {
  return (
    <Menu loop={props.loop}>
      <Menu.Target>
        <button type="button" data-testid="trigger">
          Open
        </button>
      </Menu.Target>
      <Menu.Dropdown data-testid="dropdown">
        <Menu.Item data-testid="item-one" onClick={() => props.onPick?.("one")}>
          One
        </Menu.Item>
        <Menu.Item data-testid="item-two" disabled>
          Two
        </Menu.Item>
        <Menu.Item data-testid="item-three" onClick={() => props.onPick?.("three")}>
          Three
        </Menu.Item>
      </Menu.Dropdown>
    </Menu>
  );
}

const openKeyMenu = async (props: { loop?: boolean; onPick?: (label: string) => void } = {}) => {
  render(() => <KeyMenu loop={props.loop} onPick={props.onPick} />);
  fireEvent.click(screen.getByTestId("trigger"));
  // Focus is applied on a microtask, after the placement pass makes the
  // dropdown visible — the same ordering the real browser needs.
  await Promise.resolve();
  return screen.getAllByRole("menuitem");
};

describe("Menu — keyboard navigation", () => {
  test("opens with a single tab stop on the first enabled item", async () => {
    const items = await openKeyMenu();

    expect(screen.getByRole("menu")).toBe(screen.getByTestId("dropdown"));
    expect(items).toHaveLength(3);
    expect(document.activeElement).toBe(items[0]);
    expect(items[0]).toHaveAttribute("tabindex", "0");
    expect(items[2]).toHaveAttribute("tabindex", "-1");
  });

  test("ArrowDown skips disabled items; ArrowUp wraps by default", async () => {
    const items = await openKeyMenu();

    fireEvent.keyDown(items[0], { key: "ArrowDown" });
    expect(document.activeElement).toBe(items[2]);

    fireEvent.keyDown(items[2], { key: "ArrowDown" });
    expect(document.activeElement).toBe(items[0]);

    fireEvent.keyDown(items[0], { key: "ArrowUp" });
    expect(document.activeElement).toBe(items[2]);
  });

  test("loop={false} clamps at both ends", async () => {
    const items = await openKeyMenu({ loop: false });

    fireEvent.keyDown(items[0], { key: "ArrowUp" });
    expect(document.activeElement).toBe(items[0]);

    items[2].focus();
    fireEvent.keyDown(items[2], { key: "ArrowDown" });
    expect(document.activeElement).toBe(items[2]);
  });

  test("Home and End jump to the first and last enabled items", async () => {
    const items = await openKeyMenu();

    fireEvent.keyDown(items[0], { key: "End" });
    expect(document.activeElement).toBe(items[2]);

    fireEvent.keyDown(items[2], { key: "Home" });
    expect(document.activeElement).toBe(items[0]);
  });

  test("Enter and Space each activate once and dismiss the menu", async () => {
    const onPick = vi.fn();
    const items = await openKeyMenu({ onPick });

    fireEvent.keyDown(items[0], { key: "Enter" });
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick).toHaveBeenCalledWith("one");
    expect(screen.queryByTestId("dropdown")).toBeNull();

    fireEvent.click(screen.getByTestId("trigger"));
    const reopened = screen.getAllByRole("menuitem");
    fireEvent.keyDown(reopened[0], { key: " " });
    expect(onPick).toHaveBeenCalledTimes(2);
    expect(onPick).toHaveBeenLastCalledWith("one");
    expect(screen.queryByTestId("dropdown")).toBeNull();
  });

  test("hover opening and Escape dismissal still work", () => {
    render(() => (
      <Menu trigger="click-hover">
        <Menu.Target data-testid="hover-target">
          <button type="button">Hover</button>
        </Menu.Target>
        <Menu.Dropdown data-testid="hover-dropdown">
          <Menu.Item>Only</Menu.Item>
        </Menu.Dropdown>
      </Menu>
    ));

    fireEvent.mouseEnter(screen.getByTestId("hover-target"));
    expect(screen.getByTestId("hover-dropdown")).toBeInTheDocument();

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByTestId("hover-dropdown")).toBeNull();
  });
});

describe("Menu — focus follows placement", () => {
  test("keyboard open moves focus to the first enabled item only after the dropdown is placed", async () => {
    render(() => <KeyMenu />);
    const trigger = screen.getByTestId("trigger");
    trigger.focus();
    fireEvent.click(trigger);
    const dropdown = screen.getByTestId("dropdown");

    // The dropdown is still `visibility:hidden` on the placement pass; a
    // synchronous focus here would be a no-op in a real browser.
    expect(document.activeElement).toBe(trigger);

    await Promise.resolve();
    expect(dropdown.style.visibility).toBe("visible");
    expect(document.activeElement).toBe(screen.getByTestId("item-one"));
    expect(screen.getByTestId("item-one")).toHaveAttribute("tabindex", "0");
  });

  test("skips a disabled first item and owns the tab stop on the next enabled one", async () => {
    render(() => (
      <Menu>
        <Menu.Target>
          <button type="button" data-testid="trigger">Open</button>
        </Menu.Target>
        <Menu.Dropdown data-testid="dropdown">
          <Menu.Item data-testid="disabled-first" disabled>Unavailable</Menu.Item>
          <Menu.Item data-testid="enabled-second">Second</Menu.Item>
        </Menu.Dropdown>
      </Menu>
    ));

    fireEvent.click(screen.getByTestId("trigger"));
    await Promise.resolve();

    expect(document.activeElement).toBe(screen.getByTestId("enabled-second"));
    expect(screen.getByTestId("enabled-second")).toHaveAttribute("tabindex", "0");
  });

  test("Escape and outside click still dismiss after a keyboard open", async () => {
    render(() => <KeyMenu />);
    const trigger = screen.getByTestId("trigger");
    trigger.focus();
    fireEvent.click(trigger);
    await Promise.resolve();
    expect(document.activeElement).toBe(screen.getByTestId("item-one"));

    fireEvent.mouseDown(document.body);
    expect(screen.queryByTestId("dropdown")).toBeNull();

    fireEvent.click(trigger);
    await Promise.resolve();
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByTestId("dropdown")).toBeNull();
  });

  test("hover-open focuses the first enabled item without losing hover dismissal", async () => {
    render(() => (
      <Menu trigger="click-hover">
        <Menu.Target data-testid="hover-target">
          <button type="button">Hover</button>
        </Menu.Target>
        <Menu.Dropdown data-testid="hover-dropdown">
          <Menu.Item data-testid="hover-item">Only</Menu.Item>
        </Menu.Dropdown>
      </Menu>
    ));

    fireEvent.mouseEnter(screen.getByTestId("hover-target"));
    await Promise.resolve();
    expect(document.activeElement).toBe(screen.getByTestId("hover-item"));

    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByTestId("hover-dropdown")).toBeNull();
  });
});

describe("Menu — trigger arrows, focus restore, checkable items", () => {
  test("ArrowDown on the trigger opens and focuses the first item", async () => {
    render(() => <KeyMenu />);
    const trigger = screen.getByTestId("trigger");
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    expect(screen.getByTestId("dropdown")).toBeInTheDocument();
    await Promise.resolve();
    expect(document.activeElement).toBe(screen.getByTestId("item-one"));
  });

  test("ArrowUp on the trigger opens and focuses the last enabled item", async () => {
    render(() => <KeyMenu />);
    const trigger = screen.getByTestId("trigger");
    trigger.focus();
    fireEvent.keyDown(trigger, { key: "ArrowUp" });
    await Promise.resolve();
    expect(document.activeElement).toBe(screen.getByTestId("item-three"));
  });

  test("ArrowDown on the trigger while open focuses the first item", async () => {
    await openKeyMenu();
    const trigger = screen.getByTestId("trigger");
    screen.getByTestId("item-three").focus();
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByTestId("item-one"));
  });

  test("Escape closes and restores focus to the trigger", async () => {
    await openKeyMenu();
    expect(document.activeElement).toBe(screen.getByTestId("item-one"));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByTestId("dropdown")).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId("trigger"));
  });

  test("activating an item closes and restores focus to the trigger", async () => {
    const onPick = vi.fn();
    const items = await openKeyMenu({ onPick });
    fireEvent.keyDown(items[0], { key: "Enter" });
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(screen.queryByTestId("dropdown")).toBeNull();
    expect(document.activeElement).toBe(screen.getByTestId("trigger"));
  });

  test("outside mousedown dismissal does not pull focus back to the trigger", async () => {
    await openKeyMenu();
    fireEvent.mouseDown(document.body);
    expect(screen.queryByTestId("dropdown")).toBeNull();
    expect(document.activeElement).not.toBe(screen.getByTestId("trigger"));
    expect(document.activeElement).toBe(document.body);
  });

  test("menuitemcheckbox rows join arrow navigation and activate once on Space", async () => {
    const onAlpha = vi.fn();
    const onBeta = vi.fn();
    render(() => (
      <Menu>
        <Menu.Target>
          <button type="button" data-testid="trigger">
            Open
          </button>
        </Menu.Target>
        <Menu.Dropdown data-testid="dropdown">
          <div
            role="menuitemcheckbox"
            aria-checked="true"
            aria-label="Alpha"
            tabindex="-1"
            data-testid="cb-alpha"
            onClick={() => onAlpha()}
          >
            Alpha
          </div>
          <div
            role="menuitemcheckbox"
            aria-checked="false"
            aria-label="Beta"
            tabindex="-1"
            data-testid="cb-beta"
            onClick={() => onBeta()}
          >
            Beta
          </div>
        </Menu.Dropdown>
      </Menu>
    ));
    fireEvent.click(screen.getByTestId("trigger"));
    await Promise.resolve();
    expect(document.activeElement).toBe(screen.getByTestId("cb-alpha"));

    fireEvent.keyDown(screen.getByTestId("cb-alpha"), { key: "ArrowDown" });
    expect(document.activeElement).toBe(screen.getByTestId("cb-beta"));

    fireEvent.keyDown(screen.getByTestId("cb-beta"), { key: " " });
    expect(onBeta).toHaveBeenCalledTimes(1);
    expect(onAlpha).not.toHaveBeenCalled();
  });
});

describe("Menu — disclosure ARIA on the trigger", () => {
  const renderDisclosure = (dropdownId?: string) => {
    render(() => (
      <Menu>
        <Menu.Target data-testid="target-anchor">
          <button type="button" data-testid="trigger">
            Open
          </button>
        </Menu.Target>
        <Menu.Dropdown id={dropdownId} data-testid="dropdown">
          <Menu.Item>Action</Menu.Item>
        </Menu.Dropdown>
      </Menu>
    ));
    return {
      trigger: screen.getByTestId("trigger") as HTMLElement,
      anchor: screen.getByTestId("target-anchor") as HTMLElement,
    };
  };

  test("enriches a focusable child rather than the non-focusable wrapper", () => {
    const { trigger, anchor } = renderDisclosure();

    trigger.focus();
    expect(document.activeElement).toBe(trigger);
    expect(trigger).toHaveAttribute("aria-haspopup", "menu");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(anchor.tagName).toBe("SPAN");
    expect(anchor).not.toHaveAttribute("aria-haspopup");
  });

  test("Enter and Space toggle the menu and aria-expanded", () => {
    const { trigger } = renderDisclosure();

    fireEvent.keyDown(trigger, { key: "Enter" });
    expect(screen.getByTestId("dropdown")).toBeInTheDocument();
    expect(trigger).toHaveAttribute("aria-expanded", "true");

    fireEvent.keyDown(trigger, { key: " " });
    expect(screen.queryByTestId("dropdown")).toBeNull();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
  });

  // Policy (merge resolution, Option A): aria-controls is an always-valid
  // IDREF — present pre-open because MenuDropdown always mounts the
  // id-bearing container. While closed that container is only the hidden
  // placeholder (display:none, no menu role/content/testid); opening turns
  // the same node into the dropdown panel.
  test("aria-controls resolves while closed and open, to the same dropdown node", () => {
    const { trigger } = renderDisclosure();
    const id = trigger.getAttribute("aria-controls");
    expect(id).toBeTruthy();
    const closedPanel = document.getElementById(id!);
    expect(closedPanel).not.toBeNull();
    expect(closedPanel).not.toHaveAttribute("role");
    expect((closedPanel as HTMLElement).style.display).toBe("none");
    expect(screen.queryByTestId("dropdown")).toBeNull();
    expect(screen.queryByRole("menu")).toBeNull();

    fireEvent.keyDown(trigger, { key: "Enter" });
    expect(trigger).toHaveAttribute("aria-controls", id!);
    expect(document.getElementById(id!)).toBe(screen.getByTestId("dropdown"));
    expect(document.getElementById(id!)).toBe(closedPanel);

    fireEvent.keyDown(trigger, { key: " " });
    expect(screen.queryByTestId("dropdown")).toBeNull();
    expect(trigger).toHaveAttribute("aria-controls", id!);
    expect(document.getElementById(id!)).toBe(closedPanel);
    expect((closedPanel as HTMLElement).style.display).toBe("none");
  });

  test("an explicit dropdown id is reused for aria-controls", () => {
    const { trigger } = renderDisclosure("custom-menu-panel");
    // Pre-open the explicit id already resolves to the hidden placeholder.
    expect(trigger).toHaveAttribute("aria-controls", "custom-menu-panel");
    expect(document.getElementById("custom-menu-panel")).not.toBeNull();

    fireEvent.keyDown(trigger, { key: "Enter" });

    expect(trigger).toHaveAttribute("aria-controls", "custom-menu-panel");
    expect(document.getElementById("custom-menu-panel")).toBe(screen.getByTestId("dropdown"));
  });

  test("a non-focusable child becomes a real, keyboard-reachable button", () => {
    render(() => (
      <Menu>
        <Menu.Target data-testid="text-trigger">Open menu</Menu.Target>
        <Menu.Dropdown data-testid="dropdown">
          <Menu.Item>Action</Menu.Item>
        </Menu.Dropdown>
      </Menu>
    ));
    const trigger = screen.getByTestId("text-trigger") as HTMLButtonElement;

    expect(trigger.tagName).toBe("BUTTON");
    expect(trigger).toHaveAttribute("type", "button");
    trigger.focus();
    expect(document.activeElement).toBe(trigger);
    expect(trigger).toHaveAttribute("aria-haspopup", "menu");
    expect(trigger).toHaveAttribute("aria-expanded", "false");

    fireEvent.keyDown(trigger, { key: "Enter" });
    expect(screen.getByTestId("dropdown")).toBeInTheDocument();
    expect(trigger).toHaveAttribute("aria-expanded", "true");
  });

  test("a component that renders a button is enriched as well", () => {
    const GhostButton = () => (
      <button type="button" data-testid="component-trigger">
        Open
      </button>
    );
    render(() => (
      <Menu>
        <Menu.Target>
          <GhostButton />
        </Menu.Target>
        <Menu.Dropdown data-testid="dropdown">
          <Menu.Item>Action</Menu.Item>
        </Menu.Dropdown>
      </Menu>
    ));
    const trigger = screen.getByTestId("component-trigger");

    expect(trigger).toHaveAttribute("aria-haspopup", "menu");
    fireEvent.keyDown(trigger, { key: "Enter" });
    expect(screen.getByTestId("dropdown")).toBeInTheDocument();
  });

  // R38: the BacktestConfig pattern — a Button *component* trigger must carry
  // the disclosure attrs on its rendered <button>, not on MenuTarget's wrapper.
  test("a Button component trigger carries disclosure aria on the rendered button", () => {
    const [disabled, setDisabled] = createSignal(false);
    render(() => (
      <Menu>
        <Menu.Target>
          <Button variant="filled" size="sm" disabled={disabled()} aria-label="Open run options menu" data-testid="run-menu-btn">
            ▾
          </Button>
        </Menu.Target>
        <Menu.Dropdown data-testid="dropdown">
          <Menu.Item>Run Backtest</Menu.Item>
        </Menu.Dropdown>
      </Menu>
    ));
    const trigger = screen.getByTestId("run-menu-btn");

    expect(trigger.tagName).toBe("BUTTON");
    expect(trigger).toHaveAttribute("aria-haspopup", "menu");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    const controls = trigger.getAttribute("aria-controls");
    expect(controls).toBeTruthy();
    // Always-valid IDREF (R38): resolves pre-open to the hidden placeholder.
    const closedPanel = document.getElementById(controls!);
    expect(closedPanel).not.toBeNull();
    expect(trigger.parentElement).not.toHaveAttribute("aria-haspopup");

    // Button re-renders (spread re-runs) must not strip the imperative attrs.
    setDisabled(true);
    setDisabled(false);
    expect(trigger).toHaveAttribute("aria-haspopup", "menu");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveAttribute("aria-controls", controls!);

    fireEvent.click(trigger);
    expect(screen.getByTestId("dropdown")).toBeInTheDocument();
    expect(trigger).toHaveAttribute("aria-expanded", "true");
    expect(document.getElementById(controls!)).toBe(screen.getByTestId("dropdown"));
    expect(document.getElementById(controls!)).toBe(closedPanel);
  });

  // Deferred children (Show / function) create their trigger after MenuTarget's
  // body ran, so pre-mount capture misses them; attrs must still land on it.
  test("a deferred Button child (Show) carries disclosure aria, wrapper does not", () => {
    render(() => (
      <Menu>
        <Menu.Target>
          <Show when={true}>
            <Button variant="outline" data-testid="deferred-btn">
              Open
            </Button>
          </Show>
        </Menu.Target>
        <Menu.Dropdown data-testid="dropdown">
          <Menu.Item>Action</Menu.Item>
        </Menu.Dropdown>
      </Menu>
    ));
    const trigger = screen.getByTestId("deferred-btn");

    expect(trigger).toHaveAttribute("aria-haspopup", "menu");
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    const controls = trigger.getAttribute("aria-controls");
    expect(controls).toBeTruthy();
    expect(document.getElementById(controls!)).not.toBeNull();
    expect(trigger.parentElement).not.toHaveAttribute("aria-haspopup");
    expect(trigger.parentElement).not.toHaveAttribute("aria-expanded");
    expect(trigger.parentElement).not.toHaveAttribute("aria-controls");
  });

  test("a function-child Button carries disclosure aria on the rendered button", () => {
    render(() => (
      <Menu>
        <Menu.Target>{() => <Button variant="outline" data-testid="fn-btn">Open</Button>}</Menu.Target>
        <Menu.Dropdown data-testid="dropdown">
          <Menu.Item>Action</Menu.Item>
        </Menu.Dropdown>
      </Menu>
    ));
    const trigger = screen.getByTestId("fn-btn");

    expect(trigger).toHaveAttribute("aria-haspopup", "menu");
    expect(trigger.parentElement).not.toHaveAttribute("aria-haspopup");
  });

  // axe: nested-interactive. A component wrapper can return a generic span
  // around a real button; the fall-back <button> used to wrap that subtree and
  // leave two focusable controls nested inside each other.
  test("a component-wrapped button keeps exactly one interactive trigger", () => {
    const WrappedTrigger = () => (
      <span className="inline-flex">
        <button type="button" data-testid="wrapped-trigger">Open</button>
      </span>
    );
    render(() => (
      <Menu>
        <Menu.Target data-testid="wrapped-anchor">
          <WrappedTrigger />
        </Menu.Target>
        <Menu.Dropdown data-testid="dropdown">
          <Menu.Item>Action</Menu.Item>
        </Menu.Dropdown>
      </Menu>
    ));

    const trigger = screen.getByTestId("wrapped-trigger");
    expect(document.querySelectorAll("button")).toHaveLength(1);
    expect(screen.getByTestId("wrapped-anchor").tagName).toBe("SPAN");
    expect(trigger).toHaveAttribute("aria-haspopup", "menu");
    expect(trigger).toHaveAttribute("aria-expanded", "false");

    fireEvent.keyDown(trigger, { key: "Enter" });
    expect(screen.getByTestId("dropdown")).toBeInTheDocument();
    expect(trigger).toHaveAttribute("aria-expanded", "true");
  });

  test("a disabled button child stays a single, non-nested control", () => {
    render(() => (
      <Menu>
        <Menu.Target data-testid="anchor">
          <button type="button" disabled data-testid="disabled-trigger">
            Open
          </button>
        </Menu.Target>
        <Menu.Dropdown data-testid="dropdown">
          <Menu.Item>Action</Menu.Item>
        </Menu.Dropdown>
      </Menu>
    ));

    expect(screen.getByTestId("anchor").tagName).toBe("SPAN");
    expect(screen.getByTestId("disabled-trigger")).toHaveAttribute("aria-haspopup", "menu");
    expect(document.querySelectorAll("button")).toHaveLength(1);
  });

  // Array/fragment children arrive as a non-element node, so detection used
  // to miss the real button and wrap it in a second, nameless fallback
  // button — two tabbable triggers for one menu.
  test("an array-wrapped button keeps exactly one interactive trigger", () => {
    const IconTrigger = () => (
      <button type="button" data-testid="frag-trigger" aria-label="Open menu">
        <svg aria-hidden="true" width="14" height="14" />
      </button>
    );
    render(() => (
      <Menu>
        <Menu.Target data-testid="frag-anchor">
          {[<IconTrigger />]}
        </Menu.Target>
        <Menu.Dropdown data-testid="dropdown">
          <Menu.Item>Action</Menu.Item>
        </Menu.Dropdown>
      </Menu>
    ));

    const trigger = screen.getByTestId("frag-trigger");
    expect(document.querySelectorAll("button")).toHaveLength(1);
    expect(screen.getByTestId("frag-anchor").tagName).toBe("SPAN");
    expect(trigger).toHaveAttribute("aria-haspopup", "menu");
    expect(screen.getAllByRole("button", { name: "Open menu" })).toHaveLength(1);

    fireEvent.keyDown(trigger, { key: "Enter" });
    expect(screen.getByTestId("dropdown")).toBeInTheDocument();
  });

  test("a MenuTarget aria-label names the enriched child, not the span wrapper", () => {
    render(() => (
      <Menu>
        <Menu.Target data-testid="label-anchor" aria-label="More actions">
          <button type="button" data-testid="label-trigger" />
        </Menu.Target>
        <Menu.Dropdown data-testid="dropdown">
          <Menu.Item>Action</Menu.Item>
        </Menu.Dropdown>
      </Menu>
    ));

    expect(screen.getByTestId("label-trigger")).toHaveAttribute("aria-label", "More actions");
    expect(screen.getByTestId("label-anchor")).not.toHaveAttribute("aria-label");
    expect(screen.getAllByRole("button", { name: "More actions" })).toHaveLength(1);
  });

  test("advertised-but-unused renderTarget never reaches the DOM", () => {
    const { container } = render(() => (
      <Menu renderTarget={() => <button type="button">custom</button>}>
        <Menu.Target>
          <button type="button">Open</button>
        </Menu.Target>
        <Menu.Dropdown data-testid="dropdown">
          <Menu.Item>Action</Menu.Item>
        </Menu.Dropdown>
      </Menu>
    ));

    expect(container.innerHTML).not.toMatch(/renderTarget/i);
  });
});

describe("Menu — item states", () => {
  test("a plain item keeps neutral ink; an explicit tone paints", () => {
    render(() => (
      <Menu opened>
        <Menu.Dropdown>
          <Menu.Item data-testid="plain">Plain</Menu.Item>
          <Menu.Item data-testid="danger" color="error">Delete</Menu.Item>
          <Menu.Item data-testid="ok" color="success">Confirm</Menu.Item>
        </Menu.Dropdown>
      </Menu>
    ));

    expect(screen.getByTestId("plain").className).not.toContain("text-fin-primary");
    expect(screen.getByTestId("danger").className).toContain("text-fin-negative");
    expect(screen.getByTestId("ok").className).toContain("text-fin-positive");
  });

  test("keyboard focus paints the same raised row as hover", () => {
    render(() => (
      <Menu opened>
        <Menu.Dropdown>
          <Menu.Item data-testid="item">Action</Menu.Item>
        </Menu.Dropdown>
      </Menu>
    ));

    const item = screen.getByTestId("item");
    expect(item.className).toContain("hover:bg-fin-surface-alt");
    expect(item.className).toContain("focus:bg-fin-surface-alt");
    expect(item).toHaveAttribute("role", "menuitem");
    expect(item).toHaveAttribute("tabindex", "-1");
  });

  test("the menu row focus ring is STATE_FOCUS, never the selected wash", () => {
    render(() => (
      <Menu opened>
        <Menu.Dropdown>
          <Menu.Item data-testid="item">Action</Menu.Item>
        </Menu.Dropdown>
      </Menu>
    ));

    const item = screen.getByTestId("item");
    expect(item.className).toContain("focus-visible:ring-2");
    expect(item.className).toContain("focus-visible:ring-[var(--color-fin-state-focus)]");
    // The dropdown scrolls, so the ring is painted inside the row.
    expect(item.className).toContain("focus-visible:ring-inset");
    expect(item.className).not.toContain("bg-fin-primary/12");
  });

  test("a disabled item stays muted even when a tone is requested", () => {
    render(() => (
      <Menu opened>
        <Menu.Dropdown>
          <Menu.Item data-testid="disabled" color="error" disabled>Delete</Menu.Item>
        </Menu.Dropdown>
      </Menu>
    ));

    const item = screen.getByTestId("disabled");
    expect(item).toHaveAttribute("aria-disabled", "true");
    expect(item).toBeDisabled();
    expect(item.className).toContain("text-fin-text-muted");
  });
});
