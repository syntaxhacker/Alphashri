import { createEffect, createSignal, createUniqueId, onCleanup, splitProps } from "solid-js";
import { Portal } from "solid-js/web";
import { cn } from "../cn";
import * as palette from "../palette";
import type { UITooltipProps } from "../types";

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

  const place = () => {
    if (!wrapEl || !tipEl) return;
    const w = wrapEl.getBoundingClientRect();
    const t = tipEl.getBoundingClientRect();
    const need = t.height + GAP;

    // Flip to the side that has room; the requested side wins otherwise.
    let p = placement;
    if (p.startsWith("top") && w.top < need && window.innerHeight - w.bottom >= need) {
      p = p.replace("top", "bottom") as TooltipPosition;
    } else if (p.startsWith("bottom") && window.innerHeight - w.bottom < need && w.top >= need) {
      p = p.replace("bottom", "top") as TooltipPosition;
    }

    let top = p.startsWith("top") ? w.top - t.height - GAP : w.bottom + GAP;
    let left = p.endsWith("start")
      ? w.left
      : p.endsWith("end")
        ? w.right - t.width
        : w.left + w.width / 2 - t.width / 2;

    left = Math.max(PAD, Math.min(left, window.innerWidth - t.width - PAD));
    top = Math.max(PAD, Math.min(top, window.innerHeight - t.height - PAD));
    setPos({ top, left, placement: p });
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
    const onMove = () => place();
    window.addEventListener("resize", onMove);
    // Capture so nested scroll containers (the table) reposition too.
    window.addEventListener("scroll", onMove, true);
    onCleanup(() => {
      window.removeEventListener("resize", onMove);
      window.removeEventListener("scroll", onMove, true);
    });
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
    known.focusable
      ? "outline-none focus:ring-1 focus:ring-fin-text focus-visible:ring-2"
      : undefined;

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
              "fixed z-[1300]",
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
