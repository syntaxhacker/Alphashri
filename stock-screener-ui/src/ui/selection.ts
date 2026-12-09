import type { UIColor } from "./types";

/**
 * ONE state language for every control that can be selected, and ONE for
 * keyboard focus. Both are spelled here so a primitive cannot invent a third
 * treatment locally.
 *
 * Selected is persistent: a 12% tone wash (STATE_SELECTED) plus the tone ink
 * (TEXT_SELECTED), with a tone hairline as its edge. The edge colour is inert
 * on a node without a border, so a list row gets the wash + ink while a chip or
 * a segmented item also gets the edge. Hover and press stay in the same hue but
 * step the wash up; they never borrow the focus ring.
 *
 * Focus is transient: a 2px STATE_FOCUS ring offset from the control. It is
 * always a ring around the box, never a fill, so it can coexist with selected
 * without either state borrowing the other's paint. Clipping containers (a
 * segmented rail, a scrollable menu) use the inset variant: same colour, width
 * and "never a fill" rule, just painted inside the box where an outer ring
 * would be cut off.
 */
export type SelectionTone = "primary" | "positive" | "negative" | "warning" | "info" | "muted";

interface SelectionPaint {
  paint: string;
  edge: string;
  strongEdge: string;
  hover: string;
  press: string;
}

// Class literals are spelled out per tone: Tailwind only emits utilities it can
// see in source, so a runtime-interpolated `bg-fin-${tone}/12` would vanish.
const SELECTION: Record<SelectionTone, SelectionPaint> = {
  primary: {
    paint: "bg-fin-primary/12 text-fin-primary",
    edge: "border-fin-primary/40",
    strongEdge: "border-fin-primary",
    hover: "enabled:hover:bg-fin-primary/20",
    press: "enabled:active:bg-fin-primary/25",
  },
  positive: {
    paint: "bg-fin-positive/12 text-fin-positive",
    edge: "border-fin-positive/40",
    strongEdge: "border-fin-positive",
    hover: "enabled:hover:bg-fin-positive/20",
    press: "enabled:active:bg-fin-positive/25",
  },
  negative: {
    paint: "bg-fin-negative/12 text-fin-negative",
    edge: "border-fin-negative/40",
    strongEdge: "border-fin-negative",
    hover: "enabled:hover:bg-fin-negative/20",
    press: "enabled:active:bg-fin-negative/25",
  },
  warning: {
    paint: "bg-fin-warning/12 text-fin-warning",
    edge: "border-fin-warning/40",
    strongEdge: "border-fin-warning",
    hover: "enabled:hover:bg-fin-warning/20",
    press: "enabled:active:bg-fin-warning/25",
  },
  info: {
    paint: "bg-fin-info/12 text-fin-info",
    edge: "border-fin-info/40",
    strongEdge: "border-fin-info",
    hover: "enabled:hover:bg-fin-info/20",
    press: "enabled:active:bg-fin-info/25",
  },
  muted: {
    paint: "bg-fin-text-muted/12 text-fin-text-muted",
    edge: "border-fin-text-muted/40",
    strongEdge: "border-fin-text-muted",
    hover: "enabled:hover:bg-fin-text-muted/20",
    press: "enabled:active:bg-fin-text-muted/25",
  },
};

/** The semantic tone a caller's colour alias resolves to. Unknown → primary. */
export function selectionTone(color?: UIColor): SelectionTone {
  switch (String(color)) {
    case "success":
      return "positive";
    case "error":
    case "danger":
      return "negative";
    case "warning":
      return "warning";
    case "info":
      return "info";
    case "secondary":
      return "muted";
    default:
      return "primary";
  }
}

/** Selected wash + ink. Pair with `selectedEdge` when the node has a border. */
export function selectedPaint(color?: UIColor): string {
  return SELECTION[selectionTone(color)].paint;
}

/**
 * Selected edge. `subtle` is the default hairline; `strong` is for a structural
 * rule that already exists (a tab strip's indicator) rather than a new outline.
 */
export function selectedEdge(color?: UIColor, strength: "subtle" | "strong" = "subtle"): string {
  const tone = SELECTION[selectionTone(color)];
  return strength === "strong" ? tone.strongEdge : tone.edge;
}

/** Selected paint + edge + interactive steps, for controls that stay clickable. */
export function selectedState(color?: UIColor): string {
  const tone = SELECTION[selectionTone(color)];
  return `${tone.paint} ${tone.edge} ${tone.hover} ${tone.press}`;
}

/** Offset focus ring: the default vocabulary for controls that are not clipped. */
export const FOCUS_RING =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-fin-state-focus)] focus-visible:ring-offset-2 focus-visible:ring-offset-fin-bg";

/** Same ring, painted inside the box for clipping rails and scroll containers. */
export const FOCUS_RING_INSET =
  "focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[var(--color-fin-state-focus)]";
