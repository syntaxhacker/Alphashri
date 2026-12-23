import { For, Show, createEffect, createMemo, createSignal, getOwner, onCleanup, runWithOwner, splitProps, type JSX } from "solid-js";
import { Portal } from "solid-js/web";
import { cn } from "../cn";
import { FOCUS_RING_INSET, selectedPaint } from "../selection";
import { createFieldA11y } from "./fieldError";
import { fieldBox, fieldHeight } from "./fieldScale";
import { TYPE_CLASS } from "../typography";
import type { UISelectProps } from "../types";

/** Gap between the field and the listbox, and the minimum viewport edge inset. */
const MENU_GAP = 4;
const MENU_PAD = 8;
/** `max-h-48` in px — the height the menu is allowed to grow to. */
const MENU_MAX_HEIGHT = 192;

/**
 * Portalled menus live in `<body>`, so a component whose owner never disposes
 * would leave its list floating over every later screen. A menu cannot outlive
 * its trigger: drop those before opening another.
 */
const liveMenus = new Set<{ trigger: HTMLElement; host: HTMLElement }>();

function pruneDetachedMenus() {
  for (const menu of liveMenus) {
    if (menu.trigger.isConnected) continue;
    menu.host.remove();
    liveMenus.delete(menu);
  }
}

type SelectOption = { value: string; label: string; disabled?: boolean; group?: string };

function normalizeOptions(data: UISelectProps["data"]): SelectOption[] {
  if (!data) return [];
  return data.map((item) =>
    typeof item === "string"
      ? { value: item, label: item }
      : { value: item.value, label: item.label, disabled: item.disabled, group: item.group },
  );
}

/**
 * A run of consecutive options sharing a `group`, or a single ungrouped option
 * (`label == null`). Consecutive runs are kept separate so an interleaved
 * ungrouped option cannot silently merge two groups that only share a name.
 * Ungrouped options render as bare <option>/<li> — no wrapper, so callers that
 * never set `group` keep byte-identical DOM.
 */
type RenderGroup = { label?: string; options: SelectOption[] };

function groupOptions(options: SelectOption[]): RenderGroup[] {
  const groups: RenderGroup[] = [];
  let current: RenderGroup | undefined;
  for (const opt of options) {
    if (opt.group == null || opt.group === "") {
      groups.push({ options: [opt] });
      current = undefined;
      continue;
    }
    if (!current || current.label !== opt.group) {
      current = { label: opt.group, options: [] };
      groups.push(current);
    }
    current.options.push(opt);
  }
  return groups;
}

/** Listbox rows: headers are presentation-only and carry no flat option index. */
type ListRow =
  | { kind: "header"; label: string }
  | { kind: "option"; option: SelectOption; flatIndex: number };

function toListRows(groups: RenderGroup[]): ListRow[] {
  const rows: ListRow[] = [];
  let flatIndex = 0;
  for (const grp of groups) {
    if (grp.label != null) rows.push({ kind: "header", label: grp.label });
    for (const option of grp.options) {
      rows.push({ kind: "option", option, flatIndex });
      flatIndex += 1;
    }
  }
  return rows;
}

const nativeOption = (opt: SelectOption) => (
  <option value={opt.value} disabled={opt.disabled || undefined}>
    {opt.label}
  </option>
);

function textOf(node: unknown): string {
  if (node == null || typeof node === "boolean") return "";
  if (typeof node === "string" || typeof node === "number") return String(node);
  if (Array.isArray(node)) return node.map(textOf).join("");
  const el = node as { props?: { children?: unknown } };
  return textOf(el.props?.children);
}

function optionsFromChildren(children: unknown): SelectOption[] {
  const out: SelectOption[] = [];
  const node = typeof children === "function" ? (children as () => unknown)() : children;
  const walk = (n: unknown) => {
    if (Array.isArray(n)) { n.forEach(walk); return; }
    if (!n || typeof n !== "object") return;

    // In Solid, `props.children` evaluates to real DOM nodes: a <select> built
    // from <option> children hands back HTMLOptionElements, not React-style
    // {type, props} vnodes. Reading only the vnode shape found nothing, so every
    // children-driven select rendered "No options".
    if (typeof Element !== "undefined" && n instanceof Element) {
      if (n.tagName === "OPTION") {
        const opt = n as HTMLOptionElement;
        out.push({ value: opt.value, label: opt.textContent ?? "", disabled: opt.disabled });
        return;
      }
      n.childNodes.forEach(walk);
      return;
    }

    const el = n as { props?: { value?: unknown; disabled?: boolean; children?: unknown } };
    if (el.props && el.props.value !== undefined) {
      out.push({ value: String(el.props.value), label: textOf(el.props.children), disabled: Boolean(el.props.disabled) });
    }
    if (el.props?.children) walk(el.props.children);
  };
  walk(node);
  return out;
}

/**
 * Dropdown affordance shared by every select-like control: a chevron on the
 * right edge. This is the only cue that survives a monochrome/high-contrast
 * rendering, so it must never be replaced by colour alone.
 */
function Chevron(props: { rotated?: boolean }) {
  return (
    <svg
      data-part="chevron"
      aria-hidden="true"
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      stroke-width="2"
      stroke-linecap="round"
      stroke-linejoin="round"
      className={cn(
        "pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 transition-transform duration-150",
        props.rotated ? "rotate-180" : "",
      )}
      style={{ "color": "var(--color-fin-text-muted)" }}
    >
      <path d="m6 9 6 6 6-6" />
    </svg>
  );
}

/** Height map shared with the rest of the kit: xs 24 / sm 30 / md 34 / lg 38. */
function fieldPadding(size?: UISelectProps["size"]): string {
  const box = fieldBox(size);
  const left = box.padX === 8 ? "pl-2" : box.padX === 12 ? "pl-3" : "pl-2.5";
  // `truncate` (overflow-hidden + ellipsis + nowrap) is what stops a long
  // selected label from hard-clipping at the chevron gutter in a narrow rail.
  // It applies to the native select and the searchable input alike.
  return cn(left, "pr-7", TYPE_CLASS[box.fontRole], "truncate");
}

/** The box is deliberately not a TextInput box: 6px radius, fixed height, chevron gutter. */
function fieldStyle(opts: {
  size?: UISelectProps["size"];
  tone: "idle" | "active" | "error";
  height?: string;
  hovered?: boolean;
  disabled?: boolean;
}): Record<string, string> {
  const border =
    opts.tone === "error"
      ? "var(--color-fin-negative)"
      : opts.tone === "active"
        ? "var(--color-fin-primary)"
        : opts.hovered && !opts.disabled
          ? "var(--color-fin-border-strong)"
          : "var(--color-fin-border-control)";
  return {
    "height": opts.height ?? fieldHeight(opts.size),
    "border-radius": "6px",
    "border-color": border,
    "box-shadow": opts.tone === "active" ? "0 0 0 1px var(--color-fin-primary)" : "none",
  };
}

function labelClasses(size?: UISelectProps["size"]): string {
  return cn("font-medium text-fin-text", size === "xs" || size === "sm" ? "text-xs" : "text-sm");
}

function helperTextClasses(error?: boolean): string {
  return cn("text-xs leading-none", error ? "text-fin-negative" : "text-fin-text-muted");
}

export function Select(props: UISelectProps) {
  const [known, _rest] = splitProps(props, [
    "value",
    "defaultValue",
    "onChange",
    "data",
    "children",
    "searchable",
    "clearable",
    "leftSection",
    "rightSection",
    "nothingFoundMessage",
    "placeholder",
    "label",
    "description",
    "error",
    "required",
    "disabled",
    "size",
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
    externalDescribedBy: () => (_rest as Record<string, unknown>)["aria-describedby"] as string | undefined,
  });
  const inputId = field.controlId;
  const labelId = createMemo(() => (known.label ? `${inputId}-label` : undefined));
  const explicitWidth = createMemo(() =>
    known.w != null ? (typeof known.w === "number" ? `${known.w}px` : known.w) : undefined,
  );
  const explicitHeight = createMemo(() =>
    known.h != null ? (typeof known.h === "number" ? `${known.h}px` : known.h) : undefined,
  );
  const options = createMemo(() => (known.data && known.data.length > 0 ? normalizeOptions(known.data) : optionsFromChildren(known.children)));
  const groupedOptions = createMemo(() => groupOptions(options()));
  const isError = field.isError;
  let rootEl: HTMLDivElement | undefined;
  const isControlled = createMemo(
    () => known.value !== undefined || (known.onChange !== undefined && known.defaultValue === undefined),
  );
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
  const labelClass = createMemo(() => labelClasses(known.size));
  const helperTextClass = createMemo(() => helperTextClasses(isError()));

  const [focused, setFocused] = createSignal(false);
  const [hovered, setHovered] = createSignal(false);

  const [selectEl, setSelectEl] = createSignal<HTMLSelectElement>();
  let appliedDefault: string | undefined;
  /**
   * Solid writes `value={}` on a <select> as a property, but its effect tracks
   * only that expression — not the option list. Options rebuilt after the value
   * leave the control on option 0, and an unmatched value blanks the selection.
   * Re-apply while tracking both inputs; ignore values with no matching option.
   * Effects run after the option nodes are inserted, which is also what lets an
   * uncontrolled `defaultValue` match.
   *
   * The element is a signal, not a plain variable: a first effect run can happen
   * before the ref is assigned, and returning on `!el` would then subscribe to
   * nothing — a later value change had no effect to re-run it.
   */
  // The placeholder is a disabled <option value=""> rendered outside
  // `options()`, so "" also has to count as available when one is shown —
  // otherwise the guard below returns and the browser falls back to the first
  // enabled option, mislabelling the no-value state as a real choice.
  const syncControlledValue = (el: HTMLSelectElement, available: SelectOption[]) => {
    const desired = String(known.value ?? "");
    const placeholderMatches = desired === "" && Boolean(known.placeholder);
    if (!placeholderMatches && !available.some((option) => option.value === desired)) return;
    if (el.value !== desired) el.value = desired;
  };

  // The re-sync microtask below can fire after unmount; guard it so it never
  // reads memos with no owner.
  let disposed = false;
  onCleanup(() => {
    disposed = true;
  });

  createEffect(() => {
    const el = selectEl();
    if (!el) return;
    const available = options();
    if (!isControlled()) {
      // No defaultValue still has a no-value display when a placeholder is
      // rendered; apply it once, exactly like an explicit "" default.
      let initial: string | undefined;
      if (known.defaultValue != null) initial = String(known.defaultValue);
      else if (known.placeholder) initial = "";
      if (initial != null && initial !== appliedDefault) {
        el.value = initial;
        appliedDefault = initial;
      }
      return;
    }
    syncControlledValue(el, available);
    // A value arriving in the same flush as its brand-new option can be
    // applied before that <option> node reaches the DOM: the browser then
    // drops the selection to option 0, and no tracked input changes again
    // to re-run this effect. Re-apply after insertion (handleChange's
    // microtask pattern) so the joint change sticks.
    const owner = getOwner();
    queueMicrotask(() => {
      // After unmount the owner is gone and the joint change no longer
      // matters. The microtask has no owner of its own, so restore this
      // effect's owner: syncControlledValue reads known.value, whose getter
      // can execute parent memos that must not be created ownerless.
      if (disposed || !el.isConnected || !owner) return;
      runWithOwner(owner, () => syncControlledValue(el, available));
    });
  });

  /** A closed native <select> has no "open" event; focus is the closest stable signal. */
  const tone = createMemo(() => (isError() ? "error" : focused() ? "active" : "idle") as "idle" | "active" | "error");
  const hasValue = createMemo(() => (known.value ?? known.defaultValue) != null && (known.value ?? known.defaultValue) !== "");

  const handleChange = (e: Event) => {
    const target = e.currentTarget as HTMLSelectElement;
    known.onChange?.(target.value === "" ? null : target.value);
    if (!isControlled()) return;
    // A controlled value the parent does not adopt (action selects keep
    // value="") must not stick on the picked option: re-apply once the parent
    // has had its synchronous chance to update the prop.
    queueMicrotask(() => {
      if (target.isConnected) syncControlledValue(target, options());
    });
  };

  const handleClear = (e: MouseEvent) => {
    e.stopPropagation();
    known.onChange?.(null);
  };

  const showClear = createMemo(() => known.clearable && (known.value ?? known.defaultValue) != null && !known.disabled);

  const adornments = (
    <div className="inline-flex w-full items-center gap-2">
      {known.leftSection && <span className="shrink-0 text-fin-text-muted text-xs">{known.leftSection}</span>}
      <div className="relative min-w-0 flex-1">
        <select
          ref={(el) => setSelectEl(el)}
          id={inputId}
          name={known.name as string | undefined}
          onInput={handleChange}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onMouseEnter={(e) => {
            setHovered(true);
            known.onMouseEnter?.(e);
          }}
          onMouseLeave={(e) => {
            setHovered(false);
            known.onMouseLeave?.(e);
          }}
          disabled={known.disabled}
          required={known.required}
          aria-label={known["aria-label"]}
          aria-invalid={isError()}
          aria-errormessage={isError() && field.hasMessage() ? field.messageId : undefined}
          aria-describedby={field.describedBy()}
          className={cn(
            "appearance-none flex w-full min-w-0 border bg-fin-surface leading-none outline-none py-0",
            fieldPadding(known.size),
            known.disabled ? "opacity-[0.45] cursor-not-allowed" : "cursor-pointer",
          )}
          style={{
            ...fieldStyle({ size: known.size, tone: tone(), hovered: hovered(), disabled: known.disabled }),
            "color": hasValue() ? "var(--color-fin-text)" : "var(--color-fin-text-muted)",
          }}
        >
          {known.placeholder && <option value="" disabled>{known.placeholder}</option>}
          <Show when={options().length === 0}>
            <option disabled value="">{known.nothingFoundMessage ?? "No options"}</option>
          </Show>
          <Show when={options().length > 0}>
            <For each={groupedOptions()}>{(grp) =>
              grp.label != null ? (
                <optgroup label={grp.label}>
                  <For each={grp.options}>{(opt) => nativeOption(opt)}</For>
                </optgroup>
              ) : (
                <For each={grp.options}>{(opt) => nativeOption(opt)}</For>
              )
            }</For>
          </Show>
        </select>
        <Chevron rotated={focused()} />
      </div>
      {showClear() && (
        <button
          type="button"
          aria-label="clear"
          onClick={handleClear}
          onMouseDown={(e) => e.stopPropagation()}
          className={cn("inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[4px] text-fin-text-muted enabled:hover:bg-fin-surface-alt enabled:hover:text-fin-text", FOCUS_RING_INSET)}
        >
          &times;
        </button>
      )}
      {known.rightSection && <span className="shrink-0">{known.rightSection}</span>}
    </div>
  );

  return (
    <div ref={(el) => (rootEl = el)} className={rootClass()} data-testid={known["data-testid"]} style={rootStyle()}>
      {known.label && (
        <label id={labelId()} htmlFor={inputId} className={cn(labelClass(), "inline-flex items-center gap-1 whitespace-nowrap")}>
          {known.label}
          {known.required && <span aria-hidden="true" className="text-fin-negative">*</span>}
        </label>
      )}
      <Show
        when={known.searchable}
        fallback={adornments}
      >
        <SearchableSelect
          rootRef={() => rootEl}
          options={options()}
          value={known.value}
          onChange={(v) => known.onChange?.(v)}
          disabled={known.disabled}
          size={known.size}
          clearable={known.clearable}
          placeholder={known.placeholder}
          nothingFoundMessage={known.nothingFoundMessage}
          inputId={inputId}
          labelId={labelId()}
          isError={isError()}
          describedBy={field.describedBy()}
          errorId={isError() && field.hasMessage() ? field.messageId : undefined}
          aria-label={known["aria-label"]}
          leftSection={known.leftSection}
          rightSection={known.rightSection}
        />
      </Show>
      {helperText() && <p id={field.messageId} aria-live="polite" className={helperTextClass()}>{helperText()}</p>}
    </div>
  );
}

function SearchableSelect(props: {
  rootRef: () => HTMLDivElement | undefined;
  options: SelectOption[];
  value: string | null | undefined;
  onChange?: (value: string | null) => void;
  disabled?: boolean;
  size?: UISelectProps["size"];
  clearable?: boolean;
  placeholder?: string;
  nothingFoundMessage?: string;
  inputId: string;
  labelId: string | undefined;
  isError: boolean;
  describedBy?: string;
  errorId?: string;
  leftSection?: JSX.Element;
  rightSection?: JSX.Element;
  "aria-label"?: string;
}) {
  const [query, setQuery] = createSignal("");
  const [typing, setTyping] = createSignal(false);
  const [open, setOpen] = createSignal(false);
  const [hovered, setHovered] = createSignal(false);
  const [highlighted, setHighlighted] = createSignal(-1);
  const listboxId = `${props.inputId}-listbox`;
  let listboxEl: HTMLUListElement | undefined;
  let fieldEl: HTMLDivElement | undefined;

  const filtered = createMemo(() =>
    props.options.filter(
      (o) => o.label.toLowerCase().includes(query().toLowerCase()) || o.value.toLowerCase().includes(query().toLowerCase()),
    ),
  );
  // Grouping runs on the *filtered* options, so a group whose every option was
  // searched away produces no header at all — no dangling empty categories.
  // `highlighted` still indexes `filtered()` directly: headers live only in
  // this render model and are never reachable by the arrow keys.
  const listRows = createMemo(() => toListRows(groupOptions(filtered())));
  const selectedLabel = createMemo(() => props.options.find((o) => o.value === props.value)?.label);
  // A committed value outlives the query, so the label has to lose the input to
  // the query while the user is typing — otherwise every keystroke is written to
  // `query` and immediately painted over by the label.
  const displayValue = createMemo(() => (typing() ? query() : (selectedLabel() ?? "")));

  createEffect(() => {
    if (!open()) return undefined;
    const root = props.rootRef();
    // The listbox is portalled, so `root.contains` is false for its own
    // children: a mousedown on an option counted as "outside" and unmounted
    // the list before the click could commit the value.
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (open() && root && !root.contains(target) && !listboxEl?.contains(target)) setOpen(false);
    };
    document.addEventListener("mousedown", handleOutside);
    onCleanup(() => document.removeEventListener("mousedown", handleOutside));
  });

  // When the query changes, the filtered list shrinks/grows. Reset highlighted
  // so a stale index can never index past the end of the new filtered list.
  createEffect(() => {
    query();
    setHighlighted(-1);
  });

  /**
   * The listbox is portalled and `fixed`, positioned from the field's rect. An
   * absolute child is clipped by any ancestor with `overflow` — the market
   * toolbar is `overflow-hidden`, so the universe list was cut off at 30px.
   */
  const [menuPos, setMenuPos] = createSignal<{ top: number; left: number; width: number | undefined } | null>(null);

  const placeMenu = () => {
    const el = fieldEl ?? props.rootRef();
    if (!el) return;
    const r = el.getBoundingClientRect();
    const maxH = MENU_MAX_HEIGHT;
    const menuH = listboxEl?.getBoundingClientRect().height || maxH;
    // A hidden/zero-width field (display:none ancestor, pre-layout) yields an
    // all-zero rect; a `width: 0px` menu would then be invisible rather than
    // merely misplaced.
    const width = r.width > 0 ? Math.min(r.width, Math.max(0, window.innerWidth - MENU_PAD * 2)) : undefined;
    const spaceBelow = window.innerHeight - r.bottom - MENU_PAD;
    const spaceAbove = r.top - MENU_PAD;
    const openUp = spaceBelow < Math.min(menuH, maxH) + MENU_GAP && spaceAbove > spaceBelow;
    setMenuPos({
      top: openUp
        ? Math.max(MENU_PAD, r.top - Math.min(menuH, maxH, spaceAbove) - MENU_GAP)
        : r.bottom + MENU_GAP,
      left: Math.max(
        MENU_PAD,
        Math.min(r.left, window.innerWidth - (width ?? 0) - MENU_PAD),
      ),
      width,
    });
  };

  createEffect(() => {
    if (!open()) {
      setMenuPos(null);
      return;
    }
    // Render hidden first, then measure (visibility:hidden still lays out).
    queueMicrotask(placeMenu);
  });

  createEffect(() => {
    if (!open()) return;
    pruneDetachedMenus();
    // A scroll inside the menu itself must not reposition it — only an ancestor
    // scroller or the window moving the field does that.
    const onMove = (e: Event) => {
      if (listboxEl && e.target instanceof Node && listboxEl.contains(e.target)) return;
      placeMenu();
    };
    window.addEventListener("resize", onMove);
    window.addEventListener("scroll", onMove, true);
    onCleanup(() => {
      window.removeEventListener("resize", onMove);
      window.removeEventListener("scroll", onMove, true);
    });
  });

  const handleSelect = (v: string) => {
    setOpen(false);
    setTyping(false);
    const found = props.options.find((o) => o.value === v);
    setQuery(found ? found.label : v);
    props.onChange?.(v);
  };

  const handleClear = (e: MouseEvent) => {
    e.stopPropagation();
    setTyping(false);
    setQuery("");
    setOpen(false);
    props.onChange?.(null);
  };

  const handleKeyDown = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      setOpen(false);
      setTyping(false);
      return;
    }
    if (e.key === "Tab") {
      // Tabbing away is not a selection: close without committing.
      setOpen(false);
      setTyping(false);
      return;
    }
    if (!open()) {
      if (e.key === "ArrowDown") {
        e.preventDefault();
        setOpen(true);
        setHighlighted(filtered().length > 0 ? 0 : -1);
      } else if (e.key === "ArrowUp") {
        e.preventDefault();
        setOpen(true);
        setHighlighted(Math.max(filtered().length - 1, 0));
      } else if (e.key === "Enter") {
        e.preventDefault();
        setOpen(true);
      }
      return;
    }
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setHighlighted((p) => Math.min(p + 1, Math.max(filtered().length - 1, 0)));
      return;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      setHighlighted((p) => Math.max(p - 1, 0));
      return;
    }
    if (e.key === "Home") {
      e.preventDefault();
      setHighlighted(0);
      return;
    }
    if (e.key === "End") {
      e.preventDefault();
      setHighlighted(Math.max(filtered().length - 1, 0));
      return;
    }
    if (e.key === "Enter") {
      e.preventDefault();
      if (highlighted() >= 0) {
        handleSelect(filtered()[highlighted()].value);
      } else if (filtered().length === 1) {
        handleSelect(filtered()[0].value);
      }
      // No highlight and several rows: keep the list open so arrows can pick
      // a row — Enter alone must not dismiss it (handleSelect closes itself).
    }
  };

  const tone = createMemo(() => (props.isError ? "error" : open() ? "active" : "idle") as "idle" | "active" | "error");

  const trackMenu = (host: HTMLElement) => {
    const trigger = props.rootRef();
    if (!trigger) return;
    const menu = { trigger, host };
    liveMenus.add(menu);
    onCleanup(() => liveMenus.delete(menu));
  };

  const renderListRow = (row: ListRow): JSX.Element => {
    if (row.kind === "header") {
      return (
        <li role="presentation" data-part="select-group-header" className="px-3 py-2 text-xs font-medium text-fin-text-muted select-none">
          {row.label}
        </li>
      );
    }
    const opt = row.option;
    const i = row.flatIndex;
    return (
      <li
        id={`${listboxId}-option-${i}`}
        role="option"
        aria-selected={opt.value === props.value}
        aria-disabled={opt.disabled || props.disabled || undefined}
        onMouseDown={(e) => {
          e.preventDefault();
          if (!opt.disabled && !props.disabled) handleSelect(opt.value);
        }}
        onMouseEnter={() => setHighlighted(i)}
        className={cn(
          "px-3 py-2 text-xs cursor-pointer select-none",
          // Selection is the shared wash + ink, never text on the solid accent
          // fill: white on amber is below the text-contrast floor.
          opt.value === props.value && !opt.disabled ? `${selectedPaint()} font-medium` : "",
          highlighted() === i && opt.value !== props.value ? "bg-fin-surface-alt" : "",
          opt.disabled ? "text-fin-text-muted opacity-50" : "",
        )}
      >
        {opt.label}
      </li>
    );
  };

  const Listbox = () => (
    <ul
      ref={(el) => (listboxEl = el)}
      id={listboxId}
      role="listbox"
      data-part="select-listbox"
      className="border border-fin-border rounded-fin bg-fin-surface text-fin-text max-h-48 overflow-y-auto outline-none fixed z-[1300] shadow-md"
      style={{
        top: `${menuPos()?.top ?? 0}px`,
        left: `${menuPos()?.left ?? 0}px`,
        width: menuPos()?.width != null ? `${menuPos()!.width}px` : undefined,
        visibility: menuPos() ? "visible" : "hidden",
      }}
    >
      {filtered().length === 0 ? (
        <li role="option" aria-disabled className="px-3 py-2 text-xs text-fin-text-muted">
          {props.nothingFoundMessage ?? "No options"}
        </li>
      ) : (
        <For each={listRows()}>{(row) => renderListRow(row)}</For>
      )}
    </ul>
  );

  return (
    <div className="w-full" onMouseDown={(e) => e.stopPropagation()}>
      <div className="relative w-full">
        <div className="inline-flex w-full items-center gap-2">
          {props.leftSection && <span className="shrink-0 text-fin-text-muted text-xs">{props.leftSection}</span>}
          <div ref={(el) => (fieldEl = el)} className="relative min-w-0 flex-1">
            <input
              id={props.inputId}
              role="combobox"
              aria-label={props["aria-label"]}
              aria-expanded={open()}
              aria-haspopup="listbox"
              // The listbox mounts only while open, so advertising its id while
              // closed is a dangling IDREF (axe aria-valid-attr-value).
              aria-controls={open() ? listboxId : undefined}
              aria-autocomplete="list"
              aria-activedescendant={open() && highlighted() >= 0 ? `${listboxId}-option-${highlighted()}` : undefined}
              aria-invalid={props.isError}
              aria-errormessage={props.errorId}
              aria-describedby={props.describedBy}
              value={displayValue()}
              onInput={(e) => {
                setTyping(true);
                setQuery(e.currentTarget.value);
                setOpen(true);
              }}
              // Opening is explicit: a click, Enter/ArrowDown, or typing. Focus
              // alone (e.g. Tab into the field) must not cover the page with
              // an empty listbox.
              onClick={() => setOpen(true)}
              onBlur={(e) => {
                // Focus moving into the portalled listbox (or the field's own
                // controls) is not leaving: closing here unmounts the row
                // before its click can commit.
                const next = e.relatedTarget as Node | null;
                if (props.rootRef()?.contains(next) || listboxEl?.contains(next)) return;
                setTyping(false);
                setOpen(false);
              }}
              onKeyDown={handleKeyDown}
              onMouseEnter={() => setHovered(true)}
              onMouseLeave={() => setHovered(false)}
              disabled={props.disabled}
              placeholder={props.placeholder}
              className={cn(
                "flex w-full min-w-0 border bg-fin-surface leading-none outline-none py-0",
                fieldPadding(props.size),
                props.disabled ? "opacity-[0.45] cursor-not-allowed" : "cursor-pointer",
                "text-fin-text placeholder:text-fin-text-muted",
              )}
              style={fieldStyle({ size: props.size, tone: tone(), hovered: hovered(), disabled: props.disabled })}
            />
            <Chevron rotated={open()} />
          </div>
          {props.clearable && displayValue() && !props.disabled && (
            <button
              type="button"
              aria-label="clear"
              onClick={handleClear}
              onMouseDown={(e) => e.stopPropagation()}
              className={cn("inline-flex h-6 w-6 shrink-0 items-center justify-center rounded-[4px] text-fin-text-muted enabled:hover:bg-fin-surface-alt enabled:hover:text-fin-text", FOCUS_RING_INSET)}
            >
              &times;
            </button>
          )}
          {props.rightSection && <span className="shrink-0">{props.rightSection}</span>}
        </div>
        <Show when={open()}>
          <Portal ref={trackMenu}>
            <Listbox />
          </Portal>
        </Show>
      </div>
    </div>
  );
}
