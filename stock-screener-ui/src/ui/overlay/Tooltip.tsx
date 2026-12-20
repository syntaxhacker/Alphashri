import { createEffect, createSignal, createUniqueId, onCleanup, splitProps } from "solid-js";
import { Portal } from "solid-js/web";
import { cn } from "../cn";
import { FOCUS_RING } from "../selection";
import * as palette from "../palette";
import type { UITooltipProps } from "../types";
import { modalLayerCount } from "./layerStack";

type TooltipProps = UITooltipProps & {
  onFocus?: (e: FocusEvent) => void;
  onBlur?: (e: FocusEvent) => void;
  "aria-describedby"?: string;
};

type TooltipPosition = NonNullable<UITooltipProps["position"]>;

// The arrow sits on the edge opposite the tooltip's placement (ARROW_POS) and
// points away from the box, back at the trigger: a tooltip above the trigger
// carries a downward triangle on its bottom edge, which is the top border.
const ARROW_SIDE: Record<TooltipPosition, "t" | "r" | "b" | "l"> = {
  top: "t",
  bottom: "b",
  left: "l",
  right: "r",
  "top-start": "t",
  "top-end": "t",
  "bottom-start": "b",
  "bottom-end": "b",
  "left-start": "l",
  "left-end": "l",
  "right-start": "r",
  "right-end": "r",
};

type ArrowPos = { bottom?: string; left?: string; transform?: string; top?: string; right?: string };
const ARROW_POS: Record<TooltipPosition, ArrowPos> = {
  top: { bottom: "-10px", left: "50%", transform: "translateX(-50%)" },
  bottom: { top: "-10px", left: "50%", transform: "translateX(-50%)" },
  left: { right: "-10px", top: "50%", transform: "translateY(-50%)" },
  right: { left: "-10px", top: "50%", transform: "translateY(-50%)" },
  "top-start": { bottom: "-10px", left: "8px" },
  "top-end": { bottom: "-10px", right: "8px" },
  "bottom-start": { top: "-10px", left: "8px" },
  "bottom-end": { top: "-10px", right: "8px" },
  "left-start": { right: "-10px", top: "8px" },
  "left-end": { right: "-10px", bottom: "8px" },
  "right-start": { left: "-10px", top: "8px" },
  "right-end": { left: "-10px", bottom: "8px" },
};

/** Gap between the trigger and the floating box, in px. */
const GAP = 6;
/** Minimum distance from any viewport edge. */
const PAD = 8;

/**
 * Above every app surface a tooltip can be triggered from (toolbar z-5, app
 * chrome z-1299, dialogs z-1300, market panel z-1400) and below toasts.
 */
const TOOLTIP_Z_CLASS = "z-[2000]";

/** The slot on the other side of the trigger. */
const OPPOSITE: Record<TooltipPosition, TooltipPosition> = {
  top: "bottom",
  bottom: "top",
  left: "right",
  right: "left",
  "top-start": "bottom-start",
  "top-end": "bottom-end",
  "bottom-start": "top-start",
  "bottom-end": "top-end",
  "left-start": "right-start",
  "left-end": "right-end",
  "right-start": "left-start",
  "right-end": "left-end",
};

/**
 * Real controls a tooltip must never cover. The trigger's own subtree and its
 * ancestors are excluded at runtime, so a button wrapped by a tooltip is not
 * an obstacle to itself.
 */
const INTERACTIVE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "summary",
  "[contenteditable='true']",
  "[role='button']",
  "[role='link']",
  "[role='tab']",
  "[role='menuitem']",
  "[role='option']",
  "[role='switch']",
  "[role='checkbox']",
  "[role='combobox']",
  "[role='radio']",
].join(",");

const clampPx = (v: number, min: number, max: number) => Math.max(min, Math.min(v, max));

/** Intersection area; 0 means the boxes are clear of each other. */
function overlapArea(a: Pick<DOMRect, "top" | "left" | "width" | "height">, b: DOMRect): number {
  const x = Math.max(0, Math.min(a.left + a.width, b.left + b.width) - Math.max(a.left, b.left));
  const y = Math.max(0, Math.min(a.top + a.height, b.top + b.height) - Math.max(a.top, b.top));
  return x * y;
}

export function Tooltip(props: TooltipProps) {
  const [known, rest] = splitProps(props as typeof props & Record<string, unknown>, [
    "label",
    "withArrow",
    "position",
    "openDelay",
    "closeDelay",
    "disabled",
    "multiline",
    "color",
    "focusable",
    "children",
    "className",
    "style",
    "id",
    "data-testid",
    // Swallowed: a generic wrapper may only be named through a valid role.
    "role",
    "aria-label",
    "onMouseEnter",
    "onMouseLeave",
    "onFocus",
    "onBlur",
    "aria-describedby",
    // Runtime swallow for older callers; no longer public API.
    "transitionProps",
  ]);

  const [open, setOpen] = createSignal(false);
  // Enter fade: the floating box mounts at opacity 0 and settles on the next
  // microtask, after placement. MOTION_* drives the timing; `motion-reduce`
  // removes the transition.
  const [shown, setShown] = createSignal(false);
  // Stable across renders; the floating copy only exists while open, but the
  // trigger must never point at an id that is not in the document.
  const tipId = createUniqueId();
  let timer: ReturnType<typeof setTimeout> | null = null;
  onCleanup(() => {
    if (timer) clearTimeout(timer);
  });

  const enterMs = known.openDelay ?? 0;
  const leaveMs = known.closeDelay ?? 0;
  const show = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => setOpen(true), enterMs);
  };
  const hide = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => setOpen(false), leaveMs);
  };
  const hideNow = () => {
    if (timer) clearTimeout(timer);
    timer = null;
    setOpen(false);
  };

  const placement: TooltipPosition = known.position ?? "top";

  /**
   * The floating box is portalled to <body> and positioned `fixed` from the
   * trigger's rect. An in-flow absolute child was clipped by any ancestor with
   * `overflow: hidden` — the market toolbar is exactly that, so its Stale/Live
   * tooltips were invisible even after flipping to "bottom".
   */
  const [pos, setPos] = createSignal<{ top: number; left: number; placement: TooltipPosition } | null>(null);
  let wrapEl: HTMLSpanElement | undefined;
  let tipEl: HTMLSpanElement | undefined;

  const candidateBox = (p: TooltipPosition, w: DOMRect, t: DOMRect): { top: number; left: number } => {
    let top: number;
    let left: number;
    if (p.startsWith("top")) top = w.top - t.height - GAP;
    else if (p.startsWith("bottom")) top = w.bottom + GAP;
    else top = w.top + w.height / 2 - t.height / 2;

    if (p.startsWith("left")) left = w.left - t.width - GAP;
    else if (p.startsWith("right")) left = w.right + GAP;
    else left = w.left + w.width / 2 - t.width / 2;

    if (p.startsWith("top") || p.startsWith("bottom")) {
      left = p.endsWith("start") ? w.left : p.endsWith("end") ? w.right - t.width : left;
    } else {
      top = p.endsWith("start") ? w.top : p.endsWith("end") ? w.bottom - t.height : top;
    }

    return {
      top: clampPx(top, PAD, Math.max(PAD, window.innerHeight - t.height - PAD)),
      left: clampPx(left, PAD, Math.max(PAD, window.innerWidth - t.width - PAD)),
    };
  };

  const placementCandidates = (requested: TooltipPosition): TooltipPosition[] => {
    const out: TooltipPosition[] = [];
    const add = (p: TooltipPosition) => {
      if (!out.includes(p)) out.push(p);
    };
    add(requested);
    add(OPPOSITE[requested]);
    // Both vertical slots blocked: try the horizontal ones (and vice versa).
    if (requested.startsWith("top") || requested.startsWith("bottom")) {
      add("left");
      add("right");
    } else {
      add("top");
      add("bottom");
    }
    return out;
  };

  const interactiveBoxes = (): DOMRect[] => {
    const out: DOMRect[] = [];
    for (const el of document.querySelectorAll<HTMLElement>(INTERACTIVE_SELECTOR)) {
      if (wrapEl && (wrapEl.contains(el) || el.contains(wrapEl))) continue;
      if (el.closest("[role='tooltip']")) continue;
      if (el.getAttribute("aria-hidden") === "true" || el.hasAttribute("inert")) continue;
      const r = el.getBoundingClientRect();
      if (r.width > 0 && r.height > 0) out.push(r);
    }
    return out;
  };

  const place = () => {
    if (!wrapEl || !tipEl) return;
    const w = wrapEl.getBoundingClientRect();
    const t = tipEl.getBoundingClientRect();
    // The trigger itself is an obstacle too: a clamped box must not cover the
    // control it describes just because no other control is nearby.
    const obstacles = [w, ...interactiveBoxes()];

    // The requested slot wins when it is clear; otherwise flip sides (then
    // axis) and take the first clear slot, or the least-covered one.
    let best: { top: number; left: number; placement: TooltipPosition; score: number } | null = null;
    for (const p of placementCandidates(placement)) {
      const box = candidateBox(p, w, t);
      const score = obstacles.reduce(
        (sum, o) => sum + overlapArea({ ...box, width: t.width, height: t.height }, o),
        0,
      );
      if (!best || score < best.score) best = { ...box, placement: p, score };
      if (score === 0) break;
    }
    if (best) setPos({ top: best.top, left: best.left, placement: best.placement });
  };

  createEffect(() => {
    if (!open()) {
      setPos(null);
      setShown(false);
      return;
    }
    // Render hidden first, then measure (visibility:hidden still lays out).
    queueMicrotask(() => {
      if (!open()) return;
      place();
      setShown(true);
    });
  });

  createEffect(() => {
    if (!open()) return;
    // Coalesce scroll/resize/observer bursts into one layout read per frame:
    // collision checking walks the document's controls.
    let frame = 0;
    const onMove = () => {
      if (frame) return;
      frame = requestAnimationFrame(() => {
        frame = 0;
        place();
      });
    };
    window.addEventListener("resize", onMove);
    // Capture so nested scroll containers (the table) reposition too.
    window.addEventListener("scroll", onMove, true);
    // A toolbar can reflow without a window resize (a sibling gains a label,
    // a row wraps): observe the trigger, the floating box and their container.
    const observer =
      typeof ResizeObserver === "undefined" ? undefined : new ResizeObserver(onMove);
    if (observer) {
      if (wrapEl) observer.observe(wrapEl);
      if (tipEl) observer.observe(tipEl);
      const container = wrapEl?.offsetParent;
      if (container) observer.observe(container);
    }
    onCleanup(() => {
      if (frame) cancelAnimationFrame(frame);
      window.removeEventListener("resize", onMove);
      window.removeEventListener("scroll", onMove, true);
      observer?.disconnect();
    });
  });

  // A tooltip is transient: a modal opening above it retires it immediately,
  // rather than leaving it painted over the dialog's controls.
  createEffect(() => {
    if (open() && modalLayerCount() > 0) hideNow();
  });

  // Pointer-down anywhere outside the trigger (or the floating copy) dismisses
  // it now; a hover-only close would leave it covering the next control.
  createEffect(() => {
    if (!open()) return;
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (target && (wrapEl?.contains(target) || tipEl?.contains(target))) return;
      hideNow();
    };
    document.addEventListener("pointerdown", onPointerDown, true);
    onCleanup(() => document.removeEventListener("pointerdown", onPointerDown, true));
  });

  if (known.disabled) return <>{known.children}</>;

  // A string label is only ever placed on a wrapper that has a role which
  // permits naming. A bare <span> cannot carry aria-label (axe:
  // aria-prohibited-attr), and a child that already carries its own accessible
  // name keeps it so the name is never announced twice. While open, the same
  // copy is also exposed as the tooltip description via aria-describedby.
  const childEl = known.children as any;
  const childProps = childEl != null && typeof childEl === "object" && "props" in childEl
    ? (childEl.props as { "aria-label"?: string; "aria-labelledby"?: string })
    : undefined;
  const [childHasName, setChildHasName] = createSignal(
    childProps?.["aria-label"] != null || childProps?.["aria-labelledby"] != null,
  );
  createEffect(() => {
    // Reading the props tracks dynamic aria-label/aria-labelledby values. The
    // DOM check is also needed because Solid bakes *static* attributes into
    // the compiled template, where they never appear on `props`.
    const dynamic = childProps?.["aria-label"] != null || childProps?.["aria-labelledby"] != null;
    const el = wrapEl?.firstElementChild as HTMLElement | null;
    setChildHasName(
      dynamic ||
        (el != null &&
          (el.hasAttribute("aria-label") ||
            el.hasAttribute("aria-labelledby") ||
            el.hasAttribute("title"))),
    );
  });
  const wrapperLabel = () =>
    typeof known.label === "string" && !childHasName() ? known.label : undefined;

  /**
   * `focusable` is opt-in so buttons/links keep their single, native tab stop.
   * The wrapper is a focus target, not an action: it gets a tab stop and a ring
   * of its own, but deliberately no button role (there is no Enter/Space
   * activation). Focus alone reveals the description via aria-describedby.
   */
  const wrapperTabIndex = () => (known.focusable ? 0 : undefined);
  const focusRingClass = () =>
    known.focusable ? FOCUS_RING : undefined;

  /**
   * Only reference the portalled node while it is mounted. A caller-supplied
   * describedby is preserved (and appended to) rather than overwritten.
   */
  const describedBy = (): string | undefined => {
    const external = known["aria-describedby"];
    if (!open() || !known.label) return external;
    return external ? `${external} ${tipId}` : tipId;
  };

  /**
   * `focusin`/`focusout` are used as well as `focus`/`blur`: focus does not
   * bubble, so a keyboard user focusing the actual trigger element (a button
   * inside the wrapper) would otherwise never open the tooltip.
   */
  const handleFocus = (e: FocusEvent) => {
    // A wrapper that is itself focused emits both `focus` and `focusin`.
    if (e.type !== "focusin" || e.target !== wrapEl) known.onFocus?.(e);
    show();
  };
  const handleBlur = (e: FocusEvent) => {
    if (e.type !== "focusout" || e.target !== wrapEl) known.onBlur?.(e);
    const next = e.relatedTarget as Node | null;
    if (next && wrapEl?.contains(next)) return;
    hide();
  };

  // Escape is the documented dismissal key even though focus alone opens the
  // tooltip; dismiss immediately rather than waiting out a caller's closeDelay.
  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") hideNow();
    (rest as { onKeyDown?: (e: KeyboardEvent) => void }).onKeyDown?.(e);
  };

  const activePlacement = (): TooltipPosition => pos()?.placement ?? placement;

  // Solid writes style objects through setProperty: keys must be kebab-case or
  // the declaration is dropped silently. Only the side facing away from the box
  // is painted, so the triangle points back at the trigger.
  const arrowStyle = (): Record<string, string> => {
    const p = activePlacement();
    const side = ARROW_SIDE[p];
    const color = known.color ?? palette.TOOLTIP_BORDER;
    const style: Record<string, string> = { ...(ARROW_POS[p] as Record<string, string>) };
    if (side === "t") style["border-top-color"] = color;
    else if (side === "r") style["border-right-color"] = color;
    else if (side === "b") style["border-bottom-color"] = color;
    else style["border-left-color"] = color;
    return style;
  };

  return (
    <span
      ref={(el) => {
        wrapEl = el;
      }}
      id={known.id}
      data-testid={known["data-testid"] ? `${known["data-testid"]}-wrapper` : undefined}
      role={wrapperLabel() ? "group" : undefined}
      aria-label={wrapperLabel()}
      className={cn("inline-flex relative", focusRingClass(), known.className)}
      style={known.style}
      onMouseEnter={(e) => {
        known.onMouseEnter?.(e);
        show();
      }}
      onMouseLeave={(e) => {
        known.onMouseLeave?.(e);
        hide();
      }}
      onFocus={handleFocus}
      onBlur={handleBlur}
      onFocusIn={handleFocus}
      onFocusOut={handleBlur}
      {...(rest as Record<string, unknown>)}
      aria-describedby={describedBy()}
      tabIndex={wrapperTabIndex()}
      onKeyDown={handleKeyDown}
    >
      {known.children}
      {open() && known.label && (
        <Portal>
          <span
            ref={(el) => {
              tipEl = el;
            }}
            id={tipId}
            data-testid={known["data-testid"]}
            role="tooltip"
            className={cn(
              "fixed",
              TOOLTIP_Z_CLASS,
              "bg-fin-surface-alt border border-fin-border text-fin-text rounded-md text-ui-micro px-2 py-1",
              "transition-opacity duration-[var(--motion-duration-fast)] ease-[var(--motion-easing-standard)] motion-reduce:transition-none",
              known.color ? "text-white" : undefined,
              known.multiline ? "max-w-[280px] whitespace-normal" : "whitespace-nowrap",
            )}
            style={{
              top: `${pos()?.top ?? 0}px`,
              left: `${pos()?.left ?? 0}px`,
              visibility: pos() ? "visible" : "hidden",
              "background-color": known.color ?? undefined,
              // A tooltip is a popover: it owns the popover elevation step.
              "box-shadow": palette.ELEVATION_POPOVER,
              opacity: shown() ? 1 : 0,
            }}
          >
            {known.label}
            {known.withArrow && (
              <span
                aria-hidden="true"
                className="absolute w-0 h-0 border-[5px] border-transparent"
                style={arrowStyle()}
              />
            )}
          </span>
        </Portal>
      )}
    </span>
  );
}

// Preserve static members for compatibility (no-ops / wrappers)
(Tooltip as any).Group = ({ children }: { children?: any }) => <>{children}</>;
(Tooltip as any).Floating = Tooltip;
