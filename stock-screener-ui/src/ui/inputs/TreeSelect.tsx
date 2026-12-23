import {
  For,
  Show,
  createEffect,
  createMemo,
  createSignal,
  onCleanup,
  splitProps,
  type JSX,
} from "solid-js";
import { Portal } from "solid-js/web";
import { cn } from "../cn";
import { IconCheck, IconChevronDown, IconMinus } from "../icons";
import { Tree } from "../data-display/Tree";
import { useTree } from "../hooks";
import { createFieldA11y } from "./fieldError";
import { fieldBox, fieldHeight } from "./fieldScale";
import { tagFoldCount } from "./MultiSelect";
import * as palette from "../palette";
import { TYPE_CLASS, typeSize } from "../typography";
import type { UITreeNode, UITreeSelectProps } from "../types";

/** Gap between the field and the popup, and the minimum viewport edge inset. */
const MENU_GAP = 4;
const MENU_PAD = 8;
/** `max-h-80`: the height the tree popup is allowed to grow to. */
const MENU_MAX_HEIGHT = 320;

/** Two tag rows is the field's growth ceiling before the tail folds to `+N`. */
const TAG_ROW_H = 18;
const TAG_ROW_GAP = 4;
const TAG_ROWS_MAX = 2;

type CheckState = "checked" | "unchecked" | "mixed";

function isBranch(node: UITreeNode): boolean {
  return (node.children?.length ?? 0) > 0;
}

function leavesOf(node: UITreeNode, out: UITreeNode[] = []): UITreeNode[] {
  if (!isBranch(node)) {
    out.push(node);
    return out;
  }
  for (const child of node.children!) leavesOf(child, out);
  return out;
}

function flattenLeaves(nodes: readonly UITreeNode[], out: UITreeNode[] = []): UITreeNode[] {
  for (const node of nodes) {
    if (isBranch(node)) flattenLeaves(node.children!, out);
    else out.push(node);
  }
  return out;
}

function branchValues(nodes: readonly UITreeNode[], out: string[] = []): string[] {
  for (const node of nodes) {
    if (!isBranch(node)) continue;
    out.push(node.value);
    branchValues(node.children!, out);
  }
  return out;
}

/** `["USA", "USA"]` -> `USA`: a tag never repeats its own path segment. */
function pathLabel(parts: string[]): string {
  return parts.filter((part, index) => part !== parts[index - 1]).join(" · ");
}

function labelsByValue(
  nodes: readonly UITreeNode[],
  trail: string[] = [],
  out = new Map<string, string>(),
): Map<string, string> {
  for (const node of nodes) {
    const path = [...trail, node.label];
    out.set(node.value, pathLabel(path));
    if (isBranch(node)) labelsByValue(node.children!, path, out);
  }
  return out;
}

function fieldPadding(size?: UITreeSelectProps["size"]): string {
  const box = fieldBox(size);
  const left = box.padX === 8 ? "pl-2" : box.padX === 12 ? "pl-3" : "pl-2.5";
  return cn(left, "pr-11", TYPE_CLASS[box.fontRole]);
}

/** Decorative checkbox mark: the owning treeitem carries the ARIA state. */
function CheckMark(props: { state: CheckState }) {
  return (
    <span
      aria-hidden="true"
      data-part="treeselect-mark"
      data-state={props.state}
      className="flex h-4 w-4 shrink-0 items-center justify-center rounded-[4px] border transition-colors"
      style={{
        "border-color":
          props.state === "unchecked"
            ? "var(--color-fin-border-control)"
            : "var(--color-fin-primary)",
        "background-color":
          props.state === "unchecked" ? "var(--color-fin-surface)" : "var(--color-fin-primary)",
        "color": "var(--color-fin-bg)",
      }}
    >
      <Show when={props.state !== "unchecked"}>
        {props.state === "mixed" ? <IconMinus size={12} /> : <IconCheck size={12} />}
      </Show>
    </span>
  );
}

/**
 * Multi-select tree picker.
 *
 * The popup is the existing `Tree` (structure, roving focus, keyboard) driven by
 * `useTree` for expansion. Checkbox semantics are layered on top: `Tree` owns a
 * single internal selection and cannot express a checked set, so TreeSelect
 * reconciles `aria-checked`/`aria-selected` on the rendered treeitems after each
 * render and paints its own marks through `renderNode`. The trigger follows the
 * MultiSelect popover pattern (portalled, fixed, outside-click + Escape close).
 */
export function TreeSelect(props: UITreeSelectProps) {
  const [known, rest] = splitProps(props, [
    "data",
    "value",
    "defaultValue",
    "onChange",
    "clearable",
    "defaultExpanded",
    "mirrorOptions",
    "nothingFoundMessage",
    "label",
    "description",
    "error",
    "required",
    "disabled",
    "size",
    "placeholder",
    "className",
    "style",
    "name",
    "id",
    "w",
    "h",
    "data-testid",
    "aria-label",
    "onMouseEnter",
    "onMouseLeave",
  ]);

  const field = createFieldA11y({
    id: known.id,
    error: () => known.error,
    description: () => known.description,
    externalDescribedBy: () =>
      (rest as Record<string, unknown>)["aria-describedby"] as string | undefined,
  });
  const inputId = field.controlId;
  const popupId = `${inputId}-tree-popup`;
  const labelId = createMemo(() => (known.label ? `${inputId}-treeselect-label` : undefined));

  const explicitWidth = createMemo(() =>
    known.w != null ? (typeof known.w === "number" ? `${known.w}px` : known.w) : undefined,
  );
  const explicitHeight = createMemo(() =>
    known.h != null ? (typeof known.h === "number" ? `${known.h}px` : known.h) : undefined,
  );

  /**
   * Tag rows the field may paint. Without an explicit height the documented
   * two-row ceiling applies; a fixed height (the market command bar passes 28)
   * only has room for what actually fits, so the tail folds into `+N` instead
   * of wrapping into rows the field clips.
   */
  const tagRows = createMemo(() => {
    const height = explicitHeight();
    if (height == null) return TAG_ROWS_MAX;
    const px = Number.parseFloat(height);
    if (!Number.isFinite(px)) return 1;
    return Math.max(
      1,
      Math.min(TAG_ROWS_MAX, Math.floor((px + TAG_ROW_GAP) / (TAG_ROW_H + TAG_ROW_GAP))),
    );
  });
  const tagsMaxHeight = () => TAG_ROW_H * tagRows() + TAG_ROW_GAP * (tagRows() - 1);

  const tree = useTree({ initialExpandedState: known.defaultExpanded ?? branchValues(known.data) });
  const expandedSet = createMemo<Set<string>>(() => new Set<string>(tree.expanded()));

  const labels = createMemo(() => labelsByValue(known.data));
  const flatLeaves = createMemo(() => flattenLeaves(known.data));
  /** Branch value -> leaf values under it (a leaf maps to itself). */
  const leafIndex = createMemo(() => {
    const map = new Map<string, string[]>();
    const walk = (nodes: readonly UITreeNode[]) => {
      for (const node of nodes) {
        if (!isBranch(node)) {
          map.set(node.value, [node.value]);
          continue;
        }
        walk(node.children!);
        map.set(node.value, leavesOf(node).map((leaf) => leaf.value));
      }
    };
    walk(known.data);
    return map;
  });

  const [internalValue, setInternalValue] = createSignal<string[]>(known.defaultValue ?? []);
  const selectedValues = createMemo(() => known.value ?? internalValue());
  const selectedSet = createMemo(() => new Set(selectedValues()));

  const setValues = (next: string[]) => {
    if (known.value === undefined) setInternalValue(next);
    known.onChange?.(next);
  };

  const toggleLeaf = (value: string) => {
    if (known.disabled) return;
    setValues(
      selectedSet().has(value)
        ? selectedValues().filter((v) => v !== value)
        : [...selectedValues(), value],
    );
  };

  /** A branch is one option: all of its leaves, or none. */
  const toggleBranch = (node: UITreeNode) => {
    if (known.disabled) return;
    const branchLeaves = leafIndex().get(node.value) ?? [];
    if (branchLeaves.length === 0) return;
    const allPicked = branchLeaves.every((v) => selectedSet().has(v));
    setValues(
      allPicked
        ? selectedValues().filter((v) => !branchLeaves.includes(v))
        : [...selectedValues(), ...branchLeaves.filter((v) => !selectedSet().has(v))],
    );
  };

  const stateOf = (node: UITreeNode): CheckState => {
    const values = leafIndex().get(node.value) ?? [];
    const picked = values.filter((v) => selectedSet().has(v)).length;
    if (picked === 0) return "unchecked";
    return picked === values.length ? "checked" : "mixed";
  };

  const [open, setOpen] = createSignal(false);
  const [hovered, setHovered] = createSignal(false);
  const [highlight, setHighlight] = createSignal(0);
  let rootEl: HTMLDivElement | undefined;
  let fieldEl: HTMLDivElement | undefined;
  let inputEl: HTMLInputElement | undefined;
  let popupEl: HTMLDivElement | undefined;
  /** Set while focus is restored programmatically, so it does not open the popup. */
  let restoringFocus = false;

  const focusField = () => {
    if (!inputEl) return;
    restoringFocus = true;
    inputEl.focus();
    restoringFocus = false;
  };

  /** Visible rows in Tree order: the same walk Tree does for the DOM. */
  const visibleNodes = createMemo(() => {
    const out: UITreeNode[] = [];
    const walk = (nodes: readonly UITreeNode[]) => {
      for (const node of nodes) {
        out.push(node);
        if (isBranch(node) && expandedSet().has(node.value)) walk(node.children!);
      }
    };
    walk(known.data);
    return out;
  });

  // Collapsing a branch can hide the row the active descendant points at;
  // clamp so `aria-activedescendant` never names a missing id.
  createEffect(() => {
    const count = visibleNodes().length;
    if (count > 0 && highlight() > count - 1) setHighlight(count - 1);
  });

  const close = () => setOpen(false);

  const handleInputKeyDown = (event: KeyboardEvent) => {
    if (event.key === "Escape") {
      event.preventDefault();
      close();
      return;
    }
    if (!open()) {
      if (["ArrowDown", "ArrowUp", "Home", "End", "Enter", " ", "Spacebar"].includes(event.key)) {
        event.preventDefault();
        setOpen(true);
      }
      return;
    }
    const items = visibleNodes();
    if (items.length === 0) return;
    const current = Math.min(Math.max(highlight(), 0), items.length - 1);
    let next: number | undefined;
    switch (event.key) {
      case "ArrowDown":
        next = Math.min(current + 1, items.length - 1);
        break;
      case "ArrowUp":
        next = Math.max(current - 1, 0);
        break;
      case "Home":
        next = 0;
        break;
      case "End":
        next = items.length - 1;
        break;
      case "ArrowRight": {
        const node = items[current];
        if (!isBranch(node)) break;
        if (!expandedSet().has(node.value)) tree.toggleExpanded(node.value);
        else next = Math.min(current + 1, items.length - 1);
        break;
      }
      case "ArrowLeft": {
        const node = items[current];
        if (isBranch(node) && expandedSet().has(node.value)) tree.toggleExpanded(node.value);
        break;
      }
      case "Enter":
      case " ":
      case "Spacebar": {
        event.preventDefault();
        const node = items[current];
        if (isBranch(node)) {
          toggleBranch(node);
          tree.toggleExpanded(node.value);
        } else {
          toggleLeaf(node.value);
        }
        return;
      }
      default:
        return;
    }
    event.preventDefault();
    if (next !== undefined) setHighlight(next);
  };

  const syncHighlight = () => {
    const items = [...(popupEl?.querySelectorAll<HTMLElement>('[role="treeitem"]') ?? [])];
    const index = items.findIndex((item) => item.getAttribute("tabindex") === "0");
    if (index >= 0) setHighlight(index);
  };

  /* --- popup placement: portalled + fixed, flipped above when it would clip -- */
  const [menuPos, setMenuPos] = createSignal<{ top: number; left: number; width: number } | null>(
    null,
  );

  const placeMenu = () => {
    const el = fieldEl ?? rootEl;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const spaceBelow = window.innerHeight - rect.bottom - MENU_PAD;
    const spaceAbove = rect.top - MENU_PAD;
    const openUp = spaceBelow < MENU_MAX_HEIGHT && spaceAbove > spaceBelow;
    setMenuPos({
      top: openUp
        ? Math.max(MENU_PAD, rect.top - Math.min(MENU_MAX_HEIGHT, spaceAbove) - MENU_GAP)
        : rect.bottom + MENU_GAP,
      left: Math.max(MENU_PAD, Math.min(rect.left, window.innerWidth - rect.width - MENU_PAD)),
      width: rect.width,
    });
  };

  createEffect(() => {
    if (!open()) {
      setMenuPos(null);
      return;
    }
    queueMicrotask(placeMenu);
  });

  createEffect(() => {
    if (!open()) return;
    const onMove = (event: Event) => {
      if (popupEl && event.target instanceof Node && popupEl.contains(event.target)) return;
      placeMenu();
    };
    window.addEventListener("resize", onMove);
    window.addEventListener("scroll", onMove, true);
    onCleanup(() => {
      window.removeEventListener("resize", onMove);
      window.removeEventListener("scroll", onMove, true);
    });
  });

  createEffect(() => {
    if (!open()) return;
    const handleOutside = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (rootEl && !rootEl.contains(target) && !popupEl?.contains(target)) close();
    };
    document.addEventListener("mousedown", handleOutside);
    onCleanup(() => document.removeEventListener("mousedown", handleOutside));
  });

  /**
   * Reconcile the treeitem ARIA after Tree renders. `Tree` writes its own
   * single-selection `aria-selected`; this effect runs in a microtask (after
   * Solid's DOM effects) so the checked set wins, and re-runs on every value or
   * expansion change so newly revealed rows are patched too.
   */
  createEffect(() => {
    const selected = selectedSet();
    expandedSet();
    open();
    const activeIndex = highlight();
    if (!open()) return;
    queueMicrotask(() => {
      if (!open()) return;
      const treeEl = popupEl?.querySelector<HTMLElement>('[role="tree"]');
      if (!treeEl) return;
      [...treeEl.querySelectorAll<HTMLElement>('[role="treeitem"]')].forEach((item, index) => {
        item.id = `${inputId}-node-${index}`;
        // aria-activedescendant is the keyboard cursor; the row has to paint
        // the same cursor, and Tab into the tree must land on it too.
        const active = index === activeIndex;
        item.tabIndex = active && item.getAttribute("aria-disabled") !== "true" ? 0 : -1;
        const row = item.firstElementChild as HTMLElement | null;
        if (!row) return;
        if (active) row.setAttribute("data-active", "true");
        else row.removeAttribute("data-active");
      });
      for (const labelEl of treeEl.querySelectorAll<HTMLElement>("[data-tree-node]")) {
        const value = labelEl.dataset.treeNode;
        if (!value) continue;
        const item = labelEl.closest<HTMLElement>('[role="treeitem"]');
        if (!item) continue;
        const branchLeaves = leafIndex().get(value) ?? [];
        const picked = branchLeaves.filter((v) => selected.has(v)).length;
        item.setAttribute(
          "aria-checked",
          picked === 0 ? "false" : picked === branchLeaves.length ? "true" : "mixed",
        );
        if (branchLeaves.length === 1) item.setAttribute("aria-selected", String(picked === 1));
        else item.removeAttribute("aria-selected");
      }
    });
  });

  /* --- tag overflow: measure the row, fold the tail into a `+N` chip --------- */
  let tagsEl: HTMLDivElement | undefined;
  const [folded, setFolded] = createSignal(0);
  const visibleValues = createMemo(() => {
    const all = selectedValues();
    const cut = folded();
    return cut <= 0 ? all : all.slice(0, Math.max(all.length - cut, 0));
  });
  const foldedCount = createMemo(() => selectedValues().length - visibleValues().length);

  let measuredBoxWidth = 0;
  const measureTags = () => {
    const box = tagsEl;
    if (!box) return;
    const boxWidth = box.clientWidth;
    const tags = [...box.querySelectorAll<HTMLElement>('[data-part="multiselect-tag"]')];
    if (tags.length === 0) {
      measuredBoxWidth = 0;
      setFolded(0);
      return;
    }
    const widths = tags.map((tag) => tag.getBoundingClientRect().width);
    // happy-dom / pre-layout: no box model to measure against, keep every tag.
    if (!boxWidth || widths.some((width) => width <= 0)) {
      setFolded(0);
      return;
    }
    // Already folded for this exact width: the visible tags obviously fit, so
    // measuring them again would unfold, refill and re-fold in a resize loop.
    if (folded() > 0 && boxWidth === measuredBoxWidth) return;
    measuredBoxWidth = boxWidth;
    setFolded(tagFoldCount(widths, boxWidth, TAG_ROW_GAP, tagRows()));
  };

  /** Re-measure from a full row, then fold - folding before measuring loops. */
  const scheduleMeasure = () => {
    setFolded(0);
    queueMicrotask(measureTags);
  };

  createEffect(() => {
    selectedValues();
    scheduleMeasure();
  });

  createEffect(() => {
    if (!open()) return;
    scheduleMeasure();
  });

  // A height change (tags wrapping or folding) must also re-anchor the popup:
  // it is fixed-positioned from the field's measured bottom, not its layout box.
  createEffect(() => {
    const el = fieldEl;
    if (!el || typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(() => {
      if (open()) placeMenu();
      measureTags();
    });
    observer.observe(el);
    onCleanup(() => observer.disconnect());
  });

  createEffect(() => {
    tagRows();
    scheduleMeasure();
  });

  // Tab out of the field or the portalled popup closes it; focus moving between
  // them (or between the field's own controls) must keep it open.
  createEffect(() => {
    if (!open()) return;
    const handleFocusOut = (event: Event) => {
      const next = (event as FocusEvent).relatedTarget as Node | null;
      if (next && (rootEl?.contains(next) || popupEl?.contains(next))) return;
      close();
    };
    document.addEventListener("focusout", handleFocusOut);
    onCleanup(() => document.removeEventListener("focusout", handleFocusOut));
  });

  const hasSelection = createMemo(() => selectedValues().length > 0);
  const isError = field.isError;
  const helperText = field.message;

  const rootClass = createMemo(() =>
    cn(
      "flex flex-col gap-1.5 text-sm leading-none",
      explicitWidth() == null ? "w-full" : undefined,
      known.className,
    ),
  );
  const rootStyle = createMemo(() => ({
    ...known.style,
    ...(explicitWidth() != null ? { width: explicitWidth()! } : {}),
    ...(explicitHeight() != null ? { height: explicitHeight()! } : {}),
  }));
  const fieldStyle = createMemo(() => ({
    "min-height": explicitHeight() ?? fieldHeight(known.size),
    "border-radius": "6px",
    "border-color": isError()
      ? "var(--color-fin-negative)"
      : open()
        ? "var(--color-fin-primary)"
        : hovered() && !known.disabled
          ? "var(--color-fin-border-strong)"
          : "var(--color-fin-border-control)",
    "box-shadow": open() && !isError() ? "0 0 0 1px var(--color-fin-primary)" : "none",
  }));

  const renderNode = (payload: {
    node: UITreeNode;
    expanded: boolean;
    hasChildren: boolean;
    level: number;
  }): JSX.Element => {
    const state = () => stateOf(payload.node);
    return (
      <span
        data-tree-node={payload.node.value}
        className="flex min-w-0 flex-1 items-center gap-2"
      >
        <CheckMark state={state()} />
        <span className="min-w-0 flex-1 truncate">{payload.node.label}</span>
        <Show when={payload.hasChildren}>
          <span aria-hidden="true" className="shrink-0 font-mono text-ui-micro tabular-nums text-fin-text-muted">
            {(leafIndex().get(payload.node.value) ?? []).filter((v) => selectedSet().has(v))
              .length}
            /{(leafIndex().get(payload.node.value) ?? []).length}
          </span>
        </Show>
      </span>
    );
  };

  return (
    <div
      ref={(el) => (rootEl = el)}
      className={rootClass()}
      data-testid={known["data-testid"]}
      style={rootStyle()}
      onKeyDown={(event) => {
        // Escape must work from every control in the field, not only the
        // combobox input (clear button, tag remove buttons).
        if (event.key !== "Escape" || !open()) return;
        event.preventDefault();
        close();
        inputEl?.focus();
      }}
    >
      <Show when={known.label}>
        <label id={labelId()} htmlFor={inputId} className="font-medium text-fin-text text-sm">
          {known.label}
          <Show when={known.required}>
            <span aria-hidden="true" className="text-fin-negative"> *</span>
          </Show>
        </label>
      </Show>
      <div className="relative w-full">
        <div
          ref={(el) => (fieldEl = el)}
          data-part="treeselect-field"
          className={cn(
            "flex w-full min-w-0 items-center gap-1 border bg-fin-surface overflow-hidden",
            fieldPadding(known.size),
            known.disabled ? "opacity-[0.45] cursor-not-allowed" : "cursor-pointer",
          )}
          style={fieldStyle()}
          onMouseEnter={(event) => {
            setHovered(true);
            known.onMouseEnter?.(event);
          }}
          onMouseLeave={(event) => {
            setHovered(false);
            known.onMouseLeave?.(event);
          }}
          onClick={(event) => {
            const target = event.target as HTMLElement | null;
            if (target?.closest("button")) return;
            inputEl?.focus();
            if (!known.disabled) setOpen(true);
          }}
        >
          <Show when={hasSelection()}>
            <div
              ref={(el) => (tagsEl = el)}
              className="flex min-w-0 flex-1 flex-wrap items-center gap-1 overflow-hidden"
              style={{ "max-height": `${tagsMaxHeight()}px` }}
            >
              <For each={visibleValues()}>
                {(value, index) => (
                  <span
                    data-part="multiselect-tag"
                    // The first tag is the primary universe: it drives the
                    // filter rail and the row feed, so it is marked, not just
                    // first in DOM order.
                    data-primary={index() === 0 ? "true" : undefined}
                    title={index() === 0 ? "Primary universe" : undefined}
                    className={cn(
                      "inline-flex h-[18px] min-w-0 max-w-full shrink items-center gap-1 rounded-[4px] px-1.5 leading-none text-fin-text",
                      index() === 0 ? "ring-1 ring-inset ring-fin-primary/60" : "",
                    )}
                    style={{
                      "background-color": palette.alpha(palette.PRIMARY, 0.14),
                      "font-size": `${typeSize("micro")}px`,
                    }}
                  >
                    <span className="truncate">{labels().get(value) ?? value}</span>
                    <Show when={known.clearable && !known.disabled}>
                      <button
                        type="button"
                        aria-label={`Remove ${labels().get(value) ?? value}`}
                        onClick={(event) => {
                          event.stopPropagation();
                          toggleLeaf(value);
                          // The clicked button unmounts with its tag; without
                          // this focus falls to <body> and the keyboard is lost.
                          focusField();
                        }}
                        className="relative shrink-0 text-fin-text-muted enabled:hover:text-fin-text"
                        style={{ "font-size": `${typeSize("micro")}px`, "line-height": "1" }}
                      >
                        &times;
                      </button>
                    </Show>
                  </span>
                )}
              </For>
              <Show when={foldedCount() > 0}>
                <span
                  data-part="multiselect-overflow"
                  className="inline-flex h-[18px] shrink-0 items-center rounded-[4px] bg-fin-surface-alt px-1.5 leading-none text-fin-text-muted"
                  style={{ "font-size": `${typeSize("micro")}px` }}
                  title={selectedValues().slice(visibleValues().length).join(", ")}
                >
                  +{foldedCount()}
                </span>
              </Show>
            </div>
          </Show>
          <input
            ref={(el) => (inputEl = el)}
            id={inputId}
            name={known.name}
            role="combobox"
            readonly
            aria-label={known["aria-label"]}
            aria-expanded={open()}
            // The popup mounts only while open, so advertising its id while
            // closed would be a dangling IDREF (axe aria-valid-attr-value).
            aria-controls={open() ? popupId : undefined}
            aria-haspopup="tree"
            aria-autocomplete="none"
            aria-activedescendant={
              open() ? `${inputId}-node-${Math.max(highlight(), 0)}` : undefined
            }
            aria-invalid={isError()}
            aria-errormessage={isError() && field.hasMessage() ? field.messageId : undefined}
            aria-describedby={field.describedBy()}
            placeholder={hasSelection() ? "" : known.placeholder}
            onFocus={() => {
              if (!restoringFocus) setOpen(true);
              queueMicrotask(syncHighlight);
            }}
            onBlur={(event) => {
              // Tabbing away closes; focus moving into the portalled tree must not.
              const next = event.relatedTarget as Node | null;
              if (!rootEl?.contains(next) && !popupEl?.contains(next)) close();
            }}
            onKeyDown={handleInputKeyDown}
            onClick={() => {
              if (!known.disabled) setOpen(true);
            }}
            disabled={known.disabled}
            required={known.required}
            className={cn(
              "min-w-0 bg-transparent outline-none border-0 p-0 leading-none text-fin-text placeholder:text-fin-text-muted cursor-pointer disabled:cursor-not-allowed",
              // The tags own the field; the input keeps only enough room to
              // focus/type-ahead. A flex-1 input would split the width and clip
              // the selected tag long before the field is actually full.
              hasSelection() ? "shrink-0 grow-0 w-[7ch]" : "flex-1",
            )}
          />
        </div>
        <Show when={hasSelection() && known.clearable && !known.disabled}>
          <button
            type="button"
            aria-label="Clear selection"
            onClick={(event) => {
              event.stopPropagation();
              setValues([]);
            }}
            onMouseDown={(event) => event.stopPropagation()}
            className="absolute right-7 top-1/2 inline-flex h-6 w-6 -translate-y-1/2 shrink-0 items-center justify-center rounded-[4px] leading-none text-fin-text-muted enabled:hover:bg-fin-surface-alt enabled:hover:text-fin-text"
          >
            &times;
          </button>
        </Show>
        <span
          aria-hidden="true"
          className={cn(
            "pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 text-fin-text-muted transition-transform duration-150",
            open() ? "rotate-180" : undefined,
          )}
        >
          <IconChevronDown size={14} />
        </span>
        <Show when={open()}>
          <Portal>
            <div
              ref={(el) => (popupEl = el)}
              id={popupId}
              data-part="treeselect-popup"
              className="fixed border border-fin-border rounded-fin bg-fin-surface text-fin-text shadow-md outline-none"
              style={{
                top: `${menuPos()?.top ?? 0}px`,
                left: `${menuPos()?.left ?? 0}px`,
                width: menuPos() ? `${menuPos()!.width}px` : undefined,
                "max-height": `${MENU_MAX_HEIGHT}px`,
                "overflow-y": "auto",
                visibility: menuPos() ? "visible" : "hidden",
                "z-index": 1300,
              }}
              onKeyDown={(event) => {
                if (event.key !== "Escape") return;
                event.preventDefault();
                close();
                inputEl?.focus();
              }}
            >
              <Show
                when={known.data.length > 0}
                fallback={
                  <p className="px-3 py-2 text-xs text-fin-text-muted">
                    {known.nothingFoundMessage ?? "No options"}
                  </p>
                }
              >
                <Tree
                  id={`${inputId}-tree`}
                  data={known.data}
                  tree={tree}
                  levelOffset={14}
                  className="p-1"
                  onNodeClick={(node) =>
                    isBranch(node) ? toggleBranch(node) : toggleLeaf(node.value)
                  }
                  renderNode={renderNode}
                  {...({
                    "aria-label": known["aria-label"]
                      ? `${known["aria-label"]} options`
                      : "Options",
                    "aria-multiselectable": "true",
                  } as Record<string, unknown>)}
                />
              </Show>
              <Show when={known.mirrorOptions}>
                {/* Flat leaf mirror for DOM-driven consumers still on the
                    MultiSelect contract (option labels + click to toggle).
                    Decorative: the tree above is the accessible widget. */}
                <ul
                  role="listbox"
                  aria-hidden="true"
                  hidden
                  className="hidden"
                  data-part="treeselect-option-mirror"
                >
                  <For each={flatLeaves()}>
                    {(leaf) => (
                      <li
                        role="option"
                        aria-selected={selectedSet().has(leaf.value)}
                        onClick={() => toggleLeaf(leaf.value)}
                      >
                        {labels().get(leaf.value) ?? leaf.label}
                      </li>
                    )}
                  </For>
                </ul>
              </Show>
            </div>
          </Portal>
        </Show>
      </div>
      <Show when={helperText()}>
        <p
          id={field.messageId}
          aria-live="polite"
          className={cn("text-xs leading-none", isError() ? "text-fin-negative" : "text-fin-text-muted")}
        >
          {helperText()}
        </p>
      </Show>
    </div>
  );
}
