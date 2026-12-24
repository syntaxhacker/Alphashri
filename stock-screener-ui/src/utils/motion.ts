export const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

/** Lazily reads matchMedia so importing this module is SSR / test safe. */
export function prefersReducedMotion(): boolean {
  if (typeof window === "undefined") return false;
  try {
    if (typeof window.matchMedia !== "function") return false;
    return window.matchMedia(REDUCED_MOTION_QUERY).matches;
  } catch {
    return false;
  }
}
