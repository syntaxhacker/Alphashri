import { For, Show, createEffect, createMemo } from "solid-js";
import { SpotlightResultRow } from "./SpotlightResultRow";
import type { SpotlightGroup, SpotlightItem } from "./spotlightTypes";

export interface SpotlightResultListProps {
  groups: SpotlightGroup[];
  activeId: string | null;
  onHover: (id: string) => void;
  onPick: (item: SpotlightItem) => void;
  query: string;
}

function sameItem(a: SpotlightItem, b: SpotlightItem): boolean {
  return (
    a === b ||
    (a.id === b.id &&
      a.kind === b.kind &&
      a.title === b.title &&
      a.subtitle === b.subtitle &&
      a.symbol === b.symbol &&
      a.exchange === b.exchange &&
      a.sector === b.sector &&
      a.logoid === b.logoid &&
      a.memberCount === b.memberCount &&
      a.keywords === b.keywords)
  );
}

function sameGroups(prev: SpotlightGroup[], next: SpotlightGroup[]): boolean {
  if (!Array.isArray(prev) || prev.length !== next.length) return false;
  return prev.every((group, i) => {
    const nextGroup = next[i];
    return (
      group.kind === nextGroup.kind &&
      group.label === nextGroup.label &&
      group.items.length === nextGroup.items.length &&
      group.items.every((item, j) => sameItem(item, nextGroup.items[j]))
    );
  });
}

export function SpotlightResultList(props: SpotlightResultListProps) {
  let listEl: HTMLDivElement | undefined;

  const handleHover = (id: string) => props.onHover(id);
  const handlePick = (item: SpotlightItem) => props.onPick(item);

  // The search layer rebuilds group objects (and item arrays) on every
  // keystroke even when the visible rows are unchanged. Solid's `For` keys
  // by reference, so without this the outer list remounts every row per
  // keystroke. `equals` keeps the previous groups — and every row DOM node
  // under them — whenever kinds/labels/item fields are identical; any field
  // change still propagates as a fresh value.
  const visibleGroups = createMemo(
    () => props.groups.filter((group) => group.items.length > 0),
    undefined,
    { equals: sameGroups },
  );
  // The palette owns the pre-query and no-results empty states; this list
  // only mounts once there is something to show or a query to answer.
  const hidden = createMemo(() => props.query.trim() === "" && visibleGroups().length === 0);

  createEffect(() => {
    const activeId = props.activeId;
    if (!activeId || !listEl || !listEl.isConnected) return;
    // The row names itself `spotlight-option-<item.id>`; aria-selected is the
    // same row, kept as fallback if the id convention ever changes.
    const target =
      Array.from(listEl.querySelectorAll<HTMLElement>("[role='option']")).find(
        (el) => el.id === `spotlight-option-${activeId}`,
      ) ?? listEl.querySelector<HTMLElement>('[aria-selected="true"]');
    if (!target || typeof target.scrollIntoView !== "function") return;
    // Fast ArrowDown repeats step through rows already on screen; scrolling
    // each one forces scroll/layout work for no visual change. Only scroll
    // when the active row is (even partially) outside the list viewport.
    const listRect = listEl.getBoundingClientRect();
    const rowRect = target.getBoundingClientRect();
    if (rowRect.top >= listRect.top && rowRect.bottom <= listRect.bottom) return;
    target.scrollIntoView({ block: "nearest" });
  });

  return (
    <Show when={!hidden()}>
      <div
        ref={(el) => {
          listEl = el;
        }}
        id="spotlight-listbox"
        role="listbox"
        aria-label="Search results"
        data-testid="spotlight-result-list"
        class="max-h-[min(420px,70vh)] min-h-12 overflow-y-auto overflow-x-hidden overscroll-contain [scrollbar-width:thin]"
        style={{ "scrollbar-color": "var(--color-fin-border) transparent" }}
      >
        <For each={visibleGroups()}>
          {(group) => (
            <div role="group" aria-labelledby={`spotlight-group-label-${group.kind}`}>
              <div
                id={`spotlight-group-label-${group.kind}`}
                class="truncate px-3 pt-2 pb-1 text-ui-micro uppercase text-fin-text-muted"
              >
                {group.label}
              </div>
              <For each={group.items}>
                {(item) => (
                  <SpotlightResultRow
                    item={item}
                    active={item.id === props.activeId}
                    onHover={handleHover}
                    onPick={handlePick}
                  />
                )}
              </For>
            </div>
          )}
        </For>
      </div>
    </Show>
  );
}
