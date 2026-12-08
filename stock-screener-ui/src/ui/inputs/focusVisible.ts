/**
 * Keyboard-vs-pointer modality for controls whose focus ring is painted with
 * inline styles (so Tailwind's `focus-visible:` variants cannot carry it).
 *
 * `:focus-visible` itself is the source of truth in a browser, but happy-dom
 * returns false for it even on a focused element, which would make every ring
 * untestable. Tracking the last interaction is the standard fallback and is
 * exactly what `:focus-visible` heuristics implement: pointer focus is quiet,
 * keyboard focus is loud. Default is keyboard so a programmatic focus (tests,
 * autofocus, screen readers) still shows the ring.
 */
type Modality = "keyboard" | "pointer";

let modality: Modality = "keyboard";
let subscribers = 0;

const onKeyDown = () => {
  modality = "keyboard";
};
const onPointerDown = () => {
  modality = "pointer";
};

/** Last interaction was keyboard-like (or none yet). */
export function isFocusVisible(): boolean {
  return modality === "keyboard";
}

/** Subscribe one control; listeners are attached once for the whole module. */
export function trackFocusModality(): () => void {
  if (subscribers === 0 && typeof document !== "undefined") {
    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("pointerdown", onPointerDown, true);
  }
  subscribers += 1;
  let active = true;
  return () => {
    if (!active) return;
    active = false;
    subscribers -= 1;
    if (subscribers === 0 && typeof document !== "undefined") {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
    }
  };
}
