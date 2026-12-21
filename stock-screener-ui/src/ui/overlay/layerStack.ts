import { createSignal } from "solid-js";

/**
 * Open modal layers. A transient surface (a tooltip) must not survive a modal
 * opening above it, and a primitive cannot know that from the DOM alone.
 */
const [modalLayerCount, setModalLayerCount] = createSignal(0);

export { modalLayerCount };

/** Marks a modal open. The returned release is idempotent and safe in cleanup. */
export function pushModalLayer(): () => void {
  setModalLayerCount((n) => n + 1);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    setModalLayerCount((n) => Math.max(0, n - 1));
  };
}
