import { createEffect, createSignal, onCleanup, type Accessor } from "solid-js";
import { createRafLatch } from "@/utils/createRafLatch";

export interface VerticalScrollCue {
  overflowing: Accessor<boolean>;
  atEnd: Accessor<boolean>;
  setRef: (node: HTMLElement) => void;
}

/**
 * Vertical twin of the history matrix cue. A 20-row roster inside a fixed
 * desktop panel ends mid-row; the cue makes the remaining scroll discoverable
 * instead of letting the cut row look accidental.
 */
export function useVerticalScrollCue(): VerticalScrollCue {
  const [node, setNode] = createSignal<HTMLElement>();
  const [overflowing, setOverflowing] = createSignal(false);
  const [atEnd, setAtEnd] = createSignal(false);

  createEffect(() => {
    const element = node();
    if (!element) return;

    const measure = () => {
      const max = element.scrollHeight - element.clientHeight;
      const overflow = max > 2;
      setOverflowing(overflow);
      setAtEnd(!overflow || element.scrollTop >= max - 2);
    };

    // Scroll and resize are high-frequency streams and every tick forces a
    // synchronous layout read (scrollHeight/clientHeight/scrollTop), so latch
    // them into one read per animation frame. The initial measure below stays
    // direct so the first paint is correct, and a host without rAF keeps the
    // pre-latch synchronous measure.
    const measureLatch = createRafLatch(measure);
    const scheduleMeasure = () => measureLatch.schedule();

    element.addEventListener("scroll", scheduleMeasure, { passive: true });
    const resize =
      typeof ResizeObserver !== "undefined" ? new ResizeObserver(scheduleMeasure) : null;
    resize?.observe(element);
    const content = element.firstElementChild;
    if (content) resize?.observe(content);
    measure();
    onCleanup(() => {
      element.removeEventListener("scroll", scheduleMeasure);
      resize?.disconnect();
    });
  });

  return {
    overflowing,
    atEnd,
    setRef: (element) => setNode(element),
  };
}
