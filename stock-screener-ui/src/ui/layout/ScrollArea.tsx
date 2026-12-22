import { createSignal, onCleanup, onMount, splitProps } from "solid-js";
import { cn } from "../cn";
import { FOCUS_RING_INSET } from "../selection";
import type { UIScrollAreaProps } from "../types";
import { toSz } from "./spacing";

const SCROLL_AREA_KNOWN = [
  "children", "className", "style", "id", "data-testid", "h", "w", "onScroll", "onScrollPositionChange",
  // Legacy Mantine-compat props: swallowed so they never reach the DOM.
  "type", "offsetScrollbars", "scrollbarSize", "scrollHideDelay",
] as const;

/**
 * A scrollport that admits it scrolls. `data-overflow-x` / `-y` are written from
 * the live box, so a caller (or a test) can render an edge hint from the same
 * measurement the browser uses instead of guessing from content length.
 */
export const ScrollArea = Object.assign(
  (props: UIScrollAreaProps & Record<string, unknown>) => {
    const [known, rest] = splitProps(props, SCROLL_AREA_KNOWN);
    const [restKnown, restDom] = splitProps(rest, ["ref"] as const);
    void known.type; void known.offsetScrollbars; void known.scrollbarSize; void known.scrollHideDelay;

    const [overflow, setOverflow] = createSignal({ x: false, y: false });
    let el: HTMLDivElement | undefined;

    const measure = () => {
      const node = el;
      if (!node) return;
      const next = {
        x: node.scrollWidth > node.clientWidth + 1,
        y: node.scrollHeight > node.clientHeight + 1,
      };
      setOverflow((prev) => (prev.x === next.x && prev.y === next.y ? prev : next));
    };

    // Reading scrollWidth/scrollHeight forces layout, and a wheel/trackpad
    // gesture fires many scroll events per frame. The first event of a frame
    // measures synchronously (callers and tests read the attributes right
    // after dispatching); the rest are coalesced into one trailing pass that
    // sees the final box. Two reads per frame instead of one per event.
    let scrollMeasurePending = false;
    let scrollMeasureFrame = 0;
    const measureOnScroll = () => {
      if (scrollMeasurePending) return;
      measure();
      if (typeof requestAnimationFrame !== "function") return;
      scrollMeasurePending = true;
      scrollMeasureFrame = requestAnimationFrame(() => {
        scrollMeasurePending = false;
        scrollMeasureFrame = 0;
        measure();
      });
    };

    onCleanup(() => {
      if (scrollMeasureFrame !== 0 && typeof cancelAnimationFrame === "function") cancelAnimationFrame(scrollMeasureFrame);
      scrollMeasureFrame = 0;
      scrollMeasurePending = false;
    });

    const setRef = (node: HTMLDivElement) => {
      el = node;
      measure();
      const ref = (restKnown as { ref?: unknown }).ref;
      if (typeof ref === "function") ref(node);
      else if (ref && typeof ref === "object") (ref as { current?: HTMLDivElement }).current = node;
    };

    onMount(() => {
      if (typeof ResizeObserver === "undefined" || !el) return;
      const observer = new ResizeObserver(measure);
      observer.observe(el);
      onCleanup(() => observer.disconnect());
    });

    return (
      <div
        ref={setRef}
        id={known.id}
        className={cn("overflow-auto overscroll-contain [scrollbar-gutter:stable]", FOCUS_RING_INSET, known.className)}
        data-overflow-x={overflow().x ? "true" : undefined}
        data-overflow-y={overflow().y ? "true" : undefined}
        style={{
          ...(known.style as Record<string, unknown> | undefined),
          ...(known.h != null ? { height: toSz(known.h) } : {}),
          ...(known.w != null ? { width: toSz(known.w) } : {}),
        }}
        data-testid={known["data-testid"]}
        onScroll={(e) => {
          measureOnScroll();
          if (known.onScrollPositionChange) {
            const t = e.currentTarget as HTMLElement;
            known.onScrollPositionChange({ x: t.scrollLeft, y: t.scrollTop });
          }
          known.onScroll?.(e);
        }}
        {...restDom}
      >
        {known.children}
      </div>
    );
  },
  {
    Autosize: (props: UIScrollAreaProps & Record<string, unknown>) => {
      const [known, rest] = splitProps(props, ["children", "style", "className"] as const);
      return (
        <div
          style={{ overflow: "auto", ...(known.style as Record<string, unknown> | undefined) }}
          className={cn("overscroll-contain", FOCUS_RING_INSET, known.className)}
          {...rest}
        >
          {known.children}
        </div>
      );
    },
  },
);
