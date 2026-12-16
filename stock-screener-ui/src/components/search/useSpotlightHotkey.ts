import { onCleanup } from "solid-js";

/**
 * Cmd/Ctrl+K toggles the spotlight palette from anywhere — including while
 * focus is in an input or contenteditable (toggling closed while the palette
 * is open must work), unlike `useDeskHotkeys`' typing-target guard.
 *
 * Shift is allowed (`key` is "K" with shift held, covered by `toLowerCase`),
 * so Ctrl+Shift+K / Cmd+Shift+K also toggle. Alt is rejected (dead-key /
 * AltGr compositions), key repeats are rejected (holding the chord would
 * flap the palette open/closed), and IME-composing keydowns are rejected
 * (the "k" is part of a composition, not a command).
 *
 * This listener sits on window bubble, so a consumer handling the chord
 * itself (the palette, on close) must stopPropagation — otherwise this
 * toggle fires second and reopens what the consumer just closed.
 */
export function isSpotlightHotkey(e: KeyboardEvent): boolean {
  if (e.isComposing) return false;
  if (e.repeat) return false;
  if (e.altKey) return false;
  if (!e.metaKey && !e.ctrlKey) return false;
  return e.key.toLowerCase() === "k";
}

export function useSpotlightHotkey(onToggle: () => void): void {
  if (typeof window === "undefined") return;
  const onKeyDown = (event: KeyboardEvent) => {
    if (!isSpotlightHotkey(event)) return;
    // Swallow the browser's own Cmd/Ctrl+K (search/focus bar) before toggling.
    event.preventDefault();
    onToggle();
  };
  window.addEventListener("keydown", onKeyDown, false);
  onCleanup(() => window.removeEventListener("keydown", onKeyDown, false));
}
