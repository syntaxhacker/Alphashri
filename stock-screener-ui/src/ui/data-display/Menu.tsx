import { createContext, createEffect, createMemo, createSignal, createUniqueId, onCleanup, Show, splitProps, untrack, useContext } from "solid-js";
import type { JSX } from "solid-js";
import { cn } from "../cn";
import * as palette from "../palette";
import { FOCUS_RING_INSET } from "../selection";
import type { UIMenuProps, UIMenuTargetProps, UIMenuDropdownProps, UIMenuItemProps } from "../types";

type MenuContextValue = {
  anchorEl: () => HTMLElement | null;
  /** Fallback anchor when a menu is opened programmatically (no target click). */
  containerEl: () => HTMLElement | null;
  setAnchorEl: (el: HTMLElement | null) => void;
  open: () => boolean;
  onClose: () => void;
  onOpen: (el: HTMLElement) => void;
  closeOnItemClick?: boolean;
  position: () => string | undefined;
  offset: () => number | undefined;
  withArrow: () => boolean | undefined;
  shadow: () => string | undefined;
  trigger: () => string | undefined;
  /** Id of the live dropdown, shared with the target for `aria-controls`. */
  dropdownId: () => string;
  setDropdownId: (id: string) => void;
  registerDropdownEl: (el: HTMLElement | null) => void;
  unregisterDropdownEl: (el: HTMLElement | null) => void;
  /** Live, enabled menu items in DOM order — the source of truth for arrow navigation. */
  getMenuItems: () => HTMLElement[];
  /** Move the single tab stop to `el` and focus it (roving tabindex). */
  focusMenuItem: (el: HTMLElement) => void;
  /** Which end the next open focuses: click/Enter/ArrowDown → first, ArrowUp → last. */
  initialFocus: () => "first" | "last";
  setInitialFocus: (where: "first" | "last") => void;
  loop: () => boolean;
};

const MenuContext = createContext<MenuContextValue | null>(null);

function useMenuContext() {
  const ctx = useContext(MenuContext);
  if (!ctx) throw new Error("Menu compound components must be used within Menu");
  return ctx;
}

const DEFAULT_SHADOW = palette.DIALOG_SHADOW;

const INTRINSICALLY_FOCUSABLE = new Set(["BUTTON", "INPUT", "SELECT", "TEXTAREA"]);
// A component wrapper (Button, ActionIcon, Tooltip, a caller's <span>) can put
// the real control below the top-level node. A fallback <button> around that
// subtree would nest interactive controls, so look through it as well.
const FOCUSABLE_SELECTOR = 'button, input, select, textarea, a[href], [tabindex]:not([tabindex="-1"])';
// MenuItem renders menuitem; checkable custom rows (TimeframeSelect) render
// menuitemcheckbox. Arrow navigation must see both or those rows are unreachable.
const MENU_ITEM_SELECTOR = '[role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]';

function isInteractive(node: HTMLElement): boolean {
  if (INTRINSICALLY_FOCUSABLE.has(node.tagName)) return true;
  if (node.tagName === "A" && node.hasAttribute("href")) return true;
  const tabIndex = node.getAttribute("tabindex");
  return tabIndex !== null && tabIndex !== "-1";
}

/**
 * An interactive child already owns (or intentionally opts out of) the tab
 * stop. Enriching it avoids nesting two controls — a disabled button must stay
 * one disabled control rather than gaining a focusable button around it.
 */
function interactiveChildElement(node: unknown): HTMLElement | undefined {
  if (typeof HTMLElement === "undefined") return undefined;
  // Solid children can arrive as an array or fragment (whitespace, fragments,
  // dynamic lists), not only a bare element — unwrap before probing, or a
  // real button child is missed and wrapped in a second fallback button.
  if (Array.isArray(node)) {
    for (const item of node) {
      const found = interactiveChildElement(item);
      if (found) return found;
    }
    return undefined;
  }
  if (node instanceof HTMLElement) {
    if (isInteractive(node)) return node;
    return node.querySelector<HTMLElement>(FOCUSABLE_SELECTOR) ?? undefined;
  }
  if (typeof DocumentFragment !== "undefined" && node instanceof DocumentFragment) {
    return node.querySelector<HTMLElement>(FOCUSABLE_SELECTOR) ?? undefined;
  }
  return undefined;
}

/** Viewport gutter the dropdown may never cross. */
const VIEWPORT_PAD = 8;
/** Narrowest sensible dropdown; also the width estimate before measurement. */
const MIN_MENU_W = 160;
/** Shell vertical padding (`py-1`) plus 1px top/bottom borders. */
const SHELL_CHROME_Y = 8 + 2;

type Side = "top" | "bottom" | "left" | "right";
type Align = "start" | "center" | "end";

export type MenuRect = Pick<DOMRect, "top" | "bottom" | "left" | "right" | "width" | "height">;

export type MenuPlacement = {
  top: number;
  left: number;
  maxHeight: number;
  side: Side;
};

function parsePosition(position?: string): { side: Side; align: Align } {
  const [sidePart, alignPart] = (position ?? "bottom-start").split("-");
  const side: Side =
    sidePart === "top" || sidePart === "left" || sidePart === "right" || sidePart === "bottom"
      ? sidePart
      : "bottom";
  const align: Align = alignPart === "start" ? "start" : alignPart === "end" ? "end" : "center";
  return { side, align };
}

const clamp = (value: number, min: number, max: number) => Math.min(Math.max(value, min), Math.max(min, max));

/**
 * Measured, viewport-clamped placement.
 *
 * A dropdown that only ever opens downward silently leaves the screen: the
 * options dock's bottom-row menu at 1280×720 rendered all 12 items below the
 * fold, and `overflow: hidden` made the last of them unreachable rather than
 * merely scrolled out. So the side is chosen from the space actually free,
 * `max-height` is bounded to that side, and both axes are clamped to a gutter.
 */
export function computeMenuPlacement(input: {
  anchor: MenuRect;
  viewport: { width: number; height: number };
  menu: { width: number; height: number };
  position?: string;
  offset?: number;
}): MenuPlacement {
  const { anchor, viewport, menu } = input;
  const gap = input.offset ?? 0;
  const { side: preferred, align } = parsePosition(input.position);
  // 0 means "not measurable yet" (pre-layout). Treating that as a real height
  // would clamp the menu to nothing and keep it unmeasurable forever.
  const naturalH = Math.max(0, menu.height);
  const width = menu.width > 0 ? menu.width : MIN_MENU_W;
  const maxLeft = Math.max(VIEWPORT_PAD, viewport.width - VIEWPORT_PAD - width);

  if (preferred === "left" || preferred === "right") {
    // Side-anchored menus (the rail's account menu) keep their side; flipping
    // them horizontally would cover the trigger they hang off. They are only
    // bounded vertically, and both the height and the top edge must give way.
    const space = preferred === "right"
      ? viewport.width - anchor.right - VIEWPORT_PAD - gap
      : anchor.left - VIEWPORT_PAD - gap;
    const boxWidth = Math.max(0, Math.min(width, space));
    const left = preferred === "right" ? anchor.right + gap : anchor.left - gap - boxWidth;
    const maxHeight = Math.max(0, viewport.height - VIEWPORT_PAD * 2);
    const boxHeight = Math.min(naturalH > 0 ? naturalH : maxHeight, maxHeight);
    return {
      top: Math.round(clamp(verticalAlign(anchor, boxHeight, align, viewport), VIEWPORT_PAD, viewport.height - VIEWPORT_PAD - boxHeight)),
      left: Math.round(clamp(left, VIEWPORT_PAD, maxLeft)),
      maxHeight: Math.round(boxHeight),
      side: preferred,
    };
  }

  const spaceBelow = Math.max(0, viewport.height - anchor.bottom - VIEWPORT_PAD - gap);
  const spaceAbove = Math.max(0, anchor.top - VIEWPORT_PAD - gap);
  const prefersUp = preferred === "top";
  const preferredSpace = prefersUp ? spaceAbove : spaceBelow;
  const otherSpace = prefersUp ? spaceBelow : spaceAbove;
  // Flip into the other side when the preferred one cannot hold the menu and
  // the other one is genuinely roomier. In a short viewport neither side fits,
  // and staying put would clamp the list to a few unusable pixels.
  const openUp = naturalH > 0
    ? (preferredSpace < naturalH && otherSpace > preferredSpace ? !prefersUp : prefersUp)
    : spaceAbove > spaceBelow;
  const sideSpace = openUp ? spaceAbove : spaceBelow;
  // `max-height` is sized to the chosen side. Clamping `top` afterwards while
  // keeping a full height is what silently pushed the last items off the edge.
  const maxHeight = naturalH > 0 ? Math.min(naturalH, sideSpace) : sideSpace;
  const top = openUp ? anchor.top - gap - maxHeight : anchor.bottom + gap;

  return {
    top: Math.round(clamp(top, VIEWPORT_PAD, viewport.height - VIEWPORT_PAD - maxHeight)),
    left: Math.round(clamp(horizontalAlign(anchor, width, align), VIEWPORT_PAD, maxLeft)),
    maxHeight: Math.round(maxHeight),
    side: openUp ? "top" : "bottom",
  };
}

function horizontalAlign(anchor: MenuRect, width: number, align: Align): number {
  if (align === "start") return anchor.left;
  if (align === "end") return anchor.right - width;
  return anchor.left + anchor.width / 2 - width / 2;
}

function verticalAlign(anchor: MenuRect, height: number, align: Align, viewport: { height: number }): number {
  if (align === "start") return anchor.top;
  if (align === "end") return anchor.bottom - height;
  return clamp(
    anchor.top + anchor.height / 2 - height / 2,
    VIEWPORT_PAD,
    viewport.height - VIEWPORT_PAD - height,
  );
}

export function Menu(props: UIMenuProps) {
  const [known, rest] = splitProps(props as typeof props & Record<string, unknown>, [
    "trigger",
    "opened",
    "onChange",
    "position",
    "offset",
    "withArrow",
    "shadow",
    "closeOnItemClick",
    "closeOnClickOutside",
    "loop",
    "children",
    // Retained as a runtime swallow for older callers; no longer public API.
    "renderTarget",
    "className",
    "style",
    "id",
    "data-testid",
  ]);

  const [internalAnchorEl, setInternalAnchorEl] = createSignal<HTMLElement | null>(null);
  // Stable across renders. MenuTarget always advertises it via
  // `aria-controls`: MenuDropdown always mounts the id-bearing container
  // (a display:none placeholder while closed), so the IDREF always resolves.
  const [dropdownId, setDropdownId] = createSignal(createUniqueId());
  // The dropdown node the outside-click handler must treat as "inside". It is
  // written by `MenuDropdown` only after that node has been inserted, so a
  // construction pass that never reaches the DOM cannot win the slot.
  const [dropdownElRef, setDropdownEl] = createSignal<HTMLElement | null>(null);
  const [initialFocus, setInitialFocus] = createSignal<"first" | "last">("first");
  let wrapperEl: HTMLDivElement | undefined;
  const containerEl = () => wrapperEl ?? null;

  const isControlled = createMemo(() => known.opened !== undefined);
  const open = createMemo(() => (isControlled() ? !!known.opened : !!internalAnchorEl()));

  const setAnchorEl = (el: HTMLElement | null) => {
    setInternalAnchorEl(el);
    known.onChange?.(!!el);
  };

  const onClose = () => {
    setInternalAnchorEl(null);
    known.onChange?.(false);
  };

  const onOpen = (el: HTMLElement) => {
    setInternalAnchorEl(el);
    known.onChange?.(true);
  };

  // The anchor is MenuTarget's wrapper (a span when the child is a real
  // button), so resolving it must land on the focusable trigger itself —
  // focusing the span would be a no-op.
  const resolveTriggerEl = (): HTMLElement | null => {
    const anchor = internalAnchorEl();
    if (anchor) return interactiveChildElement(anchor) ?? anchor;
    // A programmatically opened (controlled) menu has no recorded anchor.
    return wrapperEl?.querySelector<HTMLElement>("[aria-haspopup='menu']") ?? null;
  };

  // Close paths that originate from the keyboard or an item activation return
  // focus to the trigger; the dropdown node unmounting would otherwise drop
  // focus to <body>. Outside-mousedown dismissal deliberately bypasses this
  // (the raw onClose) so a click elsewhere keeps the focus it claimed.
  const closeAndRestoreFocus = () => {
    const trigger = resolveTriggerEl();
    onClose();
    if (trigger?.isConnected) trigger.focus();
  };

  createEffect(() => {
    if (isControlled() && !known.opened) setInternalAnchorEl(null);
  });

  // `children` is a props getter: every read constructs a fresh element tree and
  // runs the compound components' bodies. The old
  // `typeof children === "function" ? children(...) : children` expression read
  // the getter twice, so a second (never-inserted) dropdown tree was built and
  // its ref registered last — the outside-click handler then compared an
  // in-menu click against a detached node and closed the menu before the click
  // landed. Read it exactly once, here, inside the provider's owner so the
  // compound components still see the context and stay reactive.
  const children = () => {
    const value = known.children;
    return typeof value === "function"
      ? (value as unknown as (payload: { open: boolean; close: () => void }) => JSX.Element)({
          open: open(),
          close: closeAndRestoreFocus,
        })
      : value;
  };

  const registerDropdownEl = (el: HTMLElement | null) => {
    if (!el) return;
    setDropdownEl(el);
  };

  const unregisterDropdownEl = (el: HTMLElement | null) => {
    if (!el) return;
    setDropdownEl((current) => (current === el ? null : current));
  };

  const getMenuItems = () => {
    const dropdown = dropdownElRef();
    if (!dropdown) return [];
    return Array.from(dropdown.querySelectorAll<HTMLElement>(MENU_ITEM_SELECTOR)).filter(
      (el) => !el.hasAttribute("disabled") && el.getAttribute("aria-disabled") !== "true",
    );
  };

  const focusMenuItem = (el: HTMLElement) => {
    for (const item of getMenuItems()) item.setAttribute("tabindex", item === el ? "0" : "-1");
    el.focus();
  };

  createEffect(() => {
    // Outside-dismiss is the default: a menu that stays open until Escape or a
    // second target click reads as stuck. Callers opt out explicitly.
    if (!open() || known.closeOnClickOutside === false) return;
    const handleMousedown = (e: MouseEvent) => {
      const target = e.target as Node;
      // A programmatically opened menu has no recorded target: treat the wrapper
      // as the anchor, or the first click anywhere would dismiss it.
      const anchor = internalAnchorEl() ?? containerEl();
      const dropdown = dropdownElRef();
      if (anchor && anchor.contains(target)) return;
      if (dropdown && dropdown.contains(target)) return;
      onClose();
    };
    document.addEventListener("mousedown", handleMousedown);
    onCleanup(() => document.removeEventListener("mousedown", handleMousedown));
  });

  createEffect(() => {
    if (!open()) return;
    const handleKeydown = (e: KeyboardEvent) => {
      if (e.key === "Escape") closeAndRestoreFocus();
    };
    document.addEventListener("keydown", handleKeydown);
    onCleanup(() => document.removeEventListener("keydown", handleKeydown));
  });

  const ctxValue: MenuContextValue = {
    anchorEl: internalAnchorEl,
    containerEl,
    setAnchorEl,
    open,
    // Activation/Escape closes restore focus; the outside-mousedown handler
    // above uses the raw onClose and does not.
    onClose: closeAndRestoreFocus,
    onOpen,
    closeOnItemClick: known.closeOnItemClick ?? true,
    position: () => known.position,
    offset: () => known.offset,
    withArrow: () => known.withArrow,
    shadow: () => known.shadow,
    trigger: () => known.trigger,
    dropdownId,
    setDropdownId,
    registerDropdownEl,
    unregisterDropdownEl,
    getMenuItems,
    focusMenuItem,
    initialFocus,
    setInitialFocus,
    loop: () => known.loop ?? true,
  };

  return (
    <MenuContext.Provider value={ctxValue}>
      <div
        id={known.id}
        ref={(el) => (wrapperEl = el)}
        className={cn("ui-menu", "inline-block", known.className)}
        style={known.style as Record<string, string | undefined>}
        data-testid={known["data-testid"]}
        {...(rest as Record<string, unknown>)}
      >
        {children()}
      </div>
    </MenuContext.Provider>
  );
}

export function MenuTarget(props: UIMenuTargetProps) {
  const [known, rest] = splitProps(props, [
    "children",
    "className",
    "style",
    "id",
    "data-testid",
    "onClick",
    "onMouseEnter",
  ]);
  const { setAnchorEl, anchorEl, open, onClose, trigger, dropdownId, getMenuItems, focusMenuItem, setInitialFocus } =
    useMenuContext();
  const isHover = createMemo(() => trigger() === "hover" || trigger() === "click-hover");

  // `children` is a lazy getter — every read builds a fresh element tree. Read
  // it once and reuse the resulting node so enrichment lands on the live child.
  const child = known.children;
  const interactiveChild = interactiveChildElement(child);
  let wrapperEl: HTMLElement | undefined;

  // A label on MenuTarget names the trigger, whichever branch renders it:
  // the fallback button carries it directly; the enriched child receives it
  // (in the effect below) instead of the nameless-function span wrapper.
  const restProps = rest as Record<string, unknown>;
  const targetLabel = restProps["aria-label"] as string | undefined;
  const wrapperProps: Record<string, unknown> = { ...restProps };
  delete wrapperProps["aria-label"];

  const toggle = (target: HTMLElement) => {
    if (open() && anchorEl() === target) onClose();
    else {
      setInitialFocus("first");
      setAnchorEl(target);
    }
  };

  const handleClick = (e: MouseEvent) => {
    toggle(e.currentTarget as HTMLElement);
    known.onClick?.(e);
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const items = getMenuItems();
      if (open()) {
        if (!items.length) return;
        focusMenuItem(e.key === "ArrowDown" ? items[0] : items[items.length - 1]);
      } else {
        // The dropdown's open effect focuses the end the arrow asked for.
        setInitialFocus(e.key === "ArrowDown" ? "first" : "last");
        setAnchorEl(e.currentTarget as HTMLElement);
      }
      return;
    }
    if (e.key !== "Enter" && e.key !== " " && e.key !== "Spacebar") return;
    // The child is usually a native button. Cancel its activation so the menu
    // toggles once instead of opening on keydown then closing on the click.
    e.preventDefault();
    toggle(e.currentTarget as HTMLElement);
  };

  const handleMouseEnter = (e: MouseEvent) => {
    if (isHover() && !open()) {
      setInitialFocus("first");
      setAnchorEl(e.currentTarget as HTMLElement);
    }
    known.onMouseEnter?.(e);
  };

  // Disclosure attrs belong on the focusable trigger itself. Resolve against
  // the mounted subtree, not only the pre-mount capture: deferred children
  // (Show, function children) create their trigger after this body ran, so
  // capture misses them and the attrs would land on the wrapper instead.
  let ariaEl: HTMLElement | undefined;
  let ariaLabelApplied = false;
  createEffect(() => {
    const mountedChild = wrapperEl?.querySelector<HTMLElement>(FOCUSABLE_SELECTOR);
    const el = interactiveChild ?? mountedChild ?? wrapperEl;
    if (!el) return;
    if (ariaEl && ariaEl !== el) {
      ariaEl.removeAttribute("aria-haspopup");
      ariaEl.removeAttribute("aria-expanded");
      ariaEl.removeAttribute("aria-controls");
      if (ariaLabelApplied) ariaEl.removeAttribute("aria-label");
      ariaLabelApplied = false;
    }
    if (targetLabel && !el.getAttribute("aria-label")) {
      el.setAttribute("aria-label", targetLabel);
      ariaLabelApplied = true;
    }
    el.setAttribute("aria-haspopup", "menu");
    el.setAttribute("aria-expanded", String(open()));
    // Always-valid IDREF: MenuDropdown always mounts the container bearing
    // this id (display:none placeholder while closed, role="menu" panel
    // while open), so aria-controls resolves at all times (R38 contract).
    el.setAttribute("aria-controls", dropdownId());
    ariaEl = el;
  });

  // A focusable child keeps its own tab stop and carries the disclosure ARIA;
  // otherwise the wrapper itself becomes the real, keyboard-reachable trigger.
  return interactiveChild ? (
    <span
      {...wrapperProps}
      id={known.id}
      data-testid={known["data-testid"]}
      className={cn(known.className)}
      style={known.style as Record<string, string | undefined>}
      ref={(el) => (wrapperEl = el)}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      onMouseEnter={handleMouseEnter}
    >
      {child}
    </span>
  ) : (
    <button
      type="button"
      {...wrapperProps}
      aria-label={targetLabel}
      id={known.id}
      data-testid={known["data-testid"]}
      className={cn(known.className)}
      style={known.style as Record<string, string | undefined>}
      ref={(el) => (wrapperEl = el)}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
      onMouseEnter={handleMouseEnter}
    >
      {child}
    </button>
  );
}

export function MenuDropdown(props: UIMenuDropdownProps) {
  const [known, rest] = splitProps(props, ["children", "className", "style", "id", "data-testid"]);
  const {
    open,
    position,
    offset,
    shadow,
    withArrow,
    anchorEl,
    containerEl,
    registerDropdownEl,
    unregisterDropdownEl,
    getMenuItems,
    focusMenuItem,
    initialFocus,
    setInitialFocus,
    loop,
    dropdownId,
    setDropdownId,
  } = useMenuContext();

  // An explicit dropdown id wins; otherwise publish the generated one so the
  // target's `aria-controls` always names the element this component renders.
  const resolvedId = createMemo(() => known.id ?? dropdownId());
  createEffect(() => setDropdownId(resolvedId()));

  // `equals: false` so a re-created element is re-registered even when the new
  // node compares equal; the previous node is unregistered by this effect's
  // cleanup when `open` flips or the element changes.
  const [dropdownEl, setDropdownEl] = createSignal<HTMLElement | null>(null, { equals: false });
  const [placement, setPlacement] = createSignal<MenuPlacement | null>(null);
  let innerEl: HTMLElement | undefined;

  const naturalMenuHeight = (shell: HTMLElement | null): number => {
    const shellHeight = shell?.getBoundingClientRect().height ?? 0;
    // The inner element is the scroll container, so its `scrollHeight` is the
    // full content height even after `max-height` has capped the shell. Using
    // the shell alone would make a capped menu report its cap as its natural
    // height, and it could never grow back when the viewport does.
    const contentHeight = innerEl ? innerEl.scrollHeight + SHELL_CHROME_Y : 0;
    return Math.max(shellHeight, contentHeight);
  };

  const place = () => {
    // A queued re-measure or a scroll listener can fire after the menu closed.
    if (!open()) return;
    // A controlled menu can open with no recorded target (no click), so anchor
    // to the menu wrapper rather than leaving the dropdown unpositioned.
    const anchor = anchorEl() ?? containerEl();
    if (!anchor) return;
    const el = dropdownEl();
    const anchorRect = anchor.getBoundingClientRect();
    const next = computeMenuPlacement({
      anchor: {
        top: anchorRect.top,
        bottom: anchorRect.bottom,
        left: anchorRect.left,
        right: anchorRect.right,
        width: anchorRect.width,
        height: anchorRect.height,
      },
      viewport: { width: window.innerWidth, height: window.innerHeight },
      menu: { width: el?.getBoundingClientRect().width ?? 0, height: naturalMenuHeight(el) },
      position: position(),
      offset: offset() ?? 0,
    });
    // Placement runs twice per open (measure, then re-measure once `max-height`
    // has been applied) — skip the second write when nothing moved.
    const current = untrack(() => placement());
    if (
      current &&
      current.top === next.top &&
      current.left === next.left &&
      current.maxHeight === next.maxHeight &&
      current.side === next.side
    ) {
      return;
    }
    setPlacement(next);
  };

  createEffect(() => {
    if (!open()) {
      setPlacement(null);
      return;
    }
    // `dropdownEl` is tracked so placement re-runs once the always-mounted
    // container has been measured rather than clamping to a zero-height box.
    if (!dropdownEl()) return;
    place();
    // `max-height` is only written once a placement exists, so the first pass
    // measures the menu's natural size; the microtask re-measures the capped
    // box, which is what keeps `top` consistent with the height it renders at.
    queueMicrotask(place);
  });

  createEffect(() => {
    const el = dropdownEl();
    // `open` is tracked so closing unregisters: the container stays mounted
    // as the closed placeholder, so Solid never calls its ref with `null`;
    // without this the outside-click handler would treat the closed shell
    // as the live dropdown.
    if (!open() || !el) return;
    registerDropdownEl(el);
    onCleanup(() => unregisterDropdownEl(el));
  });

  createEffect(() => {
    if (!open() || !dropdownEl()) return;
    // Arrow keys move a single tab stop; the first item owns it on open.
    // The dropdown is `visibility:hidden` until the placement effect measures
    // it, and focusing a hidden element is a no-op in a real browser — that
    // left focus on the trigger. Defer to a microtask so placement and the
    // visibility style write have landed before focus is applied.
    queueMicrotask(() => {
      if (!open()) return;
      const items = getMenuItems();
      if (!items.length) return;
      const target = initialFocus() === "last" ? items[items.length - 1] : items[0];
      setInitialFocus("first");
      focusMenuItem(target);
    });
  });

  const handleKeyDown = (e: KeyboardEvent) => {
    const items = getMenuItems();
    if (!items.length) return;
    // A pointer click can land focus on a descendant control inside a row
    // (e.g. TimeframeSelect's decorative checkbox input); its row is active.
    const active = document.activeElement as HTMLElement | null;
    const activeIndex = items.findIndex((el) => el === active || (active !== null && el.contains(active)));
    let next: HTMLElement | undefined;

    switch (e.key) {
      case "ArrowDown":
        next = activeIndex < 0
          ? items[0]
          : loop()
            ? items[(activeIndex + 1) % items.length]
            : items[Math.min(activeIndex + 1, items.length - 1)];
        break;
      case "ArrowUp":
        next = activeIndex < 0
          ? items[items.length - 1]
          : loop()
            ? items[(activeIndex - 1 + items.length) % items.length]
            : items[Math.max(activeIndex - 1, 0)];
        break;
      case "Home":
        next = items[0];
        break;
      case "End":
        next = items[items.length - 1];
        break;
      case "Enter":
      case " ":
      case "Spacebar": {
        const item = activeIndex >= 0 ? items[activeIndex] : items[0];
        if (!item) return;
        // Suppress the native button activation so this fires exactly once in
        // browsers too (Enter on keydown, Space on keyup).
        e.preventDefault();
        e.stopPropagation();
        item.click();
        return;
      }
      default:
        return;
    }

    e.preventDefault();
    e.stopPropagation();
    if (next) focusMenuItem(next);
  };

  createEffect(() => {
    if (!open()) return;
    // A scroll inside the menu itself must not move it; only an ancestor
    // scroller (the dock, the page) relocating the target does.
    const onMove = (e: Event) => {
      const el = dropdownEl();
      if (el && e.target instanceof Node && el.contains(e.target)) return;
      place();
    };
    window.addEventListener("resize", onMove);
    window.addEventListener("scroll", onMove, true);
    onCleanup(() => {
      window.removeEventListener("resize", onMove);
      window.removeEventListener("scroll", onMove, true);
    });
  });

  const maxHeight = () => placement()?.maxHeight;

  const dropdownStyle = createMemo<Record<string, string | undefined>>(() => {
    const p = placement();
    return {
      top: `${p?.top ?? 0}px`,
      left: `${p?.left ?? 0}px`,
      // Left unset on the measuring pass: a `max-height: 0px` shell collapses
      // the box, and every later measurement would read zero too.
      "max-height": p ? `${p.maxHeight}px` : undefined,
      // `visibility` rather than `display` so the measuring pass still lays out.
      visibility: p ? "visible" : "hidden",
      "box-shadow": shadow() ?? DEFAULT_SHADOW,
      ...(known.style as Record<string, string | undefined>),
      // Closed: the always-mounted container is only the aria-controls
      // target, so it must not participate in layout or the a11y tree.
      ...(open() ? {} : { display: "none" }),
    };
  });

  // The container is always mounted so the trigger's `aria-controls` is
  // an always-valid IDREF. While closed it is only that id-bearing shell:
  // no `role="menu"`, no content (children mount only while open below),
  // no `data-testid`, and `display: none` via `dropdownStyle` — the same
  // element becomes the open menu panel, so both states share one id/node.
  return (
    <div
      id={resolvedId()}
      ref={(el) => setDropdownEl(el)}
      role={open() ? "menu" : undefined}
      className={cn(
        "ui-menu-dropdown",
        "fixed z-[100] min-w-[160px] bg-fin-surface border border-fin-border rounded-fin text-fin-text text-ui-label py-1 outline-none",
        withArrow() ? "with-arrow" : "",
        known.className,
      )}
      onKeyDown={handleKeyDown}
      style={dropdownStyle()}
      data-testid={open() ? known["data-testid"] : undefined}
      {...(rest as Record<string, unknown>)}
    >
      <Show when={open()}>
        <Show when={withArrow()}>
          <div
            className={cn(
              "ui-menu-arrow absolute left-3 w-[12px] h-[12px] bg-fin-surface border-fin-border rotate-45",
              placement()?.side === "top"
                ? "-bottom-[7px] border-b border-r"
                : "-top-[7px] border-t border-l",
            )}
            aria-hidden="true"
          />
        </Show>
        <div
          ref={(el) => (innerEl = el)}
          className="ui-menu-dropdown-inner overflow-y-auto overscroll-contain"
          style={maxHeight() === undefined ? {} : { "max-height": `${Math.max(0, maxHeight()! - SHELL_CHROME_Y)}px` }}
        >
          {known.children}
        </div>
      </Show>
    </div>
  );
}

const MENU_ITEM_TONE: Record<string, string> = {
  "fin-primary": "text-fin-primary",
  "fin-positive": "text-fin-positive",
  "fin-negative": "text-fin-negative",
  "fin-warning": "text-fin-warning",
  "fin-info": "text-fin-info",
  "fin-text-muted": "text-fin-text-muted",
};

export function MenuItem(props: UIMenuItemProps) {
  const [known, rest] = splitProps(props, [
    "leftSection",
    "rightSection",
    "color",
    "disabled",
    "onClick",
    "children",
    "className",
    "style",
    "id",
    "data-testid",
  ]);
  const { onClose, closeOnItemClick } = useMenuContext();

  const tone = createMemo(() => {
    switch (known.color) {
      case "success": return "fin-positive";
      case "error":
      case "danger": return "fin-negative";
      case "warning": return "fin-warning";
      case "info": return "fin-info";
      case "secondary": return "fin-text-muted";
      case "primary": return "fin-primary";
      default: return undefined;
    }
  });

  const handleClick = (e: MouseEvent) => {
    if (known.disabled) return;
    known.onClick?.(e);
    if (closeOnItemClick) onClose();
  };

  const cls = createMemo(() =>
    cn(
      "ui-menu-item",
      "flex w-full items-center gap-2 rounded-sm px-3 py-1.5 text-left text-ui-label border-none bg-transparent outline-none text-fin-text",
      known.disabled
        ? "text-fin-text-muted opacity-60 cursor-default"
        : `cursor-pointer hover:bg-fin-surface-alt focus:bg-fin-surface-alt ${FOCUS_RING_INSET}`,
      // A tone is an explicit request (danger action, success confirmation).
      // Without one the item keeps the neutral text ink instead of every row
      // inheriting the amber chrome. Disabled wins over any requested tone.
      tone() && !known.disabled ? MENU_ITEM_TONE[tone()!] : "",
      known.className,
    ),
  );

  return (
    <button
      type="button"
      role="menuitem"
      id={known.id}
      tabIndex={-1}
      aria-disabled={known.disabled || undefined}
      disabled={known.disabled}
      className={cls()}
      style={known.style as Record<string, string | undefined>}
      data-testid={known["data-testid"]}
      onClick={handleClick}
      {...(rest as Record<string, unknown>)}
    >
      <Show when={known.leftSection}>
        <span className="ui-menu-item-section shrink-0">{known.leftSection}</span>
      </Show>
      <span className="flex-1 min-w-0 truncate">{known.children}</span>
      <Show when={known.rightSection}>
        <span className="ui-menu-item-section shrink-0">{known.rightSection}</span>
      </Show>
    </button>
  );
}

function MenuDivider(props: any) {
  const [local, rest] = splitProps(props, ["className", "style", "dataTestid"]);
  return (
    <hr
      role="separator"
      className={cn("ui-menu-divider", "border-0 border-t border-fin-border mx-3 my-1", local.className)}
      style={local.style}
      data-testid={local.dataTestid}
      {...rest}
    />
  );
}

function MenuLabel(props: any) {
  const [local, rest] = splitProps(props, ["children", "className", "style"]);
  return (
    <div
      className={cn("ui-menu-label", "px-3 py-1 text-ui-micro font-semibold uppercase text-fin-text-muted", local.className)}
      style={local.style}
      {...rest}
    >
      {local.children}
    </div>
  );
}

Menu.Target = MenuTarget;
Menu.Dropdown = MenuDropdown;
Menu.Item = MenuItem;
Menu.Divider = MenuDivider as any;
Menu.Label = MenuLabel as any;
