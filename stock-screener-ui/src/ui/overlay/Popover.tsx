import { Show, createContext, createEffect, createMemo, createSignal, createUniqueId, onCleanup, splitProps, useContext } from "solid-js";
import { cn } from "../cn";
import * as palette from "../palette";
import { containBackground } from "./backgroundContainment";
import type {
  UIPopoverProps,
  UIPopoverTargetProps,
  UIPopoverDropdownProps,
} from "../types";

type PopoverProps = UIPopoverProps;

type PopoverContextValue = {
  anchorEl: () => HTMLElement | null;
  setAnchorEl: (el: HTMLElement | null) => void;
  open: () => boolean;
  onClose?: () => void;
  onChange?: (open: boolean) => void;
  position: () => string | undefined;
  offset: () => number | undefined;
  withArrow: () => boolean | undefined;
  width: () => number | string | undefined;
  shadow: () => string | undefined;
  controlledOpen: () => boolean | undefined;
  closeOnClickOutside: () => boolean;
  trapFocus: () => boolean | undefined;
  /** Id of the live dropdown, shared with the target for `aria-controls`. */
  dropdownId: () => string;
  setDropdownId: (id: string) => void;
};

const PopoverContext = createContext<PopoverContextValue | null>(null);

function usePopoverContext() {
  const ctx = useContext(PopoverContext);
  if (!ctx) throw new Error("Popover compound components must be used within Popover");
  return ctx;
}

const INTRINSICALLY_FOCUSABLE = new Set(["BUTTON", "INPUT", "SELECT", "TEXTAREA"]);

/**
 * An interactive child already owns (or intentionally opts out of) the tab
 * stop. Enriching it avoids nesting two controls — a disabled button must stay
 * one disabled control rather than gaining a focusable button around it.
 */
function interactiveChildElement(node: unknown): HTMLElement | undefined {
  if (typeof HTMLElement === "undefined" || !(node instanceof HTMLElement)) return undefined;
  if (INTRINSICALLY_FOCUSABLE.has(node.tagName)) return node;
  if (node.tagName === "A" && node.hasAttribute("href")) return node;
  const tabIndex = node.getAttribute("tabindex");
  return tabIndex !== null && tabIndex !== "-1" ? node : undefined;
}

function paddingSize(v: number | string): string {
  if (typeof v === "number") return `${v * 8}px`;
  const m: Record<string, string> = { xs: "4px", sm: "8px", md: "16px", lg: "24px", xl: "32px" };
  return m[v] ?? String(v);
}

/** Half-diagonal of the CSS triangle, in px. */
const ARROW = 5;

const VIEWPORT_GUTTER = 8;

// A declared numeric width is authoritative; otherwise the rendered box is the
// only source of truth (CSS width strings include `min()`/`vw` expressions).
function measuredPanelWidth(el: HTMLElement | undefined, declared: number | string | undefined): number {
  if (typeof declared === "number" && Number.isFinite(declared)) return declared;
  const rendered = el?.getBoundingClientRect().width ?? 0;
  if (rendered > 0) return rendered;
  const px = typeof declared === "string" ? /^(\d+(?:\.\d+)?)px$/.exec(declared.trim()) : null;
  return px ? Number.parseFloat(px[1]) : (el?.offsetWidth ?? 0);
}

const clampLeft = (desired: number, panelWidth: number, viewportWidth: number): number =>
  Math.round(Math.max(VIEWPORT_GUTTER, Math.min(desired, Math.max(VIEWPORT_GUTTER, viewportWidth - VIEWPORT_GUTTER - panelWidth))));

// Only elements in the tab sequence belong to the cycle: `tabindex="-1"`,
// disabled and hidden controls are reachable programmatically, not by Tab.
const FOCUSABLE_SELECTOR = [
  "a[href]",
  "area[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "iframe",
  "object",
  "embed",
  "audio[controls]",
  "video[controls]",
  "summary",
  "[contenteditable]:not([contenteditable='false'])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

function getFocusable(root: HTMLElement | undefined): HTMLElement[] {
  if (!root) return [];
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((el) => {
    if (el.getAttribute("tabindex") === "-1" || el.hasAttribute("disabled")) return false;
    if (el.hasAttribute("hidden") || el.getAttribute("aria-hidden") === "true") return false;
    if (el.closest("[inert]")) return false;
    const computed = window.getComputedStyle(el);
    return computed.display !== "none" && computed.visibility !== "hidden";
  });
}

export function Popover(props: PopoverProps) {
  const [known, rest] = splitProps(props as typeof props & Record<string, unknown>, [
    "children",
    "opened",
    "onClose",
    "onChange",
    "position",
    "withArrow",
    "width",
    "shadow",
    "offset",
    "trapFocus",
    "closeOnClickOutside",
    // Runtime swallows for older callers; no longer public API.
    "middlewares",
    "keepMounted",
    "className",
    "style",
    "id",
    "data-testid",
  ]);

  const [internalAnchorEl, setInternalAnchorEl] = createSignal<HTMLElement | null>(null);
  const [uncontrolledOpen, setUncontrolledOpen] = createSignal(false);
  const [dropdownId, setDropdownId] = createSignal(createUniqueId());

  const isControlled = createMemo(() => known.opened !== undefined);
  const open = createMemo(() => (isControlled() ? !!known.opened : uncontrolledOpen()));

  // Uncontrolled: open tracks anchorEl presence.
  createEffect(() => {
    if (!isControlled()) {
      setUncontrolledOpen(!!internalAnchorEl());
    }
  });

  const handleClose = () => {
    if (isControlled()) {
      known.onChange?.(false);
      known.onClose?.();
    } else {
      setInternalAnchorEl(null);
      setUncontrolledOpen(false);
      known.onChange?.(false);
      known.onClose?.();
    }
  };

  const setAnchorEl = (el: HTMLElement | null) => {
    setInternalAnchorEl(el);
    if (!isControlled()) {
      setUncontrolledOpen(!!el);
    }
  };

  // Controlled: when closed, clear anchorEl so the dropdown can remount cleanly.
  createEffect(() => {
    if (isControlled() && !known.opened) {
      setInternalAnchorEl(null);
    }
  });

  const ctxValue: PopoverContextValue = {
    anchorEl: internalAnchorEl,
    setAnchorEl,
    open,
    onClose: handleClose,
    onChange: known.onChange,
    position: () => known.position,
    offset: () => known.offset,
    withArrow: () => known.withArrow,
    width: () => known.width,
    shadow: () => known.shadow,
    controlledOpen: () => known.opened,
    closeOnClickOutside: () => known.closeOnClickOutside ?? true,
    trapFocus: () => known.trapFocus,
    dropdownId,
    setDropdownId,
  };

  // Solid's `children` prop is a lazy getter: reading `known.children` twice
  // (e.g. `typeof` then use) creates two copies of compound children, each
  // with its own dropdown effects/listeners. Read it exactly once.
  const renderChildren = () => {
    const child = known.children;
    return typeof child === "function"
      ? child({
          ref: internalAnchorEl,
          toggle: () => setAnchorEl(internalAnchorEl()),
          close: handleClose,
          opened: open(),
        })
      : child;
  };

  return (
    <PopoverContext.Provider value={ctxValue}>
      <span
        id={known.id}
        data-testid={known["data-testid"]}
        className={cn("inline-block", known.className)}
        style={{ display: "inline-block", ...(known.style as Record<string, string | undefined>) }}
        {...(rest as Record<string, unknown>)}
      >
        {renderChildren()}
      </span>
    </PopoverContext.Provider>
  );
}

export function PopoverTarget(props: UIPopoverTargetProps) {
  const [known, rest] = splitProps(props, ["children", "className", "style", "id", "data-testid", "onClick"]);
  const { setAnchorEl, anchorEl, open, controlledOpen, onChange, dropdownId } = usePopoverContext();

  // `children` is a lazy getter: read it once, then reuse the same node.
  const child = known.children;
  const interactiveChild = interactiveChildElement(child);
  let wrapperEl: HTMLElement | undefined;

  const toggle = (target: HTMLElement) => {
    if (controlledOpen() !== undefined) {
      setAnchorEl(target);
      onChange?.(!open());
    } else if (open() && anchorEl() === target) {
      setAnchorEl(null);
    } else {
      setAnchorEl(target);
    }
  };

  const handleClick = (e: MouseEvent) => {
    toggle(e.currentTarget as HTMLElement);
    known.onClick?.(e);
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Enter" && e.key !== " " && e.key !== "Spacebar") return;
    e.preventDefault();
    toggle(e.currentTarget as HTMLElement);
  };

  createEffect(() => {
    const el = interactiveChild ?? wrapperEl;
    if (!el) return;
    el.setAttribute("aria-haspopup", "dialog");
    el.setAttribute("aria-expanded", String(open()));
    // The dropdown mounts only while open, so advertising its id while closed
    // is a dangling IDREF (axe aria-valid-attr-value on every closed trigger).
    if (open()) el.setAttribute("aria-controls", dropdownId());
    else el.removeAttribute("aria-controls");
  });

  return interactiveChild ? (
    <span
      {...(rest as Record<string, unknown>)}
      id={known.id}
      data-testid={known["data-testid"]}
      className={cn("inline-block", known.className)}
      style={{ display: "inline-block", ...(known.style as Record<string, string | undefined>) }}
      ref={(el) => (wrapperEl = el)}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
    >
      {child}
    </span>
  ) : (
    <button
      type="button"
      {...(rest as Record<string, unknown>)}
      id={known.id}
      data-testid={known["data-testid"]}
      className={cn("inline-block", known.className)}
      style={{ display: "inline-block", ...(known.style as Record<string, string | undefined>) }}
      ref={(el) => (wrapperEl = el)}
      onClick={handleClick}
      onKeyDown={handleKeyDown}
    >
      {child}
    </button>
  );
}

export function PopoverDropdown(props: UIPopoverDropdownProps & { p?: number | string }) {
  const [known, rest] = splitProps(props, ["children", "className", "style", "p", "id"]);
  const { anchorEl, open, onClose, position, offset, width, withArrow, closeOnClickOutside, trapFocus, dropdownId, setDropdownId } =
    usePopoverContext();
  // Publish the panel id so the target's `aria-controls` names the live element,
  // including when the caller supplies an explicit id.
  const resolvedId = createMemo(() => known.id ?? dropdownId());
  createEffect(() => setDropdownId(resolvedId()));
  const [placeEl, setPlaceEl] = createSignal<HTMLDivElement | undefined>(undefined);
  const [place, setPlace] = createSignal<Record<string, string | undefined>>({});
  // Enter fade: mounted at opacity 0, settled on the next frame. MOTION_* drives
  // the timing and `motion-reduce` removes the transition.
  const [entered, setEntered] = createSignal(false);

  createEffect(() => {
    if (!open()) {
      setEntered(false);
      return;
    }
    if (!placeEl()) return;
    const frame = requestAnimationFrame(() => setEntered(true));
    onCleanup(() => cancelAnimationFrame(frame));
  });

  const placeDropdown = () => {
    const anchor = anchorEl();
    const el = placeEl();
    if (!open() || !anchor || !el) return;
    const rect = anchor.getBoundingClientRect();
    const off = offset() ?? 0;
    const vpW = window.innerWidth;
    const vpH = window.innerHeight;
    const panelW = measuredPanelWidth(el, width());
    const centreX = rect.left + rect.width / 2;
    const centreY = rect.top + rect.height / 2;
    let s: Record<string, string | undefined> = { position: "fixed" };
    let desiredLeft: number;
    switch (position()) {
      case "top":
        s.bottom = `${vpH - rect.top + off}px`;
        desiredLeft = centreX - panelW / 2;
        break;
      case "bottom":
        s.top = `${rect.bottom + off}px`;
        desiredLeft = centreX - panelW / 2;
        break;
      case "top-start":
        s.bottom = `${vpH - rect.top + off}px`;
        desiredLeft = rect.left;
        break;
      case "top-end":
        s.bottom = `${vpH - rect.top + off}px`;
        desiredLeft = rect.right - panelW;
        break;
      case "bottom-start":
        s.top = `${rect.bottom + off}px`;
        desiredLeft = rect.left;
        break;
      case "bottom-end":
        s.top = `${rect.bottom + off}px`;
        desiredLeft = rect.right - panelW;
        break;
      case "left":
        s.top = `${centreY}px`;
        s.transform = "translateY(-50%)";
        desiredLeft = rect.left - off - panelW;
        break;
      case "right":
        s.top = `${centreY}px`;
        // Keep the previous translateX(-50%) visual, baked into the left edge
        // so the same clamp can bound both sides of the panel.
        desiredLeft = rect.right + off - panelW / 2;
        break;
      default:
        s.top = `${rect.bottom + off}px`;
        desiredLeft = centreX - panelW / 2;
    }
    s.left = `${clampLeft(desiredLeft, panelW, vpW)}px`;
    const w = width();
    if (w != null) {
      s.width = typeof w === "number" ? `${w}px` : w;
    }
    setPlace(s);
  };

  createEffect(() => {
    const anchor = anchorEl();
    if (!open() || !anchor || !placeEl()) return;
    placeDropdown();
  });

  createEffect(() => {
    if (!open()) return;
    const remeasure = () => placeDropdown();
    window.addEventListener("resize", remeasure);
    window.addEventListener("scroll", remeasure, true);
    onCleanup(() => {
      window.removeEventListener("resize", remeasure);
      window.removeEventListener("scroll", remeasure, true);
    });
  });

  const restoreTarget = (fallback: HTMLElement | null): HTMLElement | null => {
    const anchor = anchorEl();
    if (!anchor) return fallback;
    if (anchor.matches(FOCUSABLE_SELECTOR)) return anchor;
    return getFocusable(anchor)[0] ?? fallback;
  };

  createEffect(() => {
    if (!open()) return;
    const previouslyFocused = document.activeElement as HTMLElement | null;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      onClose?.();
      // Closing unmounts the panel; hand focus back once the DOM has settled.
      queueMicrotask(() => restoreTarget(previouslyFocused)?.focus?.());
    };
    document.addEventListener("keydown", onKey);
    onCleanup(() => document.removeEventListener("keydown", onKey));
  });

  createEffect(() => {
    if (!open() || closeOnClickOutside() === false) return;
    const onDoc = (e: MouseEvent) => {
      const el = placeEl();
      const anchor = anchorEl();
      if (anchor && !anchor.contains(e.target as Node) && el && !el.contains(e.target as Node)) {
        onClose?.();
      }
    };
    document.addEventListener("mousedown", onDoc);
    onCleanup(() => document.removeEventListener("mousedown", onDoc));
  });

  createEffect(() => {
    if (!open() || !trapFocus()) return;
    const container = placeEl();
    if (!container) return;

    const previouslyFocused = document.activeElement as HTMLElement | null;
    // The target is usually a <span> wrapper: hand focus back to its trigger
    // rather than to the wrapper (which is not itself tabbable).
    const restore = () => restoreTarget(previouslyFocused)?.focus?.();

    // Contain the page behind the dialog exactly as Modal does. Release before
    // handing focus back: the trigger may have been inert while the trap ran.
    const releaseBackground = containBackground(container);

    (getFocusable(container)[0] ?? container).focus();

    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || e.altKey || e.ctrlKey || e.metaKey) return;
      const focusables = getFocusable(container);
      if (focusables.length === 0) {
        e.preventDefault();
        container.focus();
        return;
      }
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (active === last && !e.shiftKey) {
        e.preventDefault();
        first.focus();
      } else if (active === first && e.shiftKey) {
        e.preventDefault();
        last.focus();
      } else if (active == null || !focusables.includes(active)) {
        // Focus is on the container or outside the dropdown entirely: pull it
        // back to the matching edge instead of letting it escape the trap.
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      }
    };
    document.addEventListener("keydown", onKey, true);
    onCleanup(() => {
      document.removeEventListener("keydown", onKey, true);
      releaseBackground();
      restore();
    });
  });

  const padStyle = known.p != null ? { padding: paddingSize(known.p) } : undefined;

  /** Triangle on the edge facing the trigger; mirrors `position`. */
  const arrowStyle = (): Record<string, string | undefined> => {
    const p = position() ?? "bottom";
    const side = p.split("-")[0];
    const style: Record<string, string | undefined> = {
      position: "absolute",
      width: "0",
      height: "0",
      "border-width": `${ARROW}px`,
      "border-style": "solid",
      "border-color": "transparent",
    };
    if (side === "top") {
      style.bottom = `-${ARROW * 2}px`;
      style["border-top-color"] = palette.TOOLTIP_BORDER;
    } else if (side === "left") {
      style.right = `-${ARROW * 2}px`;
      style["border-left-color"] = palette.TOOLTIP_BORDER;
    } else if (side === "right") {
      style.left = `-${ARROW * 2}px`;
      style["border-right-color"] = palette.TOOLTIP_BORDER;
    } else {
      style.top = `-${ARROW * 2}px`;
      style["border-bottom-color"] = palette.TOOLTIP_BORDER;
    }
    if (side === "top" || side === "bottom") {
      if (p.endsWith("start")) style.left = "12px";
      else if (p.endsWith("end")) style.right = "12px";
      else {
        style.left = "50%";
        style["margin-left"] = `-${ARROW}px`;
      }
    } else if (p.endsWith("start")) style.top = "12px";
    else if (p.endsWith("end")) style.bottom = "12px";
    else {
      style.top = "50%";
      style["margin-top"] = `-${ARROW}px`;
    }
    return style;
  };

  // No `role="dialog"`/`aria-modal` here: UIPopoverDropdownProps has no
  // `title`/`aria-label` prop, so a dialog role would be unnamed. Keep the
  // popup semantics; trapFocus only constrains the Tab cycle.
  return (
    <Show when={open()}>
      <div
        id={resolvedId()}
        ref={(el) => setPlaceEl(el)}
        className={cn(
          // The panel itself must not clip: the arrow sits half outside its
          // edge. Scrolling lives on the inner body instead.
          "z-50 bg-fin-surface border border-fin-border rounded-md overflow-visible",
          "transition-opacity duration-[var(--motion-duration-base)] ease-[var(--motion-easing-standard)] motion-reduce:transition-none",
          known.className,
        )}
        style={{
          ...place(),
          ...padStyle,
          // A popover owns the popover elevation step.
          "box-shadow": palette.ELEVATION_POPOVER,
          opacity: entered() ? 1 : 0,
          ...(known.style as Record<string, string | undefined>),
        }}
        tabIndex={trapFocus() ? -1 : undefined}
        {...(rest as Record<string, unknown>)}
      >
        {withArrow() && <span data-popover-arrow="true" aria-hidden="true" style={arrowStyle()} />}
        <div class="overflow-auto">{known.children}</div>
      </div>
    </Show>
  );
}
