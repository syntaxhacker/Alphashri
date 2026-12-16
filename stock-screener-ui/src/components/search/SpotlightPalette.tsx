import { Show, createEffect, createSignal, onCleanup } from "solid-js";
import { Portal } from "solid-js/web";
import { alpha } from "../../ui/alpha";
import * as palette from "../../ui/palette";
import { containBackground } from "../../ui/overlay/backgroundContainment";
import { SpotlightInput } from "./SpotlightInput";
import { SpotlightResultList } from "./SpotlightResultList";
import { useSpotlightSearch } from "./useSpotlightSearch";
import { isSpotlightHotkey } from "./useSpotlightHotkey";
import type { SpotlightIndex, SpotlightItem } from "./spotlightTypes";

export interface SpotlightPaletteProps {
  open: boolean;
  universe: "india" | "usa";
  index: SpotlightIndex | null;
  recents?: SpotlightItem[];
  onClose: () => void;
  onApply: (item: SpotlightItem) => void;
}

// Same tabbable set the Modal focus trap cycles (Modal.tsx FOCUSABLE_SELECTOR
// + getFocusable): `tabindex="-1"` programmatic-only stops, disabled,
// hidden/inert and visually hidden controls never enter the Tab cycle.
const FOCUSABLE_SELECTOR = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled]):not([type='hidden'])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(",");

function getFocusable(root: HTMLElement | undefined): HTMLElement[] {
  if (!root) return [];
  return Array.from(root.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)).filter((el) => {
    if (el.getAttribute("tabindex") === "-1" || el.hasAttribute("disabled")) return false;
    if ("disabled" in el && (el as HTMLButtonElement).disabled) return false;
    if (el.hasAttribute("hidden") || el.closest('[aria-hidden="true"]')) return false;
    if (el.closest("[inert]")) return false;
    const computed = window.getComputedStyle(el);
    return computed.display !== "none" && computed.visibility !== "hidden";
  });
}

export function SpotlightPalette(props: SpotlightPaletteProps) {
  const search = useSpotlightSearch(() => props.index, {
    recents: () => props.recents ?? [],
  });

  let panelEl: HTMLDivElement | undefined;
  let overlayEl: HTMLDivElement | undefined;
  let inputEl: HTMLInputElement | undefined;
  let returnTarget: HTMLElement | undefined;

  const applyAndClose = (item: SpotlightItem) => {
    props.onApply(item);
    props.onClose();
  };

  // Capture the invoker before the input takes focus (the ref callback runs
  // first on mount; the open effect re-checks as a backup). A target already
  // inside the panel is the palette's own focus, never a return target.
  const captureReturnTarget = () => {
    const active = document.activeElement as HTMLElement | null;
    if (!active || !active.isConnected) return;
    if (panelEl?.contains(active)) return;
    returnTarget = active;
  };

  const handleInputRef = (el: HTMLInputElement) => {
    inputEl = el;
    if (!props.open) return;
    captureReturnTarget();
    el.focus();
  };

  // Result-count announcements for the visually-hidden live region. The hook
  // may expose resultCount(); until it does, derive it from the same groups
  // memo the list renders, so the two can never disagree.
  const [announcement, setAnnouncement] = createSignal("");
  const resultCount = (): number => {
    const fromHook = (search as unknown as { resultCount?: () => number }).resultCount?.();
    if (fromHook !== undefined) return fromHook;
    return search.groups().reduce((sum, group) => sum + group.items.length, 0);
  };

  createEffect(() => {
    if (!props.open) {
      setAnnouncement("");
      return;
    }
    void search.query();
    void resultCount();
    const timer = window.setTimeout(() => {
      if (props.index === null) {
        setAnnouncement("");
        return;
      }
      const count = resultCount();
      setAnnouncement(count === 1 ? "1 result available" : `${count} results available`);
    }, 300);
    onCleanup(() => window.clearTimeout(timer));
  });

  // Open lifecycle (mirrors Modal): reset query, focus input, contain the
  // background and lock scroll; cleanup releases containment and scroll
  // first, then restores focus to the invoker.
  createEffect(() => {
    if (!props.open) return;
    captureReturnTarget();
    search.clear();
    inputEl?.focus();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const release = overlayEl ? containBackground(overlayEl) : undefined;
    // Tab containment lives on document capture (like Modal), not only on
    // the panel's bubble handler: focus dropped to <body> by a pointer
    // press on non-focusable chrome would otherwise send Tab around the
    // panel entirely. Plain Tab/Shift+Tab always cycles explicitly;
    // Ctrl/Meta/Alt+Tab stay with the browser.
    const onDocumentKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || e.altKey || e.ctrlKey || e.metaKey) return;
      const focusables = getFocusable(panelEl);
      e.preventDefault();
      if (focusables.length === 0) {
        panelEl?.focus();
        return;
      }
      const active = document.activeElement as HTMLElement | null;
      const index = active ? focusables.indexOf(active) : -1;
      const next =
        index === -1
          ? e.shiftKey
            ? focusables[focusables.length - 1]
            : focusables[0]
          : focusables[
              (index + (e.shiftKey ? -1 : 1) + focusables.length) % focusables.length
            ];
      next?.focus();
    };
    document.addEventListener("keydown", onDocumentKeyDown, true);
    onCleanup(() => {
      document.removeEventListener("keydown", onDocumentKeyDown, true);
      release?.();
      document.body.style.overflow = previousOverflow;
      const target = returnTarget;
      returnTarget = undefined;
      if (target?.isConnected) target.focus();
    });
  });

  const handleKeyDown = (e: KeyboardEvent) => {
    // The window hotkey toggles on bubble: swallow the chord here so it
    // closes exactly once instead of reopening via the toggle listener.
    if (isSpotlightHotkey(e)) {
      e.preventDefault();
      e.stopPropagation();
      props.onClose();
      return;
    }
    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        search.move(1);
        return;
      case "ArrowUp":
        e.preventDefault();
        search.move(-1);
        return;
      case "PageDown":
        e.preventDefault();
        search.move(10);
        return;
      case "PageUp":
        e.preventDefault();
        search.move(-10);
        return;
      case "Home":
        e.preventDefault();
        search.moveToFirst();
        return;
      case "End":
        e.preventDefault();
        search.moveToLast();
        return;
      case "Enter": {
        e.preventDefault();
        const item = search.pick();
        if (item) applyAndClose(item);
        return;
      }
      case "Escape":
        e.preventDefault();
        e.stopPropagation();
        props.onClose();
        return;
      // Tab is owned by the document-capture trap in the open lifecycle
      // above, so it is handled (and prevented) exactly once per press.
      default:
        return;
    }
  };

  // While the server long-tail search is pending, a local miss is not yet
  // a proven empty state — render neither the no-matches line nor an empty
  // listbox, so the groups area just settles once when the tail lands.
  // Local hits are unaffected: they are non-empty groups, shown as usual.
  const showNoMatches = () =>
    props.index !== null &&
    search.query().trim() !== "" &&
    search.groups().length === 0 &&
    !search.serverPending();

  const showResultList = () =>
    props.index !== null &&
    !showNoMatches() &&
    !(search.serverPending() && search.groups().length === 0);

  // The listbox only exists in the DOM when the list renders populated:
  // the list itself hides on an empty query with no groups. The combobox
  // must not reference (or claim to expand) a listbox that is not mounted,
  // and aria-activedescendant must name a rendered option only.
  const listboxVisible = () =>
    showResultList() &&
    !(search.query().trim() === "" && !search.groups().some((group) => group.items.length > 0));

  const validActiveId = (): string | null => {
    const id = search.activeId();
    if (!id || !listboxVisible()) return null;
    return search.groups().some((group) => group.items.some((item) => item.id === id))
      ? `spotlight-option-${id}`
      : null;
  };

  // The portal wrapper is always mounted and is the containment root, so
  // the live region inside it is announced while open instead of being
  // aria-hidden with the background it sits outside visually.
  return (
    <Portal>
      <div ref={(el) => (overlayEl = el)}>
        <Show when={props.open}>
          <div
            data-testid="spotlight-backdrop"
            className="fixed inset-0 z-[1300] flex items-start justify-center overflow-y-auto px-4"
            style={{ "background-color": alpha(palette.BG, 0.5) }}
            onClick={(e) => {
              if (e.target === e.currentTarget) props.onClose();
            }}
          >
            <div
              ref={(el) => (panelEl = el)}
              data-testid="spotlight-palette"
              role="dialog"
              aria-modal="true"
              aria-label="Spotlight search"
              tabIndex={-1}
              className="mt-[12vh] flex max-h-[calc(100dvh-16vh)] w-full max-w-[640px] flex-col overflow-hidden rounded-lg border border-fin-border bg-fin-surface text-fin-text"
              style={{ "box-shadow": palette.ELEVATION_DIALOG }}
              onKeyDown={handleKeyDown}
              onClick={(e) => e.stopPropagation()}
            >
              <div className="border-b border-fin-border px-3 py-2.5">
                <SpotlightInput
                  value={search.query()}
                  onInput={(v) => search.setQuery(v)}
                  inputRef={handleInputRef}
                  expanded={listboxVisible()}
                  controlsId={listboxVisible() ? "spotlight-listbox" : null}
                  activeId={validActiveId()}
                />
              </div>
              <div className="min-h-0">
                <Show when={props.index === null}>
                  <div role="status" className="px-4 py-6 text-ui-body text-fin-text-muted">
                    Indexing market…
                  </div>
                </Show>
                <Show when={showNoMatches()}>
                  <div role="status" className="px-4 py-6 text-ui-body text-fin-text-muted">
                    {`No matches for \u201C${search.query()}\u201D`}
                  </div>
                </Show>
                <Show when={showResultList()}>
                  <SpotlightResultList
                    groups={search.groups()}
                    activeId={search.activeId()}
                    onHover={(id) => search.setActiveId(id)}
                    onPick={applyAndClose}
                    query={search.query()}
                  />
                </Show>
              </div>
              <div
                data-testid="spotlight-footer"
                className="flex items-center justify-between gap-4 border-t border-fin-border px-3 py-2 text-ui-micro text-fin-text-muted"
              >
                <span>↑↓ navigate · ↵ apply · esc close</span>
                <span>{props.universe === "india" ? "India" : "USA"}</span>
              </div>
            </div>
          </div>
        </Show>
        <div
          role="status"
          aria-live="polite"
          data-testid="spotlight-live-region"
          className="sr-only"
        >
          {announcement()}
        </div>
      </div>
    </Portal>
  );
}
